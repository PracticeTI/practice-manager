import { detectDatabaseType } from '../database.js'

const DEFAULT_TABLE = 'patient_report_jobs'

function isSafeSqlIdentifier(value) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value || ''))
}

export function resolveReportQueueTableName() {
    const table = String(process.env.REPORT_QUEUE_TABLE || DEFAULT_TABLE).trim()
    if (!isSafeSqlIdentifier(table)) {
        throw new Error('REPORT_QUEUE_TABLE must be a safe SQL identifier (letters, numbers, underscore)')
    }
    return table
}

export async function ensureReportQueueTable(connection, dbType, table = resolveReportQueueTableName()) {
    if (!isSafeSqlIdentifier(table)) throw new Error('Report queue table must be a safe SQL identifier')
    return { created: false, owned: false }
}

export function reportQueueAvailable() {
    const dbType = detectDatabaseType()
    return dbType === 'postgresql' || dbType === 'mysql'
}
