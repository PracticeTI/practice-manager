import test from 'node:test'
import assert from 'node:assert/strict'
import {
    autoLinkAssessmentSheets,
    latestAssessmentDraftForStyle,
} from '../src/admin-ui/components/fcaAssessmentSheets.js'

const INSTRUMENTS = [
    { instrument: 'WHODAS 2.0', summaryStyle: 'whodas-draft' },
    { instrument: 'CANS', summaryStyle: 'cans-draft' },
]

const buildSheet = (item, draft) => ({
    instrument: item.instrument,
    source: String(draft.id),
    content: String(draft.summaryText),
    auto: true,
})

function link(sheets, statuses, drafts) {
    return autoLinkAssessmentSheets({
        sheets,
        statuses,
        drafts,
        instruments: INSTRUMENTS,
        buildSheet,
    })
}

test('links the latest draft for every instrument that has none linked', () => {
    const result = link([], {}, [
        { id: 'w-old', summaryStyle: 'whodas-draft', summaryText: 'old', updatedAt: '2026-01-01T00:00:00Z' },
        { id: 'w-new', summaryStyle: 'whodas-draft', summaryText: 'new', updatedAt: '2026-02-01T00:00:00Z' },
        { id: 'c-1', summaryStyle: 'cans-draft', summaryText: 'cans', createdAt: '2026-01-15T00:00:00Z' },
    ])

    assert.deepEqual(result.sheets, [
        { instrument: 'WHODAS 2.0', source: 'w-new', content: 'new', auto: true },
        { instrument: 'CANS', source: 'c-1', content: 'cans', auto: true },
    ])
    assert.deepEqual(result.statuses, { 'WHODAS 2.0': 'completed', CANS: 'completed' })
})

test('leaves an explicit not-completed or unavailable decision alone', () => {
    const result = link([], { 'WHODAS 2.0': 'not-completed', CANS: 'unavailable' }, [
        { id: 'w-1', summaryStyle: 'whodas-draft', summaryText: 'whodas' },
        { id: 'c-1', summaryStyle: 'cans-draft', summaryText: 'cans' },
    ])

    assert.equal(result, null)
})

test('does not replace a sheet that is already linked', () => {
    const linked = [{ instrument: 'WHODAS 2.0', source: 'manual', content: 'typed sheet' }]
    const result = link(linked, { 'WHODAS 2.0': 'completed' }, [
        { id: 'w-1', summaryStyle: 'whodas-draft', summaryText: 'draft' },
        { id: 'c-1', summaryStyle: 'cans-draft', summaryText: 'cans' },
    ])

    assert.equal(result.sheets.length, 2)
    assert.equal(result.sheets.find((sheet) => sheet.instrument === 'WHODAS 2.0').source, 'manual')
    assert.equal(result.sheets.find((sheet) => sheet.instrument === 'CANS').source, 'c-1')
})

test('returns null when no instrument has a usable draft', () => {
    assert.equal(link([], {}, []), null)
    assert.equal(link([], {}, [{ summaryStyle: 'other-draft', summaryText: 'not an assessment' }]), null)
    assert.equal(link([], {}, [{ summaryStyle: 'whodas-draft', summaryText: '   ' }]), null)
})

test('picks the newest draft, falling back to createdAt', () => {
    const latest = latestAssessmentDraftForStyle([
        { id: 'a', summaryStyle: 'whodas-draft', summaryText: 'a', createdAt: '2026-03-01T00:00:00Z' },
        { id: 'b', summaryStyle: 'whodas-draft', summaryText: 'b', createdAt: '2026-01-01T00:00:00Z' },
    ], 'whodas-draft')

    assert.equal(latest.id, 'a')
})
