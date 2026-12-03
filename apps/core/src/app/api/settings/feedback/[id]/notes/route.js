import { NextResponse } from 'next/server'
import { detectDatabaseType } from '@/lib/database'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { getSuperAdminConnection } from '@/lib/domainScopedConnection'
import { normalizeFeedbackNote } from '@/lib/userFeedback'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function getAdminToken(request) {
    const authHeader = request.headers.get('authorization') || ''
    return authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : ''
}

/**
 * POST /api/settings/feedback/[id]/notes
 *
 * Add a note to one submission. Superadmin-only: a note is the team's reply, and
 * `user_feedback_notes` carries a policy that refuses the insert from a
 * domain-bound session as well, so this check is the first of two.
 *
 * The note inherits the submission's `domain` rather than taking one from the
 * caller, which keeps the composite foreign key honest — a note can never be filed
 * against another tenant's feedback.
 */
export async function POST(request, { params }) {
    if (detectDatabaseType() !== 'postgresql') {
        return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 400 })
    }

    const adminUser = await verifyAdminToken(getAdminToken(request))
    if (!adminUser || !isSuperAdmin(adminUser)) {
        return NextResponse.json({ success: false, error: 'Unauthorized: superadmin required' }, { status: 401 })
    }

    const resolvedParams = params && typeof params.then === 'function' ? await params : (params || {})
    const feedbackId = String(resolvedParams.id || '').trim()
    if (!UUID.test(feedbackId)) {
        return NextResponse.json({ success: false, error: 'Invalid feedback id' }, { status: 400 })
    }

    const payload = await request.json().catch(() => ({}))
    const note = normalizeFeedbackNote(payload)
    if (note.error) {
        return NextResponse.json({ success: false, error: note.error }, { status: note.status })
    }

    const authorUsername = String(adminUser.username || adminUser.email || '').trim()
    if (!authorUsername) {
        return NextResponse.json({ success: false, error: 'A superadmin username is required' }, { status: 401 })
    }

    let connection = null
    try {
        connection = await getSuperAdminConnection()
        await connection.query('BEGIN')
        try {
            const inserted = await connection.query(
                `INSERT INTO user_feedback_notes (feedback_id, domain, author_username, body)
                 SELECT f.id, f.domain, $2, $3
                 FROM user_feedback f
                 WHERE f.id = $1
                 RETURNING id, feedback_id, domain, author_username, body, created_at`,
                [feedbackId, authorUsername, note.body]
            )

            if (inserted.rowCount === 0) {
                await connection.query('ROLLBACK')
                return NextResponse.json({ success: false, error: 'Feedback not found' }, { status: 404 })
            }

            // A note is activity on the submission, so the row's timestamp follows it.
            await connection.query(
                'UPDATE user_feedback SET updated_at = now() WHERE id = $1',
                [feedbackId]
            )

            await connection.query('COMMIT')

            const row = inserted.rows[0]
            return NextResponse.json({
                success: true,
                note: {
                    id: row.id,
                    authorUsername: row.author_username,
                    body: row.body,
                    createdAt: row.created_at,
                },
            })
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => { })
            throw error
        }
    } catch (error) {
        if (String(error?.message || '').toLowerCase().includes('does not exist')) {
            return NextResponse.json(
                { success: false, error: 'Feedback tables are not provisioned. Run npm run db:init.' },
                { status: 503 }
            )
        }
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to save the note' },
            { status: 500 }
        )
    } finally {
        if (connection?.end) await connection.end().catch(() => { })
    }
}
