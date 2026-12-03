'use client'

import { useCallback, useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import { MessageSquarePlus, RefreshCw, Send } from 'lucide-react'
import { getOrCreateAdminTokenForLocalhost } from '@/lib/clientAdminAuth'
import { FEEDBACK_CATEGORY_LABELS, FEEDBACK_STATUS_LABELS } from '@/lib/userFeedback'

const PAGE_SIZE = 100
const MAX_NOTE_LENGTH = 5000

function formatTimestamp(isoString) {
    if (!isoString) return 'Unknown time'
    const date = new Date(isoString)
    if (Number.isNaN(date.getTime())) return 'Unknown time'
    return date.toLocaleString()
}

function statusBadgeClass(status) {
    if (status === 'resolved') return 'bg-emerald-50 text-emerald-700 border-emerald-200'
    if (status === 'closed') return 'bg-gray-50 text-gray-600 border-gray-200'
    if (status === 'in_progress' || status === 'planned') return 'bg-blue-50 text-blue-700 border-blue-200'
    return 'bg-amber-50 text-amber-700 border-amber-200'
}

function formatNoteTime(isoString) {
    if (!isoString) return ''
    const date = new Date(isoString)
    if (Number.isNaN(date.getTime())) return ''
    return date.toLocaleString()
}

/**
 * One submission, with the notes the team has added.
 *
 * The composer is part of this component so each entry owns its own draft: with a
 * single shared draft, typing on one submission and clicking "Add note" on another
 * would post the wrong text.
 */
function FeedbackEntry({ entry, notesEndpoint, token, onNoteAdded }) {
    const [draft, setDraft] = useState('')
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    const notes = Array.isArray(entry.notes) ? entry.notes : []

    const submit = async (event) => {
        event.preventDefault()
        const body = draft.trim()
        if (!body || saving) return

        setSaving(true)
        setError('')
        try {
            const response = await fetch(notesEndpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(token ? { Authorization: 'Bearer ' + token } : {}),
                },
                body: JSON.stringify({ body }),
            })
            const data = await response.json().catch(() => ({}))

            if (!response.ok || data?.success !== true) {
                setError(String(data?.error || 'Failed to add the note'))
                return
            }

            onNoteAdded(entry.id, data.note)
            setDraft('')
        } catch {
            setError('Failed to add the note')
        } finally {
            setSaving(false)
        }
    }

    return (
        <li className="py-3">
            <div className="flex flex-wrap items-center gap-2 text-xs text-gray-500">
                <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">
                    {entry.domain}
                </span>
                <span className="rounded-full bg-slate-50 px-2 py-0.5 font-medium text-slate-600">
                    {FEEDBACK_CATEGORY_LABELS[entry.category] || entry.category}
                </span>
                <span className={`rounded-full border px-2 py-0.5 font-medium ${statusBadgeClass(entry.status)}`}>
                    {FEEDBACK_STATUS_LABELS[entry.status] || entry.status}
                </span>
                <span>{formatTimestamp(entry.createdAt)}</span>
                <span aria-hidden="true">•</span>
                <span>{entry.username}</span>
                {entry.selectionCount > 0 && (
                    <>
                        <span aria-hidden="true">•</span>
                        <span>
                            {entry.selectionCount} quoted {entry.selectionCount === 1 ? 'passage' : 'passages'}
                        </span>
                    </>
                )}
                {entry.externalRef && (
                    <>
                        <span aria-hidden="true">•</span>
                        <span className="text-sky-700">{entry.externalRef}</span>
                    </>
                )}
            </div>
            <p className="mt-1.5 whitespace-pre-wrap text-sm text-gray-800">{entry.body}</p>

            {notes.length > 0 && (
                <div className="mt-2 border-l-2 border-sky-200 pl-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-700">
                        Notes ({notes.length})
                    </p>
                    <ul className="mt-1 space-y-1.5">
                        {notes.map((note) => (
                            <li key={note.id}>
                                <p className="whitespace-pre-wrap text-sm text-gray-800">{note.body}</p>
                                <p className="text-[11px] text-gray-500">
                                    {note.authorUsername} · {formatNoteTime(note.createdAt)}
                                </p>
                            </li>
                        ))}
                    </ul>
                </div>
            )}

            <form onSubmit={submit} className="mt-2 flex flex-col gap-1.5">
                <textarea
                    value={draft}
                    onChange={(event) => setDraft(event.target.value)}
                    rows={2}
                    maxLength={MAX_NOTE_LENGTH}
                    placeholder="Add a note for the practice to read…"
                    className="rounded-md border border-gray-300 bg-white px-2 py-1.5 text-sm text-gray-800"
                />
                {error && <p className="text-xs text-red-700">{error}</p>}
                <div>
                    <button
                        type="submit"
                        disabled={saving || !draft.trim()}
                        className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                        <Send className="h-3 w-3" aria-hidden="true" />
                        {saving ? 'Adding…' : 'Add note'}
                    </button>
                </div>
            </form>
        </li>
    )
}

/**
 * The cross-domain feedback browser for the superadmin settings page.
 *
 * The admin session lives in localStorage, so the component resolves its own
 * token (the same way every `/admin` page does) rather than taking one as a prop.
 * The page gate only decides what to render; `/api/settings/feedback` refuses
 * non-superadmins on its own.
 */
export default function FeedbackLog({
    endpoint = '/api/settings/feedback',
    showDomainFilter = false,
    description = null,
}) {
    const router = useRouter()

    const [token, setToken] = useState('')
    const [feedback, setFeedback] = useState([])
    const [domains, setDomains] = useState([])
    const [total, setTotal] = useState(0)
    const [domainFilter, setDomainFilter] = useState('')
    const [offset, setOffset] = useState(0)
    const [loading, setLoading] = useState(false)
    const [reloading, setReloading] = useState(false)
    const [error, setError] = useState('')

    const buildUrl = useCallback(({ domain, nextOffset }) => {
        const params = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(nextOffset) })
        if (domain) params.set('domain', domain)
        return `${endpoint}?${params.toString()}`
    }, [endpoint])

    const load = useCallback(async (authToken, { domain, nextOffset = 0, append = false } = {}) => {
        setLoading(true)
        setError('')

        try {
            const response = await fetch(buildUrl({ domain, nextOffset }), {
                cache: 'no-store',
                headers: authToken ? { Authorization: 'Bearer ' + authToken } : undefined,
            })
            if (response.status === 401) {
                router.replace('/login')
                return
            }

            const data = await response.json().catch(() => ({}))
            if (!response.ok || data?.success !== true) {
                setError(String(data?.error || 'Failed to load feedback'))
                return
            }

            const rows = Array.isArray(data.feedback) ? data.feedback : []
            setFeedback((previous) => (append ? [...previous, ...rows] : rows))
            setTotal(Number(data.total) || 0)
            setDomains(Array.isArray(data.domains) ? data.domains : [])
            setOffset(nextOffset)
        } catch {
            setError('Failed to load feedback')
        } finally {
            setLoading(false)
            setReloading(false)
        }
    }, [buildUrl, router])

    useEffect(() => {
        let cancelled = false

        async function bootstrap() {
            const authToken = await getOrCreateAdminTokenForLocalhost()
            if (cancelled) return
            if (!authToken) {
                router.replace('/login')
                return
            }

            setToken(authToken)
            await load(authToken, { domain: '', nextOffset: 0 })
        }

        bootstrap()
        return () => { cancelled = true }
    }, [load, router])

    const handleRefresh = () => {
        setReloading(true)
        load(token, { domain: domainFilter, nextOffset: 0 })
    }

    const handleDomainChange = (nextDomain) => {
        setDomainFilter(nextDomain)
        setFeedback([])
        load(token, { domain: nextDomain, nextOffset: 0 })
    }

    const handleNoteAdded = useCallback((feedbackId, note) => {
        if (!note) return
        setFeedback((previous) => previous.map((entry) => (
            entry.id === feedbackId
                ? { ...entry, notes: [...(Array.isArray(entry.notes) ? entry.notes : []), note] }
                : entry
        )))
    }, [])

    const handleLoadMore = () => {
        load(token, { domain: domainFilter, nextOffset: offset + PAGE_SIZE, append: true })
    }

    return (
        <div className="admin-card p-6">
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-start gap-3">
                    <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 shadow-sm">
                        <MessageSquarePlus className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                    </span>
                    <div>
                        <h1 className="text-xl font-bold tracking-tight text-gray-900">Feedback</h1>
                        <p className="mt-0.5 text-sm text-gray-600">
                            {description || 'Feedback submitted by every domain.'}
                        </p>
                    </div>
                </div>
                <button
                    type="button"
                    onClick={handleRefresh}
                    disabled={reloading || loading}
                    className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                    <RefreshCw className={`h-3.5 w-3.5 ${reloading ? 'animate-spin' : ''}`} aria-hidden="true" />
                    Refresh
                </button>
            </div>

            <div className="mt-4 flex flex-wrap items-end gap-3">
                {showDomainFilter && (
                    <label className="flex flex-col gap-1 text-xs font-medium text-gray-600">
                        Domain
                        <select
                            value={domainFilter}
                            onChange={(event) => handleDomainChange(event.target.value)}
                            className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-800"
                        >
                            <option value="">All domains</option>
                            {domains.map((domain) => (
                                <option key={domain} value={domain}>{domain}</option>
                            ))}
                        </select>
                    </label>
                )}
                <p className="text-xs text-gray-500">
                    {loading ? 'Loading…' : `${total} submission${total === 1 ? '' : 's'}`}
                </p>
            </div>

            {error && (
                <p className="mt-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
            )}

            {!error && !loading && feedback.length === 0 && (
                <p className="mt-6 text-center text-sm text-gray-500">
                    No feedback{domainFilter ? ` from ${domainFilter}` : ''} yet.
                </p>
            )}

            {feedback.length > 0 && (
                <ul className="mt-4 divide-y divide-gray-100">
                    {feedback.map((entry) => (
                        <FeedbackEntry
                            key={entry.id}
                            entry={entry}
                            token={token}
                            notesEndpoint={`${endpoint.replace(/\/$/, '')}/${entry.id}/notes`}
                            onNoteAdded={handleNoteAdded}
                        />
                    ))}
                </ul>
            )}

            {feedback.length > 0 && feedback.length < total && (
                <div className="mt-4 flex justify-center">
                    <button
                        type="button"
                        onClick={handleLoadMore}
                        disabled={loading}
                        className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                        {loading ? 'Loading…' : 'Load more'}
                    </button>
                </div>
            )}
        </div>
    )
}
