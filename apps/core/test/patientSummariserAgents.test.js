import test from 'node:test'
import assert from 'node:assert/strict'
import {
    DEFAULT_ASSESSMENT_AGENT_CONFIG,
    DEFAULT_FCA_SUMMARISER_AGENT_CONFIG,
    DEFAULT_FCA_SUMMARISER_WORKER_PROMPT,
    isAgentActiveForPatient,
    normalizePatientAgents,
} from '../src/app/admin/patients/patientPageConfig.js'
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
