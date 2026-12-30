import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { NextResponse } from 'next/server'
import { isSuperAdmin, verifyAdminAuth } from '@/lib/auth'

export const runtime = 'nodejs'

function getCoreRoot() {
    let current = path.dirname(fileURLToPath(import.meta.url))
    while (current !== path.dirname(current)) {
        if (fs.existsSync(path.join(current, 'package.json'))
            && fs.existsSync(path.join(current, 'scripts', 'sync-private-overlay.mjs'))) {
            return current
        }
        current = path.dirname(current)
    }
    return process.cwd()
}

function getOverlayStatus(coreRoot) {
    const manifestPath = path.join(coreRoot, '.private-overlay.json')
    if (!fs.existsSync(manifestPath)) {
        return { mounted: false, fileCount: 0 }
    }

    try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
        const files = Array.isArray(manifest?.files) ? manifest.files : []
        return { mounted: files.length > 0, fileCount: files.length }
    } catch {
        return { mounted: false, fileCount: 0 }
    }
}

async function requireSuperAdmin(request) {
    const adminUser = await verifyAdminAuth(request)
    if (!adminUser) return { ok: false, status: 401, error: 'Unauthorized' }
    if (!isSuperAdmin(adminUser)) {
        return { ok: false, status: 403, error: 'Superadmin access required' }
    }
    return { ok: true }
}

export async function GET(request) {
    const authorization = await requireSuperAdmin(request)
    if (!authorization.ok) {
        return NextResponse.json({ success: false, error: authorization.error }, { status: authorization.status })
    }

    if (process.env.NODE_ENV === 'production') {
        return NextResponse.json(
            { success: false, error: 'Private overlay controls are only available in local development' },
            { status: 403 }
        )
    }

    const coreRoot = getCoreRoot()
    return NextResponse.json({
        success: true,
        ...getOverlayStatus(coreRoot),
    })
}

export async function POST(request) {
    const authorization = await requireSuperAdmin(request)
    if (!authorization.ok) {
        return NextResponse.json({ success: false, error: authorization.error }, { status: authorization.status })
    }

    if (process.env.NODE_ENV === 'production') {
        return NextResponse.json(
            { success: false, error: 'Private overlay controls are only available in local development' },
            { status: 403 }
        )
    }

    const body = await request.json().catch(() => ({}))
    const action = String(body?.action || '').trim().toLowerCase()
    if (!['remount', 'unmount'].includes(action)) {
        return NextResponse.json({ success: false, error: 'Action must be remount or unmount' }, { status: 400 })
    }

    const coreRoot = getCoreRoot()
    const scriptPath = path.join(coreRoot, 'scripts', 'sync-private-overlay.mjs')
    const args = action === 'unmount' ? [scriptPath, '--clean'] : [scriptPath]

    try {
        const output = execFileSync(process.execPath, args, {
            cwd: coreRoot,
            env: { ...process.env },
            encoding: 'utf8',
            timeout: 120000,
        })
        return NextResponse.json({
            success: true,
            action,
            output: String(output || '').trim(),
            ...getOverlayStatus(coreRoot),
        })
    } catch (error) {
        const detail = String(error?.stderr || error?.message || 'Failed to update the private overlay').trim()
        return NextResponse.json(
            { success: false, error: detail },
            { status: 500 }
        )
    }
}
