import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    buildLocalConnectionString,
    createLocalSettings,
    isLocalPostgresInitialised,
    localPostgresOptions,
    startLocalPostgres,
    stopLocalPostgres,
} from '../src/localPostgres.js'

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'pm-desktop-pg-'))
}

function fakeInstance({ onStart } = {}) {
    const calls = []
    return {
        calls,
        async initialise() { calls.push('initialise') },
        async start() {
            calls.push('start')
            if (onStart) await onStart()
        },
        async stop() { calls.push('stop') },
    }
}

function fakeConnection({ existingDatabase = false } = {}) {
    const queries = []
    const urls = []
    return {
        queries,
        urls,
        connect: async (url) => {
            urls.push(url)
            return {
                query: async (sql, params) => {
                    queries.push({ sql, params })
                    if (sql.startsWith('SELECT 1 FROM pg_database')) {
                        return { rowCount: existingDatabase ? 1 : 0 }
                    }
                    return { rowCount: 1 }
                },
                end: async () => {},
            }
        },
    }
}

test('creates unique local settings under the app data directory', async () => {
    const configDir = tempDir()
    const settings = await createLocalSettings({ configDir, findPort: async (start) => start + 7 })

    assert.equal(settings.dataDir, path.join(configDir, 'postgres'))
    assert.equal(settings.port, 5439)
    assert.equal(settings.user, 'practice_manager')
    assert.equal(settings.database, 'practice_manager')
    assert.ok(settings.password.length >= 24)
})

test('encodes credentials in the loopback connection string', () => {
    const url = buildLocalConnectionString({ port: 5432, password: 'p@ss/word', database: 'practice_manager' })

    assert.equal(url, 'postgresql://practice_manager:p%40ss%2Fword@127.0.0.1:5432/practice_manager')
})

test('binds the managed cluster to loopback only', () => {
    const options = localPostgresOptions({
        settings: { dataDir: '/tmp/pg', port: 5432, password: 'pw' },
    })

    assert.equal(options.databaseDir, '/tmp/pg')
    assert.equal(options.persistent, true)
    assert.deepEqual(options.postgresFlags, ['-c', 'listen_addresses=127.0.0.1'])
})

test('initialises a fresh cluster, starts it and creates the database', async () => {
    const configDir = tempDir()
    const dataDir = path.join(configDir, 'postgres')
    const instance = fakeInstance()
    const connection = fakeConnection({ existingDatabase: false })

    const started = await startLocalPostgres({
        settings: { dataDir, port: 55432, user: 'practice_manager', database: 'practice_manager', password: 'secret pass' },
        createInstance: async () => instance,
        connect: connection.connect,
    })

    assert.deepEqual(instance.calls, ['initialise', 'start'])
    assert.ok(connection.queries.some((entry) => entry.sql === 'CREATE DATABASE "practice_manager"'))
    assert.equal(connection.urls[0], 'postgresql://practice_manager:secret%20pass@127.0.0.1:55432/postgres')
    assert.equal(started.connectionString, 'postgresql://practice_manager:secret%20pass@127.0.0.1:55432/practice_manager')
    assert.equal(started.instance, instance)
})

test('reuses an initialised cluster and existing database', async () => {
    const configDir = tempDir()
    const dataDir = path.join(configDir, 'postgres')
    fs.mkdirSync(dataDir, { recursive: true })
    fs.writeFileSync(path.join(dataDir, 'PG_VERSION'), '17\n')

    const instance = fakeInstance()
    const connection = fakeConnection({ existingDatabase: true })

    assert.equal(isLocalPostgresInitialised(dataDir), true)

    await startLocalPostgres({
        settings: { dataDir, port: 55432, password: 'pw' },
        createInstance: async () => instance,
        connect: connection.connect,
    })

    assert.deepEqual(instance.calls, ['start'])
    assert.equal(connection.queries.some((entry) => entry.sql.startsWith('CREATE DATABASE')), false)
})

test('stops the cluster when startup fails', async () => {
    const dataDir = path.join(tempDir(), 'postgres')
    const instance = fakeInstance({ onStart: async () => { throw new Error('port is already in use') } })

    await assert.rejects(
        () => startLocalPostgres({
            settings: { dataDir, port: 55432, password: 'pw' },
            createInstance: async () => instance,
            connect: fakeConnection().connect,
        }),
        /port is already in use/
    )
    assert.deepEqual(instance.calls, ['initialise', 'start', 'stop'])
})

test('stopping a missing instance is a no-op', async () => {
    await stopLocalPostgres(null)
})
