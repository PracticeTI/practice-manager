'use client'

/* eslint-disable @next/next/no-img-element */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { ChevronRight, Download, Files, FolderOpen, RefreshCw, Search, Upload } from 'lucide-react'
import Papa from 'papaparse'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import AdminHeader from '@/admin-ui/components/AdminHeader'
import PdfPreviewViewer from '@/admin-ui/components/PdfPreviewViewer'
import { getCurrentUser, getOrCreateAdminTokenForLocalhost } from '@/lib/clientAdminAuth'
import { DEFAULT_DOMAIN_MODE, getEffectiveDomainMode } from '@/lib/domainMode'
import { isFilesPageFeatureEnabled } from '@/lib/domainFeatureFlags'
import { buildPatientFilesHref, describeFileOwner, formatFileSize } from '@/lib/fileDisplay'
import { readStoredDefaultDomain } from '@/lib/defaultDomainPreference'
import { getPatientFilePreviewKind } from '@/app/admin/patients/patientMedia'

const FILE_LIST_LIMIT = 200
const PATIENT_OPTION_LIMIT = 500

/**
 * The page shows one practice's whole file store. The filter is about *who owns the
 * file* rather than about a patient: patient files and practice-level files are both
 * files the practice uploaded, and the split exists to help find one.
 */
const FILE_SCOPES = [
    { key: 'all', label: 'All files' },
    { key: 'patient', label: 'Patient files' },
    { key: 'practice', label: 'Practice files' },
]

function authHeader(token) {
    return token ? { Authorization: 'Bearer ' + token } : undefined
}

function formatUploadedAt(isoString, now) {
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

async function fetchFiles({ domainKey, scope, query }) {
    const token = window.localStorage.getItem('adminToken')
    const params = new URLSearchParams({
        domain: domainKey,
        scope,
        limit: String(FILE_LIST_LIMIT),
    })
    if (query) params.set('q', query)

    try {
        const response = await fetch(`/api/database/patient-files?${params.toString()}`, {
            cache: 'no-store',
            headers: authHeader(token),
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok || data?.success !== true) {
            return { error: String(data?.error || 'Failed to load files') }
        }
        return {
            files: Array.isArray(data?.data) ? data.data : [],
            storage: data?.storage || null,
        }
    } catch {
        return { error: 'Failed to load files' }
    }
}

export default function FilesAdminPage() {
    const router = useRouter()
    const fileInputRef = useRef(null)

    const [loading, setLoading] = useState(true)
    const [isAuthenticated, setIsAuthenticated] = useState(false)
    const [activeDomain, setActiveDomain] = useState(DEFAULT_DOMAIN_MODE)
    const [files, setFiles] = useState([])
    const [storage, setStorage] = useState(null)
    const [patients, setPatients] = useState([])
    const [scope, setScope] = useState('all')
    const [queryDraft, setQueryDraft] = useState('')
    const [appliedQuery, setAppliedQuery] = useState('')
    const [error, setError] = useState('')
    const [statusMessage, setStatusMessage] = useState('')
    const [reloading, setReloading] = useState(false)
    const [uploading, setUploading] = useState(false)
    const [uploadPatientId, setUploadPatientId] = useState('')
    const [deletingId, setDeletingId] = useState(null)
    const [refreshTicker, setRefreshTicker] = useState(() => Date.now())
    const [preview, setPreview] = useState(null)
    const [openActionsFileId, setOpenActionsFileId] = useState(null)

    useEffect(() => {
        return () => {
            if (preview?.url) URL.revokeObjectURL(preview.url)
        }
    }, [preview?.url])

    useEffect(() => {
        const intervalId = window.setInterval(() => setRefreshTicker(Date.now()), 60 * 1000)
        return () => window.clearInterval(intervalId)
    }, [])

    useEffect(() => {
        if (!openActionsFileId) return undefined

        const closeActions = (event) => {
            if (event.type === 'keydown' && event.key !== 'Escape') return
            if (event.type === 'pointerdown' && event.target.closest('[data-file-actions]')) return
            setOpenActionsFileId(null)
        }

        document.addEventListener('pointerdown', closeActions)
        document.addEventListener('keydown', closeActions)
        return () => {
            document.removeEventListener('pointerdown', closeActions)
            document.removeEventListener('keydown', closeActions)
        }
    }, [openActionsFileId])

    const loadFiles = useCallback(async (domainKey, nextScope, nextQuery) => {
        const result = await fetchFiles({ domainKey, scope: nextScope, query: nextQuery })
        if (result.error) {
            setError(result.error)
            setFiles([])
            return
        }

        setError('')
        setFiles(result.files)
        setStorage(result.storage)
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

                // Files is off for nearly every practice, so a direct visit falls back
                // to the dashboard instead of showing a page the domain cannot use.
                if (!isFilesPageFeatureEnabled(settings, domainKey)) {
                    router.replace('/admin')
                    return
                }

                setIsAuthenticated(true)
                await loadFiles(domainKey, 'all', '')

                const patientParams = new URLSearchParams({ domain: domainKey, limit: String(PATIENT_OPTION_LIMIT) })
                const patientsResponse = await fetch(`/api/database/patients?${patientParams.toString()}`, {
                    cache: 'no-store',
                    headers: authHeader(token),
                })
                const patientsData = await patientsResponse.json().catch(() => ({}))
                if (!cancelled && patientsResponse.ok && patientsData?.success === true) {
                    setPatients(Array.isArray(patientsData.data) ? patientsData.data : [])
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
    }, [loadFiles, router])

    const requestFiles = useCallback(async (nextScope = scope, nextQuery = appliedQuery, { clearStatus = true } = {}) => {
        setReloading(true)
        if (clearStatus) setStatusMessage('')
        try {
            await loadFiles(activeDomain, nextScope, nextQuery)
            setRefreshTicker(Date.now())
        } finally {
            setReloading(false)
        }
    }, [activeDomain, appliedQuery, loadFiles, scope])

    const handleScopeChange = (nextScope) => {
        setScope(nextScope)
        requestFiles(nextScope, appliedQuery)
    }

    const handleSearch = (event) => {
        event.preventDefault()
        const nextQuery = queryDraft.trim()
        setAppliedQuery(nextQuery)
        requestFiles(scope, nextQuery)
    }

    const handleUpload = async (event) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return

        setUploading(true)
        setError('')
        setStatusMessage('')
        try {
            const token = window.localStorage.getItem('adminToken')
            const formData = new FormData()
            formData.set('domain', activeDomain)
            if (uploadPatientId) formData.set('patient_id', uploadPatientId)
            formData.set('file', file)

            const response = await fetch('/api/database/patient-files', {
                method: 'POST',
                headers: authHeader(token),
                body: formData,
            })
            const data = await response.json().catch(() => ({}))
            if (!response.ok || data?.success !== true) {
                throw new Error(data?.error || 'Failed to upload file')
            }

            setStatusMessage(`${data?.file?.file_name || file.name} uploaded.`)
            await requestFiles(scope, appliedQuery, { clearStatus: false })
        } catch (uploadError) {
            setError(uploadError?.message || 'Failed to upload file')
        } finally {
            setUploading(false)
        }
    }

    const closeFilePreview = () => {
        setPreview((current) => {
            if (current?.url) URL.revokeObjectURL(current.url)
            return null
        })
    }

    const handlePreviewFile = async (row) => {
        const kind = getPatientFilePreviewKind(row)
        if (!kind) return
        setError('')
        try {
            const token = window.localStorage.getItem('adminToken')
            const params = new URLSearchParams({ domain: activeDomain })
            const response = await fetch(
                `/api/database/patient-files/${encodeURIComponent(row.id)}?${params.toString()}`,
                { headers: authHeader(token) }
            )
            if (!response.ok) {
                const data = await response.json().catch(() => ({}))
                throw new Error(data?.error || 'Failed to preview file')
            }
            const blob = await response.blob()
            if (kind === 'text' || kind === 'markdown' || kind === 'json' || kind === 'csv') {
                const rawText = await blob.text()
                if (kind === 'csv') {
                    const parsed = Papa.parse(rawText, { skipEmptyLines: 'greedy' })
                    setPreview((current) => {
                        if (current?.url) URL.revokeObjectURL(current.url)
                        return { row, kind, text: rawText, csvRows: parsed.data, error: parsed.errors?.[0]?.message || '' }
                    })
                    return
                }
                let formattedText = rawText
                if (kind === 'json') {
                    try {
                        formattedText = JSON.stringify(JSON.parse(rawText), null, 2)
                    } catch {
                        formattedText = rawText
                    }
                }
                setPreview((current) => {
                    if (current?.url) URL.revokeObjectURL(current.url)
                    return { row, kind, text: formattedText, csvRows: [], error: '' }
                })
                return
            }
            const url = URL.createObjectURL(blob)
            setPreview((current) => {
                if (current?.url) URL.revokeObjectURL(current.url)
                return { row, kind, text: '', csvRows: [], url, error: '' }
            })
        } catch (previewError) {
            setError(previewError?.message || 'Failed to preview file')
        }
    }

    const extractPdfText = async (row) => {
        const token = window.localStorage.getItem('adminToken')
        const params = new URLSearchParams({ domain: activeDomain })
        const response = await fetch(
            `/api/database/patient-files/${encodeURIComponent(row.id)}/text?${params.toString()}`,
            { headers: authHeader(token) }
        )
        const data = await response.json().catch(() => ({}))
        if (!response.ok || data?.success !== true) {
            throw new Error(data?.error || 'Failed to extract text from PDF')
        }
        return data.data
    }

    const handleDownload = async (row) => {
        setError('')
        try {
            const token = window.localStorage.getItem('adminToken')
            const params = new URLSearchParams({ domain: activeDomain })
            const response = await fetch(
                `/api/database/patient-files/${encodeURIComponent(row.id)}?${params.toString()}`,
                { headers: authHeader(token) }
            )
            if (!response.ok) {
                const data = await response.json().catch(() => ({}))
                throw new Error(data?.error || 'Failed to download file')
            }

            const blob = await response.blob()
            const url = URL.createObjectURL(blob)
            const anchor = document.createElement('a')
            anchor.href = url
            anchor.download = String(row.file_name || 'download')
            anchor.click()
            URL.revokeObjectURL(url)
        } catch (downloadError) {
            setError(downloadError?.message || 'Failed to download file')
        }
    }

    const handleDelete = async (row) => {
        if (!window.confirm(`Delete ${row.file_name || 'this file'}?`)) return

        setDeletingId(row.id)
        setError('')
        setStatusMessage('')
        try {
            const token = window.localStorage.getItem('adminToken')
            const params = new URLSearchParams({ domain: activeDomain })
            const response = await fetch(
                `/api/database/patient-files/${encodeURIComponent(row.id)}?${params.toString()}`,
                { method: 'DELETE', headers: authHeader(token) }
            )
            const data = await response.json().catch(() => ({}))
            if (!response.ok || data?.success !== true) {
                throw new Error(data?.error || 'Failed to delete file')
            }

            setStatusMessage(
                data?.storageWarning
                    ? `File deleted. ${data.storageWarning}`
                    : `${row.file_name || 'File'} deleted.`
            )
            await requestFiles(scope, appliedQuery, { clearStatus: false })
        } catch (deleteError) {
            setError(deleteError?.message || 'Failed to delete file')
        } finally {
            setDeletingId(null)
        }
    }

    // "No files yet" is only the whole truth when no filter is narrowing the list,
    // so the empty state names the filter that produced it.
    const emptyState = useMemo(() => {
        if (appliedQuery) {
            return {
                title: 'No files match that search',
                hint: 'Clear the search, or try a different file name.',
            }
        }
        if (scope === 'patient') {
            return {
                title: 'No patient files yet',
                hint: 'Files uploaded from a patient record land here.',
            }
        }
        if (scope === 'practice') {
            return {
                title: 'No practice files yet',
                hint: 'Choose "Practice (no patient)" above to store a file that belongs to the practice rather than a patient.',
            }
        }
        return {
            title: 'No files yet',
            hint: 'Upload a file for a patient, or for the practice, and it lands here.',
        }
    }, [appliedQuery, scope])

    const storageNotice = useMemo(() => {
        if (!storage) return null
        if (!storage.available) {
            return {
                tone: 'error',
                text: `Files are set to ${storage.label}, but this deployment cannot use it. ${storage.reason || ''}`.trim(),
            }
        }
        return {
            tone: 'info',
            text: storage.external
                ? `New uploads are stored in ${storage.label}, outside the database.`
                : 'New uploads are stored in the database.',
        }
    }, [storage])

    if (loading) {
        return (
            <div className="flex min-h-screen items-center justify-center bg-slate-100">
                <p className="text-sm text-slate-500">Loading files...</p>
            </div>
        )
    }

    if (!isAuthenticated) {
        return null
    }

    return (
        <div className="min-h-screen bg-slate-100">
            <AdminHeader title="Files" brandingDomainKey={activeDomain} />

            <main className="mx-auto max-w-5xl px-4 py-8">
                <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-start gap-3">
                        <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 shadow-sm">
                            <Files className="h-4 w-4" strokeWidth={1.9} aria-hidden="true" />
                        </span>
                        <div>
                            <h1 className="text-xl font-bold tracking-tight text-gray-900">Files</h1>
                            <p className="mt-0.5 text-sm text-gray-600">
                                Every file uploaded to this practice, whether it belongs to a patient or to the practice.
                            </p>
                        </div>
                    </div>
                    <button
                        type="button"
                        onClick={() => requestFiles()}
                        disabled={reloading}
                        className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${reloading ? 'animate-spin' : ''}`} aria-hidden="true" />
                        Refresh
                    </button>
                </div>

                {storageNotice && (
                    <p
                        className={`mb-4 rounded-md border px-3 py-2 text-sm ${storageNotice.tone === 'error'
                            ? 'border-amber-300 bg-amber-50 text-amber-800'
                            : 'border-slate-200 bg-white text-slate-600'}`}
                    >
                        {storageNotice.text}
                    </p>
                )}

                {error && (
                    <p className="mb-4 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
                )}

                {statusMessage && !error && (
                    <p className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{statusMessage}</p>
                )}

                <section className="mb-5 rounded-lg border border-gray-200 bg-white p-4 shadow-sm">
                    <div className="flex flex-wrap items-end gap-3">
                        <label className="flex min-w-[200px] flex-1 flex-col gap-1 text-xs font-medium text-gray-600">
                            Upload for
                            <select
                                value={uploadPatientId}
                                onChange={(event) => setUploadPatientId(event.target.value)}
                                className="h-9 rounded-md border border-gray-300 bg-white px-2 text-sm text-gray-800"
                            >
                                <option value="">Practice (no patient)</option>
                                {patients.map((patient) => (
                                    <option key={patient.id} value={patient.id}>
                                        {patient.patient_name || `Patient #${patient.id}`}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <input
                            ref={fileInputRef}
                            type="file"
                            onChange={handleUpload}
                            className="hidden"
                            aria-hidden="true"
                            tabIndex={-1}
                        />
                        <button
                            type="button"
                            onClick={() => fileInputRef.current?.click()}
                            disabled={uploading || storage?.available === false}
                            className="inline-flex items-center gap-1.5 rounded-md bg-slate-900 px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                        >
                            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                            {uploading ? 'Uploading...' : 'Upload file'}
                        </button>
                        <p className="basis-full text-[11px] text-gray-500">Files must be 25 MB or smaller.</p>
                    </div>
                </section>

                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="inline-flex rounded-lg border border-gray-200 bg-white p-0.5 shadow-sm" role="group" aria-label="Filter files">
                        {FILE_SCOPES.map((option) => {
                            const isActive = scope === option.key
                            return (
                                <button
                                    key={option.key}
                                    type="button"
                                    onClick={() => handleScopeChange(option.key)}
                                    aria-pressed={isActive}
                                    className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${isActive ? 'bg-slate-900 text-white' : 'text-gray-600 hover:bg-gray-50'}`}
                                >
                                    {option.label}
                                </button>
                            )
                        })}
                    </div>

                    <form onSubmit={handleSearch} className="flex items-center gap-2">
                        <label className="relative">
                            <span className="sr-only">Search files by name</span>
                            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden="true" />
                            <input
                                type="search"
                                value={queryDraft}
                                onChange={(event) => setQueryDraft(event.target.value)}
                                placeholder="Search file names"
                                className="h-9 w-56 rounded-md border border-gray-300 bg-white pl-8 pr-2 text-sm text-gray-800"
                            />
                        </label>
                        <button
                            type="submit"
                            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                        >
                            Search
                        </button>
                    </form>
                </div>

                {files.length === 0 ? (
                    <section className="rounded-lg border border-dashed border-gray-300 bg-white px-6 py-10 text-center">
                        <FolderOpen className="mx-auto h-6 w-6 text-sky-600" aria-hidden="true" />
                        <h2 className="mt-3 text-sm font-semibold text-gray-900">{emptyState.title}</h2>
                        <p className="mt-1 text-xs text-gray-500">{emptyState.hint}</p>
                    </section>
                ) : (
                    <section className="overflow-hidden rounded-lg border border-gray-200 bg-white shadow-sm" aria-label="Stored files">
                        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-gray-100 bg-gray-50/70 px-5 py-3">
                            <h2 className="text-sm font-semibold text-gray-900">Stored files</h2>
                            <span className="text-xs text-gray-500">
                                {files.length} {files.length === 1 ? 'file' : 'files'}
                                {files.length >= FILE_LIST_LIMIT ? ` (newest ${FILE_LIST_LIMIT})` : ''}
                            </span>
                        </div>
                        <ul className="divide-y divide-gray-100">
                            {files.map((row) => {
                                const ownerLabel = describeFileOwner(row)
                                const patientHref = row.patient_id
                                    ? buildPatientFilesHref(row.patient_id, { returnTo: '/admin/files' })
                                    : ''
                                const uploadedLabel = formatUploadedAt(row.created_at, refreshTicker)
                                const isDeleting = deletingId === row.id
                                const isPreviewable = Boolean(getPatientFilePreviewKind(row))

                                return (
                                    <li key={row.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                                        <div className="min-w-0">
                                            {isPreviewable ? (
                                                <button
                                                    type="button"
                                                    onClick={() => handlePreviewFile(row)}
                                                    title={`Preview ${row.file_name || 'file'}`}
                                                    className="block max-w-full truncate text-left text-sm font-medium text-sky-700 underline decoration-sky-300 underline-offset-2 hover:text-sky-900"
                                                >
                                                    {row.file_name || 'Untitled file'}
                                                </button>
                                            ) : (
                                                <p className="truncate text-sm font-medium text-gray-900">{row.file_name || 'Untitled file'}</p>
                                            )}
                                            <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-xs text-gray-500">
                                                {patientHref ? (
                                                    <a href={patientHref} className="inline-flex items-center gap-0.5 font-medium text-sky-700 hover:text-sky-800">
                                                        {ownerLabel}
                                                        <ChevronRight className="h-3 w-3" aria-hidden="true" />
                                                    </a>
                                                ) : (
                                                    <span className="font-medium text-gray-600">{ownerLabel}</span>
                                                )}
                                                <span aria-hidden="true">·</span>
                                                <span>{formatFileSize(row.file_size)}</span>
                                                {uploadedLabel && (
                                                    <>
                                                        <span aria-hidden="true">·</span>
                                                        <span>{uploadedLabel}</span>
                                                    </>
                                                )}
                                                {row.analysis_evidence && (
                                                    <>
                                                        <span aria-hidden="true">·</span>
                                                        <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-sky-700">
                                                            Analyst evidence
                                                        </span>
                                                    </>
                                                )}
                                            </p>
                                        </div>
                                        <div className="flex flex-none items-center gap-1.5">
                                            <button
                                                type="button"
                                                onClick={() => handleDownload(row)}
                                                title={`Download ${row.file_name || 'file'}`}
                                                aria-label={`Download ${row.file_name || 'file'}`}
                                                className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
                                            >
                                                <Download className="h-3 w-3" aria-hidden="true" />
                                            </button>
                                            <div className="relative" data-file-actions>
                                                <button
                                                    type="button"
                                                    onClick={() => setOpenActionsFileId((currentId) => currentId === row.id ? null : row.id)}
                                                    aria-label={`Actions for ${row.file_name || 'file'}`}
                                                    aria-haspopup="menu"
                                                    aria-expanded={openActionsFileId === row.id}
                                                    title="File actions"
                                                    className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-gray-300 bg-white text-gray-600 hover:bg-gray-50"
                                                >
                                                    <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true" className="h-4 w-4">
                                                        <circle cx="10" cy="4" r="1.5" />
                                                        <circle cx="10" cy="10" r="1.5" />
                                                        <circle cx="10" cy="16" r="1.5" />
                                                    </svg>
                                                </button>
                                                {openActionsFileId === row.id && (
                                                    <div className="absolute right-0 top-9 z-20 w-32 rounded-md border border-gray-200 bg-white py-1 text-left shadow-lg" role="menu">
                                                        <button
                                                            type="button"
                                                            role="menuitem"
                                                            onClick={() => {
                                                                setOpenActionsFileId(null)
                                                                handleDelete(row)
                                                            }}
                                                            disabled={isDeleting}
                                                            className="block w-full px-3 py-2 text-left text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                                                        >
                                                            {isDeleting ? 'Deleting...' : 'Delete'}
                                                        </button>
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                    </li>
                                )
                            })}
                        </ul>
                    </section>
                )}
            </main>
            {preview && (
                <div
                    className="fixed inset-0 z-[80] flex items-center justify-center bg-gray-900/60 p-3 md:p-6"
                    role="dialog"
                    aria-modal="true"
                    aria-label={`Preview ${preview.row?.file_name || 'file'}`}
                    onClick={closeFilePreview}
                >
                    <div
                        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg bg-white shadow-2xl"
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-center justify-between gap-4 border-b border-gray-200 px-4 py-3">
                            <h2 className="truncate text-sm font-semibold text-gray-900">{preview.row?.file_name}</h2>
                            <button
                                type="button"
                                onClick={closeFilePreview}
                                aria-label="Close file preview"
                                title="Close"
                                className="rounded-md border border-gray-300 p-1.5 text-gray-700 hover:bg-gray-50"
                            >
                                <span aria-hidden="true" className="block text-lg leading-4">&times;</span>
                            </button>
                        </div>
                        <div className="min-h-0 flex-1 overflow-auto bg-gray-50 p-4">
                            {preview.kind === 'pdf' && preview.url && (
                                <PdfPreviewViewer
                                    key={preview.row?.id}
                                    file={preview.row}
                                    originalUrl={preview.url}
                                    onExtractText={extractPdfText}
                                />
                            )}
                            {preview.kind === 'image' && preview.url && (
                                <img src={preview.url} alt={preview.row?.file_name || 'Image preview'} className="mx-auto max-h-[75vh] max-w-full rounded-md object-contain" />
                            )}
                            {preview.kind === 'audio' && preview.url && (
                                <audio src={preview.url} controls className="mx-auto my-12 w-full max-w-2xl" />
                            )}
                            {preview.kind === 'video' && preview.url && (
                                <video src={preview.url} controls className="mx-auto max-h-[75vh] max-w-full rounded-md bg-black" />
                            )}
                            {preview.kind === 'csv' && preview.csvRows?.length > 0 && (
                                <div className="overflow-auto rounded-md border border-gray-200 bg-white">
                                    <table className="min-w-full border-separate border-spacing-0 text-left text-xs text-gray-800">
                                        <thead className="sticky top-0 bg-gray-100">
                                            <tr>
                                                {preview.csvRows[0].map((heading, index) => (
                                                    <th key={index} className="whitespace-nowrap border-b border-r border-gray-200 px-3 py-2 font-semibold">{heading || `Column ${index + 1}`}</th>
                                                ))}
                                            </tr>
                                        </thead>
                                        <tbody>
                                            {preview.csvRows.slice(1, 201).map((row, rowIndex) => (
                                                <tr key={rowIndex}>
                                                    {preview.csvRows[0].map((_, columnIndex) => (
                                                        <td key={columnIndex} className="border-b border-r border-gray-100 px-3 py-2 align-top">{row[columnIndex] || ''}</td>
                                                    ))}
                                                </tr>
                                            ))}
                                        </tbody>
                                    </table>
                                </div>
                            )}
                            {preview.kind === 'markdown' && (
                                <article className="rounded-md border border-gray-200 bg-white px-5 py-4">
                                    <ReactMarkdown
                                        remarkPlugins={[remarkGfm]}
                                        components={{
                                            h1: ({ children }) => <h1 className="mb-3 mt-5 text-2xl font-bold first:mt-0">{children}</h1>,
                                            h2: ({ children }) => <h2 className="mb-2 mt-5 text-xl font-bold first:mt-0">{children}</h2>,
                                            h3: ({ children }) => <h3 className="mb-2 mt-4 text-lg font-semibold first:mt-0">{children}</h3>,
                                            p: ({ children }) => <p className="mb-2 text-sm leading-6 last:mb-0">{children}</p>,
                                            table: ({ children }) => <div className="my-3 overflow-x-auto"><table className="w-full border-collapse text-sm">{children}</table></div>,
                                            th: ({ children }) => <th className="border border-gray-300 bg-gray-100 px-3 py-2 text-left">{children}</th>,
                                            td: ({ children }) => <td className="border border-gray-300 px-3 py-2 align-top">{children}</td>,
                                            img: ({ src, alt }) => <img src={src} alt={alt || ''} loading="lazy" className="my-3 max-w-full rounded-md border border-gray-200" />,
                                        }}
                                    >
                                        {preview.text}
                                    </ReactMarkdown>
                                </article>
                            )}
                            {(preview.kind === 'text' || preview.kind === 'json') && (
                                <pre className="min-h-48 whitespace-pre-wrap break-words rounded-md border border-gray-200 bg-white p-4 text-xs leading-5 text-gray-800">{preview.text}</pre>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
