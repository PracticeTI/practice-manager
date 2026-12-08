import { NextResponse } from 'next/server'
import { detectDatabaseType } from '@/lib/database'
import { verifyAdminToken } from '@/lib/auth'
import { getDomainBoundConnection } from '@/lib/domainScopedConnection'
import { WORKER_DEFINITIONS } from '@/lib/aiWorkers'
import { resolveAssessmentAgentKey, resolveScribeQueueTableName } from '@/lib/patientScribeQueue'
import { readReportSettingsForDomain, writeReportSettingsForDomain } from '@/lib/reportSettingsStore'
import { listTemplateLibraryTemplates } from '@/lib/templateLibraryServer'
import { normalizeAssessmentTemplates, resolveAssessmentTemplateId } from '@/lib/assessmentTemplates'
import { TEMPLATE_LIBRARY_ID_PREFIX } from '@/lib/templateLibrary'
import {
    ASSESSMENT_AGENT_STYLES,
    enqueueAssessmentSummaryJobs,
    isAssessmentSummariserEnabled,
    resolvePatientAgentsKey,
    SCRIBE_JOB_SUMMARY_STYLE_SQL,
} from '@/lib/patientTranscriptSummaries'

function normalizeDomain(value) {
    return String(value || '').trim().toLowerCase()
}

function normalizePatientId(value) {
    if (value === null || value === undefined || value === '') return null
    const parsed = Number.parseInt(String(value || ''), 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function parseJsonObject(value) {
    if (!value) return null
    if (typeof value === 'object' && !Array.isArray(value)) return value
    try {
        const parsed = JSON.parse(value)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch {
        return null
    }
}

async function resolveRequestContext(request) {
    const authHeader = request.headers.get('Authorization') || ''
    if (!authHeader.startsWith('Bearer ')) {
        return { error: 'Missing Authorization header', status: 401 }
    }

    const token = authHeader.replace('Bearer ', '').trim()
    if (!token) return { error: 'Missing auth token', status: 401 }

    const adminUser = await verifyAdminToken(token)
    if (!adminUser) return { error: 'Invalid auth token', status: 401 }

    return { user: adminUser, domain: normalizeDomain(adminUser?.domain) }
}

/** The agent card name the practice sees, so the builder can name who it is asking. */
function resolveAgentLabel(agentKey) {
    const worker = WORKER_DEFINITIONS.find((entry) => entry.key === agentKey)
    return worker?.label || 'assessment agent'
}

async function fetchPatientContext(connection, domain, patientId) {
    const result = await connection.query(
        'SELECT patient_name, metadata FROM patients WHERE domain = $1 AND id = $2 LIMIT 1',
        [domain, patientId]
    )
    const row = result.rows?.[0] || null
    return {
        patientName: String(row?.patient_name || '').trim(),
        metadata: parseJsonObject(row?.metadata) || {},
    }
}

/**
 * Switches an assessment agent on for one participant.
 *
 * A clinician asking for an assessment from the report builder has already decided they want it,
 * so sending them to another screen to flip a toggle first is friction for no benefit. Writes the
 * key the patient already uses (the current `patientAgents` or the older `agents`) so switching
 * here does not read as switching every other agent off.
 */
async function enableAssessmentAgent(connection, domain, patientId, metadata, agentKey) {
    const source = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}
    const agentsKey = resolvePatientAgentsKey(metadata)

    await connection.query(
        `
            UPDATE patients
            SET metadata = jsonb_set(
                    COALESCE(metadata::jsonb, '{}'::jsonb),
                    ARRAY[$3::text],
                    COALESCE(metadata::jsonb -> $3::text, '{}'::jsonb) || jsonb_build_object($4::text, to_jsonb(true)),
                    true
                ),
                updated_at = NOW()
            WHERE domain = $1 AND id = $2
        `,
        [domain, patientId, agentsKey, agentKey]
    )

    return {
        ...source,
        [agentsKey]: {
            ...(source[agentsKey] && typeof source[agentsKey] === 'object' ? source[agentsKey] : {}),
            [agentKey]: true,
        },
    }
}

/**
 * Links a template as the practice default, so the choice made for this participant applies to
 * every participant of the practice rather than only the one in front of the clinician.
 */
async function savePracticeTemplate(domain, agentKey, templateId) {
    const { settings, templates } = await readReportSettingsForDomain(domain)
    await writeReportSettingsForDomain(domain, {
        reportTypes: settings?.reportTypes,
        templates,
        config: settings?.config,
        assessmentTemplates: {
            ...normalizeAssessmentTemplates(settings?.assessmentTemplates),
            [agentKey]: templateId,
        },
    })
}

/** Whether this style already has a job in flight, so the builder can report it instead of asking twice. */
async function hasPendingDraftJob(connection, domain, patientId, summaryStyle) {
    const result = await connection.query(
        `
            SELECT 1
            FROM ${resolveScribeQueueTableName()} j
            WHERE j.domain = $1
              AND j.patient_id = $2
              AND j.status IN ('queued', 'processing')
              AND ${SCRIBE_JOB_SUMMARY_STYLE_SQL} = $3
            LIMIT 1
        `,
        [domain, patientId, summaryStyle]
    )
    return (result.rows?.length || 0) > 0
}

/**
 * Asks one assessment drafter (WHODAS, CANS or FIM) to draft again for this participant.
 *
 * Drafts are normally queued when a transcript completes, so a participant whose transcript
 * arrived before the agent was switched on - or whose draft was discarded - has no way back
 * from the report builder. This queues the same job the transcript-completion path would.
 */
export async function POST(request) {
    let connection = null
    try {
        const payload = await request.json().catch(() => ({}))
        const context = await resolveRequestContext(request)
        if (context?.error) {
            return NextResponse.json({ error: context.error }, { status: context.status || 401 })
        }

        const requestedDomain = normalizeDomain(payload?.domain)
        const patientId = normalizePatientId(payload?.patient_id)
        const domain = context?.user?.role === 'superadmin' ? requestedDomain : context.domain
        const agentKey = String(payload?.agent || '').trim()
        const summaryStyle = ASSESSMENT_AGENT_STYLES[agentKey]

        if (!domain) return NextResponse.json({ error: 'domain is required' }, { status: 400 })
        if (!patientId) return NextResponse.json({ error: 'patient_id is required' }, { status: 400 })
        if (!summaryStyle) {
            return NextResponse.json(
                { error: `agent must be one of ${Object.keys(ASSESSMENT_AGENT_STYLES).join(', ')}` },
                { status: 400 }
            )
        }
        if (context?.user?.role !== 'superadmin' && requestedDomain && requestedDomain !== domain) {
            return NextResponse.json({ error: 'Forbidden: domain scope mismatch' }, { status: 403 })
        }

        const dbType = detectDatabaseType()
        if (dbType !== 'postgresql') {
            return NextResponse.json({ error: 'Assessment drafting requires postgresql' }, { status: 503 })
        }

        const label = resolveAgentLabel(agentKey)
        connection = await getDomainBoundConnection(domain)
        const patientContext = await fetchPatientContext(connection, domain, patientId)

        // The instrument template comes from the participant's own link, then the practice
        // default. When neither exists the clinician is asked here rather than being left with a
        // draft against headings nobody chose.
        const requestedTemplateId = String(payload?.templateId || '').trim()
        const withoutTemplate = payload?.withoutTemplate === true
        const { settings: reportSettings } = await readReportSettingsForDomain(domain)
        const resolvedTemplateId = requestedTemplateId || resolveAssessmentTemplateId({
            agentKey,
            patientAgents: patientContext.metadata?.patientAgents,
            practiceDefaults: reportSettings?.assessmentTemplates,
        })

        if (!resolvedTemplateId && !withoutTemplate) {
            const libraryTemplates = await listTemplateLibraryTemplates(domain)
            return NextResponse.json({
                error: `The ${label} needs the ${label.replace(/ Drafter$/, '')} template to fill in. Choose one for this practice, or draft without a template.`,
                code: 'template_required',
                agent: agentKey,
                templates: (Array.isArray(libraryTemplates) ? libraryTemplates : [])
                    .map((template) => ({
                        id: String(template?.id || '').trim(),
                        name: String(template?.name || template?.fileName || template?.id || '').trim(),
                    }))
                    .filter((template) => template.id && template.id.startsWith(TEMPLATE_LIBRARY_ID_PREFIX)),
            }, { status: 409 })
        }

        // A template chosen here is a practice decision, so it is stored once for every
        // participant instead of being written onto the one in front of the clinician. It is kept
        // even when this request cannot queue, and the failure message says so.
        const previousTemplateId = String(reportSettings?.assessmentTemplates?.[agentKey] || '').trim()
        const templateSaved = Boolean(requestedTemplateId) && requestedTemplateId !== previousTemplateId
        if (templateSaved) {
            await savePracticeTemplate(domain, agentKey, requestedTemplateId)
        }
        const savedSuffix = templateSaved ? ` The ${label} template was saved for the practice.` : ''

        // Asking for an assessment is itself the decision to use the agent, so switch it on rather
        // than bounce the clinician to the participant's agent settings.
        const agentWasOff = !isAssessmentSummariserEnabled(patientContext.metadata, agentKey)
        const metadata = agentWasOff
            ? await enableAssessmentAgent(connection, domain, patientId, patientContext.metadata, agentKey)
            : patientContext.metadata

        const enqueueResult = await enqueueAssessmentSummaryJobs({
            connection,
            dbType,
            domain,
            patientId,
            patientName: patientContext.patientName,
            metadata,
            agentKeys: [agentKey],
            eventType: 'assessment_summariser_enabled',
            source: 'one:fca-builder-assessment-step',
            forceRedraft: true,
            templateId: withoutTemplate ? '' : resolvedTemplateId,
        })

        if (enqueueResult.queuedCount > 0) {
            return NextResponse.json({
                success: true,
                queuedCount: enqueueResult.queuedCount,
                agent: agentKey,
                agentEnabled: agentWasOff,
                message: agentWasOff
                    ? `Turned the ${label} on for this participant and asked for an assessment from the latest transcript.`
                    : `Asked the ${label} to draft a new assessment from the latest transcript.`,
            })
        }

        if (await hasPendingDraftJob(connection, domain, patientId, summaryStyle)) {
            return NextResponse.json({
                success: true,
                queuedCount: 0,
                agent: agentKey,
                message: `The ${label} is already preparing an assessment for this participant.`,
            })
        }

        // A draft needs a completed transcript, so name the real blocker rather than report a
        // silent no-op.
        return NextResponse.json({
            error: `The ${label} drafts from a completed transcript, and this participant has none available yet.${savedSuffix}`,
            code: 'no_transcript',
            templateSaved,
        }, { status: 409 })
    } catch (error) {
        return NextResponse.json(
            { error: error?.message || 'Failed to request an assessment draft' },
            { status: 500 }
        )
    } finally {
        if (connection?.end) {
            await connection.end().catch(() => { })
        } else if (connection?.close) {
            await connection.close().catch(() => { })
        }
    }
}
