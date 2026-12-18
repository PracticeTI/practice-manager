import { NextResponse } from 'next/server'
import { detectDatabaseType } from '@/lib/database'
import { verifyAdminToken } from '@/lib/auth'
import { getDomainBoundConnection } from '@/lib/domainScopedConnection'
import { ensurePatientRecordingsTable } from '@/lib/patientRecordingsTable'

export const runtime = 'nodejs'

// A fragment carries 15 seconds of 24 kbps Opus (about 45 KB). The ceiling exists to
// stop a misbehaving client before a host's request body limit does; it is not a
// storage limit.
const MAX_CHUNK_BYTES = 4 * 1024 * 1024
const MAX_CLIENT_ID_LENGTH = 100
const DEFAULT_RECORDING_MIME_TYPE = 'audio/webm'
const RECORDING_CODEC = 'opus'

function parseInteger(value) {
    const parsed = Number.parseInt(String(value || ''), 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function normalizeDomain(value) {
    return String(value || '').trim().toLowerCase()
}

function getBoolean(value) {
    const text = String(value || '').trim().toLowerCase()
    return text === '1' || text === 'true' || text === 'yes'
}

function normalizeMimeType(value) {
    const base = String(value || '').split(';')[0].trim().toLowerCase()
    return /^audio\/[a-z0-9.+-]+$/.test(base) ? base.slice(0, 100) : DEFAULT_RECORDING_MIME_TYPE
}

function normalizeClientId(value) {
    const text = String(value || '').trim()
    if (!text || text.length > MAX_CLIENT_ID_LENGTH) return ''
    return /^[A-Za-z0-9._:-]+$/.test(text) ? text : ''
}

async function resolveRequestContext(request, submittedDomain) {
    const authHeader = request.headers.get('Authorization') || ''
    if (!authHeader.startsWith('Bearer ')) {
        return { error: 'Missing Authorization header', status: 401 }
    }

    const token = authHeader.replace('Bearer ', '').trim()
    if (!token) return { error: 'Missing auth token', status: 401 }

    const adminUser = await verifyAdminToken(token)
    if (!adminUser) return { error: 'Invalid auth token', status: 401 }

    const normalizedDomain = normalizeDomain(submittedDomain)
    const scopedDomain = normalizeDomain(adminUser?.domain)
    if (adminUser?.role !== 'superadmin' && scopedDomain) {
        if (normalizedDomain && normalizedDomain !== scopedDomain) {
            return { error: 'Forbidden: domain scope mismatch', status: 403 }
        }
        return { user: adminUser, domain: scopedDomain }
    }

    if (!normalizedDomain) return { error: 'domain is required', status: 400 }
    return { user: adminUser, domain: normalizedDomain }
}

async function patientExists(connection, patientId, domain) {
    const result = await connection.query(
        'SELECT id FROM patients WHERE id = $1 AND domain = $2 LIMIT 1',
        [patientId, domain]
    )
    return Boolean(result.rows?.[0])
}

/**
 * Find the recording a client session belongs to, creating it on the first fragment.
 *
 * `client_id` is generated once per browser recording, so a retried fragment lands on
 * the same row instead of starting a second recording.
 */
async function findOrCreateRecording(connection, { domain, patientId, clientId, mimeType }) {
    const existing = await connection.query(
        `SELECT id, status FROM patient_recordings
         WHERE domain = $1 AND client_id = $2
         LIMIT 1`,
        [domain, clientId]
    )
    if (existing.rows?.[0]) return existing.rows[0]

    const inserted = await connection.query(
        `INSERT INTO patient_recordings (domain, patient_id, client_id, mime_type, codec)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (domain, client_id) DO NOTHING
         RETURNING id, status`,
        [domain, patientId, clientId, mimeType, RECORDING_CODEC]
    )
    if (inserted.rows?.[0]) return inserted.rows[0]

    // A concurrent retry won the insert; reuse what it created.
    const raced = await connection.query(
        `SELECT id, status FROM patient_recordings
         WHERE domain = $1 AND client_id = $2
         LIMIT 1`,
        [domain, clientId]
    )
    return raced.rows?.[0] || null
}

async function readRecordingStats(connection, recordingId, domain) {
    const result = await connection.query(
        `SELECT COUNT(*)::int AS chunk_count,
                COALESCE(SUM(byte_length), 0)::bigint AS total_bytes,
                COALESCE(MIN(chunk_index), 0)::int AS min_index,
                COALESCE(MAX(chunk_index), 0)::int AS max_index
         FROM patient_recording_chunks
         WHERE recording_id = $1 AND domain = $2`,
        [recordingId, domain]
    )
    return result.rows?.[0] || { chunk_count: 0, total_bytes: 0, min_index: 0, max_index: 0 }
}

function resolveStatus({ isFinal, stats }) {
    if (!isFinal) return 'recording'
    const contiguous = Number(stats.min_index) === 1 && Number(stats.chunk_count) === Number(stats.max_index)
    return contiguous ? 'complete' : 'incomplete'
}

function parseDurationSeconds(value) {
    const durationMs = Number(value)
    if (!Number.isFinite(durationMs) || durationMs <= 0) return null
    return Math.round(Math.min(durationMs, 24 * 60 * 60 * 1000)) / 1000
}

/**
 * Append one fragment of a recording, or finalise it.
 *
 * The audio is Opus encoded in the browser and uploaded every 15 seconds, so each
 * request is a few tens of kilobytes and never approaches a host's request body cap.
 * Fragments are stored as rows rather than appended to one BYTEA value.
 */
export async function POST(request) {
    const dbType = detectDatabaseType()
    if (dbType !== 'postgresql') {
        return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 400 })
    }

    const contentLength = Number.parseInt(request.headers.get('content-length') || '', 10)
    if (Number.isFinite(contentLength) && contentLength > MAX_CHUNK_BYTES + 128 * 1024) {
        return NextResponse.json({ success: false, error: 'Recording fragment is too large' }, { status: 413 })
    }

    let form = null
    try {
        form = await request.formData()
    } catch {
        return NextResponse.json(
            { success: false, error: 'Recording fragment could not be read. Please retry.' },
            { status: 413 }
        )
    }

    const context = await resolveRequestContext(request, form.get('domain'))
    if (context.error) {
        return NextResponse.json({ success: false, error: context.error }, { status: context.status })
    }

    const patientId = parseInteger(form.get('patient_id'))
    if (!patientId) {
        return NextResponse.json({ success: false, error: 'patient_id is required' }, { status: 400 })
    }

    const clientId = normalizeClientId(form.get('client_id'))
    if (!clientId) {
        return NextResponse.json({ success: false, error: 'client_id is required' }, { status: 400 })
    }

    const isFinal = getBoolean(form.get('is_final'))
    const chunk = form.get('chunk')
    const hasChunk = chunk instanceof File

    let chunkIndex = null
    if (hasChunk) {
        chunkIndex = parseInteger(form.get('chunk_index'))
        if (!chunkIndex) {
            return NextResponse.json({ success: false, error: 'chunk_index is required with a fragment' }, { status: 400 })
        }
        if (!chunk.size) {
            return NextResponse.json({ success: false, error: 'Recording fragment must not be empty' }, { status: 400 })
        }
        if (chunk.size > MAX_CHUNK_BYTES) {
            return NextResponse.json({ success: false, error: 'Recording fragment is too large' }, { status: 413 })
        }
    } else if (!isFinal) {
        return NextResponse.json({ success: false, error: 'A recording fragment is required' }, { status: 400 })
    }

    const durationSeconds = parseDurationSeconds(form.get('duration_ms'))
    const mimeType = normalizeMimeType(form.get('mime_type') || (hasChunk ? chunk.type : ''))
    const transcriptionId = parseInteger(form.get('transcription_id'))

    let connection = null
    try {
        await ensurePatientRecordingsTable()
        connection = await getDomainBoundConnection(context.domain)

        if (!(await patientExists(connection, patientId, context.domain))) {
            return NextResponse.json({ success: false, error: 'Patient not found' }, { status: 404 })
        }

        const recording = await findOrCreateRecording(connection, {
            domain: context.domain,
            patientId,
            clientId,
            mimeType,
        })
        if (!recording) {
            return NextResponse.json({ success: false, error: 'Could not start the recording' }, { status: 500 })
        }

        if (transcriptionId) {
            const owned = await connection.query(
                `SELECT patient_id FROM patient_transcriptions
                 WHERE id = $1 AND domain = $2
                 LIMIT 1`,
                [transcriptionId, context.domain]
            )
            if (!owned.rows?.[0] || Number(owned.rows[0].patient_id) !== Number(patientId)) {
                return NextResponse.json(
                    { success: false, error: 'transcription_id does not belong to this patient' },
                    { status: 400 }
                )
            }
        }

        if (hasChunk) {
            const buffer = Buffer.from(await chunk.arrayBuffer())
            await connection.query(
                `INSERT INTO patient_recording_chunks (recording_id, domain, chunk_index, byte_length, chunk_data)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (recording_id, chunk_index)
                 DO UPDATE SET byte_length = EXCLUDED.byte_length, chunk_data = EXCLUDED.chunk_data`,
                [recording.id, context.domain, chunkIndex, buffer.length, buffer]
            )
        }

        const stats = await readRecordingStats(connection, recording.id, context.domain)
        const status = resolveStatus({ isFinal, stats })
        const chunkCount = Number(stats.chunk_count) || 0
        const totalBytes = Number(stats.total_bytes) || 0

        const updated = await connection.query(
            `UPDATE patient_recordings
             SET status = $3,
                 chunk_count = $4,
                 total_bytes = $5,
                 audio_seconds = CASE WHEN $6::numeric IS NULL THEN audio_seconds ELSE $6::numeric END,
                 mime_type = COALESCE($7, mime_type),
                 transcription_id = COALESCE(transcription_id, $8),
                 completed_at = CASE WHEN $9 THEN COALESCE(completed_at, NOW()) ELSE completed_at END,
                 updated_at = NOW()
             WHERE id = $1 AND domain = $2
             RETURNING id, status, chunk_count, total_bytes, audio_seconds`,
            [
                recording.id,
                context.domain,
                status,
                chunkCount,
                totalBytes,
                isFinal ? durationSeconds : null,
                mimeType || null,
                transcriptionId,
                isFinal,
            ]
        )
        const row = updated.rows?.[0] || null
        if (!row) {
            return NextResponse.json({ success: false, error: 'Recording not found' }, { status: 404 })
        }

        // The transcript is the durable clinical artifact; carrying its duration and
        // container make the recording discoverable from the transcript list.
        if (isFinal && transcriptionId) {
            await connection.query(
                `UPDATE patient_transcriptions
                 SET audio_seconds = COALESCE($3::numeric, audio_seconds),
                     audio_mime_type = COALESCE($4, audio_mime_type),
                     updated_at = NOW()
                 WHERE id = $1 AND domain = $2`,
                [transcriptionId, context.domain, durationSeconds, mimeType || null]
            )
        }

        return NextResponse.json({
            success: true,
            recording_id: row.id,
            status: row.status,
            chunk_count: Number(row.chunk_count) || 0,
            total_bytes: Number(row.total_bytes) || 0,
            audio_seconds: row.audio_seconds === null || row.audio_seconds === undefined
                ? null
                : Number(row.audio_seconds),
        })
    } catch (error) {
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to store the recording' },
            { status: 500 }
        )
    } finally {
        if (connection?.end) {
            await connection.end().catch(() => { })
        }
    }
}
