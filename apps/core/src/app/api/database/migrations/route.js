import { NextResponse } from 'next/server'

import { detectDatabaseType, getDatabaseConnectionString } from '@/lib/database'
import { requireOperatorAuth } from '@/lib/operatorRouteAuth'
import { readMigrationStatus } from '@/lib/migrations'

export async function GET(request) {
    const auth = await requireOperatorAuth(request)
    if (auth.response) return auth.response

    try {
        if (detectDatabaseType() !== 'postgresql') {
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
            connectionString: getDatabaseConnectionString(),
        })
        return NextResponse.json(
            { success: true, ...status },
            { headers: { 'Cache-Control': 'no-store' } },
        )
    } catch (error) {
        console.error('Database migration status error:', error)
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to read database migrations' },
            { status: 500 },
        )
    }
}
