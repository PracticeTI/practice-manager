import test from 'node:test'
import assert from 'node:assert/strict'

import { ensureFormalReportsTable, ensureReportDraftsTable } from '../src/lib/patientReportsTable.js'

function refused(message = 'permission denied for schema public') {
    const error = new Error(message)
    error.code = '42501'
    return error
}

// The table-existence probe issues this statement; anything else is DDL or DML.
function isProbe(sql) {
    return String(sql).includes('to_regclass')
}

function provisionedConnection() {
    const queries = []
    return {
        queries,
        async query(sql) {
            queries.push(String(sql))
            if (isProbe(sql)) return { rows: [] }
            if (/^\s*DELETE\s+FROM/i.test(sql)) return { rows: [] }
            throw refused()
        },
    }
}

function createdTables(queries) {
    return queries.filter((sql) => /CREATE\s+TABLE/i.test(sql))
}

test('a provisioned reports table is never created again by the runtime', async () => {
    const connection = provisionedConnection()

    await ensureFormalReportsTable(connection, 'postgresql', 'patient_reports')

    assert.deepEqual(
        createdTables(connection.queries),
        [],
        'CREATE TABLE IF NOT EXISTS needs CREATE on the schema, which the runtime role does not hold'
    )
})

test('the reports route survives a role that cannot create its indexes or alter the table', async () => {
    const connection = provisionedConnection()

    await ensureFormalReportsTable(connection, 'postgresql', 'patient_reports')
    await ensureReportDraftsTable(connection, 'postgresql', 'patient_report_drafts')

    assert.deepEqual(createdTables(connection.queries), [])
    // The work was still attempted and each refusal was tolerated rather than
    // failing the report request that follows.
    assert.ok(connection.queries.some((sql) => sql.includes('patient_reports_domain_patient_idx')))
    assert.ok(connection.queries.some((sql) => sql.includes('patient_report_drafts_working_draft_unique')))
    assert.ok(connection.queries.some((sql) => sql.includes('ALTER COLUMN patient_id DROP NOT NULL')))
})

test('a missing reports table is still created', async () => {
    const queries = []
    const connection = {
        async query(sql) {
            queries.push(String(sql))
            if (isProbe(sql)) return { rows: [{ name: 'patient_reports' }] }
            return { rows: [] }
        },
    }

    await ensureFormalReportsTable(connection, 'postgresql', 'patient_reports')

    assert.ok(queries.some((sql) => /CREATE TABLE IF NOT EXISTS patient_reports\b/.test(sql)))
})

test('a missing drafts table is created before the duplicate prune runs', async () => {
    const queries = []
    const connection = {
        async query(sql) {
            queries.push(String(sql))
            if (isProbe(sql)) return { rows: [{ name: 'patient_report_drafts' }] }
            return { rows: [] }
        },
    }

    await ensureReportDraftsTable(connection, 'postgresql', 'patient_report_drafts')

    const createIndex = queries.findIndex((sql) => /CREATE TABLE IF NOT EXISTS patient_report_drafts\b/.test(sql))
    const pruneIndex = queries.findIndex((sql) => /DELETE\s+FROM/i.test(sql))
    assert.ok(createIndex >= 0, 'the missing table is created')
    assert.ok(pruneIndex > createIndex, 'the prune only runs against a table that exists')
})

test('a failure that is not a privilege refusal still reaches the caller', async () => {
    const connection = {
        async query(sql) {
            if (isProbe(sql)) return { rows: [{ name: 'patient_reports' }] }
            throw new Error('syntax error at or near "CREATE"')
        },
    }

    await assert.rejects(
        () => ensureFormalReportsTable(connection, 'postgresql', 'patient_reports'),
        /syntax error/
    )
})
