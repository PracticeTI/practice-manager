import test from 'node:test'
import assert from 'node:assert/strict'

import { createSettingsTablesProbe, SETTINGS_TABLES } from '../src/lib/settingsTables.js'

function fakeConnection({ present = false, failProbe = false } = {}) {
    const statements = []
    return {
        statements,
        async query(sql) {
            statements.push(sql)
            if (!sql.includes('to_regclass')) throw new Error(`unexpected statement: ${sql}`)
            if (failProbe) throw new Error('catalog unavailable')
            return { rows: [Object.fromEntries(SETTINGS_TABLES.map((table) => [table, present]))] }
        },
    }
}

function silentLogger() {
    const warnings = []
    return { warnings, warn: (message) => warnings.push(message) }
}

test('probes provisioned settings tables without issuing DDL', async () => {
    const connection = fakeConnection({ present: true })
    const probe = createSettingsTablesProbe({ logger: silentLogger() })

    assert.equal(await probe.ensure(connection), true)
    assert.equal(connection.statements.length, 1)
    assert.equal(probe.isPresent(), true)
})

test('reports missing settings tables instead of creating them', async () => {
    const connection = fakeConnection()
    const logger = silentLogger()
    const probe = createSettingsTablesProbe({ logger })

    assert.equal(await probe.ensure(connection), false)
    assert.equal(await probe.ensure(connection), false)
    assert.equal(connection.statements.length, 2)
    assert.equal(logger.warnings.length, 0)
})

test('reuses a positive probe and can be reset', async () => {
    const connection = fakeConnection({ present: true })
    const probe = createSettingsTablesProbe({ logger: silentLogger() })

    await probe.ensure(connection)
    assert.equal(await probe.ensure(connection), true)
    assert.equal(connection.statements.length, 1)

    probe.reset()
    assert.equal(probe.isPresent(), false)
    await probe.ensure(connection)
    assert.equal(connection.statements.length, 2)
})

test('shares one read-only probe across concurrent callers', async () => {
    const connection = fakeConnection({ present: true })
    const probe = createSettingsTablesProbe({ logger: silentLogger() })

    assert.deepEqual(await Promise.all([probe.ensure(connection), probe.ensure(connection)]), [true, true])
    assert.equal(connection.statements.length, 1)
})

test('warns once when the catalog cannot be read', async () => {
    const connection = fakeConnection({ failProbe: true })
    const logger = silentLogger()
    const probe = createSettingsTablesProbe({ logger })

    assert.equal(await probe.ensure(connection), false)
    assert.equal(await probe.ensure(connection), false)
    assert.equal(logger.warnings.length, 1)
    assert.match(logger.warnings[0], /Run database migrations/)
})

test('requires a connection', async () => {
    const probe = createSettingsTablesProbe({ logger: silentLogger() })
    await assert.rejects(() => probe.ensure(null), /connection is required/)
})
