'use client'

import { useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import AdminHeader from '@/admin-ui/components/AdminHeader'
import { TOOL_CARD_ACCENTS, TOOL_CARD_ICONS } from '@/admin-ui/components/toolCardTheme'
import { getCurrentUser, getOrCreateAdminTokenForLocalhost } from '@/lib/clientAdminAuth'
import { DEFAULT_DOMAIN_MODE, getEffectiveDomainMode } from '@/lib/domainMode'
import SetupRequiredModal from '@/admin-ui/components/SetupRequiredModal'
import { isToolsPageFeatureEnabled } from '@/lib/domainFeatureFlags'
import { buildAdminToolsCards } from '@/lib/adminToolsCards'
import { readStoredDefaultDomain } from '@/lib/defaultDomainPreference'


// The card icons and colours come from `src/admin-ui/components/toolCardTheme.js`,
// which the Admin dashboard's Tools card also reads, so a card and its shortcut
// cannot drift. The card shapes stay in src/lib/adminToolsCards.js, free of React
// imports.
//
// The Tools cards deliberately read differently from the main Admin dashboard
// cards: a coloured accent rail, tinted header band and "Tool" eyebrow against
// the plain white, borderless-heading dashboard cards.

export default function ToolsAdminPage() {
    const router = useRouter()

    const [loading, setLoading] = useState(true)
    const [isAuthenticated, setIsAuthenticated] = useState(false)
    const [activeDomain, setActiveDomain] = useState(DEFAULT_DOMAIN_MODE)
    const [recyclingEnabled, setRecyclingEnabled] = useState(false)
    const [setupOpen, setSetupOpen] = useState(false)
    const [databaseConfigured, setDatabaseConfigured] = useState(null)
    const [desktopInfo, setDesktopInfo] = useState(null)
    const [updateStatus, setUpdateStatus] = useState({
        state: 'idle',
        currentVersion: '',
        availableVersion: '',
        message: '',
        percent: 0,
    })

    useEffect(() => {
        if (!window.practiceManager?.onUpdateStatus) return undefined
        return window.practiceManager.onUpdateStatus((status) => {
            if (status && typeof status === 'object') setUpdateStatus(status)
        })
    }, [])

    useEffect(() => {
        let cancelled = false

        async function bootstrap() {
            try {
                const token = await getOrCreateAdminTokenForLocalhost()
                if (cancelled) return

                if (!token) {
                    router.push('/login')
                    return
                }

                const user = getCurrentUser()
                if (!user) {
                    router.push('/login')
                    return
                }

                if (window.practiceManager?.info) {
                    const info = await window.practiceManager.info()
                    if (!cancelled) {
                        setDesktopInfo(info)
                        if (window.practiceManager.updateStatus) {
                            const status = await window.practiceManager.updateStatus()
                            if (!cancelled && status) setUpdateStatus(status)
                        }
                    }
                }

                const hostname = typeof window !== 'undefined' ? window.location.hostname : ''
                const storedDomain = readStoredDefaultDomain()
                const { mode } = getEffectiveDomainMode(hostname, storedDomain)
                const domainKey = String(user?.domain || '').trim().toLowerCase() || mode

                setActiveDomain(domainKey)

                const settingsResponse = await fetch('/api/settings/domains', {
                    headers: { Authorization: `Bearer ${token}` },
                    cache: 'no-store',
                })
                const settingsData = await settingsResponse.json().catch(() => ({}))
                if (cancelled) return

                const settings = settingsData?.domains?.[domainKey] || {}
                const recyclingEnabledForDomain = settings?.recyclingEnabled === true

                // The page only exists for a domain that turned Tools on, so a direct
                // visit otherwise falls back to the main dashboard.
                if (!isToolsPageFeatureEnabled(settings, domainKey)) {
                    router.replace('/admin')
                    return
                }

                setRecyclingEnabled(recyclingEnabledForDomain)
                setIsAuthenticated(true)

                if (new URLSearchParams(window.location.search).get('setup') === '1') {
                    setSetupOpen(true)
                }

                const databaseResponse = await fetch('/api/database/check', {
                    headers: { Authorization: `Bearer ${token}` },
                    cache: 'no-store',
                })
                const databaseData = await databaseResponse.json().catch(() => ({}))
                if (!cancelled) {
                    setDatabaseConfigured(databaseResponse.ok && typeof databaseData?.configured === 'boolean'
                        ? databaseData.configured
                        : null)
                }

            } catch {
                if (!cancelled) router.replace('/admin')
            } finally {
                if (!cancelled) setLoading(false)
            }
        }

        bootstrap()
        return () => {
            cancelled = true
        }
    }, [router])

    const cards = useMemo(() => buildAdminToolsCards({
        recyclingEnabled,
        desktopEnabled: Boolean(desktopInfo?.baseUrl),
        desktopVersion: desktopInfo?.version || '',
        currentVersion: updateStatus.currentVersion || desktopInfo?.version || '',
        updateActionLabel: updateStatus.state === 'available'
            ? 'Download'
            : updateStatus.state === 'downloaded'
                ? 'Restart'
                : updateStatus.state === 'checking' || updateStatus.state === 'downloading'
                    ? 'Working'
                    : 'Check',
        updateDescription: updateStatus.message
            || (updateStatus.availableVersion
                ? `Version ${updateStatus.availableVersion} is available.`
                : ''),
    }), [recyclingEnabled, desktopInfo, updateStatus])

    const visibleCards = cards.filter((card) => card.enabled)

    async function handleUpdateAction() {
        if (!window.practiceManager) return

        if (updateStatus.state === 'available') {
            await window.practiceManager.downloadUpdate()
        } else if (updateStatus.state === 'downloaded') {
            await window.practiceManager.installUpdate()
        } else if (updateStatus.state === 'checking' || updateStatus.state === 'downloading') {
            return
        } else {
            await window.practiceManager.checkForUpdate()
        }
    }

    function handleCardAction(card) {
        if (card.actionDisabled) return

        if (card.action === 'openSetup') {
            setSetupOpen(true)
        } else if (card.action === 'openUpdate') {
            handleUpdateAction()
        } else if (card.actionHref) {
            router.push(card.actionHref)
        }
    }

    if (loading) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-slate-100">
                <p className="text-sm text-slate-500">Loading tools...</p>
            </div>
        )
    }

    if (!isAuthenticated) {
        return null
    }

    return (
        <div className="min-h-screen bg-slate-100">
            <AdminHeader title="Tools" brandingDomainKey={activeDomain} />
            <SetupRequiredModal
                isOpen={setupOpen}
                onClose={() => setSetupOpen(false)}
                databaseConfigured={databaseConfigured}
                domainKey={activeDomain}
                onConfigured={() => setSetupOpen(false)}
            />

            <main className="mx-auto max-w-5xl px-4 py-8">
                <div className="grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-4">
                    {visibleCards.map((card) => {
                        const Icon = TOOL_CARD_ICONS[card.key]
                        const accent = TOOL_CARD_ACCENTS[card.key]

                        return (
                            <article
                                key={card.key}
                                role={card.actionDisabled ? undefined : 'link'}
                                tabIndex={card.actionDisabled ? undefined : 0}
                                aria-label={card.actionDisabled ? undefined : `Open ${card.title}`}
                                onClick={() => handleCardAction(card)}
                                onKeyDown={(event) => {
                                    if (!card.actionDisabled && (event.key === 'Enter' || event.key === ' ')) {
                                        event.preventDefault()
                                        handleCardAction(card)
                                    }
                                }}
                                className={`group relative flex aspect-square flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_12px_30px_-24px_rgba(15,23,42,0.5)] transition-all duration-200 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-[0_18px_36px_-24px_rgba(15,23,42,0.45)] ${card.actionDisabled ? '' : 'cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400 focus-visible:ring-offset-2'}`}
                            >
                                <span className={`absolute inset-x-0 top-0 h-1 bg-gradient-to-r ${accent.rail}`} aria-hidden="true" />

                                <div className={`flex items-start gap-3 bg-gradient-to-r ${accent.band} to-white px-5 pb-5 pt-6`}>
                                    <span className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-white shadow-sm ${accent.tile}`}>
                                        {Icon && <Icon className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />}
                                    </span>
                                    <div className="min-w-0 flex-1">
                                        <h2 className="line-clamp-2 text-base font-semibold leading-tight text-slate-900">{card.title}</h2>
                                    </div>
                                    {card.actionDisabled ? (
                                        <span className="mt-1 text-xs font-medium text-slate-400">Coming soon</span>
                                    ) : null}
                                </div>

                                <p className="mt-2 flex-1 px-5 text-sm leading-relaxed text-gray-600">{card.description}</p>
                            </article>
                        )
                    })}
                </div>
            </main>
        </div>
    )
}
