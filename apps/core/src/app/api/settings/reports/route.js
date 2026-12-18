import { NextResponse } from 'next/server'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { readReportSettingsForDomain, writeReportSettingsForDomain } from '@/lib/reportSettingsStore'
import { readDomainPracticeName } from '@/lib/domainPracticeName'
import { readDomainAdminTimeZone } from '@/lib/adminUsers'
import { mergeLibraryTemplates } from '@/lib/templateLibraryServer'
import { readAiProviderModelCatalog } from '@/lib/aiProviderModelCatalog'
import {
	DEFAULT_REPORT_AI_PROVIDER,
	DEFAULT_REPORT_AI_TIER,
	DEFAULT_REPORT_AI_PROVIDER_MODELS,
	getReportAiProviderApiKeyAvailability,
	getReportAiProviderDisplayName,
	normalizeReportAiProvider,
	normalizeReportAiTier,
	normalizeReportAiProviderModels,
	resolveReportAiSelection,
} from '@/lib/reportAiProviders'
import {
	DEFAULT_STRICT_TEMPLATE_POLICY,
	DEFAULT_TEMPLATE_MODE,
	getStrictTemplatePolicies,
	normalizeReportTypeTemplateSettings,
	validateReportTypeTemplateBindings,
} from '@/lib/reportTemplatePolicies'
import { normalizeFcaLanguageManifestOverride } from '@/lib/fcaLanguageManifest'
import { ASSESSMENT_TEMPLATE_AGENT_KEYS, normalizeAssessmentTemplates } from '@/lib/assessmentTemplates'
import { FCA_VOICE_PROMPT_DEFAULT } from '@/lib/fcaPromptDefaults'

const DEFAULT_REPORT_TYPE = {
	id: 'general-progress',
	name: 'General Progress',
	description: 'Default report template for general progress reporting.',
	templateId: null,
	templateMode: DEFAULT_TEMPLATE_MODE,
	strictTemplatePolicy: DEFAULT_STRICT_TEMPLATE_POLICY,
	requiredPlaceholders: [],
	requiredAnchors: [],
	isActive: true,
}

const OTF6_REPORT_TYPE = {
	id: 'otf6-initial-occupational-therapy-assessment',
	name: 'OTF6 Initial Occupational Therapy Assessment',
	description: 'Agent-ready report type for OTF6 initial occupational therapy assessment templates.',
	templateId: null,
	templateMode: DEFAULT_TEMPLATE_MODE,
	strictTemplatePolicy: DEFAULT_STRICT_TEMPLATE_POLICY,
	requiredPlaceholders: [],
	requiredAnchors: [],
	isActive: true,
}

const NDIS_FCA_REPORT_TYPE = {
	id: 'ndis-functional-capacity-assessment',
	name: 'NDIS - Functional Capacity Assessment',
	description: 'Guided interactive report builder for NDIS Functional Capacity Assessments with intelligent step-by-step guidance.',
	templateId: null,
	templateMode: DEFAULT_TEMPLATE_MODE,
	strictTemplatePolicy: DEFAULT_STRICT_TEMPLATE_POLICY,
	requiredPlaceholders: [],
	requiredAnchors: [],
	isActive: true,
}

const DEFAULT_REPORT_TYPES = [DEFAULT_REPORT_TYPE, OTF6_REPORT_TYPE, NDIS_FCA_REPORT_TYPE]

const DEFAULT_CONFIG = {
	defaultReportTypeId: DEFAULT_REPORT_TYPE.id,
	includeSourceNotesByDefault: true,
	autoSaveDrafts: true,
	requireTemplateForGeneration: false,
	providerDetails: '',
	reportHeaderText: '',
	reportHeaderLogoUrl: '',
	daysHoursAvailable: '',
	// FCA cover defaults. Each report can still change them on the builder's final step.
	fcaAssessorName: '',
	fcaAssessorCredentials: '',
	fcaReportPurpose: '',
	aiProvider: DEFAULT_REPORT_AI_PROVIDER,
	aiModelTier: DEFAULT_REPORT_AI_TIER,
	providerModels: DEFAULT_REPORT_AI_PROVIDER_MODELS,
	aiGateway: 'openai',
	openAiModel: DEFAULT_REPORT_AI_PROVIDER_MODELS.openai.balanced,
	aimlApiBaseUrl: 'https://api.aimlapi.com/v1',
	aimlApiKey: '',
	aimlProvider: 'auto',
	aimlVendor: 'Open AI',
	aimlModel: DEFAULT_REPORT_AI_PROVIDER_MODELS.openai.balanced,
}

const KEEP_EXISTING_API_KEY_SENTINEL = '__UNCHANGED__'

function normalizeDomainKey(value) {
	return String(value || '').trim().toLowerCase()
}

function getAdminTokenFromRequest(request, payload = null) {
	const authHeader = request.headers.get('authorization') || ''
	const fromHeader = authHeader.startsWith('Bearer ')
		? authHeader.slice('Bearer '.length).trim()
		: ''
	if (fromHeader) return fromHeader
	if (typeof payload?.adminToken === 'string') return payload.adminToken.trim()
	return ''
}

function resolveScopedDomain(adminUser, requestedDomain) {
	const requested = normalizeDomainKey(requestedDomain)

	if (isSuperAdmin(adminUser)) {
		return requested
	}

	const scopedDomain = normalizeDomainKey(adminUser?.domain)
	if (!scopedDomain) return ''

	if (requested && requested !== scopedDomain) {
		return null
	}

	return scopedDomain
}

function normalizeFcaPromptConfig(input) {
	const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
	// Only the voice block is editable per domain. The mechanical rules are written by the worker,
	// so a saved user prompt template is deliberately dropped instead of being merged with them.
	const systemPromptTemplate = String(source.systemPromptTemplate || '').trim() || FCA_VOICE_PROMPT_DEFAULT
	const minWords = Number.parseInt(String(source.minWords || source.minimumWords || '').trim(), 10)
	// Per-section targets are edited on the report settings Word Count tab. Keeping them in the
	// normalised shape stops a save from silently discarding a domain's overrides.
	const sectionMinWords = source.sectionMinWords && typeof source.sectionMinWords === 'object' && !Array.isArray(source.sectionMinWords)
		? Object.fromEntries(Object.entries(source.sectionMinWords).map(([key, value]) => {
			const parsed = Number.parseInt(String(value || '').trim(), 10)
			return [String(key || '').trim(), Number.isFinite(parsed) && parsed > 0 ? parsed : null]
		}).filter(([, value]) => value !== null))
		: {}

	const languageManifest = normalizeFcaLanguageManifestOverride(source.languageManifest)

	return {
		systemPromptTemplate,
		minWords: Number.isFinite(minWords) && minWords > 0 ? minWords : null,
		sectionMinWords,
		includeTableOfContentsByDefault: source.includeTableOfContentsByDefault !== false,
		// Absent means the domain uses the built-in approved stems; a stored override replaces the
		// stems for the sections it names.
		...(languageManifest ? { languageManifest } : {}),
	}
}

function normalizeReportTypeConfig(input, reportTypeId = '') {
	const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
	const normalized = {}

	if (String(reportTypeId || '').trim() === NDIS_FCA_REPORT_TYPE.id) {
		normalized.fcaPromptConfig = normalizeFcaPromptConfig(source.fcaPromptConfig)
	}

	return normalized
}

function normalizeReportTypes(input) {
	const source = Array.isArray(input) ? input : []
	const normalized = source
		.map((item, index) => {
			const fallbackId = index === 0 ? DEFAULT_REPORT_TYPE.id : `report-type-${index + 1}`
			const id = String(item?.id || '').trim() || fallbackId
			const templateSettings = normalizeReportTypeTemplateSettings(item)
			const config = normalizeReportTypeConfig(item?.config || item?.options, id)
			return {
				id,
				name: String(item?.name || '').trim() || 'Untitled Report Type',
				description: String(item?.description || '').trim(),
				templateId: String(item?.templateId || '').trim() || null,
				templateMode: templateSettings.templateMode,
				strictTemplatePolicy: templateSettings.strictTemplatePolicy,
				requiredPlaceholders: templateSettings.requiredPlaceholders,
				requiredAnchors: templateSettings.requiredAnchors,
				config,
				isActive: item?.isActive !== false,
			}
		})
		.filter((item) => item.id)

	if (normalized.length === 0) {
		return DEFAULT_REPORT_TYPES.map((item) => ({ ...item }))
	}

	if (!normalized.some((item) => item.id === OTF6_REPORT_TYPE.id)) {
		return [...normalized, { ...OTF6_REPORT_TYPE }]
	}

	if (!normalized.some((item) => item.id === NDIS_FCA_REPORT_TYPE.id)) {
		return [...normalized, { ...NDIS_FCA_REPORT_TYPE }]
	}

	return normalized
}

function normalizeTemplates(input) {
	const source = Array.isArray(input) ? input : []
	return source
		.map((item, index) => ({
			id: String(item?.id || '').trim() || `template-${index + 1}`,
			name: String(item?.name || '').trim() || String(item?.fileName || '').trim() || 'Template',
			fileName: String(item?.fileName || '').trim() || 'template.txt',
			mimeType: String(item?.mimeType || '').trim() || 'application/octet-stream',
			size: Number.parseInt(String(item?.size || '0'), 10) || 0,
			contentBase64: String(item?.contentBase64 || '').trim(),
			uploadedAt: String(item?.uploadedAt || '').trim() || new Date().toISOString(),
			source: String(item?.source || '').trim(),
			sourceDocId: String(item?.sourceDocId || '').trim(),
			sourceUrl: String(item?.sourceUrl || '').trim(),
		}))
		.filter((item) => item.id)
}

function normalizeConfig(input, reportTypes, existingAimlApiKey = '', providerModelsCatalog = null) {
	const source = input && typeof input === 'object' ? input : {}
	const knownTypeIds = new Set(reportTypes.map((item) => item.id))
	const requestedDefault = String(source.defaultReportTypeId || '').trim()
	const legacyGateway = String(source.aiGateway || '').trim().toLowerCase()
	const legacyVendor = String(source.aimlVendor || '').trim().toLowerCase()
	const inferredLegacyProvider = legacyGateway === 'aimlapi'
		? (legacyVendor.includes('claude') || legacyVendor.includes('anthropic')
			? 'claude'
			: legacyVendor.includes('gemini') || legacyVendor.includes('google')
				? 'gemini'
				: legacyVendor.includes('deepseek')
					? 'deepseek'
					: 'openai')
		: 'openai'
	const provider = normalizeReportAiProvider(source.aiProvider || inferredLegacyProvider)
	const tier = normalizeReportAiTier(source.aiModelTier)
	const providerModels = normalizeReportAiProviderModels(providerModelsCatalog || source.providerModels)
	const selected = resolveReportAiSelection({
		aiProvider: provider,
		aiModelTier: tier,
		providerModels,
	})

	const requestedAimlApiKey = String(source.aimlApiKey || '').trim()
	const aimlApiKey = requestedAimlApiKey === KEEP_EXISTING_API_KEY_SENTINEL
		? String(existingAimlApiKey || '').trim()
		: requestedAimlApiKey

	return {
		defaultReportTypeId: knownTypeIds.has(requestedDefault) ? requestedDefault : reportTypes[0].id,
		includeSourceNotesByDefault: source.includeSourceNotesByDefault !== false,
		autoSaveDrafts: source.autoSaveDrafts !== false,
		requireTemplateForGeneration: source.requireTemplateForGeneration === true,
		providerDetails: String(source.providerDetails || '').trim(),
		reportHeaderText: String(source.reportHeaderText || '').trim(),
		reportHeaderLogoUrl: String(source.reportHeaderLogoUrl || '').trim(),
		daysHoursAvailable: String(source.daysHoursAvailable || '').trim(),
		fcaAssessorName: String(source.fcaAssessorName || '').trim(),
		fcaAssessorCredentials: String(source.fcaAssessorCredentials || '').trim(),
		fcaReportPurpose: String(source.fcaReportPurpose || '').trim(),
		aiProvider: provider,
		aiModelTier: tier,
		providerModels,
		aiGateway: provider === 'openai' ? 'openai' : 'aimlapi',
		openAiModel: String(providerModels.openai?.balanced || DEFAULT_CONFIG.openAiModel).trim() || DEFAULT_CONFIG.openAiModel,
		aimlApiBaseUrl: String(source.aimlApiBaseUrl || DEFAULT_CONFIG.aimlApiBaseUrl).trim() || DEFAULT_CONFIG.aimlApiBaseUrl,
		aimlApiKey,
		aimlProvider: String(source.aimlProvider || DEFAULT_CONFIG.aimlProvider).trim().toLowerCase() || DEFAULT_CONFIG.aimlProvider,
		aimlVendor: getReportAiProviderDisplayName(selected.provider),
		aimlModel: selected.model,
	}
}

function maskApiKey(value) {
	const raw = String(value || '').trim()
	if (!raw) return ''
	if (raw.length <= 8) return `${raw.slice(0, 2)}***${raw.slice(-2)}`
	return `${raw.slice(0, 4)}***${raw.slice(-4)}`
}

function buildResponseSettings(payload, providerModelsCatalog = null) {
	const reportTypes = normalizeReportTypes(payload?.reportTypes)
	const templates = normalizeTemplates(payload?.templates)
	const config = normalizeConfig(payload?.config, reportTypes, payload?.config?.aimlApiKey, providerModelsCatalog)
	const providerKeyStatus = getReportAiProviderApiKeyAvailability()
	const selected = resolveReportAiSelection(config)

	return {
		reportTypes,
		templates,
		// One practice-wide template per assessment drafter, overridable per participant.
		assessmentTemplates: normalizeAssessmentTemplates(payload?.assessmentTemplates),
		strictTemplatePolicies: getStrictTemplatePolicies(),
		config: {
			...config,
			aiProvider: selected.provider,
			aiModelTier: selected.tier,
			providerModels: selected.providerModels,
			selectedProviderModel: selected.model,
			hasProviderApiKeys: providerKeyStatus,
			hasProviderApiKey: providerKeyStatus[selected.provider] === true,
			hasAimlApiKey: String(config.aimlApiKey || '').trim().length > 0,
			aimlApiKeyMasked: maskApiKey(config.aimlApiKey),
			aimlApiKey: '',
		},
	}
}

export async function GET(request) {
	try {
		const adminToken = getAdminTokenFromRequest(request)
		const adminUser = await verifyAdminToken(adminToken)
		if (!adminUser) {
			return NextResponse.json({ error: 'Unauthorized: valid admin token required' }, { status: 401 })
		}

		const { searchParams } = new URL(request.url)
		const domain = resolveScopedDomain(adminUser, searchParams.get('domain'))
		if (domain === null) {
			return NextResponse.json({ error: 'Forbidden: cannot load requested domain' }, { status: 403 })
		}
		if (!domain) {
			return NextResponse.json({ error: 'domain is required' }, { status: 400 })
		}

		const [stored, catalog] = await Promise.all([
			readReportSettingsForDomain(domain),
			readAiProviderModelCatalog(),
		])
		const settings = buildResponseSettings({
			reportTypes: stored?.settings?.reportTypes,
			templates: stored?.templates,
			config: stored?.settings?.config,
			assessmentTemplates: stored?.settings?.assessmentTemplates,
		}, catalog?.models)

		// The practice display name and timezone head the report-details table. The worker receives
		// them with the queued job; the builder's front-page preview reads them here so the page
		// matches.
		const [practiceName, timeZone] = await Promise.all([
			readDomainPracticeName(domain),
			readDomainAdminTimeZone(domain),
		])
		settings.practiceName = practiceName
		settings.timeZone = timeZone || 'Australia/Sydney'

		return NextResponse.json({ success: true, settings })
	} catch (error) {
		return NextResponse.json({ error: error?.message || 'Failed to load report settings' }, { status: 500 })
	}
}

export async function PATCH(request) {
	try {
		const payload = await request.json().catch(() => ({}))
		const adminToken = getAdminTokenFromRequest(request, payload)
		const adminUser = await verifyAdminToken(adminToken)
		if (!adminUser) {
			return NextResponse.json({ error: 'Unauthorized: valid admin token required' }, { status: 401 })
		}

		const domain = resolveScopedDomain(adminUser, payload?.domain)
		if (domain === null) {
			return NextResponse.json({ error: 'Forbidden: cannot save requested domain' }, { status: 403 })
		}
		if (!domain) {
			return NextResponse.json({ error: 'domain is required' }, { status: 400 })
		}

		const incoming = payload?.settings && typeof payload.settings === 'object' ? payload.settings : null
		if (!incoming) {
			return NextResponse.json({ error: 'settings object is required' }, { status: 400 })
		}

		const [existing, catalog] = await Promise.all([
			readReportSettingsForDomain(domain),
			readAiProviderModelCatalog(),
		])
		const existingConfig = existing?.settings?.config && typeof existing.settings.config === 'object'
			? existing.settings.config
			: {}

		const reportTypes = normalizeReportTypes(incoming.reportTypes)
		const templates = normalizeTemplates(incoming.templates)
		// Report types may bind to Template Library templates. Those are derived on read
		// (and stripped before persisting), so include them when validating bindings.
		const templatesForValidation = await mergeLibraryTemplates(domain, templates)
		const bindingValidation = validateReportTypeTemplateBindings({ reportTypes, templates: templatesForValidation })
		if (!bindingValidation.valid) {
			return NextResponse.json(
				{ error: `Template validation failed: ${bindingValidation.failures.join(' ')}` },
				{ status: 400 }
			)
		}
		const config = normalizeConfig(incoming.config, reportTypes, existingConfig.aimlApiKey, catalog?.models)
		const assessmentTemplates = normalizeAssessmentTemplates(incoming.assessmentTemplates)
		const missingTemplates = ASSESSMENT_TEMPLATE_AGENT_KEYS
			.map((key) => assessmentTemplates[key])
			.filter((id) => id && !templatesForValidation.some((template) => String(template?.id || '').trim() === id))
		if (missingTemplates.length > 0) {
			return NextResponse.json(
				{ error: `Assessment templates are not in this practice's library: ${missingTemplates.join(', ')}` },
				{ status: 400 }
			)
		}

		const persisted = await writeReportSettingsForDomain(domain, {
			reportTypes,
			templates,
			config,
			assessmentTemplates,
		})

		const settings = buildResponseSettings({
			reportTypes: persisted?.settings?.reportTypes,
			templates: await mergeLibraryTemplates(domain, persisted?.templates),
			config: persisted?.settings?.config,
			assessmentTemplates: persisted?.settings?.assessmentTemplates,
		}, catalog?.models)

		return NextResponse.json({ success: true, settings })
	} catch (error) {
		return NextResponse.json({ error: error?.message || 'Failed to save report settings' }, { status: 500 })
	}
}
