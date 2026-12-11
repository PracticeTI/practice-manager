import { NextResponse } from 'next/server'
import { detectDatabaseType } from '@/lib/database'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { getDomainBoundConnection } from '@/lib/domainScopedConnection'
import { ensurePatientRecordingsTable } from '@/lib/patientRecordingsTable'
import { RECORDING_TOKEN_TTL_SECONDS, createRecordingAccessToken } from '@/lib/recordingAccessToken'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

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
        if (requestedDomain && requestedDomain !== userDomain) {
            return { error: 'Forbidden: domain scope mismatch', status: 403 }
        }
        return { domain: userDomain, role: 'admin' }
    }

    if (!superadmin) return { error: 'Forbidden: admin domain is required', status: 403 }
    if (!requestedDomain) return { error: 'domain is required', status: 400 }
    return { domain: requestedDomain, role: 'superadmin' }
}

function normalizeRecording(row) {
    if (!row) return null
    return {
        ...row,
        id: parseInteger(row.id),
        patient_id: parseInteger(row.patient_id),
        transcription_id: parseInteger(row.transcription_id),
        audio_seconds: row.audio_seconds === null || row.audio_seconds === undefined
            ? null
            : Number(row.audio_seconds),
        chunk_count: Number(row.chunk_count) || 0,
        total_bytes: Number(row.total_bytes) || 0,
    }
}

/**
 * Metadata for one recording, plus a short-lived URL the audio element can load.
 *
 * `<audio src>` cannot send an Authorization header, so the URL carries a token
 * scoped to this recording and domain rather than the admin's session token.
 */
export async function GET(request, { params }) {
    const routeParams = await resolveRouteParams(params)
    const id = parseInteger(routeParams?.id)
    if (!id) return NextResponse.json({ success: false, error: 'Invalid recording id' }, { status: 400 })

    const dbType = detectDatabaseType()
    if (dbType !== 'postgresql') {
        return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 400 })
    }

    const { searchParams } = new URL(request.url)
    const context = await resolveRequestContext(request, normalizeDomain(searchParams.get('domain')))
    if (context.error) return NextResponse.json({ success: false, error: context.error }, { status: context.status })

    let connection = null
    try {
        await ensurePatientRecordingsTable()
        connection = await getDomainBoundConnection(context.domain)

        const result = await connection.query(
            `SELECT id, patient_id, transcription_id, status, mime_type, codec,
                    audio_seconds, chunk_count, total_bytes, started_at, completed_at, created_at
             FROM patient_recordings
             WHERE id = $1 AND domain = $2
             LIMIT 1`,
            [id, context.domain]
        )
        const recording = normalizeRecording(result.rows?.[0])
        if (!recording) {
            return NextResponse.json({ success: false, error: 'Recording not found' }, { status: 404 })
        }

        const token = createRecordingAccessToken({ recordingId: id, domain: context.domain })
        return NextResponse.json({
            success: true,
            recording,
            audio_url: `/api/database/patient-recordings/${id}/audio?token=${encodeURIComponent(token)}`,
            expires_in: RECORDING_TOKEN_TTL_SECONDS,
        })
    } catch (error) {
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to load the recording' },
            { status: 500 }
        )
    } finally {
        if (connection?.end) await connection.end().catch(() => { })
    }
}
