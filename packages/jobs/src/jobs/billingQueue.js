import { detectDatabaseType } from '../database.js'

const DEFAULT_TABLE = 'patient_billing_jobs'

function isSafeSqlIdentifier(value) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value || ''))
}

export function resolveBillingQueueTableName() {
    const table = String(process.env.BILLING_QUEUE_TABLE || DEFAULT_TABLE).trim()
    if (!isSafeSqlIdentifier(table)) {
        throw new Error('BILLING_QUEUE_TABLE must be a safe SQL identifier (letters, numbers, underscore)')
    }
    return table
}

export async function ensureBillingQueueTable(connection, dbType, table = resolveBillingQueueTableName()) {
    if (!isSafeSqlIdentifier(table)) throw new Error('Billing queue table must be a safe SQL identifier')
    return { created: false, owned: false }
}

export function billingQueueAvailable() {
    const dbType = detectDatabaseType()
    return dbType === 'postgresql' || dbType === 'mysql'
}
