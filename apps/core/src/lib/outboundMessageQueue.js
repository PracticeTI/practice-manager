// Shared schema handling for the outbound email queue (`outbound_messages`).
//
// The queue is written by this app (contact form / domain delivery tests) and by
// the email worker in the `two` project, so the table definition has to stay
// identical in both places.

const DEFAULT_QUEUE_TABLE = 'outbound_messages'

function isSafeSqlIdentifier(value) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value || ''))
}

export function resolveOutboundMessageQueueTable() {
    const table = DEFAULT_QUEUE_TABLE
    if (!isSafeSqlIdentifier(table)) {
        throw new Error('Outbound message queue table must be a safe SQL identifier')
    }
    return table
}

/**
 * Queue a message straight into the local table. Used as the fallback when the
 * domain backend cannot be reached, so the email is still delivered by the
 * worker picking the row up later instead of being dropped.
 */
export async function insertOutboundMessageRow(connection, message) {
    if (!connection) throw new Error('Database connection is required')

    const table = resolveOutboundMessageQueueTable()

    const values = [
        message?.toEmail,
        String(message?.category || 'generic').trim() || 'generic',
        String(message?.payload?.domain || '').trim() || null,
        message?.subject || null,
        message?.text || null,
    ]
    const payloadJson = JSON.stringify(message?.payload && typeof message.payload === 'object' ? message.payload : {})

    try {
        const result = await connection.query(
            `INSERT INTO ${table} (status, to_email, category, domain, subject, text_body, html_body, payload_json, attempts, created_at, updated_at)
             VALUES ('queued', $1, $2, $3, $4, $5, $6, $7, 0, NOW(), NOW()) RETURNING id`,
            [...values, message?.html || null, payloadJson]
        )
        return result?.rows?.[0]?.id ?? null
    } catch (error) {
        const reason = String(error?.message || '').toLowerCase()
        if (!reason.includes('html_body')) throw error

        const result = await connection.query(
            `INSERT INTO ${table} (status, to_email, category, domain, subject, text_body, payload_json, attempts, created_at, updated_at)
             VALUES ('queued', $1, $2, $3, $4, $5, $6, 0, NOW(), NOW()) RETURNING id`,
            [...values, payloadJson]
        )
        return result?.rows?.[0]?.id ?? null
    }
}
