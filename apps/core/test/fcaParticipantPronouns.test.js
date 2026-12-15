import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveStoredParticipantPronouns } from '../src/admin-ui/components/fcaParticipantSources.js'

test('reads pronouns from the imported participant record', () => {
    assert.equal(resolveStoredParticipantPronouns({
        metadata: { splosePatient: { pronouns: 'she/her' } },
    }), 'she/her')
})

test('prefers reviewed pronouns in the clinical profile over the import', () => {
    assert.equal(resolveStoredParticipantPronouns({
        metadata: {
            clinicalProfile: [
                { label: 'Pronouns', value: 'they/them' },
                { label: 'Diagnosis', value: 'A diagnosis' },
            ],
            splosePatient: { pronouns: 'she/her' },
        },
    }), 'they/them')
})

test('reads pronouns from intake answers and labels', () => {
    assert.equal(resolveStoredParticipantPronouns({
        metadata: { sploseAnswers: { pronouns: 'he/him' } },
    }), 'he/him')
    assert.equal(resolveStoredParticipantPronouns({
        metadata: { sploseLabelledAnswers: { 'Participant pronouns': 'she/they' } },
    }), 'she/they')
})

test('returns an empty string when the record has no pronouns', () => {
    assert.equal(resolveStoredParticipantPronouns({ metadata: {} }), '')
    assert.equal(resolveStoredParticipantPronouns(null), '')
})
