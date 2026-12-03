'use client'

import { useState } from 'react'
import { ChevronDown, Plus, Trash2 } from 'lucide-react'

const CLINICAL_PROFILE_TYPES = [
    'Diagnosis',
    'NDIS objective',
    'Functional need',
    'Risk / safety',
    'Support',
]

function createProfileEntry(label, index) {
    const uniquePart = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `${Date.now()}-${index}`

    return {
        id: `clinical-${uniquePart}`,
        label,
        value: '',
        source: 'Manual',
    }
}

export default function ClinicalProfileSection({ entries, onChange }) {
    const profile = Array.isArray(entries) ? entries : []
    const [adding, setAdding] = useState(false)
    const [selectedType, setSelectedType] = useState(CLINICAL_PROFILE_TYPES[0])
    const [customType, setCustomType] = useState('')

    const updateEntry = (index, patch) => {
        onChange(profile.map((entry, entryIndex) => (
            entryIndex === index ? { ...entry, ...patch } : entry
        )))
    }

    const addEntry = () => {
        const label = selectedType === 'Other' ? customType.trim() : selectedType
        if (!label) return

        onChange([...profile, createProfileEntry(label, profile.length)])
        setAdding(false)
        setSelectedType(CLINICAL_PROFILE_TYPES[0])
        setCustomType('')
    }

    const removeEntry = (index) => {
        onChange(profile.filter((_, entryIndex) => entryIndex !== index))
    }

    return (
        <details className="group rounded-md border border-gray-200 p-4">
            <summary className="cursor-pointer list-none text-sm font-semibold text-gray-900">
                <span className="flex items-center gap-2">
                    <ChevronDown
                        className="h-4 w-4 text-gray-500 transition-transform group-open:rotate-180"
                        aria-hidden="true"
                    />
                    <span>Clinical Profile</span>
                    <span className="text-xs font-normal text-gray-500">
                        {profile.length} {profile.length === 1 ? 'entry' : 'entries'}
                    </span>
                </span>
            </summary>

            <div className="mt-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <p className="max-w-2xl text-xs text-gray-500">
                        Add diagnoses, NDIS objectives, or other clinical information that applies to this patient.
                    </p>
                    <button
                        type="button"
                        onClick={() => setAdding((current) => !current)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                        aria-expanded={adding}
                    >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                        Add information
                    </button>
                </div>

                {adding && (
                    <div className="mt-3 rounded-md border border-gray-200 bg-gray-50 p-3">
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(160px,0.4fr)_minmax(0,1fr)_auto] md:items-end">
                            <label className="block">
                                <span className="text-xs font-medium text-gray-700">Information type</span>
                                <select
                                    value={selectedType}
                                    onChange={(event) => setSelectedType(event.target.value)}
                                    className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                                    autoFocus
                                >
                                    {CLINICAL_PROFILE_TYPES.map((type) => (
                                        <option key={type} value={type}>{type}</option>
                                    ))}
                                    <option value="Other">Other</option>
                                </select>
                            </label>

                            {selectedType === 'Other' ? (
                                <label className="block">
                                    <span className="text-xs font-medium text-gray-700">Custom information type</span>
                                    <input
                                        type="text"
                                        value={customType}
                                        onChange={(event) => setCustomType(event.target.value)}
                                        className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                                        placeholder="e.g. Communication preference"
                                        maxLength={120}
                                    />
                                </label>
                            ) : (
                                <div />
                            )}

                            <button
                                type="button"
                                onClick={addEntry}
                                disabled={selectedType === 'Other' && !customType.trim()}
                                className="rounded-md bg-gray-900 px-3 py-2 text-xs font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
                            >
                                Add
                            </button>
                        </div>
                    </div>
                )}

                {profile.length === 0 ? (
                    <p className="mt-4 rounded-md border border-dashed border-gray-300 bg-gray-50 px-3 py-4 text-center text-xs text-gray-500">
                        No clinical profile information has been added.
                    </p>
                ) : (
                    <div className="mt-4 space-y-3">
                        {profile.map((entry, index) => (
                            <div key={entry.id || index} className="rounded-md border border-gray-200 bg-gray-50 p-3">
                                <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(160px,0.35fr)_minmax(0,1fr)_auto] md:items-start">
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Information type</span>
                                        <input
                                            type="text"
                                            value={entry.label || ''}
                                            onChange={(event) => updateEntry(index, { label: event.target.value })}
                                            className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                                            placeholder="e.g. Diagnosis"
                                        />
                                    </label>
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Details</span>
                                        <textarea
                                            value={entry.value || ''}
                                            onChange={(event) => updateEntry(index, { value: event.target.value })}
                                            className="mt-1 min-h-[72px] w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                                            placeholder="Enter the clinical information"
                                        />
                                        {entry.source && (
                                            <span className="mt-1 block text-[10px] text-gray-400">
                                                Source: {entry.source}
                                            </span>
                                        )}
                                    </label>
                                    <button
                                        type="button"
                                        onClick={() => removeEntry(index)}
                                        className="mt-5 inline-flex items-center justify-center rounded-md border border-red-200 bg-white p-2 text-red-600 hover:bg-red-50"
                                        aria-label={`Remove ${entry.label || 'clinical information'}`}
                                    >
                                        <Trash2 className="h-4 w-4" aria-hidden="true" />
                                    </button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </details>
    )
}

