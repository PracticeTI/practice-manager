import test from 'node:test'
import assert from 'node:assert/strict'

import { buildSuperadminInviteMessage, seedSuperadminAccount } from '../src/lib/superadmin.js'

test('superadmin invite message carries a single-use seven-day link', () => {
    const message = buildSuperadminInviteMessage({
        toEmail: 'admin@example.com',
        username: 'admin-1234abcd',
        inviteUrl: 'https://example.test/reset-password?token=abc&invite=1',
        expiresAt: '2026-12-24T00:00:00.000Z',
    })

    assert.equal(message.toEmail, 'admin@example.com')
    assert.equal(message.category, 'invite')
    assert.equal(message.payload.kind, 'invite')
    assert.match(message.text, /token=abc&invite=1/)
    assert.match(message.text, /7 days/)
})

test('seeding validates its inputs before touching the database', async () => {
    const badEmail = await seedSuperadminAccount({ email: 'not-an-email' })
    assert.match(badEmail.error, /valid email/)

    const badPassword = await seedSuperadminAccount({ email: 'admin@example.com', password: 'short' })
    assert.match(badPassword.error, /at least 6/)
})

/** A minimal connection double for the seeding transaction. */
function fakeSeedConnection(accounts = []) {
    const accountsByEmail = new Map(accounts.map((account) => [account.email, account]))
    let adminId = accounts.length
    return {
        accountsByEmail,
        async query(sql, params = []) {
            const text = sql.replace(/\s+/g, ' ').trim()
            if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(text)) return { rows: [], rowCount: 0 }
            if (text.startsWith('SELECT u.id, u.username, u.role, u.legacy_admin_user_id')) {
                const account = accountsByEmail.get(params[0])
                return { rows: account ? [account] : [] }
            }
            if (text.startsWith('SELECT 1 FROM user_emails')) return { rows: [] }
            if (text.startsWith('SELECT 1 FROM admin_users WHERE lower(username)')) return { rows: [] }
            if (text.startsWith('INSERT INTO admin_users')) {
                adminId += 1
                const [handle, passwordHash, email] = params
                accountsByEmail.set(email, {
                    id: `user-${adminId}`,
                    username: handle,
                    role: 'superadmin',
                    legacy_admin_user_id: adminId,
                    email,
                })
                return {
                    rows: [{
                        id: adminId,
                        username: handle,
                        password_hash: passwordHash,
                        role: 'superadmin',
                        domain: null,
                        email,
                        timezone: null,
                        created_at: new Date(),
                    }],
                    rowCount: 1,
                }
            }
            if (text.startsWith('SELECT id, username FROM users')) return { rows: [] }
            if (text.startsWith('INSERT INTO users')) {
                return { rows: [{ id: `user-${adminId}`, username: params[0] }], rowCount: 1 }
            }
            if (text.startsWith('INSERT INTO user_credentials')) return { rows: [], rowCount: 1 }
            if (text.startsWith('INSERT INTO user_emails')) return { rows: [], rowCount: 1 }
            throw new Error(`Unexpected query in fake connection: ${text}`)
        },
    }
}

test('seeding the same superadmin address again returns the existing account', async () => {
    const connection = fakeSeedConnection([
        {
            id: 'user-existing',
            username: 'alice-1234abcd',
            role: 'superadmin',
            legacy_admin_user_id: 1,
            email: 'alice@example.com',
        },
    ])

    const result = await seedSuperadminAccount({
        email: 'Alice@Example.com',
        password: 'secret123',
        connection,
    })

    assert.equal(result.existing, true)
    assert.equal(result.userId, 'user-existing')
    assert.equal(result.username, 'alice-1234abcd')
    assert.equal(connection.accountsByEmail.size, 1)
})

test('seeding a different address creates another superadmin alongside an existing one', async () => {
    const connection = fakeSeedConnection([
        {
            id: 'user-existing',
            username: 'alice-1234abcd',
            role: 'superadmin',
            legacy_admin_user_id: 1,
            email: 'alice@example.com',
        },
    ])

    const result = await seedSuperadminAccount({
        email: 'bob@example.com',
        password: 'secret123',
        connection,
    })

    assert.equal(result.created, true)
    assert.equal(result.email, 'bob@example.com')
    assert.match(result.username, /^bob-[0-9a-f]{8}$/)
    assert.equal(connection.accountsByEmail.size, 2)
    assert.equal(connection.accountsByEmail.get('alice@example.com').role, 'superadmin')
    assert.equal(connection.accountsByEmail.get('bob@example.com').role, 'superadmin')
})

test('a second seed for the new address is idempotent', async () => {
    const connection = fakeSeedConnection()

    const created = await seedSuperadminAccount({ email: 'carol@example.com', password: 'secret123', connection })
    const again = await seedSuperadminAccount({ email: 'carol@example.com', password: 'secret123', connection })

    assert.equal(created.created, true)
    assert.equal(again.existing, true)
    assert.equal(again.userId, created.userId)
    assert.equal(connection.accountsByEmail.size, 1)
})

test('seeding an address owned by a non-superadmin is rejected', async () => {
    const connection = fakeSeedConnection([
        {
            id: 'user-domain-admin',
            username: 'kate-1234abcd',
            role: 'domain_admin',
            legacy_admin_user_id: 2,
            email: 'kate@example.com',
        },
    ])

    const result = await seedSuperadminAccount({
        email: 'kate@example.com',
        password: 'secret123',
        connection,
    })

    assert.equal(result.status, 409)
    assert.match(result.error, /not available/)
    assert.equal(connection.accountsByEmail.size, 1)
})
