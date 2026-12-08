/**
 * Practice-level template links for the assessment drafters (WHODAS 2.0, CANS, FIM).
 *
 * The instrument a drafter fills in is the same for every participant, so binding the template
 * once per practice is the default. A participant's own agent config can still override it, which
 * is what a funder-specific variant needs.
 *
 * Pure module: imported by server routes and the admin UI.
 */

/** The drafters that fill a Template Library template, keyed by their patient-agent key. */
export const ASSESSMENT_TEMPLATE_AGENTS = [
    { key: 'whodasBuilder', instrument: 'WHODAS 2.0', label: 'WHODAS Drafter' },
    { key: 'cansBuilder', instrument: 'CANS', label: 'CANS Drafter' },
    { key: 'fimBuilder', instrument: 'FIM', label: 'FIM Drafter' },
]

export const ASSESSMENT_TEMPLATE_AGENT_KEYS = ASSESSMENT_TEMPLATE_AGENTS.map((agent) => agent.key)

export const DEFAULT_ASSESSMENT_TEMPLATES = ASSESSMENT_TEMPLATE_AGENT_KEYS.reduce((templates, key) => {
    templates[key] = ''
    return templates
}, {})

/** Stored default template per drafter, dropping unknown keys and blank ids. */
export function normalizeAssessmentTemplates(value) {
    const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
    return ASSESSMENT_TEMPLATE_AGENT_KEYS.reduce((templates, key) => {
        templates[key] = String(source[key] || '').trim()
        return templates
    }, {})
}

/** The practice default for one drafter, or '' when the practice has not linked one. */
export function readPracticeTemplateId(assessmentTemplates, agentKey) {
    const templates = normalizeAssessmentTemplates(assessmentTemplates)
    return templates[agentKey] || ''
}

/**
 * The template a draft should use: the participant's own link wins, then the practice default.
 *
 * Returns '' when neither is set, which the caller must treat as "ask the clinician" rather than
 * drafting against a template nobody chose.
 */
export function resolveAssessmentTemplateId({ explicit, agentKey, patientAgents, practiceDefaults }) {
    const direct = String(explicit || '').trim()
    if (direct) return direct

    const agents = patientAgents && typeof patientAgents === 'object' && !Array.isArray(patientAgents)
        ? patientAgents
        : {}
    const patientConfig = agentKey ? agents[`${agentKey}Config`] : null
    const override = patientConfig && typeof patientConfig === 'object' && !Array.isArray(patientConfig)
        ? String(patientConfig.templateId || '').trim()
        : ''
    if (override) return override

    return agentKey ? readPracticeTemplateId(practiceDefaults, agentKey) : ''
}
