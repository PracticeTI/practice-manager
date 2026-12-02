import assert from 'node:assert/strict'
import test from 'node:test'
import {
    getConfig,
    resolveInboundEmailTableName,
    ensureInboundEmailTable,
    inferInboundDomain,
    syncResendInbox
} from '../src/jobs/inboundEmailWorker.js'

test('resolveInboundEmailTableName returns default when env unset', () => {
    delete process.env.INBOUND_EMAIL_TABLE
    delete process.env.INBOUND_MESSAGES_TABLE
    assert.equal(resolveInboundEmailTableName(), 'inbound_messages')
})

test('getConfig returns valid defaults and honors environment overrides', () => {
    process.env.EMAIL_WORKER_ENABLED = 'true'
    process.env.INBOUND_EMAIL_WORKER_ENABLED = 'true'
    const config = getConfig()
    assert.equal(config.enabled, true)
    assert.equal(config.table, 'inbound_messages')
    assert.equal(config.batchSize, 10)
    assert.equal(config.pollSeconds, 200)
    assert.equal(config.maxAttempts, 5)
})

test('ensureInboundEmailTable executes expected postgres DDL on a database without the table', async () => {
    const executedQueries = []
    const mockConnection = {
        query: async (sql) => {
            executedQueries.push(sql)
            // The existence probe decides whether any DDL runs at all; a provisioned
            // database issues none. See src/pgOptionalDdl.js.
            if (String(sql).includes('to_regclass')) return { rows: [{ name: 'inbound_messages' }] }
            return { rows: [] }
        }
    }

    await ensureInboundEmailTable(mockConnection, 'postgresql', 'inbound_messages')
    const combinedSql = executedQueries.join('\n')
    assert.ok(combinedSql.includes('CREATE TABLE IF NOT EXISTS inbound_messages'))
    assert.ok(combinedSql.includes('status VARCHAR(32)'))
    assert.ok(combinedSql.includes('from_email VARCHAR(320)'))
    assert.ok(combinedSql.includes('to_email VARCHAR(320)'))
    assert.ok(combinedSql.includes('payload_json JSONB'))
    assert.ok(combinedSql.includes('ENABLE ROW LEVEL SECURITY'))
})

test('inferInboundDomain files a dotted recipient under its practice prefix', () => {
    const known = new Set(['westsideot', 'southeastot', 'default'])
    assert.equal(
        inferInboundDomain('westsideot.sourcing@mail.asentic.au', null, known),
        'westsideot'
    )
    assert.equal(
        inferInboundDomain('southeastot-contact@mail.asentic.au', null, known),
        'southeastot'
    )
})

test('inferInboundDomain ignores a prefix that names no known practice', () => {
    const known = new Set(['westsideot'])
    assert.equal(inferInboundDomain('billing@mail.asentic.au', null, known), 'default')
})

test('inferInboundDomain prefers an explicit domain from the payload', () => {
    const known = new Set(['westsideot'])
    assert.equal(
        inferInboundDomain('westsideot.sourcing@mail.asentic.au', 'trafford', known),
        'trafford'
    )
})

test('inferInboundDomain matches a practice named in the recipient host', () => {
    const known = new Set(['westsideot'])
    assert.equal(inferInboundDomain('inbox@westsideot.mail.asentic.au', null, known), 'westsideot')
})

test('syncResendInbox files a received email under the practice in its recipient', async () => {
    const originalFetch = globalThis.fetch
    process.env.EMAIL_RESEND_API_KEY = 'test-key'

    globalThis.fetch = async () => {
        return {
            ok: true,
            json: async () => ({
                data: [{
                    id: 'received-1',
                    from: 'mike@asentic.au',
                    to: ['westsideot.sourcing@mail.asentic.au'],
                    subject: 'Re: Quote request',
                    text: 'Thanks'
                }]
            })
        }
    }

    const inserts = []
    const mockConnection = {
        query: async (sql, params) => {
            if (sql.includes('domain_settings')) {
                return { rows: [{ domain: 'westsideot' }, { domain: 'asentic' }] }
            }
            inserts.push(params)
            return { rows: [{ id: 1 }] }
        }
    }

    try {
        const result = await syncResendInbox(mockConnection, 'postgresql', { table: 'inbound_messages' })
        assert.equal(result.synced, 1)
        assert.equal(inserts.length, 1)
        // params: from, to, domain, subject, text, html, payload, category, providerMessageId
        assert.equal(inserts[0][2], 'westsideot')
    } finally {
        globalThis.fetch = originalFetch
        delete process.env.EMAIL_RESEND_API_KEY
    }
})

test('syncResendInbox never reads the sent-mail endpoint', async () => {
    const originalFetch = globalThis.fetch
    process.env.EMAIL_RESEND_API_KEY = 'test-key'

    const fetchedUrls = []
    globalThis.fetch = async (url) => {
        fetchedUrls.push(String(url))
        return { ok: true, json: async () => ({ data: [] }) }
    }

    try {
        await syncResendInbox({ query: async () => ({ rows: [] }) }, 'postgresql', { table: 'inbound_messages' })
        assert.deepEqual(fetchedUrls, ['https://api.resend.com/emails/receiving'])
    } finally {
        globalThis.fetch = originalFetch
        delete process.env.EMAIL_RESEND_API_KEY
    }
})

test('ensureInboundEmailTable issues no schema DDL when the table already exists', async () => {
    const executedQueries = []
    const mockConnection = {
        query: async (sql) => {
            executedQueries.push(sql)
            if (String(sql).includes('to_regclass')) return { rows: [] }
            const error = new Error('permission denied for schema public')
            error.code = '42501'
            throw error
        }
    }

    await ensureInboundEmailTable(mockConnection, 'postgresql', 'inbound_messages')

    const ddl = executedQueries.filter((sql) => !String(sql).includes('to_regclass'))
    assert.deepEqual(ddl.filter((sql) => /CREATE\s+TABLE/i.test(sql)), [])
})
