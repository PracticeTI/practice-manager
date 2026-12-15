import { NextResponse } from 'next/server'
import { detectDatabaseType } from '@/lib/database'
import { resolveAdminDomainScope } from '@/lib/adminDomainScope'
import { getDomainBoundConnection } from '@/lib/domainScopedConnection'
import { getDomainSetting } from '@/lib/appSettings'
import { isFeedbackPageFeatureEnabled } from '@/lib/domainFeatureFlags'
import {
    normalizeFeedbackSelections,
    normalizeFeedbackStatusFilter,
    normalizeFeedbackSubmission,
} from '@/lib/userFeedback'

export const runtime = 'nodejs'

const DEFAULT_LIMIT = 100
const MAX_LIMIT = 200

function parseLimit(rawValue) {
    const parsed = Number.parseInt(String(rawValue || ''), 10)
    if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LIMIT
    return Math.min(parsed, MAX_LIMIT)
}

function isMissingTableError(error) {
    return String(error?.message || '').toLowerCase().includes('does not exist')
}

async function closeConnection(connection) {
    if (connection?.end) await connection.end().catch(() => { })
    else if (connection?.close) await connection.close().catch(() => { })
}

async function isFeedbackEnabledForDomain(domain) {
    const domainSettings = (await getDomainSetting(domain, 'management')) || {}
    return isFeedbackPageFeatureEnabled(domainSettings, domain)
}

/**
 * GET /api/admin/feedback
 *
 * What the practice has submitted, newest first. Gated by the domain's
 * `feedbackEnabled` flag, so a domain that turned Feedback off is answered with an
 * empty list rather than data the page does not surface.
 */
export async function GET(request) {
    const { searchParams } = new URL(request.url)
    const context = await resolveAdminDomainScope(request, searchParams.get('domain'))
    if (context?.error) {
        return NextResponse.json({ success: false, error: context.error }, { status: context.status || 401 })
    }

    const domain = String(context.domain || '').trim().toLowerCase()
    const limit = parseLimit(searchParams.get('limit'))
    const statusFilter = normalizeFeedbackStatusFilter(searchParams.get('status'))
    if (statusFilter.error) {
        return NextResponse.json({ success: false, error: statusFilter.error }, { status: statusFilter.status })
    }

    try {
        if (!(await isFeedbackEnabledForDomain(domain))) {
            return NextResponse.json({ success: true, enabled: false, domain, feedback: [] })
        }

        if (detectDatabaseType() !== 'postgresql') {
            return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 503 })
        }

        let connection = null
        try {
            connection = await getDomainBoundConnection(domain)

            const conditions = ['f.domain = $1', 'f.deleted_at IS NULL']
            const params = [domain]
            if (statusFilter.status) {
                params.push(statusFilter.status)
                conditions.push(`f.status = $${params.length}`)
            }
            params.push(limit)

            const result = await connection.query(
                `SELECT f.id, f.category, f.status, f.body, f.username, f.external_ref,
                        f.created_at, f.updated_at, f.resolved_at,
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
                 WHERE ${conditions.join(' AND ')}
                 ORDER BY f.created_at DESC
                 LIMIT $${params.length}`,
                params
            )

            return NextResponse.json({
                success: true,
                enabled: true,
                domain,
                feedback: (result.rows || []).map((row) => ({
                    id: row.id,
                    category: row.category,
                    status: row.status,
                    body: row.body,
                    username: row.username,
                    externalRef: row.external_ref || '',
                    selectionCount: Number(row.selection_count) || 0,
                    selections: normalizeFeedbackSelections(row.selections),
                    createdAt: row.created_at,
                    updatedAt: row.updated_at,
                    resolvedAt: row.resolved_at,
                    // Read-only here: notes are written by superadmins only, which the
                    // table's policy also enforces (see lib/rlsPolicies.js).
                    notes: Array.isArray(row.notes) ? row.notes : [],
                })),
            })
        } finally {
            await closeConnection(connection)
        }
    } catch (error) {
        if (isMissingTableError(error)) {
            return NextResponse.json(
                { success: false, error: 'Feedback tables are not provisioned. Run npm run db:init.' },
                { status: 503 }
            )
        }
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to load feedback' },
            { status: 500 }
        )
    }
}

/**
 * POST /api/admin/feedback
 *
 * Record one submission. `selections` may carry the passages it quotes (the
 * highlight picker writes them later); an empty array is the plain-text case.
 */
export async function POST(request) {
    const { searchParams } = new URL(request.url)
    const context = await resolveAdminDomainScope(request, searchParams.get('domain'))
    if (context?.error) {
        return NextResponse.json({ success: false, error: context.error }, { status: context.status || 401 })
    }

    const domain = String(context.domain || '').trim().toLowerCase()
    const username = String(context.adminUser?.username || '').trim()
    if (!username) {
        return NextResponse.json({ success: false, error: 'A signed-in admin is required' }, { status: 401 })
    }

    const payload = await request.json().catch(() => ({}))
    const submission = normalizeFeedbackSubmission(payload)
    if (submission.error) {
        return NextResponse.json(
            { success: false, error: submission.error },
            { status: submission.status }
        )
    }

    const { category, body, pagePath, metadataJson, attachmentsJson, selections } = submission

    try {
        if (!(await isFeedbackEnabledForDomain(domain))) {
            return NextResponse.json(
                { success: false, error: 'Feedback is not enabled for this domain' },
                { status: 403 }
            )
        }

        if (detectDatabaseType() !== 'postgresql') {
            return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 503 })
        }

        let connection = null
        try {
            connection = await getDomainBoundConnection(domain)
            await connection.query('BEGIN')
            try {
                const inserted = await connection.query(
                    `INSERT INTO user_feedback
                        (domain, username, category, body, page_path, metadata, attachments)
                     VALUES ($1, $2, $3, $4, $5, $6, $7)
                     RETURNING id, created_at`,
                    [domain, username, category, body, pagePath, metadataJson, attachmentsJson]
                )
                const feedbackId = inserted.rows[0].id

                for (const selection of selections) {
                    await connection.query(
                        `INSERT INTO user_feedback_selections
                            (feedback_id, domain, position, target_type, target_id, target_field,
                             selection_text, selection_anchor)
                         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                        [
                            feedbackId,
                            domain,
                            selection.position,
                            selection.targetType,
                            selection.targetId,
                            selection.targetField,
                            selection.selectionText,
                            selection.selectionAnchorJson,
                        ]
                    )
                }

                await connection.query('COMMIT')
                return NextResponse.json({
                    success: true,
                    enabled: true,
                    feedback: { id: feedbackId, createdAt: inserted.rows[0].created_at },
                })
            } catch (error) {
                await connection.query('ROLLBACK').catch(() => { })
                throw error
            }
        } finally {
            await closeConnection(connection)
        }
    } catch (error) {
        if (isMissingTableError(error)) {
            return NextResponse.json(
                { success: false, error: 'Feedback tables are not provisioned. Run npm run db:init.' },
                { status: 503 }
            )
        }
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to save feedback' },
            { status: 500 }
        )
    }
}
