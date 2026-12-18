/**
 * FCA cover and template assembly, shared by the report worker and the builder's front-page
 * preview.
 *
 * The cover's values come from data the practice already knows - the participant, the practice and
 * the assessing clinician. Keeping the replacement here rather than only in the worker means the
 * builder previews the same front pages the worker writes, including the way an optional value is
 * dropped instead of leaving a literal token or a dangling separator.
 *
 * Browser-safe by design: the builder imports it, so nothing here may touch the database, the
 * filesystem or any other Node-only API.
 */

/** The default cover purpose, matching the practice's standard change-of-circumstances request. */
export const FCA_DEFAULT_REPORT_PURPOSE =
    'In support of a change of circumstances request for an increase in funded core supports'

/** Longest value a report-details cell may carry before it is clipped. */
const REPORT_DETAIL_MAX_VALUE_CHARS = 220

function isValidDateParts(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day))
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day
}

/** An ISO, Australian or parseable date as dd/mm/yyyy, in Australian report style. */
export function formatAustralianDate(value) {
    const text = String(value ?? '').trim()
    if (!text) return ''
    const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(text)
    if (iso) {
        return isValidDateParts(Number(iso[1]), Number(iso[2]), Number(iso[3]))
            ? `${iso[3]}/${iso[2]}/${iso[1]}`
            : text
    }
    const australian = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text)
    if (australian) {
        return isValidDateParts(Number(australian[3]), Number(australian[2]), Number(australian[1]))
            ? `${australian[1].padStart(2, '0')}/${australian[2].padStart(2, '0')}/${australian[3]}`
            : text
    }
    const parsed = Date.parse(text)
    if (!Number.isFinite(parsed)) return text
    const date = new Date(parsed)
    const pad = (number) => String(number).padStart(2, '0')
    return `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()}`
}

export function formatAustralianDatesInText(value) {
    return String(value || '').replace(
        /\b((?:19|20)\d{2})-(\d{2})-(\d{2})\b/g,
        '$3/$2/$1'
    )
}

export const FCA_PARTICIPANT_DETAILS_HEADING = 'Participant and assessment details'

const APPOINTMENT_ISO_TIMESTAMP = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?`
const APPOINTMENT_RANGE_PATTERN = new RegExp(
    String.raw`^\s*(${APPOINTMENT_ISO_TIMESTAMP})\s+(?:to|–|-)\s+(${APPOINTMENT_ISO_TIMESTAMP})\s*$`,
    'i'
)
const APPOINTMENT_SINGLE_PATTERN = new RegExp(String.raw`^\s*(${APPOINTMENT_ISO_TIMESTAMP})\s*$`, 'i')

function escapeHtmlForCell(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

/** A timestamp as the practice sees it: `01/09/2026` and `12:15 pm`. */
function formatAppointmentTimestamp(value, timeZone) {
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return null

    const zone = String(timeZone || '').trim() || 'Australia/Sydney'
    const dateLabel = new Intl.DateTimeFormat('en-AU', {
        timeZone: zone,
        day: '2-digit',
        month: '2-digit',
        year: 'numeric',
    }).format(date)
    const timeLabel = new Intl.DateTimeFormat('en-AU', {
        timeZone: zone,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
    }).format(date).replace(/\s+/g, ' ').trim().toLowerCase()

    return { dateLabel, timeLabel }
}

function formatAppointmentDateTimeRange(value, timeZone) {
    const text = String(value || '').trim()
    const rangeMatch = APPOINTMENT_RANGE_PATTERN.exec(text)
    if (rangeMatch) {
        const start = formatAppointmentTimestamp(rangeMatch[1], timeZone)
        const end = formatAppointmentTimestamp(rangeMatch[2], timeZone)
        if (start && end) {
            return start.dateLabel === end.dateLabel
                ? `${start.dateLabel}, ${start.timeLabel} – ${end.timeLabel}`
                : `${start.dateLabel}, ${start.timeLabel} – ${end.dateLabel}, ${end.timeLabel}`
        }
    }

    const singleMatch = APPOINTMENT_SINGLE_PATTERN.exec(text)
    if (singleMatch) {
        const single = formatAppointmentTimestamp(singleMatch[1], timeZone)
        if (single) return `${single.dateLabel}, ${single.timeLabel}`
    }

    return formatAustralianDatesInText(text)
}

/**
 * Appointment history as a list of Australian-dated appointments, one per line.
 *
 * The builder stores the history as ISO timestamps with the appointment's service, clinician and
 * location. A report-details cell renders them as a list so each appointment is readable on its own
 * line; the date and time are shown in the practice's timezone.
 */
export function formatAppointmentHistoryLines(value, { timeZone = '' } = {}) {
    const source = String(value || '')
    const appointments = []

    for (const line of source.split(/\r?\n/)) {
        const itemMatch = /^\s*[-*+]\s+(.+)$/.exec(line)
        if (!itemMatch) continue

        const [timePart, ...details] = itemMatch[1].split(/\s*\|\s*/)
        const head = formatAppointmentDateTimeRange(timePart, timeZone)
        const detailText = details
            .map((part) => part.trim())
            .filter(Boolean)
            .join(' · ')
        appointments.push([head, detailText].filter(Boolean).join(' · '))
    }

    if (appointments.length === 0) {
        return formatAustralianDatesInText(source)
    }

    return `<ul>${appointments.map((item) => `<li>${escapeHtmlForCell(item)}</li>`).join('')}</ul>`
}

function summarizeFundingRequests(value) {
    const requests = Array.isArray(value) ? value : []
    return requests
        .map((request) => {
            const support = String(request?.support || '').replace(/\s+/g, ' ').trim()
            const current = String(request?.currentSchedule || '').replace(/\s+/g, ' ').trim()
            const requested = String(request?.requestedSchedule || '').replace(/\s+/g, ' ').trim()
            if (!support && !current && !requested) return ''
            const schedule = current && requested
                ? `current: ${current}; requested: ${requested}`
                : current
                    ? `current: ${current}`
                    : requested
                        ? `requested: ${requested}`
                        : ''
            return [support, schedule].filter(Boolean).join(' — ')
        })
        .filter(Boolean)
        .join('; ')
}

/**
 * The identifying and assessment detail block that leads an FCA, ahead of section 1.
 *
 * Every value is already known to the practice, so the rows are composed rather than written by a
 * model: a model restating an NDIS number or date of birth is how a report ends up disagreeing with
 * the plan it cites. Every row is kept so the report-details page always carries the full set of
 * critical fields; a value the practice has not supplied yet is marked "Not provided".
 */
export function buildReportDetailsRows({ participantIdentity, builderFormData, patientName, practiceName }) {
    const identity = asPlainObject(participantIdentity)
    const form = asPlainObject(builderFormData)
    const clip = (value) => {
        const text = String(value || '').replace(/\s+/g, ' ').trim()
        return text.length > REPORT_DETAIL_MAX_VALUE_CHARS
            ? `${text.slice(0, REPORT_DETAIL_MAX_VALUE_CHARS).trimEnd()}…`
            : text
    }

    return [
        { label: 'Participant', value: firstNonEmptyString(form.participantName, identity.participantName, patientName) },
        { label: 'NDIS participant number', value: firstNonEmptyString(form.ndisNumber, identity.ndisNumber) },
        { label: 'Date of birth', value: formatAustralianDate(firstNonEmptyString(form.dateOfBirth, identity.dateOfBirth)) },
        { label: 'Address', value: firstNonEmptyString(form.address, identity.address) },
        { label: 'Primary disability', value: form.diagnosisSummary },
        { label: 'Secondary disability', value: form.secondaryDisability },
        { label: 'Current NDIS plan', value: form.currentNdisPlan },
        {
            label: 'Currently funded core supports',
            value: firstNonEmptyString(form.currentSupportSchedule, form.currentlyFundedCoreSupports),
        },
        {
            label: 'Support requested',
            value: firstNonEmptyString(form.supportRequested, summarizeFundingRequests(form.fundingRequests)),
        },
        { label: 'Informal support', value: form.informalSupport },
        { label: 'Plan management', value: firstNonEmptyString(form.planManagement, form.planManager) },
        { label: 'Support coordinator', value: form.supportCoordinator },
        {
            label: 'Assessing occupational therapist',
            value: [
                [form.assessorName, form.assessorCredentials].filter(Boolean).join(', '),
                practiceName,
            ].filter(Boolean).join('<br>'),
        },
        {
            label: 'Assessment dates',
            value: formatAppointmentHistoryLines(form.appointmentHistory, { timeZone: form.timeZone }),
            allowHtml: true,
        },
    ]
        .map((row) => {
            // Appointment lines are rendered as a list inside the cell; clipping would cut the HTML.
            const value = row.allowHtml ? String(row.value || '').trim() : clip(row.value)
            return {
                label: row.label,
                value: value || 'Not provided',
            }
        })
}

/** Render the detail rows as a two-column table; an empty table is omitted entirely. */
export function buildReportDetailsTable(detailsRows) {
    const body = (Array.isArray(detailsRows) ? detailsRows : [])
        // A pipe inside a value would split the cell in the markdown table and in the DOCX reader.
        .map((row) => ({
            label: String(row?.label || '').replace(/\|/g, '/').trim(),
            value: String(row?.value || '').replace(/\|/g, '/').trim(),
        }))
        .filter((row) => row.label && row.value)
        .map((row) => `| ${row.label} | ${row.value} |`)

    if (body.length === 0) return ''
    return ['| Item | Detail |', '| --- | --- |', ...body].join('\n')
}

/** The markdown the worker places at the top of the report body, ahead of section 1. */
export function buildFcaReportDetailsMarkdownFromRows(detailsRows) {
    const table = buildReportDetailsTable(detailsRows)
    if (!table) return ''
    return `## ${FCA_PARTICIPANT_DETAILS_HEADING}\n\n${table}`
}

export function buildFcaReportDetailsMarkdown({ participantIdentity, builderFormData, patientName, practiceName }) {
    return buildFcaReportDetailsMarkdownFromRows(buildReportDetailsRows({
        participantIdentity,
        builderFormData,
        patientName,
        practiceName,
    }))
}

/**
 * Tokens that disappear entirely when no value was supplied. A participant without an NDIS number,
 * or a practice without provider details, must not leave `{{token}}` text on the cover.
 */
const OPTIONAL_COVER_TOKENS = [
    'ndis_number',
    'date_of_birth',
    'address',
    'provider_name',
    'provider_contact',
    'provider_details',
    'assessor_name',
    'assessor_credentials',
    'report_purpose',
]

function asPlainObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function firstNonEmptyString(...values) {
    for (const value of values) {
        const text = String(value ?? '').trim()
        if (text) return text
    }
    return ''
}

function nonEmptyLines(value) {
    return String(value || '')
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
}

/** The practice's header line, split into its name and credential parts. */
function splitHeaderLine(value) {
    return String(value || '')
        .split(/\s*[·•|]\s*/)
        .map((part) => part.trim())
        .filter(Boolean)
}

/**
 * The practice-level defaults for the FCA cover. Explicit FCA settings win; otherwise the values
 * are read from the report header line ("Kate O'Callaghan · Occupational Therapist · AHPRA
 * registered") and provider details, which is where a practice already records them.
 */
export function resolveFcaCoverDefaults({ reportConfig } = {}) {
    const config = asPlainObject(reportConfig)
    const headerParts = splitHeaderLine(config.reportHeaderText)
    const providerLines = nonEmptyLines(config.providerDetails)

    return {
        assessorName: firstNonEmptyString(config.fcaAssessorName, headerParts[0], providerLines[0]),
        assessorCredentials: firstNonEmptyString(config.fcaAssessorCredentials, headerParts.slice(1).join(' · ')),
        reportPurpose: firstNonEmptyString(config.fcaReportPurpose, FCA_DEFAULT_REPORT_PURPOSE),
    }
}

/**
 * The cover tokens the worker and the preview fill. A value edited for this report run wins over the
 * practice default, so one report can name a different assessor without changing the practice.
 */
export function buildFcaCoverVariables({ builderFormData, reportConfig } = {}) {
    const form = asPlainObject(builderFormData)
    const defaults = resolveFcaCoverDefaults({ reportConfig })

    return {
        assessor_name: firstNonEmptyString(form.assessorName, defaults.assessorName),
        assessor_credentials: firstNonEmptyString(form.assessorCredentials, defaults.assessorCredentials),
        report_purpose: firstNonEmptyString(form.reportPurpose, defaults.reportPurpose),
    }
}

function replaceTemplateTokenValue(templateSource, tokenName, value) {
    const source = String(templateSource || '')
    const replacement = String(value || '').trim()
    if (!source || !replacement || !tokenName) {
        return source
    }

    const escapedToken = String(tokenName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const tokenPattern = `{{\\s*${escapedToken}\\s*}}`
    if (/_rows$/i.test(tokenName)) {
        const tableBodyPattern = new RegExp(
            `(<tbody\\b[^>]*>)(?:(?!<\\/tbody>)[\\s\\S])*?${tokenPattern}(?:(?!<\\/tbody>)[\\s\\S])*?(<\\/tbody>)`,
            'gi'
        )
        const withReplacedTableBody = source.replace(tableBodyPattern, `$1\n${replacement}\n$2`)
        if (withReplacedTableBody !== source) {
            return withReplacedTableBody
        }
    }

    return source.replace(new RegExp(tokenPattern, 'gi'), replacement)
}

/** Removes optional cover tokens that resolved to nothing, and the separator left behind with them. */
function blankOptionalCoverTokens(template, variableMap) {
    const variables = asPlainObject(variableMap)
    let output = String(template || '')

    if (!String(variables.assessor_credentials || '').trim()) {
        output = output.replace(/\s*·\s*{{\s*assessor_credentials\s*}}/gi, '')
    }

    for (const tokenName of OPTIONAL_COVER_TOKENS) {
        if (String(variables[tokenName] || '').trim()) continue
        output = output.replace(new RegExp(`{{\\s*${tokenName}\\s*}}`, 'gi'), '')
    }

    return output
}

/**
 * Fill a report template with its values and embed the generated body.
 *
 * Shared with the worker: a template that carries `{{generated_report_body}}` receives the draft
 * there; a tokenless template keeps its own structure and gets the draft appended.
 */
export function buildReportFromTemplate({ templateContent, generatedReportMarkdown, variableMap }) {
    const source = String(templateContent || '').trim()
    if (!source) {
        return String(generatedReportMarkdown || '').trim()
    }

    const hasGeneratedBodyToken = /{{\s*generated_report_body\s*}}/i.test(source)
    const hasTemplateTokens = /{{\s*[a-z0-9_]+\s*}}/i.test(source)

    let hydrated = source
    for (const [tokenName, tokenValue] of Object.entries(variableMap || {})) {
        hydrated = replaceTemplateTokenValue(hydrated, tokenName, tokenValue)
    }
    hydrated = blankOptionalCoverTokens(hydrated, variableMap)

    const generatedBody = String(generatedReportMarkdown || '').trim()
    if (!generatedBody) {
        return hydrated
    }

    if (hasGeneratedBodyToken) {
        const withEmbeddedBody = replaceTemplateTokenValue(hydrated, 'generated_report_body', generatedBody)
        if (withEmbeddedBody !== hydrated) {
            return withEmbeddedBody
        }
        return hydrated
    }

    // Tokenized templates already define structure; avoid duplicating large generated sections.
    if (hasTemplateTokens) {
        return hydrated
    }

    return `${hydrated}\n\n---\n\n${generatedBody}`
}

/**
 * Drop the FCA template scaffolding the worker does not keep in the stored draft: the clinical
 * draft notice, the "Generated Report Body" heading, and the header the composer adds before the
 * details table.
 */
export function removeFcaTemplateScaffolding(markdown) {
    const output = []
    let removingNotice = false
    let removingGeneratedHeader = false

    for (const line of String(markdown || '').replace(/\r\n/g, '\n').split('\n')) {
        const heading = /^#{1,6}\s+(.+?)\s*#*\s*$/.exec(line.trim())
        const headingText = String(heading?.[1] || '').trim().toLowerCase()

        if (removingNotice) {
            if (!heading) continue
            removingNotice = false
        }

        if (removingGeneratedHeader) {
            if (!line.trim() || /^(?:participant|practice):/i.test(line.trim())) continue
            removingGeneratedHeader = false
        }

        if (headingText === 'clinical draft notice') {
            removingNotice = true
            continue
        }
        if (headingText === 'generated report body') continue
        if (headingText === 'functional capacity assessment (draft)') {
            removingGeneratedHeader = true
            continue
        }

        output.push(line)
    }

    return output.join('\n').replace(/\n{3,}/g, '\n\n').trim()
}

/**
 * The builder's front pages, assembled exactly as the worker will write them: the practice template
 * with this run's cover values, followed by the report-details table that opens the body.
 */
export function buildFcaFrontPagesPreviewMarkdown({
    templateContent,
    patientName,
    ndisNumber,
    providerDetails,
    reportDate,
    builderFormData,
    reportConfig,
    participantIdentity,
    practiceName,
    generatedBody,
}) {
    const providerLines = nonEmptyLines(providerDetails)
    const variableMap = {
        patient_name: String(patientName || '').trim(),
        ndis_number: String(ndisNumber || '').trim(),
        report_date: formatAustralianDate(reportDate),
        provider_name: providerLines[0] || '',
        provider_contact: providerLines.slice(1).join(' · '),
        provider_details: providerLines.join(' · '),
        ...buildFcaCoverVariables({ builderFormData, reportConfig }),
    }
    // The worker opens the body with the report-details table; section 1 starts on the next page.
    // The preview uses that table when it has no draft body, so its second page is the second page
    // of the finished report rather than a different shape.
    const detailsMarkdown = buildFcaReportDetailsMarkdown({
        participantIdentity,
        builderFormData,
        patientName,
        practiceName,
    })
    const body = String(generatedBody || '').trim() || detailsMarkdown

    return removeFcaTemplateScaffolding(buildReportFromTemplate({
        templateContent,
        generatedReportMarkdown: body,
        variableMap,
    }))
}
