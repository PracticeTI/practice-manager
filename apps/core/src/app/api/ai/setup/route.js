import { NextResponse } from 'next/server'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { getDomainSetting, setDomainSetting } from '@/lib/appSettings'
import { DEFAULT_DOMAIN_KEY } from '@/lib/domainMode'
import { resolveAiProviderApiKey } from '@/lib/ai/credentials'
import {
    AI_PROVIDER_IDS,
    getAiProviderLabel,
    normalizeAiProvider,
} from '@/lib/ai/providers'
import { readAiServiceSettings, writeAiServiceSettings } from '@/lib/ai/serviceSettings'
import { AI_SERVICE_CHAT, AI_SERVICE_KEYS, AI_SERVICE_META } from '@/lib/ai/services'
import {
    ALL_FEATURE_PROVIDER_IDS,
    AI_SETUP_MODE_ADVANCED,
    AI_SETUP_MODE_SINGLE,
    buildAiSetupPatch,
    getAllFeatureProviderOptions,
    getSetupServiceOptions,
    listSetupProviders,
} from '@/lib/ai/setupConfig'
import { maskApiKey } from '@/lib/domainAiConfig'
import { getDomainAiProviderApiKey } from '@/lib/domainAiFeatures'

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

function resolveTargetDomain(adminUser, requestedDomain) {
    const requested = normalizeDomainKey(requestedDomain)

    if (isSuperAdmin(adminUser)) {
        return { domainKey: requested || DEFAULT_DOMAIN_KEY }
    }

    const assigned = normalizeDomainKey(adminUser?.domain)
    if (!assigned) {
        return { error: 'Forbidden: admin domain scope required', status: 403 }
    }
    if (requested && requested !== assigned) {
        return { error: 'Forbidden: domain scope mismatch', status: 403 }
    }

    return { domainKey: assigned }
}

function buildProviderKeyStatus(domainSettings) {
    const status = {}

    for (const provider of AI_PROVIDER_IDS) {
        const storedKey = getDomainAiProviderApiKey(domainSettings, provider)
            || (normalizeAiProvider(domainSettings?.aiVendor, '') === provider
                ? String(domainSettings?.aiApiKey || '').trim()
                : '')
        const configured = Boolean(resolveAiProviderApiKey(provider, { domainSettings }))
        status[provider] = {
            configured,
            source: storedKey ? 'domain' : (configured ? 'env' : ''),
            masked: storedKey ? maskApiKey(storedKey) : '',
        }
    }

    return status
}

function resolveSuggestedMode(services) {
    const providers = new Set(AI_SERVICE_KEYS.map((service) => services?.[service]?.provider))
    if (providers.size === 1) {
        const [provider] = providers
        if (ALL_FEATURE_PROVIDER_IDS.includes(provider)) return AI_SETUP_MODE_SINGLE
    }
    return AI_SETUP_MODE_ADVANCED
}

function buildSetupResponse({ domainKey, domainSettings, services }) {
    const suggestedMode = resolveSuggestedMode(services)
    const vendor = normalizeAiProvider(domainSettings?.aiVendor, '')
    const chatProvider = normalizeAiProvider(services?.[AI_SERVICE_CHAT]?.provider, '')
    const provider = ALL_FEATURE_PROVIDER_IDS.includes(vendor)
        ? vendor
        : (ALL_FEATURE_PROVIDER_IDS.includes(chatProvider) ? chatProvider : ALL_FEATURE_PROVIDER_IDS[0])

    return {
        success: true,
        domainKey,
        canEdit: true,
        suggestedMode,
        provider,
        services,
        allFeatureProviders: getAllFeatureProviderOptions(),
        serviceOptions: getSetupServiceOptions(),
        serviceMeta: AI_SERVICE_META,
        providerKeyStatus: buildProviderKeyStatus(domainSettings),
    }
}

export async function GET(request) {
    try {
        const adminUser = await verifyAdminToken(getAdminTokenFromRequest(request))
        if (!adminUser) {
            return NextResponse.json({ error: 'Unauthorized: valid admin token required' }, { status: 401 })
        }

        const searchParams = new URL(request.url).searchParams
        const target = resolveTargetDomain(adminUser, searchParams.get('domainKey'))
        if (target.error) {
            return NextResponse.json({ error: target.error }, { status: target.status })
        }

        const [domainSettings, services] = await Promise.all([
            getDomainSetting(target.domainKey, 'management').catch(() => null),
            readAiServiceSettings().catch(() => null),
        ])

        return NextResponse.json(buildSetupResponse({
            domainKey: target.domainKey,
            domainSettings: domainSettings || {},
            services,
        }))
    } catch (error) {
        return NextResponse.json(
            { error: error?.message || 'Failed to load AI setup' },
            { status: 500 }
        )
    }
}

export async function PATCH(request) {
    try {
        const payload = await request.json().catch(() => ({}))
        const adminUser = await verifyAdminToken(getAdminTokenFromRequest(request, payload))
        if (!adminUser) {
            return NextResponse.json({ error: 'Unauthorized: valid admin token required' }, { status: 401 })
        }

        const target = resolveTargetDomain(adminUser, payload?.domainKey)
        if (target.error) {
            return NextResponse.json({ error: target.error }, { status: target.status })
        }

        const existingSettings = (await getDomainSetting(target.domainKey, 'management')) || {}
        const built = buildAiSetupPatch(payload, existingSettings)
        if (!built.ok) {
            return NextResponse.json({ error: built.error }, { status: 400 })
        }

        const nextSettings = {
            ...existingSettings,
            ...built.domainPatch,
            domainKey: target.domainKey,
            updatedAt: new Date().toISOString(),
        }

        const missingProviders = listSetupProviders(built.services).filter(
            (provider) => !resolveAiProviderApiKey(provider, { domainSettings: nextSettings })
        )
        if (missingProviders.length > 0) {
            const labels = missingProviders.map((provider) => getAiProviderLabel(provider)).join(', ')
            return NextResponse.json({
                error: `Enter an API key for ${labels}.`,
                missingProviders,
            }, { status: 400 })
        }

        const savedServices = await writeAiServiceSettings(built.services)
        if (!savedServices?.success) {
            return NextResponse.json({ error: 'Failed to persist AI service settings' }, { status: 500 })
        }

        const ok = await setDomainSetting(target.domainKey, 'management', nextSettings)
        if (!ok) {
            return NextResponse.json({ error: 'Failed to persist AI setup' }, { status: 500 })
        }

        return NextResponse.json(buildSetupResponse({
            domainKey: target.domainKey,
            domainSettings: nextSettings,
            services: savedServices.services,
        }))
    } catch (error) {
        return NextResponse.json(
            { error: error?.message || 'Failed to save AI setup' },
            { status: 500 }
        )
    }
}
