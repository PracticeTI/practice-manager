import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    configToEnv,
    readConfig,
    readLocalSettings,
    writeConfig,
    writeLocalSettings,
} from '../src/config.js'

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'pm-desktop-config-'))
}

const SAMPLE_CONFIG = {
    version: 2,
    database: {
        mode: 'external',
        connectionString: 'postgresql://practice:secret@db.example.com:5432/practice',
    },
    admin: {
        username: 'admin-abcd1234',
        email: 'admin-abcd1234@desktop.local',
        password: 'correct horse battery',
    },
    jwtSecret: 'jwt-secret-value',
}

test('returns null when no settings file exists yet', async () => {
    assert.equal(await readConfig({ configDir: tempDir() }), null)
    assert.equal(await readLocalSettings({ configDir: tempDir() }), null)
})

test('round-trips settings through an encrypted payload', async () => {
    const configDir = tempDir()
    const codec = {
        encrypt: (text) => Buffer.from(text.split('').reverse().join('')),
        decrypt: (buffer) => Buffer.from(buffer).toString().split('').reverse().join(''),
    }

    const file = await writeConfig({ configDir, config: SAMPLE_CONFIG, encrypt: codec.encrypt })
    const raw = fs.readFileSync(file, 'utf8')

    assert.match(raw, /"encrypted":true/)
    assert.equal(raw.includes('secret'), false, 'plaintext secrets must not appear on disk')
    assert.deepEqual(await readConfig({ configDir, decrypt: codec.decrypt }), SAMPLE_CONFIG)
})

test('writes owner-only permissions when using the plaintext fallback', async () => {
    const configDir = tempDir()
    const file = await writeConfig({ configDir, config: SAMPLE_CONFIG })
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))

    assert.equal(stored.encrypted, false)
    assert.deepEqual(stored.value, SAMPLE_CONFIG)
    if (process.platform !== 'win32') {
        assert.equal(fs.statSync(file).mode & 0o777, 0o600)
    }
})

test('refuses encrypted settings when no decryptor is supplied', async () => {
    const configDir = tempDir()
    await writeConfig({ configDir, config: SAMPLE_CONFIG, encrypt: (text) => Buffer.from(text) })

    await assert.rejects(() => readConfig({ configDir }), /no decryptor/i)
})

test('keeps local PostgreSQL settings in their own file', async () => {
    const configDir = tempDir()
    const settings = { dataDir: path.join(configDir, 'postgres'), port: 5432, password: 'db-pass' }

    await writeLocalSettings({ configDir, settings })
    assert.deepEqual(await readLocalSettings({ configDir }), settings)
    assert.equal(await readConfig({ configDir }), null)
})

test('maps saved settings to core server environment variables', () => {
    const env = configToEnv(SAMPLE_CONFIG)

    assert.equal(env.DATABASE_URL, SAMPLE_CONFIG.database.connectionString)
    assert.equal(env.JWT_SECRET, SAMPLE_CONFIG.jwtSecret)
    assert.equal(env.ADMIN_USERNAME, undefined)
    assert.equal(env.ADMIN_PASSWORD, undefined)
})

test('requires a connection string to build the server environment', () => {
    assert.throws(() => configToEnv({ admin: { username: 'admin' } }), /connection string/i)
})
