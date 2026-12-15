import test from 'node:test'
import assert from 'node:assert/strict'

import {
    FEEDBACK_CATEGORIES,
    FEEDBACK_CATEGORY_LABELS,
    FEEDBACK_STATUSES,
    FEEDBACK_STATUS_LABELS,
    normalizeFeedbackNote,
    normalizeFeedbackSelections,
    normalizeFeedbackStatusFilter,
    normalizeFeedbackSubmission,
    normalizeFeedbackUpdate,
} from '../src/lib/userFeedback.js'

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

test('an update only carries the fields that were sent', () => {
    assert.deepEqual(normalizeFeedbackUpdate({ status: 'resolved' }).updates, { status: 'resolved' })
    assert.deepEqual(
        normalizeFeedbackUpdate({
            category: 'bug',
            body: '  Updated wording  ',
            externalRef: '  GH-12  ',
            resolutionNote: '  Fixed in 1.3  ',
        }).updates,
        {
            category: 'bug',
            body: 'Updated wording',
            externalRef: 'GH-12',
            resolutionNote: 'Fixed in 1.3',
        }
    )
})

test('an update refuses unknown values and an empty payload', () => {
    assert.equal(normalizeFeedbackUpdate({}).status, 400)
    assert.equal(normalizeFeedbackUpdate(null).status, 400)
    assert.equal(normalizeFeedbackUpdate({ status: 'nonsense' }).status, 400)
    assert.equal(normalizeFeedbackUpdate({ category: 'nonsense' }).status, 400)
    assert.equal(normalizeFeedbackUpdate({ body: '   ' }).status, 400)
    assert.equal(normalizeFeedbackUpdate({ externalRef: 'x'.repeat(201) }).status, 400)
    assert.equal(normalizeFeedbackUpdate({ resolutionNote: 'x'.repeat(5001) }).status, 400)
})

test('optional update fields can be cleared', () => {
    assert.deepEqual(
        normalizeFeedbackUpdate({ externalRef: '   ', resolutionNote: null }).updates,
        { externalRef: null, resolutionNote: null }
    )
})

test('every status has a label and every category is listed', () => {
    for (const status of FEEDBACK_STATUSES) {
        assert.ok(FEEDBACK_STATUS_LABELS[status], status)
    }
    for (const category of FEEDBACK_CATEGORIES) {
        assert.ok(FEEDBACK_CATEGORY_LABELS[category], category)
    }
})

test('a status filter is optional and rejects an unknown status', () => {
    assert.equal(normalizeFeedbackStatusFilter('').status, null)
    assert.equal(normalizeFeedbackStatusFilter(undefined).status, null)
    assert.equal(normalizeFeedbackStatusFilter(' Resolved ').status, 'resolved')
    assert.equal(normalizeFeedbackStatusFilter('nonsense').status, 400)
})

test('list selections normalize both the API alias and raw snake_case rows', () => {
    const rows = normalizeFeedbackSelections([
        {
            id: 'b',
            position: 1,
            target_type: 'report_draft',
            target_id: '42',
            target_field: 'report_markdown',
            selection_text: 'second quote',
            selection_anchor: { v: 1, quote: 'second quote' },
            created_at: '2026-12-15T01:00:00.000Z',
        },
        {
            id: 'a',
            position: 0,
            targetType: 'patient_report',
            targetId: '42',
            targetField: 'report_markdown',
            selectionText: 'first quote',
            selectionAnchor: { v: 1, quote: 'first quote', headingPath: ['Summary'] },
            createdAt: '2026-12-15T00:00:00.000Z',
        },
    ])

    assert.equal(rows.length, 2)
    assert.equal(rows[0].id, 'a')
    assert.equal(rows[0].selectionText, 'first quote')
    assert.deepEqual(rows[0].selectionAnchor, { v: 1, quote: 'first quote', headingPath: ['Summary'] })
    assert.equal(rows[1].targetType, 'report_draft')
    assert.equal(rows[1].targetId, '42')
})

test('empty or malformed list selections are dropped', () => {
    assert.deepEqual(normalizeFeedbackSelections(null), [])
    assert.deepEqual(normalizeFeedbackSelections('nope'), [])
    assert.deepEqual(
        normalizeFeedbackSelections([
            null,
            { selection_text: '   ' },
            { selectionText: 'kept', selectionAnchor: [] },
        ]),
        [{
            id: 'selection-2',
            position: 2,
            targetType: 'other',
            targetId: null,
            targetField: null,
            selectionText: 'kept',
            selectionAnchor: {},
            createdAt: null,
        }]
    )
})
