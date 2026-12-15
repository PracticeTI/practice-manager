'use client'

import { useEffect, useState } from 'react'
import { X } from 'lucide-react'

function truncateQuote(value, maxLength = 72) {
    const normalized = String(value || '').replace(/\s+/g, ' ').trim()
    if (normalized.length <= maxLength) return normalized
    return `${normalized.slice(0, maxLength - 1).trimEnd()}…`
}

function positiveInteger(value) {
    if (value === null || value === undefined || value === '') return null
    const parsed = Math.floor(Number(value))
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function stringList(value) {
    if (Array.isArray(value)) return value.map((item) => String(item || '').trim()).filter(Boolean)
    const single = String(value || '').trim()
    return single ? [single] : []
}

function resolveQuoteParts(selection) {
    const anchor = selection?.selectionAnchor && typeof selection.selectionAnchor === 'object' && !Array.isArray(selection.selectionAnchor)
        ? selection.selectionAnchor
        : {}
    const quote = String(selection?.selectionText || anchor.quote || anchor.exact || '')
    const headingPath = stringList(anchor.headingPath)
    const sections = stringList(anchor.sections)
    const conflicts = stringList(anchor.conflicts)

    return {
        quote,
        prefix: String(anchor.prefix || ''),
        suffix: String(anchor.suffix || ''),
        headingPath,
        sections,
        conflicts,
        note: String(anchor.note || '').trim(),
        page: positiveInteger(anchor.page),
        line: positiveInteger(anchor.line),
        sectionLabel: headingPath.length > 0 ? headingPath.join(' › ') : sections.join(', '),
    }
}

function formatTargetLabel(selection) {
    const targetType = String(selection?.targetType || '').replace(/_/g, ' ').trim()
    const targetId = String(selection?.targetId ?? '').trim()
    if (!targetType) return ''
    return targetId ? `${targetType} #${targetId}` : targetType
}

/**
 * The quoted passages attached to a feedback submission.
 *
 * The list is fetched with the feedback entry, so a click opens the saved quote and its
 * context without another round trip. Superadmins and the submitting practice both see
 * the same chips; the server decides which submissions reach each of them.
 */
export default function FeedbackSelections({ selections = [], selectionCount = 0 }) {
    const [activeIndex, setActiveIndex] = useState(null)

    const safeSelections = Array.isArray(selections)
        ? selections.filter((selection) => resolveQuoteParts(selection).quote.trim())
        : []
    const count = Math.max(Number(selectionCount) || 0, safeSelections.length)
    const activeSelection = activeIndex !== null ? safeSelections[activeIndex] || null : null

    useEffect(() => {
        if (!activeSelection) return undefined
        const handleKeyDown = (event) => {
            if (event.key !== 'Escape') return
            event.stopPropagation()
            setActiveIndex(null)
        }
        window.addEventListener('keydown', handleKeyDown)
        return () => window.removeEventListener('keydown', handleKeyDown)
    }, [activeSelection])

    if (safeSelections.length === 0) {
        if (count === 0) return null
        return (
            <p className="mt-2 text-xs text-gray-500">
                {count} quoted {count === 1 ? 'passage' : 'passages'}
            </p>
        )
    }

    const activeParts = activeSelection ? resolveQuoteParts(activeSelection) : null
    const activeTarget = activeSelection ? formatTargetLabel(activeSelection) : ''
    const detailItems = []
    if (activeTarget) detailItems.push(`Quoted from ${activeTarget}`)
    if (activeParts?.page) detailItems.push(`Page ${activeParts.page}`)
    if (activeParts?.line) detailItems.push(`Line ${activeParts.line}`)
    if (activeParts?.sectionLabel) detailItems.push(`Section: ${activeParts.sectionLabel}`)
    if (activeParts?.conflicts?.length) detailItems.push(`Conflicts: ${activeParts.conflicts.join(', ')}`)
    if (activeParts?.note) detailItems.push(`Note: ${activeParts.note}`)

    return (
        <div className="mt-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-700">
                Quoted {count === 1 ? 'passage' : 'passages'} ({count})
            </p>
            <div className="mt-1 flex flex-wrap gap-1.5">
                {safeSelections.map((selection, index) => {
                    const parts = resolveQuoteParts(selection)
                    return (
                        <button
                            key={selection.id || `${selection.position ?? index}-${index}`}
                            type="button"
                            onClick={() => setActiveIndex(index)}
                            aria-haspopup="dialog"
                            title="View quoted passage"
                            className="inline-flex max-w-full items-center rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-left text-xs font-medium text-amber-900 transition-colors hover:border-amber-300 hover:bg-amber-100"
                        >
                            <span className="truncate">“{truncateQuote(parts.quote)}”</span>
                        </button>
                    )
                })}
            </div>

            {activeSelection && activeParts ? (
                <div
                    className="fixed inset-0 z-[120] flex items-center justify-center bg-stone-950/45 p-4"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Quoted passage"
                    onClick={() => setActiveIndex(null)}
                >
                    <div
                        className="w-full max-w-2xl overflow-hidden rounded-xl border border-gray-200 bg-white shadow-2xl"
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-4 py-3">
                            <div className="min-w-0">
                                <h3 className="text-sm font-semibold text-gray-900">Quoted passage</h3>
                                <p className="mt-0.5 text-xs text-gray-500">
                                    Passage {activeIndex + 1} of {safeSelections.length}
                                </p>
                            </div>
                            <button
                                type="button"
                                autoFocus
                                onClick={() => setActiveIndex(null)}
                                aria-label="Close quoted passage"
                                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-gray-500 hover:bg-gray-100 hover:text-gray-800"
                            >
                                <X className="h-4 w-4" aria-hidden="true" />
                            </button>
                        </div>

                        <div className="max-h-[60vh] overflow-auto px-4 py-4">
                            <div className="whitespace-pre-wrap break-words rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-3 font-serif text-[15px] leading-7 text-gray-900">
                                {activeParts.prefix ? <span className="text-gray-500">{activeParts.prefix}</span> : null}
                                <mark className="rounded bg-amber-200/80 px-0.5 text-gray-950">{activeParts.quote}</mark>
                                {activeParts.suffix ? <span className="text-gray-500">{activeParts.suffix}</span> : null}
                            </div>

                            {detailItems.length > 0 ? (
                                <p className="mt-3 text-xs leading-5 text-gray-500">
                                    {detailItems.join(' · ')}
                                </p>
                            ) : null}
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    )
}
