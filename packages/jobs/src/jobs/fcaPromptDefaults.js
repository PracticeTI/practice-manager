/**
 * Default FCA prompt text, shared by the worker and the admin screens.
 *
 * This module is pure data on purpose: the admin report settings preview and the FCA builder both
 * import it into a browser bundle, so it must not import the worker or anything Node-only.
 *
 * Only the voice block is editable per domain. Every mechanical rule (length, markdown shape, table
 * placement, attribution, page layout) is owned by the worker, stated once, so a saved prompt cannot
 * contradict the rules the writer appends. See `buildFcaSectionRules` and `buildPromptGuardrails`
 * in fcaReportGeneration.js.
 */

/** How the practice writes, not what it must do. Stored as `fcaPromptConfig.systemPromptTemplate`. */
export const FCA_VOICE_PROMPT_DEFAULT = [
    'You are an expert occupational therapist writing NDIS Functional Capacity Assessment sections for plan review.',
    'Write in professional Australian clinical English: specific, measured, readable and grounded in real-world function, in the assessing clinician\'s own voice.',
].join(' ')

/** Where the per-section facts go. Tokens only: the rules that surround them are code-owned. */
export const FCA_USER_PROMPT_TEMPLATE_DEFAULT = [
    'Section: {{SECTION_TITLE}}',
    '',
    'Participant: {{PATIENT_NAME}}',
    '',
    'Practice: {{PRACTICE_NAME}}',
    '',
    'Evidence:',
    '- {{EVIDENCE_LINES_OR_NO_DIRECT_EVIDENCE}}',
    '',
    'Approved language stems (style guidance only; do not copy them verbatim):',
    '- {{APPROVED_SNIPPETS_OR_NONE}}',
].join('\n')
