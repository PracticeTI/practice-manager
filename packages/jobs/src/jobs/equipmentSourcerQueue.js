import { detectDatabaseType } from '../database.js'

const DEFAULT_TABLE = 'patient_equipment_sourcer_jobs'

function isSafeSqlIdentifier(value) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value || ''))
}

export function resolveEquipmentSourcerQueueTableName() {
    const table = String(process.env.EQUIPMENT_SOURCER_QUEUE_TABLE || DEFAULT_TABLE).trim()
    if (!isSafeSqlIdentifier(table)) {
        throw new Error('EQUIPMENT_SOURCER_QUEUE_TABLE must be a safe SQL identifier (letters, numbers, underscore)')
    }
    return table
}

export async function ensureEquipmentSourcerQueueTable(connection, dbType, table = resolveEquipmentSourcerQueueTableName()) {
    if (!isSafeSqlIdentifier(table)) throw new Error('Equipment sourcer queue table must be a safe SQL identifier')
    return { created: false, owned: false }
}

export function equipmentSourcerQueueAvailable() {
    const dbType = detectDatabaseType()
    return dbType === 'postgresql' || dbType === 'mysql'
}