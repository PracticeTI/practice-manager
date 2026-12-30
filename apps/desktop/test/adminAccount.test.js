import test from 'node:test'
import assert from 'node:assert/strict'

import { ensureDesktopSuperadmin, hashAdminPassword } from '../src/adminAccount.js'

const VALID_URL = 'postgresql://practice:secret@localhost:5432/practice_manager'
const ADMIN = {
    username: 'admin-abcd1234',
    email: 'admin-abcd1234@desktop.local',
    password: 'generated-password-value',
}

function fakeConnection(initial = {}) {
    const state = {
        accountsByEmail: new Map(initial.accountsByEmail || []),
        adminUsers: [],
        users: [],
        credentials: [],
        emails: [],
        calls: [],
    }
    let adminId = state.adminUsers.length
    let userId = 0
    const query = async (sql, params = []) => {
        const text = sql.replace(/\s+/g, ' ').trim()
        state.calls.push({ text, params })
        if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text)) return { rows: [], rowCount: 0 }
        if (text.startsWith('SELECT u.id, u.username, u.role, u.legacy_admin_user_id')) {
            const account = state.accountsByEmail.get(params[0])
            return { rows: account ? [account] : [] }
        }
        if (text.startsWith('SELECT 1 FROM user_emails')) return { rows: [] }
        if (text.startsWith('SELECT 1 FROM admin_users WHERE lower(username)')) {
            return { rows: params[0] === 'taken' ? [{ '?column?': 1 }] : [] }
        }
        if (text.startsWith('INSERT INTO admin_users')) {
            adminId += 1
            const row = { id: adminId, username: params[0], role: 'superadmin', domain: null, email: params[1], timezone: null, created_at: new Date() }
            state.adminUsers.push(row)
            return { rows: [row], rowCount: 1 }
        }
        if (text.startsWith('INSERT INTO users')) {
            userId += 1
            const row = { id: `user-${userId}`, username: params[0], role: 'superadmin' }
            state.users.push(row)
            return { rows: [{ id: row.id }], rowCount: 1 }
        }
        if (text.startsWith('INSERT INTO user_credentials')) {
            state.credentials.push({ user_id: params[0], password_hash: params[1] })
            return { rows: [], rowCount: 1 }
        }
        if (text.startsWith('INSERT INTO user_emails')) {
            state.emails.push({ user_id: params[0], address: params[1], verified: true })
            return { rows: [], rowCount: 1 }
        }
        throw new Error(`Unexpected query: ${text}`)
    }
    return {
        state,
        query,
        end: async () => {},
    }
}

test('hashes the desktop administrator password in the core scrypt format', async () => {
    const first = await hashAdminPassword('secret-password')
    const second = await hashAdminPassword('secret-password')

    assert.match(first, /^[0-9a-f]{32}:[0-9a-f]{128}$/)
    assert.notEqual(first, second)
    assert.equal(first.split(':')[0].length, 32)
})

test('creates a superadmin identity for a fresh desktop database', async () => {
    const connection = fakeConnection()

    const result = await ensureDesktopSuperadmin({
        connectionString: VALID_URL,
        admin: ADMIN,
        connect: async () => connection,
    })

    assert.equal(result.created, true)
    assert.equal(result.email, ADMIN.email)
    assert.equal(result.username, ADMIN.username)
    assert.equal(connection.state.adminUsers.length, 1)
    assert.equal(connection.state.adminUsers[0].role, 'superadmin')
    assert.equal(connection.state.adminUsers[0].password_hash, undefined)
    assert.equal(connection.state.users.length, 1)
    assert.equal(connection.state.users[0].role, 'superadmin')
    assert.equal(connection.state.credentials.length, 1)
    assert.equal(connection.state.emails.length, 1)
    assert.equal(connection.state.emails[0].address, ADMIN.email)
    assert.equal(connection.state.emails[0].verified, true)
    assert.deepEqual(connection.state.calls.map((call) => call.text).slice(0, 2), ['BEGIN', 'SELECT u.id, u.username, u.role, u.legacy_admin_user_id, lower(e.address) AS email FROM users u JOIN user_emails e ON e.user_id = u.id WHERE lower(e.address) = $1 AND e.verified_at IS NOT NULL AND e.is_primary = TRUE AND e.removed_at IS NULL ORDER BY u.created_at ASC, u.id ASC LIMIT 1'])
    assert.ok(connection.state.calls.some((call) => call.text === 'COMMIT'))
})

test('is idempotent for an existing superadmin and restores its password credential', async () => {
    const connection = fakeConnection({
        accountsByEmail: [[ADMIN.email, {
            id: 'user-existing',
            username: ADMIN.username,
            role: 'superadmin',
            legacy_admin_user_id: 7,
            email: ADMIN.email,
        }]],
    })

    const result = await ensureDesktopSuperadmin({
        connectionString: VALID_URL,
        admin: ADMIN,
        connect: async () => connection,
    })

    assert.equal(result.created, false)
    assert.equal(result.userId, 'user-existing')
    assert.equal(result.adminId, 7)
    assert.equal(connection.state.adminUsers.length, 0)
    assert.equal(connection.state.credentials.length, 1)
    assert.equal(connection.state.credentials[0].user_id, 'user-existing')
    assert.match(connection.state.credentials[0].password_hash, /^[0-9a-f]{32}:[0-9a-f]{128}$/)
    assert.ok(connection.state.calls.some((call) => call.text === 'COMMIT'))
})

test('rejects an email already owned by another account', async () => {
    const connection = fakeConnection({
        accountsByEmail: [[ADMIN.email, {
            id: 'user-other',
            username: 'kate',
            role: 'domain_admin',
            legacy_admin_user_id: 2,
            email: ADMIN.email,
        }]],
    })

    await assert.rejects(
        () => ensureDesktopSuperadmin({
            connectionString: VALID_URL,
            admin: ADMIN,
            connect: async () => connection,
        }),
        /already used by another account/
    )
})

test('requires complete credentials before connecting', async () => {
    let connected = false
    await assert.rejects(
        () => ensureDesktopSuperadmin({
            connectionString: VALID_URL,
            admin: { username: 'admin', email: '', password: 'pw' },
            connect: async () => { connected = true; return fakeConnection() },
        }),
        /credentials are incomplete/
    )
    assert.equal(connected, false)
})
