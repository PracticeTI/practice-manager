'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { MessageSquarePlus, RefreshCw, Send } from 'lucide-react'
import AdminHeader from '@/admin-ui/components/AdminHeader'
import FeedbackSelections from '@/admin-ui/components/FeedbackSelections'
import { getCurrentUser, getOrCreateAdminTokenForLocalhost } from '@/lib/clientAdminAuth'
import { DEFAULT_DOMAIN_MODE, getEffectiveDomainMode } from '@/lib/domainMode'
import { isFeedbackPageFeatureEnabled } from '@/lib/domainFeatureFlags'
import { FEEDBACK_CATEGORY_LABELS, FEEDBACK_STATUSES, FEEDBACK_STATUS_LABELS } from '@/lib/userFeedback'
import { readStoredDefaultDomain } from '@/lib/defaultDomainPreference'

const FEEDBACK_CATEGORIES = [
    { value: 'general', label: 'General' },
    { value: 'bug', label: 'Problem' },
    { value: 'idea', label: 'Idea' },
    { value: 'praise', label: 'Praise' },
    { value: 'content', label: 'Content' },
]

const CATEGORY_LABELS = new Map(
    FEEDBACK_CATEGORIES.map((category) => [category.value, FEEDBACK_CATEGORY_LABELS[category.value] || category.label])
)

const MAX_BODY_LENGTH = 10000

function authHeader(token) {
    return token ? { Authorization: 'Bearer ' + token } : undefined
}

function statusBadgeClass(status) {
    if (status === 'new') return 'border-sky-200 bg-sky-50 text-sky-700'
    if (status === 'resolved') return 'border-emerald-200 bg-emerald-50 text-emerald-700'
    if (status === 'closed') return 'border-gray-200 bg-gray-50 text-gray-600'
    if (status === 'in_progress' || status === 'planned') return 'border-blue-200 bg-blue-50 text-blue-700'
    return 'border-amber-200 bg-amber-50 text-amber-700'
}

function formatSentAt(isoString, now) {
    const timestamp = new Date(isoString || '').getTime()
    if (!Number.isFinite(timestamp)) return ''

    const diffMs = now - timestamp
    const minute = 60 * 1000
    const hour = 60 * minute
    const day = 24 * hour

    if (diffMs < minute) return 'Just now'
    if (diffMs < hour) return `${Math.max(1, Math.floor(diffMs / minute))} min ago`
    if (diffMs < day) return `${Math.max(1, Math.floor(diffMs / hour))} hr ago`
    return `${Math.max(1, Math.floor(diffMs / day))} d ago`
}

async function fetchFeedback(domainKey, statusFilter) {
    const token = window.localStorage.getItem('adminToken')
    const params = new URLSearchParams({ domain: domainKey })
    if (statusFilter) params.set('status', statusFilter)

    try {
        const response = await fetch(`/api/admin/feedback?${params.toString()}`, {
            cache: 'no-store',
            headers: authHeader(token),
        })
        const data = await response.json().catch(() => ({}))

        if (!response.ok || data?.success !== true) {
            return { error: String(data?.error || 'Failed to load feedback') }
        }

        return {
            enabled: data.enabled === true,
            feedback: Array.isArray(data.feedback) ? data.feedback : [],
        }
    } catch {
        return { error: 'Failed to load feedback' }
    }
}

export default function FeedbackAdminPage() {
    const router = useRouter()

    const [loading, setLoading] = useState(true)
    const [isAuthenticated, setIsAuthenticated] = useState(false)
    const [activeDomain, setActiveDomain] = useState(DEFAULT_DOMAIN_MODE)
    const [feedback, setFeedback] = useState([])
    const [statusFilter, setStatusFilter] = useState('')
    const [category, setCategory] = useState('general')
    const [body, setBody] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const [reloading, setReloading] = useState(false)
    const [error, setError] = useState('')
    const [statusMessage, setStatusMessage] = useState('')
    const [refreshTicker, setRefreshTicker] = useState(() => Date.now())

    useEffect(() => {
        const intervalId = window.setInterval(() => setRefreshTicker(Date.now()), 60 * 1000)
        return () => window.clearInterval(intervalId)
    }, [])

    const loadFeedback = useCallback(async (domainKey, statusFilterValue = '') => {
        const result = await fetchFeedback(domainKey, statusFilterValue)

        if (result.error) {
            setError(result.error)
            setFeedback([])
            return result
        }

        // A domain that turned Feedback off since the page was opened has no
        // surface to show, so the visit falls back to the dashboard.
        if (!result.enabled) {
            router.replace('/admin')
            return result
        }

        setError('')
        setFeedback(result.feedback)
        return result
    }, [router])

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

                const hostname = typeof window !== 'undefined' ? window.location.hostname : ''
                const storedDomain = readStoredDefaultDomain()
                const { mode } = getEffectiveDomainMode(hostname, storedDomain)
                const domainKey = String(user?.domain || '').trim().toLowerCase() || mode

                setActiveDomain(domainKey)

                const settingsResponse = await fetch('/api/settings/domains', {
                    headers: authHeader(token),
                    cache: 'no-store',
                })
                const settingsData = await settingsResponse.json().catch(() => ({}))
                if (cancelled) return

                const settings = settingsData?.domains?.[domainKey] || {}

                // The page only exists for a domain that turned Feedback on, so a
                // direct visit otherwise falls back to the main dashboard.
                if (!isFeedbackPageFeatureEnabled(settings, domainKey)) {
                    router.replace('/admin')
                    return
                }

                setIsAuthenticated(true)
                await loadFeedback(domainKey, '')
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
    }, [loadFeedback, router])

    const handleRefresh = async () => {
        setReloading(true)
        setStatusMessage('')
        try {
            await loadFeedback(activeDomain, statusFilter)
            setRefreshTicker(Date.now())
        } finally {
            setReloading(false)
        }
    }

    const handleStatusFilterChange = async (event) => {
        const nextStatus = event.target.value
        setStatusFilter(nextStatus)
        setStatusMessage('')
        await loadFeedback(activeDomain, nextStatus)
    }

    const handleSubmit = async (event) => {
        event.preventDefault()
        const trimmedBody = body.trim()
        if (!trimmedBody || submitting) return

        setSubmitting(true)
        setError('')
        setStatusMessage('')
        try {
            const token = window.localStorage.getItem('adminToken')
            const params = new URLSearchParams({ domain: activeDomain })
            const response = await fetch(`/api/admin/feedback?${params.toString()}`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', ...(authHeader(token) || {}) },
                body: JSON.stringify({
                    category,
                    body: trimmedBody,
                    pagePath: typeof window !== 'undefined' ? window.location.pathname : undefined,
                }),
            })
            const data = await response.json().catch(() => ({}))

            if (!response.ok || data?.success !== true) {
                setError(String(data?.error || 'Failed to send feedback'))
                return
            }

            setBody('')
            setCategory('general')
            setStatusMessage('Thanks — your feedback has been recorded.')
            await loadFeedback(activeDomain, statusFilter)
        } catch {
            setError('Failed to send feedback')
        } finally {
            setSubmitting(false)
        }
    }

    if (loading) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-slate-100">
                <p className="text-sm text-slate-500">Loading feedback...</p>
            </div>
        )
    }

    if (!isAuthenticated) {
        return null
    }

    return (
        <div className="min-h-screen bg-slate-100">
            <AdminHeader title="Feedback" brandingDomainKey={activeDomain} />

            <main className="mx-auto max-w-5xl px-4 py-8">
                <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                        <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 shadow-sm">
                            <MessageSquarePlus className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                        </span>
                        <div>
                            <h1 className="text-xl font-bold tracking-tight text-gray-900">Feedback</h1>
                            <p className="mt-0.5 text-sm text-gray-600">
                                Tell us what is working and what is not, and review what this practice has already sent.
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={handleRefresh}
                        disabled={reloading}
                        className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${reloading ? 'animate-spin' : ''}`} aria-hidden="true" />
                        Refresh
                    </button>
                </div>

                {error && (
                    <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
                )}

                {statusMessage && !error && (
                    <p className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{statusMessage}</p>
                )}

                <section className="mb-5 rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
                    <form onSubmit={handleSubmit} className="flex flex-col gap-3">
                        <label className="flex max-w-xs flex-col gap-1 text-xs font-medium text-gray-600">
                            What kind of feedback is this?
                            <select
                                value={category}
                                onChange={(event) => setCategory(event.target.value)}
                                className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-800"
                            >
                                {FEEDBACK_CATEGORIES.map((option) => (
                                    <option key={option.value} value={option.value}>
                                        {option.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">
                            Your feedback
                            <textarea
                                value={body}
                                onChange={(event) => setBody(event.target.value)}
                                rows={4}
                                maxLength={MAX_BODY_LENGTH}
                                placeholder="What happened, and what did you expect instead?"
                                className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-800"
                            />
                        </label>
                        <div className="flex items-center justify-between gap-3">
                            <p className="text-[11px] text-gray-500">
                                Feedback is kept for 90 days, then deleted.
                            </p>
                            <button
                                type="submit"
                                disabled={submitting || !body.trim()}
                                className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                            >
                                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                                {submitting ? 'Sending...' : 'Send feedback'}
                            </button>
                        </div>
                    </form>
                </section>

                <section className="rounded-lg border border-gray-200 bg-white shadow-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-gray-100 px-4 py-3">
                        <h2 className="text-sm font-semibold text-gray-900">Sent from this practice</h2>
                        <label className="flex items-center gap-1.5 text-xs font-medium text-gray-600">
                            Status
                            <select
                                value={statusFilter}
                                onChange={handleStatusFilterChange}
                                className="h-8 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-800"
                            >
                                <option value="">All statuses</option>
                                {FEEDBACK_STATUSES.map((status) => (
                                    <option key={status} value={status}>
                                        {FEEDBACK_STATUS_LABELS[status] || status}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>

                    {feedback.length === 0 ? (
                        <p className="px-4 py-8 text-center text-sm text-gray-500">
                            {statusFilter
                                ? `No feedback with status “${FEEDBACK_STATUS_LABELS[statusFilter] || statusFilter}”.`
                                : 'No feedback yet. Anything you send above lands here.'}
                        </p>
                    ) : (
                        <ul className="divide-y divide-gray-100">
                            {feedback.map((entry) => (
                                <li key={entry.id} className="px-4 py-3">
                                    <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
                                        <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                                            {CATEGORY_LABELS.get(entry.category) || entry.category}
                                        </span>
                                        <span className={`rounded-full border px-2 py-0.5 font-medium ${statusBadgeClass(entry.status)}`}>
                                            {FEEDBACK_STATUS_LABELS[entry.status] || entry.status}
                                        </span>
                                        <span>{formatSentAt(entry.createdAt, refreshTicker)}</span>
                                        <span aria-hidden="true">•</span>
                                        <span>{entry.username}</span>
                                    </div>
                                    <p className="mt-1.5 whitespace-pre-wrap text-sm text-gray-800">{entry.body}</p>
                                    <FeedbackSelections
                                        selections={entry.selections}
                                        selectionCount={entry.selectionCount}
                                    />
                                    {Array.isArray(entry.notes) && entry.notes.length > 0 && (
                                        <div className="mt-2 border-l-2 border-sky-200 pl-3">
                                            <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-700">
                                                Notes from the team
                                            </p>
                                            <ul className="mt-1 space-y-1.5">
                                                {entry.notes.map((note) => (
                                                    <li key={note.id}>
                                                        <p className="whitespace-pre-wrap text-sm text-gray-800">{note.body}</p>
                                                        <p className="text-[11px] text-gray-500">
                                                            {note.authorUsername} · {formatSentAt(note.createdAt, refreshTicker)}
                                                        </p>
                                                    </li>
                                                ))}
                                            </ul>
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
            </main>
        </div>
    )
}
