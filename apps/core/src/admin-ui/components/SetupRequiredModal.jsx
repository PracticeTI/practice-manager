'use client'

import { useEffect, useState } from 'react'
import { AI_PROVIDER_OPTIONS } from '@/lib/ai/providers'
import { AI_SERVICE_KEYS } from '@/lib/ai/services'
import { getAdminAuthHeaders } from '@/lib/clientAdminAuth'

function normalizeSetupServices(services) {
    const result = {}
    for (const service of AI_SERVICE_KEYS) {
        result[service] = {
            provider: services?.[service]?.provider || '',
            model: services?.[service]?.model || '',
        }
    }
    return result
}

function distinctProviders(services) {
    const seen = new Set()
    const providers = []
    for (const service of AI_SERVICE_KEYS) {
        const provider = String(services?.[service]?.provider || '').trim()
        if (!provider || seen.has(provider)) continue
        seen.add(provider)
        providers.push(provider)
    }
    return providers
}

export default function SetupRequiredModal({
    isOpen,
    onClose,
    databaseConfigured,
    domainKey,
    onConfigured,
}) {
    const [reloadToken, setReloadToken] = useState(0)
    const [loading, setLoading] = useState(true)
    const [loadError, setLoadError] = useState('')
    const [setup, setSetup] = useState(null)
    const [mode, setMode] = useState('single')
    const [singleProvider, setSingleProvider] = useState('openai')
    const [singleApiKey, setSingleApiKey] = useState('')
    const [advancedServices, setAdvancedServices] = useState({})
    const [advancedKeys, setAdvancedKeys] = useState({})
    const [saving, setSaving] = useState(false)
    const [saveError, setSaveError] = useState('')

    useEffect(() => {
        if (!isOpen || databaseConfigured === false) return

        let cancelled = false
        const timer = window.setTimeout(async () => {
            setLoading(true)
            setLoadError('')
            try {
                const headers = await getAdminAuthHeaders()
                const query = domainKey ? `?domainKey=${encodeURIComponent(domainKey)}` : ''
                const response = await fetch(`/api/ai/setup${query}`, {
                    headers,
                    cache: 'no-store',
                })
                const payload = await response.json().catch(() => ({}))
                if (cancelled) return
                if (!response.ok) {
                    throw new Error(payload.error || 'Could not load AI setup options.')
                }
                setSetup(payload)
                setMode(payload.suggestedMode === 'advanced' ? 'advanced' : 'single')
                setSingleProvider(payload.provider || 'openai')
                setSingleApiKey('')
                setAdvancedServices(normalizeSetupServices(payload.services))
                setAdvancedKeys({})
                setSaveError('')
            } catch (error) {
                if (!cancelled) {
                    setSetup(null)
                    setLoadError(error?.message || 'Could not load AI setup options.')
                }
            } finally {
                if (!cancelled) setLoading(false)
            }
        }, 0)

        return () => {
            cancelled = true
            clearTimeout(timer)
        }
    }, [isOpen, databaseConfigured, domainKey, reloadToken])

    if (!isOpen) return null

    if (databaseConfigured === false) {
        return (
            <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
                <div className="w-full max-w-lg border border-gray-300 bg-white">
                    <div className="flex items-start justify-between border-b border-gray-300 px-5 py-4">
                        <div>
                            <h2 className="text-lg font-semibold text-gray-900">Setup required</h2>
                            <p className="mt-1 text-sm text-gray-600">
                                Add these environment variables, then restart the server.
                            </p>
                        </div>
                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close setup instructions"
                            className="text-gray-600 transition-colors hover:text-gray-900"
                        >
                            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                            </svg>
                        </button>
                    </div>

                    <div className="space-y-5 px-5 py-4">
                        <div>
                            <p className="text-sm font-medium text-gray-900">Database</p>
                            <code className="mt-1 block break-all border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-800">
                                DATABASE_URL=postgresql://user:password@host:5432/database
                            </code>
                        </div>

                        <div>
                            <p className="text-sm font-medium text-gray-900">AI provider</p>
                            <code className="mt-1 block break-all border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-800">
                                [PROVIDER]_API_KEY=
                            </code>
                            <p className="mt-2 text-xs text-gray-600">
                                Supported providers: {AI_PROVIDER_OPTIONS.map((provider) => provider.label).join(', ')}
                            </p>
                        </div>

                        <p className="text-xs text-gray-600">
                            Set these in <code>.env.local</code> for local development, or in your hosting
                            provider&apos;s environment variables.
                        </p>
                    </div>

                    <div className="border-t border-gray-300 px-5 py-3 text-right">
                        <button
                            type="button"
                            onClick={onClose}
                            className="bg-gray-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800"
                        >
                            Got it
                        </button>
                    </div>
                </div>
            </div>
        )
    }

    const serviceMeta = setup?.serviceMeta || {}
    const serviceOptions = setup?.serviceOptions || {}
    const providerKeyStatus = setup?.providerKeyStatus || {}
    const allFeatureProviders = setup?.allFeatureProviders || []
    const selectedProviderOption = allFeatureProviders.find((option) => option.id === singleProvider)
    const selectedProviderStatus = providerKeyStatus[singleProvider] || null
    const providerLabels = {}
    for (const option of allFeatureProviders) providerLabels[option.id] = option.label
    for (const options of Object.values(serviceOptions)) {
        for (const option of options || []) providerLabels[option.id] = option.label
    }
    const usedProviders = mode === 'advanced' ? distinctProviders(advancedServices) : []

    const updateService = (serviceKey, patch) => {
        setAdvancedServices((current) => ({
            ...current,
            [serviceKey]: { ...(current?.[serviceKey] || {}), ...patch },
        }))
    }

    const handleServiceProviderChange = (serviceKey, nextProvider) => {
        const options = serviceOptions[serviceKey] || []
        const option = options.find((item) => item.id === nextProvider)
        updateService(serviceKey, {
            provider: nextProvider,
            model: option?.defaultModel || '',
        })
    }

    const handleSave = async () => {
        setSaving(true)
        setSaveError('')
        try {
            const headers = await getAdminAuthHeaders()
            let body
            if (mode === 'single') {
                body = {
                    mode: 'single',
                    domainKey: setup?.domainKey || domainKey || undefined,
                    provider: singleProvider,
                    apiKey: singleApiKey,
                }
            } else {
                const services = {}
                for (const service of AI_SERVICE_KEYS) {
                    services[service] = {
                        provider: advancedServices?.[service]?.provider || '',
                        model: advancedServices?.[service]?.model || '',
                    }
                }
                const providerApiKeys = {}
                for (const provider of usedProviders) {
                    const key = String(advancedKeys?.[provider] || '').trim()
                    if (key) providerApiKeys[provider] = key
                }
                body = {
                    mode: 'advanced',
                    domainKey: setup?.domainKey || domainKey || undefined,
                    services,
                    providerApiKeys,
                }
            }

            const response = await fetch('/api/ai/setup', {
                method: 'PATCH',
                headers: {
                    ...headers,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(body),
            })
            const payload = await response.json().catch(() => ({}))
            if (!response.ok) {
                throw new Error(payload.error || 'Could not save AI setup.')
            }
            await onConfigured?.()
            onClose?.()
        } catch (error) {
            setSaveError(error?.message || 'Could not save AI setup.')
        } finally {
            setSaving(false)
        }
    }

    const keyPlaceholder = (provider, status) => {
        if (status?.source === 'domain' && status?.masked) {
            return `Stored key ${status.masked} — leave blank to keep`
        }
        if (status?.configured) return 'Configured on the server — leave blank to keep'
        if (provider === 'openrouter') return 'sk-or-v1-...'
        if (provider === 'openai') return 'sk-...'
        return 'Paste API key'
    }

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
            <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto border border-gray-300 bg-white">
                <div className="flex items-start justify-between border-b border-gray-300 px-5 py-4">
                    <div>
                        <h2 className="text-lg font-semibold text-gray-900">Set up AI</h2>
                        <p className="mt-1 text-sm text-gray-600">
                            Choose one provider for the Assistant, reporting, web search and transcription.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close AI setup"
                        className="text-gray-600 transition-colors hover:text-gray-900"
                    >
                        <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                        </svg>
                    </button>
                </div>

                <div className="space-y-4 px-5 py-4">
                    {loading && (
                        <p className="text-sm text-gray-600">Loading AI setup…</p>
                    )}

                    {!loading && loadError && (
                        <div className="space-y-3">
                            <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
                                {loadError}
                            </p>
                            <button
                                type="button"
                                onClick={() => setReloadToken((value) => value + 1)}
                                className="border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-800 hover:bg-gray-50"
                            >
                                Try again
                            </button>
                            <p className="text-xs text-gray-600">
                                You can also set a provider API key in <code>.env.local</code> or your hosting
                                provider&apos;s environment variables, then restart the server.
                            </p>
                        </div>
                    )}

                    {!loading && !loadError && setup && (
                        <>
                            {saveError && (
                                <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
                                    {saveError}
                                </p>
                            )}

                            {mode === 'single' ? (
                                <div className="space-y-3">
                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                        {allFeatureProviders.map((option) => {
                                            const selected = singleProvider === option.id
                                            return (
                                                <button
                                                    key={option.id}
                                                    type="button"
                                                    role="radio"
                                                    aria-checked={selected}
                                                    onClick={() => setSingleProvider(option.id)}
                                                    className={`rounded-md border px-3 py-2 text-left transition-colors ${selected
                                                        ? 'border-gray-900 bg-gray-50'
                                                        : 'border-gray-300 hover:border-gray-400'}`}
                                                >
                                                    <span className="block text-sm font-medium text-gray-900">{option.label}</span>
                                                    <span className="mt-0.5 block text-xs text-gray-500">
                                                        Assistant, reporting, web search and transcription
                                                    </span>
                                                </button>
                                            )
                                        })}
                                    </div>
                                    {selectedProviderOption && (
                                        <p className="text-xs text-gray-500">
                                            Chat model: {selectedProviderOption.defaultModel} · Transcription model:{' '}
                                            {selectedProviderOption.transcriptionDefaultModel}
                                        </p>
                                    )}
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">
                                            {providerLabels[singleProvider] || 'Provider'} API key
                                        </span>
                                        <input
                                            type="password"
                                            value={singleApiKey}
                                            onChange={(event) => setSingleApiKey(event.target.value)}
                                            placeholder={keyPlaceholder(singleProvider, selectedProviderStatus)}
                                            autoComplete="off"
                                            spellCheck={false}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                        />
                                        {selectedProviderStatus?.configured && (
                                            <span className="mt-1 block text-xs text-gray-500">
                                                A key is already configured. Leave this blank to keep it, or paste a new key to replace it.
                                            </span>
                                        )}
                                    </label>
                                </div>
                            ) : (
                                <div className="space-y-4">
                                    {AI_SERVICE_KEYS.map((serviceKey) => {
                                        const meta = serviceMeta[serviceKey] || { label: serviceKey }
                                        const options = serviceOptions[serviceKey] || []
                                        const current = advancedServices?.[serviceKey] || { provider: '', model: '' }
                                        const selectedOption = options.find((option) => option.id === current.provider)
                                        const models = selectedOption?.models || []
                                        return (
                                            <div key={serviceKey} className="rounded-md border border-gray-300 p-3">
                                                <p className="text-sm font-medium text-gray-900">{meta.label}</p>
                                                {meta.description && (
                                                    <p className="mt-0.5 text-xs text-gray-500">{meta.description}</p>
                                                )}
                                                <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                                                    <label className="block">
                                                        <span className="text-xs font-medium text-gray-700">Provider</span>
                                                        <select
                                                            value={current.provider}
                                                            onChange={(event) => handleServiceProviderChange(serviceKey, event.target.value)}
                                                            className="mt-1 w-full rounded-md border border-gray-300 bg-white px-2 py-2 text-sm"
                                                        >
                                                            {options.map((option) => (
                                                                <option key={option.id} value={option.id}>{option.label}</option>
                                                            ))}
                                                        </select>
                                                    </label>
                                                    <label className="block">
                                                        <span className="text-xs font-medium text-gray-700">Model</span>
                                                        {models.length > 0 ? (
                                                            <select
                                                                value={current.model}
                                                                onChange={(event) => updateService(serviceKey, { model: event.target.value })}
                                                                className="mt-1 w-full rounded-md border border-gray-300 bg-white px-2 py-2 text-sm"
                                                            >
                                                                {Array.from(new Set([current.model, ...models].filter(Boolean))).map((model) => (
                                                                    <option key={model} value={model}>{model}</option>
                                                                ))}
                                                            </select>
                                                        ) : (
                                                            <input
                                                                type="text"
                                                                value={current.model}
                                                                onChange={(event) => updateService(serviceKey, { model: event.target.value })}
                                                                placeholder={selectedOption?.defaultModel || 'Default model'}
                                                                className="mt-1 w-full rounded-md border border-gray-300 px-2 py-2 text-sm"
                                                            />
                                                        )}
                                                    </label>
                                                </div>
                                            </div>
                                        )
                                    })}

                                    {usedProviders.length > 0 && (
                                        <div className="space-y-2">
                                            <p className="text-xs font-semibold uppercase tracking-wide text-gray-500">API keys</p>
                                            {usedProviders.map((provider) => {
                                                const status = providerKeyStatus[provider] || null
                                                return (
                                                    <label key={provider} className="block">
                                                        <span className="text-xs font-medium text-gray-700">
                                                            {providerLabels[provider] || provider} API key
                                                        </span>
                                                        <input
                                                            type="password"
                                                            value={advancedKeys?.[provider] || ''}
                                                            onChange={(event) => setAdvancedKeys((current) => ({
                                                                ...current,
                                                                [provider]: event.target.value,
                                                            }))}
                                                            placeholder={keyPlaceholder(provider, status)}
                                                            autoComplete="off"
                                                            spellCheck={false}
                                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                                        />
                                                    </label>
                                                )
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-3">
                                <button
                                    type="button"
                                    onClick={() => setMode((current) => (current === 'single' ? 'advanced' : 'single'))}
                                    className="text-xs font-medium text-gray-700 underline underline-offset-2 hover:text-gray-900"
                                >
                                    {mode === 'single'
                                        ? 'Advanced: choose per service'
                                        : 'Use one provider for everything'}
                                </button>
                                <button
                                    type="button"
                                    onClick={handleSave}
                                    disabled={saving}
                                    className="bg-gray-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800 disabled:opacity-60"
                                >
                                    {saving ? 'Saving…' : 'Save AI setup'}
                                </button>
                            </div>

                            <p className="text-xs text-gray-500">
                                Each feature can still override its model or API key from its own menu after setup.
                            </p>
                        </>
                    )}
                </div>

                <div className="flex items-center justify-between border-t border-gray-300 px-5 py-3">
                    <p className="text-xs text-gray-500">You can finish this later.</p>
                    <button
                        type="button"
                        onClick={onClose}
                        className="px-3 py-1.5 text-sm font-medium text-gray-700 hover:text-gray-900"
                    >
                        Not now
                    </button>
                </div>
            </div>
        </div>
    )
}
