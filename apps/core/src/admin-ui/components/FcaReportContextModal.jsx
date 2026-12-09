/**
 * Per-report prompt changes, kept out of the builder's main flow.
 *
 * Everything here applies to the report being built only: a different voice, direction for one
 * section, a word target, or extra stems. The practice defaults are edited through the settings
 * dialog instead, so a practitioner can steer one report without touching the house style.
 */
import { useState } from 'react'

import { FCA_SECTION_DEFAULTS } from '@/admin-ui/components/FcaPromptSetupModal.jsx'
import { FCA_VOICE_PROMPT_DEFAULT } from '@/lib/fcaPromptDefaults'

function sectionMinWordsFor(config) {
    const sectionMinWords = config?.sectionMinWords
    return sectionMinWords && typeof sectionMinWords === 'object' && !Array.isArray(sectionMinWords) ? sectionMinWords : {}
}

export default function FcaReportContextModal({ context, practiceConfig, onMutate, onClose }) {
    const reportContext = context && typeof context === 'object' && !Array.isArray(context) ? context : {}
    const [sectionId, setSectionId] = useState(FCA_SECTION_DEFAULTS[0].id)
    const [stemDraft, setStemDraft] = useState('')

    const practiceVoice = String(practiceConfig?.systemPromptTemplate || '').trim() || FCA_VOICE_PROMPT_DEFAULT
    const practiceTargets = sectionMinWordsFor(practiceConfig)
    const sectionNotes = reportContext.sectionNotes && typeof reportContext.sectionNotes === 'object' ? reportContext.sectionNotes : {}
    const sectionTargets = reportContext.sectionMinWords && typeof reportContext.sectionMinWords === 'object' ? reportContext.sectionMinWords : {}
    const extraStems = reportContext.extraStems && typeof reportContext.extraStems === 'object' ? reportContext.extraStems : {}
    const stemsForSection = Array.isArray(extraStems[sectionId]) ? extraStems[sectionId] : []
    const practiceTocDefault = practiceConfig?.includeTableOfContentsByDefault !== false
    const includeTableOfContents = typeof reportContext.includeTableOfContents === 'boolean'
        ? reportContext.includeTableOfContents
        : practiceTocDefault

    function addStem() {
        const text = stemDraft.trim()
        if (!text) return
        onMutate((draft) => {
            const current = Array.isArray(draft.extraStems[sectionId]) ? draft.extraStems[sectionId] : []
            draft.extraStems[sectionId] = [...current, { text }]
        })
        setStemDraft('')
    }

    function removeStem(index) {
        onMutate((draft) => {
            const current = Array.isArray(draft.extraStems[sectionId]) ? draft.extraStems[sectionId] : []
            draft.extraStems[sectionId] = current.filter((_stem, position) => position !== index)
        })
    }

    return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
            <div className="flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-lg border border-gray-200 bg-white shadow-xl">
                <div className="flex shrink-0 items-start justify-between gap-3 border-b border-gray-200 px-5 py-3">
                    <div>
                        <h3 className="text-base font-semibold text-gray-900">Prompt for this report</h3>
                        <p className="mt-0.5 text-sm text-gray-600">
                            These apply to this report only. The practice defaults stay as they are.
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                    >
                        Close
                    </button>
                </div>

                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-xs text-gray-700">
                    <div className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2">
                        <p className="font-medium text-gray-900">Word output</p>
                        <label className="mt-1 flex items-start gap-2 text-[11px] text-gray-700">
                            <input
                                type="checkbox"
                                checked={includeTableOfContents}
                                onChange={(event) => onMutate((draft) => {
                                    draft.includeTableOfContents = event.target.checked
                                })}
                                className="mt-0.5 h-4 w-4 rounded border-gray-300"
                            />
                            <span>
                                Include a table of contents
                                <span className="block text-gray-500">
                                    Practice default: {practiceTocDefault ? 'included' : 'not included'}. Word maintains
                                    the heading list and page numbers from its document fields.
                                </span>
                            </span>
                        </label>
                    </div>

                    <div className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2">
                        <p className="font-medium text-gray-900">Voice</p>
                        <label className="mt-1 inline-flex items-center gap-2 text-[11px] text-gray-700">
                            <input
                                type="checkbox"
                                checked={Boolean(reportContext.voiceOverride)}
                                onChange={(event) => onMutate((draft) => {
                                    draft.voiceOverride = event.target.checked ? practiceVoice : ''
                                })}
                            />
                            Use a different voice for this report
                        </label>
                        {reportContext.voiceOverride ? (
                            <textarea
                                rows={4}
                                value={String(reportContext.voiceOverride)}
                                onChange={(event) => onMutate((draft) => {
                                    draft.voiceOverride = event.target.value
                                })}
                                className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1 text-xs"
                            />
                        ) : (
                            <details className="mt-1">
                                <summary className="cursor-pointer text-[11px] text-gray-600">Read the practice voice</summary>
                                <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap text-[11px] text-gray-700">{practiceVoice}</pre>
                            </details>
                        )}
                    </div>

                    <div className="rounded-md border border-gray-200 bg-gray-50 px-3 py-2">
                        <label className="block">
                            <span className="font-medium text-gray-900">Section</span>
                            <select
                                value={sectionId}
                                onChange={(event) => setSectionId(event.target.value)}
                                className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1 text-xs"
                            >
                                {FCA_SECTION_DEFAULTS.map((section) => (
                                    <option key={section.id} value={section.id}>{section.title}</option>
                                ))}
                            </select>
                        </label>

                        <label className="mt-2 block">
                            <span className="text-[11px] font-medium text-gray-700">Direction for this section</span>
                            <textarea
                                rows={2}
                                value={String(sectionNotes[sectionId] || '')}
                                onChange={(event) => {
                                    const value = event.target.value
                                    onMutate((draft) => {
                                        draft.sectionNotes[sectionId] = value
                                    })
                                }}
                                placeholder="e.g. lead with the FIM total, or note that the carer disputes the recorded hours"
                                className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1 text-xs"
                            />
                        </label>

                        <div className="mt-2 grid gap-2 sm:grid-cols-2">
                            <label className="block">
                                <span className="text-[11px] font-medium text-gray-700">Words for this report</span>
                                <input
                                    type="number"
                                    min="1"
                                    value={String(sectionTargets[sectionId] ?? '')}
                                    onChange={(event) => {
                                        const value = event.target.value
                                        onMutate((draft) => {
                                            const parsed = Number.parseInt(value, 10)
                                            if (!value || !Number.isFinite(parsed) || parsed <= 0) {
                                                delete draft.sectionMinWords[sectionId]
                                            } else {
                                                draft.sectionMinWords[sectionId] = parsed
                                            }
                                        })
                                    }}
                                    placeholder={String(practiceTargets[sectionId] || 'Practice target')}
                                    className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1 text-xs"
                                />
                                <span className="mt-0.5 block text-[11px] text-gray-500">Blank uses the practice&rsquo;s target.</span>
                            </label>

                            <div className="block">
                                <span className="text-[11px] font-medium text-gray-700">Extra stems</span>
                                {stemsForSection.length > 0 && (
                                    <ul className="mt-1 space-y-1">
                                        {stemsForSection.map((stem, index) => (
                                            <li key={`${sectionId}-extra-${index}`} className="flex items-start gap-2 rounded border border-gray-200 bg-white px-2 py-1">
                                                <span className="min-w-0 flex-1 text-[11px] text-gray-700">{String(stem?.text || '')}</span>
                                                <button
                                                    type="button"
                                                    onClick={() => removeStem(index)}
                                                    className="shrink-0 text-[11px] font-medium text-rose-700 hover:underline"
                                                >
                                                    Remove
                                                </button>
                                            </li>
                                        ))}
                                    </ul>
                                )}
                                <div className="mt-1 flex items-center gap-1">
                                    <input
                                        type="text"
                                        value={stemDraft}
                                        onChange={(event) => setStemDraft(event.target.value)}
                                        onKeyDown={(event) => {
                                            if (event.key !== 'Enter') return
                                            event.preventDefault()
                                            addStem()
                                        }}
                                        placeholder="Add a stem"
                                        className="w-full rounded-md border border-gray-300 px-2 py-1 text-xs"
                                    />
                                    <button
                                        type="button"
                                        onClick={addStem}
                                        disabled={!stemDraft.trim()}
                                        className="shrink-0 rounded-md border border-gray-300 bg-white px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                                    >
                                        Add
                                    </button>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <div className="flex shrink-0 items-center justify-between gap-2 border-t border-gray-200 px-5 py-3">
                    <button
                        type="button"
                        onClick={() => onMutate((draft) => {
                            draft.voiceOverride = ''
                            draft.sectionNotes = {}
                            draft.sectionMinWords = {}
                            draft.extraStems = {}
                            draft.includeTableOfContents = undefined
                        })}
                        className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                    >
                        Clear report changes
                    </button>
                    <button
                        type="button"
                        onClick={onClose}
                        className="rounded-md bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-800"
                    >
                        Done
                    </button>
                </div>
            </div>
        </div>
    )
}
