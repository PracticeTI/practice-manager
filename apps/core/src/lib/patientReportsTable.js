import { isDdlPermissionError, runOptionalDdl, whenTablesMissing } from './pgOptionalDdl.js'

/**
 * Formal patient report and working-draft tables.
 *
 * The schema of record is `npm run db:init`; this initialiser exists for installs that
 * never ran it. `CREATE TABLE IF NOT EXISTS` still needs CREATE on `public`, which the
 * constrained runtime role deliberately does not hold, so an already-provisioned
 * database must issue no DDL from a request.
 */

function getReportTableSchemaStatements(table, dbType) {
    if (dbType === 'postgresql') {
        return {
            create: `
            CREATE TABLE IF NOT EXISTS ${table} (
                id BIGSERIAL PRIMARY KEY,
                domain VARCHAR(100) NOT NULL,
                patient_id BIGINT NOT NULL,
                patient_name TEXT,
                report_markdown TEXT NOT NULL,
                source_notes TEXT,
                transcript_count INTEGER NOT NULL DEFAULT 0,
                source_metadata_json TEXT NOT NULL DEFAULT '{}',
                last_job_id BIGINT,
                status VARCHAR(32) NOT NULL DEFAULT 'ready',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                CONSTRAINT ${table}_domain_patient_unique UNIQUE (domain, patient_id)
            )
        `,
            indexes: [
                `CREATE INDEX IF NOT EXISTS ${table}_domain_patient_idx ON ${table} (domain, patient_id)`,
                `CREATE INDEX IF NOT EXISTS ${table}_updated_idx ON ${table} (updated_at)`
            ]
        }
    }

    throw new Error(`Unsupported database type for patient reports: ${dbType}`)
}

function getReportDraftTableSchemaStatements(table, dbType) {
    if (dbType === 'postgresql') {
        return {
            create: `
            CREATE TABLE IF NOT EXISTS ${table} (
                id BIGSERIAL PRIMARY KEY,
                domain VARCHAR(100) NOT NULL,
                patient_id BIGINT,
                patient_name TEXT,
                report_markdown TEXT NOT NULL,
                source_notes TEXT,
                transcript_count INTEGER NOT NULL DEFAULT 0,
                source_metadata_json TEXT NOT NULL DEFAULT '{}',
                last_job_id BIGINT,
                status VARCHAR(32) NOT NULL DEFAULT 'ready',
                created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            )
        `,
            indexes: [
                `CREATE INDEX IF NOT EXISTS ${table}_domain_patient_idx ON ${table} (domain, patient_id)`,
                `CREATE INDEX IF NOT EXISTS ${table}_updated_idx ON ${table} (updated_at)`,
                // A patient keeps a single working draft: the in-progress save that is not tied to
                // a report job. Generated reports (last_job_id set) keep their own history.
                `CREATE UNIQUE INDEX IF NOT EXISTS ${table}_working_draft_unique ON ${table} (domain, patient_id) WHERE last_job_id IS NULL`
            ]
        }
    }

    throw new Error(`Unsupported database type for patient report drafts: ${dbType}`)
}

// Working drafts used to be appended on every builder save, so a patient could end up with
// dozens of near-identical rows. Collapse each patient to its newest working draft before the
// unique index is built; generated reports (last_job_id set) are left untouched.
async function pruneDuplicateWorkingDrafts(connection, dbType, table) {
    if (dbType !== 'postgresql') return

    await connection.query(
        `
            DELETE FROM ${table} AS drafts
            WHERE drafts.last_job_id IS NULL
              AND drafts.id <> (
                  SELECT keep.id
                  FROM ${table} AS keep
                  WHERE keep.last_job_id IS NULL
                    AND keep.domain = drafts.domain
                    AND keep.patient_id IS NOT DISTINCT FROM drafts.patient_id
                  ORDER BY keep.updated_at DESC, keep.id DESC
                  LIMIT 1
              )
        `
    )
}

export async function ensureFormalReportsTable(connection, dbType, table) {
    const schema = getReportTableSchemaStatements(table, dbType)

    await whenTablesMissing(connection, [table], async () => {
        await connection.query(schema.create)
    })

    for (const indexStatement of schema.indexes) {
        await runOptionalDdl(connection, indexStatement)
    }
}

export async function ensureReportDraftsTable(connection, dbType, table) {
    const schema = getReportDraftTableSchemaStatements(table, dbType)

    await whenTablesMissing(connection, [table], async () => {
        await connection.query(schema.create)
    })

    await pruneDuplicateWorkingDrafts(connection, dbType, table)

    for (const indexStatement of schema.indexes) {
        await runOptionalDdl(connection, indexStatement)
    }

    // The builder can save a draft without a patient, so patient_id must be nullable.
    // `ALTER TABLE` needs table ownership even when the column already is.
    try {
        if (dbType === 'postgresql') {
            await connection.query(`ALTER TABLE ${table} ALTER COLUMN patient_id DROP NOT NULL`)
        }
    } catch (error) {
        // A constrained role cannot apply this, and the column is already nullable there.
        if (!isDdlPermissionError(error)) {
            console.warn('Could not make patient_id nullable:', String(error?.message || ''))
        }
    }
}
