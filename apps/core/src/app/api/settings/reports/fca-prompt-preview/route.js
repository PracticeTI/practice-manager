import { NextResponse } from 'next/server'

import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { buildFcaPromptPreview } from '@practice-manager/jobs/fcaReportGeneration'

function normalizeDomainKey(value) {
	return String(value || '').trim().toLowerCase()
}

/**
 * The section prompt as the worker would send it, for the report settings preview.
 *
 * Composed by the worker itself so the preview cannot drift from what is actually sent: every rule
 * the practice cannot edit, and the order they arrive in, is whatever the writer really builds.
 */
export async function POST(request) {
	try {
		const authHeader = request.headers.get('authorization') || ''
		const adminToken = authHeader.startsWith('Bearer ') ? authHeader.slice('Bearer '.length).trim() : ''
		const adminUser = await verifyAdminToken(adminToken)
		if (!adminUser) {
			return NextResponse.json({ error: 'Unauthorized: valid admin token required' }, { status: 401 })
		}

		const payload = await request.json().catch(() => ({}))
		const requestedDomain = normalizeDomainKey(payload?.domain)
		const scopedDomain = normalizeDomainKey(adminUser?.domain)

		if (!isSuperAdmin(adminUser) && (!scopedDomain || (requestedDomain && requestedDomain !== scopedDomain))) {
			return NextResponse.json({ error: 'Forbidden: cannot preview requested domain' }, { status: 403 })
		}

		const preview = buildFcaPromptPreview({
			promptConfig: payload?.promptConfig && typeof payload.promptConfig === 'object' ? payload.promptConfig : {},
			sectionId: String(payload?.sectionId || '').trim(),
			reportStyle: String(payload?.reportStyle || '').trim(),
			domain: requestedDomain,
			practiceName: String(payload?.practiceName || '').trim(),
		})

		return NextResponse.json({ success: true, preview })
	} catch (error) {
		return NextResponse.json({ error: error?.message || 'Failed to build the prompt preview' }, { status: 500 })
	}
}
