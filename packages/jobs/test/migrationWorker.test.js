import test from 'node:test'
import assert from 'node:assert/strict'

import { isLocalMigrationEnvironment, runMigrationWorkerCycle } from '../src/jobs/migrationWorker.js'

test('migration worker is restricted to local development environments', () => {
    assert.equal(isLocalMigrationEnvironment({ NODE_ENV: 'development' }), true)
    assert.equal(isLocalMigrationEnvironment({ APP_ENV: 'development' }), true)
    assert.equal(isLocalMigrationEnvironment({ NODE_ENV: 'production' }), false)
    assert.equal(isLocalMigrationEnvironment({ APP_ENV: 'production', NODE_ENV: 'development' }), false)
    assert.equal(isLocalMigrationEnvironment({ APP_ENV: 'preview', NODE_ENV: 'development' }), false)
})

test('migration worker skips when its explicit flag is off', async () => {
    const result = await runMigrationWorkerCycle(
        {},
        { NODE_ENV: 'development', DB_MIGRATION_WORKER_ENABLED: 'false' },
    )
    assert.deepEqual(result, {
        skipped: true,
        reason: 'DB_MIGRATION_WORKER_ENABLED=true is required',
    })
})

test('migration worker skips in production even when explicitly selected', async () => {
    const result = await runMigrationWorkerCycle(
        { explicit: true },
        { NODE_ENV: 'production', DB_MIGRATION_WORKER_ENABLED: 'true' },
    )
    assert.deepEqual(result, {
        skipped: true,
        reason: 'Database migrations are disabled outside local development',
    })
})
