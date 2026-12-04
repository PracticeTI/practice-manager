import { NextResponse } from 'next/server'
import { getDatabaseConnection } from '@/lib/database'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { ensurePatientFilesTable } from '@/lib/patientFilesTable'
import { FileStorageError, readStoredFile } from '@/lib/fileStore'
import { withPostgresRlsContext } from '@/lib/postgresRlsContext'
import {
    extractAttachmentText,
    ATTACHMENT_TEXT_EMPTY,
    ATTACHMENT_TEXT_UNREADABLE,
    ATTACHMENT_TEXT_UNSUPPORTED,
} from '@/lib/attachmentText'
import {
    MAX_OBJECTIVE_PROMPT_CHARS,
    OBJECTIVES_SYSTEM_PROMPT,
    extractObjectivesFromText,
    mergeObjectives,
    parseObjectivesResponse,
} from '@/lib/clinicalProfileObjectives'
import { resolveDomainAiConfig } from '@/lib/domainAiConfig'
import { requestAiChatCompletion } from '@/lib/openaiClient'
import {
    EGRESS_CHANNEL_CLINICAL_PROFILE,
    buildIdentityBlockFromPatient,
} from '@/lib/privacy'

export const runtime = 'nodejs'

function parseInteger(value) {
    const parsed = Number.parseInt(String(value || ''), 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function normalizeDomain(value) {
    return String(value || '').trim().toLowerCase()
}

async function resolveRouteParams(params) {
    return params && typeof params.then === 'function' ? await params : (params || {})
}

async function resolveRequestContext(request, requestedDomain) {
    const authHeader = request.headers.get('Authorization') || ''
    if (!authHeader.startsWith('Bearer ')) return { error: 'Missing Authorization header', status: 401 }
    const user = await verifyAdminToken(authHeader.slice('Bearer '.length).trim())
    if (!user) return { error: 'Invalid auth token', status: 401 }
    const superadmin = isSuperAdmin(user)
    const userDomain = normalizeDomain(user?.domain)
    if (!superadmin && userDomain) {
        if (requestedDomain && requestedDomain !== userDomain) return { error: 'Forbidden: domain scope mismatch', status: 403 }
        return { domain: userDomain, role: 'admin' }
    }
    if (!superadmin) return { error: 'Forbidden: admin domain is required', status: 403 }
    return { domain: requestedDomain, role: 'superadmin' }
}

/**
 * The document is read for its goals, not reproduced, so a long report is cut before it is sent.
 * The local parser still reads the full text.
 */
function buildPromptText(text, fileName) {
    const body = String(text || '').slice(0, MAX_OBJECTIVE_PROMPT_CHARS)
    return `File name: ${fileName}\n\nDocument text:\n${body}`
}

async function readPatientIdentity(connection, context, patientId) {
    if (!patientId) return null

    const patient = await withPostgresRlsContext(connection, context, async (scopedConnection) => {
        const result = await scopedConnection.query(
            `SELECT id, patient_name, domain, metadata, external_id
             FROM patients
             WHERE id = $1 AND domain = $2
             LIMIT 1`,
            [patientId, context.domain]
        )
        return result.rows?.[0] || null
    })
    return patient ? buildIdentityBlockFromPatient(patient) : null
}

/**
 * Objectives for one stored file, for the Clinical Profile's "Add from file" action.
 *
 * The model reads prose (letters, plans, reports) the local heading parser cannot follow, and the
 * parser's results stay as a fallback and as a safety net for anything the model leaves out. The
 * document text is de-identified on its way out, and the prompt keeps objectives verb-first and
 * subject-free so nothing identifying (and no awkward name substitution) reaches the form.
 */
export async function POST(request, { params }) {
    const routeParams = await resolveRouteParams(params)
    const id = parseInteger(routeParams.id)
    const { searchParams } = new URL(request.url)

    let body = {}
    try {
        body = await request.json()
    } catch {
        body = {}
    }

    const context = await resolveRequestContext(request, normalizeDomain(body?.domain || searchParams.get('domain')))
    if (context.error) return NextResponse.json({ success: false, error: context.error }, { status: context.status })
    if (!id) return NextResponse.json({ success: false, error: 'Invalid file id' }, { status: 400 })

    let connection = null
    try {
        await ensurePatientFilesTable()
        connection = await getDatabaseConnection()

        if (!context.domain) {
            // A superadmin reading by file id: the row's own practice is the scope.
            const lookup = await connection.query('SELECT domain FROM patient_files WHERE id = $1 LIMIT 1', [id])
            const resolvedDomain = normalizeDomain(lookup.rows?.[0]?.domain)
            if (!resolvedDomain) return NextResponse.json({ success: false, error: 'File not found' }, { status: 404 })
            context.domain = resolvedDomain
        }

        const stored = await readStoredFile({ connection, context, fileId: id })
        if (!stored) return NextResponse.json({ success: false, error: 'File not found' }, { status: 404 })

        const fileName = String(stored.row.file_name || 'this file')
        const extraction = await extractAttachmentText({
            mimeType: stored.row.mime_type,
            fileName,
            buffer: stored.buffer,
        })

        if (extraction.status === ATTACHMENT_TEXT_UNSUPPORTED) {
            return NextResponse.json(
                { success: false, unsupported: true, error: extraction.error },
                { status: 415 }
            )
        }
        if (extraction.status === ATTACHMENT_TEXT_EMPTY || extraction.status === ATTACHMENT_TEXT_UNREADABLE) {
            return NextResponse.json({ success: false, error: extraction.error }, { status: 422 })
        }

        const localObjectives = extractObjectivesFromText(extraction.text)
        const identity = await readPatientIdentity(connection, context, stored.row.patient_id)
            .catch(() => null)

        let aiObjectives = []
        let aiError = ''

        const aiConfig = await resolveDomainAiConfig({
            headerStore: request.headers,
            domainKey: context.domain,
        }).catch(() => null)

        if (!aiConfig?.hasApiKey) {
            aiError = 'AI is not configured for this practice'
        } else {
            let completion = null
            try {
                completion = await requestAiChatCompletion({
                    provider: aiConfig.provider,
                    model: aiConfig.model,
                    baseUrl: aiConfig.baseUrl,
                    apiKey: aiConfig.apiKey,
                    identity,
                    channel: EGRESS_CHANNEL_CLINICAL_PROFILE,
                    system: OBJECTIVES_SYSTEM_PROMPT,
                    messages: [{ role: 'user', content: buildPromptText(extraction.text, fileName) }],
                    temperature: 0,
                    maxOutputTokens: 1500,
                })
            } catch (error) {
                aiError = error?.message || 'AI provider error'
            }

            if (completion && !completion.ok) {
                aiError = completion.privacyBlocked
                    ? 'The privacy guard blocked sending this file to the AI provider'
                    : completion.error || 'AI provider error'
            } else if (completion?.ok) {
                aiObjectives = parseObjectivesResponse(completion.text)
            }
        }

        const objectives = mergeObjectives(aiObjectives, localObjectives)
        if (objectives.length === 0) {
            return NextResponse.json(
                {
                    success: false,
                    error: `No objectives were found in ${fileName}.`,
                    aiError: aiError || undefined,
                },
                { status: 422 }
            )
        }

        return NextResponse.json({
            success: true,
            data: {
                id: stored.row.id,
                fileName,
                objectives,
                source: aiObjectives.length > 0 ? 'ai' : 'local',
                aiError: aiError || undefined,
            },
        })
    } catch (error) {
        const status = error instanceof FileStorageError ? error.status : 500
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to read objectives from the file' },
            { status }
        )
    } finally {
        if (connection?.end) await connection.end().catch(() => { })
    }
}
