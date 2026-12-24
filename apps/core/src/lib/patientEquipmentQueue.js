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

export function isEquipmentSourcerEnabled(metadata) {
    const agents = metadata?.patientAgents || metadata?.agents
    return Boolean(agents && typeof agents === 'object' && !Array.isArray(agents) && agents.equipmentSourcer === true)
}

export async function enqueueEquipmentSourcerJob({ connection, dbType, patientId, patientName, domain, metadata, eventType = 'equipment_sourcer_enabled', source = 'one:patient-agent-toggle' }) {
    if (dbType !== 'postgresql') {
        throw new Error(`Unsupported database type for Equipment Sourcer queue: ${dbType}`)
    }

    const table = resolveEquipmentSourcerQueueTableName()
    const payload = JSON.stringify({ domain, patientId, patientName, metadata, source })

    const result = await connection.query(
        `INSERT INTO ${table} (status, domain, patient_id, patient_name, event_type, requested_action, payload_json, attempts, created_at, updated_at)
         VALUES ('queued', $1, $2, $3, $4, 'source_equipment_suggestions', $5, 0, NOW(), NOW()) RETURNING id`,
        [domain, patientId, patientName || null, eventType, payload]
    )
    return { success: true, queued: true, id: result.rows?.[0]?.id || null, requestedAction: 'source_equipment_suggestions' }
}