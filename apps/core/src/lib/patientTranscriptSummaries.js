import { enqueuePatientScribeJob, resolveScribeQueueTableName } from './patientScribeQueue.js'

const DEFAULT_PATIENT_TRANSCRIPT_SUMMARIES_TABLE = 'patient_transcript_summaries'

// Must match FCA_SCRIBE_SUMMARY_STYLE in packages/jobs/src/jobs/scribeWorker.js.
export const FCA_SUMMARY_STYLE = 'fca-functional-capacity'

export const ASSESSMENT_AGENT_STYLES = {
    cansBuilder: 'cans-draft',
    fimBuilder: 'fim-draft',
    whodasBuilder: 'whodas-draft',
}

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

function readPatientAgents(metadata) {
    const source = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}
    const agents = source.patientAgents || source.agents
    return agents && typeof agents === 'object' && !Array.isArray(agents) ? agents : {}
}

/**
 * Which metadata key holds this participant's agent toggles.
 *
 * Records written before the rename keep their agents under `agents`; writing `patientAgents`
 * beside them would hide every agent the older record does not repeat, so the key already in use
 * wins.
 */
export function resolvePatientAgentsKey(metadata) {
    const source = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}
    const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    if (isObject(source.patientAgents)) return 'patientAgents'
    if (isObject(source.agents)) return 'agents'
    return 'patientAgents'
}

export function isAssessmentSummariserEnabled(metadata, agentKey) {
    const agents = readPatientAgents(metadata)
    const snakeKey = String(agentKey || '').replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
    return agents[agentKey] === true || agents[snakeKey] === true
}

export function assessmentAgentConfigSignature(metadata, agentKey) {
    const agents = readPatientAgents(metadata)
    const config = agents[`${agentKey}Config`]
    const source = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
    return JSON.stringify({
        transcriptId: String(source.transcriptId || '').trim(),
        templateId: String(source.templateId || '').trim(),
    })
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

async function findAssessmentTranscript(connection, domain, patientId, transcriptId) {
    const normalizedTranscriptId = Number.parseInt(String(transcriptId || ''), 10)
    if (!Number.isFinite(normalizedTranscriptId) || normalizedTranscriptId <= 0) {
        const result = await connection.query(
            `
                SELECT p.patient_name, p.metadata, t.id AS transcription_id
                FROM patients p
                JOIN patient_transcriptions t
                  ON t.domain = p.domain
                 AND t.patient_id = p.id
                WHERE p.domain = $1
                  AND p.id = $2
                  AND LOWER(COALESCE(t.status, '')) = 'completed'
                  AND COALESCE(t.transcript_text, '') <> ''
                ORDER BY COALESCE(t.updated_at, t.created_at) DESC
                LIMIT 1
            `,
            [domain, patientId]
        )
        return result.rows?.[0] || null
    }

    const result = await connection.query(
        `
            SELECT p.patient_name, p.metadata, t.id AS transcription_id
            FROM patients p
            JOIN patient_transcriptions t
              ON t.domain = p.domain
             AND t.patient_id = p.id
            WHERE p.domain = $1
              AND p.id = $2
              AND t.id = $3
              AND LOWER(COALESCE(t.status, '')) = 'completed'
              AND COALESCE(t.transcript_text, '') <> ''
            LIMIT 1
        `,
        [domain, patientId, normalizedTranscriptId]
    )
    return result.rows?.[0] || null
}

export async function enqueueAssessmentSummaryJobs({
    connection,
    dbType,
    domain,
    patientId,
    patientName = null,
    metadata = null,
    agentKeys = Object.keys(ASSESSMENT_AGENT_STYLES),
    transcriptionId = null,
    eventType = 'assessment_summariser_enabled',
    source = 'one:assessment-agent-toggle',
    forceRedraft = false,
    templateId = '',
}) {
    const agents = readPatientAgents(metadata)
    let queuedCount = 0
    let eligibleCount = 0

    for (const agentKey of agentKeys) {
        const summaryStyle = ASSESSMENT_AGENT_STYLES[agentKey]
        if (!summaryStyle || !isAssessmentSummariserEnabled(metadata, agentKey)) continue

        const config = agents[`${agentKey}Config`]
        const configSource = config && typeof config === 'object' && !Array.isArray(config) ? config : {}
        const configuredTranscriptId = String(configSource.transcriptId || '').trim()
        if (transcriptionId && configuredTranscriptId
            && String(transcriptionId) !== configuredTranscriptId) {
            continue
        }
        const selectedTranscriptId = transcriptionId || configuredTranscriptId || null
        const row = await findAssessmentTranscript(connection, domain, patientId, selectedTranscriptId)
        if (!row) continue

        if (eventType === 'transcript_completed') {
            const existing = await connection.query(
                `
                    SELECT 1
                    FROM ${resolvePatientTranscriptSummariesTableName()} s
                    WHERE s.domain = $1
                      AND s.patient_id = $2
                      AND s.transcription_id = $3
                      AND s.summary_style = $4
                    LIMIT 1
                `,
                [domain, patientId, row.transcription_id, summaryStyle]
            )
            if (existing.rows?.length > 0) continue
        }

        const pending = await connection.query(
            `
                SELECT 1
                FROM ${resolveScribeQueueTableName()} j
                WHERE j.domain = $1
                  AND j.patient_id = $2
                  AND j.transcription_id = $3
                  AND j.status IN ('queued', 'processing')
                  AND ${SCRIBE_JOB_SUMMARY_STYLE_SQL} = $4
                LIMIT 1
            `,
            [domain, patientId, row.transcription_id, summaryStyle]
        )
        if (pending.rows?.length > 0) continue

        eligibleCount += 1

        const result = await enqueuePatientScribeJob({
            connection,
            dbType,
            domain,
            patientId,
            patientName: patientName || row?.patient_name || null,
            metadata,
            transcriptionId: row.transcription_id,
            eventType,
            source,
            forceRedraft,
            scribeConfig: {
                summaryStyle,
                // A template chosen for this request (the practice default the clinician just
                // linked) wins over whatever the participant's agent config holds.
                templateId: String(templateId || configSource.templateId || '').trim(),
                transcriptId: String(row.transcription_id),
            },
        })
        if (result?.success || result?.queued === true) queuedCount += 1
    }

    return { queuedCount, eligibleCount }
}
