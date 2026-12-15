import test from 'node:test'
import assert from 'node:assert/strict'
import { formatAustralianDate, parseAustralianDateInput } from '../src/lib/australianDate.js'
import { buildFormSections } from '../src/lib/formDisplay.js'

test('parses Australian date input as an ISO date', () => {
    assert.equal(parseAustralianDateInput('15/03/1990'), '1990-03-15')
    assert.equal(parseAustralianDateInput('1/2/1960'), '1960-02-01')
    assert.equal(parseAustralianDateInput('1990-03-15'), '1990-03-15')
    assert.equal(parseAustralianDateInput('31/02/1990'), '')
    assert.equal(parseAustralianDateInput('03/15/1990'), '')
    assert.equal(parseAustralianDateInput(''), '')
    assert.equal(formatAustralianDate('1990-03-15'), '15/03/1990')
})

test('submitted form answers show date of birth and other dates in Australian format', () => {
    const sections = buildFormSections({
        title: 'New client intake',
        content: [{
            id: 'about-you',
            title: 'About you',
            questions: [
                { id: 'dob', type: 'Date of birth', title: 'Date of birth', answer: '1961-09-28' },
                { id: 'accident', type: 'Date', title: 'Accident date (if TAC)', answer: '2024-05-20' },
                { id: 'name', type: 'Short answer', title: 'Patient full name', answer: 'Justin McAdam' },
            ],
        }],
    })

    const entries = sections[0].entries
    assert.equal(entries.find((entry) => entry.question === 'Date of birth').answer, '28/09/1961')
    assert.equal(entries.find((entry) => entry.question === 'Accident date (if TAC)').answer, '20/05/2024')
    assert.equal(entries.find((entry) => entry.question === 'Patient full name').answer, 'Justin McAdam')
})
