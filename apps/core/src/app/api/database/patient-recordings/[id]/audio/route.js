import { NextResponse } from 'next/server'
import { detectDatabaseType } from '@/lib/database'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { getDomainBoundConnection } from '@/lib/domainScopedConnection'
import { ensurePatientRecordingsTable } from '@/lib/patientRecordingsTable'
import { verifyRecordingAccessToken } from '@/lib/recordingAccessToken'
import { RANGE_UNSATISFIABLE, parseByteRange, planChunkReads, sumChunkBytes } from '@/lib/recordingByteRange'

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

function extensionForMimeType(mimeType) {
    const base = String(mimeType || '').toLowerCase()
    if (base.includes('ogg')) return 'ogg'
    if (base.includes('mp4') || base.includes('aac')) return 'm4a'
    if (base.includes('mpeg') || base.includes('mp3')) return 'mp3'
    return 'webm'
}

/**
 * Resolve which tenant the request may read.
 *
 * The `<audio>` element uses a token scoped to this recording. Everything else uses
 * the normal admin bearer token, resolved the same way as the other patient routes.
 */
async function resolveAudioContext(request, recordingId) {
    const { searchParams } = new URL(request.url)
    const token = String(searchParams.get('token') || '').trim()

    if (token) {
        const verified = verifyRecordingAccessToken(token, { recordingId })
        if (!verified.ok) {
            return { error: 'This recording link is invalid or has expired', status: 401 }
        }
        return { domain: verified.domain, role: 'admin' }
    }

    const authHeader = request.headers.get('Authorization') || ''
    if (!authHeader.startsWith('Bearer ')) {
        return { error: 'Missing Authorization header', status: 401 }
    }

    const user = await verifyAdminToken(authHeader.slice('Bearer '.length).trim())
    if (!user) return { error: 'Invalid auth token', status: 401 }

    const requestedDomain = normalizeDomain(searchParams.get('domain'))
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

/**
 * Stream a recording's audio, honouring `Range`.
 *
 * The audio is stored as ordered fragments. A range is mapped onto the fragments that
 * cover it and only those rows are read, which is what lets an `<audio>` element seek
 * without the whole recording being buffered by the route or the host. The response
 * is streamed rather than buffered so a host's response size cap does not apply.
 */
export async function GET(request, { params }) {
    const routeParams = await resolveRouteParams(params)
    const id = parseInteger(routeParams?.id)
    if (!id) return NextResponse.json({ success: false, error: 'Invalid recording id' }, { status: 400 })

    const dbType = detectDatabaseType()
    if (dbType !== 'postgresql') {
        return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 400 })
    }

    const context = await resolveAudioContext(request, id)
    if (context.error) return NextResponse.json({ success: false, error: context.error }, { status: context.status })

    let connection = null
    try {
        await ensurePatientRecordingsTable()
        connection = await getDomainBoundConnection(context.domain)

        const recordingResult = await connection.query(
            `SELECT id, mime_type
             FROM patient_recordings
             WHERE id = $1 AND domain = $2
             LIMIT 1`,
            [id, context.domain]
        )
        const recording = recordingResult.rows?.[0] || null
        if (!recording) {
            return NextResponse.json({ success: false, error: 'Recording not found' }, { status: 404 })
        }

        const chunkResult = await connection.query(
            `SELECT chunk_index, byte_length
             FROM patient_recording_chunks
             WHERE recording_id = $1 AND domain = $2
             ORDER BY chunk_index ASC`,
            [id, context.domain]
        )
        const chunks = (chunkResult.rows || []).map((row) => ({
            chunkIndex: Number(row.chunk_index),
            byteLength: Number(row.byte_length),
        }))
        const totalBytes = sumChunkBytes(chunks)
        if (totalBytes <= 0) {
            return NextResponse.json({ success: false, error: 'This recording has no audio' }, { status: 404 })
        }

        const range = parseByteRange(request.headers.get('range'), totalBytes)
        if (range === RANGE_UNSATISFIABLE) {
            return new NextResponse(null, {
                status: 416,
                headers: { 'Content-Range': `bytes */${totalBytes}` },
            })
        }

        const start = range ? range.start : 0
        const end = range ? range.end : totalBytes - 1
        const reads = planChunkReads(chunks, start, end)
        if (reads.length === 0) {
            return new NextResponse(null, {
                status: 416,
                headers: { 'Content-Range': `bytes */${totalBytes}` },
            })
        }

        const indexes = [...new Set(reads.map((read) => read.chunkIndex))]
        const dataResult = await connection.query(
            `SELECT chunk_index, chunk_data
             FROM patient_recording_chunks
             WHERE recording_id = $1 AND domain = $2 AND chunk_index = ANY($3::int[])`,
            [id, context.domain, indexes]
        )
        const fragments = new Map(
            (dataResult.rows || []).map((row) => [Number(row.chunk_index), Buffer.from(row.chunk_data)])
        )
        // A fragment disappearing between the two queries would produce a short body
        // under a truthful Content-Length, so fail before any of it is sent.
        if (reads.some((read) => !fragments.has(read.chunkIndex))) {
            return NextResponse.json({ success: false, error: 'Recording data is incomplete' }, { status: 409 })
        }

        // The stream owns the connection from here; the `finally` below no longer does.
        const heldConnection = connection
        connection = null
        let released = false
        const releaseConnection = async () => {
            if (released) return
            released = true
            await Promise.resolve(heldConnection?.end?.()).catch(() => { })
        }

        let cursor = 0
        const body = new ReadableStream({
            async pull(controller) {
                try {
                    if (cursor >= reads.length) {
                        controller.close()
                        await releaseConnection()
                        return
                    }
                    const read = reads[cursor]
                    cursor += 1
                    const fragment = fragments.get(read.chunkIndex)
                    controller.enqueue(fragment.subarray(read.offset, read.offset + read.length))
                    if (cursor >= reads.length) {
                        controller.close()
                        await releaseConnection()
                    }
                } catch (error) {
                    controller.error(error)
                    await releaseConnection()
                }
            },
            async cancel() {
                await releaseConnection()
            },
        })

        const filename = `recording-${id}.${extensionForMimeType(recording.mime_type)}`
        const headers = {
            'Content-Type': String(recording.mime_type || 'audio/webm'),
            'Content-Length': String(end - start + 1),
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'private, no-store',
            'Content-Disposition': `inline; filename="${filename}"`,
            'X-Content-Type-Options': 'nosniff',
        }
        if (range) headers['Content-Range'] = `bytes ${start}-${end}/${totalBytes}`

        return new NextResponse(body, { status: range ? 206 : 200, headers })
    } catch (error) {
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to load the recording' },
            { status: 500 }
        )
    } finally {
        if (connection?.end) await connection.end().catch(() => { })
    }
}
