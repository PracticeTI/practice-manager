import test from 'node:test'
import assert from 'node:assert/strict'
import {
    ASSESSMENT_AGENT_DEFINITIONS,
    DEFAULT_ASSESSMENT_AGENT_CONFIG,
    DEFAULT_FCA_SUMMARISER_AGENT_CONFIG,
    DEFAULT_FCA_SUMMARISER_WORKER_PROMPT,
    compareInactiveAgentCardsByFunder,
    isAgentActiveForPatient,
    isAgentCardInPlaceWindow,
    normalizePatientAgents,
    sortPatientAgentCards,
} from '../src/app/admin/patients/patientPageConfig.js'
import {
    ASSESSMENT_AGENT_STYLES,
    assessmentAgentConfigSignature,
    isAssessmentSummariserEnabled,
    resolvePatientAgentsKey,
} from '../src/lib/patientTranscriptSummaries.js'
import {
    ASSESSMENT_TEMPLATE_AGENT_KEYS,
    DEFAULT_ASSESSMENT_TEMPLATES,
    normalizeAssessmentTemplates,
    resolveAssessmentTemplateId,
} from '../src/lib/assessmentTemplates.js'
import {
    DEFAULT_WORKER_VISIBILITY,
    normalizeWorkerVisibility,
    WORKER_DEFINITIONS,
} from '../src/lib/aiWorkers.js'

const FCA_AGENT = { key: 'fcaSummariser' }

test('an untouched FCA Summariser follows the presence of an FCA summary', () => {
    const agents = normalizePatientAgents({ scribe: true })

    assert.equal(Object.prototype.hasOwnProperty.call(agents, 'fcaSummariser'), false)
    assert.equal(isAgentActiveForPatient(FCA_AGENT, { agents, fcaSummaryExists: true }), true)
    assert.equal(isAgentActiveForPatient(FCA_AGENT, { agents, fcaSummaryExists: false }), false)
})

test('an explicit FCA Summariser flag overrides the summary derivation', () => {
    assert.equal(isAgentActiveForPatient(FCA_AGENT, {
        agents: normalizePatientAgents({ fcaSummariser: false }),
        fcaSummaryExists: true,
    }), false)
    assert.equal(isAgentActiveForPatient(FCA_AGENT, {
        agents: normalizePatientAgents({ fcaSummariser: true }),
        fcaSummaryExists: false,
    }), true)
    // The snake_case alias survives older records.
    assert.equal(isAgentActiveForPatient(FCA_AGENT, {
        agents: normalizePatientAgents({ fca_summariser: true }),
        fcaSummaryExists: false,
    }), true)
})

test('FCA Summariser settings default to the FCA worker prompt and style', () => {
    const agents = normalizePatientAgents({
        fcaSummariser: true,
        fcaSummariserConfig: { includeActionItems: false },
    })

    assert.equal(agents.fcaSummariserConfig.includeActionItems, false)
    assert.equal(agents.fcaSummariserConfig.summaryStyle, DEFAULT_FCA_SUMMARISER_AGENT_CONFIG.summaryStyle)
    assert.equal(agents.fcaSummariserConfig.workerPrompt, DEFAULT_FCA_SUMMARISER_WORKER_PROMPT)
})

test('assessment builders persist camelCase and legacy snake_case enablement', () => {
    const agents = normalizePatientAgents({
        cansBuilder: true,
        fim_builder: true,
        whodas_builder: true,
        cansBuilderConfig: { transcriptId: 10, templateId: 'cans-template' },
    })

    assert.equal(agents.cansBuilder, true)
    assert.equal(agents.fimBuilder, true)
    assert.equal(agents.whodasBuilder, true)
    assert.deepEqual(agents.cansBuilderConfig, {
        ...DEFAULT_ASSESSMENT_AGENT_CONFIG,
        transcriptId: '10',
        templateId: 'cans-template',
    })
})

test('assessment builders are available to every domain unless hidden explicitly', () => {
    const builderKeys = ['cansBuilder', 'fimBuilder', 'whodasBuilder']

    assert.deepEqual(
        WORKER_DEFINITIONS.filter((worker) => builderKeys.includes(worker.key)).map((worker) => worker.label),
        ['CANS Drafter', 'FIM Drafter', 'WHODAS Drafter']
    )
    for (const key of builderKeys) {
        assert.equal(DEFAULT_WORKER_VISIBILITY[key], true)
    }

    const visibility = normalizeWorkerVisibility({ cansBuilder: false, fimBuilder: false, whodasBuilder: false })
    for (const key of builderKeys) assert.equal(visibility[key], false)
})

test('assessment builders share canonical summary styles across UI and workers', () => {
    for (const key of ['cansBuilder', 'fimBuilder', 'whodasBuilder']) {
        assert.equal(ASSESSMENT_AGENT_DEFINITIONS[key].style, ASSESSMENT_AGENT_STYLES[key])
    }
})

test('assessment enablement and config changes read camelCase and legacy records', () => {
    assert.equal(isAssessmentSummariserEnabled({ agents: { cans_builder: true } }, 'cansBuilder'), true)
    assert.equal(isAssessmentSummariserEnabled({ patientAgents: { fimBuilder: true } }, 'fimBuilder'), true)
    assert.notEqual(
        assessmentAgentConfigSignature({ patientAgents: { whodasBuilderConfig: { transcriptId: '4', templateId: 'old' } } }, 'whodasBuilder'),
        assessmentAgentConfigSignature({ patientAgents: { whodasBuilderConfig: { transcriptId: '4', templateId: 'new' } } }, 'whodasBuilder')
    )
})

test('switching an assessment agent on writes to the key the participant already uses', () => {
    // An older record keeps its toggles under `agents`; writing `patientAgents` beside it would
    // hide every agent the legacy record does not repeat.
    assert.equal(resolvePatientAgentsKey({ agents: { scribe: true } }), 'agents')
    assert.equal(resolvePatientAgentsKey({ patientAgents: { scribe: true } }), 'patientAgents')
    assert.equal(resolvePatientAgentsKey({ patientAgents: {}, agents: { scribe: true } }), 'patientAgents')
    assert.equal(resolvePatientAgentsKey({}), 'patientAgents')
    assert.equal(resolvePatientAgentsKey(null), 'patientAgents')
})

test('inactive agent cards lead with helpers associated with the patient funder', () => {
    const cards = [
        { key: 'general', label: 'Transcript Summariser' },
        { key: 'tac', label: 'HSR Summariser', style: 'tacHelper' },
        { key: 'ndis-z', label: 'WHODAS Drafter', style: 'ndisHelper' },
        { key: 'ndis-a', label: 'FCA Summariser', style: 'ndisHelper' },
    ]

    assert.deepEqual(
        cards.toSorted((left, right) => compareInactiveAgentCardsByFunder(left, right, 'NDIS')).map((card) => card.key),
        ['ndis-a', 'ndis-z', 'general', 'tac']
    )
    assert.deepEqual(
        cards.toSorted((left, right) => compareInactiveAgentCardsByFunder(left, right, 'tac')).map((card) => card.key),
        ['tac', 'general', 'ndis-a', 'ndis-z']
    )
})

test('inactive agent cards retain grouped alphabetical order for other funders', () => {
    const cards = [
        { key: 'tac', label: 'HSR Summariser', style: 'tacHelper' },
        { key: 'general-b', label: 'Transcript Summariser' },
        { key: 'ndis', label: 'FCA Summariser', style: 'ndisHelper' },
        { key: 'general-a', label: 'Billing' },
    ]

    assert.deepEqual(
        cards.toSorted((left, right) => compareInactiveAgentCardsByFunder(left, right, 'WorkCover')).map((card) => card.key),
        ['general-a', 'general-b', 'ndis', 'tac']
    )
})

test('switched-off agent cards hold their normal slot during the placement override', () => {
    const cards = [
        { key: 'billing', label: 'Billing' },
        { key: 'hsrSummariser', label: 'HSR Summariser', style: 'tacHelper' },
        { key: 'scribe', label: 'Transcript Summariser' },
    ]
    const isActive = (agent) => agent.key === 'hsrSummariser'

    // Default ordering hoists the one switched-on card above the inactive group.
    assert.deepEqual(
        sortPatientAgentCards(cards, { isActive }).map((agent) => agent.key),
        ['hsrSummariser', 'billing', 'scribe']
    )
    // Pinned in place, it stays where its card type and label put it.
    assert.deepEqual(
        sortPatientAgentCards(cards, { isActive, keepInPlace: true }).map((agent) => agent.key),
        ['billing', 'scribe', 'hsrSummariser']
    )
})

test('the placement override follows the viewer local day', () => {
    assert.equal(isAgentCardInPlaceWindow(new Date(2026, 11, 10, 23, 59, 59)), true)
    assert.equal(isAgentCardInPlaceWindow(new Date(2026, 11, 11, 23, 59, 59)), true)
    assert.equal(isAgentCardInPlaceWindow(new Date(2026, 11, 12, 0, 0, 1)), false)
    assert.equal(isAgentCardInPlaceWindow(new Date('not-a-date')), false)
})

test('assessment template defaults cover every drafter and drop unknown keys', () => {
    assert.deepEqual(Object.keys(DEFAULT_ASSESSMENT_TEMPLATES).sort(), [...ASSESSMENT_TEMPLATE_AGENT_KEYS].sort())
    assert.deepEqual(
        normalizeAssessmentTemplates({ fimBuilder: ' library:fim.md ', scribe: 'nope' }),
        { cansBuilder: '', fimBuilder: 'library:fim.md', whodasBuilder: '' }
    )
})

test('an assessment template resolves from the participant, then the practice, then nothing', () => {
    const practiceDefaults = { fimBuilder: 'library:fim.md', cansBuilder: '' }

    // The participant's own link wins over the practice default.
    assert.equal(
        resolveAssessmentTemplateId({
            agentKey: 'fimBuilder',
            patientAgents: { fimBuilderConfig: { templateId: 'library:funder-fim.md' } },
            practiceDefaults,
        }),
        'library:funder-fim.md'
    )
    // No participant link, so the practice default applies to every participant.
    assert.equal(resolveAssessmentTemplateId({ agentKey: 'fimBuilder', patientAgents: {}, practiceDefaults }), 'library:fim.md')
    // Nothing linked anywhere stays empty so the caller can ask rather than guess.
    assert.equal(resolveAssessmentTemplateId({ agentKey: 'cansBuilder', patientAgents: {}, practiceDefaults }), '')
    assert.equal(resolveAssessmentTemplateId({ agentKey: 'whodasBuilder', practiceDefaults: undefined }), '')
})
