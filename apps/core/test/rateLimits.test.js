import test from 'node:test'
import assert from 'node:assert/strict'

import { RATE_LIMIT_TABLE, consumeRateLimit } from '../src/lib/rateLimits.js'

function fakeConnection({ tableExists = true } = {}) {
    const queries = []
    return {
        queries,
        async query(sql, params = []) {
            queries.push({ sql, params })
            if (sql.includes('to_regclass')) {
                return { rows: tableExists ? [] : [{ name: RATE_LIMIT_TABLE }] }
            }
            if (sql.includes('INSERT INTO')) {
                return { rows: [{ request_count: 1 }] }
            }
            return { rows: [] }
        },
    }
}

test('a provisioned database issues no DDL for the rate limit table', async () => {
    const connection = fakeConnection({ tableExists: true })
    const limit = await consumeRateLimit(connection, {
        bucketKey: 'test:ip:1',
        limit: 5,
        windowSeconds: 60,
    })

    assert.equal(limit.allowed, true)
    assert.equal(connection.queries.length, 2)
    assert.equal(connection.queries[0].params[0][0], RATE_LIMIT_TABLE)
    assert.equal(connection.queries.some(({ sql }) => /CREATE TABLE/i.test(sql)), false)
})

test('a missing rate limit table is created before the counter is incremented', async () => {
    const connection = fakeConnection({ tableExists: false })
    const limit = await consumeRateLimit(connection, {
        bucketKey: 'test:ip:2',
        limit: 5,
        windowSeconds: 60,
    })

    assert.equal(limit.allowed, true)
    const createIndex = connection.queries.findIndex(({ sql }) => /CREATE TABLE/i.test(sql))
    const insertIndex = connection.queries.findIndex(({ sql }) => /INSERT INTO/.test(sql))
    assert.ok(createIndex > 0 && createIndex < insertIndex)
})
