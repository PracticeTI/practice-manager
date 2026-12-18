import test from 'node:test'
import assert from 'node:assert/strict'

import {
    buildReportFeedbackSubmission,
    buildSelectionAnchor,
    hashReportSource,
    locateAnchorInText,
} from '../src/lib/reportFeedback.js'

test('an anchor records the trimmed quote, context, offsets, headings and source hash', () => {
    const text = 'alpha beta gamma delta'
    const anchor = buildSelectionAnchor({
        text,
        start: 5,
        end: 17,
        headings: [
            { level: 1, text: 'Findings', start: 0 },
            { level: 2, text: 'Mobility', start: 20 },
        ],
        sourceHash: 'abc12345',
    })

    assert.equal(anchor.v, 1)
    assert.equal(anchor.quote, 'beta gamma')
    assert.equal(anchor.start, 6)
    assert.equal(anchor.end, 16)
    assert.equal(anchor.prefix, 'alpha ')
    assert.equal(anchor.suffix, ' delta')
    assert.deepEqual(anchor.headingPath, ['Findings'])
    assert.equal(anchor.sourceHash, 'abc12345')
})

test('a whitespace-only or empty selection has no anchor', () => {
    assert.equal(buildSelectionAnchor({ text: 'a   b', start: 1, end: 4 }), null)
    assert.equal(buildSelectionAnchor({ text: '  abc  ', start: 0, end: 2 }), null)
    assert.equal(buildSelectionAnchor({ text: 'abc', start: 2, end: 2 }), null)
})

test('an anchor keeps the page and line when the picker measured them', () => {
    const anchor = buildSelectionAnchor({
        text: 'alpha beta gamma',
        start: 6,
        end: 10,
        page: 3,
        line: 12,
    })

    assert.equal(anchor.page, 3)
    assert.equal(anchor.line, 12)
    assert.equal(buildSelectionAnchor({ text: 'alpha beta', start: 0, end: 5 }).page, null)
    assert.equal(buildSelectionAnchor({ text: 'alpha beta', start: 0, end: 5, page: 0, line: 'x' }).line, null)
})

test('an anchor relocates after the report text shifts', () => {
    const original = 'Background. Reduced ROM in the left knee. Plan.'
    const start = original.indexOf('Reduced ROM')
    const end = start + 'Reduced ROM in the left knee.'.length
    const anchor = buildSelectionAnchor({ text: original, start, end })
    assert.equal(anchor.quote, 'Reduced ROM in the left knee.')

    const edited = 'New intro paragraph. Background. Reduced ROM in the left knee. Plan.'
    const match = locateAnchorInText(edited, anchor)

    assert.equal(match.start, edited.indexOf(anchor.quote))
    assert.equal(edited.slice(match.start, match.end), anchor.quote)
})

test('repeated quotes are disambiguated by the recorded context', () => {
    const text = 'First section says reduced ROM today. Second section says reduced ROM tomorrow.'
    const firstAnchor = buildSelectionAnchor({ text, start: text.indexOf('reduced ROM'), end: text.indexOf('reduced ROM') + 'reduced ROM'.length })
    const secondStart = text.lastIndexOf('reduced ROM')
    const secondAnchor = buildSelectionAnchor({ text, start: secondStart, end: secondStart + 'reduced ROM'.length })

    assert.equal(locateAnchorInText(text, firstAnchor).start, text.indexOf('reduced ROM'))
    assert.equal(locateAnchorInText(text, secondAnchor).start, secondStart)

    // With a stale offset the surrounding words still pick the right occurrence.
    assert.equal(locateAnchorInText(text, { ...secondAnchor, start: 0 }).start, secondStart)
})

test('a quote that is no longer in the report does not match', () => {
    assert.equal(locateAnchorInText('Different report contents', { quote: 'reduced ROM' }), null)
    assert.equal(locateAnchorInText('text', null), null)
})

test('thumb actions build praise/problem submissions quoting the passage', () => {
    const selection = {
        quote: 'reduced ROM',
        anchor: { v: 1, quote: 'reduced ROM', start: 10, end: 21 },
    }
    const up = buildReportFeedbackSubmission({
        kind: 'up',
        selection,
        report: { id: 42, patientId: 7 },
        reportTitle: 'FCA Report',
        mode: 'view',
        pagePath: '/admin/reports',
    })

    assert.equal(up.error, undefined)
    assert.equal(up.payload.category, 'praise')
    assert.match(up.payload.body, /Thumbs up/)
    assert.match(up.payload.body, /reduced ROM/)
    assert.equal(up.payload.pagePath, '/admin/reports')
    assert.equal(up.payload.metadata.feedbackKind, 'up')
    assert.equal(up.payload.metadata.reportId, 42)
    assert.equal(up.payload.metadata.patientId, 7)
    assert.deepEqual(up.payload.selections, [{
        targetType: 'patient_report',
        targetId: '42',
        targetField: 'report_markdown',
        selectionText: 'reduced ROM',
        selectionAnchor: selection.anchor,
    }])

    const down = buildReportFeedbackSubmission({ kind: 'down', selection, mode: 'edit', report: { id: 42 } })
    assert.equal(down.payload.category, 'bug')
    assert.match(down.payload.body, /Thumbs down/)
    assert.equal(down.payload.selections[0].targetType, 'report_draft')
})

test('a comment sends the admin wording as the body and requires text', () => {
    const selection = {
        quote: 'reduced ROM',
        anchor: { v: 1, quote: 'reduced ROM', start: 0, end: 10 },
    }
    const comment = buildReportFeedbackSubmission({
        kind: 'comment',
        comment: '  Please cite the assessment date here.  ',
        selection,
    })

    assert.equal(comment.payload.category, 'content')
    assert.equal(comment.payload.body, 'Please cite the assessment date here.')
    assert.equal(comment.payload.selections[0].selectionText, 'reduced ROM')

    assert.equal(buildReportFeedbackSubmission({ kind: 'comment', comment: '   ', selection }).status, 400)
    assert.equal(buildReportFeedbackSubmission({ kind: 'nonsense', selection }).status, 400)
})

test('a comment without a selection is still a valid page-level submission', () => {
    const comment = buildReportFeedbackSubmission({ kind: 'comment', comment: 'General report feedback' })
    assert.equal(comment.error, undefined)
    assert.deepEqual(comment.payload.selections, [])
})

test('the source hash is stable and changes with the source', () => {
    assert.equal(hashReportSource('report text'), hashReportSource('report text'))
    assert.notEqual(hashReportSource('report text'), hashReportSource('report text!'))
    assert.match(hashReportSource(''), /^[0-9a-f]{8}$/)
})
