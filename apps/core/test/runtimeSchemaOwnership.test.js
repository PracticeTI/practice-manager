import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
    insertOutboundMessageRow,
    resolveOutboundMessageQueueTable,
} from '../src/lib/outboundMessageQueue.js'

const testDir = path.dirname(fileURLToPath(import.meta.url))
const coreRoot = path.resolve(testDir, '..')
const ddl = /\b(?:(?:CREATE|ALTER|DROP)\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|POLICY|SEQUENCE|SCHEMA|TYPE|EXTENSION)|ENABLE\s+ROW\s+LEVEL\s+SECURITY)\b/i
const allowed = new Set([
    path.join(coreRoot, 'src/lib/migrations.js'),
    path.join(coreRoot, 'src/lib/rlsPolicies.js'),
])
const operatorRoute = /\/api\/database\/(?:migrate(?:-to-attributes)?(?:\/|$)|productions\/|fix-content-id-sequence\/)/

function sourceFiles(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(directory, entry.name)
        if (entry.isDirectory()) return sourceFiles(file)
        return /\.(?:js|jsx|mjs)$/.test(entry.name) ? [file] : []
    })
}

test('normal core modules contain no runtime schema DDL', () => {
    const files = [
        ...sourceFiles(path.join(coreRoot, 'src/lib')),
        ...sourceFiles(path.join(coreRoot, 'src/app/api')),
            ...sourceFiles(path.resolve(coreRoot, '../../packages/jobs/src')),
    ]
    const violations = files.filter((file) => (
        !allowed.has(file)
        && !operatorRoute.test(file.split(path.sep).join('/'))
        && ddl.test(fs.readFileSync(file, 'utf8'))
    ))

    assert.deepEqual(violations, [])
})

test('outbound mail always uses the migration-owned queue table', async () => {
    const previous = process.env.EMAIL_QUEUE_TABLE
    process.env.EMAIL_QUEUE_TABLE = 'custom_outbound_messages'
    const statements = []
    const connection = {
        async query(sql) {
            statements.push(sql)
            return { rows: [{ id: 42 }] }
        },
    }

    try {
        assert.equal(resolveOutboundMessageQueueTable(), 'outbound_messages')
        assert.equal(await insertOutboundMessageRow(connection, {
            toEmail: 'person@example.test',
            payload: { domain: 'example' },
        }), 42)
        assert.equal(statements.length, 1)
        assert.match(statements[0], /INSERT INTO outbound_messages/)
        assert.doesNotMatch(statements[0], ddl)
    } finally {
        if (previous === undefined) delete process.env.EMAIL_QUEUE_TABLE
        else process.env.EMAIL_QUEUE_TABLE = previous
    }
})

test('the retired email queue table override cannot redirect writes', async () => {
    const previous = process.env.EMAIL_QUEUE_TABLE
    process.env.EMAIL_QUEUE_TABLE = 'outbound messages;'
    const statements = []
    const connection = {
        async query(sql) {
            statements.push(sql)
            return { rows: [{ id: 42 }] }
        },
    }

    try {
        assert.equal(await insertOutboundMessageRow(connection, { toEmail: 'person@example.test' }), 42)
        assert.match(statements[0], /INSERT INTO outbound_messages/)
    } finally {
        if (previous === undefined) delete process.env.EMAIL_QUEUE_TABLE
        else process.env.EMAIL_QUEUE_TABLE = previous
    }
})
