import test from 'node:test'
import assert from 'node:assert/strict'

import {
    buildConfig,
    MIN_ADMIN_PASSWORD_LENGTH,
    prepareExternalDatabase,
    testDatabaseConnection,
    validateAdminCredentials,
} from '../src/firstRun.js'

const VALID_URL = 'postgresql://practice:secret@db.example.com:5432/practice_manager'

test('validates administrator credentials', () => {
    assert.deepEqual(validateAdminCredentials({ username: ' admin ', password: 'long-enough' }), {
        username: 'admin',
        password: 'long-enough',
    })
    assert.throws(() => validateAdminCredentials({ username: '', password: 'long-enough' }), /username/i)
    assert.throws(
        () => validateAdminCredentials({ username: 'admin', password: 'a'.repeat(MIN_ADMIN_PASSWORD_LENGTH - 1) }),
        /at least 8 characters/i
    )
})

test('builds a settings object with a generated JWT secret', () => {
    const config = buildConfig({
        database: { mode: 'external', connectionString: VALID_URL },
        admin: { username: 'admin', password: 'long-enough' },
    })

    assert.equal(config.version, 1)
    assert.equal(config.database.connectionString, VALID_URL)
    assert.ok(config.jwtSecret.length >= 32)
    assert.notEqual(config.jwtSecret, buildConfig({
        database: { mode: 'external', connectionString: VALID_URL },
        admin: { username: 'admin', password: 'long-enough' },
    }).jwtSecret)

    assert.throws(() => buildConfig({ database: {}, admin: { username: 'admin', password: 'x' } }), /connection string/i)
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
