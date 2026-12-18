// The AI selection a queued job must run with.
//
// This lives outside the patient routes because every enqueue path needs it: the report job, the
// analyst job, and the analyst backfill. It used to be copy-pasted into each patient route, which
// meant the analyst backfill (which lived in the worker service) had no access to it at all - jobs
// queued there ran on a hardcoded worker default and silently ignored the domain's chosen model.

import { getDomainSetting } from '@/lib/appSettings'
import { readReportConfigForDomain } from '@/lib/reportSettingsStore'
import { readAiProviderModelCatalog } from '@/lib/aiProviderModelCatalog'
import { getAiProviderBaseUrl, getAiProviderDefaultModel, getAiProviderLabel, normalizeAiProvider } from '@/lib/ai/providers'
import { getDomainAiProviderApiKey } from '@/lib/domainAiFeatures'
import {
    DEFAULT_REPORT_AI_PROVIDER_MODELS,
    getReportAiProviderApiKeyAvailability,
    resolveReportAiSelection,
} from '@/lib/reportAiProviders'
import {
    DOMAIN_AI_FEATURE_REPORTING,
    getDomainAiFeatureConfig,
    isDomainAiFeatureConfigEmpty,
} from '@/lib/domainAiFeatures'

function normalizeDomainKey(value) {
    return String(value || '').trim().toLowerCase()
}

/**
 * Resolve the provider, tier, model, and base URL a domain's jobs should use.
 *
 * The stored model catalog wins over the domain's own copy, so an operator refreshing the catalog
 * changes every domain without re-saving its report settings. A per-feature override saved from a
 * feature page's menu (Reporting, FCA Analyst, Transcript Summariser) wins over both and can also
 * carry its own API key and base URL.
 */
export async function buildReportAiUsagePayload(domain, { feature = DOMAIN_AI_FEATURE_REPORTING } = {}) {
    const domainKey = normalizeDomainKey(domain)
    const [config, catalog, domainSettings] = await Promise.all([
        readReportConfigForDomain(domainKey),
        readAiProviderModelCatalog(),
        getDomainSetting(domainKey, 'management').catch(() => null),
    ])
    const selected = resolveReportAiSelection({
        ...config,
        providerModels: catalog?.models,
    })
    const providerApiKeyStatus = getReportAiProviderApiKeyAvailability()

    let provider = selected.provider
    let modelTier = selected.tier
    let model = selected.model
    let baseUrl = selected.baseUrl
    let featureApiKey = ''
    let domainFallback = false

    // A fresh domain has no reporting settings row, so the domain's guided AI
    // setup (or AI & Defaults) is the default until reporting settings pick a
    // provider of their own.
    const domainProvider = normalizeAiProvider(domainSettings?.aiVendor, '')
    const hasExplicitReportProvider = Boolean(String(config?.aiProvider || '').trim())
    if (!hasExplicitReportProvider && domainProvider) {
        provider = domainProvider
        modelTier = ''
        model = String(domainSettings?.aiModel || '').trim()
            || catalog?.models?.[provider]?.balanced
            || DEFAULT_REPORT_AI_PROVIDER_MODELS?.[provider]?.balanced
            || getAiProviderDefaultModel(provider)
        baseUrl = String(domainSettings?.aiBaseUrl || '').trim() || getAiProviderBaseUrl(provider)
        domainFallback = true
    }

    const featureConfig = getDomainAiFeatureConfig(domainSettings, feature)
    if (!isDomainAiFeatureConfigEmpty(featureConfig)) {
        if (featureConfig.provider) {
            provider = featureConfig.provider
            modelTier = ''
            model = featureConfig.model
                || catalog?.models?.[provider]?.balanced
                || DEFAULT_REPORT_AI_PROVIDER_MODELS?.[provider]?.balanced
                || getAiProviderDefaultModel(provider)
            baseUrl = featureConfig.baseUrl || getAiProviderBaseUrl(provider)
        } else {
            if (featureConfig.model) model = featureConfig.model
            if (featureConfig.baseUrl) baseUrl = featureConfig.baseUrl
        }
        if (featureConfig.apiKey) featureApiKey = featureConfig.apiKey
    }

    const storedDomainKey = getDomainAiProviderApiKey(domainSettings, provider)
        || (normalizeAiProvider(domainSettings?.aiVendor, '') === provider
            ? String(domainSettings?.aiApiKey || '').trim()
            : '')
    const apiKey = featureApiKey || storedDomainKey
    const providerLabel = (featureConfig.provider || domainFallback)
        ? getAiProviderLabel(provider)
        : selected.providerLabel

    return {
        gateway: provider === 'openai' ? 'openai' : 'direct',
        vendor: providerLabel,
        provider,
        modelTier,
        model,
        baseUrl,
        hasApiKey: Boolean(apiKey) || providerApiKeyStatus[provider] === true,
        ...(apiKey ? { apiKey } : {}),
    }
}
