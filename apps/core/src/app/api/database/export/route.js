import { NextResponse } from 'next/server'
import { detectDatabaseType, getDatabaseConnection } from '@/lib/database'
import { resolveAdminDomainScope } from '@/lib/adminDomainScope'
import { buildPatientExportZip } from '@/lib/patientExport'
import { activityActorFromAdminUser, recordActivity } from '@/lib/activities'

export const runtime = 'nodejs'

function timestampFragment(date = new Date()) {
    return date.toISOString().replace(/[:.]/g, '-').replace('T', '-').replace('Z', '')
}

export async function POST(request) {
    if (detectDatabaseType() !== 'postgresql') {
        return NextResponse.json({ success: false, error: 'Relational database required' }, { status: 400 })
    }

    let connection = null
    try {
        const payload = await request.json().catch(() => ({}))
        const context = await resolveAdminDomainScope(request, payload?.domain)
        if (context?.error) {
            return NextResponse.json({ success: false, error: context.error }, { status: context.status })
        }

        connection = await getDatabaseConnection()
        const { zipBuffer, manifest } = await buildPatientExportZip(connection, {
            domain: context.domain,
            patientIds: payload?.patientIds,
            includeCases: payload?.includeCases,
            includeAppointments: payload?.includeAppointments,
            includeNotes: payload?.includeNotes,
            includeFiles: payload?.includeFiles,
            includeTranscripts: payload?.includeTranscripts,
            modifiedSince: payload?.modifiedSince,
        })

        await recordActivity({
            domain: context.domain,
            action: 'export',
            entityType: 'patient',
            entityId: null,
            entityLabel: 'Patient export',
            actor: activityActorFromAdminUser(context.adminUser),
            metadata: {
                format: 'zip',
                counts: manifest.counts,
            },
        }, { connection })

        const fileName = `practice-export-${timestampFragment()}.zip`
        return new NextResponse(zipBuffer, {
            headers: {
                'content-type': 'application/zip',
                'content-disposition': `attachment; filename="${fileName}"`,
                'cache-control': 'no-store',
                'content-length': String(zipBuffer.length),
            },
        })
    } catch (error) {
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to export patients' },
            { status: 500 }
        )
    } finally {
        if (connection?.end) await connection.end().catch(() => {})
    }
}
