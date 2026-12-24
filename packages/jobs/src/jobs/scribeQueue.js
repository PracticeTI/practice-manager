import { detectDatabaseType } from '../database.js'

const DEFAULT_TABLE = 'patient_transcript_scribe_jobs'

function isSafeSqlIdentifier(value) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value || ''))
}

export function resolveScribeQueueTableName() {
    const table = String(process.env.SCRIBE_QUEUE_TABLE || DEFAULT_TABLE).trim()
    if (!isSafeSqlIdentifier(table)) {
        throw new Error('SCRIBE_QUEUE_TABLE must be a safe SQL identifier (letters, numbers, underscore)')
    }
    return table
}

export async function ensureScribeQueueTable(connection, dbType, table = resolveScribeQueueTableName()) {
    if (!isSafeSqlIdentifier(table)) throw new Error('Scribe queue table must be a safe SQL identifier')
    return { created: false, owned: false }
}

export async function ensureScribeQueueTableForCurrentDb(connection, table = resolveScribeQueueTableName()) {
    const dbType = detectDatabaseType()
    await ensureScribeQueueTable(connection, dbType, table)
}
