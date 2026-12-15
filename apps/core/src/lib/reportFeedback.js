// Passage feedback for the report viewer/editor.
//
// The viewer lets an admin select a passage and send quick thumbs-up/down feedback or a
// comment about it. The submit route (`/api/admin/feedback`) already accepts `selections`;
// this module builds the payload and the relocatable anchor stored in
// `user_feedback_selections.selection_anchor`.
//
// The anchor survives the report being edited later: it carries the exact quote, a little
// surrounding context, offsets, the heading trail above the passage and a hash of the
// rendered source. The DOM selection glue lives in `ReportFeedbackOverlay.jsx`; everything
// here is string-only so it can be tested under `node --test`.

export const MAX_REPORT_FEEDBACK_BODY_LENGTH = 10000
export const MAX_REPORT_FEEDBACK_QUOTE_LENGTH = 20000
const DEFAULT_ANCHOR_CONTEXT = 40
const MAX_AUTO_QUOTE_LENGTH = 600

export const REPORT_FEEDBACK_KINDS = ['up', 'down', 'comment']

export const REPORT_FEEDBACK_ACTIONS = {
    up: {
        category: 'praise',
        label: 'Thumb up',
        description: 'Send positive feedback on the selected passage',
        autoBodyPrefix: 'Thumbs up on the selected passage',
    },
    down: {
        category: 'bug',
        label: 'Thumb down',
        description: 'Send a problem report on the selected passage',
        autoBodyPrefix: 'Thumbs down on the selected passage',
    },
    comment: {
        category: 'content',
        label: 'Comment',
        description: 'Comment on the selected passage',
        autoBodyPrefix: 'Comment on the selected passage',
    },
}

/** Stable FNV-1a hash used to tie an anchor to the source it was captured from. */
export function hashReportSource(value) {
    const source = String(value || '')
    let hash = 0x811c9dc5
    for (let index = 0; index < source.length; index += 1) {
        hash ^= source.charCodeAt(index)
        hash = Math.imul(hash, 0x01000193)
    }
    return (hash >>> 0).toString(16).padStart(8, '0')
}

function normalizeHeadings(headings) {
    if (!Array.isArray(headings)) return []
    return headings
        .map((heading) => {
            if (typeof heading === 'string') {
                return { level: 1, text: heading.trim(), start: 0 }
            }
            if (!heading || typeof heading !== 'object') return null
            const text = String(heading.text || '').trim()
            if (!text) return null
            return {
                level: Math.max(1, Number.parseInt(heading.level, 10) || 1),
                text,
                start: Math.max(0, Math.floor(Number(heading.start) || 0)),
            }
        })
        .filter(Boolean)
        .sort((left, right) => left.start - right.start)
}

function resolveHeadingPath(headings, position) {
    const stack = []
    for (const heading of normalizeHeadings(headings)) {
        if (heading.start > position) break
        while (stack.length > 0 && stack[stack.length - 1].level >= heading.level) {
            stack.pop()
        }
        stack.push(heading)
    }
    return stack.map((heading) => heading.text)
}

/**
 * Build the anchor for a selection over `text` (the concatenated rendered report text).
 *
 * Whitespace around the selection is trimmed so the stored quote matches the trimmed
 * `selection_text` the API normalises, and `start`/`end` point at that trimmed range.
 * Returns null when the range is empty or whitespace-only.
 */
export function buildSelectionAnchor({
    text,
    start,
    end,
    headings = [],
    sourceHash = '',
    contextLength = DEFAULT_ANCHOR_CONTEXT,
    page = null,
    line = null,
} = {}) {
    const source = String(text ?? '')
    let rangeStart = Math.max(0, Math.min(source.length, Math.floor(Number(start) || 0)))
    let rangeEnd = Math.max(rangeStart, Math.min(source.length, Math.floor(Number(end) || 0)))
    if (rangeEnd <= rangeStart) return null

    const raw = source.slice(rangeStart, rangeEnd)
    if (!raw.trim()) return null

    rangeStart += raw.length - raw.trimStart().length
    rangeEnd -= raw.length - raw.trimEnd().length
    const quote = source.slice(rangeStart, rangeEnd)
    if (!quote) return null

    const context = Math.max(0, Math.floor(Number(contextLength) || 0))
    const prefix = context > 0 ? source.slice(Math.max(0, rangeStart - context), rangeStart) : ''
    const suffix = context > 0 ? source.slice(rangeEnd, Math.min(source.length, rangeEnd + context)) : ''

    const pageNumber = toPositiveInteger(page)
    const lineNumber = toPositiveInteger(line)

    return {
        v: 1,
        quote,
        prefix,
        suffix,
        start: rangeStart,
        end: rangeEnd,
        headingPath: resolveHeadingPath(headings, rangeStart),
        page: pageNumber,
        line: lineNumber,
        sourceHash: String(sourceHash || hashReportSource(source)),
    }
}

function toPositiveInteger(value) {
    if (value === null || value === undefined || value === '') return null
    const parsed = Math.floor(Number(value))
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function commonPrefixLength(left, right) {
    let count = 0
    const limit = Math.min(left.length, right.length)
    while (count < limit && left[count] === right[count]) count += 1
    return count
}

function commonSuffixLength(left, right) {
    let count = 0
    const limit = Math.min(left.length, right.length)
    while (count < limit && left[left.length - 1 - count] === right[right.length - 1 - count]) count += 1
    return count
}

/**
 * Find an anchor's quote in `text`, preferring the recorded offsets and then the
 * prefix/suffix context when the same words appear more than once.
 *
 * Returns `{ start, end, score }` or null when the quote is no longer in the text.
 */
export function locateAnchorInText(text, anchor) {
    const source = String(text ?? '')
    const rawQuote = anchor?.quote ?? anchor?.exact ?? ''
    const quote = String(rawQuote)
    if (!source || !quote) return null

    const rawStart = anchor?.start
    const requestedStart = rawStart !== null && rawStart !== undefined && rawStart !== '' && Number.isFinite(Number(rawStart))
        ? Math.max(0, Math.floor(Number(rawStart)))
        : null
    if (
        requestedStart !== null
        && requestedStart + quote.length <= source.length
        && source.slice(requestedStart, requestedStart + quote.length) === quote
    ) {
        return { start: requestedStart, end: requestedStart + quote.length, score: Number.MAX_SAFE_INTEGER }
    }

    const prefix = String(anchor?.prefix || '')
    const suffix = String(anchor?.suffix || '')
    let best = null

    let searchFrom = 0
    while (searchFrom <= source.length) {
        const index = source.indexOf(quote, searchFrom)
        if (index === -1) break
        const end = index + quote.length
        let score = 0
        if (prefix) {
            const before = source.slice(Math.max(0, index - prefix.length), index)
            score += commonSuffixLength(before, prefix)
        }
        if (suffix) {
            const after = source.slice(end, end + suffix.length)
            score += commonPrefixLength(after, suffix)
        }
        if (
            !best
            || score > best.score
            || (score === best.score
                && requestedStart !== null
                && Math.abs(index - requestedStart) < Math.abs(best.start - requestedStart))
        ) {
            best = { start: index, end, score }
        }
        searchFrom = index + Math.max(1, quote.length)
    }

    return best
}

function autoQuote(quote) {
    if (quote.length <= MAX_AUTO_QUOTE_LENGTH) return quote
    return `${quote.slice(0, MAX_AUTO_QUOTE_LENGTH)}…`
}

/**
 * Build the `/api/admin/feedback` request body for a passage action.
 *
 * `kind` is `up`, `down` or `comment`. A comment needs some text; the two thumb actions
 * generate a short body from the quoted passage so the submission is useful even with no
 * extra note. The selection target is `report_draft` while editing and `patient_report`
 * while reading the formatted report.
 */
export function buildReportFeedbackSubmission({
    kind,
    comment = '',
    selection = null,
    report = null,
    reportTitle = '',
    mode = 'view',
    pagePath = '',
    metadata = {},
} = {}) {
    const action = REPORT_FEEDBACK_ACTIONS[kind]
    if (!action) {
        return { error: 'Unsupported feedback action', status: 400 }
    }

    const note = String(comment || '').trim()
    if (kind === 'comment' && !note) {
        return { error: 'A comment is required', status: 400 }
    }
    if (note.length > MAX_REPORT_FEEDBACK_BODY_LENGTH) {
        return {
            error: `A comment must be at most ${MAX_REPORT_FEEDBACK_BODY_LENGTH} characters`,
            status: 400,
        }
    }

    const quote = String(selection?.quote ?? selection?.selectionText ?? '')
        .trim()
        .slice(0, MAX_REPORT_FEEDBACK_QUOTE_LENGTH)
    const anchor = selection?.anchor ?? selection?.selectionAnchor ?? null
    const selectionAnchor = anchor && typeof anchor === 'object' && !Array.isArray(anchor) ? anchor : null

    let body
    if (kind === 'comment') {
        body = note
    } else {
        const autoBody = quote
            ? `${action.autoBodyPrefix}: “${autoQuote(quote)}”`
            : action.autoBodyPrefix
        body = note ? `${autoBody}\n\n${note}` : autoBody
        body = body.slice(0, MAX_REPORT_FEEDBACK_BODY_LENGTH)
    }

    const targetType = mode === 'edit' || mode === 'report_draft' ? 'report_draft' : 'patient_report'
    const targetId = report?.id !== null && report?.id !== undefined && String(report.id).trim()
        ? String(report.id).trim()
        : null
    const selections = quote && selectionAnchor
        ? [{
            targetType,
            targetId,
            targetField: 'report_markdown',
            selectionText: quote,
            selectionAnchor,
        }]
        : []

    const baseMetadata = metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : {}
    const resolvedMetadata = {
        ...baseMetadata,
        feedbackKind: kind,
        reportId: report?.id ?? null,
        patientId: report?.patientId ?? null,
        reportTitle: String(reportTitle || report?.title || '').trim() || null,
        viewMode: mode,
    }

    return {
        payload: {
            category: action.category,
            body,
            pagePath: String(pagePath || '').trim() || null,
            metadata: resolvedMetadata,
            selections,
        },
    }
}
