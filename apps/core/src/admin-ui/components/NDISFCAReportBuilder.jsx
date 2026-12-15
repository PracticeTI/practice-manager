'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { joinNoteText } from '@/lib/notes'
import { estimateReportPages, reportAppendixWordCounts } from '@/lib/reportPageMetrics'
import { getOrCreateAdminTokenForLocalhost } from '@/lib/clientAdminAuth'
import {
    buildAttachmentRows,
    formatAttachmentDate,
    formatFileSize,
    isRecordingAttachment,
    isTextExtractable,
    normalizeAttachmentFiles,
    parseAttachmentContext,
    serializeAttachmentContext,
    toAttachmentEntry,
} from '@/lib/fcaAttachments'
import { FCA_USER_PROMPT_TEMPLATE_DEFAULT, FCA_VOICE_PROMPT_DEFAULT } from '@/lib/fcaPromptDefaults'
import { buildFcaFrontPagesPreviewMarkdown, formatAppointmentHistoryLines, formatAustralianDate, resolveFcaCoverDefaults } from '@/lib/fcaReportTemplate'
import { buildReportBranding } from '@/lib/reportBranding'
import { markdownToReportHtml } from '@/lib/reportMarkdownHtml'
import A4PagedReport from '@/components/A4PagedReport'
import AustralianDateInput from '@/components/AustralianDateInput'
import { FcaPromptSettingsDialog } from '@/admin-ui/components/FcaPromptSetupModal.jsx'
import FcaReportContextModal from '@/admin-ui/components/FcaReportContextModal.jsx'
import { buildFcaQueueSummary } from './fcaQueueSummary.js'
import { WORKER_DEFINITIONS } from '@/lib/aiWorkers'
import AssessmentMarkdownPreview from '@/admin-ui/components/AssessmentMarkdownPreview'
import {
    buildFcaReferenceSourceMetadata,
    FCA_REFERENCE_DOCUMENTS,
    FCA_REFERENCE_INCLUSION_NOTE,
    NDIS_FCA_FUNCTIONAL_AREAS,
} from '@/lib/fcaReferenceDocuments'
import {
    buildConcernPrefill,
    concernSuggestionKey,
    extractConcernLabels,
    extractConcernsFromAnalysisPayload,
    mergeConcernSuggestions,
    pendingConcernSuggestions,
} from './fcaConcernSuggestions.js'
import {
    extractAddressedInterventionsFromAnalysisPayload,
    extractInterventionRecommendationsFromAnalysisPayload,
    interventionSuggestionKey,
    mergeInterventionSuggestions,
    pendingInterventionSuggestions,
} from './fcaInterventionSuggestions.js'
import { extractIntakeGoals, padGoalsForEditing } from './fcaIntakeGoals.js'
import { autoLinkAssessmentSheets, draftTimestamp } from './fcaAssessmentSheets.js'
import {
    buildParticipantIdentityBlock,
    buildParticipantSources,
    isParticipantSourceIncluded,
    normalizeParticipantSourceSelection,
    participantSourcesForStep,
    resolveParticipantSourceText,
    resolveStoredParticipantPronouns,
    setParticipantSourceIncluded,
} from './fcaParticipantSources.js'
import ParticipantSourcesPanel from './ParticipantSourcesPanel.jsx'
import { DEFAULT_DOMAIN_MODE } from '@/lib/domainMode'
import {
    buildTranscriptRows,
    findTranscriptsMissingEvidence,
    normalizeTranscriptSelection,
    setTranscriptIncluded,
    setTranscriptSummaryOverride,
    setTranscriptsIncluded,
} from '@/lib/fcaTranscriptSelection'

// How long the builder waits for FCA transcript summaries before letting the report queue anyway.
// The worker defers the job until the summaries exist, so this is a courtesy wait, not a gate.
const QUEUE_SUMMARY_WAIT_SECONDS = 90
const SUMMARY_POLL_INTERVAL_MS = 5000
/** The cover plus the report-details page: the pages that carry the participant's details. */
const FRONT_PAGES_PREVIEW_COUNT = 2
const NDIS_FCA_REPORT_TYPE_ID = 'ndis-functional-capacity-assessment'

const STEPS = [
    { id: 'intro', label: 'Start', title: 'NDIS Functional Capacity Assessment Builder' },
    { id: 'participant', label: 'Participant Info', title: 'Participant Details' },
    { id: 'background', label: 'Background', title: 'Background & History' },
    { id: 'concerns', label: 'Current Concerns', title: 'Current Functional Concerns' },
    { id: 'diagnosis', label: 'Diagnosis', title: 'Diagnosis Information' },
    { id: 'interventions', label: 'Interventions', title: 'Interventions & Supports' },
    { id: 'goals', label: 'Goals', title: 'Goals & Objectives' },
    { id: 'current-facts', label: 'Current Facts', title: 'Current Facts & Request' },
    { id: 'assessments', label: 'Assessments', title: 'Standardised Assessments' },
    { id: 'attachments', label: 'Files', title: 'Attachments & Supporting Documents' },
    { id: 'transcripts', label: 'Transcripts', title: 'Transcripts & Summaries' },
    { id: 'review', label: 'Review', title: 'Review & Queue Your Report' },
]

// The standardised assessments a report can quote. The drafts are transcript summaries in these
// styles, written by the matching drafter agent; the builder can also link or upload a score sheet
// from the participant's files.
const ASSESSMENT_INSTRUMENTS = [
    { key: 'whodas', instrument: 'WHODAS 2.0', summaryStyle: 'whodas-draft', workerKey: 'whodasBuilder', hint: 'WHO Disability Assessment Schedule' },
    { key: 'cans', instrument: 'CANS', summaryStyle: 'cans-draft', workerKey: 'cansBuilder', hint: 'Care and Needs Scale' },
    { key: 'fim', instrument: 'FIM', summaryStyle: 'fim-draft', workerKey: 'fimBuilder', hint: 'Functional Independence Measure' },
]

/**
 * The agent that writes an instrument's draft, named the way the practice sees it on the patient
 * card, so a linked sheet says where it came from rather than only which instrument it is.
 */
function assessmentDraftAuthor(item) {
    const worker = WORKER_DEFINITIONS.find((entry) => entry.key === item?.workerKey)
    return worker?.label || `${item?.instrument || 'Assessment'} draft`
}

const ASSESSMENT_SHEET_MAX_CHARS = 8000

/** When a draft was written, to the minute: a participant can have several drafts from one day. */
function describeAssessmentDraftTime(draft) {
    const created = draft?.createdAt || draft?.updatedAt
    if (!created) return ''
    const date = new Date(created)
    if (Number.isNaN(date.getTime())) return ''
    return `${date.toLocaleDateString()}, ${date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
}

/** The opening of a draft, so drafts written the same day can be told apart. */
function describeAssessmentDraftGist(draft, max = 90) {
    // Drafts open with a participant detail table, which says nothing about the draft's content, so
    // table rows, table dividers and headings are skipped before taking the first text.
    const text = String(draft?.summaryText || '')
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('|') && !line.startsWith('#') && !/^[-:|\s]+$/.test(line))
        .join(' ')
        .replace(/[*_`>]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    if (!text) return ''
    return text.length > max ? `${text.slice(0, max)}…` : text
}

const COMMON_CONCERNS = [
    'Mobility limitations',
    'Communication difficulties',
    'Cognitive impairment',
    'Self-care support needed',
    'Home access barriers',
    'Community participation',
    'Seizure management',
    'Pain management',
    'Fatigue/energy limitations',
    'Swallowing/eating support',
]

const COMMON_INTERVENTIONS = [
    'Physiotherapy',
    'Occupational therapy',
    'Speech pathology',
    'Home modifications',
    'Assistive technology',
    'Personal care support',
    'Mobility equipment rental/purchase',
    'Community access support',
    'Psychosocial support',
    'Pain management strategies',
]

const COMMON_GOALS = [
    'Improve safe and efficient mobility within home and community settings',
    'Increase independence with personal care and daily routines',
    'Build endurance for sustained participation in valued activities',
    'Improve confidence and consistency with community access',
    'Reduce reliance on informal supports through targeted capacity building',
]

// The background and diagnosis summaries open at about six rows instead of sixteen, then grow with
// what the record already supplies, up to a height that still leaves the page readable.
const SUMMARY_FIELD_MIN_HEIGHT_PX = 144
const SUMMARY_FIELD_MAX_HEIGHT_PX = 360

function SummaryTextarea({ value, onChange, placeholder }) {
    const textareaRef = useRef(null)

    useEffect(() => {
        const element = textareaRef.current
        if (!element) return
        element.style.height = 'auto'
        const nextHeight = Math.min(
            Math.max(element.scrollHeight, SUMMARY_FIELD_MIN_HEIGHT_PX),
            SUMMARY_FIELD_MAX_HEIGHT_PX
        )
        element.style.height = `${nextHeight}px`
        element.style.overflowY = element.scrollHeight > SUMMARY_FIELD_MAX_HEIGHT_PX ? 'auto' : 'hidden'
    }, [value])

    return (
        <textarea
            ref={textareaRef}
            value={value}
            onChange={onChange}
            rows={6}
            placeholder={placeholder}
            className="w-full px-4 py-3 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent font-mono text-sm resize-none"
        />
    )
}

const DEFAULT_FORM_DATA = {
    participantName: '',
    ndisNumber: '',
    dateOfBirth: '',
    address: '',
    planNominee: '',
    planManager: '',
    // Stored participant answers that the earlier steps now surface (see fcaParticipantSources.js).
    // The identity fields above are never model input; these carry the NDIS context facts.
    fundingSource: '',
    supportCoordinator: '',
    interpreterRequired: '',
    accidentDate: '',
    referrerRelationship: '',
    // Per-source include/exclude and clinician rewrites for the stored participant data, mirroring
    // `transcriptSelection`. Identity sources are excluded from the model by sensitivity, not here.
    participantSources: { excludedIds: [], overrides: {} },
    backgroundSummary: '',
    concerns: ['', '', ''],
    diagnosisSummary: '',
    // Report-details (page 2) fields collected on the Current Facts step.
    secondaryDisability: '',
    currentNdisPlan: '',
    supportRequested: '',
    informalSupport: '',
    planManagement: '',
    interventions: ['', '', ''],
    currentInterventions: ['', '', ''],
    recommendedInterventions: ['', '', ''],
    goals: ['', '', ''],
    participantPronouns: '',
    currentSupportSchedule: '',
    currentHospitalStatus: '',
    feedingAssistance: '',
    homeModificationStatus: '',
    communicationStatus: '',
    equipmentStatus: '',
    transferAssistance: '',
    bedAndPositioning: '',
    fallsHistory: '',
    fundingRequests: [{ support: '', currentSchedule: '', requestedSchedule: '', rationale: '' }],
    assessmentStatuses: {},
    assessorName: '',
    assessorCredentials: '',
    signatureDate: '',
    // Why the report is being requested. Appears on the cover; pre-filled from the practice's
    // report settings and editable for this report run.
    reportPurpose: '',
    // Report shape, chosen on the review step: how long the worker writes each section.
    reportStyle: 'standard',
    transcriptSummaryReview: '',
    // Transcripts step: which stored transcripts feed the report, and any clinician rewrites of their
    // FCA summaries. Read back by the worker as the transcript evidence selection.
    transcriptSelection: { excludedIds: [], summaryOverrides: {} },
    // Attachments step reference files: the attached patient files plus the text read out
    // of them, which is handed to the worker as report context.
    attachmentFiles: [],
    attachmentContext: '',
}

// Report styles, mirroring the worker (two/src/lib/jobs/fcaReportGeneration.js). The review step's
// length estimate is computed from the same targets the worker writes each section to.
const FCA_REPORT_STYLES = [
    {
        id: 'standard',
        label: 'Standard',
        bodyWordMultiplier: 1,
        summaryMinWords: 800,
        description: 'The usual assessment length, for a routine plan review. Boxes are reserved for the support request and the closing clinical opinion.',
    },
    {
        id: 'extended',
        label: 'Extended',
        bodyWordMultiplier: 2.3,
        summaryMinWords: 1000,
        description: 'Expanded evidence and funding rationale for complex or contested plans, with section summaries and key findings boxed.',
    },
]

const FCA_SECTION_PROMPT_PLAN = [
    // Leads every report, in both styles, for the NDIA planner who may read only this section.
    {
        id: 'executive-summary',
        title: 'Executive Summary',
        minWords: 800,
        role: 'executive-summary',
        subheadings: [
            'Assessed level of need',
            'The central clinical finding',
            'Consequences to date',
            'Carer sustainability',
            'The alternative',
        ],
    },
    { id: 'referral-purpose', title: 'Referral Context and Report Purpose', minWords: 330 },
    {
        id: 'participant-context',
        title: 'Participant Context and Living Situation',
        minWords: 450,
        subheadings: ['Living arrangements and informal supports', 'Current funded support and carer context'],
    },
    { id: 'medical-background', title: 'Clinical Background and Relevant History', minWords: 480 },
    {
        id: 'change-of-circumstances',
        title: 'Change of Circumstances Since the Last Plan Review',
        minWords: 420,
        subheadings: ['What has changed', 'Functional consequences of the change'],
    },
    {
        id: 'falls-injury-history',
        title: 'Falls and Injury History',
        minWords: 420,
        subheadings: ['Recorded falls and injuries', 'Pattern and contributing factors'],
    },
    {
        id: 'current-functioning',
        title: 'Current Functional Presentation',
        minWords: 480,
        subheadings: ['Mobility and transfers', 'Communication and cognition', 'Learning, self-management and social interaction'],
    },
    {
        id: 'adl-personal-care',
        title: 'Personal Care and Activities of Daily Living',
        minWords: 480,
        subheadings: ['Personal care', 'Continence and toileting', 'Eating, swallowing and medication'],
    },
    {
        id: 'domestic-community',
        title: 'Domestic Function and Community Participation',
        minWords: 450,
        subheadings: ['Domestic activities', 'Community access and participation'],
    },
    {
        id: 'overnight-sleep',
        title: 'Sleep, Overnight Needs and Wellbeing',
        minWords: 390,
        subheadings: ['Overnight support needs', 'Sleep and its functional consequences'],
    },
    {
        id: 'assistive-technology',
        title: 'Assistive Technology and Environmental Supports',
        minWords: 420,
        subheadings: ['Current equipment and its effectiveness', 'Home modifications and environmental supports'],
    },
    {
        id: 'risk-safeguarding',
        title: 'Risk Profile and Safeguarding Considerations',
        minWords: 480,
        subheadings: ['Specific risks and incidents', 'Supervision needs and limits of equipment', 'Informal support sustainability'],
    },
    {
        id: 'restrictive-practice',
        title: 'Restrictive Practice Considerations',
        minWords: 330,
        subheadings: ['Current arrangements', 'Characterisation and recommendations'],
    },
    {
        id: 'support-worker-training',
        title: 'Capability and Training Requirements for Support Workers',
        minWords: 330,
        subheadings: ['Reported incidents', 'Implications for support'],
    },
    {
        id: 'standardised-assessment-summary',
        title: 'Assessment Findings and Clinical Interpretation',
        minWords: 420,
        subheadings: ['Standardised measures', 'Clinical interpretation and evidence limitations'],
    },
    { id: 'goals-outcomes', title: 'Goals and Expected Outcomes', minWords: 390 },
    {
        id: 'alternatives-considered',
        title: 'Consideration of Alternatives',
        minWords: 420,
        subheadings: ['The medical position', 'Residential care considered'],
    },
    {
        id: 'recommendations-funding',
        title: 'Recommendations and Funding Rationale',
        minWords: 480,
        subheadings: ['Requested support and hours', 'Assistive technology and home modifications', 'Therapeutic supports and review'],
    },
    { id: 'rationale-conclusion', title: 'Conclusion and Review Recommendations', minWords: 360 },
]

function resolveFcaReportStyle(value) {
    const normalized = String(value || '').trim().toLowerCase()
    return FCA_REPORT_STYLES.find((style) => style.id === normalized) || FCA_REPORT_STYLES[0]
}

/**
 * Section targets for the chosen style. The executive summary keeps its own target rather than
 * scaling with the body: it is written to be read on its own in one sitting.
 */
function buildFcaSectionPlan(styleValue) {
    const style = resolveFcaReportStyle(styleValue)
    return FCA_SECTION_PROMPT_PLAN.map((section) => ({
        ...section,
        minWords: section.role === 'executive-summary'
            ? style.summaryMinWords
            : Math.round((Number(section.minWords) * style.bodyWordMultiplier) / 10) * 10,
    }))
}

/** Approximate finished length for the chosen style, shown on the review step. */
function estimateFcaReportLength(styleValue, estimateOptions = {}) {
    const sectionPlan = buildFcaSectionPlan(styleValue)
    const words = sectionPlan.reduce((total, section) => total + section.minWords, 0)
    return { words, pages: estimateReportPages({ sectionPlan, ...estimateOptions }) }
}

// Mirrors the worker's transport (two/src/lib/jobs/chatModelRequest.js): OpenAI-compatible vendors
// ride the chat-completions adapter, Claude speaks the Messages API, and Gemini has no adapter.
const FCA_WORKER_PROVIDER_LABELS = {
    openai: 'OpenAI',
    claude: 'Claude',
    anthropic: 'Claude',
    openrouter: 'OpenRouter',
    deepseek: 'DeepSeek',
}

function resolveFcaPromptMode(options) {
    const source = options && typeof options === 'object' && !Array.isArray(options) ? options : {}
    const provider = String(source.provider || source.aiProvider || '').trim().toLowerCase()
    const adapter = provider || 'openai'
    const adapterLabel = FCA_WORKER_PROVIDER_LABELS[adapter] || ''
    const hasInlineApiKey = Boolean(String(source.apiKey || '').trim())
    const hasExplicitAvailabilityFlag = Object.prototype.hasOwnProperty.call(source, 'hasApiKey')
    const hasApiKey = source.hasApiKey === true || hasInlineApiKey

    if (!hasExplicitAvailabilityFlag && !hasInlineApiKey) {
        return {
            mode: 'worker-env-resolved',
            reason: 'Frontend queue context does not include API key state. Worker resolves the provider API key from server environment at run time.',
        }
    }

    if (!hasApiKey) {
        return {
            mode: 'heuristic-only',
            reason: `No API key configured for the ${adapterLabel || adapter} adapter.`,
        }
    }

    if (adapterLabel) {
        return {
            mode: `${adapter === 'anthropic' ? 'claude' : adapter}-with-heuristic-fallback`,
            reason: `${adapterLabel} adapter enabled; each FCA section is attempted with prompts, then falls back to heuristic generation on error.`,
        }
    }

    return {
        mode: 'heuristic-only',
        reason: `Unsupported provider "${provider}" for FCA adapter; worker falls back to heuristic generation.`,
    }
}

function normalizeArrayField(value, fallback) {
    if (!Array.isArray(value)) return [...fallback]
    const normalized = value.map((item) => String(item || ''))
    return normalized.length > 0 ? normalized : [...fallback]
}

// Fills an interventions/supports field with every identified suggestion (no arbitrary cap on
// count) unless the clinician has already typed something into it, in which case their draft wins.
function buildInterventionPrefill(prevArray, suggestions) {
    const existing = Array.isArray(prevArray) ? prevArray : []
    const hasTypedValue = existing.some((item) => String(item || '').trim() !== '')
    if (hasTypedValue) return existing
    return suggestions.length > 0 ? [...suggestions] : existing
}

function buildInterventionsField(source) {
    const normalizedPrimary = normalizeArrayField(source?.interventions, [])
        .map((item) => String(item || '').trim())
        .filter(Boolean)

    const normalizedLegacy = [
        ...normalizeArrayField(source?.currentInterventions, []),
        ...normalizeArrayField(source?.recommendedInterventions, []),
    ]
        .map((item) => String(item || '').trim())
        .filter(Boolean)

    const uniqueInterventions = [...new Set((normalizedPrimary.length > 0 ? normalizedPrimary : normalizedLegacy))]
    const editable = uniqueInterventions.length > 0 ? uniqueInterventions : []

    while (editable.length < 3) {
        editable.push('')
    }

    return editable
}

function safeObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function normalizeAddressText(value) {
    if (!value) return ''

    if (typeof value === 'string') {
        return String(value || '').trim()
    }

    if (typeof value !== 'object' || Array.isArray(value)) {
        return ''
    }

    const parts = [
        value.addressLine1 || value.line1 || value.street,
        value.city || value.suburb || value.town,
        value.state || value.region,
        value.postalCode || value.postcode || value.zip,
        value.country,
    ]
        .map((part) => String(part || '').trim())
        .filter(Boolean)

    if (parts.length === 0) return ''
    return parts.join(', ')
}

function extractParticipantFormData(patient) {
    const source = safeObject(patient)
    const metadata = safeObject(source.metadata)
    const answers = safeObject(metadata.sploseAnswers)
    const labels = safeObject(metadata.sploseLabelledAnswers)

    const participantName = String(
        source.patient_name
        || metadata.patientName
        || labels['Full name']
        || answers.patient_full_name
        || labels['Patient full name']
        || ''
    ).trim()

    const ndisNumber = String(
        metadata.ndisNumber
        || metadata.ndis_number
        || labels['NDIS number']
        || answers.claim_or_reference_number
        || answers.ndis_number
        || ''
    ).trim()

    const dateOfBirth = String(
        metadata.dateOfBirth
        || metadata.date_of_birth
        || labels['Date of birth']
        || answers.date_of_birth
        || ''
    ).trim()

    const address = String(
        normalizeAddressText(metadata.address || labels['Address'] || answers.address || answers.addressLine1)
    ).trim()

    const planNominee = String(
        metadata.planNominee
        || metadata.plan_nominee
        || labels['Plan Nominee']
        || answers.plan_nominee
        || ''
    ).trim()

    const planManager = String(
        metadata.planManager
        || metadata.plan_manager
        || labels['Plan Manager']
        || answers.plan_manager
        || ''
    ).trim()

    return {
        participantName,
        ndisNumber,
        dateOfBirth,
        address,
        planNominee,
        planManager,
    }
}

function buildInitialFormData(patientName, initialFormData) {
    const source = initialFormData && typeof initialFormData === 'object' && !Array.isArray(initialFormData)
        ? initialFormData
        : {}
    const linkedAssessmentStatuses = Object.fromEntries(
        (Array.isArray(source.assessmentSheets) ? source.assessmentSheets : [])
            .filter((sheet) => sheet?.instrument && String(sheet?.content || '').trim())
            .map((sheet) => [sheet.instrument, 'completed'])
    )

    return {
        ...DEFAULT_FORM_DATA,
        ...source,
        participantName: String(source.participantName || patientName || '').trim(),
        concerns: normalizeArrayField(source.concerns, DEFAULT_FORM_DATA.concerns),
        interventions: buildInterventionsField(source),
        currentInterventions: normalizeArrayField(source.currentInterventions, DEFAULT_FORM_DATA.currentInterventions),
        recommendedInterventions: normalizeArrayField(source.recommendedInterventions, DEFAULT_FORM_DATA.recommendedInterventions),
        goals: normalizeArrayField(source.goals, DEFAULT_FORM_DATA.goals),
        participantSources: normalizeParticipantSourceSelection(source.participantSources),
        transcriptSelection: normalizeTranscriptSelection(source.transcriptSelection),
        attachmentFiles: normalizeAttachmentFiles(source.attachmentFiles),
        attachmentContext: String(source.attachmentContext || ''),
        fundingRequests: Array.isArray(source.fundingRequests) && source.fundingRequests.length > 0
            ? source.fundingRequests.map((request) => ({
                support: String(request?.support || ''),
                currentSchedule: String(request?.currentSchedule || ''),
                requestedSchedule: String(request?.requestedSchedule || ''),
                rationale: String(request?.rationale || ''),
            }))
            : DEFAULT_FORM_DATA.fundingRequests,
        assessmentStatuses: source.assessmentStatuses && typeof source.assessmentStatuses === 'object'
            ? { ...linkedAssessmentStatuses, ...source.assessmentStatuses }
            : linkedAssessmentStatuses,
        appointmentHistory: String(source.appointmentHistory || ''),
    }
}

function formatAppointmentHistory(appointments) {
    if (!Array.isArray(appointments) || appointments.length === 0) return ''

    const lines = appointments
        .slice(0, 200)
        .map((appointment) => {
            const start = String(appointment?.starts_at || '').trim()
            if (!start) return ''

            const end = String(appointment?.ends_at || '').trim()
            const time = end ? `${start} to ${end}` : start
            const notes = String(appointment?.notes || '')
                .replace(/\s+/g, ' ')
                .trim()
                .slice(0, 1000)
            const details = [
                appointment?.service,
                appointment?.practitioner && `practitioner: ${appointment.practitioner}`,
                appointment?.location && `location: ${appointment.location}`,
                appointment?.progress_note_status && `progress note: ${appointment.progress_note_status}`,
                notes,
            ]
                .map((value) => String(value || '').trim())
                .filter(Boolean)

            return `- ${time}${details.length > 0 ? ` | ${details.join(' | ')}` : ''}`
        })
        .filter(Boolean)

    return lines.length > 0
        ? `Appointment history (dates are recorded in ISO format):\n${lines.join('\n')}`
        : ''
}

function generateMarkdownReport(data) {
    const doc = data || {}
    const dateStr = new Date().toLocaleDateString('en-AU', { year: 'numeric', month: 'long', day: 'numeric' })

    let md = `# Occupational Therapy Functional Capacity Assessment\n\n`
    md += `**Date:** ${dateStr}\n\n`

    // Participant Info
    if (doc.participantName) {
        md += `## Participant Information\n\n`
        md += `**Name:** ${doc.participantName}\n`
        if (doc.ndisNumber) md += `**NDIS Number:** ${doc.ndisNumber}\n`
        if (doc.dateOfBirth) md += `**Date of Birth:** ${formatAustralianDate(doc.dateOfBirth)}\n`
        if (doc.address) md += `**Address:** ${doc.address}\n`
        if (doc.planNominee) md += `**Plan Nominee:** ${doc.planNominee}\n`
        if (doc.planManager) md += `**Plan Manager:** ${doc.planManager}\n`
        md += `\n`
    }

    // Background
    if (doc.backgroundSummary) {
        md += `## Background\n\n`
        md += `${doc.backgroundSummary}\n\n`
    }

    // Current Concerns
    if (doc.concerns && doc.concerns.length > 0) {
        md += `## Current Concerns\n\n`
        for (const concern of doc.concerns) {
            if (concern.trim()) md += `- ${concern}\n`
        }
        md += `\n`
    }

    // Diagnosis
    if (doc.diagnosisSummary) {
        md += `## Diagnosis\n\n`
        md += `${doc.diagnosisSummary}\n\n`
    }

    // Interventions & Supports: the FCA Analyst and clinical notes both identify these as either
    // already addressed (currentInterventions) or newly recommended (recommendedInterventions).
    // Older drafts only ever populated the combined `interventions` field; treat that as
    // "Recommended" so nothing is silently dropped from a pre-existing draft.
    const addressedInterventions = normalizeArrayField(doc.currentInterventions, [])
        .map((item) => String(item || '').trim())
        .filter(Boolean)
    const recommendedInterventionsList = [...new Set([
        ...normalizeArrayField(doc.recommendedInterventions, [])
            .map((item) => String(item || '').trim())
            .filter(Boolean),
        ...(addressedInterventions.length === 0
            ? normalizeArrayField(doc.interventions, [])
                .map((item) => String(item || '').trim())
                .filter(Boolean)
            : []),
    ])]

    if (addressedInterventions.length > 0 || recommendedInterventionsList.length > 0) {
        md += `## Interventions & Supports\n\n`
        if (addressedInterventions.length > 0) {
            md += `### Addressed\n\n`
            for (const intervention of addressedInterventions) {
                md += `- ${intervention}\n`
            }
            md += `\n`
        }
        if (recommendedInterventionsList.length > 0) {
            md += `### Recommended\n\n`
            for (const intervention of recommendedInterventionsList) {
                md += `- ${intervention}\n`
            }
            md += `\n`
        }
    }

    // Goals
    if (doc.goals && doc.goals.length > 0) {
        md += `## Goals and Objectives\n\n`
        for (const goal of doc.goals) {
            if (goal.trim()) md += `- ${goal}\n`
        }
        md += `\n`
    }

    // The clinician's steering notes are deliberately not written into the draft. They are prompt
    // guidance for the worker, not report copy; they stay on the builder form data, which the draft's
    // source metadata stores, so reopening the builder restores them.

    // Reference files attached at the Attachments step. Only the file names are written into the
    // draft - the extracted text is context for the worker, not report copy.
    const attachmentFiles = normalizeAttachmentFiles(doc.attachmentFiles)
    if (attachmentFiles.length > 0) {
        md += `## Reference Files\n\n`
        for (const file of attachmentFiles) {
            md += `- ${file.fileName}${file.mimeType ? ` (${file.mimeType})` : ''}\n`
        }
        md += `\n`
    }

    // Linked score sheets are reproduced unedited at the end, the same way the worker's appendix
    // renders them: they are the source record for the measures, not report copy to paraphrase.
    const assessmentSheets = Array.isArray(doc.assessmentSheets) ? doc.assessmentSheets.filter((sheet) => sheet?.instrument && sheet?.content) : []
    assessmentSheets.forEach((sheet, index) => {
        md += `## Appendix ${String.fromCharCode(65 + index)}. ${sheet.instrument} score sheet\n\n`
        if (sheet.source) md += `Source: ${sheet.source}\n\n`
        md += `${String(sheet.content).trim()}\n\n`
    })

    return md
}

function extractNotesData(notes) {
    if (!notes) return {}

    function normalizeWhitespace(value) {
        return String(value || '')
            .replace(/\r\n/g, '\n')
            .replace(/[ \t]+/g, ' ')
            .replace(/\n{3,}/g, '\n\n')
            .trim()
    }

    function clipSection(value, max = 2500) {
        const normalized = normalizeWhitespace(value)
        if (!normalized) return ''
        return normalized.length > max ? `${normalized.slice(0, max)}...` : normalized
    }

    function getSectionText(source, headingPattern, stopPatterns = []) {
        const text = String(source || '')
        if (!text) return ''

        const headingRegex = new RegExp(`(?:^|\\n)(?:\\d+(?:\\.\\d+)?\\)\\s*)?${headingPattern}\\s*:?\\s*`, 'im')
        const headingMatch = text.match(headingRegex)
        if (!headingMatch || typeof headingMatch.index !== 'number') return ''

        const start = headingMatch.index + headingMatch[0].length
        const remainder = text.slice(start)
        let end = remainder.length

        for (const stopPattern of stopPatterns) {
            const stopRegex = new RegExp(`(?:^|\\n)(?:\\d+(?:\\.\\d+)?\\)\\s*)?${stopPattern}\\s*:?\\s*`, 'im')
            const stopMatch = remainder.match(stopRegex)
            if (!stopMatch || typeof stopMatch.index !== 'number') continue
            end = Math.min(end, stopMatch.index)
        }

        return remainder.slice(0, end).trim()
    }

    function extractBulletItems(source) {
        const text = String(source || '')
        if (!text) return []

        const bullets = []
        const lines = text.split('\n')
        for (const line of lines) {
            const match = line.match(/^\s*(?:[-*•]|\d+[.)])\s+(.+)$/)
            if (!match) continue
            const item = normalizeWhitespace(match[1])
            if (!item) continue
            bullets.push(item)
        }
        return bullets
    }

    function pickInterventionLabel(rawItem) {
        const item = String(rawItem || '')
        const interventionPatterns = [
            { pattern: /physiotherapy|physio/i, intervention: 'Physiotherapy' },
            { pattern: /occupational therapy|\bot\b/i, intervention: 'Occupational therapy' },
            { pattern: /speech pathology|speech|slp|swallowing/i, intervention: 'Speech pathology' },
            { pattern: /home modification|ramp|rail|grab|bathroom|threshold/i, intervention: 'Home modifications' },
            { pattern: /assistive technology|ict|technology|keyboard|mouse|equipment/i, intervention: 'Assistive technology' },
            { pattern: /personal care|care support|carer|caregiver|support worker/i, intervention: 'Personal care support' },
            { pattern: /mobility|walker|wheelchair|device|aid/i, intervention: 'Mobility equipment rental/purchase' },
            { pattern: /transport|community access|community participation/i, intervention: 'Community access support' },
            { pattern: /psychosocial|counseling|counselling|mental|psychology|adjustment/i, intervention: 'Psychosocial support' },
            { pattern: /pain.*management|pain.*strategy/i, intervention: 'Pain management strategies' },
        ]

        for (const { pattern, intervention } of interventionPatterns) {
            if (pattern.test(item)) return intervention
        }

        return ''
    }

    const notesLower = notes.toLowerCase()
    const extracted = {
        concerns: [],
        interventions: [],
        currentInterventions: [],
        recommendedInterventions: [],
        diagnosis: '',
        backgroundSummary: ''
    }

    // Extract concerns from notes. The catalog lives in fcaConcernSuggestions.js so this pass and
    // the FCA Analyst pass cannot drift apart.
    extracted.concerns.push(...extractConcernLabels(notesLower))

    // Extract interventions from whole notes (keyword pass)
    const interventionPatterns = [
        { pattern: /physiotherapy|physio/i, intervention: 'Physiotherapy' },
        { pattern: /occupational therapy|ot\b/i, intervention: 'Occupational therapy' },
        { pattern: /speech pathology|speech|slp|swallowing/i, intervention: 'Speech pathology' },
        { pattern: /home modification|ramp|rail|grab|bathroom/i, intervention: 'Home modifications' },
        { pattern: /assistive technology|ict|technology|keyboard|mouse|software/i, intervention: 'Assistive technology' },
        { pattern: /personal care|care support|carer|caregiver/i, intervention: 'Personal care support' },
        { pattern: /mobility|walker|equipment|wheelchair|device|aid/i, intervention: 'Mobility equipment rental/purchase' },
        { pattern: /transport|community access|community participation support/i, intervention: 'Community access support' },
        { pattern: /psychosocial|counseling|mental|psychology|adjustment/i, intervention: 'Psychosocial support' },
        { pattern: /pain.*management|pain.*strategy/i, intervention: 'Pain management strategies' },
    ]

    for (const { pattern, intervention } of interventionPatterns) {
        if (pattern.test(notesLower) && !extracted.interventions.includes(intervention)) {
            extracted.interventions.push(intervention)
        }
    }

    // Extract diagnosis information (legacy and modern heading styles)
    const diagnosisSection = getSectionText(
        notes,
        '(?:diagnosis(?: information)?|medical and clinical background|clinical background)',
        [
            'current functional presentation',
            'current functioning',
            'functional capacity',
            'personal care',
            'domestic function',
            'community access',
            'recommendations',
            'ndis goal',
            'goal alignment',
        ]
    )
    if (diagnosisSection) {
        extracted.diagnosis = clipSection(diagnosisSection, 1500)
    }

    // Extract background and history information
    const backgroundSection = getSectionText(
        notes,
        '(?:background|history|participant profile and living context|referral context and purpose)',
        [
            'medical and clinical background',
            'clinical background',
            'diagnosis',
            'current functional presentation',
            'current functioning',
            'functional capacity',
            'personal care',
        ]
    )
    if (backgroundSection) {
        extracted.backgroundSummary = clipSection(backgroundSection, 1500)
    } else {
        // Fallback: try to extract from early paragraphs if no specific section
        const lines = notes.split('\n').slice(0, 5).join('\n')
        if (lines.length > 50) {
            extracted.backgroundSummary = lines.substring(0, 1500)
        }
    }

    // Extract interventions from dedicated current/recommendation sections when available.
    const currentManagementSection = getSectionText(
        notes,
        '(?:current management|current interventions?)',
        [
            'recommended supports?',
            'recommendations?',
            'ndis goal',
            'goal alignment',
            'review frequency',
            'clinical conclusion',
        ]
    )
    const recommendationsSection = getSectionText(
        notes,
        '(?:recommendations?(?: \(.*\))?|recommended supports?|assistive technology and equipment|capacity building supports?)',
        [
            'review frequency',
            'clinical conclusion',
            'end of clinical notes',
        ]
    )

    const currentCandidates = extractBulletItems(currentManagementSection)
    const recommendedCandidates = extractBulletItems(recommendationsSection)

    const currentMapped = [...new Set(currentCandidates.map(pickInterventionLabel).filter(Boolean))]
    const recommendedMapped = [...new Set(recommendedCandidates.map(pickInterventionLabel).filter(Boolean))]

    // Every support the clinician actually wrote down is worth surfacing - no arbitrary cap here.
    if (currentMapped.length > 0) {
        extracted.currentInterventions = currentMapped
    }

    if (recommendedMapped.length > 0) {
        extracted.recommendedInterventions = recommendedMapped
    }

    if (extracted.currentInterventions.length > 0 || extracted.recommendedInterventions.length > 0) {
        const combined = [...extracted.currentInterventions, ...extracted.recommendedInterventions]
        extracted.interventions = [...new Set(combined)]
    }

    return extracted
}

const AUTO_RESIZE_SUGGESTION_LIMIT = 6

// Step 1 preview of the official NDIS material the report is framed against. The same document is
// compiled into the worker's prompt as reference guidance (two/src/lib/jobs/fcaReferenceGuidance.js),
// so the card is also where the clinician learns what the model is being told.
function FcaReferenceCard() {
    const documents = FCA_REFERENCE_DOCUMENTS
    const [isExpanded, setIsExpanded] = useState(false)

    if (documents.length === 0) return null

    return (
        <div className="space-y-3">
            <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-gray-900">Reference material</span>
                <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-indigo-700">
                    Included in the AI context
                </span>
            </div>

            {documents.map((doc) => (
                <div
                    key={doc.id}
                    className="overflow-hidden rounded-xl border border-sky-200 bg-white shadow-sm"
                >
                    <div className="flex items-start gap-4 border-b border-sky-200 bg-sky-100 px-6 py-5">
                        <div className="flex h-11 w-11 flex-none items-center justify-center rounded-lg bg-white text-lg font-bold text-sky-700 shadow-sm ring-1 ring-sky-100">
                            NDIS
                        </div>
                        <div className="min-w-0 flex-1">
                            <p className="text-[11px] font-semibold uppercase tracking-wide text-sky-700">
                                {doc.publisherShort} official guidance
                            </p>
                            <h3 className="mt-1 text-base font-semibold text-gray-900">{doc.title}</h3>
                            <p className="mt-1 text-xs text-gray-600">
                                {doc.publisher} · Page current as of {doc.pageCurrentAsOf}
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={() => setIsExpanded((expanded) => !expanded)}
                        aria-expanded={isExpanded}
                        aria-label={isExpanded ? 'Collapse reference material details' : 'Expand reference material details'}
                        className="flex w-full items-center justify-center border-b border-sky-100 bg-white py-2 text-sky-600 transition-colors hover:bg-sky-50 focus:outline-none focus:ring-2 focus:ring-inset focus:ring-sky-500"
                    >
                        <svg
                            viewBox="0 0 20 20"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            className={`h-5 w-5 transition-transform ${isExpanded ? 'rotate-180' : ''}`}
                            aria-hidden="true"
                        >
                            <path d="m5 7.5 5 5 5-5" />
                        </svg>
                    </button>

                    {isExpanded && <div className="px-6 py-5">
                        <p className="text-sm text-gray-700">{doc.summary}</p>

                        <ul className="mt-4 space-y-2">
                            {doc.keyPoints.map((point) => (
                                <li key={point} className="flex gap-2 text-sm text-gray-700">
                                    <span aria-hidden="true" className="mt-0.5 text-sky-600">•</span>
                                    <span>{point}</span>
                                </li>
                            ))}
                        </ul>

                        <div className="mt-5 rounded-lg border border-sky-100 bg-sky-50/60 px-4 py-3">
                            <p className="text-xs font-semibold uppercase tracking-wide text-sky-800">
                                The NDIA splits functional capacity into six areas
                            </p>
                            <div className="mt-2 flex flex-wrap gap-2">
                                {NDIS_FCA_FUNCTIONAL_AREAS.map((area) => (
                                    <span
                                        key={area}
                                        className="rounded-full bg-white px-3 py-1 text-xs font-medium text-sky-800 ring-1 ring-sky-200"
                                    >
                                        {area}
                                    </span>
                                ))}
                            </div>
                        </div>

                        <div className="mt-5 flex flex-wrap items-center gap-3">
                            <a
                                href={doc.url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-2 rounded-md bg-sky-600 px-4 py-2 text-sm font-medium text-white shadow-sm transition-colors hover:bg-sky-700"
                            >
                                Read it on ndis.gov.au
                                <span aria-hidden="true">↗</span>
                            </a>
                            {doc.pdfUrl && (
                                <a
                                    href={doc.pdfUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex items-center gap-2 rounded-md border border-sky-200 bg-white px-4 py-2 text-sm font-medium text-sky-700 transition-colors hover:bg-sky-50"
                                >
                                    Save the page as PDF
                                    <span aria-hidden="true">↗</span>
                                </a>
                            )}
                        </div>

                        {Array.isArray(doc.relatedLinks) && doc.relatedLinks.length > 0 && (
                            <p className="mt-4 text-xs text-gray-500">
                                Related:{' '}
                                {doc.relatedLinks.map((link, idx) => (
                                    <span key={link.url}>
                                        {idx > 0 && ' · '}
                                        <a
                                            href={link.url}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="font-medium text-sky-700 underline decoration-sky-200 hover:text-sky-900"
                                        >
                                            {link.title}
                                        </a>
                                    </span>
                                ))}
                            </p>
                        )}

                        <div className="mt-5 border-t border-sky-100 bg-gray-50 px-0 pt-3">
                            <p className="text-xs text-gray-600">{FCA_REFERENCE_INCLUSION_NOTE}</p>
                        </div>
                    </div>
                    }
                </div>
            ))}
        </div>
    )
}

// Single-line inputs clipped long goals, so each goal row is a textarea that
// grows to fit its content while keeping the previous datalist-style suggestions.
function AutoResizeTextarea({ value, onChange, suggestions = [], placeholder, className = '' }) {
    const textareaRef = useRef(null)
    const [showSuggestions, setShowSuggestions] = useState(false)

    useEffect(() => {
        const element = textareaRef.current
        if (!element) return
        element.style.height = 'auto'
        element.style.height = `${element.scrollHeight}px`
    }, [value])

    const query = String(value || '').trim().toLowerCase()
    const matches = useMemo(() => {
        if (!query) return []
        return suggestions
            .filter((item) => {
                const text = String(item || '').trim()
                return text && text.toLowerCase() !== query && text.toLowerCase().includes(query)
            })
            .slice(0, AUTO_RESIZE_SUGGESTION_LIMIT)
    }, [query, suggestions])

    const applySuggestion = (suggestion) => {
        onChange(suggestion)
        setShowSuggestions(false)
    }

    return (
        <div className="relative">
            <textarea
                ref={textareaRef}
                rows={1}
                value={value}
                onChange={(event) => onChange(event.target.value)}
                onFocus={() => setShowSuggestions(true)}
                onBlur={() => setShowSuggestions(false)}
                placeholder={placeholder}
                className={`w-full resize-none overflow-hidden px-4 py-2 leading-relaxed rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent ${className}`}
            />
            {showSuggestions && matches.length > 0 && (
                <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-auto rounded-md border border-gray-200 bg-white py-1 shadow-lg">
                    {matches.map((item) => (
                        <li key={item}>
                            <button
                                type="button"
                                onMouseDown={(event) => {
                                    event.preventDefault()
                                    applySuggestion(item)
                                }}
                                className="block w-full px-4 py-2 text-left text-sm text-gray-700 hover:bg-blue-50"
                            >
                                {item}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    )
}

// One category ("Addressed" or "Recommended") of the Interventions & Supports step. The FCA
// Analyst and clinical notes each identify suggestions per category (see
// analysisAddressedInterventionSuggestions/analysisInterventionSuggestions), so the two
// categories are rendered with the same layout but their own field, suggestions and accent color.
function InterventionCategoryEditor({
    field,
    title,
    description,
    emptyPlaceholder,
    values,
    suggestions,
    justificationMap,
    accent,
    onArrayChange,
    onAddItem,
    onRemoveItem,
    onToggleSuggestion,
    onShowJustification,
}) {
    const accentClasses = accent === 'sky'
        ? {
            bg: 'bg-sky-50', border: 'border-sky-200', text: 'text-sky-900',
            chip: 'bg-sky-100 text-sky-800 hover:bg-sky-200',
            tag: 'bg-sky-100 text-sky-800',
        }
        : {
            bg: 'bg-emerald-50', border: 'border-emerald-200', text: 'text-emerald-900',
            chip: 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200',
            tag: 'bg-emerald-100 text-emerald-800',
        }

    // Anything already listed below is no longer a suggestion, so it is not repeated as a chip.
    const pendingSuggestions = pendingInterventionSuggestions(suggestions, values)

    // Rows that still match a suggestion keep the "Suggested" tag; editing the wording drops it, so
    // the clinician can see at a glance which lines are the analyst's and which are their own.
    const suggestionKeys = new Set(suggestions.map(interventionSuggestionKey))
    const isSuggested = (intervention) => suggestionKeys.has(interventionSuggestionKey(intervention))

    const justificationFor = (intervention) => justificationMap.get(String(intervention || '').trim().toLowerCase()) || ''

    return (
        <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
            <h3 className="text-sm font-semibold text-gray-900 mb-1">{title}</h3>
            <p className="text-sm text-gray-600 mb-4">{description}</p>
            {pendingSuggestions.length > 0 && (
                <div className={`mb-4 p-3 ${accentClasses.bg} border ${accentClasses.border} rounded`}>
                    <p className={`text-xs font-medium ${accentClasses.text} mb-2`}>💡 Suggested from the FCA Analyst and clinical notes (click to add):</p>
                    <div className="flex flex-wrap gap-2">
                        {pendingSuggestions.map((intervention) => {
                            const justification = justificationFor(intervention)
                            return (
                                <div key={intervention} className="inline-flex items-center gap-1">
                                    <button
                                        type="button"
                                        onClick={() => onToggleSuggestion(field, intervention)}
                                        className={`text-xs px-2 py-1 rounded transition-colors ${accentClasses.chip}`}
                                    >
                                        {intervention}
                                    </button>
                                    {justification && (
                                        <button
                                            type="button"
                                            onClick={() => onShowJustification({ intervention, justification })}
                                            className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-gray-300 bg-white text-[11px] font-semibold text-gray-500 hover:bg-gray-100"
                                            aria-label={`Show justification for ${intervention}`}
                                        >
                                            i
                                        </button>
                                    )}
                                </div>
                            )
                        })}
                    </div>
                </div>
            )}
            <div className="space-y-3">
                {values.map((intervention, idx) => {
                    const justification = justificationFor(intervention)
                    return (
                        <div key={idx} className="flex items-center gap-2">
                            <input
                                type="text"
                                value={intervention}
                                onChange={(e) => onArrayChange(field, idx, e.target.value)}
                                title={justification || undefined}
                                className="min-w-0 flex-1 px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                placeholder={suggestions[idx] || COMMON_INTERVENTIONS[idx] || emptyPlaceholder}
                                list={`${field}-list-${idx}`}
                            />
                            {isSuggested(intervention) && (
                                <span
                                    className={`shrink-0 whitespace-nowrap rounded px-2 py-1 text-[11px] font-medium ${accentClasses.tag}`}
                                    title="Suggested by the FCA Analyst and clinical notes. Editing this wording removes the tag."
                                >
                                    Suggested
                                </span>
                            )}
                            {justification && (
                                <button
                                    type="button"
                                    onClick={() => onShowJustification({ intervention, justification })}
                                    className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-gray-300 bg-white text-[11px] font-semibold text-gray-500 hover:bg-gray-100"
                                    aria-label={`Show justification for ${intervention}`}
                                >
                                    i
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={() => onRemoveItem(field, idx)}
                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-lg leading-none text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                                aria-label={`Remove ${intervention || 'this item'}`}
                                title="Remove"
                            >
                                ×
                            </button>
                            <datalist id={`${field}-list-${idx}`}>
                                {[...new Set([...suggestions, ...COMMON_INTERVENTIONS])].map((item) => (
                                    <option key={item} value={item} />
                                ))}
                            </datalist>
                        </div>
                    )
                })}
            </div>
            <button
                type="button"
                onClick={() => onAddItem(field)}
                className="mt-4 text-sm font-medium text-blue-600 hover:text-blue-700"
            >
                + Add another
            </button>
        </div>
    )
}

function fcaPromptConfigFromReportSettings(settings) {
    const reportTypes = Array.isArray(settings?.reportTypes) ? settings.reportTypes : []
    const fcaType = reportTypes.find((item) => String(item?.id || '').trim() === NDIS_FCA_REPORT_TYPE_ID)
    return fcaType?.config?.fcaPromptConfig && typeof fcaType.config.fcaPromptConfig === 'object'
        ? fcaType.config.fcaPromptConfig
        : {}
}

/** A settings template's stored bytes as text, for the front-page preview. */
function decodeBase64Text(value) {
    const normalized = String(value || '').trim()
    if (!normalized) return ''

    const binary = atob(normalized)
    const bytes = new Uint8Array(binary.length)
    for (let index = 0; index < binary.length; index += 1) {
        bytes[index] = binary.charCodeAt(index)
    }
    return new TextDecoder().decode(bytes)
}

export default function NDISFCAReportBuilder({ patientName, patientId, initialFormData, queueContext, onSaveDraft, onSave, onClose }) {
    const [currentStep, setCurrentStep] = useState(0)
    const [loading, setLoading] = useState(!!patientId)
    const [savingDraft, setSavingDraft] = useState(false)
    const [showQueueActionsMenu, setShowQueueActionsMenu] = useState(false)
    const [showQueueContextMenu, setShowQueueContextMenu] = useState(false)
    // The practice's prompt setup, summarised on the review step. Editing it opens the settings dialog
    // rather than a second set of prompt controls inside the builder.
    const [promptSummary, setPromptSummary] = useState({ loading: false, error: '', config: null })
    // Practice report settings, read with the prompt summary. The final step uses the FCA cover
    // defaults from here and the front-page preview needs the linked template.
    const [reportSettings, setReportSettings] = useState(null)
    const [frontPagesPreview, setFrontPagesPreview] = useState(null)
    const [frontPagesPreviewLoading, setFrontPagesPreviewLoading] = useState(false)
    const [frontPagesPreviewError, setFrontPagesPreviewError] = useState('')
    // 'cover' previews only page one (Review step); 'details' previews page two (Current Facts step).
    const [frontPagesPreviewMode, setFrontPagesPreviewMode] = useState('cover')
    const coverDefaultsAppliedRef = useRef(false)
    const [showPromptSettings, setShowPromptSettings] = useState(false)
    const [showReportContextModal, setShowReportContextModal] = useState(false)
    const [patientNotes, setPatientNotes] = useState('')
    const [suggestedConcerns, setSuggestedConcerns] = useState([])
    const [suggestedInterventions, setSuggestedInterventions] = useState([])
    const [suggestedAddressedInterventions, setSuggestedAddressedInterventions] = useState([])
    const [intakeGoals, setIntakeGoals] = useState([])
    const [analysisInterventionSuggestions, setAnalysisInterventionSuggestions] = useState([])
    const [analysisAddressedInterventionSuggestions, setAnalysisAddressedInterventionSuggestions] = useState([])
    const [interventionInfoSuggestion, setInterventionInfoSuggestion] = useState(null)
    const [patientFiles, setPatientFiles] = useState([])
    const [patientFilesLoading, setPatientFilesLoading] = useState(false)
    const [assessmentDrafts, setAssessmentDrafts] = useState([])
    const [assessmentChangeFor, setAssessmentChangeFor] = useState('')
    const [assessmentStepLoadedFor, setAssessmentStepLoadedFor] = useState('')
    const [assessmentSheetsError, setAssessmentSheetsError] = useState('')
    const [assessmentSheetBusy, setAssessmentSheetBusy] = useState('')
    const [assessmentSheetPreview, setAssessmentSheetPreview] = useState(null)
    // Which drafting request is in flight, and its result, keyed by instrument so the notice
    // appears on the card it belongs to.
    const [assessmentDraftBusy, setAssessmentDraftBusy] = useState('')
    const [assessmentDraftNotices, setAssessmentDraftNotices] = useState({})
    // A queued draft arrives later, so the step re-reads the drafts while one is outstanding.
    const [assessmentDraftAwaiting, setAssessmentDraftAwaiting] = useState('')
    const assessmentDraftAwaitingRef = useRef(null)
    // Instrument whose template still needs choosing before its drafter can be asked.
    const [assessmentTemplatePrompt, setAssessmentTemplatePrompt] = useState(null)
    const [assessmentTemplateChoice, setAssessmentTemplateChoice] = useState('')
    // Which participant the file list was loaded for, so switching participant
    // inside an open builder refetches rather than showing the previous list.
    const [patientFilesLoadedFor, setPatientFilesLoadedFor] = useState('')
    const [attachmentsError, setAttachmentsError] = useState('')
    const [attachmentsNotice, setAttachmentsNotice] = useState('')
    const [attachmentBusyId, setAttachmentBusyId] = useState('')
    const [attachmentUploading, setAttachmentUploading] = useState(false)
    const [attachmentPreviewId, setAttachmentPreviewId] = useState('')

    useEffect(() => {
        if (!assessmentSheetPreview) return undefined
        const closeOnEscape = (event) => {
            if (event.key === 'Escape') setAssessmentSheetPreview(null)
        }
        window.addEventListener('keydown', closeOnEscape)
        return () => window.removeEventListener('keydown', closeOnEscape)
    }, [assessmentSheetPreview])
    const [showRecordingFiles, setShowRecordingFiles] = useState(false)
    const [transcriptSummaryError, setTranscriptSummaryError] = useState('')
    // Transcripts step: the participant's stored transcripts, the FCA-style
    // summaries prepared for them, and the readiness report driving the progress UI.
    const [transcripts, setTranscripts] = useState([])
    const [expandedTranscriptId, setExpandedTranscriptId] = useState('')
    const [transcriptSummaries, setTranscriptSummaries] = useState([])
    const [fcaReadiness, setFcaReadiness] = useState(null)
    const [transcriptStepLoadedFor, setTranscriptStepLoadedFor] = useState('')
    const [transcriptStepLoading, setTranscriptStepLoading] = useState(false)
    const [transcriptStepError, setTranscriptStepError] = useState('')
    const [preparingSummaries, setPreparingSummaries] = useState(false)
    const [prepareMessage, setPrepareMessage] = useState('')
    const [prepareTone, setPrepareTone] = useState('info')
    const [currentFactsError, setCurrentFactsError] = useState('')
    const [queuePreparation, setQueuePreparation] = useState(null)
    // `proceedWithQueue` is defined after the effects that may trigger it, so it is held in a ref
    // to keep those effects free of definition-order coupling.
    const proceedWithQueueRef = useRef(null)
    const [formData, setFormData] = useState(() => buildInitialFormData(patientName, initialFormData))
    // Every stored participant answer the builder can use, loaded with the patient record. The rows
    // carry provenance + sensitivity so the steps can show what came from the record and keep
    // identity values out of the model context.
    const [participantSourceRows, setParticipantSourceRows] = useState([])
    const hasInitialFormData = useMemo(() => {
        return Boolean(initialFormData && typeof initialFormData === 'object' && !Array.isArray(initialFormData) && Object.keys(initialFormData).length > 0)
    }, [initialFormData])

    const step = STEPS[currentStep]
    const queueDomain = useMemo(() => {
        const source = queueContext && typeof queueContext === 'object' && !Array.isArray(queueContext)
            ? queueContext
            : {}
        return String(source.domain || DEFAULT_DOMAIN_MODE).trim().toLowerCase() || DEFAULT_DOMAIN_MODE
    }, [queueContext])

    const participantSourceRowsForStep = useCallback(
        (stepNumber) => participantSourcesForStep(participantSourceRows, stepNumber),
        [participantSourceRows]
    )

    // The stored participant text that would land in a step's field right now, with the clinician's
    // rewrites applied and excluded sources left out. Used both for the prefill and to decide whether
    // unticking a source can safely clear the field it filled.
    const handleParticipantSourceToggle = useCallback((sourceId, included) => {
        setFormData((prev) => {
            const nextSelection = setParticipantSourceIncluded(prev.participantSources, sourceId, included)
            const row = participantSourceRows.find((entry) => entry.id === sourceId)
            const field = row?.field
            if (!field) return { ...prev, participantSources: nextSelection }

            // Unticking only clears the field while it still holds the untrimmed source text. Once
            // the clinician has edited the field their wording wins, so re-ticking cannot clobber it.
            const current = String(prev[field] ?? '').trim()
            const original = resolveParticipantSourceText(row, prev.participantSources).trim()
            if (included || (current && current !== original)) {
                return { ...prev, participantSources: nextSelection }
            }

            return { ...prev, participantSources: nextSelection, [field]: '' }
        })
    }, [participantSourceRows])

    // `formData.attachmentContext` is the store of truth for the attached text, so
    // the per-file text is read back out of it instead of being kept twice.
    const attachmentFiles = useMemo(
        () => normalizeAttachmentFiles(formData.attachmentFiles),
        [formData.attachmentFiles]
    )

    const attachmentTexts = useMemo(
        () => parseAttachmentContext(formData.attachmentContext),
        [formData.attachmentContext]
    )

    const attachmentRows = useMemo(
        () => buildAttachmentRows(patientFiles, formData.attachmentFiles),
        [patientFiles, formData.attachmentFiles]
    )

    // Recordings are hidden from the picker: they have no readable text, and the consultation's
    // content already reaches the report through its transcript summary. Anything already attached
    // stays listed so a recording can never sit in the report context unseen.
    const attachedFileIds = useMemo(
        () => new Set(attachmentFiles.map((file) => file.id)),
        [attachmentFiles]
    )

    // Documents the FCA Analyst already reads as evidence. Their content reaches the report through
    // the analyst's findings, so attaching them here is optional - which is the point of putting a
    // Letter of Support in the analyst's scope rather than re-attaching it to every report.
    const analystScopedFileIds = useMemo(
        () => new Set(
            (Array.isArray(patientFiles) ? patientFiles : [])
                .filter((file) => file?.analysis_evidence === true)
                .map((file) => String(file.id))
        ),
        [patientFiles]
    )

    const hiddenRecordingRows = useMemo(
        () => (showRecordingFiles
            ? []
            : attachmentRows.filter((file) => isRecordingAttachment(file) && !attachedFileIds.has(file.id))),
        [attachmentRows, attachedFileIds, showRecordingFiles]
    )

    const visibleAttachmentRows = useMemo(() => {
        if (hiddenRecordingRows.length === 0) return attachmentRows
        const hiddenIds = new Set(hiddenRecordingRows.map((file) => file.id))
        return attachmentRows.filter((file) => !hiddenIds.has(file.id))
    }, [attachmentRows, hiddenRecordingRows])

    const recordingFileCount = useMemo(
        () => attachmentRows.filter((file) => isRecordingAttachment(file)).length,
        [attachmentRows]
    )

    const attachmentTextLength = useMemo(
        () => [...attachmentTexts.values()].reduce((total, text) => total + text.length, 0),
        [attachmentTexts]
    )

    const transcriptSelection = useMemo(
        () => normalizeTranscriptSelection(formData.transcriptSelection),
        [formData.transcriptSelection]
    )

    const transcriptRows = useMemo(
        () => buildTranscriptRows({
            transcripts,
            summaries: transcriptSummaries,
            fca: fcaReadiness,
            selection: transcriptSelection,
        }),
        [transcripts, transcriptSummaries, fcaReadiness, transcriptSelection]
    )

    // Included transcripts that have neither an FCA summary nor a clinician override. The worker
    // defers report generation while this is non-empty, so the builder warns instead of queueing
    // into a silent wait.
    const missingEvidenceRows = useMemo(
        () => findTranscriptsMissingEvidence(transcriptRows),
        [transcriptRows]
    )

    const includedTranscriptCount = useMemo(
        () => transcriptRows.filter((row) => row.included).length,
        [transcriptRows]
    )

    // Summary work already underway. It can be in flight without this session asking for it (a
    // previous visit, or the queue-time defer), so it drives polling on its own.
    const summariesInFlight = useMemo(
        () => transcriptRows.some((row) => row.summaryStatus === 'queued' || row.summaryStatus === 'processing'),
        [transcriptRows]
    )

    useEffect(() => {
        const timeoutId = window.setTimeout(() => {
            coverDefaultsAppliedRef.current = false
            setFormData(buildInitialFormData(patientName, initialFormData))
            setCurrentFactsError('')
            setCurrentStep(0)
        }, 0)
        return () => window.clearTimeout(timeoutId)
    }, [patientName, initialFormData])

    // The Notes entity endpoint enforces the admin Bearer token (unlike the patient/analysis
    // reads, which answer unauthenticated), so admin-scoped calls share this helper.
    const getAttachmentRequestHeaders = useCallback(async () => {
        const token = await getOrCreateAdminTokenForLocalhost()
        return token ? { Authorization: `Bearer ${token}` } : {}
    }, [])

    // Load patient notes if patientId is available
    useEffect(() => {
        if (!patientId) {
            const timeoutId = window.setTimeout(() => {
                setLoading(false)
                setTranscriptSummaryError('')
            }, 0)
            return () => window.clearTimeout(timeoutId)
        }

        // Step 7 ("Goals & Objectives") is populated from the participant's stored
        // NDIS goals in Clinical Profile, with intake/Splose fields as fallback. The
        // goals belong to the participant, so nothing here is derived from notes; anything
        // already typed by the clinician (or restored from a draft) is kept.
        const applyIntakeGoals = (patient) => {
            const goals = extractIntakeGoals(patient)
            if (goals.length === 0) return

            setIntakeGoals(goals)
            setFormData((prev) => {
                // Unticking the stored goals on the Participant Details panel is a real opt-out.
                const selection = normalizeParticipantSourceSelection(prev?.participantSources)
                if (!isParticipantSourceIncluded(selection, 'ndis_goals')) return prev

                const existing = (Array.isArray(prev?.goals) ? prev.goals : [])
                    .map((goal) => String(goal || '').trim())
                if (existing.some((goal) => goal !== '')) return prev

                return { ...prev, goals: padGoalsForEditing(goals) }
            })
        }

        const loadPatientNotes = async () => {
            try {
                // An existing draft renders immediately: its note-driven suggestions arrive
                // afterwards and only fill the fields the draft left empty.
                if (hasInitialFormData) {
                    setLoading(false)
                }

                const notesHeaders = await getAttachmentRequestHeaders()
                const [patientResponse, analysisResponse, summaryResponse, notesResponse, appointmentsResponse] = await Promise.all([
                    fetch(`/api/database/patients/${patientId}?domain=${encodeURIComponent(queueDomain)}`, { headers: notesHeaders }),
                    fetch(`/api/database/patients/analysis?domain=${encodeURIComponent(queueDomain)}&patient_id=${patientId}`, { headers: notesHeaders }),
                    fetch(`/api/database/patients/scribe-summary?domain=${encodeURIComponent(queueDomain)}&patient_id=${patientId}`, { headers: notesHeaders }),
                    // The note bodies come from the Notes entity - the patient record
                    // no longer carries a denormalised copy of them. This call needs the
                    // Bearer token: without it the request 401s and every note-derived
                    // suggestion (concerns, goals, background) silently disappears.
                    fetch(`/api/database/notes?domain=${encodeURIComponent(queueDomain)}&patient_id=${patientId}&compact=text&limit=200`, {
                        cache: 'no-store',
                        headers: notesHeaders,
                    }),
                    fetch(`/api/database/appointments?domain=${encodeURIComponent(queueDomain)}&patient_id=${encodeURIComponent(patientId)}&limit=200`, {
                        cache: 'no-store',
                        headers: notesHeaders,
                    }),
                ])

                let patientData = null
                let notes = ''
                let analysisPayload = null
                let latestSummary = null

                if (appointmentsResponse.ok) {
                    const appointmentsData = await appointmentsResponse.json().catch(() => ({}))
                    const loadedAppointments = Array.isArray(appointmentsData?.data) ? appointmentsData.data : []
                    setFormData((prev) => ({
                        ...prev,
                        appointmentHistory: formatAppointmentHistory(loadedAppointments),
                    }))
                }

                if (patientResponse.ok) {
                    patientData = await patientResponse.json()
                }

                if (notesResponse.ok) {
                    const notesData = await notesResponse.json().catch(() => ({}))
                    notes = joinNoteText(notesData?.data)
                } else {
                    // An empty note set looks identical to a failed fetch in the UI, so say why.
                    console.warn('Unable to load participant notes for FCA suggestions:', notesResponse.status)
                }

                if (analysisResponse.ok) {
                    const analysisData = await analysisResponse.json()
                    const patientAnalysis = analysisData?.analysis && typeof analysisData.analysis === 'object'
                        ? analysisData.analysis
                        : null
                    const firstAnalysis = Array.isArray(analysisData?.data) && analysisData.data.length > 0
                        ? analysisData.data[0]
                        : null
                    const resolvedAnalysis = patientAnalysis || firstAnalysis
                    analysisPayload = resolvedAnalysis?.analysisPayload || resolvedAnalysis?.analysis_payload || null
                }

                if (summaryResponse.ok) {
                    const summaryData = await summaryResponse.json().catch(() => ({}))
                    latestSummary = summaryData?.summary && typeof summaryData.summary === 'object'
                        ? summaryData.summary
                        : null
                    setTranscriptSummaryError('')
                    const latestSummaryText = String(latestSummary?.summaryText || '').trim()
                    if (latestSummaryText) {
                        setFormData((prev) => {
                            const current = String(prev?.transcriptSummaryReview || '').trim()
                            if (current) return prev
                            return {
                                ...prev,
                                transcriptSummaryReview: latestSummaryText,
                            }
                        })
                    }
                } else {
                    setTranscriptSummaryError('Transcript summary is not available yet.')
                }

                const participantData = extractParticipantFormData(patientData?.patient)

                // Pronouns are mandatory before queueing. Prefill them from the participant record
                // when it carries them; the clinician confirms or edits the value on Current Facts.
                const storedParticipantPronouns = resolveStoredParticipantPronouns(patientData?.patient)
                if (storedParticipantPronouns) {
                    setFormData((prev) => {
                        if (String(prev.participantPronouns || '').trim()) return prev
                        return { ...prev, participantPronouns: storedParticipantPronouns }
                    })
                }

                // Every stored participant answer the builder knows how to use. The rows drive the
                // per-step "stored participant data" panels and the prefill below; identity rows are
                // reference-only and never reach the model.
                const sourceRows = buildParticipantSources(patientData?.patient)
                setParticipantSourceRows(sourceRows)

                // Field values implied by the stored answers, in the order the clinician left them:
                // an excluded source contributes nothing, and an edited source contributes its edit.
                const storedFieldPrefillFor = (previous) => {
                    const selection = normalizeParticipantSourceSelection(previous?.participantSources)
                    const prefill = {}
                    for (const row of sourceRows) {
                        if (!row.field) continue
                        if (!isParticipantSourceIncluded(selection, row.id)) continue
                        const text = resolveParticipantSourceText(row, selection)
                        if (text) prefill[row.field] = text
                    }
                    return prefill
                }

                if (notes) {
                    setPatientNotes(notes)
                    const extracted = extractNotesData(notes)

                    setFormData((prev) => {
                        const prefill = storedFieldPrefillFor(prev)
                        if (!participantData.participantName && !participantData.ndisNumber && !participantData.dateOfBirth
                            && !participantData.address && !participantData.planNominee && !participantData.planManager
                            && Object.keys(prefill).length === 0) {
                            return prev
                        }
                        return {
                            ...prev,
                            participantName: participantData.participantName || prev.participantName,
                            ndisNumber: participantData.ndisNumber || prev.ndisNumber,
                            dateOfBirth: participantData.dateOfBirth || prev.dateOfBirth,
                            address: participantData.address || prev.address,
                            planNominee: participantData.planNominee || prev.planNominee,
                            planManager: participantData.planManager || prev.planManager,
                            fundingSource: prefill.fundingSource || prev.fundingSource,
                            supportCoordinator: prefill.supportCoordinator || prev.supportCoordinator,
                            interpreterRequired: prefill.interpreterRequired || prev.interpreterRequired,
                            accidentDate: prefill.accidentDate || prev.accidentDate,
                            referrerRelationship: prefill.referrerRelationship || prev.referrerRelationship,
                        }
                    })

                    // Pre-fill diagnosis and background. The stored intake answers outrank the
                    // note-derived guesses: the referral reason is what the referrer asked for,
                    // and the diagnosis note is typed by hand at intake.
                    setFormData((prev) => {
                        const prefill = storedFieldPrefillFor(prev)
                        const nextDiagnosis = prefill.diagnosisSummary || extracted.diagnosis || prev.diagnosisSummary
                        const nextBackground = prefill.backgroundSummary || extracted.backgroundSummary || prev.backgroundSummary
                        if (nextDiagnosis === prev.diagnosisSummary && nextBackground === prev.backgroundSummary) {
                            return prev
                        }
                        return {
                            ...prev,
                            diagnosisSummary: nextDiagnosis,
                            backgroundSummary: nextBackground,
                        }
                    })
                } else if (participantData.participantName || participantData.ndisNumber || participantData.dateOfBirth || participantData.address || participantData.planNominee || participantData.planManager) {
                    setFormData((prev) => {
                        const prefill = storedFieldPrefillFor(prev)
                        return {
                            ...prev,
                            participantName: participantData.participantName || prev.participantName,
                            ndisNumber: participantData.ndisNumber || prev.ndisNumber,
                            dateOfBirth: participantData.dateOfBirth || prev.dateOfBirth,
                            address: participantData.address || prev.address,
                            planNominee: participantData.planNominee || prev.planNominee,
                            planManager: participantData.planManager || prev.planManager,
                            fundingSource: prefill.fundingSource || prev.fundingSource,
                            supportCoordinator: prefill.supportCoordinator || prev.supportCoordinator,
                            interpreterRequired: prefill.interpreterRequired || prev.interpreterRequired,
                            accidentDate: prefill.accidentDate || prev.accidentDate,
                            referrerRelationship: prefill.referrerRelationship || prev.referrerRelationship,
                            backgroundSummary: prefill.backgroundSummary || prev.backgroundSummary,
                            diagnosisSummary: prefill.diagnosisSummary || prev.diagnosisSummary,
                        }
                    })
                } else {
                    // No notes to mine, but the stored answers still belong on the earlier steps.
                    setFormData((prev) => {
                        const prefill = storedFieldPrefillFor(prev)
                        if (Object.keys(prefill).length === 0) return prev
                        return { ...prev, ...prefill }
                    })
                }

                // The participant's own intake answers are the only source of Step 7 goals.
                applyIntakeGoals(patientData?.patient)

                // The FCA Analyst records interventions in two categories: `addressedInterventions`
                // (supports already in place) and `recommendedInterventions` (new/increased
                // supports). Clinical notes contribute the same split via their own headings
                // (`extractNotesData().currentInterventions` / `.recommendedInterventions`); the
                // undifferentiated `interventions` keyword pass is only used as a last-resort
                // recommendation source for notes that have neither heading.
                const analysisRecommendedSuggestions = extractInterventionRecommendationsFromAnalysisPayload(analysisPayload)
                const analysisAddressedSuggestions = extractAddressedInterventionsFromAnalysisPayload(analysisPayload)
                setAnalysisInterventionSuggestions(analysisRecommendedSuggestions)
                setAnalysisAddressedInterventionSuggestions(analysisAddressedSuggestions)

                const hasStructuredAnalysisRecommendations = Array.isArray(analysisPayload?.recommendedInterventions)
                    && analysisPayload.recommendedInterventions.length > 0
                const hasStructuredAnalysisAddressed = Array.isArray(analysisPayload?.addressedInterventions)
                    && analysisPayload.addressedInterventions.length > 0

                const notesExtracted = notes ? extractNotesData(notes) : null

                // Step 4 "Current Concerns": the FCA Analyst's evidence is the curated,
                // function-relevant subset of the notes, so its concerns lead and the raw keyword
                // scrape follows as coverage. This mirrors how the intervention steps treat the
                // analyst's `recommendedInterventions`/`addressedInterventions`.
                const analysisConcernSuggestions = extractConcernsFromAnalysisPayload(analysisPayload)
                const mergedConcernSuggestions = mergeConcernSuggestions(
                    notesExtracted?.concerns || [],
                    analysisConcernSuggestions
                )
                if (mergedConcernSuggestions.length > 0) {
                    setSuggestedConcerns(mergedConcernSuggestions)
                    setFormData((prev) => ({
                        ...prev,
                        concerns: buildConcernPrefill(prev.concerns, mergedConcernSuggestions),
                    }))
                }

                const noteAddressedInterventions = notesExtracted?.currentInterventions || []
                const noteRecommendedInterventions = notesExtracted?.recommendedInterventions || []
                const noteUndifferentiatedInterventions = (noteAddressedInterventions.length === 0 && noteRecommendedInterventions.length === 0)
                    ? (notesExtracted?.interventions || [])
                    : []

                const mergedRecommended = mergeInterventionSuggestions(
                    [...noteRecommendedInterventions, ...noteUndifferentiatedInterventions],
                    analysisRecommendedSuggestions
                )
                const mergedAddressed = mergeInterventionSuggestions(noteAddressedInterventions, analysisAddressedSuggestions)

                const preferredRecommended = hasStructuredAnalysisRecommendations && analysisRecommendedSuggestions.length > 0
                    ? analysisRecommendedSuggestions.map((item) => item.intervention)
                    : mergedRecommended
                const preferredAddressed = hasStructuredAnalysisAddressed && analysisAddressedSuggestions.length > 0
                    ? analysisAddressedSuggestions.map((item) => item.intervention)
                    : mergedAddressed

                if (preferredRecommended.length > 0) {
                    setSuggestedInterventions(preferredRecommended)
                    setFormData((prev) => ({
                        ...prev,
                        recommendedInterventions: buildInterventionPrefill(prev.recommendedInterventions, preferredRecommended),
                    }))
                }

                if (preferredAddressed.length > 0) {
                    setSuggestedAddressedInterventions(preferredAddressed)
                    setFormData((prev) => ({
                        ...prev,
                        currentInterventions: buildInterventionPrefill(prev.currentInterventions, preferredAddressed),
                    }))
                }
            } catch (error) {
                console.warn('Error loading patient notes:', error.message)
                setTranscriptSummaryError('Failed to load transcript summary for review.')
            } finally {
                setLoading(false)
            }
        }

        loadPatientNotes()
    }, [getAttachmentRequestHeaders, hasInitialFormData, patientId, queueDomain])

    const handleInputChange = useCallback((field, value) => {
        if (field === 'participantPronouns') setCurrentFactsError('')
        setFormData((prev) => ({ ...prev, [field]: value }))
    }, [])

    const handleArrayChange = useCallback((field, index, value) => {
        setFormData((prev) => ({
            ...prev,
            [field]: prev[field].map((item, i) => (i === index ? value : item)),
        }))
    }, [])

    const handleAddArrayItem = useCallback((field) => {
        setFormData((prev) => ({
            ...prev,
            [field]: [...prev[field], ''],
        }))
    }, [])

    const handleRemoveArrayItem = useCallback((field, index) => {
        setFormData((prev) => ({
            ...prev,
            [field]: (prev[field] || []).filter((_, i) => i !== index),
        }))
    }, [])

    const handleToggleSuggestion = useCallback((field, suggestion) => {
        setFormData((prev) => {
            const fieldArray = prev[field] || []
            const isSelected = fieldArray.includes(suggestion)

            if (isSelected) {
                // Remove the suggestion
                return {
                    ...prev,
                    [field]: fieldArray.filter((item) => item !== suggestion),
                }
            } else {
                // Add the suggestion (replace first empty slot or append)
                const emptyIndex = fieldArray.findIndex((item) => !item || item.trim() === '')
                if (emptyIndex !== -1) {
                    return {
                        ...prev,
                        [field]: fieldArray.map((item, i) => (i === emptyIndex ? suggestion : item)),
                    }
                } else {
                    return {
                        ...prev,
                        [field]: [...fieldArray, suggestion],
                    }
                }
            }
        })
    }, [])

    const loadPatientFiles = useCallback(async () => {
        if (!patientId) {
            setPatientFiles([])
            setPatientFilesLoadedFor('')
            return
        }

        setPatientFilesLoading(true)
        setAttachmentsError('')
        try {
            const headers = await getAttachmentRequestHeaders()
            const query = new URLSearchParams({ domain: queueDomain, patient_id: String(patientId) })
            const response = await fetch(`/api/database/patient-files?${query.toString()}`, { cache: 'no-store', headers })
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data?.error || 'Failed to load reference files')
            setPatientFiles(Array.isArray(data?.data) ? data.data : [])
        } catch (error) {
            setPatientFiles([])
            setAttachmentsError(error?.message || 'Failed to load reference files')
        } finally {
            setPatientFilesLoading(false)
            setPatientFilesLoadedFor(String(patientId))
        }
    }, [getAttachmentRequestHeaders, patientId, queueDomain])

    const fetchAttachmentText = useCallback(async (fileId) => {
        const headers = await getAttachmentRequestHeaders()
        const response = await fetch(
            `/api/database/patient-files/${encodeURIComponent(fileId)}/text?domain=${encodeURIComponent(queueDomain)}`,
            { cache: 'no-store', headers }
        )
        const data = await response.json().catch(() => ({}))

        if (!response.ok) {
            const error = new Error(data?.error || 'Failed to read the file contents')
            // A readable-text failure is not a reason to drop the attachment: the
            // file is still attached by name.
            error.unreadable = data?.unsupported === true
            throw error
        }

        return String(data?.data?.text || '').trim()
    }, [getAttachmentRequestHeaders, queueDomain])

    const storeAttachment = useCallback((entry, text) => {
        setFormData((prev) => {
            const files = [...normalizeAttachmentFiles(prev.attachmentFiles), entry]
            const texts = parseAttachmentContext(prev.attachmentContext)
            if (text) texts.set(entry.id, text)

            return {
                ...prev,
                attachmentFiles: normalizeAttachmentFiles(files),
                attachmentContext: serializeAttachmentContext(files, texts),
            }
        })
    }, [])

    const handleToggleAttachment = useCallback(async (record) => {
        const entry = toAttachmentEntry(record)
        if (!entry) return

        const isAttached = normalizeAttachmentFiles(formData.attachmentFiles).some((file) => file.id === entry.id)

        if (isAttached) {
            setFormData((prev) => {
                const files = normalizeAttachmentFiles(prev.attachmentFiles).filter((file) => file.id !== entry.id)
                const texts = parseAttachmentContext(prev.attachmentContext)
                texts.delete(entry.id)

                return {
                    ...prev,
                    attachmentFiles: files,
                    attachmentContext: serializeAttachmentContext(files, texts),
                }
            })
            setAttachmentPreviewId((current) => (current === entry.id ? '' : current))
            return
        }

        setAttachmentBusyId(entry.id)
        setAttachmentsError('')
        setAttachmentsNotice('')

        let text = ''
        let notice = ''
        try {
            text = await fetchAttachmentText(entry.id)
        } catch (error) {
            if (!error?.unreadable) {
                setAttachmentsError(error?.message || `Failed to read ${entry.fileName}`)
                setAttachmentBusyId('')
                return
            }
            notice = `${entry.fileName} cannot be read as text, so it is attached as a named reference only.`
        }

        storeAttachment(entry, text)
        if (notice) setAttachmentsNotice(notice)
        setAttachmentBusyId('')
    }, [fetchAttachmentText, formData.attachmentFiles, storeAttachment])

    const handleUploadAttachments = useCallback(async (fileList) => {
        const files = Array.from(fileList || []).filter(Boolean)
        if (files.length === 0) return

        if (!patientId) {
            setAttachmentsError('Uploads are stored against the participant, so this report needs a saved participant first.')
            return
        }

        setAttachmentUploading(true)
        setAttachmentsError('')
        setAttachmentsNotice('')

        const uploaded = []
        let failure = ''
        try {
            const headers = await getAttachmentRequestHeaders()
            for (const file of files) {
                const body = new FormData()
                body.set('domain', queueDomain)
                body.set('patient_id', String(patientId))
                body.set('file', file)

                const response = await fetch('/api/database/patient-files', { method: 'POST', headers, body })
                const data = await response.json().catch(() => ({}))
                if (!response.ok) throw new Error(data?.error || `Failed to upload ${file.name}`)

                const entry = toAttachmentEntry(data?.file)
                if (entry) uploaded.push(entry)
            }
        } catch (error) {
            failure = error?.message || 'Failed to upload file'
        } finally {
            setAttachmentUploading(false)
        }

        if (uploaded.length > 0) {
            setPatientFiles((prev) => [
                ...uploaded.map((entry) => ({
                    id: entry.id,
                    file_name: entry.fileName,
                    mime_type: entry.mimeType,
                    file_size: entry.fileSize,
                    created_at: entry.createdAt,
                })),
                ...(Array.isArray(prev) ? prev : []),
            ])
        }

        for (const entry of uploaded) {
            await handleToggleAttachment(entry)
        }

        if (uploaded.length > 0) {
            setAttachmentsNotice(`${uploaded.length} file${uploaded.length === 1 ? '' : 's'} uploaded to the participant's file store and added to the report context.`)
        }
        if (failure) setAttachmentsError(failure)
    }, [getAttachmentRequestHeaders, handleToggleAttachment, patientId, queueDomain])

    const assessmentSheets = useMemo(
        () => (Array.isArray(formData.assessmentSheets) ? formData.assessmentSheets.filter((sheet) => sheet && sheet.instrument) : []),
        [formData.assessmentSheets]
    )

    const sheetForInstrument = useCallback(
        (instrument) => assessmentSheets.find((sheet) => sheet.instrument === instrument) || null,
        [assessmentSheets]
    )

    /** Links, replaces or clears one instrument's score sheet for this report. */
    const setAssessmentSheet = useCallback((instrument, sheet) => {
        setFormData((prev) => {
            const current = Array.isArray(prev.assessmentSheets) ? prev.assessmentSheets.filter(Boolean) : []
            const next = current.filter((item) => item.instrument !== instrument)
            if (sheet) next.push(sheet)
            const order = ASSESSMENT_INSTRUMENTS.map((item) => item.instrument)
            next.sort((a, b) => order.indexOf(a.instrument) - order.indexOf(b.instrument))
            return {
                ...prev,
                assessmentSheets: next,
                assessmentStatuses: sheet
                    ? { ...(prev.assessmentStatuses || {}), [instrument]: 'completed' }
                    : prev.assessmentStatuses,
            }
        })
    }, [])

    const loadAssessmentDrafts = useCallback(async () => {
        if (!patientId) {
            setAssessmentDrafts([])
            setAssessmentStepLoadedFor('')
            return
        }

        setAssessmentSheetsError('')
        try {
            const headers = await getAttachmentRequestHeaders()
            const query = new URLSearchParams({ domain: queueDomain, patient_id: String(patientId) })
            const response = await fetch(`/api/database/patients/scribe-summary?${query.toString()}`, { cache: 'no-store', headers })
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data?.error || 'Failed to load assessment drafts')

            const styles = new Set(ASSESSMENT_INSTRUMENTS.map((item) => item.summaryStyle))
            const drafts = (Array.isArray(data?.summaries) ? data.summaries : [])
                .filter((row) => styles.has(String(row?.summaryStyle || '').trim()) && String(row?.summaryText || '').trim())
            setAssessmentDrafts(drafts)

            // Link each instrument's latest draft unless the practitioner has already linked a sheet
            // or said the assessment was not completed. Without this, moving to the next step
            // silently left an available assessment out of the report.
            setFormData((prev) => {
                const autoLinked = autoLinkAssessmentSheets({
                    sheets: prev.assessmentSheets,
                    statuses: prev.assessmentStatuses,
                    drafts,
                    instruments: ASSESSMENT_INSTRUMENTS,
                    buildSheet: (item, draft) => ({
                        instrument: item.instrument,
                        source: [assessmentDraftAuthor(item), describeAssessmentDraftTime(draft)].filter(Boolean).join(', '),
                        content: String(draft?.summaryText || '').slice(0, ASSESSMENT_SHEET_MAX_CHARS),
                        auto: true,
                    }),
                })
                if (!autoLinked) return prev
                return {
                    ...prev,
                    assessmentSheets: autoLinked.sheets,
                    assessmentStatuses: autoLinked.statuses,
                }
            })

            // A drafting request the clinician made from this step has landed, so stop polling and
            // say so on the card that asked for it. A re-draft updates the existing row rather
            // than adding one, so the newest write time is the signal, not the draft count.
            const awaiting = assessmentDraftAwaitingRef.current
            if (awaiting?.style) {
                const newest = drafts
                    .filter((draft) => String(draft?.summaryStyle || '').trim() === awaiting.style)
                    .reduce((latest, draft) => Math.max(latest, draftTimestamp(draft)), 0)
                if (newest > Number(awaiting.baselineAt || 0)) {
                    assessmentDraftAwaitingRef.current = null
                    setAssessmentDraftAwaiting('')
                    setAssessmentDraftNotices((prev) => ({
                        ...prev,
                        [awaiting.instrument]: { tone: 'success', message: 'The new assessment is ready to link.' },
                    }))
                }
            }
        } catch (error) {
            setAssessmentDrafts([])
            setAssessmentSheetsError(error?.message || 'Failed to load assessment drafts')
        } finally {
            setAssessmentStepLoadedFor(String(patientId))
        }
    }, [getAttachmentRequestHeaders, patientId, queueDomain])

    /**
     * Asks one assessment drafter to draft again, for participants whose transcript arrived before
     * the agent was switched on or whose draft was discarded outside the builder.
     */
    const requestAssessmentDraft = useCallback(async (item, options = {}) => {
        if (!patientId || assessmentDraftBusy) return

        setAssessmentDraftBusy(item.instrument)
        setAssessmentDraftNotices((prev) => ({ ...prev, [item.instrument]: null }))
        setAssessmentTemplatePrompt((prev) => (prev?.instrument === item.instrument ? null : prev))
        try {
            const headers = await getAttachmentRequestHeaders()
            const response = await fetch('/api/database/patients/assessment-drafts', {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    domain: queueDomain,
                    patient_id: patientId,
                    agent: item.workerKey,
                    ...(options.templateId ? { templateId: options.templateId } : {}),
                    ...(options.withoutTemplate ? { withoutTemplate: true } : {}),
                }),
            })
            const data = await response.json().catch(() => ({}))
            if (data?.code === 'template_required') {
                // The drafter has no template to fill, so ask which one before spending a draft.
                setAssessmentTemplateChoice('')
                setAssessmentTemplatePrompt({
                    instrument: item.instrument,
                    message: data?.error || 'Choose a template for this practice.',
                    templates: Array.isArray(data?.templates) ? data.templates : [],
                })
                return
            }
            if (!response.ok) throw new Error(data?.error || 'Failed to request an assessment')

            setAssessmentDraftNotices((prev) => ({
                ...prev,
                [item.instrument]: { tone: 'info', message: String(data?.message || 'Requested.') },
            }))

            // Only wait when there is something to wait for: an in-flight draft or a blocked request
            // already carries its own answer in the message.
            if (Number(data?.queuedCount || 0) > 0) {
                const baselineAt = assessmentDrafts
                    .filter((draft) => String(draft?.summaryStyle || '').trim() === item.summaryStyle)
                    .reduce((latest, draft) => Math.max(latest, draftTimestamp(draft)), 0)
                assessmentDraftAwaitingRef.current = { style: item.summaryStyle, instrument: item.instrument, baselineAt }
                setAssessmentDraftAwaiting(item.instrument)
            }
        } catch (error) {
            setAssessmentDraftNotices((prev) => ({
                ...prev,
                [item.instrument]: { tone: 'error', message: error?.message || 'Failed to request an assessment' },
            }))
        } finally {
            setAssessmentDraftBusy('')
        }
    }, [assessmentDraftBusy, assessmentDrafts, getAttachmentRequestHeaders, patientId, queueDomain])

    const linkAssessmentDraft = useCallback((item, draft) => {
        const timeLabel = describeAssessmentDraftTime(draft)
        const author = assessmentDraftAuthor(item)
        setAssessmentSheet(item.instrument, {
            instrument: item.instrument,
            source: [author, timeLabel].filter(Boolean).join(', '),
            content: String(draft?.summaryText || '').slice(0, ASSESSMENT_SHEET_MAX_CHARS),
        })
        setAssessmentChangeFor('')
    }, [setAssessmentSheet])

    const linkAssessmentFile = useCallback(async (instrument, fileId) => {
        const file = (Array.isArray(patientFiles) ? patientFiles : []).find((item) => String(item?.id || '') === String(fileId))
        if (!file) return

        setAssessmentSheetBusy(instrument)
        setAssessmentSheetsError('')
        try {
            const text = await fetchAttachmentText(fileId)
            if (!String(text || '').trim()) {
                setAssessmentSheetsError(`${file.file_name || 'That file'} has no readable text. Link a text-based score sheet or upload one.`)
                return
            }
            setAssessmentSheet(instrument, {
                instrument,
                source: String(file.file_name || 'Patient file').trim(),
                content: String(text).slice(0, ASSESSMENT_SHEET_MAX_CHARS),
            })
            setAssessmentChangeFor('')
        } catch (error) {
            setAssessmentSheetsError(error?.message || 'Failed to read that file')
        } finally {
            setAssessmentSheetBusy('')
        }
    }, [fetchAttachmentText, patientFiles, setAssessmentSheet])

    const uploadAssessmentSheet = useCallback(async (instrument, file) => {
        if (!file) return
        if (!patientId) {
            setAssessmentSheetsError('Uploads are stored against the participant, so this report needs a saved participant first.')
            return
        }

        setAssessmentSheetBusy(instrument)
        setAssessmentSheetsError('')
        try {
            const headers = await getAttachmentRequestHeaders()
            const body = new FormData()
            body.set('domain', queueDomain)
            body.set('patient_id', String(patientId))
            body.set('file', file)

            const response = await fetch('/api/database/patient-files', { method: 'POST', headers, body })
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data?.error || 'Failed to upload that file')

            const uploaded = toAttachmentEntry(data?.file)
            if (!uploaded) throw new Error('The uploaded file could not be read')

            setPatientFiles((prev) => [
                { id: uploaded.id, file_name: uploaded.fileName, mime_type: uploaded.mimeType, file_size: uploaded.fileSize, created_at: uploaded.createdAt },
                ...(Array.isArray(prev) ? prev : []),
            ])

            const text = await fetchAttachmentText(uploaded.id)
            setAssessmentSheet(instrument, {
                instrument,
                source: String(uploaded.fileName || 'Uploaded score sheet').trim(),
                content: String(text || '').slice(0, ASSESSMENT_SHEET_MAX_CHARS),
            })
            setAssessmentChangeFor('')
        } catch (error) {
            setAssessmentSheetsError(error?.message || 'Failed to upload that file')
        } finally {
            setAssessmentSheetBusy('')
        }
    }, [fetchAttachmentText, getAttachmentRequestHeaders, patientId, queueDomain, setAssessmentSheet])

    const loadTranscriptStep = useCallback(async ({ includeTranscripts = false } = {}) => {
        if (!patientId) return null

        setTranscriptStepError('')
        try {
            const headers = await getAttachmentRequestHeaders()
            const query = new URLSearchParams({ domain: queueDomain, patient_id: String(patientId) })

            const summaryResponse = await fetch(
                `/api/database/patients/scribe-summary?${query.toString()}`,
                { cache: 'no-store', headers }
            )
            const summaryData = await summaryResponse.json().catch(() => ({}))
            if (!summaryResponse.ok) throw new Error(summaryData?.error || 'Failed to load transcript summaries')

            setTranscriptSummaries(Array.isArray(summaryData?.summaries) ? summaryData.summaries : [])
            const readiness = summaryData?.fca && typeof summaryData.fca === 'object' ? summaryData.fca : null
            setFcaReadiness(readiness)

            const nextSummaries = Array.isArray(summaryData?.summaries) ? summaryData.summaries : []
            let nextTranscripts = null
            if (includeTranscripts) {
                const listQuery = new URLSearchParams({
                    domain: queueDomain,
                    patient_id: String(patientId),
                    compact: '1',
                    limit: '50',
                })
                const listResponse = await fetch(
                    `/api/database/patient-transcriptions?${listQuery.toString()}`,
                    { cache: 'no-store', headers }
                )
                const listData = await listResponse.json().catch(() => ({}))
                if (!listResponse.ok) throw new Error(listData?.error || 'Failed to load transcripts')
                nextTranscripts = Array.isArray(listData?.data) ? listData.data : []
                setTranscripts(nextTranscripts)
            }

            // Nothing outstanding means the preparation poll can stop.
            if (Number(readiness?.pendingCount || 0) === 0) {
                setPreparingSummaries(false)
            }

            return { readiness, summaries: nextSummaries, transcripts: nextTranscripts }
        } catch (error) {
            setTranscriptStepError(error?.message || 'Failed to load transcript summaries')
            return null
        } finally {
            setTranscriptStepLoading(false)
            setTranscriptStepLoadedFor(String(patientId))
        }
    }, [getAttachmentRequestHeaders, patientId, queueDomain])

    const requestSummaryPreparation = useCallback(async () => {
        if (!patientId) return null

        try {
            const headers = await getAttachmentRequestHeaders()
            const response = await fetch('/api/database/patients/scribe-summary', {
                method: 'POST',
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({ domain: queueDomain, patient_id: patientId }),
            })
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data?.error || 'Failed to prepare FCA summaries')

            if (data?.fca) setFcaReadiness(data.fca)

            if (data?.scribeEnabled === false) {
                setPreparingSummaries(false)
                setPrepareTone('error')
                setPrepareMessage('The Scribe agent is switched off for this participant, so FCA summaries cannot be generated automatically. Turn it on in the participant\u2019s agent settings, or write the summaries yourself below.')
                return data
            }

            return data
        } catch (error) {
            setPreparingSummaries(false)
            setPrepareTone('error')
            setPrepareMessage(error?.message || 'Failed to prepare FCA summaries')
            return null
        }
    }, [getAttachmentRequestHeaders, patientId, queueDomain])

    const handlePrepareTranscriptSummaries = useCallback(async () => {
        if (!patientId || preparingSummaries) return

        setPreparingSummaries(true)
        setPrepareTone('info')
        setPrepareMessage('Requesting FCA summaries\u2026')

        const data = await requestSummaryPreparation()
        if (!data || data.scribeEnabled === false) return

        const queuedCount = Number(data?.queuedCount || 0)
        setPrepareMessage(queuedCount > 0
            ? `Queued ${queuedCount} transcript summar${queuedCount === 1 ? 'y' : 'ies'}. Most take under ${QUEUE_SUMMARY_WAIT_SECONDS} seconds.`
            : 'All FCA summaries are already up to date.')

        if (queuedCount === 0 && Number(data?.fca?.pendingCount || 0) === 0) {
            setPreparingSummaries(false)
        }
    }, [patientId, preparingSummaries, requestSummaryPreparation])

    const handleToggleTranscriptIncluded = useCallback((id, included) => {
        setFormData((prev) => ({
            ...prev,
            transcriptSelection: setTranscriptIncluded(prev.transcriptSelection, id, included),
        }))
    }, [])

    const handleToggleAllTranscripts = useCallback((included) => {
        setFormData((prev) => ({
            ...prev,
            transcriptSelection: setTranscriptsIncluded(
                prev.transcriptSelection,
                transcripts.map((item) => item?.id),
                included
            ),
        }))
    }, [transcripts])

    const handleTranscriptSummaryChange = useCallback((id, text) => {
        setFormData((prev) => ({
            ...prev,
            transcriptSelection: setTranscriptSummaryOverride(prev.transcriptSelection, id, text),
        }))
    }, [])

    const handleResetTranscriptSummary = useCallback((id) => {
        setFormData((prev) => ({
            ...prev,
            transcriptSelection: setTranscriptSummaryOverride(prev.transcriptSelection, id, ''),
        }))
    }, [])

    // Attachments step lists the participant's stored
    // files, so the list is fetched the first time that step is opened.
    useEffect(() => {
        if ((currentStep !== 8 && currentStep !== 9) || patientFilesLoadedFor === String(patientId || '')) return

        const timeoutId = window.setTimeout(() => {
            loadPatientFiles()
        }, 0)

        return () => window.clearTimeout(timeoutId)
    }, [currentStep, loadPatientFiles, patientFilesLoadedFor, patientId])

    // The assessments step offers the participant's WHODAS/CANS/FIM drafts, loaded when it opens.
    useEffect(() => {
        if (currentStep !== 8 || assessmentStepLoadedFor === String(patientId || '')) return

        const timeoutId = window.setTimeout(() => {
            loadAssessmentDrafts()
        }, 0)

        return () => window.clearTimeout(timeoutId)
    }, [assessmentStepLoadedFor, currentStep, loadAssessmentDrafts, patientId])

    // While a requested draft is being written, re-read the drafts so the clinician sees it arrive
    // instead of guessing whether the request did anything.
    useEffect(() => {
        if (!assessmentDraftAwaiting || !patientId) return

        let elapsedMs = 0
        const intervalId = window.setInterval(() => {
            elapsedMs += SUMMARY_POLL_INTERVAL_MS
            if (elapsedMs > QUEUE_SUMMARY_WAIT_SECONDS * 1000) {
                window.clearInterval(intervalId)
                assessmentDraftAwaitingRef.current = null
                setAssessmentDraftAwaiting('')
                setAssessmentDraftNotices((prev) => ({
                    ...prev,
                    [assessmentDraftAwaiting]: { tone: 'info', message: 'Still drafting. Reopen this step to pick it up when it lands.' },
                }))
                return
            }
            loadAssessmentDrafts()
        }, SUMMARY_POLL_INTERVAL_MS)

        return () => window.clearInterval(intervalId)
    }, [assessmentDraftAwaiting, loadAssessmentDrafts, patientId])

    // The transcripts step lists the participant's stored transcripts, so both the
    // transcript list and the FCA summary state are fetched the first time that step is opened.
    useEffect(() => {
        if (currentStep !== 10 || transcriptStepLoadedFor === String(patientId || '')) return

        const timeoutId = window.setTimeout(() => {
            setTranscriptStepLoading(true)
            loadTranscriptStep({ includeTranscripts: true })
        }, 0)

        return () => window.clearTimeout(timeoutId)
    }, [currentStep, loadTranscriptStep, transcriptStepLoadedFor, patientId])

    // While summaries are being prepared, keep the status fresh so the clinician watches them land
    // rather than guessing whether the request did anything. This is not scoped to the transcript
    // step because the report can also be queued from Review.
    useEffect(() => {
        if (!preparingSummaries && !summariesInFlight) return
        if (!patientId) return

        const intervalId = window.setInterval(() => {
            loadTranscriptStep()
        }, SUMMARY_POLL_INTERVAL_MS)

        return () => window.clearInterval(intervalId)
    }, [loadTranscriptStep, patientId, preparingSummaries, summariesInFlight])

    const queuePreparationActive = Boolean(queuePreparation)

    // The wait is a courtesy, not a gate: once every included transcript has evidence we queue
    // automatically, and the clinician can also queue early from the dialog.
    useEffect(() => {
        if (!queuePreparationActive) return
        if (missingEvidenceRows.length > 0) return

        const timeoutId = window.setTimeout(() => {
            setQueuePreparation(null)
            setPreparingSummaries(false)
            proceedWithQueueRef.current?.()
        }, 0)

        return () => window.clearTimeout(timeoutId)
    }, [missingEvidenceRows.length, queuePreparationActive])

    useEffect(() => {
        if (!queuePreparationActive) return

        const intervalId = window.setInterval(() => {
            setQueuePreparation((prev) => {
                if (!prev) return prev
                const elapsedSeconds = Math.floor((Date.now() - prev.startedAt) / 1000)
                return { ...prev, elapsedSeconds, timedOut: elapsedSeconds >= QUEUE_SUMMARY_WAIT_SECONDS }
            })
        }, 1000)

        return () => window.clearInterval(intervalId)
    }, [queuePreparationActive])

    // Suggestions already listed as concerns are not repeated as chips in Step 4.
    const pendingSuggestedConcerns = useMemo(
        () => pendingConcernSuggestions(suggestedConcerns, formData.concerns),
        [suggestedConcerns, formData.concerns]
    )
    const concernSuggestionKeys = useMemo(
        () => new Set(suggestedConcerns.map(concernSuggestionKey)),
        [suggestedConcerns]
    )

    const analysisInterventionJustificationMap = useMemo(() => {
        const map = new Map()
        for (const suggestion of analysisInterventionSuggestions) {
            const label = String(suggestion?.intervention || '').trim()
            const justification = String(suggestion?.justification || '').trim()
            if (!label || !justification) continue
            map.set(label.toLowerCase(), justification)
        }
        return map
    }, [analysisInterventionSuggestions])

    const analysisAddressedInterventionJustificationMap = useMemo(() => {
        const map = new Map()
        for (const suggestion of analysisAddressedInterventionSuggestions) {
            const label = String(suggestion?.intervention || '').trim()
            const justification = String(suggestion?.justification || '').trim()
            if (!label || !justification) continue
            map.set(label.toLowerCase(), justification)
        }
        return map
    }, [analysisAddressedInterventionSuggestions])

    const queuePreviewPayload = useMemo(() => {
        const contextSource = queueContext && typeof queueContext === 'object' && !Array.isArray(queueContext)
            ? queueContext
            : {}
        const options = contextSource.options && typeof contextSource.options === 'object' && !Array.isArray(contextSource.options)
            ? contextSource.options
            : {}
        const promptMode = resolveFcaPromptMode(options)
        return {
            domain: String(contextSource.domain || '').trim() || '(resolved at queue time)',
            patientId: String(patientId || '').trim() || null,
            patientName: String(patientName || '').trim() || null,
            reportType: String(contextSource.reportType || 'ndis-functional-capacity-assessment').trim(),
            additionalContext: String(contextSource.additionalContext || '').trim(),
            options,
            builderState: {
                ndisFca: {
                    formData,
                    markdownPreviewLength: generateMarkdownReport(formData).length,
                },
            },
            backendPromptPreview: {
                worker: 'two/src/lib/jobs/fcaReportGeneration.js',
                mode: promptMode.mode,
                modeReason: promptMode.reason,
                // Only the voice block is editable; the worker appends the section rules, guardrails
                // and NDIS reference. Admin -> Reports -> Settings -> Voice shows the composed prompt.
                voicePromptTemplate: FCA_VOICE_PROMPT_DEFAULT,
                userMessageTemplate: FCA_USER_PROMPT_TEMPLATE_DEFAULT,
                referenceGuidance: buildFcaReferenceSourceMetadata(),
                sectionPlan: buildFcaSectionPlan(formData.reportStyle),
                reportStyle: resolveFcaReportStyle(formData.reportStyle),
                note: 'The worker labels the broad evidence input source, keeps identifying details out of model input, and restores known names locally in the finished draft. Attribution to a person or direct observation, support hours, and measure scores still require explicit source evidence.',
                referenceNote: 'Reference guidance is compiled by the worker from the NDIS sources listed above (two/src/lib/jobs/fcaReferenceGuidance.js) and appended to every section prompt as framing only, never as participant evidence.',
            },
        }
    }, [formData, patientId, patientName, queueContext])

    // Reads the practice's report settings without touching state, so the effect, the settings
    // dialog's onSaved and the front-page preview can share it without definition-order coupling.
    const fetchReportSettings = useCallback(async () => {
        const token = await getOrCreateAdminTokenForLocalhost()
        if (!token) throw new Error('Missing admin session token')

        const response = await fetch(`/api/settings/reports?domain=${encodeURIComponent(queueDomain)}`, {
            headers: { Authorization: `Bearer ${token}` },
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(data?.error || 'Failed to load the prompt setup')

        return data?.settings && typeof data.settings === 'object' ? data.settings : {}
    }, [queueDomain])

    const fetchPromptSummaryConfig = useCallback(async () => {
        const settings = await fetchReportSettings()
        return { promptConfig: fcaPromptConfigFromReportSettings(settings), settings }
    }, [fetchReportSettings])

    useEffect(() => {
        // The Current Facts step shows the assessing OT on the report-details pane, so the
        // practice defaults are loaded there as well as on Review.
        if (currentStep !== 7 && currentStep !== 11) return undefined
        let cancelled = false

        async function loadSummary() {
            try {
                const { promptConfig, settings } = await fetchPromptSummaryConfig()
                if (cancelled) return
                setPromptSummary({ loading: false, error: '', config: promptConfig })
                setReportSettings(settings)
            } catch (error) {
                if (cancelled) return
                setPromptSummary({ loading: false, error: error?.message || 'Failed to load the prompt setup', config: null })
            }
        }

        loadSummary()
        return () => {
            cancelled = true
        }
    }, [currentStep, fetchPromptSummaryConfig])

    const reloadPromptSummary = useCallback(async () => {
        try {
            const { promptConfig, settings } = await fetchPromptSummaryConfig()
            setPromptSummary({ loading: false, error: '', config: promptConfig })
            setReportSettings(settings)
        } catch (error) {
            setPromptSummary({ loading: false, error: error?.message || 'Failed to load the prompt setup', config: null })
        }
    }, [fetchPromptSummaryConfig])

    // The cover details prefill from the practice's report settings once per builder session. A
    // value already restored from a draft, or typed by the clinician, is never replaced.
    useEffect(() => {
        if ((currentStep !== 7 && currentStep !== 11) || !reportSettings || coverDefaultsAppliedRef.current) return
        coverDefaultsAppliedRef.current = true

        const defaults = resolveFcaCoverDefaults({ reportConfig: reportSettings.config })
        setFormData((prev) => {
            const patch = {}
            if (!String(prev.assessorName || '').trim() && defaults.assessorName) patch.assessorName = defaults.assessorName
            if (!String(prev.assessorCredentials || '').trim() && defaults.assessorCredentials) patch.assessorCredentials = defaults.assessorCredentials
            if (!String(prev.reportPurpose || '').trim() && defaults.reportPurpose) patch.reportPurpose = defaults.reportPurpose
            return Object.keys(patch).length > 0 ? { ...prev, ...patch } : prev
        })
    }, [currentStep, reportSettings])

    // Renders the cover and/or the report-details page with this run's values, using the same
    // template, markdown pipeline and A4 paginator as the finished report.
    const handlePreviewFrontPages = useCallback(async (mode = 'front-pages') => {
        setFrontPagesPreviewMode(mode)
        setFrontPagesPreviewError('')
        setFrontPagesPreview(null)
        setFrontPagesPreviewLoading(true)

        try {
            // Re-read rather than reuse the review step's cache: a practice may have changed its
            // template or cover defaults since this builder was opened.
            const settings = await fetchReportSettings()
            setReportSettings(settings)

            const reportTypes = Array.isArray(settings?.reportTypes) ? settings.reportTypes : []
            const fcaType = reportTypes.find((item) => String(item?.id || '').trim() === NDIS_FCA_REPORT_TYPE_ID)
            const templateId = String(fcaType?.templateId || '').trim()
            if (!templateId) {
                throw new Error('No report template is linked to the FCA report type yet. Link one under Reports → Settings.')
            }

            const templates = Array.isArray(settings?.templates) ? settings.templates : []
            const template = templates.find((item) => String(item?.id || '').trim() === templateId)
            if (!template) {
                throw new Error('The linked FCA report template could not be loaded.')
            }

            const templateContent = decodeBase64Text(template.contentBase64)
            if (!templateContent.trim()) {
                throw new Error('The linked FCA report template is empty.')
            }

            const config = settings?.config && typeof settings.config === 'object' ? settings.config : {}
            // Apply the practice defaults the way the review step's prefill does, so a preview
            // opened before the prefill lands still shows the values the worker will use.
            const coverDefaults = resolveFcaCoverDefaults({ reportConfig: config })
            const effectiveFormData = {
                ...formData,
                assessorName: String(formData.assessorName || '').trim() || coverDefaults.assessorName,
                assessorCredentials: String(formData.assessorCredentials || '').trim() || coverDefaults.assessorCredentials,
                reportPurpose: String(formData.reportPurpose || '').trim() || coverDefaults.reportPurpose,
                // Appointment lines render in the practice's local timezone, read from its admin profile.
                timeZone: settings?.timeZone || 'Australia/Sydney',
            }
            const participantIdentity = buildParticipantIdentityBlock(
                participantSourceRows,
                { patient_name: effectiveFormData.participantName },
                effectiveFormData.participantSources
            )
            const markdown = buildFcaFrontPagesPreviewMarkdown({
                templateContent,
                patientName,
                // The worker fills the cover from the participant record, not the editable form
                // field, so the preview reads the same identity block the queued job carries.
                ndisNumber: participantIdentity?.ndisNumber || effectiveFormData.ndisNumber,
                providerDetails: config.providerDetails,
                reportDate: new Date().toISOString().slice(0, 10),
                builderFormData: effectiveFormData,
                reportConfig: config,
                participantIdentity,
                practiceName: settings?.practiceName,
            })

            setFrontPagesPreview({
                markdown,
                branding: buildReportBranding({ domain: queueDomain, settings }),
            })
        } catch (error) {
            setFrontPagesPreviewError(error?.message || 'Could not build the page preview')
        } finally {
            setFrontPagesPreviewLoading(false)
        }
    }, [fetchReportSettings, formData, participantSourceRows, patientName, queueDomain])

    const frontPagesPreviewHtml = useMemo(
        () => (frontPagesPreview?.markdown ? markdownToReportHtml(frontPagesPreview.markdown) : ''),
        [frontPagesPreview]
    )

    const reportContext = formData.fcaReportContext && typeof formData.fcaReportContext === 'object' && !Array.isArray(formData.fcaReportContext)
        ? formData.fcaReportContext
        : {}
    const reportContextChanges = [
        Boolean(String(reportContext.voiceOverride || '').trim()) ? 'voice' : '',
        Object.keys(reportContext.sectionNotes || {}).length > 0 ? 'section direction' : '',
        Object.keys(reportContext.sectionMinWords || {}).length > 0 ? 'word targets' : '',
        Object.keys(reportContext.extraStems || {}).length > 0 ? 'extra stems' : '',
        typeof reportContext.includeTableOfContents === 'boolean' ? 'table of contents' : '',
    ].filter(Boolean)

    /** Edits the report-level context, dropping empty values so "no change" stays the default. */
    function updateReportContext(mutator) {
        setFormData((prev) => {
            const current = prev.fcaReportContext && typeof prev.fcaReportContext === 'object' && !Array.isArray(prev.fcaReportContext)
                ? prev.fcaReportContext
                : {}
            const draft = {
                voiceOverride: String(current.voiceOverride || ''),
                sectionNotes: { ...(current.sectionNotes || {}) },
                sectionMinWords: { ...(current.sectionMinWords || {}) },
                extraStems: { ...(current.extraStems || {}) },
                includeTableOfContents: current.includeTableOfContents,
            }

            mutator(draft)

            const next = {}
            if (draft.voiceOverride.trim()) next.voiceOverride = draft.voiceOverride
            const notes = Object.fromEntries(Object.entries(draft.sectionNotes).filter(([, value]) => String(value || '').trim()))
            if (Object.keys(notes).length > 0) next.sectionNotes = notes
            const targets = Object.fromEntries(Object.entries(draft.sectionMinWords).filter(([, value]) => Number(value) > 0))
            if (Object.keys(targets).length > 0) next.sectionMinWords = targets
            const stems = Object.fromEntries(Object.entries(draft.extraStems)
                .filter(([, value]) => Array.isArray(value) && value.some((stem) => String(stem?.text || '').trim())))
            if (Object.keys(stems).length > 0) next.extraStems = stems
            if (typeof draft.includeTableOfContents === 'boolean'
                && draft.includeTableOfContents !== (promptSummary.config?.includeTableOfContentsByDefault !== false)) {
                next.includeTableOfContents = draft.includeTableOfContents
            }

            return { ...prev, fcaReportContext: Object.keys(next).length > 0 ? next : null }
        })
    }

    const promptSummaryLines = useMemo(() => {
        const config = promptSummary.config || {}
        const voice = String(config.systemPromptTemplate || '').trim()
        const sectionMinWords = config.sectionMinWords && typeof config.sectionMinWords === 'object' && !Array.isArray(config.sectionMinWords)
            ? config.sectionMinWords
            : {}
        const manifestSections = config.languageManifest?.sections && typeof config.languageManifest.sections === 'object'
            ? config.languageManifest.sections
            : {}

        const targetCount = Object.values(sectionMinWords).filter((words) => Number(words) > 0).length
        const stemCount = Object.keys(manifestSections).length

        return {
            voice: Boolean(voice) && voice !== FCA_VOICE_PROMPT_DEFAULT ? 'this practice\'s own voice' : 'the approved default voice',
            targets: targetCount > 0 ? `${targetCount} section target${targetCount === 1 ? '' : 's'} set by this practice` : 'the style\'s word targets',
            stems: stemCount > 0 ? `${stemCount} section${stemCount === 1 ? '' : 's'} with this practice\'s own stems` : 'the approved language stems',
        }
    }, [promptSummary.config])

    const reportEstimateOptions = useMemo(() => {
        const tocOverride = formData.fcaReportContext?.includeTableOfContents
        const coverDefaults = resolveFcaCoverDefaults({ reportConfig: reportSettings?.config })
        const assessorName = String(formData.assessorName || '').trim() || coverDefaults.assessorName
        return {
            includeTableOfContents: typeof tocOverride === 'boolean'
                ? tocOverride
                : promptSummary.config?.includeTableOfContentsByDefault !== false,
            includeSignature: Boolean(assessorName),
            appendixWordCounts: reportAppendixWordCounts(formData.assessmentSheets),
        }
    }, [formData.assessmentSheets, formData.assessorName, formData.fcaReportContext, promptSummary.config, reportSettings])

    const queueSummary = useMemo(() => buildFcaQueueSummary({
        patientName,
        formData,
        sectionPlan: buildFcaSectionPlan(formData.reportStyle),
        transcriptSummary: {
            totalCount: transcriptRows.length,
            includedCount: includedTranscriptCount,
            editedCount: transcriptRows.filter((row) => row.isEdited).length,
            pendingEvidenceCount: missingEvidenceRows.length,
        },
        fileCount: attachmentFiles.length,
        estimateOptions: reportEstimateOptions,
    }), [attachmentFiles.length, formData, includedTranscriptCount, missingEvidenceRows.length, patientName, reportEstimateOptions, transcriptRows])

    const handleNextStep = useCallback(async () => {
        if (savingDraft) return
        if (currentStep < STEPS.length - 1) {
            // Auto-save before moving to next step
            if (onSaveDraft) {
                const markdown = generateMarkdownReport(formData)
                try {
                    setSavingDraft(true)
                    await onSaveDraft(markdown, formData)
                } finally {
                    setSavingDraft(false)
                }
            }
            setCurrentStep(currentStep + 1)
        }
    }, [currentStep, formData, onSaveDraft, savingDraft])

    const handlePrevStep = useCallback(async () => {
        if (savingDraft) return
        if (currentStep > 0) {
            // Auto-save before moving to previous step
            if (onSaveDraft) {
                const markdown = generateMarkdownReport(formData)
                try {
                    setSavingDraft(true)
                    await onSaveDraft(markdown, formData)
                } finally {
                    setSavingDraft(false)
                }
            }
            setCurrentStep(currentStep - 1)
        }
    }, [currentStep, formData, onSaveDraft, savingDraft])

    const proceedWithQueue = useCallback(async () => {
        if (savingDraft) return
        const markdown = generateMarkdownReport(formData)
        // The identity block travels with the queued job only (drafts keep the plain form data):
        // the worker strips identifiers before model input, then restores known names locally in
        // the composed report. The model never receives these identifying values.
        const queueFormData = {
            ...formData,
            participantIdentity: buildParticipantIdentityBlock(
                participantSourceRows,
                { patient_name: formData.participantName },
                formData.participantSources
            ),
        }
        try {
            setSavingDraft(true)
            await onSave(markdown, queueFormData)
        } finally {
            setSavingDraft(false)
        }
        onClose()
    }, [formData, onSave, onClose, savingDraft, participantSourceRows])

    useEffect(() => {
        proceedWithQueueRef.current = proceedWithQueue
    }, [proceedWithQueue])

    // The FCA worker will not generate a report while an included transcript has no FCA summary, so
    // the builder waits here and shows progress instead of queueing into an unexplained defer.
    const handleSaveAndClose = useCallback(async () => {
        if (savingDraft || queuePreparation) return

        if (!String(formData.participantPronouns || '').trim()) {
            setCurrentFactsError('Participant pronouns are required before the report can be queued. Enter the pronouns to use (for example she/her, he/him or they/them) on the Current Facts step.')
            setCurrentStep(7)
            return
        }
        setCurrentFactsError('')

        const missingAssessmentChoices = ASSESSMENT_INSTRUMENTS.filter(
            (item) => !String(formData.assessmentStatuses?.[item.instrument] || '').trim()
        )
        const missingCompletedSheets = ASSESSMENT_INSTRUMENTS.filter(
            (item) => formData.assessmentStatuses?.[item.instrument] === 'completed'
                && !assessmentSheets.some((sheet) => sheet.instrument === item.instrument && String(sheet.content || '').trim())
        )
        if (missingAssessmentChoices.length > 0 || missingCompletedSheets.length > 0) {
            setPrepareTone('error')
            setPrepareMessage(
                missingAssessmentChoices.length > 0
                    ? 'Review the assessment step and select a status for WHODAS 2.0, CANS and FIM before queueing.'
                    : 'A completed assessment is marked, but its score sheet is not linked. Link the sheet or change its status before queueing.'
            )
            setCurrentStep(8)
            return
        }

        // Readiness depends on the transcript list, which is normally loaded when the transcript
        // step opens. Queueing straight from Review must not skip the check, so load it first.
        let rows = transcriptRows
        if (patientId && transcriptStepLoadedFor !== String(patientId)) {
            const loaded = await loadTranscriptStep({ includeTranscripts: true })
            if (loaded) {
                rows = buildTranscriptRows({
                    transcripts: loaded.transcripts || [],
                    summaries: loaded.summaries || [],
                    fca: loaded.readiness,
                    selection: transcriptSelection,
                })
            }
        }

        const missing = findTranscriptsMissingEvidence(rows)
        if (missing.length === 0) {
            await proceedWithQueue()
            return
        }

        setQueuePreparation({ startedAt: Date.now(), elapsedSeconds: 0, timedOut: false, initialMissing: missing.length })
        setPreparingSummaries(true)
        setPrepareTone('info')
        setPrepareMessage(`Preparing ${missing.length} FCA transcript summar${missing.length === 1 ? 'y' : 'ies'}\u2026`)
        await requestSummaryPreparation()
        await loadTranscriptStep()
    }, [
        loadTranscriptStep,
        assessmentSheets,
        formData.assessmentStatuses,
        formData.participantPronouns,
        patientId,
        proceedWithQueue,
        queuePreparation,
        requestSummaryPreparation,
        savingDraft,
        transcriptRows,
        transcriptSelection,
        transcriptStepLoadedFor,
    ])

    const handleCloseWithSave = useCallback(async () => {
        if (savingDraft) return

        if (onSaveDraft) {
            const markdown = generateMarkdownReport(formData)
            try {
                setSavingDraft(true)
                await onSaveDraft(markdown, formData)
            } finally {
                setSavingDraft(false)
            }
        }

        onClose()
    }, [formData, onClose, onSaveDraft, savingDraft])

    const isLastStep = currentStep === STEPS.length - 1

    useEffect(() => {
        if (!isLastStep) {
            const timeoutId = window.setTimeout(() => {
                setShowQueueActionsMenu(false)
            }, 0)
            return () => window.clearTimeout(timeoutId)
        }
    }, [isLastStep])

    if (loading) {
        return (
            <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-blue-50 to-teal-50">
                <div className="text-center">
                    <div className="inline-flex h-12 w-12 animate-spin rounded-full border-4 border-gray-300 border-t-blue-500 mb-4" />
                    <p className="text-gray-600 font-medium">Loading patient data...</p>
                </div>
            </div>
        )
    }

    return (
        <div className="w-full h-full flex flex-col bg-gradient-to-br from-blue-50 to-teal-50">
            {/* Header */}
            <div className="border-b border-gray-200 bg-white/80 backdrop-blur px-6 py-4 shadow-sm">
                <div className="flex items-center justify-between gap-4">
                    <div className="flex-1">
                        <h1 className="text-2xl font-bold text-gray-900">{step.title}</h1>
                        <p className="mt-1 text-sm text-gray-600">Building NDIS-FCA for {patientName || 'the participant'}</p>
                        {patientNotes && (
                            <p className="mt-2 text-xs font-medium text-emerald-700 bg-emerald-50 inline-block px-2 py-1 rounded">
                                ✓ Loaded from clinical notes
                            </p>
                        )}
                    </div>
                    <button
                        onClick={handleCloseWithSave}
                        disabled={savingDraft}
                        className="text-gray-500 hover:text-gray-700 font-medium text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        ✕ Close
                    </button>
                </div>

                {/* Progress Bar */}
                <div className="mt-4 flex items-center gap-2">
                    <div className="flex-1 h-2 bg-gray-200 rounded-full overflow-hidden">
                        <div
                            className="h-full bg-gradient-to-r from-blue-500 to-teal-500 transition-all duration-300"
                            style={{ width: `${((currentStep + 1) / STEPS.length) * 100}%` }}
                        />
                    </div>
                    <span className="text-xs font-medium text-gray-600 whitespace-nowrap">
                        Step {currentStep + 1} of {STEPS.length}
                    </span>
                </div>
            </div>

            {/* Main Content */}
            <div className="flex-1 overflow-auto">
                <div className={`mx-auto px-6 py-8 ${currentStep === 7 ? 'max-w-6xl' : 'max-w-2xl'}`}>
                    {/* Step Content */}
                    {currentStep === 0 && (
                        <div className="space-y-6">
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <h2 className="text-lg font-semibold text-gray-900 mb-4">Welcome to the FCA Report Builder</h2>
                                <p className="text-gray-700 mb-4">
                                    This guided tool will help you build a comprehensive NDIS Functional Capacity Assessment report. We&apos;ll walk through each section step by step.
                                </p>
                                <div className="mt-6 p-4 bg-blue-50 rounded border border-blue-200">
                                    <p className="text-sm font-medium text-blue-900">What&apos;s included:</p>
                                    <ul className="mt-2 text-sm text-blue-800 space-y-1">
                                        <li>✓ Participant demographics</li>
                                        <li>✓ Background and history</li>
                                        <li>✓ Functional concerns and limitations</li>
                                        <li>✓ Diagnosis and medical context</li>
                                        <li>✓ Functional capacity assessment</li>
                                        <li>✓ Interventions and supports</li>
                                        <li>✓ Goals and objectives</li>
                                    </ul>
                                </div>
                            </div>

                            <FcaReferenceCard />
                        </div>
                    )}

                    {currentStep === 1 && (
                        <div className="space-y-6">
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm space-y-4">
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">
                                        Participant Name *
                                    </label>
                                    <input
                                        type="text"
                                        value={formData.participantName}
                                        onChange={(e) => handleInputChange('participantName', e.target.value)}
                                        className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        placeholder="First and Last Name"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">NDIS Number</label>
                                    <input
                                        type="text"
                                        value={formData.ndisNumber}
                                        onChange={(e) => handleInputChange('ndisNumber', e.target.value)}
                                        className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        placeholder="e.g., 123456789"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">Date of Birth</label>
                                    <AustralianDateInput
                                        value={formData.dateOfBirth}
                                        onChange={(next) => handleInputChange('dateOfBirth', next)}
                                        className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">Address</label>
                                    <input
                                        type="text"
                                        value={formData.address}
                                        onChange={(e) => handleInputChange('address', e.target.value)}
                                        className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        placeholder="Street address"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">Plan Nominee</label>
                                    <input
                                        type="text"
                                        value={formData.planNominee}
                                        onChange={(e) => handleInputChange('planNominee', e.target.value)}
                                        className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        placeholder="Name and contact email"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">Plan Manager</label>
                                    <input
                                        type="text"
                                        value={formData.planManager}
                                        onChange={(e) => handleInputChange('planManager', e.target.value)}
                                        className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        placeholder="Manager details"
                                    />
                                </div>
                                <div>
                                    <label className="block text-sm font-medium text-gray-700 mb-2">Funding Source</label>
                                    <input
                                        type="text"
                                        value={formData.fundingSource}
                                        onChange={(e) => handleInputChange('fundingSource', e.target.value)}
                                        className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                        placeholder="e.g., NDIS"
                                    />
                                </div>
                                <div className="grid gap-4 sm:grid-cols-2">
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">Support Coordinator</label>
                                        <input
                                            type="text"
                                            value={formData.supportCoordinator}
                                            onChange={(e) => handleInputChange('supportCoordinator', e.target.value)}
                                            className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                            placeholder="e.g., Yes / No"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">Interpreter Required</label>
                                        <input
                                            type="text"
                                            value={formData.interpreterRequired}
                                            onChange={(e) => handleInputChange('interpreterRequired', e.target.value)}
                                            className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                            placeholder="e.g., No"
                                        />
                                    </div>
                                </div>
                                <p className="text-xs text-gray-500">
                                    Name, NDIS number, date of birth, address and contact details are stored on the
                                    report but are never sent to the AI. Everything else on this step is context the
                                    worker may use.
                                </p>
                            </div>

                            <ParticipantSourcesPanel
                                rows={participantSourceRowsForStep(2)}
                                selection={formData.participantSources}
                                onToggle={handleParticipantSourceToggle}
                            />
                        </div>
                    )}

                    {currentStep === 2 && (
                        <div className="space-y-6">
                            <ParticipantSourcesPanel
                                rows={participantSourceRowsForStep(3)}
                                selection={formData.participantSources}
                                onToggle={handleParticipantSourceToggle}
                            />
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <label className="block text-sm font-medium text-gray-700 mb-2">
                                    Background Summary
                                </label>
                                <SummaryTextarea
                                    value={formData.backgroundSummary}
                                    onChange={(e) => handleInputChange('backgroundSummary', e.target.value)}
                                    placeholder="Describe the participant&apos;s background, including relevant history, life context, and key life events that inform their current situation..."
                                />
                                <div className="mt-4 grid gap-4 sm:grid-cols-2">
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">Accident Date</label>
                                        <input
                                            type="text"
                                            value={formData.accidentDate}
                                            onChange={(e) => handleInputChange('accidentDate', e.target.value)}
                                            className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                            placeholder="Only for TAC participants"
                                        />
                                    </div>
                                    <div>
                                        <label className="block text-sm font-medium text-gray-700 mb-2">Referrer Relationship</label>
                                        <input
                                            type="text"
                                            value={formData.referrerRelationship}
                                            onChange={(e) => handleInputChange('referrerRelationship', e.target.value)}
                                            className="w-full px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                            placeholder="e.g., Support Coordinator"
                                        />
                                    </div>
                                </div>
                                <p className="mt-2 text-xs text-gray-500">
                                    Tip: Focus on what&apos;s relevant to their functional capacity and NDIS support needs.
                                </p>
                            </div>
                        </div>
                    )}

                    {currentStep === 3 && (
                        <div className="space-y-6">
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <p className="text-sm text-gray-600 mb-4">
                                    Select or describe the participant&apos;s current functional concerns. You can add or remove items as needed.
                                    Suggestions from the FCA Analyst and clinical notes are already listed below and tagged Suggested — remove any that do not apply.
                                </p>
                                {pendingSuggestedConcerns.length > 0 && (
                                    <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded">
                                        <p className="text-xs font-medium text-blue-900 mb-2">💡 Suggested from the FCA Analyst and clinical notes (click to add):</p>
                                        <div className="flex flex-wrap gap-2">
                                            {pendingSuggestedConcerns.map((concern) => (
                                                <button
                                                    key={concern}
                                                    onClick={() => handleToggleSuggestion('concerns', concern)}
                                                    className="text-xs px-2 py-1 rounded transition-colors bg-blue-100 text-blue-800 hover:bg-blue-200"
                                                >
                                                    {concern}
                                                </button>
                                            ))}
                                        </div>
                                    </div>
                                )}
                                <div className="space-y-3">
                                    {formData.concerns.map((concern, idx) => (
                                        <div key={idx} className="flex items-center gap-2">
                                            <input
                                                type="text"
                                                value={concern}
                                                onChange={(e) => handleArrayChange('concerns', idx, e.target.value)}
                                                className="min-w-0 flex-1 px-4 py-2 rounded-md border border-gray-300 focus:ring-2 focus:ring-blue-500 focus:border-transparent"
                                                placeholder={suggestedConcerns[idx] || COMMON_CONCERNS[idx] || 'Enter a concern'}
                                                list={`concerns-list-${idx}`}
                                            />
                                            {concernSuggestionKeys.has(concernSuggestionKey(concern)) && (
                                                <span
                                                    className="shrink-0 whitespace-nowrap rounded bg-blue-100 px-2 py-1 text-[11px] font-medium text-blue-800"
                                                    title="Suggested by the FCA Analyst and clinical notes. Editing this wording removes the tag."
                                                >
                                                    Suggested
                                                </span>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => handleRemoveArrayItem('concerns', idx)}
                                                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-lg leading-none text-gray-400 hover:bg-gray-100 hover:text-gray-700"
                                                aria-label={`Remove ${concern || 'this concern'}`}
                                                title="Remove"
                                            >
                                                ×
                                            </button>
                                            <datalist id={`concerns-list-${idx}`}>
                                                {[...new Set([...suggestedConcerns, ...COMMON_CONCERNS])].map((item) => (
                                                    <option key={item} value={item} />
                                                ))}
                                            </datalist>
                                        </div>
                                    ))}
                                </div>
                                <button
                                    onClick={() => handleAddArrayItem('concerns')}
                                    className="mt-4 text-sm font-medium text-blue-600 hover:text-blue-700"
                                >
                                    + Add another concern
                                </button>
                            </div>
                        </div>
                    )}

                    {currentStep === 4 && (
                        <div className="space-y-6">
                            <ParticipantSourcesPanel
                                rows={participantSourceRowsForStep(5)}
                                selection={formData.participantSources}
                                onToggle={handleParticipantSourceToggle}
                            />
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <label className="block text-sm font-medium text-gray-700 mb-2">
                                    Diagnosis Summary
                                </label>
                                <SummaryTextarea
                                    value={formData.diagnosisSummary}
                                    onChange={(e) => handleInputChange('diagnosisSummary', e.target.value)}
                                    placeholder="Describe the participant's diagnosis, medical history, and how their condition affects their daily functioning and NDIS support needs..."
                                />
                                <p className="mt-2 text-xs text-gray-500">
                                    Include relevant medical information that informs the FCA.
                                </p>
                            </div>
                        </div>
                    )}

                    {currentStep === 5 && (
                        <div className="space-y-6">
                            <p className="text-sm text-gray-600">
                                The FCA Analyst and clinical notes identify interventions and supports in two
                                categories: supports already <strong>addressed</strong>, and new or increased
                                supports being <strong>recommended</strong>. Both feed into the report as their
                                own section. Suggestions from them are already listed below and tagged
                                Suggested — edit or remove any that do not apply.
                            </p>
                            <InterventionCategoryEditor
                                field="currentInterventions"
                                title="Addressed"
                                description="Supports and interventions already in place for the participant."
                                emptyPlaceholder="Enter a support already in place"
                                values={Array.isArray(formData.currentInterventions) ? formData.currentInterventions : []}
                                suggestions={suggestedAddressedInterventions}
                                justificationMap={analysisAddressedInterventionJustificationMap}
                                accent="sky"
                                onArrayChange={handleArrayChange}
                                onAddItem={handleAddArrayItem}
                                onRemoveItem={handleRemoveArrayItem}
                                onToggleSuggestion={handleToggleSuggestion}
                                onShowJustification={setInterventionInfoSuggestion}
                            />
                            <InterventionCategoryEditor
                                field="recommendedInterventions"
                                title="Recommended"
                                description="New or increased supports being recommended for the participant."
                                emptyPlaceholder="Enter a recommended support"
                                values={Array.isArray(formData.recommendedInterventions) ? formData.recommendedInterventions : []}
                                suggestions={suggestedInterventions}
                                justificationMap={analysisInterventionJustificationMap}
                                accent="emerald"
                                onArrayChange={handleArrayChange}
                                onAddItem={handleAddArrayItem}
                                onRemoveItem={handleRemoveArrayItem}
                                onToggleSuggestion={handleToggleSuggestion}
                                onShowJustification={setInterventionInfoSuggestion}
                            />

                            {interventionInfoSuggestion && (
                                <div
                                    className="fixed inset-0 z-[70] flex items-center justify-center bg-gray-900/50 p-4"
                                    role="dialog"
                                    aria-modal="true"
                                    aria-label="Intervention justification"
                                    onClick={() => setInterventionInfoSuggestion(null)}
                                >
                                    <div
                                        className="w-full max-w-lg rounded-lg border border-gray-300 bg-white shadow-2xl"
                                        onClick={(event) => event.stopPropagation()}
                                    >
                                        <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
                                            <span className="text-sm font-semibold text-gray-900">{interventionInfoSuggestion.intervention}</span>
                                            <button
                                                type="button"
                                                onClick={() => setInterventionInfoSuggestion(null)}
                                                className="rounded-md border border-gray-300 px-2 py-1 text-xs font-medium text-gray-600 hover:bg-gray-50"
                                            >
                                                Close
                                            </button>
                                        </div>
                                        <div className="p-4">
                                            <p className="text-sm text-gray-700">{interventionInfoSuggestion.justification}</p>
                                        </div>
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {currentStep === 6 && (
                        <div className="space-y-6">
                            <ParticipantSourcesPanel
                                title="Stored participant goals"
                                rows={participantSourceRowsForStep(7)}
                                selection={formData.participantSources}
                                onToggle={handleParticipantSourceToggle}
                            />
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <p className="text-sm text-gray-600 mb-4">
                                    List the participant&apos;s goals and objectives for their NDIS plan.
                                </p>
                                {intakeGoals.length > 0 && formData.goals.some((goal) => intakeGoals.includes(String(goal || '').trim())) && (
                                    <p className="mb-4 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">
                                        Pre-filled {intakeGoals.length} goal{intakeGoals.length === 1 ? '' : 's'} from the participant&apos;s stored NDIS goals in the Clinical Profile or intake form — edit or remove any that are not relevant.
                                    </p>
                                )}
                                <div className="space-y-3">
                                    {formData.goals.map((goal, idx) => (
                                        <AutoResizeTextarea
                                            key={idx}
                                            value={goal}
                                            onChange={(nextValue) => handleArrayChange('goals', idx, nextValue)}
                                            suggestions={COMMON_GOALS}
                                            placeholder={COMMON_GOALS[idx] || 'Enter a goal/objective'}
                                        />
                                    ))}
                                </div>
                                <button
                                    onClick={() => handleAddArrayItem('goals')}
                                    className="mt-4 text-sm font-medium text-blue-600 hover:text-blue-700"
                                >
                                    + Add goal
                                </button>
                            </div>
                        </div>
                    )}

                    {currentStep === 7 && (
                        <div className="grid items-start gap-6 lg:grid-cols-2">
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <h3 className="text-sm font-semibold text-gray-900">Current facts and request</h3>
                                <p className="mt-1 text-xs text-gray-600">
                                    These clinician-confirmed facts become the canonical record used by every report section.
                                </p>
                                {currentFactsError && (
                                    <p className="mt-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                                        {currentFactsError}
                                    </p>
                                )}

                                <div className="mt-4 grid gap-3 md:grid-cols-2">
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">
                                            Participant pronouns <span className="text-rose-600" aria-hidden="true">*</span>
                                        </span>
                                        <input
                                            value={formData.participantPronouns}
                                            onChange={(event) => handleInputChange('participantPronouns', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="e.g. she/her, he/him, they/them"
                                            required
                                        />
                                        <span className="mt-1 block text-[11px] text-gray-500">
                                            Required before queueing. Enter the pronouns to use consistently throughout the report.
                                        </span>
                                    </label>
                                    <label className="block md:col-span-2">
                                        <span className="text-xs font-medium text-gray-700">Current hospital / rehab status</span>
                                        <input
                                            value={formData.currentHospitalStatus}
                                            onChange={(event) => handleInputChange('currentHospitalStatus', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="Include relevant dates and current status"
                                        />
                                    </label>
                                    {[
                                        ['feedingAssistance', 'Feeding assistance'],
                                        ['communicationStatus', 'Communication / access method'],
                                        ['transferAssistance', 'Transfer assistance'],
                                        ['bedAndPositioning', 'Bed and positioning'],
                                        ['equipmentStatus', 'Current equipment status'],
                                        ['homeModificationStatus', 'Home modifications / quotes'],
                                        ['fallsHistory', 'Falls history and count'],
                                    ].map(([key, label]) => (
                                        <label key={key} className="block">
                                            <span className="text-xs font-medium text-gray-700">{label}</span>
                                            <textarea
                                                rows={2}
                                                value={formData[key]}
                                                onChange={(event) => handleInputChange(key, event.target.value)}
                                                className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            />
                                        </label>
                                    ))}
                                </div>

                                <div className="mt-4 rounded-md border border-teal-200 bg-teal-50 p-3">
                                    <p className="text-xs font-semibold text-teal-900">Funding request</p>
                                    {(Array.isArray(formData.fundingRequests) ? formData.fundingRequests : []).map((request, index) => (
                                        <div key={`funding-request-${index}`} className="mt-2 grid gap-2 md:grid-cols-2">
                                            <label className="block">
                                                <span className="text-[11px] font-medium text-teal-900">Support requested</span>
                                                <input
                                                    value={request.support}
                                                    onChange={(event) => {
                                                        const requests = [...formData.fundingRequests]
                                                        requests[index] = { ...requests[index], support: event.target.value }
                                                        handleInputChange('fundingRequests', requests)
                                                    }}
                                                    className="mt-1 w-full rounded-md border border-teal-200 px-2 py-1.5 text-sm"
                                                />
                                            </label>
                                            <label className="block">
                                                <span className="text-[11px] font-medium text-teal-900">Current schedule</span>
                                                <input
                                                    value={request.currentSchedule}
                                                    onChange={(event) => {
                                                        const requests = [...formData.fundingRequests]
                                                        requests[index] = { ...requests[index], currentSchedule: event.target.value }
                                                        handleInputChange('fundingRequests', requests)
                                                    }}
                                                    className="mt-1 w-full rounded-md border border-teal-200 px-2 py-1.5 text-sm"
                                                />
                                            </label>
                                            <label className="block">
                                                <span className="text-[11px] font-medium text-teal-900">Requested schedule</span>
                                                <input
                                                    value={request.requestedSchedule}
                                                    onChange={(event) => {
                                                        const requests = [...formData.fundingRequests]
                                                        requests[index] = { ...requests[index], requestedSchedule: event.target.value }
                                                        handleInputChange('fundingRequests', requests)
                                                    }}
                                                    className="mt-1 w-full rounded-md border border-teal-200 px-2 py-1.5 text-sm"
                                                />
                                            </label>
                                            <label className="block">
                                                <span className="text-[11px] font-medium text-teal-900">Rationale</span>
                                                <input
                                                    value={request.rationale}
                                                    onChange={(event) => {
                                                        const requests = [...formData.fundingRequests]
                                                        requests[index] = { ...requests[index], rationale: event.target.value }
                                                        handleInputChange('fundingRequests', requests)
                                                    }}
                                                    className="mt-1 w-full rounded-md border border-teal-200 px-2 py-1.5 text-sm"
                                                />
                                            </label>
                                        </div>
                                    ))}
                                    <button
                                        type="button"
                                        onClick={() => handleInputChange('fundingRequests', [
                                            ...(formData.fundingRequests || []),
                                            { support: '', currentSchedule: '', requestedSchedule: '', rationale: '' },
                                        ])}
                                        className="mt-2 rounded-md border border-teal-300 bg-white px-2.5 py-1.5 text-xs font-medium text-teal-800"
                                    >
                                        Add another request
                                    </button>
                                    <p className="mt-2 text-[11px] text-teal-800">
                                        The generated wording can also be edited manually in the report editor after generation.
                                    </p>
                                </div>
                            </div>

                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <div>
                                    <h3 className="text-sm font-semibold text-gray-900">Report details</h3>
                                    <p className="mt-1 text-xs text-gray-600">
                                        The critical participant and assessment details printed on page two of the report.
                                    </p>
                                </div>

                                <div className="mt-4 grid gap-3 md:grid-cols-2">
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Participant</span>
                                        <input
                                            value={formData.participantName}
                                            onChange={(event) => handleInputChange('participantName', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="First and Last Name"
                                        />
                                    </label>
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">NDIS participant number</span>
                                        <input
                                            value={formData.ndisNumber}
                                            onChange={(event) => handleInputChange('ndisNumber', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="e.g., 123456789"
                                        />
                                    </label>
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Date of birth</span>
                                        <AustralianDateInput
                                            value={formData.dateOfBirth}
                                            onChange={(next) => handleInputChange('dateOfBirth', next)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                        />
                                    </label>
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Address</span>
                                        <input
                                            value={formData.address}
                                            onChange={(event) => handleInputChange('address', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="Street address"
                                        />
                                    </label>
                                    {[
                                        ['diagnosisSummary', 'Primary disability', "Describe the participant's primary disability and diagnosis"],
                                        ['secondaryDisability', 'Secondary disability', 'Secondary disability or condition, if any'],
                                        ['currentNdisPlan', 'Current NDIS plan', 'e.g. plan dates, goals and funding categories'],
                                        ['currentSupportSchedule', 'Currently funded core supports', 'e.g. 6 hours/day: 4 hours morning + 2 hours afternoon'],
                                        ['supportRequested', 'Support requested', 'Defaults to the funding request on the left when left blank'],
                                        ['informalSupport', 'Informal support', 'e.g. who provides informal care and what they do'],
                                    ].map(([key, label, placeholder]) => (
                                        <label key={key} className="block md:col-span-2">
                                            <span className="text-xs font-medium text-gray-700">{label}</span>
                                            <textarea
                                                rows={2}
                                                value={formData[key] || ''}
                                                onChange={(event) => handleInputChange(key, event.target.value)}
                                                className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                                placeholder={placeholder}
                                            />
                                        </label>
                                    ))}
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Plan management</span>
                                        <input
                                            value={formData.planManagement || ''}
                                            onChange={(event) => handleInputChange('planManagement', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="e.g. Self-managed, Plan-managed or NDIA-managed"
                                        />
                                    </label>
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Support coordinator</span>
                                        <input
                                            value={formData.supportCoordinator}
                                            onChange={(event) => handleInputChange('supportCoordinator', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="e.g. Yes / No or coordinator details"
                                        />
                                    </label>
                                    <label className="block md:col-span-2">
                                        <span className="text-xs font-medium text-gray-700">Assessing Occupational Therapist</span>
                                        <input
                                            value={formData.assessorName || ''}
                                            onChange={(event) => handleInputChange('assessorName', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="e.g. Kate O'Callaghan"
                                        />
                                        <input
                                            value={formData.assessorCredentials || ''}
                                            onChange={(event) => handleInputChange('assessorCredentials', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="Credentials, e.g. Occupational Therapist · AHPRA registered"
                                        />
                                    </label>
                                    <div className="block md:col-span-2">
                                        <span className="text-xs font-medium text-gray-700">Assessment dates</span>
                                        <div className="mt-1 max-h-40 overflow-y-auto rounded-md border border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-700 [&_li]:mb-1 [&_ul]:list-disc [&_ul]:pl-4">
                                            {formData.appointmentHistory ? (
                                                <div
                                                    dangerouslySetInnerHTML={{
                                                        __html: formatAppointmentHistoryLines(formData.appointmentHistory, {
                                                            timeZone: reportSettings?.timeZone || 'Australia/Sydney',
                                                        }),
                                                    }}
                                                />
                                            ) : (
                                                <p className="text-gray-500">No appointments recorded yet.</p>
                                            )}
                                        </div>
                                    </div>
                                </div>

                                <div className="mt-5 flex justify-end border-t border-gray-200 pt-4">
                                    <button
                                        type="button"
                                        onClick={() => handlePreviewFrontPages('details')}
                                        disabled={frontPagesPreviewLoading}
                                        className="rounded-md border border-teal-300 bg-white px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-50 disabled:cursor-not-allowed disabled:opacity-60"
                                    >
                                        Preview
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {currentStep === 8 && (
                        <div className="space-y-6">
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <h3 className="text-sm font-semibold text-gray-900">Standardised assessments</h3>
                                <p className="mt-1 max-w-2xl text-xs text-gray-600">
                                    Link the score sheet for each assessment. Anything the participant already has a draft
                                    for is linked automatically — use Change to choose a different sheet. A linked sheet is
                                    quoted in the sections that interpret measures and in the executive summary, and
                                    reproduced unedited in the report&apos;s appendix.
                                </p>

                                {!patientId && (
                                    <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                                        This report is not linked to a stored participant yet, so drafts, files and uploads are unavailable.
                                    </p>
                                )}
                                {assessmentSheetsError && (
                                    <p className="mt-3 rounded-md border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">{assessmentSheetsError}</p>
                                )}

                                <div className="mt-4 space-y-3">
                                    {ASSESSMENT_INSTRUMENTS.map((item) => {
                                        const linked = sheetForInstrument(item.instrument)
                                        const drafts = assessmentDrafts.filter((draft) => String(draft?.summaryStyle || '') === item.summaryStyle)
                                        const busy = assessmentSheetBusy === item.instrument
                                        const changing = assessmentChangeFor === item.instrument
                                        const status = String(formData.assessmentStatuses?.[item.instrument] || '')

                                        return (
                                            <div key={item.key} className="rounded-md border border-gray-200 bg-gray-50 px-3 py-3">
                                                <div className="flex flex-wrap items-start justify-between gap-2">
                                                    <div>
                                                        <p className="text-base font-semibold text-gray-900">{item.instrument}</p>
                                                        <p className="mt-0.5 text-sm text-gray-600">{item.hint}</p>
                                                    </div>
                                                    {linked && (
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                setAssessmentChangeFor('')
                                                                setAssessmentSheet(item.instrument, null)
                                                            }}
                                                            className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-sm font-medium text-gray-700 hover:bg-gray-50"
                                                        >
                                                            Remove
                                                        </button>
                                                    )}
                                                </div>

                                                {linked && (
                                                    <div className="mt-2">
                                                        <p className="text-sm text-gray-700">Linked: {linked.source || 'score sheet'}</p>
                                                        <div className="mt-1 flex flex-wrap items-center gap-3">
                                                            <button
                                                                type="button"
                                                                onClick={() => setAssessmentSheetPreview({
                                                                    instrument: item.instrument,
                                                                    source: linked.source,
                                                                    content: linked.content,
                                                                })}
                                                                className="text-sm font-medium text-blue-700 hover:underline"
                                                            >
                                                                Read the score sheet
                                                            </button>
                                                            <button
                                                                type="button"
                                                                onClick={() => setAssessmentChangeFor(changing ? '' : item.instrument)}
                                                                className="text-sm font-medium text-blue-700 hover:underline"
                                                            >
                                                                {changing ? 'Keep the current sheet' : 'Change'}
                                                            </button>
                                                        </div>
                                                        {linked.auto && !changing && (
                                                            <p className="mt-1 text-xs text-gray-500">
                                                                Linked automatically from the latest draft. Choose Change to use a different sheet.
                                                            </p>
                                                        )}
                                                    </div>
                                                )}
                                                {(!linked || changing) && (
                                                    <div className="mt-2 space-y-2">
                                                        {drafts.length === 0 && (
                                                            <p className="text-sm text-gray-600">No assessment from the {assessmentDraftAuthor(item)} for this participant yet.</p>
                                                        )}

                                                        {drafts.length === 1 && (
                                                            <button
                                                                type="button"
                                                                onClick={() => linkAssessmentDraft(item, drafts[0])}
                                                                className="block w-full rounded-md border border-blue-300 bg-blue-50 px-3 py-2 text-left hover:bg-blue-100"
                                                            >
                                                                <span className="block text-sm font-medium text-blue-700">
                                                                    {changing
                                                                        ? `Replace with the assessment from the ${assessmentDraftAuthor(item)}`
                                                                        : `Use the assessment from the ${assessmentDraftAuthor(item)}`}
                                                                </span>
                                                                <span className="mt-0.5 block truncate text-xs font-normal text-blue-700/80">
                                                                    {[describeAssessmentDraftTime(drafts[0]), describeAssessmentDraftGist(drafts[0])].filter(Boolean).join(' · ')}
                                                                </span>
                                                            </button>
                                                        )}

                                                        {/* More than one draft: a picker rather than a stack of buttons, which
                                                            grows unbounded when a participant is summarised repeatedly. */}
                                                        {drafts.length > 1 && (
                                                            <select
                                                                value=""
                                                                disabled={busy}
                                                                aria-label={`Choose an assessment from the ${assessmentDraftAuthor(item)} to link`}
                                                                onChange={(event) => {
                                                                    const index = Number(event.target.value)
                                                                    event.target.value = ''
                                                                    if (Number.isInteger(index) && drafts[index]) linkAssessmentDraft(item, drafts[index])
                                                                }}
                                                                className="w-full min-w-0 rounded-md border border-blue-300 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 disabled:opacity-60"
                                                            >
                                                                <option value="">
                                                                    {`Choose an assessment from the ${assessmentDraftAuthor(item)} (${drafts.length} available)`}
                                                                </option>
                                                                {drafts.map((draft, index) => {
                                                                    const timeLabel = describeAssessmentDraftTime(draft) || 'Undated draft'
                                                                    const gist = describeAssessmentDraftGist(draft, 70)
                                                                    return (
                                                                        <option key={draft?.id ?? index} value={String(index)}>
                                                                            {gist ? `${timeLabel} · ${gist}` : timeLabel}
                                                                        </option>
                                                                    )
                                                                })}
                                                            </select>
                                                        )}

                                                        <div className="flex flex-wrap items-center gap-2">
                                                            <select
                                                                value=""
                                                                disabled={!patientId || busy || patientFiles.length === 0}
                                                                onChange={(event) => {
                                                                    const fileId = event.target.value
                                                                    event.target.value = ''
                                                                    if (fileId) linkAssessmentFile(item.instrument, fileId)
                                                                }}
                                                                className="min-w-0 flex-1 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm disabled:opacity-60"
                                                            >
                                                                <option value="">
                                                                    {patientFilesLoading ? 'Loading files...' : 'Link a score sheet from the participant\'s files'}
                                                                </option>
                                                                {patientFiles.map((file) => (
                                                                    <option key={file.id} value={file.id}>{file.file_name || `File ${file.id}`}</option>
                                                                ))}
                                                            </select>

                                                            <label
                                                                className={`inline-flex shrink-0 items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium ${busy || !patientId
                                                                    ? 'cursor-not-allowed border-gray-200 bg-gray-100 text-gray-400'
                                                                    : 'cursor-pointer border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                                                                    }`}
                                                            >
                                                                {busy ? 'Reading...' : 'Upload'}
                                                                <input
                                                                    type="file"
                                                                    className="hidden"
                                                                    disabled={busy || !patientId}
                                                                    onChange={(event) => {
                                                                        const file = event.target.files?.[0]
                                                                        event.target.value = ''
                                                                        if (file) uploadAssessmentSheet(item.instrument, file)
                                                                    }}
                                                                />
                                                            </label>
                                                        </div>

                                                        {/* Drafts are queued when a transcript completes, so a participant whose
                                                            transcript predates the agent being switched on has no draft to link.
                                                            This asks the agent to run again from the builder. */}
                                                        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-200 pt-2">
                                                            <p className="text-sm text-gray-600">
                                                                {drafts.length > 0
                                                                    ? `Ask for a newer assessment from the latest transcript.`
                                                                    : `Ask the ${assessmentDraftAuthor(item)} to draft one from the latest transcript.`}
                                                            </p>
                                                            <button
                                                                type="button"
                                                                onClick={() => requestAssessmentDraft(item)}
                                                                disabled={!patientId || assessmentDraftBusy === item.instrument || assessmentDraftAwaiting === item.instrument}
                                                                className="shrink-0 rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60"
                                                            >
                                                                {assessmentDraftBusy === item.instrument
                                                                    ? 'Asking...'
                                                                    : assessmentDraftAwaiting === item.instrument
                                                                        ? 'Drafting...'
                                                                        : `Ask the ${assessmentDraftAuthor(item)}`}
                                                            </button>
                                                        </div>

                                                        {/* No template linked anywhere yet: choose one for the practice, or
                                                            accept the generic structure, before a draft is spent. */}
                                                        {assessmentTemplatePrompt?.instrument === item.instrument && (
                                                            <div className="space-y-2 rounded-md border border-amber-200 bg-amber-50 px-2.5 py-2">
                                                                <p className="text-sm text-amber-900">{assessmentTemplatePrompt.message}</p>
                                                                {assessmentTemplatePrompt.templates.length > 0 ? (
                                                                    <select
                                                                        value={assessmentTemplateChoice}
                                                                        onChange={(event) => setAssessmentTemplateChoice(event.target.value)}
                                                                        aria-label={`Template for the ${assessmentDraftAuthor(item)}`}
                                                                        className="w-full min-w-0 rounded-md border border-amber-300 bg-white px-3 py-2 text-sm"
                                                                    >
                                                                        <option value="">Select a template from the practice library</option>
                                                                        {assessmentTemplatePrompt.templates.map((template) => (
                                                                            <option key={template.id} value={template.id}>{template.name}</option>
                                                                        ))}
                                                                    </select>
                                                                ) : (
                                                                    <p className="text-sm text-amber-900">
                                                                        This practice&rsquo;s Template Library has no templates yet. Add one in Report Settings, or draft without a template.
                                                                    </p>
                                                                )}
                                                                <div className="flex flex-wrap items-center gap-2">
                                                                    <button
                                                                        type="button"
                                                                        disabled={!assessmentTemplateChoice || assessmentDraftBusy === item.instrument}
                                                                        onClick={() => requestAssessmentDraft(item, { templateId: assessmentTemplateChoice })}
                                                                        className="rounded-md border border-amber-400 bg-white px-3 py-2 text-sm font-medium text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-60"
                                                                    >
                                                                        Use this template for every participant
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        disabled={assessmentDraftBusy === item.instrument}
                                                                        onClick={() => requestAssessmentDraft(item, { withoutTemplate: true })}
                                                                        className="rounded-md px-3 py-2 text-sm font-medium text-amber-900 underline-offset-2 hover:underline disabled:opacity-60"
                                                                    >
                                                                        Draft without a template
                                                                    </button>
                                                                    <button
                                                                        type="button"
                                                                        onClick={() => setAssessmentTemplatePrompt(null)}
                                                                        className="rounded-md px-3 py-2 text-sm text-gray-600 hover:text-gray-900"
                                                                    >
                                                                        Cancel
                                                                    </button>
                                                                </div>
                                                            </div>
                                                        )}

                                                        {assessmentDraftNotices[item.instrument] && (
                                                            <p className={`rounded-md border px-3 py-2 text-sm ${assessmentDraftNotices[item.instrument].tone === 'error'
                                                                ? 'border-rose-200 bg-rose-50 text-rose-800'
                                                                : assessmentDraftNotices[item.instrument].tone === 'success'
                                                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                                                    : 'border-blue-200 bg-blue-50 text-blue-800'
                                                                }`}>
                                                                {assessmentDraftNotices[item.instrument].message}
                                                            </p>
                                                        )}
                                                    </div>
                                                )}

                                                <label className="mt-3 block border-t border-gray-200 pt-3">
                                                    <span className="text-sm font-semibold text-gray-700">Status in this report</span>
                                                    <select
                                                        value={status}
                                                        onChange={(event) => {
                                                            const nextStatus = event.target.value
                                                            setFormData((prev) => ({
                                                                ...prev,
                                                                assessmentStatuses: {
                                                                    ...(prev.assessmentStatuses || {}),
                                                                    [item.instrument]: nextStatus,
                                                                },
                                                            }))
                                                        }}
                                                        className="mt-1 w-full rounded-md border border-gray-300 bg-white px-3 py-2 text-sm"
                                                    >
                                                        <option value="">Choose after reviewing the evidence</option>
                                                        <option value="completed">Completed for this report</option>
                                                        <option value="not-completed">Not completed</option>
                                                        <option value="unavailable">Completed elsewhere / unavailable</option>
                                                    </select>
                                                    <span className="mt-1 block text-xs text-gray-600">
                                                        {linked
                                                            ? 'A score sheet is linked. Confirm that it should be used for this report.'
                                                            : 'Link a score sheet above if completed, or select why no sheet is included.'}
                                                    </span>
                                                </label>
                                                {status === 'completed' && !linked && (
                                                    <p className="mt-1 text-sm text-amber-700">
                                                        Link or upload the completed score sheet before queueing.
                                                    </p>
                                                )}
                                            </div>
                                        )
                                    })}
                                </div>
                            </div>
                        </div>
                    )}

                    {currentStep === 9 && (
                        <div className="space-y-6">
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div>
                                        <h3 className="text-sm font-semibold text-gray-900">Attached files</h3>
                                        <p className="mt-1 max-w-2xl text-xs text-gray-600">
                                            Attach documents from this participant&apos;s file store to the report context. Text, CSV, JSON
                                            and DOCX files have their contents added to the context; other file types are attached by name only.
                                            Consultations reach the report through their transcript summaries, so recordings are not
                                            listed here.
                                        </p>
                                    </div>
                                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                                        {recordingFileCount > 0 && (
                                            <button
                                                type="button"
                                                onClick={() => setShowRecordingFiles((prev) => !prev)}
                                                className="rounded-md border border-gray-300 bg-white px-3 py-2 text-xs font-medium text-gray-600 hover:bg-gray-50"
                                            >
                                                {showRecordingFiles
                                                    ? 'Hide recordings'
                                                    : `Show ${recordingFileCount} recording${recordingFileCount === 1 ? '' : 's'}`}
                                            </button>
                                        )}
                                        <label
                                            className={`inline-flex shrink-0 items-center gap-2 rounded-md border px-3 py-2 text-sm font-medium ${attachmentUploading || !patientId
                                                ? 'cursor-not-allowed border-gray-200 bg-gray-100 text-gray-400'
                                                : 'cursor-pointer border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100'
                                                }`}
                                        >
                                            {attachmentUploading ? 'Uploading…' : '+ Upload file'}
                                            <input
                                                type="file"
                                                multiple
                                                className="hidden"
                                                disabled={attachmentUploading || !patientId}
                                                onChange={(event) => {
                                                    handleUploadAttachments(event.target.files)
                                                    event.target.value = ''
                                                }}
                                            />
                                        </label>
                                    </div>
                                </div>

                                {!patientId && (
                                    <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                                        This report is not linked to a stored participant yet, so files cannot be listed or uploaded.
                                    </p>
                                )}

                                {attachmentsError && (
                                    <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{attachmentsError}</p>
                                )}

                                {attachmentsNotice && (
                                    <p className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800">{attachmentsNotice}</p>
                                )}

                                {patientFilesLoading && (
                                    <p className="mt-3 text-xs text-gray-500">Loading files…</p>
                                )}

                                {!patientFilesLoading && visibleAttachmentRows.length === 0 && patientId && (
                                    <p className="mt-3 rounded-md border border-dashed border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600">
                                        {recordingFileCount > 0
                                            ? 'No readable files are stored for this participant. Consultations reach the report through their transcript summaries, so recordings are not used as context.'
                                            : 'No files are stored for this participant yet. Upload one to attach it to the report context.'}
                                    </p>
                                )}

                                {visibleAttachmentRows.length > 0 && (
                                    <ul className="mt-3 space-y-2">
                                        {visibleAttachmentRows.map((file) => {
                                            const isAttached = attachmentFiles
                                                .some((attached) => attached.id === file.id)
                                            const text = attachmentTexts.get(file.id) || ''
                                            const isBusy = attachmentBusyId === file.id
                                            const canReadText = isTextExtractable(file.mimeType, file.fileName)
                                            const inAnalystScope = analystScopedFileIds.has(String(file.id))

                                            return (
                                                <li
                                                    key={file.id}
                                                    className={`rounded-md border px-3 py-2 ${isAttached ? 'border-emerald-200 bg-emerald-50/60' : 'border-gray-200 bg-white'}`}
                                                >
                                                    <div className="flex items-start justify-between gap-3">
                                                        <div className="min-w-0 flex-1">
                                                            <p className="truncate text-sm font-medium text-gray-900">{file.fileName}</p>
                                                            <p className="text-[11px] text-gray-500">
                                                                {[
                                                                    file.mimeType || 'unknown type',
                                                                    formatFileSize(file.fileSize),
                                                                    formatAttachmentDate(file.createdAt),
                                                                    file.missing ? 'no longer in the file store' : '',
                                                                ].filter(Boolean).join(' · ')}
                                                            </p>
                                                        </div>
                                                        <div className="flex shrink-0 items-center gap-2">
                                                            {isAttached && text && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setAttachmentPreviewId((current) => (current === file.id ? '' : file.id))}
                                                                    className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                                                                >
                                                                    {attachmentPreviewId === file.id ? 'Hide text' : `View text (${text.length.toLocaleString()})`}
                                                                </button>
                                                            )}
                                                            <button
                                                                type="button"
                                                                onClick={() => handleToggleAttachment(file)}
                                                                disabled={isBusy}
                                                                className={`rounded-md border px-2 py-1 text-xs font-medium disabled:cursor-not-allowed disabled:opacity-60 ${isAttached
                                                                    ? 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                                                                    : 'border-blue-300 bg-blue-50 text-blue-700 hover:bg-blue-100'
                                                                    }`}
                                                            >
                                                                {isBusy ? 'Reading…' : isAttached ? 'Remove from context' : 'Add to context'}
                                                            </button>
                                                        </div>
                                                    </div>

                                                    {isAttached && !text && !canReadText && (
                                                        <p className="mt-1 text-[11px] text-amber-700">
                                                            Attached by name only — this file type cannot be read as text.
                                                        </p>
                                                    )}

                                                    {inAnalystScope && (
                                                        <p className="mt-1 text-[11px] text-emerald-700">
                                                            In the FCA Analyst&apos;s evidence scope — its findings reach the report
                                                            without attaching it here. Attaching is optional.
                                                        </p>
                                                    )}

                                                    {attachmentPreviewId === file.id && text && (
                                                        <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded border border-gray-200 bg-white p-2 text-[11px] leading-relaxed text-gray-700">
                                                            {text.length > 4000 ? `${text.slice(0, 4000)}\n…` : text}
                                                        </pre>
                                                    )}
                                                </li>
                                            )
                                        })}
                                    </ul>
                                )}

                                {attachmentFiles.length > 0 && (
                                    <p className="mt-3 text-xs text-gray-600">
                                        {attachmentFiles.length} of {attachmentRows.length} file{attachmentRows.length === 1 ? '' : 's'} attached
                                        {' · '}
                                        {attachmentTextLength.toLocaleString()} characters of extracted text will be added to the report context.
                                    </p>
                                )}
                            </div>
                        </div>
                    )}

                    {currentStep === 10 && (
                        <div className="space-y-6">
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <h2 className="text-lg font-semibold text-gray-900 mb-2">Transcripts &amp; Summaries</h2>
                                <p className="text-sm text-gray-600">
                                    Each consultation below has its own summary written for this report. Choose which transcripts to
                                    include, and edit any summary that needs correcting before it becomes evidence.
                                </p>

                                {transcriptStepError && (
                                    <p className="mt-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{transcriptStepError}</p>
                                )}

                                {!transcriptStepError && transcriptSummaryError && (
                                    <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">{transcriptSummaryError}</p>
                                )}

                                {!patientId && (
                                    <p className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                                        This report is not linked to a stored participant yet, so transcripts cannot be listed.
                                    </p>
                                )}

                                {transcriptStepLoading && (
                                    <p className="mt-3 text-xs text-gray-500">Loading transcripts…</p>
                                )}

                                {patientId && !transcriptStepLoading && transcriptRows.length === 0 && (
                                    <p className="mt-3 rounded-md border border-dashed border-gray-200 bg-gray-50 px-3 py-2 text-xs text-gray-600">
                                        No completed transcripts are stored for this participant yet. The report will use notes and
                                        attached files only.
                                    </p>
                                )}

                                {transcriptRows.length > 0 && (
                                    <>
                                        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-gray-200 bg-gray-50 px-3 py-3">
                                            <div className="text-xs text-gray-700">
                                                <span className="font-medium text-gray-900">
                                                    {includedTranscriptCount} of {transcriptRows.length}
                                                </span> transcript{transcriptRows.length === 1 ? '' : 's'} included
                                                {' · '}
                                                <span className="font-medium text-gray-900">
                                                    {transcriptRows.filter((row) => row.hasSummary).length}
                                                </span> summar{transcriptRows.filter((row) => row.hasSummary).length === 1 ? 'y' : 'ies'} ready
                                                {missingEvidenceRows.length > 0 && (
                                                    <span className="text-amber-700">
                                                        {' · '}{missingEvidenceRows.length} still needed
                                                    </span>
                                                )}
                                            </div>
                                            <div className="flex flex-wrap items-center gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => handleToggleAllTranscripts(true)}
                                                    className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100"
                                                >
                                                    Select all
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => handleToggleAllTranscripts(false)}
                                                    className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-100"
                                                >
                                                    Clear all
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={handlePrepareTranscriptSummaries}
                                                    disabled={preparingSummaries || !patientId}
                                                    className="rounded-md border border-blue-300 bg-blue-50 px-3 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:cursor-not-allowed disabled:opacity-60"
                                                >
                                                    {preparingSummaries ? 'Preparing…' : 'Prepare FCA summaries'}
                                                </button>
                                            </div>
                                        </div>

                                        {(prepareMessage || preparingSummaries || summariesInFlight) && (
                                            <div className="mt-3 rounded-md border border-blue-200 bg-blue-50 px-3 py-2">
                                                {prepareMessage ? (
                                                    <p className={`text-xs ${prepareTone === 'error' ? 'text-red-700' : 'text-blue-800'}`}>
                                                        {prepareMessage}
                                                    </p>
                                                ) : (
                                                    <p className="text-xs text-blue-800">Preparing transcript summaries…</p>
                                                )}
                                                {(preparingSummaries || summariesInFlight) && (
                                                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-blue-100">
                                                        <div className="h-full w-1/2 animate-pulse rounded-full bg-blue-500" />
                                                    </div>
                                                )}
                                            </div>
                                        )}

                                        <ul className="mt-4 space-y-3">
                                            {transcriptRows.map((row) => {
                                                const statusStyles = {
                                                    ready: 'border-emerald-200 bg-emerald-50 text-emerald-800',
                                                    processing: 'border-amber-200 bg-amber-50 text-amber-800',
                                                    queued: 'border-amber-200 bg-amber-50 text-amber-800',
                                                    failed: 'border-red-200 bg-red-50 text-red-700',
                                                    missing: 'border-gray-200 bg-gray-50 text-gray-600',
                                                }
                                                const isExpanded = expandedTranscriptId === row.id

                                                return (
                                                    <li
                                                        key={row.id}
                                                        className={`rounded-md border px-3 py-3 ${row.included ? 'border-blue-200 bg-blue-50/40' : 'border-gray-200 bg-white opacity-70'}`}
                                                    >
                                                        <div className="flex flex-wrap items-start justify-between gap-2">
                                                            <label className="flex min-w-0 items-start gap-2">
                                                                <input
                                                                    type="checkbox"
                                                                    checked={row.included}
                                                                    onChange={(event) => handleToggleTranscriptIncluded(row.id, event.target.checked)}
                                                                    className="mt-0.5 h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
                                                                />
                                                                <span className="min-w-0">
                                                                    <span className="block truncate text-sm font-medium text-gray-900">{row.title}</span>
                                                                    <span className="mt-0.5 block text-[11px] text-gray-500">
                                                                        {[row.dateLabel, row.timeLabel, row.status].filter(Boolean).join(' · ')}
                                                                    </span>
                                                                </span>
                                                            </label>
                                                            <div className="flex shrink-0 items-center gap-2">
                                                                <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusStyles[row.summaryStatus] || statusStyles.missing}`}>
                                                                    {row.summaryStatusLabel}
                                                                </span>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setExpandedTranscriptId((current) => (current === row.id ? '' : row.id))}
                                                                    className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                                                                >
                                                                    {isExpanded ? 'Hide summary' : 'Review summary'}
                                                                </button>
                                                            </div>
                                                        </div>

                                                        {isExpanded && (
                                                            <div className="mt-3">
                                                                <textarea
                                                                    value={row.summaryText}
                                                                    onChange={(event) => handleTranscriptSummaryChange(row.id, event.target.value)}
                                                                    rows={10}
                                                                    placeholder="Write the evidence this transcript contributes, or prepare the summary above."
                                                                    className="w-full rounded-md border border-gray-300 px-3 py-2 font-mono text-xs focus:border-transparent focus:ring-2 focus:ring-blue-500"
                                                                />
                                                                <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                                                                    <p className="text-[11px] text-gray-500">
                                                                        {row.isEdited
                                                                            ? 'Edited for this report. The stored summary is unchanged.'
                                                                            : 'Showing the stored summary. Edits apply to this report only.'}
                                                                    </p>
                                                                    {row.isEdited && (
                                                                        <button
                                                                            type="button"
                                                                            onClick={() => handleResetTranscriptSummary(row.id)}
                                                                            className="rounded-md border border-gray-300 bg-white px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                                                                        >
                                                                            Reset to stored summary
                                                                        </button>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        )}
                                                    </li>
                                                )
                                            })}
                                        </ul>
                                    </>
                                )}
                            </div>
                        </div>
                    )}

                    {currentStep === 11 && (
                        <div className="space-y-6">
                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <h3 className="text-sm font-semibold text-gray-900">Report style</h3>
                                <p className="mt-1 text-xs text-gray-600">
                                    Both styles open with an executive summary written to stand on its own, for the NDIA planner who may have
                                    ten to fifteen minutes and read only that section.
                                </p>
                                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                                    {FCA_REPORT_STYLES.map((style) => {
                                        const selected = resolveFcaReportStyle(formData.reportStyle).id === style.id
                                        const estimate = estimateFcaReportLength(style.id, reportEstimateOptions)
                                        return (
                                            <button
                                                key={style.id}
                                                type="button"
                                                onClick={() => handleInputChange('reportStyle', style.id)}
                                                aria-pressed={selected}
                                                className={`rounded-lg border p-4 text-left transition-colors ${selected ? 'border-blue-400 bg-blue-50 ring-1 ring-blue-300' : 'border-gray-200 bg-white hover:bg-gray-50'}`}
                                            >
                                                <span className="flex items-center justify-between gap-2">
                                                    <span className="text-sm font-semibold text-gray-900">{style.label}</span>
                                                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${selected ? 'bg-blue-600 text-white' : 'bg-gray-100 text-gray-600'}`}>
                                                        about {estimate.pages} A4 pages
                                                    </span>
                                                </span>
                                                <span className="mt-2 block text-xs text-gray-600">{style.description}</span>
                                                <span className="mt-1 block text-[11px] text-gray-500">
                                                    about {estimate.words.toLocaleString()} words across {buildFcaSectionPlan(style.id).length} sections
                                                </span>
                                            </button>
                                        )
                                    })}
                                </div>
                            </div>

                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <div>
                                    <h3 className="text-sm font-semibold text-gray-900">Language and prompt</h3>
                                    <p className="mt-1 max-w-2xl text-xs text-gray-600">
                                        How this practice&rsquo;s report writer is told to write, and anything set for this report on top of it.
                                    </p>
                                </div>

                                {promptSummary.loading && (
                                    <p className="mt-3 text-xs text-gray-500">Loading this practice&rsquo;s prompt...</p>
                                )}
                                {promptSummary.error && (
                                    <p className="mt-3 text-xs text-rose-700">{promptSummary.error}</p>
                                )}
                                {!promptSummary.loading && !promptSummary.error && promptSummary.config && (
                                    <dl className="mt-3 grid gap-x-4 gap-y-1 text-xs text-gray-700 sm:grid-cols-[7rem_1fr]">
                                        <dt className="text-gray-500">Voice</dt>
                                        <dd>{promptSummaryLines.voice}</dd>
                                        <dt className="text-gray-500">Word targets</dt>
                                        <dd>{promptSummaryLines.targets}</dd>
                                        <dt className="text-gray-500">Language stems</dt>
                                        <dd>{promptSummaryLines.stems}</dd>
                                    </dl>
                                )}
                                <div className="mt-3 space-y-2 border-t border-gray-200 pt-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div>
                                            <p className="text-xs text-gray-700">Every report for this practice</p>
                                            <p className="text-[11px] text-gray-500">The standing voice, word targets and stems.</p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setShowPromptSettings(true)}
                                            className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                                        >
                                            Edit practice prompt
                                        </button>
                                    </div>
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <div>
                                            <p className="text-xs text-gray-700">This report only</p>
                                            <p className="text-[11px] text-gray-500">
                                                {reportContextChanges.length > 0
                                                    ? `${reportContextChanges.join(', ')} - carried with this report, not saved to the practice.`
                                                    : 'Direction, Word contents or extra report-specific settings.'}
                                            </p>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => setShowReportContextModal(true)}
                                            className={`rounded-md border px-2.5 py-1.5 text-xs font-medium ${
                                                reportContextChanges.length > 0
                                                    ? 'border-teal-300 bg-teal-50 text-teal-800 hover:bg-teal-100'
                                                    : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                                            }`}
                                        >
                                            {reportContextChanges.length > 0 ? `Report changes · ${reportContextChanges.length}` : 'Add report changes'}
                                        </button>
                                    </div>
                                </div>
                                <p className="mt-3 text-[11px] text-gray-500">
                                    Length, table placement, attribution and page layout are set by the writer. The prompt and
                                    Word table-of-contents choice are fixed when you queue it.
                                </p>
                            </div>

                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <div>
                                    <p className="text-sm font-semibold text-gray-900">Report cover</p>
                                    <p className="mt-0.5 text-xs text-gray-600">
                                        Pre-filled from the practice&apos;s report settings. Change any value for this report run.
                                    </p>
                                </div>
                                <div className="mt-3 grid gap-3 md:grid-cols-3">
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Assessing OT</span>
                                        <input
                                            value={formData.assessorName}
                                            onChange={(event) => handleInputChange('assessorName', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                        />
                                    </label>
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Credentials</span>
                                        <input
                                            value={formData.assessorCredentials}
                                            onChange={(event) => handleInputChange('assessorCredentials', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                            placeholder="e.g. Occupational Therapist · AHPRA registered"
                                        />
                                    </label>
                                    <label className="block">
                                        <span className="text-xs font-medium text-gray-700">Signature date</span>
                                        <input
                                            type="date"
                                            value={formData.signatureDate}
                                            onChange={(event) => handleInputChange('signatureDate', event.target.value)}
                                            className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                        />
                                    </label>
                                </div>
                                <label className="mt-3 block">
                                    <span className="text-xs font-medium text-gray-700">Report purpose</span>
                                    <textarea
                                        rows={2}
                                        value={formData.reportPurpose}
                                        onChange={(event) => handleInputChange('reportPurpose', event.target.value)}
                                        className="mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm"
                                        placeholder="In support of a change of circumstances request for an increase in funded core supports"
                                    />
                                </label>
                                <div className="mt-4 flex justify-end border-t border-gray-200 pt-4">
                                    <button
                                        type="button"
                                        onClick={() => handlePreviewFrontPages('cover')}
                                        disabled={frontPagesPreviewLoading}
                                        className="rounded-md border border-teal-300 bg-white px-3 py-1.5 text-xs font-medium text-teal-800 hover:bg-teal-50 disabled:cursor-not-allowed disabled:opacity-60"
                                    >
                                        Preview
                                    </button>
                                </div>
                            </div>

                            <div className="rounded-lg border border-gray-200 bg-white p-6 shadow-sm">
                                <h2 className="text-lg font-semibold text-gray-900 mb-4">Review & Queue Your Report</h2>
                                <div className="rounded-lg border border-teal-200 bg-teal-50 p-4">
                                    <p className="text-sm font-semibold text-teal-900">Queued report summary</p>
                                    <div className="mt-3 space-y-2 text-sm text-teal-900">
                                        <div><span className="font-medium">For:</span> {queueSummary.recipient}</div>
                                        <div><span className="font-medium">Purpose:</span> {queueSummary.purpose}</div>
                                        <div><span className="font-medium">Includes:</span> {queueSummary.inclusions.slice(0, 5).join(', ')}{queueSummary.inclusions.length > 5 ? ', …' : ''}</div>
                                        {queueSummary.evidenceItems.length > 0 && (
                                            <div><span className="font-medium">Evidence:</span> {queueSummary.evidenceItems.join(' · ')}</div>
                                        )}
                                        <div><span className="font-medium">Style:</span> {queueSummary.styleLabel}</div>
                                        <div><span className="font-medium">Estimated length:</span> about {queueSummary.estimatedPagesLabel}</div>
                                    </div>
                                </div>
                                <div className="mt-4 rounded-md border border-gray-200 bg-gray-50 p-3 text-sm text-gray-700">
                                    <p className="font-medium text-gray-900">What will happen next</p>
                                    <p className="mt-2">{queueSummary.queueNote}</p>
                                </div>
                                <p className="mt-4 text-sm text-gray-600">
                                    You can still edit the draft later in the main report viewer after the job is queued.
                                </p>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Footer Navigation */}
            <div className="border-t border-gray-200 bg-white/80 backdrop-blur px-6 py-4 shadow-sm">
                <div className="flex items-center justify-end gap-2">
                    <button
                        onClick={handlePrevStep}
                        disabled={currentStep === 0 || savingDraft}
                        className="px-4 py-2 rounded-md border border-gray-300 bg-white text-gray-700 font-medium hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                        ← Previous
                    </button>
                    {!isLastStep && (
                        <button
                            onClick={handleNextStep}
                            disabled={savingDraft}
                            className="px-4 py-2 rounded-md border border-blue-300 bg-blue-50 text-blue-700 font-medium hover:bg-blue-100 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                            {savingDraft ? 'Saving…' : 'Next →'}
                        </button>
                    )}

                    {isLastStep && (
                        <div className="relative z-20">
                            <button
                                type="button"
                                onClick={() => setShowQueueActionsMenu((prev) => !prev)}
                                disabled={savingDraft}
                                className="h-9 w-9 rounded-md border border-gray-300 bg-white text-gray-600 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
                                aria-label="More queue actions"
                                aria-expanded={showQueueActionsMenu}
                            >
                                <span aria-hidden="true" className="text-lg leading-none">⋮</span>
                            </button>
                            {showQueueActionsMenu && (
                                <div className="absolute bottom-full right-0 z-50 mb-2 w-52 rounded-md border border-gray-200 bg-white py-1 shadow-lg">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            setShowQueueActionsMenu(false)
                                            setShowQueueContextMenu(true)
                                        }}
                                        className="block w-full px-3 py-2 text-left text-sm text-gray-700 hover:bg-gray-50"
                                    >
                                        Review Queue Context
                                    </button>
                                </div>
                            )}
                        </div>
                    )}
                    {isLastStep && (
                        <button
                            onClick={handleSaveAndClose}
                            disabled={savingDraft}
                            className="px-4 py-2 rounded-md bg-gradient-to-r from-blue-600 to-teal-600 text-white font-medium hover:from-blue-700 hover:to-teal-700"
                        >
                            Finish & Queue Report
                        </button>
                    )}
                </div>
            </div>

            {showReportContextModal && (
                <FcaReportContextModal
                    context={reportContext}
                    practiceConfig={promptSummary.config}
                    onMutate={updateReportContext}
                    onClose={() => setShowReportContextModal(false)}
                />
            )}

            {assessmentSheetPreview && (
                <div
                    className="fixed inset-0 z-[80] flex items-center justify-center bg-gray-900/50 p-4"
                    role="dialog"
                    aria-modal="true"
                    aria-label={`${assessmentSheetPreview.instrument} score sheet`}
                    onClick={() => setAssessmentSheetPreview(null)}
                >
                    <div
                        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-gray-300 bg-white shadow-2xl"
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-5 py-4">
                            <div className="min-w-0">
                                <h3 className="text-base font-semibold text-gray-900">
                                    {assessmentSheetPreview.instrument} score sheet
                                </h3>
                                {assessmentSheetPreview.source && (
                                    <p className="mt-0.5 truncate text-xs text-gray-500">{assessmentSheetPreview.source}</p>
                                )}
                            </div>
                            <button
                                type="button"
                                onClick={() => setAssessmentSheetPreview(null)}
                                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                            >
                                Close
                            </button>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto bg-gray-50 p-6">
                            <article className="mx-auto max-w-4xl rounded-md border border-gray-200 bg-white p-6 shadow-sm">
                                <AssessmentMarkdownPreview text={assessmentSheetPreview.content} />
                            </article>
                        </div>
                    </div>
                </div>
            )}

            {(frontPagesPreviewLoading || frontPagesPreviewError || frontPagesPreview) && (
                <div
                    className="fixed inset-0 z-[85] flex items-center justify-center bg-gray-900/60 p-4"
                    role="dialog"
                    aria-modal="true"
                    aria-label={frontPagesPreviewMode === 'cover'
                        ? 'Report cover preview'
                        : frontPagesPreviewMode === 'details'
                            ? 'Report details preview'
                            : 'Front pages preview'}
                    onClick={() => {
                        if (frontPagesPreviewLoading) return
                        setFrontPagesPreview(null)
                        setFrontPagesPreviewError('')
                    }}
                >
                    <div
                        className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-gray-300 bg-white shadow-2xl"
                        onClick={(event) => event.stopPropagation()}
                    >
                        <div className="flex items-start justify-between gap-3 border-b border-gray-200 px-5 py-4">
                            <div className="min-w-0">
                                <h3 className="text-base font-semibold text-gray-900">
                                    {frontPagesPreviewMode === 'cover'
                                        ? 'Report cover preview'
                                        : frontPagesPreviewMode === 'details'
                                            ? 'Report details preview'
                                            : 'Front pages preview'}
                                </h3>
                                <p className="mt-0.5 text-xs text-gray-600">
                                    {frontPagesPreviewMode === 'cover'
                                        ? 'The report cover rendered with the values on this step. The generated narrative starts on the next page.'
                                        : frontPagesPreviewMode === 'details'
                                            ? 'Page two of the report, rendered with the participant and assessment details in this step.'
                                            : 'The cover and the report-details page, rendered with the values above. The generated narrative starts on the next page.'}
                                </p>
                            </div>
                            <button
                                type="button"
                                onClick={() => {
                                    setFrontPagesPreview(null)
                                    setFrontPagesPreviewError('')
                                }}
                                disabled={frontPagesPreviewLoading}
                                className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                            >
                                Close
                            </button>
                        </div>
                        <div className="min-h-0 flex-1 overflow-y-auto bg-stone-200/70 p-4">
                            {frontPagesPreviewLoading ? (
                                <div className="mx-auto flex h-40 max-w-[794px] items-center justify-center rounded-sm bg-white text-sm text-stone-500 shadow-sm">
                                    Preparing the preview…
                                </div>
                            ) : frontPagesPreviewError ? (
                                <div className="mx-auto max-w-[794px] rounded-md border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                                    {frontPagesPreviewError}
                                </div>
                            ) : (
                                <A4PagedReport
                                    html={frontPagesPreviewHtml}
                                    branding={frontPagesPreview?.branding || null}
                                    maxPages={frontPagesPreviewMode === 'cover' ? 1 : FRONT_PAGES_PREVIEW_COUNT}
                                    startPage={frontPagesPreviewMode === 'details' ? FRONT_PAGES_PREVIEW_COUNT : 1}
                                    zoom={frontPagesPreviewMode === 'cover' ? 0.8 : 1}
                                    emptyMessage={frontPagesPreviewMode === 'cover'
                                        ? 'No cover page to preview.'
                                        : frontPagesPreviewMode === 'details'
                                            ? 'No report-details page to preview.'
                                            : 'No front pages to preview.'}
                                />
                            )}
                        </div>
                    </div>
                </div>
            )}

            {showPromptSettings && (
                <FcaPromptSettingsDialog
                    domain={queueDomain}
                    onClose={() => setShowPromptSettings(false)}
                    onSaved={reloadPromptSummary}
                />
            )}

            {showQueueContextMenu && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 px-4" role="dialog" aria-modal="true">
                    <div className="w-full max-w-3xl rounded-xl border border-gray-200 bg-white shadow-2xl">
                        <div className="border-b border-gray-200 px-5 py-4">
                            <p className="text-sm font-semibold text-gray-900">Queue Context Review</p>
                            <p className="mt-1 text-xs text-gray-600">Optional advanced check before queueing. You can close this and use one-click queue as normal.</p>
                        </div>
                        <div className="p-5 space-y-3">
                            <p className="text-xs font-medium uppercase tracking-wide text-gray-500">FCA Worker Prompt Inputs (composed by the worker)</p>
                            <div className="max-h-64 overflow-auto rounded-md border border-gray-200 bg-gray-50 p-3">
                                <pre className="text-xs text-gray-800 whitespace-pre-wrap break-words font-mono">
                                    {JSON.stringify(queuePreviewPayload.backendPromptPreview, null, 2)}
                                </pre>
                            </div>
                            <p className="text-xs font-medium uppercase tracking-wide text-gray-500">Payload Preview</p>
                            <div className="max-h-80 overflow-auto rounded-md border border-gray-200 bg-gray-50 p-3">
                                <pre className="text-xs text-gray-800 whitespace-pre-wrap break-words font-mono">
                                    {JSON.stringify(queuePreviewPayload, null, 2)}
                                </pre>
                            </div>
                        </div>
                        <div className="flex items-center justify-end gap-2 border-t border-gray-200 px-5 py-4">
                            <button
                                type="button"
                                onClick={() => setShowQueueContextMenu(false)}
                                disabled={savingDraft}
                                className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                            >
                                Close
                            </button>
                            <button
                                type="button"
                                onClick={async () => {
                                    setShowQueueContextMenu(false)
                                    await handleSaveAndClose()
                                }}
                                disabled={savingDraft}
                                className="rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50"
                            >
                                Queue Report
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {queuePreparation && (
                <div
                    className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 px-4"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Preparing FCA transcript summaries"
                >
                    <div className="w-full max-w-lg rounded-xl border border-gray-200 bg-white shadow-2xl">
                        <div className="border-b border-gray-200 px-5 py-4">
                            <p className="text-sm font-semibold text-gray-900">Preparing transcript summaries</p>
                            <p className="mt-1 text-xs text-gray-600">
                                The report uses one FCA summary per included transcript. This normally finishes in under{' '}
                                {QUEUE_SUMMARY_WAIT_SECONDS} seconds.
                            </p>
                        </div>
                        <div className="space-y-4 p-5">
                            <div>
                                <div className="h-2 w-full overflow-hidden rounded-full bg-gray-200">
                                    {missingEvidenceRows.length === 0 ? (
                                        <div className="h-full w-full rounded-full bg-gradient-to-r from-blue-500 to-teal-500 transition-all duration-500" />
                                    ) : (
                                        <div className="h-full w-1/2 animate-pulse rounded-full bg-gradient-to-r from-blue-500 to-teal-500" />
                                    )}
                                </div>
                                <p className="mt-2 text-xs text-gray-600">
                                    {missingEvidenceRows.length === 0
                                        ? 'Summaries ready — queueing the report…'
                                        : `${missingEvidenceRows.length} transcript${missingEvidenceRows.length === 1 ? '' : 's'} waiting · ${queuePreparation.elapsedSeconds}s elapsed`}
                                </p>
                            </div>

                            <ul className="space-y-1">
                                {transcriptRows.filter((row) => row.included).map((row) => (
                                    <li key={row.id} className="flex items-center justify-between gap-3 text-xs">
                                        <span className="truncate text-gray-700">{row.title}</span>
                                        <span className={`shrink-0 ${row.summaryStatus === 'ready' ? 'text-emerald-700' : 'text-amber-700'}`}>
                                            {row.summaryStatusLabel}
                                        </span>
                                    </li>
                                ))}
                            </ul>

                            {prepareTone === 'error' && prepareMessage && (
                                <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">{prepareMessage}</p>
                            )}

                            {queuePreparation.timedOut && missingEvidenceRows.length > 0 && (
                                <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                                    This is taking longer than usual. Queueing now is safe — the report job waits for the
                                    summaries and starts on its own once they are ready.
                                </p>
                            )}
                        </div>
                        <div className="flex items-center justify-end gap-2 border-t border-gray-200 px-5 py-4">
                            <button
                                type="button"
                                onClick={() => {
                                    setQueuePreparation(null)
                                    setPreparingSummaries(false)
                                }}
                                className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                            >
                                Keep editing
                            </button>
                            <button
                                type="button"
                                onClick={() => {
                                    setQueuePreparation(null)
                                    setPreparingSummaries(false)
                                    proceedWithQueueRef.current?.()
                                }}
                                disabled={savingDraft}
                                className="rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50"
                            >
                                {savingDraft ? 'Queueing…' : 'Queue now'}
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    )
}
