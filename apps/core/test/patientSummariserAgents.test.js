import test from 'node:test'
import assert from 'node:assert/strict'
import {
    ASSESSMENT_AGENT_DEFINITIONS,
    DEFAULT_ASSESSMENT_AGENT_CONFIG,
    DEFAULT_FCA_SUMMARISER_AGENT_CONFIG,
    DEFAULT_FCA_SUMMARISER_WORKER_PROMPT,
    compareInactiveAgentCardsByFunder,
    isAgentActiveForPatient,
    normalizePatientAgents,
} from '../src/app/admin/patients/patientPageConfig.js'
import {
    ASSESSMENT_AGENT_STYLES,
    assessmentAgentConfigSignature,
    isAssessmentSummariserEnabled,
} from '../src/lib/patientTranscriptSummaries.js'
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
