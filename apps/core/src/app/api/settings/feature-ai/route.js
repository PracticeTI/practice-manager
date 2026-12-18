import { NextResponse } from 'next/server'
import { isSuperAdmin, verifyAdminToken } from '@/lib/auth'
import { getDomainSetting, setDomainSetting } from '@/lib/appSettings'
import { DEFAULT_DOMAIN_KEY } from '@/lib/domainMode'
import { normalizeAiProvider } from '@/lib/ai/providers'
import {
    DOMAIN_AI_FEATURE_KEYS,
    getDomainAiFeatureConfig,
    normalizeDomainAiFeatureConfigs,
    normalizeDomainAiFeatureKey,
    sanitizeDomainAiFeatureConfigs,
} from '@/lib/domainAiFeatures'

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

/** Superadmins and the admin assigned to a domain can manage that domain's feature AI settings. */
function canEditFeatureAi(adminUser, domainKey) {
    if (isSuperAdmin(adminUser)) return true
    const assigned = normalizeDomainKey(adminUser?.domain)
    return Boolean(assigned) && assigned === normalizeDomainKey(domainKey)
}

function sanitizeSingleConfig(featureKey, config) {
    return sanitizeDomainAiFeatureConfigs({ [featureKey]: config })[featureKey]
}

export async function GET(request) {
    try {
        const adminUser = await verifyAdminToken(getAdminTokenFromRequest(request))
        if (!adminUser) {
            return NextResponse.json({ error: 'Unauthorized: valid admin token required' }, { status: 401 })
        }

        const searchParams = new URL(request.url).searchParams
        const featureKey = normalizeDomainAiFeatureKey(searchParams.get('feature'))
        if (!featureKey) {
            return NextResponse.json(
                { error: `Unknown feature. Expected one of: ${DOMAIN_AI_FEATURE_KEYS.join(', ')}` },
                { status: 400 }
            )
        }

        const target = resolveTargetDomain(adminUser, searchParams.get('domainKey'))
        if (target.error) {
            return NextResponse.json({ error: target.error }, { status: target.status })
        }

        const domainSettings = (await getDomainSetting(target.domainKey, 'management')) || {}
        const storedConfig = getDomainAiFeatureConfig(domainSettings, featureKey) || {}

        return NextResponse.json({
            success: true,
            domainKey: target.domainKey,
            feature: featureKey,
            canEdit: canEditFeatureAi(adminUser, target.domainKey),
            config: sanitizeSingleConfig(featureKey, storedConfig),
        })
    } catch (error) {
        return NextResponse.json(
            { error: error?.message || 'Failed to load feature AI settings' },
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

        const featureKey = normalizeDomainAiFeatureKey(payload?.feature)
        if (!featureKey) {
            return NextResponse.json(
                { error: `Unknown feature. Expected one of: ${DOMAIN_AI_FEATURE_KEYS.join(', ')}` },
                { status: 400 }
            )
        }

        const incoming = payload?.config && typeof payload.config === 'object' ? payload.config : null
        if (!incoming) {
            return NextResponse.json({ error: 'config object is required' }, { status: 400 })
        }

        const target = resolveTargetDomain(adminUser, payload?.domainKey)
        if (target.error) {
            return NextResponse.json({ error: target.error }, { status: target.status })
        }
        if (!canEditFeatureAi(adminUser, target.domainKey)) {
            return NextResponse.json(
                { error: 'Forbidden: you cannot change AI settings for this domain' },
                { status: 403 }
            )
        }

        const requestedProvider = Object.prototype.hasOwnProperty.call(incoming, 'provider')
            ? String(incoming.provider || '').trim()
            : ''
        if (requestedProvider && !normalizeAiProvider(requestedProvider, '')) {
            return NextResponse.json({ error: `Unknown AI provider: ${requestedProvider}` }, { status: 400 })
        }

        const existingSettings = (await getDomainSetting(target.domainKey, 'management')) || {}
        const existingConfigs = normalizeDomainAiFeatureConfigs(existingSettings.aiFeatureConfigs)
        const current = existingConfigs[featureKey]

        const candidate = {
            provider: Object.prototype.hasOwnProperty.call(incoming, 'provider')
                ? incoming.provider
                : current.provider,
            model: Object.prototype.hasOwnProperty.call(incoming, 'model')
                ? incoming.model
                : current.model,
            baseUrl: Object.prototype.hasOwnProperty.call(incoming, 'baseUrl')
                ? incoming.baseUrl
                : current.baseUrl,
            apiKey: current.apiKey,
        }

        const replaceApiKey = incoming.replaceApiKey === true
        const incomingApiKey = typeof incoming.apiKey === 'string' ? incoming.apiKey.trim() : ''
        if (replaceApiKey) {
            candidate.apiKey = incomingApiKey
        } else if (incomingApiKey) {
            candidate.apiKey = incomingApiKey
        }

        const nextConfig = normalizeDomainAiFeatureConfigs({ [featureKey]: candidate })[featureKey]
        const nextConfigs = { ...existingConfigs, [featureKey]: nextConfig }
        const mergedEntry = {
            ...existingSettings,
            domainKey: target.domainKey,
            aiFeatureConfigs: nextConfigs,
            updatedAt: new Date().toISOString(),
        }

        const ok = await setDomainSetting(target.domainKey, 'management', mergedEntry)
        if (!ok) {
            return NextResponse.json({ error: 'Failed to persist feature AI settings' }, { status: 500 })
        }

        return NextResponse.json({
            success: true,
            domainKey: target.domainKey,
            feature: featureKey,
            canEdit: canEditFeatureAi(adminUser, target.domainKey),
            config: sanitizeSingleConfig(featureKey, nextConfig),
        })
    } catch (error) {
        return NextResponse.json(
            { error: error?.message || 'Failed to save feature AI settings' },
            { status: 500 }
        )
    }
}
