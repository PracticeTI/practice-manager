import { enqueuePatientScribeJob, resolveScribeQueueTableName } from './patientScribeQueue.js'

const DEFAULT_PATIENT_TRANSCRIPT_SUMMARIES_TABLE = 'patient_transcript_summaries'

// Must match FCA_SCRIBE_SUMMARY_STYLE in packages/jobs/src/jobs/scribeWorker.js.
export const FCA_SUMMARY_STYLE = 'fca-functional-capacity'

function isSafeSqlIdentifier(value) {
    return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(value || ''))
}

export function resolvePatientTranscriptSummariesTableName() {
    const table = String(process.env.PATIENT_TRANSCRIPT_SUMMARIES_TABLE || DEFAULT_PATIENT_TRANSCRIPT_SUMMARIES_TABLE).trim()
    if (!isSafeSqlIdentifier(table)) {
        throw new Error('PATIENT_TRANSCRIPT_SUMMARIES_TABLE must be a safe SQL identifier (letters, numbers, underscore)')
    }
    return table
}

// `payload_json` is a TEXT column, and a few historical queue rows hold payloads that are not
// valid JSON (an unescaped backslash carried over from imported patient text). Casting with
// `::jsonb` raises "invalid input syntax for type json" for the whole statement, so the job's
// own style is read out of the payload text instead. The job-level `scribeConfig` is written
// after `metadata` (which carries the patient's own copy), so the last match governs the job.
export const SCRIBE_JOB_SUMMARY_STYLE_SQL = `COALESCE((
                    SELECT style_match[1]
                    FROM regexp_matches(j.payload_json, '"scribeConfig"\\s*:\\s*\\{[^{}]*?"summaryStyle"\\s*:\\s*"([^"]*)"', 'g')
                        WITH ORDINALITY AS style_matches(style_match, style_order)
                    ORDER BY style_order DESC
                    LIMIT 1
                ), 'topic-bullets-third-person')`

export function isFcaSummariserEnabled(metadata) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false

    const patientAgents = metadata.patientAgents
    if (patientAgents && typeof patientAgents === 'object' && !Array.isArray(patientAgents)) {
        return patientAgents.fcaSummariser === true || patientAgents.fca_summariser === true
    }

    const legacyAgents = metadata.agents
    if (legacyAgents && typeof legacyAgents === 'object' && !Array.isArray(legacyAgents)) {
        return legacyAgents.fcaSummariser === true || legacyAgents.fca_summariser === true
    }

    return false
}

// Transcripts that still need an FCA-style summary. A transcript with an in-flight job for the
// same style is skipped so repeated prepare/save requests cannot queue duplicate work.
export async function fetchTranscriptsMissingFcaSummaryPostgres(connection, domain, patientId) {
    const queueTable = resolveScribeQueueTableName()
    const summariesTable = resolvePatientTranscriptSummariesTableName()
    const result = await connection.query(
        `
            SELECT p.patient_name, p.metadata, t.id AS transcription_id
            FROM patients p
            JOIN patient_transcriptions t
              ON t.domain = p.domain
             AND t.patient_id = p.id
            LEFT JOIN ${summariesTable} s
              ON s.domain = p.domain
             AND s.transcription_id = t.id
             AND s.summary_style = $3
            WHERE p.domain = $1
              AND p.id = $2
              AND LOWER(COALESCE(t.status, '')) = 'completed'
              AND COALESCE(t.transcript_text, '') <> ''
              AND s.id IS NULL
              AND NOT EXISTS (
                    SELECT 1
                    FROM ${queueTable} j
                    WHERE j.domain = p.domain
                      AND j.transcription_id = t.id
                      AND j.status IN ('queued', 'processing')
                      AND ${SCRIBE_JOB_SUMMARY_STYLE_SQL} = $3
              )
            ORDER BY COALESCE(t.updated_at, t.created_at) DESC
            LIMIT 20
        `,
        [domain, patientId, FCA_SUMMARY_STYLE]
    )
    return result.rows || []
}

export async function enqueueFcaSummaryJobs({
    connection,
    dbType,
    domain,
    patientId,
    patientName = null,
    metadata = null,
    source = 'one:fca-summary-prepare',
    eventType = 'fca_summary_prereq',
}) {
    const rows = await fetchTranscriptsMissingFcaSummaryPostgres(connection, domain, patientId)

    let queuedCount = 0
    for (const row of rows) {
        const result = await enqueuePatientScribeJob({
            connection,
            dbType,
            domain,
            patientId,
            patientName: patientName || row?.patient_name || null,
            metadata: metadata || row?.metadata || null,
            transcriptionId: row?.transcription_id,
            eventType,
            source,
            scribeConfig: { summaryStyle: FCA_SUMMARY_STYLE },
        })
        if (result?.success || result?.queued === true) queuedCount += 1
    }

    return { queuedCount, eligibleCount: rows.length }
}
