import test from 'node:test'
import assert from 'node:assert/strict'

import { RATE_LIMIT_TABLE, consumeRateLimit } from '../src/lib/rateLimits.js'

function fakeConnection() {
    const queries = []
    return {
        queries,
        async query(sql, params = []) {
            queries.push({ sql, params })
            if (sql.includes('INSERT INTO')) {
                return { rows: [{ request_count: 1 }] }
            }
            return { rows: [] }
        },
    }
}

test('the counter query requires the provisioned rate limit table', async () => {
    const connection = fakeConnection()
    const limit = await consumeRateLimit(connection, {
        bucketKey: 'test:ip:1',
        limit: 5,
        windowSeconds: 60,
    })

    assert.equal(limit.allowed, true)
    assert.equal(connection.queries.length, 1)
    assert.match(connection.queries[0].sql, new RegExp(`INSERT INTO ${RATE_LIMIT_TABLE}`))
    assert.equal(connection.queries.some(({ sql }) => /CREATE|ALTER TABLE/i.test(sql)), false)
})
