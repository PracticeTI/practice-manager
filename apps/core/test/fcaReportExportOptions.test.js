import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveFcaReportExportOptions } from '../src/lib/fcaReportExportOptions.js'

test('reads a per-report TOC override from stored builder state', () => {
    const options = resolveFcaReportExportOptions({
        sourceMetadata: {
            reportTypeId: 'ndis-functional-capacity-assessment',
            builderState: {
                ndisFca: {
                    formData: {
                        fcaReportContext: { includeTableOfContents: false },
                    },
                },
            },
        },
    })

    assert.deepEqual(options, {
        report_type_id: 'ndis-functional-capacity-assessment',
        include_table_of_contents: false,
    })
})

test('leaves the TOC unset so export can use the practice default', () => {
    assert.deepEqual(
        resolveFcaReportExportOptions({}, 'ndis-functional-capacity-assessment'),
        { report_type_id: 'ndis-functional-capacity-assessment' }
    )
})

test('reads the compact output override preserved on completed reports', () => {
    assert.deepEqual(
        resolveFcaReportExportOptions({
            sourceMetadata: {
                reportTypeId: 'ndis-functional-capacity-assessment',
                reportOutput: { includeTableOfContents: true },
            },
        }),
        {
            report_type_id: 'ndis-functional-capacity-assessment',
            include_table_of_contents: true,
        }
    )
})
