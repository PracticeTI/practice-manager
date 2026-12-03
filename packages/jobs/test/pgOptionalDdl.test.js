import test from 'node:test'
import assert from 'node:assert/strict'

import { ensureTableSchema, isDdlPermissionError, missingTables, runOptionalDdl } from '../src/pgOptionalDdl.js'
import { ensureReportQueueTable } from '../src/jobs/reportQueue.js'
import { ensurePermissiveRowLevelSecurity } from '../src/jobs/postgresRls.js'

function refused(message = 'permission denied for schema public') {
    const error = new Error(message)
    error.code = '42501'
    return error
}

function isProbe(sql) {
    return String(sql).includes('to_regclass')
}

/**
 * A connection for a database whose tables already exist, reached with a login that
 * holds USAGE on `public` but no CREATE — the posture of a hosted runtime role.
 */
function provisionedConnection({ tableMissing = false, refusal = refused() } = {}) {
    const queries = []
    return {
        queries,
        async query(sql) {
            queries.push(sql)
            if (isProbe(sql)) return { rows: tableMissing ? [{ name: 'patient_report_jobs' }] : [] }
            throw refusal
        },
    }
}

test('a provisioned table is never created again by a worker', async () => {
    const connection = provisionedConnection()

    await ensureReportQueueTable(connection, 'postgresql', 'patient_report_jobs')

    const ddl = connection.queries.filter((sql) => !isProbe(sql))
    assert.deepEqual(
        ddl.filter((sql) => /CREATE\s+TABLE/i.test(sql)),
        [],
        'CREATE TABLE IF NOT EXISTS needs CREATE on the schema even when the table exists'
    )
})

test('column and index upgrades are skipped instead of failing the cycle', async () => {
    const connection = provisionedConnection()

    const result = await ensureReportQueueTable(connection, 'postgresql', 'patient_report_jobs')

    assert.equal(result.created, false)
    assert.equal(result.owned, false)
    assert.ok(connection.queries.some((sql) => sql.startsWith('ALTER TABLE')))
})

test('a missing table is still created, and a refusal there is a real error', async () => {
    const queries = []
    const connection = {
        async query(sql) {
            queries.push(sql)
            if (isProbe(sql)) return { rows: [{ name: 'patient_report_jobs' }] }
            return { rows: [] }
        },
    }

    const result = await ensureTableSchema(connection, 'postgresql', 'patient_report_jobs', {
        create: 'CREATE TABLE IF NOT EXISTS patient_report_jobs (id bigint)',
        indexes: [],
    })

    assert.equal(result.created, true)
    assert.ok(queries.some((sql) => /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+patient_report_jobs/i.test(sql)))
})

test('a failure that is not a privilege refusal still reaches the caller', async () => {
    const connection = provisionedConnection({ refusal: new Error('syntax error at or near "INDEX"') })

    await assert.rejects(
        () => ensureTableSchema(connection, 'postgresql', 'patient_report_jobs', {
            create: 'CREATE TABLE IF NOT EXISTS patient_report_jobs (id bigint)',
            indexes: ['CREATE INDEX ON patient_report_jobs (id)'],
        }),
        /syntax error/
    )
})

test('MySQL keeps the unconditional create it has always used', async () => {
    const queries = []
    const connection = {
        async query(sql) {
            queries.push(sql)
            return { rows: [] }
        },
    }

    await ensureTableSchema(connection, 'mysql', 'patient_report_jobs', {
        create: 'CREATE TABLE IF NOT EXISTS patient_report_jobs (id bigint)',
        indexes: [],
    })

    assert.ok(queries.some((sql) => /CREATE\s+TABLE/i.test(sql)))
    assert.equal(queries.some(isProbe), false, 'the probe is PostgreSQL-only')
})

test('a worker that does not own the table leaves the policy to db:init', async () => {
    const connection = provisionedConnection()

    const applied = await ensurePermissiveRowLevelSecurity(connection, 'patient_analysis')

    assert.equal(applied, false)
})

test('runOptionalDdl reports whether the statement ran', async () => {
    const applied = await runOptionalDdl({ async query() { return { rows: [] } } }, 'ALTER TABLE t ADD COLUMN c int')
    assert.equal(applied, true)

    const skipped = await runOptionalDdl(provisionedConnection(), 'ALTER TABLE t ADD COLUMN c int')
    assert.equal(skipped, false)
})

test('owner-check refusals are recognised by code and by message', () => {
    assert.equal(isDdlPermissionError(refused()), true)
    assert.equal(isDdlPermissionError(new Error('must be owner of table patient_reports')), true)
    assert.equal(isDdlPermissionError(new Error('relation "x" does not exist')), false)
    assert.equal(isDdlPermissionError(null), false)
})

test('the existence probe asks PostgreSQL for exactly the missing tables', async () => {
    const queries = []
    const connection = {
        async query(sql) {
            queries.push(sql)
            return { rows: [{ name: 'patient_report_jobs' }] }
        },
    }

    const missing = await missingTables(connection, ['patient_report_jobs', 'patient_analysis'])

    assert.deepEqual(missing, ['patient_report_jobs'])
    assert.match(queries[0], /to_regclass\('public\.' \|\| quote_ident\(name\)\) IS NULL/)
})
