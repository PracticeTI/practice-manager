import test from 'node:test'
import assert from 'node:assert/strict'

import {
    buildConfig,
    DESKTOP_ADMIN_EMAIL_DOMAIN,
    generateAdminCredentials,
    prepareExternalDatabase,
    testDatabaseConnection,
    upgradeLegacyAdminCredentials,
} from '../src/firstRun.js'

const VALID_URL = 'postgresql://practice:secret@db.example.com:5432/practice_manager'

test('generates a real administrator identity for the desktop install', () => {
    const first = generateAdminCredentials()
    const second = generateAdminCredentials()

    assert.match(first.username, /^admin-[0-9a-f]{8}$/)
    assert.equal(first.email, `${first.username}@${DESKTOP_ADMIN_EMAIL_DOMAIN}`)
    assert.ok(first.password.length >= 32)
    assert.notEqual(first.password, second.password)
    assert.notEqual(first.email, second.email)
})

test('builds a settings object with generated admin credentials and JWT secret', () => {
    const config = buildConfig({
        database: { mode: 'external', connectionString: VALID_URL },
    })
    const other = buildConfig({
        database: { mode: 'external', connectionString: VALID_URL },
    })

    assert.equal(config.version, 2)
    assert.equal(config.database.connectionString, VALID_URL)
    assert.match(config.admin.username, /^admin-[0-9a-f]{8}$/)
    assert.equal(config.admin.email, `${config.admin.username}@${DESKTOP_ADMIN_EMAIL_DOMAIN}`)
    assert.ok(config.admin.password.length >= 32)
    assert.ok(config.jwtSecret.length >= 32)
    assert.notEqual(config.admin.password, other.admin.password)
    assert.notEqual(config.jwtSecret, other.jwtSecret)

    assert.throws(() => buildConfig({ database: {} }), /connection string/i)
})

test('upgrades legacy settings to a generated identity while keeping password and secrets', () => {
    const legacy = {
        version: 1,
        createdAt: '2026-12-16T02:23:52.059Z',
        database: { mode: 'local', connectionString: VALID_URL },
        admin: { username: 'admin', password: 'legacy-password' },
        jwtSecret: 'legacy-jwt-secret',
    }
    const upgraded = upgradeLegacyAdminCredentials(legacy)

    assert.equal(upgraded.version, 2)
    assert.equal(upgraded.jwtSecret, 'legacy-jwt-secret')
    assert.equal(upgraded.database, legacy.database)
    assert.match(upgraded.admin.username, /^admin-[0-9a-f]{8}$/)
    assert.equal(upgraded.admin.email, `${upgraded.admin.username}@${DESKTOP_ADMIN_EMAIL_DOMAIN}`)
    assert.equal(upgraded.admin.password, 'legacy-password')
    assert.equal(upgradeLegacyAdminCredentials(upgraded), upgraded)
})

test('tests a healthy connection and reports the database', async () => {
    const result = await testDatabaseConnection({
        connectionString: VALID_URL,
        connect: async () => ({ query: async () => ({ rows: [{}] }), end: async () => {} }),
    })

    assert.equal(result.ok, true)
    assert.equal(result.database, 'practice_manager')
    assert.match(result.detail, /practice:\*\*\*@db\.example\.com/)
})

test('reports a missing database distinctly from other failures', async () => {
    const missing = await testDatabaseConnection({
        connectionString: VALID_URL,
        connect: async () => { throw Object.assign(new Error('database does not exist'), { code: '3D000' }) },
    })
    assert.equal(missing.ok, false)
    assert.equal(missing.missingDatabase, true)
    assert.match(missing.error, /does not exist/i)

    const badPassword = await testDatabaseConnection({
        connectionString: VALID_URL,
        connect: async () => { throw Object.assign(new Error('password authentication failed'), { code: '28P01' }) },
    })
    assert.equal(badPassword.ok, false)
    assert.equal(badPassword.missingDatabase, undefined)
    assert.match(badPassword.error, /rejected those credentials/i)

    const invalid = await testDatabaseConnection({ connectionString: 'mysql://localhost/app' })
    assert.equal(invalid.ok, false)
    assert.match(invalid.error, /PostgreSQL is the only supported database/i)
})

test('rejects an unreachable database', async () => {
    const result = await testDatabaseConnection({
        connectionString: VALID_URL,
        connect: async () => { throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) },
    })

    assert.equal(result.ok, false)
    assert.match(result.error, /could not reach PostgreSQL/i)
})

test('uses an existing external database without creating anything', async () => {
    const queries = []
    const ended = []
    const result = await prepareExternalDatabase({
        connectionString: VALID_URL,
        connect: async (url) => ({
            query: async (sql) => { queries.push(sql); return { rowCount: 1 } },
            end: async () => { ended.push(url) },
        }),
    })

    assert.equal(result.connectionString, VALID_URL)
    assert.equal(result.database, 'practice_manager')
    assert.equal(queries.length, 0)
    assert.deepEqual(ended, [VALID_URL])
})

test('creates a missing database on an external server when asked', async () => {
    const urls = []
    const queries = []
    const connect = async (url) => {
        urls.push(url)
        if (urls.length === 1) {
            throw Object.assign(new Error('database does not exist'), { code: '3D000' })
        }
        return {
            query: async (sql) => { queries.push(sql); return { rowCount: 1 } },
            end: async () => {},
        }
    }

    const result = await prepareExternalDatabase({
        connectionString: VALID_URL,
        mode: 'external',
        createDatabase: true,
        connect,
    })

    assert.equal(result.database, 'practice_manager')
    assert.equal(urls[1], 'postgresql://practice:secret@db.example.com:5432/postgres')
    assert.deepEqual(queries, ['CREATE DATABASE "practice_manager"'])
})

test('does not try to create a missing database for Supabase or when not asked', async () => {
    const connect = async () => {
        throw Object.assign(new Error('database does not exist'), { code: '3D000' })
    }

    await assert.rejects(
        () => prepareExternalDatabase({ connectionString: VALID_URL, mode: 'supabase', createDatabase: true, connect }),
        /does not exist on db\.example\.com.*Create it in your Supabase project/i
    )
    await assert.rejects(
        () => prepareExternalDatabase({ connectionString: VALID_URL, mode: 'external', createDatabase: false, connect }),
        /does not exist on db\.example\.com/i
    )
})

test('validates the connection string before connecting', async () => {
    let called = false
    await assert.rejects(
        () => prepareExternalDatabase({
            connectionString: 'not-a-url',
            connect: async () => { called = true },
        }),
        /not a valid URL/i
    )
    assert.equal(called, false)
})
