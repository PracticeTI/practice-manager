import { NextResponse } from 'next/server'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { queryReleaseMetrics } from '@/lib/releaseMetrics'

export const dynamic = 'force-dynamic'

export async function GET(request) {
    const authHeader = request.headers.get('authorization') || ''
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : ''
    const user = await verifyAdminToken(token)
    if (!user || !isSuperAdmin(user)) {
        return NextResponse.json({ success: false, error: 'Unauthorized: superadmin required' }, { status: 401 })
    }

    try {
        const rows = await queryReleaseMetrics()
        return NextResponse.json({
            success: true,
            source: 'bigquery',
            rows,
        })
    } catch (error) {
        return NextResponse.json({
            success: false,
            error: error?.message || 'Could not load release metrics',
        }, { status: 503 })
    }
}
