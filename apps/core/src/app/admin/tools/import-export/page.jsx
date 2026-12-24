'use client'

import { useEffect, useState } from 'react'
import { useRouter } from 'next/navigation'
import AdminHeader from '@/admin-ui/components/AdminHeader'
import { getOrCreateAdminTokenForLocalhost } from '@/lib/clientAdminAuth'
import { DEFAULT_DOMAIN_MODE, getEffectiveDomainMode } from '@/lib/domainMode'
import { readStoredDefaultDomain } from '@/lib/defaultDomainPreference'

export default function ImportExportAdminPage() {
    const router = useRouter()
    const [loading, setLoading] = useState(true)
    const [activeDomain, setActiveDomain] = useState(DEFAULT_DOMAIN_MODE)
    const [exporting, setExporting] = useState(false)
    const [message, setMessage] = useState('')
    const [scope, setScope] = useState('all')
    const [patientIds, setPatientIds] = useState('')
    const [modifiedSince, setModifiedSince] = useState('')
    const [includeCases, setIncludeCases] = useState(true)
    const [includeAppointments, setIncludeAppointments] = useState(true)
    const [includeNotes, setIncludeNotes] = useState(true)
    const [includeFiles, setIncludeFiles] = useState(true)
    const [includeTranscripts, setIncludeTranscripts] = useState(true)
    const [importFiles, setImportFiles] = useState([])
    const [importing, setImporting] = useState(false)
    const [importMessage, setImportMessage] = useState('')
    const [importResult, setImportResult] = useState(null)
    const [desktopSchedule, setDesktopSchedule] = useState(null)
    const [scheduleSaving, setScheduleSaving] = useState(false)
    const [nextRunAt, setNextRunAt] = useState('')

    useEffect(() => {
        let cancelled = false
        async function bootstrap() {
            try {
                const token = await getOrCreateAdminTokenForLocalhost()
                if (!token) {
                    router.push('/login')
                    return
                }
                const hostname = window.location.hostname
                const storedDomain = readStoredDefaultDomain()
                const { mode } = getEffectiveDomainMode(hostname, storedDomain)
                if (!cancelled) setActiveDomain(mode)
                if (window.practiceManager?.exportGetSchedule) {
                    const scheduleResult = await window.practiceManager.exportGetSchedule()
                    if (!cancelled && scheduleResult?.ok) {
                        setDesktopSchedule({
                            ...scheduleResult.schedule,
                            domain: mode,
                        })
                        setNextRunAt(scheduleResult.nextRunAt || '')
                    }
                }
            } finally {
                if (!cancelled) setLoading(false)
            }
        }
        bootstrap()
        return () => { cancelled = true }
    }, [router])

    async function handleExport() {
        setExporting(true)
        setMessage('')
        try {
            const token = window.localStorage.getItem('adminToken') || ''
            const parsedIds = scope === 'selected'
                ? patientIds.split(/[\s,]+/).map((value) => Number.parseInt(value, 10)).filter((value) => Number.isFinite(value) && value > 0)
                : []

            const response = await fetch('/api/database/export', {
                method: 'POST',
                cache: 'no-store',
                headers: {
                    'content-type': 'application/json',
                    ...(token ? { authorization: `Bearer ${token}` } : {}),
                },
                body: JSON.stringify({
                    domain: activeDomain,
                    patientIds: parsedIds,
                    includeCases,
                    includeAppointments,
                    includeNotes,
                    includeFiles,
                    includeTranscripts,
                    modifiedSince: modifiedSince || null,
                }),
            })
            if (!response.ok) {
                const data = await response.json().catch(() => ({}))
                throw new Error(data.error || 'Export failed')
            }

            const blob = await response.blob()
            const disposition = response.headers.get('content-disposition') || ''
            const fileNameMatch = disposition.match(/filename="([^"]+)"/)
            const fileName = fileNameMatch?.[1] || 'practice-export.zip'
            if (window.practiceManager?.exportSaveFile) {
                const bytes = new Uint8Array(await blob.arrayBuffer())
                let binary = ''
                const chunkSize = 0x8000
                for (let index = 0; index < bytes.length; index += chunkSize) {
                    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize))
                }
                const base64 = btoa(binary)
                const saved = await window.practiceManager.exportSaveFile({ fileName, base64 })
                setMessage(saved?.ok
                    ? `Export saved: ${saved.filePath}`
                    : saved?.canceled ? 'Export save canceled.' : saved?.error || 'Unable to save export.')
            } else {
                const url = URL.createObjectURL(blob)
                const link = document.createElement('a')
                link.href = url
                link.download = fileName
                document.body.appendChild(link)
                link.click()
                link.remove()
                URL.revokeObjectURL(url)
                setMessage(`Export downloaded: ${fileName}`)
            }
        } catch (error) {
            setMessage(error?.message || 'Export failed')
        } finally {
            setExporting(false)
        }
    }

    async function handleImport(dryRun) {
        if (importFiles.length === 0) return
        setImporting(true)
        setImportMessage('')
        setImportResult(null)

        try {
            const token = window.localStorage.getItem('adminToken') || ''
            const formData = new FormData()
            formData.append('domain', activeDomain)
            formData.append('dryRun', dryRun ? 'true' : 'false')
            importFiles.forEach((file) => formData.append('files', file))

            const response = await fetch('/api/database/import', {
                method: 'POST',
                cache: 'no-store',
                headers: token ? { authorization: `Bearer ${token}` } : {},
                body: formData,
            })
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data.error || 'Import failed')

            const result = data.data || {}
            setImportResult(result)
            setImportMessage(dryRun
                ? 'Preview complete. Nothing was changed.'
                : `Import complete: ${result.inserted || 0} added, ${result.updated || 0} updated.`)
        } catch (error) {
            setImportMessage(error?.message || 'Import failed')
        } finally {
            setImporting(false)
        }
    }

    async function saveDesktopSchedule(patch) {
        if (!window.practiceManager?.exportSaveSchedule) return
        setScheduleSaving(true)
        try {
            const result = await window.practiceManager.exportSaveSchedule({
                ...desktopSchedule,
                ...patch,
                domain: activeDomain,
            })
            if (result?.ok) {
                setDesktopSchedule(result.schedule)
                setNextRunAt(result.nextRunAt || '')
                setMessage('Automatic export schedule saved.')
            } else {
                setMessage(result?.error || 'Unable to save automatic export schedule.')
            }
        } finally {
            setScheduleSaving(false)
        }
    }

    async function chooseExportFolder() {
        const result = await window.practiceManager?.exportChooseFolder()
        if (result?.ok) await saveDesktopSchedule({ destination: result.folder })
    }

    async function runDesktopExportNow() {
        const result = await window.practiceManager?.exportRunNow({
            destination: desktopSchedule?.destination,
            domain: activeDomain,
        })
        setMessage(result?.ok
            ? result.skipped
                ? 'No records have changed since the last backup; no new backup was created.'
                : `Automatic export saved: ${result.filePath}`
            : result?.error || 'Export failed.')
    }

    if (loading) {
        return <div className="flex min-h-screen items-center justify-center bg-slate-100">Loading data tools...</div>
    }

    return (
        <div className="min-h-screen bg-slate-100">
            <AdminHeader title="Import / Export" brandingDomainKey={activeDomain} />
            <main className="mx-auto max-w-5xl px-4 py-8">
                <div className="mb-6 flex items-center gap-2 text-sm text-slate-500">
                    <button type="button" onClick={() => router.push('/admin/tools')} className="hover:text-slate-900">Tools</button>
                    <span>/</span>
                    <span className="font-medium text-slate-900">Import / Export</span>
                </div>

                <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_280px]">
                    <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                        <h1 className="text-xl font-semibold text-slate-900">Patient export</h1>
                        <p className="mt-1 text-sm text-slate-600">
                            Create a portable ZIP snapshot containing patient CSV data and selected related records.
                        </p>

                        <div className="mt-6 space-y-6">
                            <fieldset>
                                <legend className="text-sm font-semibold text-slate-900">Patient scope</legend>
                                <div className="mt-3 space-y-3">
                                    <label className="flex items-center gap-2 text-sm text-slate-700">
                                        <input type="radio" checked={scope === 'all'} onChange={() => setScope('all')} />
                                        All patients
                                    </label>
                                    <label className="flex items-center gap-2 text-sm text-slate-700">
                                        <input type="radio" checked={scope === 'selected'} onChange={() => setScope('selected')} />
                                        Selected patient IDs
                                    </label>
                                </div>
                                {scope === 'selected' && (
                                    <input
                                        value={patientIds}
                                        onChange={(event) => setPatientIds(event.target.value)}
                                        placeholder="e.g. 61, 72, 104"
                                        className="mt-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                                    />
                                )}
                            </fieldset>

                            <fieldset>
                                <legend className="text-sm font-semibold text-slate-900">Include related data</legend>
                                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                    {[
                                        ['Cases', includeCases, setIncludeCases],
                                        ['Appointments', includeAppointments, setIncludeAppointments],
                                        ['Notes', includeNotes, setIncludeNotes],
                                        ['Files', includeFiles, setIncludeFiles],
                                        ['Transcripts', includeTranscripts, setIncludeTranscripts],
                                    ].map(([label, checked, setter]) => (
                                        <label key={label} className="flex items-center gap-2 text-sm text-slate-700">
                                            <input type="checkbox" checked={checked} onChange={(event) => setter(event.target.checked)} />
                                            {label}
                                        </label>
                                    ))}
                                </div>
                            </fieldset>

                            <div>
                                <label className="text-sm font-semibold text-slate-900" htmlFor="modified-since">Modified since</label>
                                <input
                                    id="modified-since"
                                    type="date"
                                    value={modifiedSince}
                                    onChange={(event) => setModifiedSince(event.target.value)}
                                    className="mt-2 block rounded-lg border border-slate-300 px-3 py-2 text-sm"
                                />
                            </div>
                        </div>

                        {message && (
                            <p className="mt-6 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">{message}</p>
                        )}

                        <button
                            type="button"
                            disabled={exporting || (scope === 'selected' && patientIds.trim() === '')}
                            onClick={handleExport}
                            className="mt-6 rounded-lg bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {exporting ? 'Creating export...' : 'Export patient data'}
                        </button>
                    </section>

                    <aside className="rounded-2xl border border-amber-200 bg-amber-50 p-5">
                        <h2 className="text-sm font-semibold text-amber-900">Privacy reminder</h2>
                        <p className="mt-2 text-sm leading-relaxed text-amber-800">
                            This package contains sensitive patient information. Store it in an encrypted location and delete copies when no longer needed.
                        </p>
                        <p className="mt-4 text-xs leading-relaxed text-amber-700">
                            Imports add new records and update matching records. Preview the package first if the target practice already contains data.
                        </p>
                    </aside>
                </div>

                <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                        <div>
                            <h2 className="text-xl font-semibold text-slate-900">Import patient data</h2>
                            <p className="mt-1 text-sm text-slate-600">
                                Restore one exported ZIP, or select one or more exported CSV files together.
                            </p>
                        </div>
                        <span className="rounded-full bg-cyan-50 px-3 py-1 text-xs font-medium text-cyan-800">
                            ZIP or CSV
                        </span>
                    </div>

                    <div className="mt-5 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-5">
                        <label className="block text-sm font-semibold text-slate-900" htmlFor="practice-import-files">
                            Select an export
                        </label>
                        <input
                            id="practice-import-files"
                            type="file"
                            accept=".zip,.csv,application/zip,text/csv"
                            multiple
                            disabled={importing}
                            onChange={(event) => {
                                setImportFiles(Array.from(event.target.files || []))
                                setImportResult(null)
                                setImportMessage('')
                            }}
                            className="mt-2 block w-full text-sm text-slate-700 file:mr-4 file:rounded-lg file:border-0 file:bg-slate-900 file:px-4 file:py-2 file:font-medium file:text-white"
                        />
                        <p className="mt-3 text-xs text-slate-500">
                            Include patients.csv with dependent records when restoring into another practice. Uploaded file attachments can only be restored from a ZIP. Maximum upload size: 25 MB.
                        </p>
                        {importFiles.length > 0 && (
                            <ul className="mt-3 space-y-1 text-xs text-slate-600">
                                {importFiles.map((file) => (
                                    <li key={`${file.name}-${file.lastModified}`}>{file.name}</li>
                                ))}
                            </ul>
                        )}
                    </div>

                    <div className="mt-5 flex flex-wrap gap-3">
                        <button
                            type="button"
                            disabled={importing || importFiles.length === 0}
                            onClick={() => handleImport(true)}
                            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {importing ? 'Checking...' : 'Preview import'}
                        </button>
                        <button
                            type="button"
                            disabled={importing || importFiles.length === 0}
                            onClick={() => handleImport(false)}
                            className="rounded-lg bg-cyan-700 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
                        >
                            {importing ? 'Importing...' : 'Import patient data'}
                        </button>
                    </div>

                    {importMessage && (
                        <p className="mt-5 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">
                            {importMessage}
                        </p>
                    )}

                    {importResult && (
                        <div className="mt-4 rounded-xl border border-slate-200 p-4">
                            <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-5">
                                {[
                                    ['Total', importResult.total],
                                    ['Added', importResult.inserted],
                                    ['Updated', importResult.updated],
                                    ['Unchanged', importResult.unchanged],
                                    ['Skipped', importResult.skipped],
                                ].map(([label, value]) => (
                                    <div key={label}>
                                        <div className="font-semibold text-slate-900">{Number(value || 0).toLocaleString()}</div>
                                        <div className="text-xs text-slate-500">{label}</div>
                                    </div>
                                ))}
                            </div>
                            {importResult.errors?.length > 0 && (
                                <div className="mt-4 border-t border-slate-200 pt-3">
                                    <h3 className="text-xs font-semibold uppercase tracking-wide text-amber-800">Import warnings</h3>
                                    <ul className="mt-2 space-y-1 text-xs text-amber-800">
                                        {importResult.errors.slice(0, 8).map((error, index) => (
                                            <li key={`${error.file}-${error.row}-${index}`}>
                                                {error.file ? `${error.file}, row ${error.row}: ` : ''}{error.message}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                        </div>
                    )}
                </section>

                {desktopSchedule && (
                    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-6 shadow-sm">
                        <div className="flex flex-wrap items-start justify-between gap-4">
                            <div>
                                <h2 className="text-lg font-semibold text-slate-900">Solo automatic export</h2>
                                <p className="mt-1 text-sm text-slate-600">
                                    Save export packages to this computer automatically.
                                </p>
                            </div>
                            <label className="flex items-center gap-2 text-sm font-medium text-slate-700">
                                <input
                                    type="checkbox"
                                    checked={desktopSchedule.enabled}
                                    disabled={scheduleSaving}
                                    onChange={(event) => saveDesktopSchedule({ enabled: event.target.checked })}
                                />
                                Enabled
                            </label>
                        </div>

                        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                            <label className="text-sm text-slate-700">
                                Frequency
                                <select
                                    value={desktopSchedule.frequency}
                                    onChange={(event) => saveDesktopSchedule({ frequency: event.target.value })}
                                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                                >
                                    <option value="daily">Daily</option>
                                    <option value="weekly">Weekly</option>
                                </select>
                            </label>
                            {desktopSchedule.frequency === 'weekly' && (
                                <label className="text-sm text-slate-700">
                                    Day
                                    <select
                                        value={desktopSchedule.weeklyDay}
                                        onChange={(event) => saveDesktopSchedule({ weeklyDay: Number(event.target.value) })}
                                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                                    >
                                        {['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((day, index) => (
                                            <option key={day} value={index}>{day}</option>
                                        ))}
                                    </select>
                                </label>
                            )}
                            <label className="text-sm text-slate-700">
                                Local time
                                <input
                                    type="time"
                                    value={desktopSchedule.time}
                                    onChange={(event) => saveDesktopSchedule({ time: event.target.value })}
                                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                                />
                            </label>
                            <label className="text-sm text-slate-700">
                                Retention
                                <select
                                    value={desktopSchedule.retention}
                                    onChange={(event) => saveDesktopSchedule({ retention: Number(event.target.value) })}
                                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2"
                                >
                                    <option value="7">Keep 7</option>
                                    <option value="30">Keep 30</option>
                                    <option value="90">Keep 90</option>
                                    <option value="0">Keep all</option>
                                </select>
                            </label>
                        </div>

                        <div className="mt-5 flex flex-wrap items-center gap-3">
                            <button type="button" onClick={chooseExportFolder} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-800">
                                Choose folder
                            </button>
                            <button type="button" onClick={runDesktopExportNow} disabled={!desktopSchedule.destination} className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium text-slate-800 disabled:opacity-50">
                                Run now
                            </button>
                            <span className="text-xs text-slate-500">
                                {desktopSchedule.destination
                                    ? `Destination: ${desktopSchedule.destination}`
                                    : 'No destination selected'}
                            </span>
                        </div>

                        <div className="mt-4 grid gap-2 text-xs text-slate-500 sm:grid-cols-3">
                            <span>Next: {nextRunAt ? new Date(nextRunAt).toLocaleString() : 'Not scheduled'}</span>
                            <span>Last run: {desktopSchedule.lastRunAt ? new Date(desktopSchedule.lastRunAt).toLocaleString() : 'Never'}</span>
                            <span>Last backup: {desktopSchedule.lastBackupAt ? new Date(desktopSchedule.lastBackupAt).toLocaleString() : 'Never'}</span>
                            <span>Last error: {desktopSchedule.lastError || 'None'}</span>
                        </div>
                    </section>
                )}
            </main>
        </div>
    )
}
