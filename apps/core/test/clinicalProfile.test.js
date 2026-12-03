import test from 'node:test'
import assert from 'node:assert/strict'

import {
    buildInitialClinicalProfile,
    normalizeClinicalProfile,
    resolveFundingReferenceLabel,
} from '../src/app/admin/patients/clinicalProfile.js'

test('normalizes stored clinical profile entries without dropping useful provenance', () => {
    assert.deepEqual(normalizeClinicalProfile([
        { id: 'one', label: '  Diagnosis  ', value: '  Example diagnosis  ', source: ' Intake form ' },
        null,
    ]), [
        {
            id: 'one',
            label: 'Diagnosis',
            value: 'Example diagnosis',
            source: 'Intake form',
        },
    ])
})

test('keeps an explicitly stored clinical profile as the source of truth', () => {
    const stored = [{ id: 'manual', label: 'NDIS objective', value: 'A reviewed objective', source: 'Manual' }]

    assert.deepEqual(buildInitialClinicalProfile({
        clinicalProfile: stored,
        splosePatient: { diagnosis: 'Should not be added' },
    }), stored)
})

test('builds initial entries from imported diagnoses and intake objectives', () => {
    assert.deepEqual(buildInitialClinicalProfile({
        splosePatient: { diagnosis: 'Autism spectrum disorder' },
        sploseAnswers: { ndis_goals: '1. Live independently\n2. Improve community access' },
    }), [
        {
            id: 'imported-diagnosis',
            label: 'Diagnosis',
            value: 'Autism spectrum disorder',
            source: 'Patient record',
        },
        {
            id: 'imported-ndis-goal-1',
            label: 'NDIS objective',
            value: 'Live independently',
            source: 'Intake form',
        },
        {
            id: 'imported-ndis-goal-2',
            label: 'NDIS objective',
            value: 'Improve community access',
            source: 'Intake form',
        },
    ])
})

test('labels the funding reference according to the selected source', () => {
    assert.equal(resolveFundingReferenceLabel('NDIS'), 'Participant number')
    assert.equal(resolveFundingReferenceLabel('TAC'), 'TAC claim number')
    assert.equal(resolveFundingReferenceLabel('WorkCover'), 'WorkCover reference number')
    assert.equal(resolveFundingReferenceLabel('HCP/ My Aged Care'), 'Care recipient number')
    assert.equal(resolveFundingReferenceLabel(''), 'Reference number')
})

