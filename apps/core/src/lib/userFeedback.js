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
const MAX_SELECTION_LENGTH = 20000
const MAX_SELECTIONS = 20

function asPlainObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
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
