import { NextResponse } from 'next/server'
import { detectDatabaseType } from '@/lib/database'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { getSuperAdminConnection } from '@/lib/domainScopedConnection'
import { normalizeFeedbackSelections } from '@/lib/userFeedback'

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 200

function getAdminToken(request) {
    const authHeader = request.headers.get('authorization') || ''
    return authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : ''
}

function parseLimit(rawValue) {
    const parsed = Number.parseInt(String(rawValue || ''), 10)
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LIMIT
    return Math.min(parsed, MAX_LIMIT)
}

function parseOffset(rawValue) {
    const parsed = Number.parseInt(String(rawValue || ''), 10)
    if (!Number.isFinite(parsed) || parsed < 0) return 0
    return parsed
}

function normalizeDomainFilter(rawValue) {
    return String(rawValue || '').trim().toLowerCase()
}

/**
 * GET /api/settings/feedback
 *
 * Superadmin-only view of every domain's feedback. Passing `domain` narrows it to
 * one tenant; omitting it returns all of them, plus the `domains` facet the
 * settings page uses to build its filter.
 *
 * The session is bound as superadmin rather than to one domain, because the list
 * and the facet both span every tenant (see `getSuperAdminConnection`).
 */
export async function GET(request) {
    if (detectDatabaseType() !== 'postgresql') {
        return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 400 })
    }

    const adminUser = await verifyAdminToken(getAdminToken(request))
    if (!adminUser || !isSuperAdmin(adminUser)) {
        return NextResponse.json({ success: false, error: 'Unauthorized: superadmin required' }, { status: 401 })
    }

    const { searchParams } = new URL(request.url)
    const domain = normalizeDomainFilter(searchParams.get('domain'))
    const limit = parseLimit(searchParams.get('limit'))
    const offset = parseOffset(searchParams.get('offset'))

    let connection = null
    try {
        connection = await getSuperAdminConnection()

        const params = []
        const where = ['f.deleted_at IS NULL']
        if (domain) {
            params.push(domain)
            where.push(`f.domain = $${params.length}`)
        }
        const clause = `WHERE ${where.join(' AND ')}`

        const countResult = await connection.query(
            `SELECT COUNT(*)::int AS total FROM user_feedback f ${clause}`,
            params
        )

        const listResult = await connection.query(
            `SELECT f.id, f.domain, f.category, f.status, f.body, f.username, f.external_ref,
                    f.resolution_note, f.created_at, f.updated_at, f.resolved_at,
                    (SELECT count(*)::int FROM user_feedback_selections s WHERE s.feedback_id = f.id) AS selection_count,
                    COALESCE((
                            SELECT json_agg(json_build_object(
                                'id', s.id,
                                'position', s.position,
                                'targetType', s.target_type,
                                'targetId', s.target_id,
                                'targetField', s.target_field,
                                'selectionText', s.selection_text,
                                'selectionAnchor', s.selection_anchor,
                                'createdAt', s.created_at
                            ) ORDER BY s.position, s.id)
                            FROM user_feedback_selections s
                            WHERE s.feedback_id = f.id
                        ), '[]'::json) AS selections,
                    COALESCE((
                            SELECT json_agg(json_build_object(
                                'id', n.id,
                                'authorUsername', n.author_username,
                                'body', n.body,
                                'createdAt', n.created_at
                            ) ORDER BY n.created_at, n.id)
                            FROM user_feedback_notes n
                            WHERE n.feedback_id = f.id
                        ), '[]'::json) AS notes
             FROM user_feedback f
             ${clause}
             ORDER BY f.created_at DESC, f.id DESC
             LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
            [...params, limit, offset]
        )

        const domainsResult = await connection.query(
            'SELECT DISTINCT domain FROM user_feedback ORDER BY domain'
        )

        return NextResponse.json({
            success: true,
            feedback: (listResult.rows || []).map((row) => ({
                id: row.id,
                domain: row.domain,
                category: row.category,
                status: row.status,
                body: row.body,
                username: row.username,
                externalRef: row.external_ref || '',
                resolutionNote: row.resolution_note || '',
                selectionCount: Number(row.selection_count) || 0,
                selections: normalizeFeedbackSelections(row.selections),
                createdAt: row.created_at,
                updatedAt: row.updated_at,
                resolvedAt: row.resolved_at,
                notes: Array.isArray(row.notes) ? row.notes : [],
            })),
            total: countResult.rows?.[0]?.total ?? 0,
            domains: (domainsResult.rows || []).map((row) => row.domain).filter(Boolean),
            limit,
            offset,
        })
    } catch (error) {
        if (String(error?.message || '').toLowerCase().includes('does not exist')) {
            return NextResponse.json(
                { success: false, error: 'Feedback tables are not provisioned. Run npm run db:init.' },
                { status: 503 }
            )
        }
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to load feedback' },
            { status: 500 }
        )
    } finally {
        if (connection?.end) await connection.end().catch(() => { })
    }
}
