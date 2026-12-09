/**
 * The FCA prompt setup UI: voice, per-section word targets and approved stems.
 *
 * One component for both places that edit a domain's prompt config - the report settings screen (as
 * part of its unsaved form) and the FCA builder's "Review settings" dialog (which saves immediately).
 * The builder owns no prompt UI of its own, so it stays a report tool rather than a second settings
 * screen.
 */
import { useEffect, useRef, useState } from 'react'

import { getOrCreateAdminTokenForLocalhost } from '@/lib/clientAdminAuth'
import {
    FCA_LANGUAGE_MANIFEST,
    FCA_LANGUAGE_MANIFEST_VERSION,
    normalizeFcaLanguageManifestOverride,
} from '@/lib/fcaLanguageManifest'
import { FCA_VOICE_PROMPT_DEFAULT } from '@/lib/fcaPromptDefaults'

export const NDIS_FCA_REPORT_TYPE_ID = 'ndis-functional-capacity-assessment'

export const FCA_SECTION_DEFAULTS = [
    { id: 'executive-summary', title: 'Executive Summary', defaultWords: 800 },
    { id: 'referral-purpose', title: 'Referral Context and Report Purpose', defaultWords: 330 },
    { id: 'participant-context', title: 'Participant Context and Living Situation', defaultWords: 420 },
    { id: 'medical-background', title: 'Clinical Background and Relevant History', defaultWords: 540 },
    { id: 'change-of-circumstances', title: 'Change of Circumstances Since the Last Plan Review', defaultWords: 420 },
    { id: 'falls-injury-history', title: 'Falls and Injury History', defaultWords: 420 },
    { id: 'current-functioning', title: 'Current Functional Presentation', defaultWords: 660 },
    { id: 'adl-personal-care', title: 'Personal Care and Activities of Daily Living', defaultWords: 660 },
    { id: 'domestic-community', title: 'Domestic Function and Community Participation', defaultWords: 570 },
    { id: 'overnight-sleep', title: 'Sleep, Overnight Needs and Wellbeing', defaultWords: 390 },
    { id: 'assistive-technology', title: 'Assistive Technology and Environmental Supports', defaultWords: 420 },
    { id: 'risk-safeguarding', title: 'Risk Profile and Safeguarding Considerations', defaultWords: 540 },
    { id: 'restrictive-practice', title: 'Restrictive Practice Considerations', defaultWords: 330 },
    { id: 'support-worker-training', title: 'Capability and Training Requirements for Support Workers', defaultWords: 330 },
    { id: 'standardised-assessment-summary', title: 'Assessment Findings and Clinical Interpretation', defaultWords: 420 },
    { id: 'goals-outcomes', title: 'Goals and Expected Outcomes', defaultWords: 390 },
    { id: 'alternatives-considered', title: 'Consideration of Alternatives', defaultWords: 420 },
    { id: 'recommendations-funding', title: 'Recommendations and Funding Rationale', defaultWords: 780 },
    { id: 'rationale-conclusion', title: 'Conclusion and Review Recommendations', defaultWords: 360 },
]

export function normalizeFcaPromptConfig(input) {
    const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
    const sectionMinWords = source.sectionMinWords && typeof source.sectionMinWords === 'object' && !Array.isArray(source.sectionMinWords)
        ? Object.fromEntries(Object.entries(source.sectionMinWords).map(([key, value]) => {
            const parsed = Number.parseInt(String(value || '').trim(), 10)
            return [String(key || '').trim(), Number.isFinite(parsed) && parsed > 0 ? parsed : null]
        }).filter(([, value]) => value !== null))
        : {}
    const globalMinWords = Number.parseInt(String(source.minWords || source.minimumWords || '').trim(), 10)
    const languageManifest = normalizeFcaLanguageManifestOverride(source.languageManifest)
    return {
        // Only the voice is editable. The user-message template and the mechanical rules belong to
        // the report writer, so a stored user template is dropped rather than shown as if it applied.
        systemPromptTemplate: String(source.systemPromptTemplate || '').trim() || FCA_VOICE_PROMPT_DEFAULT,
        minWords: Number.isFinite(globalMinWords) && globalMinWords > 0 ? globalMinWords : null,
        sectionMinWords: Object.keys(sectionMinWords).length > 0 ? sectionMinWords : {},
        includeTableOfContentsByDefault: source.includeTableOfContentsByDefault !== false,
        ...(languageManifest ? { languageManifest } : {}),
    }
}

function createStemId(prefix) {
    return `${prefix}-${Math.random().toString(36).slice(2, 10)}`
}

function languageManifestSections(manifest) {
    const sections = manifest?.sections
    return sections && typeof sections === 'object' && !Array.isArray(sections) ? sections : {}
}

function cloneLanguageStems(stems) {
    return (Array.isArray(stems) ? stems : []).map((stem) => ({
        id: String(stem?.id || '').trim(),
        tags: Array.isArray(stem?.tags) ? [...stem.tags] : [],
        text: String(stem?.text || ''),
    }))
}

/** Raw read/write helpers: values are only normalised when the settings are saved. */
function setLanguageManifestSection(manifest, sectionId, stems) {
    return {
        version: Number(manifest?.version) > 0 ? Number(manifest.version) : FCA_LANGUAGE_MANIFEST_VERSION,
        sections: {
            ...languageManifestSections(manifest),
            [sectionId]: Array.isArray(stems) ? stems : [],
        },
    }
}

function removeLanguageManifestSection(manifest, sectionId) {
    const sections = { ...languageManifestSections(manifest) }
    delete sections[sectionId]
    if (Object.keys(sections).length === 0) return null
    return {
        version: Number(manifest?.version) > 0 ? Number(manifest.version) : FCA_LANGUAGE_MANIFEST_VERSION,
        sections,
    }
}

const FCA_SECTION_SCOPED_TOKENS = [
    'MIN_WORDS',
    'SECTION_TITLE',
    'PATIENT_NAME',
    'EVIDENCE_LINES_OR_NO_DIRECT_EVIDENCE',
    'APPROVED_SNIPPETS_OR_NONE',
]

function findSectionScopedPromptTokens(template) {
    const source = String(template || '')
    return FCA_SECTION_SCOPED_TOKENS.filter((token) => new RegExp(`\\{\\{\\s*${token}\\s*\\}\\}`).test(source))
}

function FcaVoiceTokenWarning({ template }) {
    const tokens = findSectionScopedPromptTokens(template)
    if (tokens.length === 0) return null

    return (
        <p className="mt-1 text-[11px] text-amber-700">
            {tokens.map((token) => `{{${token}}}`).join(', ')} change{ tokens.length === 1 ? 's' : '' } per section, so the system message
            stops being identical for every call. The worker already supplies that value in the user message; remove the token here to
            keep the system message cacheable.
        </p>
    )
}

function FcaLanguageStemsSection({ section, manifest, onChange }) {
    const overriddenSections = languageManifestSections(manifest)
    const approvedStems = Array.isArray(FCA_LANGUAGE_MANIFEST.sections?.[section.id])
        ? FCA_LANGUAGE_MANIFEST.sections[section.id]
        : []
    const isOverridden = Array.isArray(overriddenSections[section.id])
    const stems = isOverridden ? overriddenSections[section.id] : approvedStems

    return (
        <div className="rounded-md border border-gray-200 bg-white p-3">
            <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-semibold uppercase tracking-wide text-gray-700">Approved language stems</p>
                <p className="text-[11px] text-gray-500">Manifest version {FCA_LANGUAGE_MANIFEST_VERSION}</p>
            </div>
            <p className="mt-1 text-xs text-gray-500">
                Optional style guidance for this section. Domain stems replace the approved stems for it; other sections keep the
                approved ones.
            </p>
            <div className="mt-2 flex items-start justify-between gap-2">
                <p className="text-[11px] text-gray-600">
                    {isOverridden ? 'Using domain stems for this section.' : 'Using the approved stems for this section.'}
                </p>
                {isOverridden ? (
                    <button
                        type="button"
                        onClick={() => onChange(removeLanguageManifestSection(manifest, section.id))}
                        className="shrink-0 rounded-md border border-gray-300 bg-white px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                    >
                        Use approved stems
                    </button>
                ) : (
                    <button
                        type="button"
                        onClick={() => onChange(setLanguageManifestSection(manifest, section.id, cloneLanguageStems(approvedStems)))}
                        className="shrink-0 rounded-md border border-gray-300 bg-white px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                    >
                        Edit domain stems
                    </button>
                )}
            </div>
            {stems.length === 0 ? (
                <p className="mt-2 text-[11px] text-gray-500">
                    {isOverridden
                        ? 'No domain stems: this section is generated without approved stem guidance.'
                        : 'No approved stems configured for this section.'}
                </p>
            ) : (
                <ul className="mt-2 space-y-2">
                    {stems.map((stem, stemIndex) => (
                        <li key={String(stem?.id || `${section.id}-stem-${stemIndex + 1}`)} className="rounded border border-gray-200 bg-gray-50 px-2.5 py-2">
                            {isOverridden ? (
                                <>
                                    <textarea
                                        value={String(stem?.text || '')}
                                        rows={2}
                                        onChange={(event) => {
                                            const nextStems = stems.map((item, index) => (
                                                index === stemIndex ? { ...item, text: event.target.value } : item
                                            ))
                                            onChange(setLanguageManifestSection(manifest, section.id, nextStems))
                                        }}
                                        className="w-full rounded-md border border-gray-300 px-2 py-1 text-xs"
                                    />
                                    <div className="mt-1 flex items-center gap-2">
                                        <input
                                            type="text"
                                            value={Array.isArray(stem?.tags) ? stem.tags.join(', ') : String(stem?.tags || '')}
                                            onChange={(event) => {
                                                const nextStems = stems.map((item, index) => (
                                                    index === stemIndex ? { ...item, tags: event.target.value } : item
                                                ))
                                                onChange(setLanguageManifestSection(manifest, section.id, nextStems))
                                            }}
                                            placeholder="tags (comma-separated)"
                                            className="w-full rounded-md border border-gray-300 px-2 py-1 text-[11px]"
                                        />
                                        <button
                                            type="button"
                                            onClick={() => onChange(setLanguageManifestSection(
                                                manifest,
                                                section.id,
                                                stems.filter((_item, index) => index !== stemIndex)
                                            ))}
                                            className="shrink-0 rounded-md border border-gray-300 bg-white px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                                        >
                                            Remove
                                        </button>
                                    </div>
                                </>
                            ) : (
                                <>
                                    <p className="text-xs text-gray-800">{String(stem?.text || '')}</p>
                                    <p className="mt-1 text-[11px] text-gray-500">
                                        Tags: {Array.isArray(stem?.tags) && stem.tags.length > 0 ? stem.tags.join(', ') : 'none'}
                                    </p>
                                </>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {isOverridden && (
                <button
                    type="button"
                    onClick={() => onChange(setLanguageManifestSection(manifest, section.id, [
                        ...stems,
                        { id: createStemId(`${section.id}-stem`), tags: [], text: '' },
                    ]))}
                    className="mt-2 rounded-md border border-gray-300 bg-white px-2 py-1 text-[11px] font-medium text-gray-700 hover:bg-gray-50"
                >
                    Add stem
                </button>
            )}
        </div>
    )
}

const FCA_PROMPT_VOICE_ID = '__voice__'

function FcaPromptRailItem({ label, active, chips = [], onSelect }) {
    return (
        <button
            type="button"
            onClick={onSelect}
            aria-current={active ? 'true' : undefined}
            className={`flex w-full items-start gap-1.5 rounded-md px-2 py-1.5 text-left text-xs ${
                active ? 'bg-white font-medium text-gray-900 shadow-sm ring-1 ring-gray-200' : 'text-gray-600 hover:bg-white/70 hover:text-gray-900'
            }`}
        >
            <span className="min-w-0 flex-1 truncate leading-4" title={label}>{label}</span>
            {chips.map((chip) => (
                <span key={chip} className="shrink-0 rounded bg-teal-50 px-1 py-0.5 text-[10px] font-medium text-teal-700">{chip}</span>
            ))}
        </button>
    )
}

function FcaPromptMessagePreview({ summary, message, loading, error }) {
    return (
        <div className="mt-3">
            {loading && <p className="text-xs text-gray-500">Building preview...</p>}
            {error && <p className="text-xs text-rose-700">{error}</p>}
            {!loading && !error && message && (
                <details className="rounded-md border border-gray-200 bg-white px-3 py-2">
                    <summary className="cursor-pointer text-xs font-medium text-gray-800">{summary}</summary>
                    <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap text-[11px] text-gray-700">{message}</pre>
                </details>
            )}
        </div>
    )
}

/**
 * The whole FCA prompt setup in one panel.
 *
 * One navigator rather than a tab strip plus a section list: the rail is Voice (domain-level) followed
 * by every section, and the pane shows whatever that entry owns. Two of the three old tabs were the
 * same 19-row section list, and the section dimension does not apply to Voice at all.
 */
export function FcaPromptSetupModal({ promptConfig: rawPromptConfig, domainLabel, subtitle, saving, onUpdatePromptConfig, onSaveAndClose, onCancel }) {
    const promptConfig = rawPromptConfig && typeof rawPromptConfig === 'object' && !Array.isArray(rawPromptConfig)
        ? rawPromptConfig
        : {}
    const sectionMinWords = promptConfig.sectionMinWords && typeof promptConfig.sectionMinWords === 'object' && !Array.isArray(promptConfig.sectionMinWords)
        ? promptConfig.sectionMinWords
        : {}
    const manifest = promptConfig.languageManifest || null
    const overriddenSections = languageManifestSections(manifest)
    const voiceValue = String(promptConfig.systemPromptTemplate || '')
    const voiceIsCustom = Boolean(voiceValue.trim()) && voiceValue.trim() !== FCA_VOICE_PROMPT_DEFAULT

    const [selectedId, setSelectedId] = useState(FCA_PROMPT_VOICE_ID)
    const [previewStyle, setPreviewStyle] = useState('standard')
    const [previewNonce, setPreviewNonce] = useState(0)
    const [preview, setPreview] = useState({ loading: false, error: '', system: '', user: '', sectionTitle: '', minWords: 0 })

    const promptConfigRef = useRef(promptConfig)
    useEffect(() => {
        promptConfigRef.current = promptConfig
    })

    const isVoice = selectedId === FCA_PROMPT_VOICE_ID
    const section = isVoice
        ? null
        : FCA_SECTION_DEFAULTS.find((item) => item.id === selectedId) || FCA_SECTION_DEFAULTS[0]

    function resetPromptConfig() {
        onUpdatePromptConfig(normalizeFcaPromptConfig({}))
    }

    function updatePromptConfig(patch) {
        onUpdatePromptConfig({ ...promptConfig, ...patch })
    }

    function applyLanguageManifest(nextManifest) {
        const next = { ...promptConfig }
        if (nextManifest) next.languageManifest = nextManifest
        else delete next.languageManifest
        onUpdatePromptConfig(next)
    }

    const previewSectionId = section?.id || FCA_SECTION_DEFAULTS[0].id

    useEffect(() => {
        let cancelled = false

        async function loadPromptPreview() {
            setPreview((prev) => ({ ...prev, loading: true, error: '' }))
            try {
                const token = await getOrCreateAdminTokenForLocalhost()
                if (!token) throw new Error('Missing admin session token')

                const response = await fetch('/api/settings/reports/fca-prompt-preview', {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        Authorization: `Bearer ${token}`,
                    },
                    body: JSON.stringify({
                        domain: domainLabel,
                        promptConfig: promptConfigRef.current,
                        sectionId: previewSectionId,
                        reportStyle: previewStyle,
                    }),
                })
                const data = await response.json().catch(() => ({}))
                if (!response.ok) {
                    throw new Error(data?.error || 'Failed to build the prompt preview')
                }
                if (cancelled) return

                setPreview({
                    loading: false,
                    error: '',
                    system: String(data?.preview?.system || ''),
                    user: String(data?.preview?.user || ''),
                    sectionTitle: String(data?.preview?.sectionTitle || ''),
                    minWords: Number(data?.preview?.minWords) || 0,
                })
            } catch (error) {
                if (cancelled) return
                setPreview({
                    loading: false,
                    error: error?.message || 'Failed to build the prompt preview',
                    system: '',
                    user: '',
                    sectionTitle: '',
                    minWords: 0,
                })
            }
        }

        loadPromptPreview()
        return () => {
            cancelled = true
        }
    }, [domainLabel, previewNonce, previewSectionId, previewStyle])

    const previewControls = (
        <div className="flex flex-wrap items-end gap-2">
            <label className="block">
                <span className="text-xs font-medium text-gray-700">Preview style</span>
                <select
                    value={previewStyle}
                    onChange={(event) => setPreviewStyle(event.target.value)}
                    className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5 text-xs"
                >
                    <option value="standard">Standard</option>
                    <option value="extended">Extended</option>
                </select>
            </label>
            <button
                type="button"
                onClick={() => setPreviewNonce((value) => value + 1)}
                className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
            >
                Refresh preview
            </button>
        </div>
    )

    return (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
            <div className="flex h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-lg border border-gray-200 bg-white shadow-xl">
                <div className="flex shrink-0 items-center justify-between gap-3 border-b border-gray-200 px-5 py-3">
                    <div>
                        <h3 className="text-base font-semibold text-gray-900">NDIS FCA Prompt Setup</h3>
                        <p className="mt-0.5 text-sm text-gray-600">
                            Voice, section word targets, approved stems and Word output for {subtitle || 'this report type'}.
                        </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                        {onCancel && (
                            <button
                                type="button"
                                onClick={onCancel}
                                disabled={saving}
                                className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                                Close
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={resetPromptConfig}
                            className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                        >
                            Reset all
                        </button>
                        <button
                            type="button"
                            onClick={onSaveAndClose}
                            disabled={saving}
                            className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                            {saving ? 'Saving...' : 'Save & Close'}
                        </button>
                    </div>
                </div>

                <div className="flex min-h-0 flex-1">
                    <nav className="w-60 shrink-0 overflow-y-auto border-r border-gray-200 bg-gray-50 p-2">
                        <FcaPromptRailItem
                            label="Voice"
                            active={isVoice}
                            chips={voiceIsCustom ? ['custom'] : []}
                            onSelect={() => setSelectedId(FCA_PROMPT_VOICE_ID)}
                        />
                        <p className="mt-3 px-2 pb-1 text-[10px] font-semibold uppercase tracking-wide text-gray-500">Sections</p>
                        <div className="space-y-0.5">
                            {FCA_SECTION_DEFAULTS.map((item) => {
                                const target = Number.parseInt(String(sectionMinWords[item.id] ?? ''), 10)
                                const chips = []
                                if (Number.isFinite(target) && target > 0) chips.push(`${target}w`)
                                if (Array.isArray(overriddenSections[item.id])) chips.push('stems')
                                return (
                                    <FcaPromptRailItem
                                        key={item.id}
                                        label={item.title}
                                        active={section?.id === item.id}
                                        chips={chips}
                                        onSelect={() => setSelectedId(item.id)}
                                    />
                                )
                            })}
                        </div>
                    </nav>

                    <div className="min-w-0 flex-1 overflow-y-auto p-5">
                        {isVoice ? (
                            <>
                                <label className="block">
                                    <span className="text-xs font-medium text-gray-700">Voice and register</span>
                                    <textarea
                                        value={voiceValue}
                                        onChange={(event) => updatePromptConfig({ systemPromptTemplate: event.target.value })}
                                        className="mt-1 min-h-40 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                        placeholder="How this practice writes: voice, register and house style."
                                    />
                                </label>
                                <p className="mt-1 text-xs text-gray-500">
                                    The only prompt text a domain owns. Length, markdown shape, table placement, attribution and page
                                    layout are written by the report writer once, so a saved prompt cannot contradict them.
                                </p>
                                <FcaVoiceTokenWarning template={voiceValue} />

                                <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2">
                                    <p className="text-[11px] font-semibold uppercase tracking-wide text-amber-800">Prompt guardrails</p>
                                    <ul className="mt-1 space-y-1 text-[11px] text-amber-900">
                                        <li>• Do not copy approved stems verbatim.</li>
                                        <li>• Do not reuse generic template phrases such as “The purpose of this assessment”.</li>
                                        <li>• Prefer fresh, section-specific wording based on the supplied evidence.</li>
                                    </ul>
                                    <p className="mt-1 text-[11px] text-amber-900">They apply to every section.</p>
                                </div>

                                <label className="mt-4 block max-w-xs">
                                    <span className="text-xs font-medium text-gray-700">Minimum words override</span>
                                    <input
                                        type="number"
                                        min="1"
                                        value={String(promptConfig.minWords ?? '')}
                                        onChange={(event) => {
                                            const nextValue = event.target.value
                                            const parsed = Number.parseInt(nextValue, 10)
                                            updatePromptConfig({
                                                minWords: nextValue === '' ? null : (Number.isFinite(parsed) && parsed > 0 ? parsed : null),
                                            })
                                        }}
                                        className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                        placeholder="Leave blank to use section defaults"
                                    />
                                    <span className="mt-1 block text-[11px] text-gray-500">
                                        Applies to any section without its own target. Per-section targets are in the rail.
                                    </span>
                                </label>

                                <div className="mt-4 rounded-md border border-gray-200 bg-gray-50 p-3">
                                    <label className="flex items-start gap-2 text-sm text-gray-800">
                                        <input
                                            type="checkbox"
                                            checked={promptConfig.includeTableOfContentsByDefault !== false}
                                            onChange={(event) => updatePromptConfig({
                                                includeTableOfContentsByDefault: event.target.checked,
                                            })}
                                            className="mt-0.5 h-4 w-4 rounded border-gray-300"
                                        />
                                        <span>
                                            <span className="font-medium">Include a table of contents by default</span>
                                            <span className="mt-0.5 block text-[11px] text-gray-500">
                                                Word updates its heading list and page numbers automatically when the document opens.
                                                A practitioner can override this for one report in the FCA Builder.
                                            </span>
                                        </span>
                                    </label>
                                </div>

                                <div className="mt-5 border-t border-gray-200 pt-4">
                                    {previewControls}
                                    <p className="mt-2 text-[11px] text-gray-500">
                                        The system message follows this voice block and the report style only, so it is the same for
                                        every section - which is what keeps it cacheable. Each section&apos;s user message is shown in its
                                        own pane.
                                    </p>
                                    <FcaPromptMessagePreview
                                        summary="System message - same for every section"
                                        message={preview.system}
                                        loading={preview.loading}
                                        error={preview.error}
                                    />
                                </div>
                            </>
                        ) : (
                            <>
                                <h4 className="text-sm font-semibold text-gray-900">{section.title}</h4>
                                <p className="mt-1 text-xs text-gray-500">
                                    Built-in target {section.defaultWords} words
                                    {preview.loading ? '' : `, ${preview.minWords || section.defaultWords} with the ${previewStyle} style`}.
                                </p>

                                <label className="mt-3 block max-w-xs">
                                    <span className="text-xs font-medium text-gray-700">Word target override</span>
                                    <input
                                        type="number"
                                        min="1"
                                        value={String(sectionMinWords[section.id] ?? '')}
                                        onChange={(event) => {
                                            const nextValue = event.target.value
                                            const parsed = Number.parseInt(nextValue, 10)
                                            const next = { ...sectionMinWords }
                                            if (nextValue === '') {
                                                delete next[section.id]
                                            } else {
                                                next[section.id] = Number.isFinite(parsed) && parsed > 0 ? parsed : null
                                            }
                                            updatePromptConfig({ sectionMinWords: next })
                                        }}
                                        className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                        placeholder={String(section.defaultWords)}
                                    />
                                    <span className="mt-1 block text-[11px] text-gray-500">
                                        Blank keeps the style&apos;s target. An override still scales with the report style.
                                    </span>
                                </label>

                                <div className="mt-4">
                                    <FcaLanguageStemsSection
                                        section={section}
                                        manifest={manifest}
                                        onChange={applyLanguageManifest}
                                    />
                                </div>

                                <div className="mt-5 border-t border-gray-200 pt-4">
                                    {previewControls}
                                    <FcaPromptMessagePreview
                                        summary={`User message - ${preview.sectionTitle || section.title}${preview.minWords ? `, about ${preview.minWords} words` : ''}`}
                                        message={preview.user}
                                        loading={preview.loading}
                                        error={preview.error}
                                    />
                                </div>
                            </>
                        )}
                    </div>
                </div>
            </div>
        </div>
    )
}


function readStoredReportSettings(payload) {
    const settings = payload?.settings && typeof payload.settings === 'object' ? payload.settings : null
    const reportTypes = Array.isArray(settings?.reportTypes) ? settings.reportTypes : []
    const fcaType = reportTypes.find((item) => String(item?.id || '').trim() === NDIS_FCA_REPORT_TYPE_ID) || null
    return { settings, reportTypes, fcaType }
}

/**
 * The prompt setup for one domain, saving straight to its report settings.
 *
 * Used from the FCA builder so a practitioner can review (and fix) the practice's prompt without
 * leaving the report: it opens over the builder, saves with the same settings API the settings screen
 * uses, and closes back to the builder.
 */
export function FcaPromptSettingsDialog({ domain, onClose, onSaved }) {
    const [loaded, setLoaded] = useState(null)
    const [promptConfig, setPromptConfig] = useState(null)
    const [state, setState] = useState({ loading: true, error: '', saving: false, notice: '' })

    useEffect(() => {
        let cancelled = false

        async function load() {
            try {
                const token = await getOrCreateAdminTokenForLocalhost()
                if (!token) throw new Error('Missing admin session token')

                const response = await fetch(`/api/settings/reports?domain=${encodeURIComponent(domain)}`, {
                    headers: { Authorization: `Bearer ${token}` },
                })
                const data = await response.json().catch(() => ({}))
                if (!response.ok) throw new Error(data?.error || 'Failed to load report settings')
                if (cancelled) return

                const stored = readStoredReportSettings(data)
                if (!stored.fcaType) throw new Error('This practice has no NDIS FCA report type to edit')

                setLoaded(stored)
                setPromptConfig(normalizeFcaPromptConfig(stored.fcaType?.config?.fcaPromptConfig))
                setState({ loading: false, error: '', saving: false, notice: '' })
            } catch (error) {
                if (cancelled) return
                setState({ loading: false, error: error?.message || 'Failed to load report settings', saving: false, notice: '' })
            }
        }

        load()
        return () => {
            cancelled = true
        }
    }, [domain])

    async function save() {
        if (!loaded?.settings) return
        setState((prev) => ({ ...prev, saving: true, error: '', notice: '' }))
        try {
            const token = await getOrCreateAdminTokenForLocalhost()
            if (!token) throw new Error('Missing admin session token')

            const nextReportTypes = loaded.reportTypes.map((item) => (
                String(item?.id || '').trim() === NDIS_FCA_REPORT_TYPE_ID
                    ? { ...item, config: { ...(item.config && typeof item.config === 'object' ? item.config : {}), fcaPromptConfig: promptConfig } }
                    : item
            ))

            const response = await fetch('/api/settings/reports', {
                method: 'PATCH',
                headers: {
                    'Content-Type': 'application/json',
                    Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                    domain,
                    settings: {
                        ...loaded.settings,
                        reportTypes: nextReportTypes,
                        // The response masks the stored key, so never round-trip it: the sentinel keeps it.
                        config: { ...(loaded.settings.config || {}), aimlApiKey: '__UNCHANGED__' },
                    },
                }),
            })
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data?.error || 'Failed to save the prompt setup')

            setState({ loading: false, error: '', saving: false, notice: '' })
            if (typeof onSaved === 'function') await onSaved()
            if (typeof onClose === 'function') onClose()
        } catch (error) {
            setState({ loading: false, error: error?.message || 'Failed to save the prompt setup', saving: false, notice: '' })
        }
    }

    if (state.loading) {
        return (
            <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
                <p className="rounded-lg bg-white px-4 py-3 text-sm text-gray-700 shadow-xl">Loading this practice&rsquo;s prompt...</p>
            </div>
        )
    }

    if (state.error && !promptConfig) {
        return (
            <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
                <div className="rounded-lg bg-white p-4 shadow-xl">
                    <p className="text-sm text-rose-700">{state.error}</p>
                    <button type="button" onClick={onClose} className="mt-3 rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50">
                        Close
                    </button>
                </div>
            </div>
        )
    }

    return (
        <>
            <FcaPromptSetupModal
                promptConfig={promptConfig}
                domainLabel={domain}
                subtitle="this practice"
                saving={state.saving}
                onUpdatePromptConfig={setPromptConfig}
                onSaveAndClose={save}
                onCancel={onClose}
            />
            {state.error && (
                <div className="fixed bottom-6 left-1/2 z-[70] -translate-x-1/2 rounded-md bg-rose-600 px-3 py-2 text-xs font-medium text-white shadow-lg">
                    {state.error}
                </div>
            )}
        </>
    )
}
