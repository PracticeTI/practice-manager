import { NextResponse } from 'next/server'

import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { readReportSettingsForDomain } from '@/lib/reportSettingsStore'
import { buildFcaPromptPreview } from '@practice-manager/jobs/fcaReportGeneration'

const NDIS_FCA_REPORT_TYPE_ID = 'ndis-functional-capacity-assessment'

function normalizeDomainKey(value) {
	return String(value || '').trim().toLowerCase()
}

/** The stored prompt config for the domain's NDIS FCA report type. */
function readStoredFcaPromptConfig(stored) {
	const reportTypes = Array.isArray(stored?.settings?.reportTypes) ? stored.settings.reportTypes : []
	const type = reportTypes.find((item) => String(item?.id || '').trim() === NDIS_FCA_REPORT_TYPE_ID) || null
	const config = type?.config && typeof type.config === 'object' ? type.config : {}
	return config.fcaPromptConfig && typeof config.fcaPromptConfig === 'object' ? config.fcaPromptConfig : {}
}

/**
 * The section prompt as the worker would send it.
 *
 * Composed by the worker itself so the preview cannot drift from what is actually sent. The settings
 * screen passes its unsaved draft config; the FCA builder omits it and gets the stored config for the
 * domain, which is what the practitioner's report will really use.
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

		const effectiveDomain = scopedDomain || requestedDomain
		const suppliedConfig = payload?.promptConfig && typeof payload.promptConfig === 'object' ? payload.promptConfig : null

		if (!suppliedConfig && !effectiveDomain) {
			return NextResponse.json({ error: 'domain is required' }, { status: 400 })
		}

		const promptConfig = suppliedConfig || readStoredFcaPromptConfig(await readReportSettingsForDomain(effectiveDomain))

		const preview = buildFcaPromptPreview({
			promptConfig,
			reportContext: payload?.reportContext && typeof payload.reportContext === 'object' ? payload.reportContext : null,
			sectionId: String(payload?.sectionId || '').trim(),
			reportStyle: String(payload?.reportStyle || '').trim(),
			domain: effectiveDomain,
			practiceName: String(payload?.practiceName || '').trim(),
		})

		return NextResponse.json({ success: true, preview, promptConfig })
	} catch (error) {
		return NextResponse.json({ error: error?.message || 'Failed to build the prompt preview' }, { status: 500 })
	}
}
