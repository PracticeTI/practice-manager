import { detectDatabaseType } from '../database.js'

const DEFAULT_TABLE = 'patient_analysis_jobs'

function isSafeSqlIdentifier(value) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value || ''))
}

export function resolveAnalysisQueueTableName() {
    const table = String(process.env.ANALYSIS_QUEUE_TABLE || DEFAULT_TABLE).trim()
    if (!isSafeSqlIdentifier(table)) {
        throw new Error('ANALYSIS_QUEUE_TABLE must be a safe SQL identifier (letters, numbers, underscore)')
    }
    return table
}

export async function ensureAnalysisQueueTable(connection, dbType, table = resolveAnalysisQueueTableName()) {
    if (!isSafeSqlIdentifier(table)) throw new Error('Analysis queue table must be a safe SQL identifier')
    return { created: false, owned: false }
}

export function analysisQueueAvailable() {
    const dbType = detectDatabaseType()
    return dbType === 'postgresql' || dbType === 'mysql'
}