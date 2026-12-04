import test from 'node:test'
import assert from 'node:assert/strict'
import { attachAssessmentTemplateSnapshot } from '../src/lib/patientScribeQueue.js'

const TEMPLATE_ID = 'template-library-RklNIFRlbXBsYXRlLm1k'

test('assessment queue jobs snapshot selected Template Library markdown', async () => {
    const template = {
        id: TEMPLATE_ID,
        name: 'FIM Template',
        fileName: 'FIM Template.md',
        mimeType: 'text/markdown',
        contentBase64: Buffer.from('# FIM assessment').toString('base64'),
    }

    const config = await attachAssessmentTemplateSnapshot(
        'example',
        { summaryStyle: 'fim-draft', templateId: TEMPLATE_ID },
        {},
        async () => [template]
    )

    assert.equal(config.templateId, TEMPLATE_ID)
    assert.equal(config.templateSnapshot.contentBase64, template.contentBase64)
    assert.equal(config.templateSnapshot.fileName, 'FIM Template.md')
})

test('assessment queue jobs resolve a library id from saved patient config', async () => {
    const config = await attachAssessmentTemplateSnapshot(
        'example',
        { summaryStyle: 'fim-draft' },
        {
            patientAgents: {
                fimBuilderConfig: { templateId: TEMPLATE_ID },
            },
        },
        async () => [{
            id: TEMPLATE_ID,
            name: 'FIM Template',
            fileName: 'FIM Template.md',
            mimeType: 'text/markdown',
            contentBase64: Buffer.from('# FIM assessment').toString('base64'),
        }]
    )

    assert.equal(config.templateId, TEMPLATE_ID)
    assert.ok(config.templateSnapshot)
})

test('assessment queue jobs reject stale Template Library ids', async () => {
    await assert.rejects(
        attachAssessmentTemplateSnapshot(
            'example',
            { summaryStyle: 'fim-draft', templateId: TEMPLATE_ID },
            {},
            async () => []
        ),
        /was not found in the Template Library/
    )
})
