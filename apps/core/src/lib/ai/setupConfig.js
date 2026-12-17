// Guided AI setup: one all-feature provider, or per-service selections for
// advanced users. Client-safe so the setup form and the route share validation.

import {
    AI_PROVIDER_OPENAI,
    AI_PROVIDER_OPENROUTER,
    getAiProviderMeta,
    normalizeAiProvider,
} from './providers.js'
import {
    AI_SERVICE_CHAT,
    AI_SERVICE_KEYS,
    AI_SERVICE_META,
    getServiceProviderOptions,
    normalizeAiServiceSettings,
    serviceSupportsProvider,
} from './services.js'
import {
    aiProviderToAssistantProvider,
    normalizeDomainAiFeatureConfigs,
    normalizeDomainAiFeaturePresets,
    normalizeDomainAiProviderApiKeys,
} from '../domainAiFeatures.js'

/**
 * Providers that can run the Assistant, reporting/analysis/scribe jobs, web
 * search and transcription on one key. Gemini supports all three capabilities
 * on paper, but the jobs worker only speaks the OpenAI and Anthropic dialects,
 * so reusing it for reporting would silently fall back to another vendor.
 */
export const ALL_FEATURE_PROVIDER_IDS = [
    AI_PROVIDER_OPENAI,
    AI_PROVIDER_OPENROUTER,
]

export const AI_SETUP_MODE_SINGLE = 'single'
export const AI_SETUP_MODE_ADVANCED = 'advanced'

function normalizeString(value) {
    return String(value || '').trim()
}

export function getAllFeatureProviderOptions() {
    return ALL_FEATURE_PROVIDER_IDS.map((id) => {
        const meta = getAiProviderMeta(id)
        return {
            id,
            label: meta.label,
            defaultModel: meta.defaultModel,
            transcriptionDefaultModel: meta.transcriptionDefaultModel,
            capabilities: meta.capabilities,
        }
    })
}

export function getSetupServiceOptions() {
    return Object.fromEntries(
        AI_SERVICE_KEYS.map((service) => [service, getServiceProviderOptions(service)])
    )
}

export { AI_SERVICE_KEYS, AI_SERVICE_META }

function normalizeSingleModel(service, provider) {
    const meta = getAiProviderMeta(provider)
    return service === 'transcription' ? meta.transcriptionDefaultModel : meta.defaultModel
}

export function normalizeAiSetupInput(input) {
    const source = input && typeof input === 'object' ? input : {}
    const mode = source.mode === AI_SETUP_MODE_ADVANCED ? AI_SETUP_MODE_ADVANCED : AI_SETUP_MODE_SINGLE

    if (mode === AI_SETUP_MODE_SINGLE) {
        return {
            mode,
            provider: normalizeAiProvider(source.provider, ''),
            apiKey: normalizeString(source.apiKey),
            services: null,
            providerApiKeys: {},
        }
    }

    const rawServices = source.services && typeof source.services === 'object' ? source.services : {}
    const services = {}
    for (const service of AI_SERVICE_KEYS) {
        const raw = rawServices[service]
        services[service] = {
            provider: normalizeAiProvider(typeof raw === 'string' ? raw : raw?.provider, ''),
            model: typeof raw === 'string' ? '' : normalizeString(raw?.model),
        }
    }

    return {
        mode,
        provider: '',
        apiKey: '',
        services,
        providerApiKeys: normalizeDomainAiProviderApiKeys(source.providerApiKeys),
    }
}

export function validateAiSetupInput(input) {
    const normalized = normalizeAiSetupInput(input)

    if (normalized.mode === AI_SETUP_MODE_SINGLE) {
        if (!ALL_FEATURE_PROVIDER_IDS.includes(normalized.provider)) {
            return {
                ok: false,
                error: 'Choose OpenAI or OpenRouter to use one provider for every feature.',
            }
        }
        return { ok: true, input: normalized }
    }

    for (const service of AI_SERVICE_KEYS) {
        const provider = normalized.services?.[service]?.provider
        if (!provider || !serviceSupportsProvider(service, provider)) {
            return {
                ok: false,
                error: `Choose a provider that supports ${AI_SERVICE_META[service].label.toLowerCase()}.`,
            }
        }
    }

    return { ok: true, input: normalized }
}

/**
 * Turn a validated setup selection into the domain-settings patch and service
 * settings to persist. Feature-level presets and overrides are cleared so the
 * setup choice applies to every feature; they can be re-added from each
 * feature's menu later.
 */
export function buildAiSetupPatch(input, existingSettings = {}) {
    const validation = validateAiSetupInput(input)
    if (!validation.ok) return validation

    const normalized = validation.input
    const existing = existingSettings && typeof existingSettings === 'object' ? existingSettings : {}
    const existingKeys = normalizeDomainAiProviderApiKeys(existing.aiProviderApiKeys)
    const nextProviderKeys = { ...existingKeys }

    let services
    if (normalized.mode === AI_SETUP_MODE_SINGLE) {
        services = normalizeAiServiceSettings(
            Object.fromEntries(
                AI_SERVICE_KEYS.map((service) => [
                    service,
                    {
                        provider: normalized.provider,
                        model: normalizeSingleModel(service, normalized.provider),
                    },
                ])
            )
        )
        if (normalized.apiKey) nextProviderKeys[normalized.provider] = normalized.apiKey
    } else {
        services = normalizeAiServiceSettings(normalized.services)
        for (const [provider, key] of Object.entries(normalized.providerApiKeys)) {
            if (key) nextProviderKeys[provider] = key
        }
    }

    const chatProvider = services[AI_SERVICE_CHAT].provider
    const chatModel = services[AI_SERVICE_CHAT].model
    const chatKey = nextProviderKeys[chatProvider]
        || (normalizeAiProvider(existing.aiVendor, '') === chatProvider ? normalizeString(existing.aiApiKey) : '')

    const domainPatch = {
        aiVendor: chatProvider,
        aiModel: chatModel,
        aiBaseUrl: '',
        aiApiKey: chatKey,
        aiProviderApiKeys: normalizeDomainAiProviderApiKeys(nextProviderKeys),
        aiFeaturePresets: normalizeDomainAiFeaturePresets({}),
        aiFeatureConfigs: normalizeDomainAiFeatureConfigs({}),
        assistantProvider: aiProviderToAssistantProvider(chatProvider),
        assistantModel: '',
    }

    return { ok: true, domainPatch, services }
}

/** Providers used by a resolved service selection, in stable order. */
export function listSetupProviders(services) {
    const seen = new Set()
    const providers = []
    for (const service of AI_SERVICE_KEYS) {
        const provider = normalizeAiProvider(services?.[service]?.provider, '')
        if (!provider || seen.has(provider)) continue
        seen.add(provider)
        providers.push(provider)
    }
    return providers
}
