import assert from 'node:assert/strict'
import test from 'node:test'

import {
    buildFcaCanonicalFactSheet,
    formatFcaCanonicalFactSheet,
    runFcaCanonicalFactQa,
} from '../src/jobs/fcaCanonicalFacts.js'

test('clinician-entered current facts override older conflicting evidence', () => {
    const facts = buildFcaCanonicalFactSheet({
        builderFormData: {
            currentSupportSchedule: '6 hours per day: 4 hours morning and 2 hours afternoon',
        },
        evidenceLines: [
            '[Evidence source: clinical notes] 2 hours per week care worker support recorded 20/11/2025.',
            '[Evidence source: attached documents] Exact support hours are not documented.',
        ],
    })
    const support = facts.find((fact) => fact.id === 'support-hours')

    assert.match(support.value, /6 hours per day/i)
    assert.equal(support.explicit, true)
    assert.ok(support.conflicts.length > 0)
})

test('most recent dated evidence wins when no clinician override exists', () => {
    const facts = buildFcaCanonicalFactSheet({
        evidenceLines: [
            '[Evidence source: clinical notes] 2025-01-02: inpatient at Maroondah awaiting discharge.',
            '[Evidence source: clinical notes] 2025-03-01: discharged from hospital and receiving rehabilitation at home.',
        ],
    })
    const hospital = facts.find((fact) => fact.id === 'hospital-status')

    assert.match(hospital.value, /discharged from hospital/i)
    assert.match(hospital.conflicts[0].value, /inpatient at Maroondah/i)
})

test('formats one shared fact sheet and flags a conflicting output value', () => {
    const facts = [{
        id: 'support-hours',
        label: 'Current support hours and schedule',
        critical: true,
        value: '6 hours per day',
        source: 'clinician-entered builder details',
        explicit: true,
        conflicts: [{ value: '2 hours per week' }],
    }]

    assert.match(formatFcaCanonicalFactSheet(facts), /\[Canonical fact: support-hours\]/)
    const findings = runFcaCanonicalFactQa({
        markdown: 'The participant receives 2 hours per week of support.',
        facts,
    })
    assert.equal(findings[0].code, 'canonical-fact-conflict')
    assert.equal(findings[0].severity, 'high')
})

test('flags incompatible categorical states such as discharge versus inpatient', () => {
    const findings = runFcaCanonicalFactQa({
        markdown: 'The participant remains an inpatient awaiting rehabilitation.',
        facts: [{
            id: 'hospital-status',
            label: 'Current hospital or rehabilitation status',
            critical: true,
            value: 'Discharged from hospital and returned home on 1 March 2025.',
            conflicts: [{ value: 'Inpatient at Maroondah awaiting rehabilitation.' }],
        }],
    })

    assert.ok(findings.some((finding) => finding.code === 'canonical-fact-conflict'))
})
