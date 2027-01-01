import { NextResponse } from 'next/server'

import {
    configuredMigrationConnection,
    describeDatabaseTarget,
    formatMigrationError,
} from '@/lib/migrationConnection'
import { requireOperatorAuth } from '@/lib/operatorRouteAuth'
import { applyMigrations, readMigrationStatus } from '@/lib/migrations'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function GET(request) {
    const auth = await requireOperatorAuth(request)
    if (auth.response) return auth.response

    try {
        const configured = configuredMigrationConnection()
        if (!configured) {
            return NextResponse.json({
                success: true,
                currentAppVersion: process.env.NEXT_PUBLIC_APP_VERSION || null,
                latestSchemaVersion: null,
                applied: [],
                pending: [],
                unsupported: 'Migration history is available for PostgreSQL databases',
            })
        }

        const status = await readMigrationStatus({
            connectionString: configured.connectionString,
        })
        return NextResponse.json(
            {
                success: true,
                ...status,
                target: describeDatabaseTarget(configured.connectionString),
            },
            { headers: { 'Cache-Control': 'no-store' } },
        )
    } catch (error) {
        console.error('Database migration status error:', error)
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to read database migrations' },
            { status: 500, headers: { 'Cache-Control': 'no-store' } },
        )
    }
}

/**
 * Apply pending schema migrations from Dev Tools -> Migrate.
 * Superadmin/service only; the UI shows a confirmation warning before calling this.
 */
export async function POST(request) {
    const auth = await requireOperatorAuth(request)
    if (auth.response) return auth.response

    try {
        const configured = configuredMigrationConnection()
        if (!configured) {
            return NextResponse.json(
                {
                    success: false,
                    error: 'No PostgreSQL connection is configured for migrations. Set DATABASE_MIGRATION_URL, SUPABASE_OWNER_URL, POSTGRES_URL, or DATABASE_URL.',
                },
                { status: 400, headers: { 'Cache-Control': 'no-store' } },
            )
        }

        const actor = auth.service
            ? 'service'
            : (auth.user?.username || auth.user?.email || 'superadmin')
        const result = await applyMigrations({
            connectionString: configured.connectionString,
            log: (message) => console.log(`[api/database/migrations] ${actor}: ${message}`),
        })

        const changed = result.applied.length > 0 || result.adopted.length > 0
        return NextResponse.json(
            {
                success: true,
                message: changed
                    ? 'Database migrations applied successfully'
                    : 'Database is already up to date',
                applied: result.applied,
                adopted: result.adopted,
                appliedCount: result.applied.length,
                adoptedCount: result.adopted.length,
                target: describeDatabaseTarget(configured.connectionString),
            },
            { headers: { 'Cache-Control': 'no-store' } },
        )
    } catch (error) {
        console.error('Database migration error:', error)
        return NextResponse.json(
            { success: false, error: formatMigrationError(error) },
            { status: 500, headers: { 'Cache-Control': 'no-store' } },
        )
    }
}
