'use client'

import { useEffect, useState } from 'react'
import { ChevronDown, FileText, FileUp, Loader2, Plus, Trash2 } from 'lucide-react'
import AssistantAvatar from '@/admin-ui/components/AssistantAvatar'
import { resolveObjectiveTypeLabel } from './clinicalProfile'

const CLINICAL_PROFILE_TYPES = [
    'Diagnosis',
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

function describeFile(file) {
    const size = Number(file?.file_size)
    if (!Number.isFinite(size) || size <= 0) return String(file?.mime_type || '')
    if (size < 1024) return `${size} B`
    if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`
    return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

export default function ClinicalProfileSection({
    domainKey,
    entries,
    onChange,
    fundingSource,
    patientFiles,
    patientFilesLoading,
    onLoadPatientFileObjectives,
}) {
    const profile = Array.isArray(entries) ? entries : []
    const files = Array.isArray(patientFiles) ? patientFiles : []
    const objectiveTypeLabel = resolveObjectiveTypeLabel(fundingSource)
    const isNdisObjective = objectiveTypeLabel === 'NDIS objective'
    const goalTerm = isNdisObjective ? 'objective' : 'goal'
    const goalTerms = isNdisObjective ? 'objectives' : 'goals'
    const profileTypes = [
        CLINICAL_PROFILE_TYPES[0],
        objectiveTypeLabel,
        ...CLINICAL_PROFILE_TYPES.slice(1),
    ]
    const [menuOpen, setMenuOpen] = useState(false)
    const [adding, setAdding] = useState(false)
    const [pickerOpen, setPickerOpen] = useState(false)
    const [importingFileId, setImportingFileId] = useState('')
    const [importError, setImportError] = useState('')
    const [importNotice, setImportNotice] = useState('')
    const [selectedType, setSelectedType] = useState(CLINICAL_PROFILE_TYPES[0])
    const [customType, setCustomType] = useState('')
    const activeType = profileTypes.includes(selectedType) ? selectedType : profileTypes[0]

    useEffect(() => {
        if (!menuOpen) return undefined

        const closeMenu = (event) => {
            if (event.type === 'keydown' && event.key !== 'Escape') return
            if (event.type === 'pointerdown' && event.target.closest('[data-clinical-profile-menu]')) return
            setMenuOpen(false)
        }

        document.addEventListener('pointerdown', closeMenu)
        document.addEventListener('keydown', closeMenu)
        return () => {
            document.removeEventListener('pointerdown', closeMenu)
            document.removeEventListener('keydown', closeMenu)
        }
    }, [menuOpen])

    const updateEntry = (index, patch) => {
        onChange(profile.map((entry, entryIndex) => (
            entryIndex === index ? { ...entry, ...patch } : entry
        )))
    }

    const addEntry = () => {
        const label = activeType === 'Other' ? customType.trim() : activeType
        if (!label) return

        onChange([...profile, createProfileEntry(label, profile.length)])
        setAdding(false)
        setSelectedType(CLINICAL_PROFILE_TYPES[0])
        setCustomType('')
    }

    const removeEntry = (index) => {
        onChange(profile.filter((_, entryIndex) => entryIndex !== index))
    }

    const closeMenuAnd = (open) => {
        setMenuOpen(false)
        setImportError('')
        setImportNotice('')
        open()
    }

    const startManualAdd = () => closeMenuAnd(() => {
        setPickerOpen(false)
        setAdding((current) => !current)
    })

    const startFileImport = () => closeMenuAnd(() => {
        setAdding(false)
        setPickerOpen(true)
    })

    const importFromFile = async (file) => {
        if (!file?.id || !onLoadPatientFileObjectives) return

        const fileName = String(file.file_name || 'this file')
        setImportingFileId(String(file.id))
        setImportError('')
        setImportNotice('')
        try {
            const result = await onLoadPatientFileObjectives(file.id)
            const objectives = Array.isArray(result?.objectives) ? result.objectives : []
            if (objectives.length === 0) {
                setImportError(`No ${goalTerms} were found in ${fileName}. Add them manually instead.`)
                return
            }

            const knownValues = new Set(
                profile
                    .map((entry) => String(entry?.value || '').trim().toLowerCase())
                    .filter(Boolean)
            )
            const source = `Patient file: ${fileName}`
            const additions = []
            objectives.forEach((objective) => {
                const key = String(objective).toLowerCase()
                if (knownValues.has(key)) return
                knownValues.add(key)
                additions.push({
                    ...createProfileEntry(objectiveTypeLabel, profile.length + additions.length),
                    value: objective,
                    source,
                })
            })

            if (additions.length === 0) {
                setImportNotice(`Every ${goalTerm} in ${fileName} is already listed.`)
                return
            }

            onChange([...profile, ...additions])
            setPickerOpen(false)
            const aiNote = result?.source === 'local'
                ? ' AI was unavailable, so they were read from the document itself.'
                : ''
            setImportNotice(
                `Added ${additions.length} ${additions.length === 1 ? goalTerm : goalTerms} from ${fileName}.${aiNote}`
            )
        } catch (error) {
            const message = error?.unsupported
                ? `${fileName} cannot be read as text, so no objectives could be pulled from it.`
                : error?.message || `Failed to read ${fileName}`
            setImportError([message, error?.aiError].filter(Boolean).join(' '))
        } finally {
            setImportingFileId('')
        }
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
                        Add diagnoses, {isNdisObjective ? 'NDIS objectives' : 'goals'}, or other clinical information that applies to this patient.
                    </p>
                    <div className="relative" data-clinical-profile-menu="">
                        <button
                            type="button"
                            onClick={() => setMenuOpen((current) => !current)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                            aria-expanded={menuOpen}
                            aria-haspopup="menu"
                        >
                            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                            Add information
                        </button>

                        {menuOpen && (
                            <div
                                role="menu"
                                className="absolute right-0 z-20 mt-1 w-52 rounded-lg border border-gray-200 bg-white p-1 text-left shadow-lg"
                            >
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={startFileImport}
                                    className="flex w-full items-start gap-2 rounded px-3 py-2 text-left text-xs font-medium text-gray-700 hover:bg-gray-50"
                                >
                                    <FileUp className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden="true" />
                                    <span>
                                        <span className="inline-flex items-center gap-1">
                                            <AssistantAvatar
                                                domainKey={domainKey}
                                                iconClassName="h-3.5 w-3.5"
                                                imageClassName="h-3.5 w-3.5"
                                            />
                                            <span>Add from file</span>
                                        </span>
                                        <span className="mt-0.5 block text-[10px] font-normal text-gray-500">
                                            Pull {goalTerms} from a patient file
                                        </span>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    role="menuitem"
                                    onClick={startManualAdd}
                                    className="flex w-full items-start gap-2 rounded px-3 py-2 text-left text-xs font-medium text-gray-700 hover:bg-gray-50"
                                >
                                    <Plus className="mt-0.5 h-3.5 w-3.5 shrink-0 text-gray-400" aria-hidden="true" />
                                    <span>
                                        Add manually
                                        <span className="mt-0.5 block text-[10px] font-normal text-gray-500">
                                            Enter information yourself
                                        </span>
                                    </span>
                                </button>
                            </div>
                        )}
                    </div>
                </div>

                {importNotice && (
                    <p className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                        {importNotice}
                    </p>
                )}
                {importError && (
                    <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
                        {importError}
                    </p>
                )}

                {pickerOpen && (
                    <div className="mt-3 rounded-md border border-gray-200 bg-gray-50 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <p className="text-xs font-medium text-gray-700">Add from a patient file</p>
                                <p className="mt-0.5 text-[10px] text-gray-500">
                                    {goalTerms.charAt(0).toUpperCase() + goalTerms.slice(1)} are read from the file and added as editable entries.
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setPickerOpen(false)
                                    setImportError('')
                                }}
                                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                            >
                                Cancel
                            </button>
                        </div>

                        {patientFilesLoading ? (
                            <p className="mt-3 flex items-center gap-2 text-xs text-gray-500">
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                                Loading patient files...
                            </p>
                        ) : files.length === 0 ? (
                            <p className="mt-3 rounded-md border border-dashed border-gray-300 bg-white px-3 py-4 text-center text-xs text-gray-500">
                                This patient has no uploaded files yet. Upload one from the Files tab, then come back here.
                            </p>
                        ) : (
                            <ul className="mt-3 max-h-56 space-y-1.5 overflow-y-auto">
                                {files.map((file) => {
                                    const busy = importingFileId === String(file.id)
                                    const disabled = Boolean(importingFileId)
                                    return (
                                        <li key={file.id}>
                                            <button
                                                type="button"
                                                onClick={() => importFromFile(file)}
                                                disabled={disabled}
                                                className="flex w-full items-center gap-2 rounded-md border border-gray-200 bg-white px-3 py-2 text-left text-xs text-gray-700 hover:border-gray-300 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
                                            >
                                                {busy ? (
                                                    <Loader2 className="h-4 w-4 shrink-0 animate-spin text-gray-400" aria-hidden="true" />
                                                ) : (
                                                    <FileText className="h-4 w-4 shrink-0 text-gray-400" aria-hidden="true" />
                                                )}
                                                <span className="min-w-0 flex-1">
                                                    <span className="block truncate font-medium text-gray-800">
                                                        {file.file_name || 'Untitled file'}
                                                    </span>
                                                    <span className="block text-[10px] text-gray-500">
                                                        {busy ? 'Reading file...' : describeFile(file)}
                                                    </span>
                                                </span>
                                            </button>
                                        </li>
                                    )
                                })}
                            </ul>
                        )}
                    </div>
                )}

                {adding && (
                    <div className="mt-3 rounded-md border border-gray-200 bg-gray-50 p-3">
                        <div className="grid grid-cols-1 gap-3 md:grid-cols-[minmax(160px,0.4fr)_minmax(0,1fr)_auto] md:items-end">
                            <label className="block">
                                <span className="text-xs font-medium text-gray-700">Information type</span>
                                <select
                                    value={activeType}
                                    onChange={(event) => setSelectedType(event.target.value)}
                                    className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                                    autoFocus
                                >
                                    {profileTypes.map((type) => (
                                        <option key={type} value={type}>{type}</option>
                                    ))}
                                    <option value="Other">Other</option>
                                </select>
                            </label>

                            {activeType === 'Other' ? (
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
                                disabled={activeType === 'Other' && !customType.trim()}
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

