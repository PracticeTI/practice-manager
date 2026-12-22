'use client'

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Loader2, Search, X } from 'lucide-react'
import { getOrCreateAdminTokenForLocalhost } from '@/lib/clientAdminAuth'

export default function SinglePatientPicker({
    domain,
    value,
    onChange,
    disabled = false,
}) {
    const [query, setQuery] = useState('')
    const [results, setResults] = useState([])
    const [searching, setSearching] = useState(false)
    const [open, setOpen] = useState(false)
    const containerRef = useRef(null)
    const listboxId = useId()
    const patientId = String(value?.id || '').trim()
    const patientName = String(value?.name || '').trim()

    useEffect(() => {
        if (!open) return undefined
        const handleMouseDown = (event) => {
            if (containerRef.current && !containerRef.current.contains(event.target)) setOpen(false)
        }
        document.addEventListener('mousedown', handleMouseDown)
        return () => document.removeEventListener('mousedown', handleMouseDown)
    }, [open])

    useEffect(() => {
        const trimmed = query.trim()
        if (!domain || trimmed.length < 2) {
            return undefined
        }

        let cancelled = false
        const handle = setTimeout(async () => {
            setSearching(true)
            try {
                const token = await getOrCreateAdminTokenForLocalhost()
                const params = new URLSearchParams({ domain, search: trimmed, limit: '20' })
                const response = await fetch(`/api/database/patients?${params.toString()}`, {
                    headers: token ? { Authorization: `Bearer ${token}` } : {},
                    cache: 'no-store',
                })
                const data = await response.json().catch(() => ({}))
                if (!response.ok) throw new Error(data?.error || 'Failed to search patients')
                if (!cancelled) {
                    setResults((Array.isArray(data?.data) ? data.data : [])
                        .map((row) => ({
                            id: row?.id,
                            name: String(row?.patient_name || '').trim() || `Patient #${row?.id}`,
                        }))
                        .filter((row) => row.id))
                }
            } catch {
                if (!cancelled) setResults([])
            } finally {
                if (!cancelled) setSearching(false)
            }
        }, 250)

        return () => {
            cancelled = true
            clearTimeout(handle)
        }
    }, [domain, query])

    const selectPatient = useCallback((patient) => {
        onChange(patient)
        setQuery('')
        setResults([])
        setOpen(false)
    }, [onChange])

    const suggestions = useMemo(
        () => results.filter((patient) => String(patient.id) !== patientId),
        [patientId, results]
    )

    return (
        <div ref={containerRef} className="relative w-64 max-w-full">
            {patientId ? (
                <div className="mb-2 flex items-center gap-1.5">
                    <span className="max-w-48 truncate text-xs font-medium text-gray-700">
                        {patientName || `Patient #${patientId}`}
                    </span>
                    <button
                        type="button"
                        onClick={() => onChange(null)}
                        disabled={disabled}
                        className="inline-flex h-5 w-5 items-center justify-center rounded-full text-gray-500 hover:bg-gray-100 hover:text-red-700 disabled:opacity-60"
                        aria-label="Unlink patient"
                    >
                        <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                </div>
            ) : null}
            <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-gray-400" aria-hidden="true" />
                <input
                    type="text"
                    role="combobox"
                    aria-expanded={open}
                    aria-controls={listboxId}
                    value={query}
                    disabled={disabled}
                    onChange={(event) => {
                        setQuery(event.target.value)
                        if (event.target.value.trim().length < 2) setResults([])
                        setOpen(true)
                    }}
                    onFocus={() => setOpen(true)}
                    placeholder={patientId ? 'Change patient' : 'Link patient'}
                    className="w-full rounded-md border border-gray-300 py-1.5 pl-8 pr-8 text-xs"
                />
                {searching ? <Loader2 className="absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 animate-spin text-gray-400" aria-hidden="true" /> : null}
            </div>
            {open ? (
                <ul
                    id={listboxId}
                    role="listbox"
                    className="absolute right-0 z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-md border border-gray-200 bg-white py-1 shadow-lg"
                >
                    {suggestions.map((patient) => (
                        <li key={patient.id}>
                            <button
                                type="button"
                                role="option"
                                aria-selected={false}
                                onClick={() => selectPatient(patient)}
                                className="block w-full px-3 py-2 text-left text-xs text-gray-700 hover:bg-gray-100"
                            >
                                {patient.name}
                            </button>
                        </li>
                    ))}
                    {query.trim().length >= 2 && !searching && suggestions.length === 0 ? (
                        <li className="px-3 py-2 text-xs text-gray-500">No matching patients.</li>
                    ) : null}
                </ul>
            ) : null}
        </div>
    )
}
