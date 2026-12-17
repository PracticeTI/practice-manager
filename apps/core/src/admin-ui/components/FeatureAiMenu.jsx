'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { MoreVertical } from 'lucide-react'
import { AI_PROVIDER_OPTIONS, getAiProviderMeta } from '@/lib/ai/providers'
import { DOMAIN_AI_FEATURE_META, normalizeDomainAiFeatureKey } from '@/lib/domainAiFeatures'
import { getAdminAuthHeaders, getCurrentUser } from '@/lib/clientAdminAuth'
import { getAdminDomainMode } from '@/lib/adminActiveDomain'

/**
 * Kebab menu on a feature page for that feature's own model and API key.
 *
 * The override is stored in the domain settings record (`aiFeatureConfigs`)
 * through /api/settings/feature-ai. Leaving a field blank inherits the domain /
 * report default for that dimension; saving is a superadmin action.
 */
export default function FeatureAiMenu({
    feature = '',
    domainKey = '',
    onSaved = null,
    initialOpen = false,
    highlight = false,
} = {}) {
    const featureKey = normalizeDomainAiFeatureKey(feature)
    const meta = DOMAIN_AI_FEATURE_META[featureKey] || null

    const [open, setOpen] = useState(initialOpen === true)
    const [loading, setLoading] = useState(false)
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    const [notice, setNotice] = useState('')
    const [data, setData] = useState(null)
    const [provider, setProvider] = useState('')
    const [model, setModel] = useState('')
    const [baseUrl, setBaseUrl] = useState('')
    const [replaceApiKey, setReplaceApiKey] = useState(false)
    const [apiKey, setApiKey] = useState('')
    const containerRef = useRef(null)

    const resolveDomain = useCallback(() => {
        const explicit = String(domainKey || '').trim().toLowerCase()
        if (explicit) return explicit
        const assigned = String(getCurrentUser()?.domain || '').trim().toLowerCase()
        if (assigned) return assigned
        try {
            return getAdminDomainMode()
        } catch {
            return 'default'
        }
    }, [domainKey])

    const applyConfig = useCallback((config) => {
        const source = config && typeof config === 'object' ? config : {}
        setProvider(String(source.provider || ''))
        setModel(String(source.model || ''))
        setBaseUrl(String(source.baseUrl || ''))
        setReplaceApiKey(false)
        setApiKey('')
    }, [])

    const loadConfig = useCallback(async () => {
        if (!featureKey) return
        setLoading(true)
        setError('')
        try {
            const headers = await getAdminAuthHeaders()
            const params = new URLSearchParams({
                domainKey: resolveDomain(),
                feature: featureKey,
            })
            const response = await fetch(`/api/settings/feature-ai?${params.toString()}`, {
                headers,
                cache: 'no-store',
            })
            const payload = await response.json().catch(() => ({}))
            if (!response.ok) {
                throw new Error(payload?.error || `Failed to load ${meta?.label || 'feature'} settings`)
            }
            setData(payload)
            applyConfig(payload?.config)
        } catch (loadError) {
            setError(loadError?.message || 'Failed to load settings')
        } finally {
            setLoading(false)
        }
    }, [applyConfig, featureKey, meta, resolveDomain])

    useEffect(() => {
        if (!initialOpen) return undefined
        let cancelled = false
        const timerId = window.setTimeout(() => {
            if (!cancelled) loadConfig()
        }, 0)
        return () => {
            cancelled = true
            window.clearTimeout(timerId)
        }
    }, [initialOpen, loadConfig])

    useEffect(() => {
        if (!open) return undefined

        function handlePointerDown(event) {
            if (!containerRef.current?.contains(event.target)) {
                setOpen(false)
            }
        }

        function handleKeyDown(event) {
            if (event.key === 'Escape') setOpen(false)
        }

        document.addEventListener('mousedown', handlePointerDown)
        document.addEventListener('keydown', handleKeyDown)
        return () => {
            document.removeEventListener('mousedown', handlePointerDown)
            document.removeEventListener('keydown', handleKeyDown)
        }
    }, [open])

    if (!featureKey || !meta) return null

    const hasStoredKey = data?.config?.hasApiKey === true
    const maskedKey = data?.config?.apiKeyMasked || ''
    const canEdit = data?.canEdit === true
    const providerMeta = provider ? getAiProviderMeta(provider) : null
    const modelChoices = featureKey === 'transcription'
        ? (providerMeta?.transcriptionModels || [])
        : (providerMeta?.modelOptions || [])
    const defaultModelHint = featureKey === 'transcription'
        ? (providerMeta?.transcriptionDefaultModel || 'provider default')
        : (providerMeta?.defaultModel || 'provider default')
    const listId = `feature-ai-models-${featureKey}`
    const hasOverride = Boolean(
        data?.config?.provider
        || data?.config?.model
        || data?.config?.baseUrl
        || data?.config?.hasApiKey
    )
    const keyInputLocked = hasStoredKey && !replaceApiKey

    function toggleMenu() {
        setNotice('')
        const nextOpen = !open
        setOpen(nextOpen)
        if (nextOpen) loadConfig()
    }

    async function handleSave() {
        if (!canEdit || saving) return
        setSaving(true)
        setError('')
        setNotice('')
        try {
            const headers = await getAdminAuthHeaders()
            const response = await fetch('/api/settings/feature-ai', {
                method: 'PATCH',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    domainKey: resolveDomain(),
                    feature: featureKey,
                    config: {
                        provider,
                        model,
                        baseUrl,
                        ...(replaceApiKey || apiKey.trim()
                            ? { replaceApiKey, apiKey }
                            : {}),
                    },
                }),
            })
            const payload = await response.json().catch(() => ({}))
            if (!response.ok) {
                throw new Error(payload?.error || `Failed to save ${meta.label} settings`)
            }
            setData(payload)
            applyConfig(payload?.config)
            setNotice('Saved.')
            if (typeof onSaved === 'function') onSaved(payload?.config)
        } catch (saveError) {
            setError(saveError?.message || 'Failed to save settings')
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="relative" ref={containerRef}>
            <button
                type="button"
                onClick={toggleMenu}
                className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors ${highlight
                    ? 'bg-amber-50 text-amber-700 ring-2 ring-amber-400 hover:bg-amber-100'
                    : 'text-gray-500 hover:bg-gray-100 hover:text-gray-900'}`}
                aria-label={`${meta.label} model settings`}
                aria-haspopup="true"
                aria-expanded={open}
                title={highlight ? `${meta.label} model & API key — setup required` : `${meta.label} model & API key`}
            >
                <MoreVertical className="h-4 w-4" strokeWidth={2} aria-hidden="true" />
            </button>

            {open && (
                <div className="absolute right-0 top-full z-40 mt-2 w-80 max-w-[calc(100vw-2rem)] rounded-xl border border-gray-200 bg-white p-3 text-left shadow-lg">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">{meta.label}</p>
                    <p className="mt-1 text-xs text-gray-500">
                        {data
                            ? (hasOverride
                                ? 'This feature uses its own model settings.'
                                : 'This feature currently inherits the default model settings.')
                            : meta.description}
                    </p>

                    {loading ? (
                        <p className="mt-3 text-xs text-gray-500">Loading settings...</p>
                    ) : (
                        <div className="mt-3 space-y-2.5">
                            <label className="block">
                                <span className="text-[11px] font-medium text-gray-600">Provider</span>
                                <select
                                    value={provider}
                                    onChange={(event) => setProvider(event.target.value)}
                                    disabled={!canEdit || saving}
                                    className="mt-1 w-full rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs disabled:opacity-60"
                                >
                                    <option value="">Use domain default</option>
                                    {AI_PROVIDER_OPTIONS.map((option) => (
                                        <option key={option.id} value={option.id}>{option.label}</option>
                                    ))}
                                </select>
                            </label>

                            <label className="block">
                                <span className="text-[11px] font-medium text-gray-600">Model</span>
                                <input
                                    list={listId}
                                    value={model}
                                    onChange={(event) => setModel(event.target.value)}
                                    disabled={!canEdit || saving}
                                    className="mt-1 w-full rounded-md border border-gray-300 px-2.5 py-1.5 font-mono text-xs disabled:opacity-60"
                                    placeholder={provider ? defaultModelHint : 'Use domain default model'}
                                    autoComplete="off"
                                />
                                <datalist id={listId}>
                                    {modelChoices.map((choice) => (
                                        <option key={choice} value={choice} />
                                    ))}
                                </datalist>
                            </label>

                            <label className="block">
                                <span className="text-[11px] font-medium text-gray-600">Base URL (optional)</span>
                                <input
                                    type="url"
                                    value={baseUrl}
                                    onChange={(event) => setBaseUrl(event.target.value)}
                                    disabled={!canEdit || saving}
                                    className="mt-1 w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-xs disabled:opacity-60"
                                    placeholder="Use provider default"
                                    autoComplete="off"
                                />
                            </label>

                            <div>
                                <span className="text-[11px] font-medium text-gray-600">API key</span>
                                {hasStoredKey && (
                                    <p className="mt-0.5 text-[11px] text-gray-500">
                                        Stored key detected ({maskedKey || 'masked'}).
                                    </p>
                                )}
                                {hasStoredKey && (
                                    <label className="mt-1 inline-flex items-center gap-1.5 text-[11px] text-gray-700">
                                        <input
                                            type="checkbox"
                                            checked={replaceApiKey}
                                            onChange={(event) => setReplaceApiKey(event.target.checked)}
                                            disabled={!canEdit || saving}
                                            className="h-3.5 w-3.5"
                                        />
                                        Replace saved key
                                    </label>
                                )}
                                <input
                                    type="password"
                                    value={apiKey}
                                    onChange={(event) => setApiKey(event.target.value)}
                                    disabled={!canEdit || saving || keyInputLocked}
                                    className="mt-1 w-full rounded-md border border-gray-300 px-2.5 py-1.5 text-xs disabled:bg-gray-100 disabled:text-gray-500"
                                    placeholder={keyInputLocked ? 'Stored key is hidden' : 'Paste API key (saved to the database)'}
                                    autoComplete="new-password"
                                />
                                {hasStoredKey && replaceApiKey && (
                                    <p className="mt-1 text-[11px] text-gray-500">
                                        Leave blank and save to remove the stored key.
                                    </p>
                                )}
                            </div>

                            {error && <p className="text-[11px] text-red-600">{error}</p>}
                            {notice && <p className="text-[11px] text-green-700">{notice}</p>}

                            <button
                                type="button"
                                onClick={handleSave}
                                disabled={!canEdit || saving || loading}
                                className="mt-1 inline-flex w-full items-center justify-center rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                {saving ? 'Saving...' : 'Save'}
                            </button>
                        </div>
                    )}
                </div>
            )}
        </div>
    )
}
