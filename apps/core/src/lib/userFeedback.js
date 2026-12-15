/**
 * Validation and value building for one feedback submission.
 *
 * Kept out of the route so it is testable under plain `node --test`. The `jsonb`
 * columns are serialised here for a reason: node-postgres turns a JavaScript array
 * parameter into a PostgreSQL array literal, so an empty `[]` arrives as `{}` and
 * fails `jsonb_typeof(attachments) = 'array'`. Parameters bound to a `jsonb` column
 * must be JSON text.
 */

export const FEEDBACK_CATEGORIES = ['general', 'bug', 'idea', 'praise', 'content']

/** UI labels for the categories, in the order the picker lists them. */
export const FEEDBACK_CATEGORY_LABELS = {
    general: 'General',
    bug: 'Problem',
    idea: 'Idea',
    praise: 'Praise',
    content: 'Content',
}

export const FEEDBACK_STATUSES = ['new', 'triaged', 'planned', 'in_progress', 'resolved', 'closed']

export const FEEDBACK_STATUS_LABELS = {
    new: 'New',
    triaged: 'Triaged',
    planned: 'Planned',
    in_progress: 'In progress',
    resolved: 'Resolved',
    closed: 'Closed',
}

export const FEEDBACK_TARGET_TYPES = [
    'patient_report',
    'report_draft',
    'transcript_summary',
    'patient_transcription',
    'assistant_message',
    'page',
    'other',
]

const MAX_BODY_LENGTH = 10000
const MAX_NOTE_LENGTH = 5000
const MAX_EXTERNAL_REF_LENGTH = 200
const MAX_SELECTION_LENGTH = 20000
const MAX_SELECTIONS = 20

function asPlainObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
}

function hasOwn(source, key) {
    return Object.prototype.hasOwnProperty.call(source, key)
}

function normalizeSelections(value) {
    if (!Array.isArray(value)) return []
    return value.slice(0, MAX_SELECTIONS).map((entry, index) => ({
        position: index,
        targetType: String(entry?.targetType ?? entry?.target_type ?? 'other').trim(),
        targetId: String(entry?.targetId ?? entry?.target_id ?? '').trim() || null,
        targetField: String(entry?.targetField ?? entry?.target_field ?? '').trim() || null,
        selectionText: String(entry?.selectionText ?? entry?.selection_text ?? '').trim(),
        selectionAnchorJson: JSON.stringify(
            asPlainObject(entry?.selectionAnchor ?? entry?.selection_anchor) ?? { v: 1 }
        ),
    }))
}

/**
 * Shape the rows joined onto a feedback list entry for the UI.
 *
 * Both APIs return `selections` as JSON from a subquery; this accepts camelCase
 * (the API alias) or snake_case (a raw row) and drops entries with no quoted text so
 * the viewer never opens an empty passage.
 *
 * @param {unknown} value
 * @returns {Array<{
 *   id: string,
 *   position: number,
 *   targetType: string,
 *   targetId: string | null,
 *   targetField: string | null,
 *   selectionText: string,
 *   selectionAnchor: object,
 *   createdAt: string | null,
 * }>}
 */
export function normalizeFeedbackSelections(value) {
    if (!Array.isArray(value)) return []

    return value
        .map((entry, index) => {
            const source = asPlainObject(entry)
            if (!source) return null
            const selectionText = String(source.selectionText ?? source.selection_text ?? '')
            if (!selectionText.trim()) return null
            const positionValue = Number(source.position)

            return {
                id: String(source.id ?? `selection-${index}`),
                position: Number.isFinite(positionValue) ? positionValue : index,
                targetType: String(source.targetType ?? source.target_type ?? 'other').trim() || 'other',
                targetId: source.targetId ?? source.target_id ?? null,
                targetField: String(source.targetField ?? source.target_field ?? '').trim() || null,
                selectionText,
                selectionAnchor: asPlainObject(source.selectionAnchor ?? source.selection_anchor) ?? {},
                createdAt: source.createdAt ?? source.created_at ?? null,
            }
        })
        .filter(Boolean)
        .sort((left, right) => left.position - right.position)
}

/**
 * @param {unknown} payload the parsed request body
 * @returns {{ error: string, status: number } | {
 *   category: string,
 *   body: string,
 *   pagePath: string | null,
 *   metadataJson: string,
 *   attachmentsJson: string,
 *   selections: Array<object>,
 * }}
 */
export function normalizeFeedbackSubmission(payload) {
    const source = asPlainObject(payload) ?? {}
    const category = String(source.category || 'general').trim().toLowerCase()
    const body = String(source.body || '').trim()
    const selections = normalizeSelections(source.selections)

    if (!FEEDBACK_CATEGORIES.includes(category)) {
        return { error: 'Unsupported feedback category', status: 400 }
    }
    if (!body || body.length > MAX_BODY_LENGTH) {
        return {
            error: `Feedback must be between 1 and ${MAX_BODY_LENGTH} characters`,
            status: 400,
        }
    }
    for (const selection of selections) {
        if (!FEEDBACK_TARGET_TYPES.includes(selection.targetType)) {
            return { error: 'Unsupported selection target', status: 400 }
        }
        if (!selection.selectionText || selection.selectionText.length > MAX_SELECTION_LENGTH) {
            return {
                error: `A quoted passage must be between 1 and ${MAX_SELECTION_LENGTH} characters`,
                status: 400,
            }
        }
    }

    return {
        category,
        body,
        pagePath: String(source.pagePath || '').trim() || null,
        metadataJson: JSON.stringify(asPlainObject(source.metadata) ?? {}),
        attachmentsJson: JSON.stringify(Array.isArray(source.attachments) ? source.attachments : []),
        selections,
    }
}

/**
 * Validate a note added to a submission by the team.
 *
 * Notes are short replies, so they cap lower than the submission itself. The route
 * calls this before it opens a connection, so a bad note never reaches the database.
 *
 * @param {unknown} payload the parsed request body
 * @returns {{ error: string, status: number } | { body: string }}
 */
export function normalizeFeedbackNote(payload) {
    const source = asPlainObject(payload) ?? {}
    const body = String(source.body || '').trim()

    if (!body || body.length > MAX_NOTE_LENGTH) {
        return {
            error: `A note must be between 1 and ${MAX_NOTE_LENGTH} characters`,
            status: 400,
        }
    }

    return { body }
}

/**
 * Validate a superadmin's edit to a submission.
 *
 * Only the fields present in the payload are returned, so a status change never
 * rewrites the body and vice versa. Optional columns can be cleared with an empty
 * string or `null`.
 *
 * @param {unknown} payload the parsed request body
 * @returns {{ error: string, status: number } | { updates: {
 *   status?: string,
 *   category?: string,
 *   body?: string,
 *   externalRef?: string | null,
 *   resolutionNote?: string | null,
 * }}}
 */
export function normalizeFeedbackStatusFilter(rawValue) {
    const status = String(rawValue || '').trim().toLowerCase()
    if (!status) return { status: null }
    if (!FEEDBACK_STATUSES.includes(status)) {
        return { error: 'Unsupported feedback status', status: 400 }
    }
    return { status }
}

export function normalizeFeedbackUpdate(payload) {
    const source = asPlainObject(payload)
    if (!source) {
        return { error: 'An update payload is required', status: 400 }
    }

    const updates = {}

    if (hasOwn(source, 'status')) {
        const status = String(source.status ?? '').trim().toLowerCase()
        if (!FEEDBACK_STATUSES.includes(status)) {
            return { error: 'Unsupported feedback status', status: 400 }
        }
        updates.status = status
    }

    if (hasOwn(source, 'category')) {
        const category = String(source.category ?? '').trim().toLowerCase()
        if (!FEEDBACK_CATEGORIES.includes(category)) {
            return { error: 'Unsupported feedback category', status: 400 }
        }
        updates.category = category
    }

    if (hasOwn(source, 'body')) {
        const body = String(source.body ?? '').trim()
        if (!body || body.length > MAX_BODY_LENGTH) {
            return {
                error: `Feedback must be between 1 and ${MAX_BODY_LENGTH} characters`,
                status: 400,
            }
        }
        updates.body = body
    }

    if (hasOwn(source, 'externalRef')) {
        const externalRef = String(source.externalRef ?? '').trim()
        if (externalRef.length > MAX_EXTERNAL_REF_LENGTH) {
            return {
                error: `An external reference must be at most ${MAX_EXTERNAL_REF_LENGTH} characters`,
                status: 400,
            }
        }
        updates.externalRef = externalRef || null
    }

    if (hasOwn(source, 'resolutionNote')) {
        const resolutionNote = String(source.resolutionNote ?? '').trim()
        if (resolutionNote.length > MAX_NOTE_LENGTH) {
            return {
                error: `A resolution note must be at most ${MAX_NOTE_LENGTH} characters`,
                status: 400,
            }
        }
        updates.resolutionNote = resolutionNote || null
    }

    if (Object.keys(updates).length === 0) {
        return { error: 'No feedback fields to update', status: 400 }
    }

    return { updates }
}
