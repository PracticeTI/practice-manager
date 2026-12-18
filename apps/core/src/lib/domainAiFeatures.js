// Per-feature AI provider/model presets for a domain.
//
// A feature stores `{ provider, tier }`, where `tier` is the same
// Flagship/Balanced/Value tier the Reporting Settings matrix uses. The model
// itself is resolved from the shared provider-model catalog so one catalog edit
// updates every feature. An empty preset means "use the domain default vendor
// and model" (the AI & Defaults fields), which keeps older domain records
// working unchanged.
//
// Client-safe: no process.env reads and no server-only imports.

import {
    AI_PROVIDER_IDS,
    getAiProviderLabel,
    normalizeAiProvider,
} from './ai/providers.js'
import {
    DEFAULT_REPORT_AI_PROVIDER_MODELS,
    REPORT_AI_PROVIDER_KEYS,
    REPORT_AI_TIER_KEYS,
    normalizeReportAiProviderModels,
} from './reportAiProviders.js'

export const DOMAIN_AI_FEATURE_INTAKE_ASSISTANT = 'intakeAssistant'
export const DOMAIN_AI_FEATURE_BOOKING_ASSISTANT = 'bookingAssistant'
export const DOMAIN_AI_FEATURE_QUOTE_WRITER = 'quoteWriter'
export const DOMAIN_AI_FEATURE_ADMIN_ASSISTANT = 'adminAssistant'
export const DOMAIN_AI_FEATURE_REPORTING = 'reporting'
export const DOMAIN_AI_FEATURE_ANALYSIS = 'analysis'
export const DOMAIN_AI_FEATURE_SCRIBE = 'scribe'
export const DOMAIN_AI_FEATURE_TRANSCRIPTION = 'transcription'

export const DOMAIN_AI_FEATURE_KEYS = [
    DOMAIN_AI_FEATURE_INTAKE_ASSISTANT,
    DOMAIN_AI_FEATURE_BOOKING_ASSISTANT,
    DOMAIN_AI_FEATURE_QUOTE_WRITER,
    DOMAIN_AI_FEATURE_ADMIN_ASSISTANT,
    DOMAIN_AI_FEATURE_REPORTING,
    DOMAIN_AI_FEATURE_ANALYSIS,
    DOMAIN_AI_FEATURE_SCRIBE,
    DOMAIN_AI_FEATURE_TRANSCRIPTION,
]

export const DOMAIN_AI_FEATURE_META = {
    [DOMAIN_AI_FEATURE_INTAKE_ASSISTANT]: {
        label: 'Intake assistant',
        description: 'Public intake form chat.',
    },
    [DOMAIN_AI_FEATURE_BOOKING_ASSISTANT]: {
        label: 'Booking assistant',
        description: 'Public booking page chat.',
    },
    [DOMAIN_AI_FEATURE_QUOTE_WRITER]: {
        label: 'Quote Writer',
        description: 'Patient overview quote drafting.',
    },
    [DOMAIN_AI_FEATURE_ADMIN_ASSISTANT]: {
        label: 'Admin AI Assistant',
        description: 'Admin assistant chat.',
    },
    [DOMAIN_AI_FEATURE_REPORTING]: {
        label: 'Reporting',
        description: 'Formal report writing and drafting.',
    },
    [DOMAIN_AI_FEATURE_ANALYSIS]: {
        label: 'FCA Analyst',
        description: 'Analysis and intervention recommendations.',
    },
    [DOMAIN_AI_FEATURE_SCRIBE]: {
        label: 'Transcript Summariser',
        description: 'Transcript summaries and assessment drafting.',
    },
    [DOMAIN_AI_FEATURE_TRANSCRIPTION]: {
        label: 'Transcription',
        description: 'Live session audio to text.',
    },
}

export const DOMAIN_AI_TIER_LABELS = {
    flagship: 'Flagship',
    balanced: 'Balanced',
    value: 'Value',
}

export const DEFAULT_DOMAIN_AI_FEATURE_PRESETS = Object.freeze(
    Object.fromEntries(DOMAIN_AI_FEATURE_KEYS.map((feature) => [feature, { provider: '', tier: '' }]))
)

function normalizeString(value) {
    return String(value || '').trim()
}

export function normalizeDomainAiFeatureKey(value) {
    const normalized = normalizeString(value)
    return DOMAIN_AI_FEATURE_KEYS.includes(normalized) ? normalized : ''
}

/**
 * A preset is all-or-nothing: a provider without a valid tier, or a tier
 * without a known provider, collapses to "use the domain default" so a
 * half-written setting can never dispatch to an unexpected model.
 */
function normalizeFeaturePreset(input) {
    const source = input && typeof input === 'object' ? input : {}
    const provider = normalizeAiProvider(source.provider, '')
    const tier = normalizeString(source.tier).toLowerCase()

    if (!provider || !REPORT_AI_TIER_KEYS.includes(tier)) {
        return { provider: '', tier: '' }
    }

    return { provider, tier }
}

export function normalizeDomainAiFeaturePresets(input) {
    const source = input && typeof input === 'object' ? input : {}
    const result = {}

    for (const feature of DOMAIN_AI_FEATURE_KEYS) {
        result[feature] = normalizeFeaturePreset(source[feature])
    }

    return result
}

/**
 * Per-feature model/API-key overrides saved in the domain settings record.
 *
 * Unlike the provider/tier presets above, an override can name a free-text
 * model, its own base URL, and its own API key. A blank field inherits that
 * dimension from the domain/report settings for the feature.
 */
function normalizeFeatureBaseUrl(value) {
    const raw = normalizeString(value)
    if (!raw) return ''

    try {
        const parsed = new URL(raw)
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return ''
        return parsed.href.replace(/\/+$/, '')
    } catch {
        return ''
    }
}

function normalizeFeatureConfig(input) {
    const source = input && typeof input === 'object' ? input : {}
    return {
        provider: normalizeAiProvider(source.provider, ''),
        model: normalizeString(source.model),
        baseUrl: normalizeFeatureBaseUrl(source.baseUrl),
        apiKey: normalizeString(source.apiKey),
    }
}

export function normalizeDomainAiFeatureConfigs(input) {
    const source = input && typeof input === 'object' ? input : {}
    const result = {}

    for (const feature of DOMAIN_AI_FEATURE_KEYS) {
        result[feature] = normalizeFeatureConfig(source[feature])
    }

    return result
}

/**
 * Merge an incoming config map over the stored one, keeping stored API keys
 * unless the incoming map supplies a non-empty replacement. Public reads
 * return sanitized configs (no raw key), so a full-settings save can never
 * erase a key it never saw.
 */
export function mergeDomainAiFeatureConfigs(incoming, existing) {
    const next = normalizeDomainAiFeatureConfigs(incoming)
    const previous = normalizeDomainAiFeatureConfigs(existing)

    for (const feature of DOMAIN_AI_FEATURE_KEYS) {
        if (!next[feature].apiKey && previous[feature].apiKey) {
            next[feature].apiKey = previous[feature].apiKey
        }
    }

    return next
}

export function isDomainAiFeatureConfigEmpty(config) {
    if (!config || typeof config !== 'object') return true
    return !config.provider && !config.model && !config.baseUrl && !config.apiKey
}

/**
 * Domain-level API keys keyed by provider. This lets a domain configure more
 * than one vendor (for example, OpenAI for chat and OpenRouter for
 * transcription) without a key being sent to the wrong provider.
 */
export function normalizeDomainAiProviderApiKeys(input) {
    const source = input && typeof input === 'object' ? input : {}
    const result = {}

    for (const provider of AI_PROVIDER_IDS) {
        const key = normalizeString(source[provider])
        if (key) result[provider] = key
    }

    return result
}

/** Keep stored provider keys and apply non-empty replacements from `incoming`. */
export function mergeDomainAiProviderApiKeys(existing, incoming) {
    const next = { ...normalizeDomainAiProviderApiKeys(existing) }
    const source = incoming && typeof incoming === 'object' ? incoming : {}

    for (const provider of AI_PROVIDER_IDS) {
        const key = normalizeString(source[provider])
        if (key) next[provider] = key
    }

    return normalizeDomainAiProviderApiKeys(next)
}

export function sanitizeDomainAiProviderApiKeys(input) {
    const normalized = normalizeDomainAiProviderApiKeys(input)
    const result = {}

    for (const provider of AI_PROVIDER_IDS) {
        result[provider] = {
            hasApiKey: Boolean(normalized[provider]),
            apiKeyMasked: maskFeatureApiKey(normalized[provider]),
        }
    }

    return result
}

export function getDomainAiProviderApiKey(domainSettings, provider) {
    const key = normalizeAiProvider(provider, '')
    if (!key) return ''
    return normalizeDomainAiProviderApiKeys(domainSettings?.aiProviderApiKeys)[key] || ''
}

/**
 * Providers that have a per-feature API key saved. Used by status checks so a
 * feature configured from its own menu counts as a configured provider.
 */
export function listDomainAiFeatureKeyProviders(domainSettings) {
    const configs = normalizeDomainAiFeatureConfigs(domainSettings?.aiFeatureConfigs)
    const fallbackVendor = normalizeAiProvider(domainSettings?.aiVendor, '')
    const providers = new Set()

    for (const feature of DOMAIN_AI_FEATURE_KEYS) {
        const config = configs[feature]
        if (!config.apiKey) continue
        const provider = config.provider || fallbackVendor
        if (provider) providers.add(provider)
    }

    return [...providers]
}

export function getDomainAiFeatureConfig(domainSettings, feature) {
    const key = normalizeDomainAiFeatureKey(feature)
    if (!key) return null
    const source = domainSettings && typeof domainSettings === 'object' ? domainSettings.aiFeatureConfigs : null
    return normalizeDomainAiFeatureConfigs(source)[key]
}

function maskFeatureApiKey(value) {
    const raw = normalizeString(value)
    if (!raw) return ''
    if (raw.length <= 8) return '********'
    return `${raw.slice(0, 4)}${'*'.repeat(Math.max(raw.length - 6, 4))}${raw.slice(-2)}`
}

export function sanitizeDomainAiFeatureConfigs(input) {
    const normalized = normalizeDomainAiFeatureConfigs(input)
    const result = {}

    for (const feature of DOMAIN_AI_FEATURE_KEYS) {
        const config = normalized[feature]
        result[feature] = {
            provider: config.provider,
            model: config.model,
            baseUrl: config.baseUrl,
            apiKey: '',
            hasApiKey: Boolean(config.apiKey),
            apiKeyMasked: maskFeatureApiKey(config.apiKey),
        }
    }

    return result
}

export function getDomainAiPresetValue(provider, tier) {
    const normalizedProvider = normalizeAiProvider(provider, '')
    const normalizedTier = normalizeString(tier).toLowerCase()
    if (!normalizedProvider || !REPORT_AI_TIER_KEYS.includes(normalizedTier)) return ''
    return `${normalizedProvider}:${normalizedTier}`
}

export function parseDomainAiPresetValue(value) {
    const [providerRaw, tierRaw] = normalizeString(value).split(':')
    const provider = normalizeAiProvider(providerRaw, '')
    const tier = normalizeString(tierRaw).toLowerCase()
    if (!provider || !REPORT_AI_TIER_KEYS.includes(tier)) {
        return { provider: '', tier: '' }
    }
    return { provider, tier }
}

/** The same provider × tier matrix offered in Reporting Settings. */
export function buildDomainAiPresetOptions(providerModels) {
    const models = normalizeReportAiProviderModels(providerModels || DEFAULT_REPORT_AI_PROVIDER_MODELS)
    const options = []

    for (const provider of REPORT_AI_PROVIDER_KEYS) {
        for (const tier of REPORT_AI_TIER_KEYS) {
            const model = normalizeString(models?.[provider]?.[tier])
            if (!model) continue

            const providerLabel = getAiProviderLabel(provider)
            const tierLabel = DOMAIN_AI_TIER_LABELS[tier] || tier
            options.push({
                value: `${provider}:${tier}`,
                provider,
                tier,
                model,
                providerLabel,
                tierLabel,
                label: `${providerLabel} · ${tierLabel} (${model})`,
            })
        }
    }

    return options
}

/** Find the tier whose model matches the domain's free-text AI model. */
export function findDomainAiPresetValue(providerModels, provider, model) {
    const normalizedProvider = normalizeAiProvider(provider, '')
    const normalizedModel = normalizeString(model)
    if (!normalizedProvider || !normalizedModel) return ''

    const models = normalizeReportAiProviderModels(providerModels || DEFAULT_REPORT_AI_PROVIDER_MODELS)
    for (const tier of REPORT_AI_TIER_KEYS) {
        if (normalizeString(models?.[normalizedProvider]?.[tier]) === normalizedModel) {
            return `${normalizedProvider}:${tier}`
        }
    }

    return ''
}

/**
 * Resolve one feature to the provider/model it will actually use.
 * `custom` is false when the feature inherits the domain default selection.
 */
export function resolveDomainAiFeatureSelection(feature, presets, {
    providerModels = null,
    fallbackProvider = '',
    fallbackModel = '',
} = {}) {
    const key = normalizeDomainAiFeatureKey(feature)
    if (!key) return null

    const preset = normalizeDomainAiFeaturePresets(presets)[key]
    if (preset.provider && preset.tier) {
        const models = normalizeReportAiProviderModels(providerModels || DEFAULT_REPORT_AI_PROVIDER_MODELS)
        return {
            feature: key,
            custom: true,
            provider: preset.provider,
            providerLabel: getAiProviderLabel(preset.provider),
            tier: preset.tier,
            tierLabel: DOMAIN_AI_TIER_LABELS[preset.tier] || preset.tier,
            model: normalizeString(models?.[preset.provider]?.[preset.tier]),
        }
    }

    const provider = normalizeAiProvider(fallbackProvider)
    return {
        feature: key,
        custom: false,
        provider,
        providerLabel: getAiProviderLabel(provider),
        tier: '',
        tierLabel: '',
        model: normalizeString(fallbackModel)
            || normalizeString(DEFAULT_REPORT_AI_PROVIDER_MODELS?.[provider]?.balanced),
    }
}

export function resolveDomainAiFeaturePreset(feature, presets, providerModels = null) {
    const selection = resolveDomainAiFeatureSelection(feature, presets, { providerModels })
    if (!selection?.custom) return null

    return {
        provider: selection.provider,
        providerLabel: selection.providerLabel,
        tier: selection.tier,
        tierLabel: selection.tierLabel,
        model: selection.model,
    }
}

/**
 * The assistant's own provider ids include two Google credential paths, while
 * the shared matrix only knows the `gemini` catalog provider.
 */
export function assistantProviderToAiProvider(value) {
    const provider = normalizeString(value).toLowerCase() || 'google-vertex'
    if (provider === 'google-vertex' || provider === 'google') return 'gemini'
    return normalizeAiProvider(provider, '')
}

/**
 * Applied when an `adminAssistant` preset is used: a catalog `gemini` preset
 * runs through the Gemini API key path, not Vertex.
 */
export function aiProviderToAssistantProvider(value) {
    const provider = normalizeAiProvider(value, '')
    if (!provider) return ''
    return provider === 'gemini' ? 'google' : provider
}
