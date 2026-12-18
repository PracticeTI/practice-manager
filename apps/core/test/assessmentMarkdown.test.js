import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeAssessmentMarkdown } from '../src/lib/assessmentMarkdown.js'

test('separates a table header glued to the preceding line', () => {
    const input = [
        '**WHODAS 2.0 – 12-item version**',
        '',
        '**Source:** Carer | Item | Activity | Rating | Comments | Source |',
        '| --- | --- | --- | --- | --- |',
        '| S1 | Standing | 3 | Needs a rest | Carer |',
    ].join('\n')

    assert.equal(normalizeAssessmentMarkdown(input), [
        '**WHODAS 2.0 – 12-item version**',
        '',
        '**Source:** Carer',
        '',
        '| Item | Activity | Rating | Comments | Source |',
        '| --- | --- | --- | --- | --- |',
        '| S1 | Standing | 3 | Needs a rest | Carer |',
    ].join('\n'))
})

test('inserts a blank line before and after a table', () => {
    const input = [
        '**Rating key:** 0 None · 1 Mild',
        '| Item | Rating |',
        '| --- | --- |',
        '| S1 | 3 |',
        '**WHODAS simple total:** 3 / 48',
    ].join('\n')

    assert.equal(normalizeAssessmentMarkdown(input), [
        '**Rating key:** 0 None · 1 Mild',
        '',
        '| Item | Rating |',
        '| --- | --- |',
        '| S1 | 3 |',
        '',
        '**WHODAS simple total:** 3 / 48',
    ].join('\n'))
})

test('adds the alignment row when the model dropped it', () => {
    const input = [
        '| Item | Rating | Comments |',
        '| S1 | 3 | Needs a rest |',
        '| S2 | 4 | Unable |',
    ].join('\n')

    assert.equal(normalizeAssessmentMarkdown(input), [
        '| Item | Rating | Comments |',
        '| --- | --- | --- |',
        '| S1 | 3 | Needs a rest |',
        '| S2 | 4 | Unable |',
    ].join('\n'))
})

test('leaves well-formed tables and prose unchanged', () => {
    const input = [
        '**Scoring key**',
        '',
        '| Domain | Item | Score |',
        '| :--- | :--- | ---: |',
        '| Self-care | Eating | 3 |',
        '',
        'Scores are suggested from the transcript.',
    ].join('\n')

    assert.equal(normalizeAssessmentMarkdown(input), input)
    assert.equal(normalizeAssessmentMarkdown(normalizeAssessmentMarkdown(input)), input)
})

test('keeps trailing spaces that mark a hard line break', () => {
    const input = '**Scoring key**  \n7 Complete independence'
    assert.equal(normalizeAssessmentMarkdown(input), input)
})

test('does not treat prose or fenced code as tables', () => {
    const input = [
        'Use option A | B | C in conversation.',
        '',
        '```',
        '| Item | Rating |',
        '| S1 | 3 |',
        '```',
    ].join('\n')

    assert.equal(normalizeAssessmentMarkdown(input), input)
})

test('preserves line endings normalised from Windows input', () => {
    assert.equal(
        normalizeAssessmentMarkdown('**Source:** Carer | Item | Rating |\r\n| --- | --- |'),
        '**Source:** Carer\n\n| Item | Rating |\n| --- | --- |'
    )
})
