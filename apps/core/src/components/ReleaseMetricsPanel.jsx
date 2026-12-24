'use client'

import { useEffect, useMemo, useState } from 'react'
import { BarChart3, Download, HardDrive, RefreshCw } from 'lucide-react'
import { getAdminAuthHeaders } from '@/lib/clientAdminAuth'

function formatBytes(bytes) {
    const value = Number(bytes) || 0
    if (value < 1024) return `${value} B`
    if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
    if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`
    return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

function sumForDays(rows, days) {
    const cutoff = new Date()
    cutoff.setUTCHours(0, 0, 0, 0)
    cutoff.setUTCDate(cutoff.getUTCDate() - (days - 1))
    return rows
        .filter((row) => row.date && new Date(`${row.date}T00:00:00Z`) >= cutoff)
        .reduce((sum, row) => sum + (Number(row.downloads) || 0), 0)
}

function groupRows(rows, key) {
    const totals = new Map()
    for (const row of rows) {
        const name = String(row[key] || 'Other')
        totals.set(name, (totals.get(name) || 0) + (Number(row.downloads) || 0))
    }
    return [...totals.entries()].sort((a, b) => b[1] - a[1])
}

export default function ReleaseMetricsPanel() {
    const [rows, setRows] = useState([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState('')
    const [loadedAt, setLoadedAt] = useState('')
    const [available, setAvailable] = useState(true)

    async function loadMetrics() {
        setLoading(true)
        setError('')
        try {
            const response = await fetch('/api/settings/release-metrics', {
                headers: await getAdminAuthHeaders(),
                cache: 'no-store',
            })
            if (response.status === 404) {
                setAvailable(false)
                return
            }
            const payload = await response.json().catch(() => ({}))
            if (!response.ok || !payload.success) {
                throw new Error(payload.error || 'Could not load release metrics')
            }
            setRows(Array.isArray(payload.rows) ? payload.rows : [])
            setLoadedAt(new Date().toLocaleString())
        } catch (loadError) {
            setError(loadError?.message || 'Could not load release metrics')
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        const timeoutId = window.setTimeout(() => loadMetrics(), 0)
        return () => window.clearTimeout(timeoutId)
    }, [])

    const totals = useMemo(() => ({
        day: sumForDays(rows, 1),
        week: sumForDays(rows, 7),
        month: sumForDays(rows, 30),
        bytes: rows.reduce((sum, row) => sum + (Number(row.bytes) || 0), 0),
    }), [rows])
    const platforms = useMemo(() => groupRows(rows, 'platform'), [rows])
    const releases = useMemo(() => groupRows(rows, 'version'), [rows])
    const assets = useMemo(() => {
        const totalsByAsset = new Map()
        for (const row of rows) {
            const previous = totalsByAsset.get(row.asset) || { downloads: 0, bytes: 0 }
            previous.downloads += Number(row.downloads) || 0
            previous.bytes += Number(row.bytes) || 0
            totalsByAsset.set(row.asset, previous)
        }
        return [...totalsByAsset.entries()].sort((a, b) => b[1].downloads - a[1].downloads)
    }, [rows])

    if (!available) return null

    return (
        <section className="admin-card p-6 lg:col-span-3">
            <div className="flex items-start justify-between gap-4">
                <div>
                    <h2 className="text-xl font-bold text-gray-900">Release Downloads</h2>
                    <p className="mt-1 text-xs text-gray-500">
                        Successful installer downloads reported by Google Cloud Storage audit data.
                        {loadedAt ? ` Last loaded ${loadedAt}.` : ''}
                    </p>
                </div>
                <button type="button" onClick={loadMetrics} disabled={loading}
                    className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50">
                    <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                    Refresh
                </button>
            </div>

            {error ? (
                <div className="mt-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{error}</div>
            ) : (
                <>
                    <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
                        {[
                            ['24 hours', totals.day],
                            ['7 days', totals.week],
                            ['30 days', totals.month],
                            ['365-day bytes', totals.bytes],
                        ].map(([label, value]) => (
                            <div key={label} className="rounded-lg border border-gray-200 bg-gray-50 p-3">
                                <div className="text-xs font-medium text-gray-500">{label}</div>
                                <div className="mt-1 text-xl font-semibold tabular-nums text-gray-900">
                                    {label === '365-day bytes' ? formatBytes(value) : value.toLocaleString()}
                                </div>
                            </div>
                        ))}
                    </div>

                    <div className="mt-5 grid gap-5 md:grid-cols-2">
                        <div>
                            <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                                <Download className="h-4 w-4" /> Downloads by platform
                            </h3>
                            <div className="mt-3 space-y-2">
                                {platforms.length ? platforms.map(([name, count]) => (
                                    <div key={name} className="flex items-center justify-between text-sm">
                                        <span className="text-gray-600">{name}</span>
                                        <span className="font-medium tabular-nums text-gray-900">{count.toLocaleString()}</span>
                                    </div>
                                )) : <p className="text-sm text-gray-500">No download data yet.</p>}
                            </div>
                        </div>
                        <div>
                            <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                                <BarChart3 className="h-4 w-4" /> Downloads by release
                            </h3>
                            <div className="mt-3 space-y-2">
                                {releases.length ? releases.map(([name, count]) => (
                                    <div key={name} className="flex items-center justify-between text-sm">
                                        <span className="text-gray-600">{name}</span>
                                        <span className="font-medium tabular-nums text-gray-900">{count.toLocaleString()}</span>
                                    </div>
                                )) : <p className="text-sm text-gray-500">No release data yet.</p>}
                            </div>
                        </div>
                    </div>

                    <div className="mt-5">
                        <h3 className="flex items-center gap-2 text-sm font-semibold text-gray-900">
                            <HardDrive className="h-4 w-4" /> Installer assets
                        </h3>
                        <div className="mt-3 overflow-hidden rounded-lg border border-gray-200">
                            {assets.length ? (
                                <table className="w-full text-left text-sm">
                                    <thead className="bg-gray-50 text-xs uppercase tracking-wide text-gray-500">
                                        <tr>
                                            <th className="px-3 py-2">Asset</th>
                                            <th className="px-3 py-2 text-right">Downloads</th>
                                            <th className="px-3 py-2 text-right">Transferred</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-gray-100">
                                        {assets.map(([asset, totalsForAsset]) => (
                                            <tr key={asset}>
                                                <td className="max-w-[420px] truncate px-3 py-2 font-medium text-gray-700">{asset || 'Unknown asset'}</td>
                                                <td className="px-3 py-2 text-right tabular-nums">{totalsForAsset.downloads.toLocaleString()}</td>
                                                <td className="px-3 py-2 text-right tabular-nums">{formatBytes(totalsForAsset.bytes)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            ) : (
                                <div className="px-3 py-4 text-sm text-gray-500">No installer assets recorded.</div>
                            )}
                        </div>
                    </div>
                </>
            )}
        </section>
    )
}
