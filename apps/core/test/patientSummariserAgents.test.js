import test from 'node:test'
import assert from 'node:assert/strict'
import {
    DEFAULT_FCA_SUMMARISER_AGENT_CONFIG,
    DEFAULT_FCA_SUMMARISER_WORKER_PROMPT,
    isAgentActiveForPatient,
    normalizePatientAgents,
} from '../src/app/admin/patients/patientPageConfig.js'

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
