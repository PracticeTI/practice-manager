import { NextResponse } from 'next/server'
import { detectDatabaseType } from '@/lib/database'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { getSuperAdminConnection } from '@/lib/domainScopedConnection'
import { normalizeFeedbackUpdate } from '@/lib/userFeedback'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function getAdminToken(request) {
    const authHeader = request.headers.get('authorization') || ''
    return authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : ''
}

async function resolveFeedbackId(params) {
    const resolvedParams = params && typeof params.then === 'function' ? await params : (params || {})
    const feedbackId = String(resolvedParams.id || '').trim()
    return UUID.test(feedbackId) ? feedbackId : null
}

function mapFeedbackRow(row) {
    return {
        id: row.id,
        domain: row.domain,
        category: row.category,
        status: row.status,
        body: row.body,
        username: row.username,
        externalRef: row.external_ref || '',
        resolutionNote: row.resolution_note || '',
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        resolvedAt: row.resolved_at,
    }
}

/**
 * PATCH /api/settings/feedback/[id]
 *
 * Superadmin-only edit of one submission. The body may carry any subset of
 * `status`, `category`, `body`, `externalRef` and `resolutionNote`. Moving a
 * submission to `resolved` stamps `resolved_at`; moving it out clears that stamp
 * so a reopened item does not still read as resolved.
 */
export async function PATCH(request, { params }) {
    if (detectDatabaseType() !== 'postgresql') {
        return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 400 })
    }

    const adminUser = await verifyAdminToken(getAdminToken(request))
    if (!adminUser || !isSuperAdmin(adminUser)) {
        return NextResponse.json({ success: false, error: 'Unauthorized: superadmin required' }, { status: 401 })
    }

    const feedbackId = await resolveFeedbackId(params)
    if (!feedbackId) {
        return NextResponse.json({ success: false, error: 'Invalid feedback id' }, { status: 400 })
    }

    const payload = await request.json().catch(() => ({}))
    const normalized = normalizeFeedbackUpdate(payload)
    if (normalized.error) {
        return NextResponse.json({ success: false, error: normalized.error }, { status: normalized.status })
    }

    const { updates } = normalized
    const assignments = []
    const values = [feedbackId]
    const setColumn = (column, value) => {
        values.push(value)
        assignments.push(`${column} = $${values.length}`)
    }

    if (Object.prototype.hasOwnProperty.call(updates, 'status')) {
        setColumn('status', updates.status)
        if (updates.status === 'resolved') {
            assignments.push('resolved_at = COALESCE(resolved_at, now())')
        } else {
            assignments.push('resolved_at = NULL')
        }
    }
    if (Object.prototype.hasOwnProperty.call(updates, 'category')) setColumn('category', updates.category)
    if (Object.prototype.hasOwnProperty.call(updates, 'body')) setColumn('body', updates.body)
    if (Object.prototype.hasOwnProperty.call(updates, 'externalRef')) setColumn('external_ref', updates.externalRef)
    if (Object.prototype.hasOwnProperty.call(updates, 'resolutionNote')) setColumn('resolution_note', updates.resolutionNote)
    assignments.push('updated_at = now()')

    let connection = null
    try {
        connection = await getSuperAdminConnection()
        const result = await connection.query(
            `UPDATE user_feedback
             SET ${assignments.join(', ')}
             WHERE id = $1 AND deleted_at IS NULL
             RETURNING id, domain, category, status, body, username, external_ref,
                       resolution_note, created_at, updated_at, resolved_at`,
            values
        )

        if (result.rowCount === 0) {
            return NextResponse.json({ success: false, error: 'Feedback not found' }, { status: 404 })
        }

        return NextResponse.json({ success: true, feedback: mapFeedbackRow(result.rows[0]) })
    } catch (error) {
        if (String(error?.message || '').toLowerCase().includes('does not exist')) {
            return NextResponse.json(
                { success: false, error: 'Feedback tables are not provisioned. Run npm run db:init.' },
                { status: 503 }
            )
        }
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to update feedback' },
            { status: 500 }
        )
    } finally {
        if (connection?.end) await connection.end().catch(() => { })
    }
}

/**
 * DELETE /api/settings/feedback/[id]
 *
 * Soft-delete a submission so the list stops showing it while the retention purge
 * still owns the physical delete (`deleted_at` is what the migration documents).
 * Selections and notes stay attached until then.
 */
export async function DELETE(request, { params }) {
    if (detectDatabaseType() !== 'postgresql') {
        return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 400 })
    }

    const adminUser = await verifyAdminToken(getAdminToken(request))
    if (!adminUser || !isSuperAdmin(adminUser)) {
        return NextResponse.json({ success: false, error: 'Unauthorized: superadmin required' }, { status: 401 })
    }

    const feedbackId = await resolveFeedbackId(params)
    if (!feedbackId) {
        return NextResponse.json({ success: false, error: 'Invalid feedback id' }, { status: 400 })
    }

    let connection = null
    try {
        connection = await getSuperAdminConnection()
        const result = await connection.query(
            `UPDATE user_feedback
             SET deleted_at = now(), updated_at = now()
             WHERE id = $1 AND deleted_at IS NULL
             RETURNING id`,
            [feedbackId]
        )

        if (result.rowCount === 0) {
            return NextResponse.json({ success: false, error: 'Feedback not found' }, { status: 404 })
        }

        return NextResponse.json({ success: true, id: feedbackId })
    } catch (error) {
        if (String(error?.message || '').toLowerCase().includes('does not exist')) {
            return NextResponse.json(
                { success: false, error: 'Feedback tables are not provisioned. Run npm run db:init.' },
                { status: 503 }
            )
        }
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to delete feedback' },
            { status: 500 }
        )
    } finally {
        if (connection?.end) await connection.end().catch(() => { })
    }
}
