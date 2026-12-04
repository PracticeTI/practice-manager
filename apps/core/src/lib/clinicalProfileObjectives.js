// Reading a patient's goals and objectives out of a document's text.
//
// Two paths use this module: the Clinical Profile's "Add from file" action, which asks the model
// to read objectives out of prose (letters, plans) and falls back to the local heading/list parser
// when AI is unavailable, and that parser on its own.
//
// Server-only in practice: the extractor is pure, but the prompt/response helpers are only used by
// the objectives route so neither enters a client bundle.

const LIST_ITEM_PATTERN = /^(?:[-*•·▪◦‣–]|\d{1,2}[.)]|[a-z][.)])\s+/
const OBJECTIVE_HEADING_PATTERN = /^(?:#{1,6}\s*)?(?:\d{1,2}(?:\.\d{1,2})*\s*[.)]?\s*)?(?:(?:ndis|smart|functional|therapy|treatment|client(?:'s|’s)?|participant(?:'s|’s)?|their|individual)\s+)*(?:goals?|objectives?)(?:\s*(?:and|&|\/)\s*(?:goals?|objectives?))?\s*:?\s*$/i
const INLINE_OBJECTIVE_PATTERN = /^(?:\d{1,2}[.)]\s*)?(?:ndis\s+)?(?:goal|objective)\s*\d{0,2}\s*[:\-–]\s*(.+)$/i
const SECTION_HEADING_KEYWORDS = /^(?:summary|background|history|medical history|diagnos[ei]s|diagnoses|assessment|findings|recommendations?|strategies|interventions?|supports?|review|plan|conclusion|appendix|references|next steps)\b/i
const MAX_EXTRACTED_OBJECTIVES = 30
const MAX_EXTRACTED_OBJECTIVE_LENGTH = 600

function stripMarkdown(line) {
    return String(line || '').replace(/\*\*/g, '').replace(/^#{1,6}\s*/, '').trim()
}

function collapseWhitespace(value) {
    return String(value || '').replace(/\s+/g, ' ').trim()
}

/**
 * A collected objective has to read like one: ignore headings, list markers that survived,
 * "N/A" placeholders, and paragraphs long enough to be prose rather than a single objective.
 */
function isUsableObjective(value) {
    const text = collapseWhitespace(value).replace(/^[-–—:;,\s]+/, '')
    if (text.length < 4 || text.length > MAX_EXTRACTED_OBJECTIVE_LENGTH) return false
    return !/^(?:n\/?a|none|nil|not applicable)[.:]?$/i.test(text)
}

function looksLikeSectionHeading(line) {
    const text = stripMarkdown(line)
    if (!text || text.length > 80) return false
    if (LIST_ITEM_PATTERN.test(text)) return false
    if (/[.;:!?,]$/.test(text)) return false
    if (SECTION_HEADING_KEYWORDS.test(text)) return true

    const words = text.split(/\s+/)
    if (words.length > 10) return false
    const allCaps = text === text.toUpperCase() && /[A-Z]/.test(text)
    const titleCase = words.filter((word) => /^[A-Z]/.test(word)).length >= Math.ceil(words.length * 0.6)
    return allCaps || titleCase
}

/**
 * Pull goal/objective statements out of a document's extracted text.
 *
 * Two shapes are recognised: items under a goals/objectives heading (until the next heading),
 * and inline "Objective: ..." lines anywhere in the text. A section is read as a list when it
 * carries list markers, otherwise its paragraphs are used, so prose around a list cannot be
 * mistaken for an objective. Everything is returned as plain strings so the caller decides which
 * label and provenance to give each entry.
 */
export function extractObjectivesFromText(text) {
    const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n')
    const found = []
    const seen = new Set()

    const addValue = (value) => {
        const cleaned = collapseWhitespace(value)
        if (!isUsableObjective(cleaned)) return
        const key = cleaned.toLowerCase()
        if (seen.has(key)) return
        seen.add(key)
        found.push(cleaned)
    }

    let section = null

    const commitParagraph = () => {
        if (!section || !section.paragraph) return
        section.paragraphs.push(section.paragraph)
        section.paragraph = null
    }

    const readSection = () => {
        if (!section) return
        commitParagraph()
        const values = section.items.length > 0 ? section.items : section.paragraphs
        values.forEach(addValue)
        section = null
    }

    let previousLine = ''

    for (const rawLine of lines) {
        const line = rawLine.trim()

        if (OBJECTIVE_HEADING_PATTERN.test(stripMarkdown(line))) {
            readSection()
            section = { items: [], paragraphs: [], paragraph: null }
            previousLine = line
            continue
        }

        const listMatch = line.match(LIST_ITEM_PATTERN)
        const contentLine = listMatch ? line.slice(listMatch[0].length).trim() : line
        const inlineMatch = contentLine.match(INLINE_OBJECTIVE_PATTERN)
        if (inlineMatch) {
            addValue(inlineMatch[1])
            previousLine = line
            continue
        }

        if (!section) {
            previousLine = line
            continue
        }

        if (!line) {
            commitParagraph()
            previousLine = line
            continue
        }

        // A heading only ends the section when it starts a new block, so a wrapped sentence that
        // happens to be title case does not cut the list short. Known section words always end it.
        const previousEndedBlock = !previousLine || /[.!?:;]$/.test(previousLine)
        if (looksLikeSectionHeading(line) && (previousEndedBlock || SECTION_HEADING_KEYWORDS.test(stripMarkdown(line)))) {
            readSection()
            previousLine = line
            continue
        }

        if (listMatch) {
            commitParagraph()
            section.items.push(contentLine)
        } else if (section.items.length > 0) {
            // Text after a list item only continues it when the item is still mid-sentence;
            // prose after the list is not an objective.
            const lastIndex = section.items.length - 1
            if (!/[.!?]$/.test(section.items[lastIndex])) {
                section.items[lastIndex] = `${section.items[lastIndex]} ${contentLine}`
            }
        } else if (contentLine.length <= 120 && /:$/.test(contentLine)) {
            // A lead-in such as "The participant would like to:" introduces the list rather than
            // being an objective of its own.
            commitParagraph()
        } else {
            section.paragraph = section.paragraph ? `${section.paragraph} ${contentLine}` : contentLine
        }

        previousLine = line
    }

    readSection()

    return found.slice(0, MAX_EXTRACTED_OBJECTIVES)
}

/** Prompt cap; a long report is read for its goals, not reproduced. */
export const MAX_OBJECTIVE_PROMPT_CHARS = 24000

export const OBJECTIVES_SYSTEM_PROMPT = `You extract a person's goals and objectives from a clinical or funding document.

Rules:
- Only return goals/objectives the document states or directly attributes to the person.
- Start every objective with a verb and leave out the person: write "Maintain self-care and domestic activities with dignity", not "The participant will maintain self-care and domestic activities with dignity".
- Ignore headings, tables of contents, instructions, form labels, assessment scores, funding justifications, strategies/interventions, and recommendations that are not written as a goal.
- Support needs, risk controls, care requirements and assessment descriptors are not objectives, even when they read as future actions.
- If the document only assesses needs or function and states no goals or objectives, return {"objectives": []}.
- Keep the person's own wording where it is already goal-shaped; do not invent detail.
- Return at most 15 objectives, most important first.
- Respond with valid JSON only, no extra text: {"objectives": ["<objective>", "..."]}
- If the document states no goals or objectives, return {"objectives": []}.`

/**
 * Read the model's JSON answer without trusting its framing: models sometimes wrap JSON in a
 * fenced block or add a sentence around it, and an object or bare array are both acceptable.
 */
export function parseObjectivesResponse(rawText) {
    const text = String(rawText || '').trim()
    if (!text) return []

    const unfenced = text
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/```\s*$/, '')
        .trim()

    let payload = null
    const candidates = [unfenced]
    const start = unfenced.indexOf('{')
    const end = unfenced.lastIndexOf('}')
    if (start >= 0 && end > start) candidates.push(unfenced.slice(start, end + 1))

    for (const candidate of candidates) {
        try {
            payload = JSON.parse(candidate)
            break
        } catch {
            payload = null
        }
    }

    const values = Array.isArray(payload)
        ? payload
        : Array.isArray(payload?.objectives)
            ? payload.objectives
            : []
    return normalizeObjectiveList(values)
}

/** Trim, drop blanks/duplicates, and cap a list of objectives from any source. */
export function normalizeObjectiveList(values) {
    const seen = new Set()
    const result = []

    for (const value of Array.isArray(values) ? values : []) {
        const raw = typeof value === 'string'
            ? value
            : value?.objective ?? value?.text ?? value?.value
        const cleaned = collapseWhitespace(raw)
        if (!isUsableObjective(cleaned)) continue

        const key = cleaned.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        result.push(cleaned)
        if (result.length >= MAX_EXTRACTED_OBJECTIVES) break
    }

    return result
}

/** Objectives from two sources, in priority order, without duplicates. */
export function mergeObjectives(primary, secondary) {
    return normalizeObjectiveList([...(primary || []), ...(secondary || [])])
}
