import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizeFeedbackNote, normalizeFeedbackSubmission } from '../src/lib/userFeedback.js'

test('an empty attachments list binds as JSON, not a PostgreSQL array literal', () => {
    const submission = normalizeFeedbackSubmission({ body: 'Something is wrong' })

    assert.equal(submission.error, undefined)
    // `[]` handed straight to `pg` becomes `{}`, which is a JSON object and fails
    // `jsonb_typeof(attachments) = 'array'`.
    assert.equal(submission.attachmentsJson, '[]')
    assert.equal(submission.metadataJson, '{}')
})

test('attachments and metadata keep their submitted shape', () => {
    const submission = normalizeFeedbackSubmission({
        category: 'bug',
        body: 'The report export is blank',
        attachments: [{ id: 'img_1', name: 'shot.png' }],
        metadata: { appVersion: '1.2.0' },
    })

    assert.deepEqual(JSON.parse(submission.attachmentsJson), [{ id: 'img_1', name: 'shot.png' }])
    assert.deepEqual(JSON.parse(submission.metadataJson), { appVersion: '1.2.0' })
    assert.equal(submission.category, 'bug')
})

test('a quoted passage carries a serialised anchor and gets a position', () => {
    const submission = normalizeFeedbackSubmission({
        body: 'This section reads oddly',
        selections: [
            {
                targetType: 'patient_report',
                targetId: 42,
                targetField: 'report_markdown',
                selectionText: 'reduced ROM',
                selectionAnchor: { v: 1, start: 10, end: 21 },
            },
            { targetType: 'page', selectionText: 'second quote' },
        ],
    })

    assert.equal(submission.selections.length, 2)
    assert.equal(submission.selections[0].position, 0)
    assert.equal(submission.selections[1].position, 1)
    assert.equal(submission.selections[0].targetId, '42')
    assert.deepEqual(JSON.parse(submission.selections[0].selectionAnchorJson), { v: 1, start: 10, end: 21 })
    assert.deepEqual(JSON.parse(submission.selections[1].selectionAnchorJson), { v: 1 })
})

test('rejects empty bodies, unknown categories and unknown selection targets', () => {
    assert.equal(normalizeFeedbackSubmission({ body: '   ' }).status, 400)
    assert.equal(normalizeFeedbackSubmission({ body: 'x', category: 'nonsense' }).status, 400)
    assert.equal(
        normalizeFeedbackSubmission({
            body: 'x',
            selections: [{ targetType: 'nonsense', selectionText: 'q' }],
        }).status,
        400
    )
})

test('a note is trimmed, and an empty or oversized one is refused', () => {
    assert.equal(normalizeFeedbackNote({ body: '  Looking into this now  ' }).body, 'Looking into this now')
    assert.equal(normalizeFeedbackNote({ body: '   ' }).status, 400)
    assert.equal(normalizeFeedbackNote({}).status, 400)
    assert.equal(normalizeFeedbackNote({ body: 'x'.repeat(5001) }).status, 400)
    assert.equal(normalizeFeedbackNote({ body: 'x'.repeat(5000) }).body.length, 5000)
})
