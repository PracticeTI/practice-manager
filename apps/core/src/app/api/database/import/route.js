import { NextResponse } from 'next/server'
import { detectDatabaseType } from '@/lib/database'
import { getDomainBoundConnection } from '@/lib/domainScopedConnection'
import { activityActorFromAdminUser, recordImportActivity } from '@/lib/activities'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { selectAdminDomainScope } from '@/lib/adminDomainScopePolicy'
import {
    MAX_UPLOAD_BYTES,
    PatientImportValidationError,
    importPatientExportPackage,
    parsePatientImportUpload,
} from '@/lib/patientImportPackage'

export const runtime = 'nodejs'

function readBoolean(value) {
    return ['1', 'true', 'yes'].includes(String(value || '').trim().toLowerCase())
}

async function readImportFiles(request) {
    const contentLength = Number.parseInt(request.headers.get('content-length') || '', 10)
    if (Number.isFinite(contentLength) && contentLength > MAX_UPLOAD_BYTES + (5 * 1024 * 1024)) {
        throw new PatientImportValidationError('The selected files exceed the 25 MB import limit', {
            status: 413,
        })
    }

    const formData = await request.formData().catch(() => null)
    if (!formData) {
        throw new PatientImportValidationError('Import data must be submitted as multipart form data')
    }

    const files = formData.getAll('files')
    if (files.length === 0 && formData.get('file')) files.push(formData.get('file'))
    const declaredBytes = files.reduce(
        (total, file) => total + Number(typeof file?.size === 'number' ? file.size : 0),
        0
    )
    if (declaredBytes > MAX_UPLOAD_BYTES) {
        throw new PatientImportValidationError('The selected files exceed the 25 MB import limit', {
            status: 413,
        })
    }

    const uploads = await Promise.all(files.map(async (file) => {
        if (!file || typeof file.arrayBuffer !== 'function') {
            throw new PatientImportValidationError('Each upload must be a file')
        }
        return {
            name: String(file.name || 'upload'),
            buffer: Buffer.from(await file.arrayBuffer()),
        }
    }))

    return {
        domain: formData.get('domain'),
        dryRun: readBoolean(formData.get('dryRun')),
        uploads,
    }
}

export async function POST(request) {
    if (detectDatabaseType() !== 'postgresql') {
        return NextResponse.json(
            { success: false, error: 'Relational database required' },
            { status: 400 }
        )
    }

    let connection = null
    try {
        const authHeader = request.headers.get('authorization') || ''
        const token = authHeader.startsWith('Bearer ')
            ? authHeader.slice('Bearer '.length).trim()
            : ''
        const adminUser = token
            ? await verifyAdminToken(token, {
                path: request.nextUrl?.pathname,
                method: request.method,
                host: request.headers.get('x-forwarded-host') || request.headers.get('host'),
            })
            : null
        if (!adminUser) {
            return NextResponse.json(
                { success: false, error: 'Missing or invalid admin token' },
                { status: 401 }
            )
        }

        const requestData = await readImportFiles(request)
        const context = selectAdminDomainScope(
            adminUser,
            requestData.domain,
            isSuperAdmin(adminUser)
        )
        if (context?.error) {
            return NextResponse.json(
                { success: false, error: context.error },
                { status: context.status }
            )
        }

        const packageData = await parsePatientImportUpload(requestData.uploads)
        connection = await getDomainBoundConnection(context.domain, {
            username: adminUser?.username,
            userId: adminUser?.userId || adminUser?.sub,
        })

        await connection.query('BEGIN')
        try {
            const summary = await importPatientExportPackage(connection, packageData, {
                domain: context.domain,
                dryRun: requestData.dryRun,
            })

            await recordImportActivity({
                domain: context.domain,
                entityType: 'patient',
                summary,
                fileName: packageData.fileNames.join(', '),
                source: 'practice-manager-export',
                actor: activityActorFromAdminUser(adminUser),
            }, { connection })

            if (requestData.dryRun) await connection.query('ROLLBACK')
            else await connection.query('COMMIT')

            return NextResponse.json({
                success: true,
                data: summary,
            })
        } catch (error) {
            await connection.query('ROLLBACK').catch(() => {})
            throw error
        }
    } catch (error) {
        const status = error instanceof PatientImportValidationError
            ? error.status
            : 500
        return NextResponse.json(
            { success: false, error: error?.message || 'Failed to import patient data' },
            { status }
        )
    } finally {
        if (connection?.end) await connection.end().catch(() => {})
    }
}
