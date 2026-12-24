/**
 * Local-database fallbacks for patient report/billing job queues.
 *
 * When the domain backend (`two`) is unreachable, these helpers write the job
 * straight into the same queue tables the `two` workers poll, so the work is
 * not lost while the backend is offline. Store-and-forward only — the actual
 * job is still processed by the `two` worker once it is back.
 *
 * Postgres-only, matching the other local queue fallbacks in this codebase.
 */

export const DEFAULT_REPORT_QUEUE_TABLE = 'patient_report_jobs'
export const DEFAULT_BILLING_QUEUE_TABLE = 'patient_billing_jobs'

function isSafeSqlIdentifier(value) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value || ''))
}

function resolveQueueTableName(configuredValue, fallbackTable, envName) {
    const table = String(configuredValue || fallbackTable).trim()
    if (!isSafeSqlIdentifier(table)) {
        throw new Error(`${envName} must be a safe SQL identifier (letters, numbers, underscore)`)
    }
    return table
}

export function resolveReportQueueTableName() {
    return resolveQueueTableName(process.env.REPORT_QUEUE_TABLE, DEFAULT_REPORT_QUEUE_TABLE, 'REPORT_QUEUE_TABLE')
}

export function resolveBillingQueueTableName() {
    return resolveQueueTableName(process.env.BILLING_QUEUE_TABLE, DEFAULT_BILLING_QUEUE_TABLE, 'BILLING_QUEUE_TABLE')
}

/**
 * Store a report job in the local queue when the domain backend is unavailable.
 */
export async function enqueuePatientReportJobLocalFallback({ connection, patientId, patientName, domain, metadata, aiUsage, eventType, source }) {
    const table = resolveReportQueueTableName()

    const payload = {
        domain,
        patientId,
        patientName,
        metadata,
        aiUsage,
        source: String(source || 'one:patient-agent-toggle') + ':local-db-fallback'
    }

    const result = await connection.query(
        `
    INSERT INTO ${table} (
      status,
      domain,
      patient_id,
      patient_name,
      event_type,
      requested_action,
      payload_json,
      attempts,
      created_at,
      updated_at
    ) VALUES (
      'queued',
      $1,
      $2,
      $3,
      $4,
      'create_or_edit',
      $5,
      0,
      NOW(),
      NOW()
    )
    RETURNING id
  `,
        [domain, patientId, patientName || null, eventType || 'reporting_enabled', JSON.stringify(payload)]
    )

    return {
        success: true,
        queued: true,
        id: result?.rows?.[0]?.id || null,
        domain,
        patientId,
        requestedAction: 'create_or_edit',
        source: 'local-db-fallback'
    }
}

/**
 * Store a billing job in the local queue when the domain backend is unavailable.
 */
export async function enqueuePatientBillingJobLocalFallback({ connection, patientId, patientName, domain, metadata, eventType, source }) {
    const table = resolveBillingQueueTableName()

    const payload = {
        domain,
        patientId,
        patientName,
        metadata,
        source: String(source || 'one:patient-agent-toggle') + ':local-db-fallback'
    }

    const result = await connection.query(
        `
    INSERT INTO ${table} (
      status,
      domain,
      patient_id,
      patient_name,
      event_type,
      requested_action,
      payload_json,
      attempts,
      created_at,
      updated_at
    ) VALUES (
      'queued',
      $1,
      $2,
      $3,
      $4,
      'generate_draft_invoice',
      $5,
      0,
      NOW(),
      NOW()
    )
    RETURNING id
  `,
        [domain, patientId, patientName || null, eventType || 'billing_enabled', JSON.stringify(payload)]
    )

    return {
        success: true,
        queued: true,
        id: result?.rows?.[0]?.id || null,
        domain,
        patientId,
        requestedAction: 'generate_draft_invoice',
        source: 'local-db-fallback'
    }
}
