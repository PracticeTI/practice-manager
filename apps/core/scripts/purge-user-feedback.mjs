#!/usr/bin/env node
/**
 * Delete user feedback whose retention window has elapsed.
 *
 * Feedback carries a 90-day `expires_at` (set by the table default in
 * `20261202043000_user_feedback_tables.sql`). Selections and notes cascade, so one
 * delete clears the whole submission. Soft-deleted rows (`deleted_at`) are kept
 * until this runs, which is what lets a mistaken delete be recovered.
 *
 *   npm run purge:user-feedback:dry   # report what would be deleted
 *   npm run purge:user-feedback       # delete it
 *
 * Run it as the schema owner: the runtime role is refused a cross-tenant delete by
 * the feedback policy, and the purge is deliberately not tenant-scoped.
 */

import { Client } from 'pg'

import { buildPgClientConfig } from '../src/lib/pgClientConfig.js'

const APPLY = process.argv.includes('--apply')

const connectionString = String(process.env.POSTGRES_URL || process.env.DATABASE_URL || '').trim()
if (!connectionString) {
    console.error('[purge:user-feedback] Missing POSTGRES_URL or DATABASE_URL')
    process.exitCode = 1
} else {
    const client = new Client({
        ...buildPgClientConfig(connectionString),
        application_name: 'practice-manager-user-feedback-retention',
    })
    await client.connect()

    try {
        const due = await client.query(
            'select count(*)::int as count from public.user_feedback where expires_at <= now()'
        )
        const count = due.rows[0]?.count || 0
        console.log(`[purge:user-feedback] ${count} submission(s) past their retention window`)

        if (APPLY && count > 0) {
            const deleted = await client.query(
                'delete from public.user_feedback where expires_at <= now() returning id'
            )
            console.log(`[purge:user-feedback] deleted ${deleted.rowCount} submission(s) and their selections/notes`)
        } else if (!APPLY) {
            console.log('[purge:user-feedback] dry run; re-run with --apply to delete')
        }
    } finally {
        await client.end()
    }
}
