import test from 'node:test'
import assert from 'node:assert/strict'

import {
    buildInitialClinicalProfile,
    normalizeClinicalProfile,
    resolveFundingReferenceLabel,
    resolveObjectiveTypeLabel,
} from '../src/app/admin/patients/clinicalProfile.js'
import {
    extractObjectivesFromText,
    mergeObjectives,
    parseObjectivesResponse,
} from '../src/lib/clinicalProfileObjectives.js'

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

test('only labels imported goals as NDIS objectives for NDIS-funded patients', () => {
    assert.equal(resolveObjectiveTypeLabel('NDIS'), 'NDIS objective')
    assert.equal(resolveObjectiveTypeLabel(' ndis '), 'NDIS objective')
    assert.equal(resolveObjectiveTypeLabel('HCP/ My Aged Care'), 'Goal')
    assert.equal(resolveObjectiveTypeLabel('TAC'), 'Goal')
    assert.equal(resolveObjectiveTypeLabel('DVA'), 'Goal')
    assert.equal(resolveObjectiveTypeLabel('WorkCover'), 'Goal')
    assert.equal(resolveObjectiveTypeLabel('Other'), 'Goal')
    assert.equal(resolveObjectiveTypeLabel(''), 'Goal')
})


test('extracts objectives from a goals section and stops at the next heading', () => {
    const text = [
        'Occupational Therapy Assessment',
        '',
        'Goals and Objectives',
        'The participant would like to:',
        '1. Improve upper limb function to complete daily tasks',
        '   independently.',
        '2. Increase community participation through weekly outings.',
        '- Build capacity in self-care routines',
        '',
        'Recommendations',
        '- Continue therapy weekly',
    ].join('\n')

    assert.deepEqual(extractObjectivesFromText(text), [
        'Improve upper limb function to complete daily tasks independently.',
        'Increase community participation through weekly outings.',
        'Build capacity in self-care routines',
    ])
})

test('recognises numbered objectives headings and uses the section paragraph when it has no list', () => {
    assert.deepEqual(
        extractObjectivesFromText('3.1 Goals and Objectives\n1. Improve mobility\n2. Increase endurance'),
        ['Improve mobility', 'Increase endurance']
    )
    assert.deepEqual(
        extractObjectivesFromText('Functional Objectives:\nImprove mobility around the home.'),
        ['Improve mobility around the home.']
    )
})

test('extracts inline objective lines once, wherever they appear', () => {
    const text = [
        'Objective: Improve mobility around the home',
        'Some unrelated paragraph.',
        'Objective: Improve mobility around the home',
        'NDIS Goal 2: Build social skills',
    ].join('\n')

    assert.deepEqual(extractObjectivesFromText(text), [
        'Improve mobility around the home',
        'Build social skills',
    ])
})

test('does not invent objectives from prose without a goals section', () => {
    assert.deepEqual(
        extractObjectivesFromText('Jordan attended an assessment. The session was productive.'),
        []
    )
    assert.deepEqual(extractObjectivesFromText(''), [])
})

test('reads objectives out of a model answer, fenced or bare', () => {
    assert.deepEqual(
        parseObjectivesResponse('```json\n{"objectives": ["Improve mobility", "Build social skills"]}\n```'),
        ['Improve mobility', 'Build social skills']
    )
    assert.deepEqual(
        parseObjectivesResponse('Here you go: {"objectives": ["Improve mobility"]}'),
        ['Improve mobility']
    )
    assert.deepEqual(parseObjectivesResponse('["Improve mobility", "Improve mobility"]'), ['Improve mobility'])
    assert.deepEqual(parseObjectivesResponse('{"objectives": []}'), [])
    assert.deepEqual(parseObjectivesResponse('no json here'), [])
})

test('merges AI and local objectives without duplicates', () => {
    assert.deepEqual(
        mergeObjectives(['Improve mobility'], ['improve mobility', 'Build social skills']),
        ['Improve mobility', 'Build social skills']
    )
})
