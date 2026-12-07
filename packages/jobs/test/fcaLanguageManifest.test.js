import test from 'node:test'
import assert from 'node:assert/strict'
import {
    FCA_LANGUAGE_MANIFEST,
    FCA_LANGUAGE_MANIFEST_MAX_STEMS_PER_SECTION,
    FCA_LANGUAGE_MANIFEST_MAX_STEM_CHARS,
    normalizeFcaLanguageManifestOverride,
    resolveFcaLanguageManifest,
} from '../src/jobs/fcaLanguageManifest.js'
import { generateFcaReportDraft } from '../src/jobs/fcaReportGeneration.js'

test('falls back to the built-in manifest when no domain override is stored', () => {
    for (const value of [undefined, null, '', 'nonsense', {}, { sections: {} }, { sections: [] }]) {
        const resolved = resolveFcaLanguageManifest(value)
        assert.equal(resolved.source, 'builtin')
        assert.equal(resolved.version, FCA_LANGUAGE_MANIFEST.version)
        assert.deepEqual(resolved.overriddenSections, [])
        assert.equal(resolved.sections, FCA_LANGUAGE_MANIFEST.sections)
    }
})

test('replaces the stems for the sections a domain names and keeps the rest approved', () => {
    const resolved = resolveFcaLanguageManifest({
        sections: {
            'executive-summary': [{ id: 'se-1', tags: ['ndis'], text: 'Domain wording.' }],
        },
    })

    assert.equal(resolved.source, 'domain-override')
    assert.deepEqual(resolved.overriddenSections, ['executive-summary'])
    assert.deepEqual(resolved.sections['executive-summary'].map((stem) => stem.text), ['Domain wording.'])
    assert.deepEqual(resolved.sections['referral-purpose'], FCA_LANGUAGE_MANIFEST.sections['referral-purpose'])
})

test('an explicitly empty section suppresses the approved stems', () => {
    const resolved = resolveFcaLanguageManifest({ sections: { 'executive-summary': [] } })

    assert.equal(resolved.source, 'domain-override')
    assert.deepEqual(resolved.sections['executive-summary'], [])
})

test('normalises plain strings, tags, whitespace, empty stems, and size caps', () => {
    const override = normalizeFcaLanguageManifestOverride({
        sections: {
            'executive-summary': [
                '  Spaced   out   stem.  ',
                { tags: 'NDIS, funding', text: 'Tagged stem.' },
                { text: '   ' },
                ...Array.from({ length: FCA_LANGUAGE_MANIFEST_MAX_STEMS_PER_SECTION + 2 }, (_value, index) => `Stem ${index + 1}.`),
            ],
            'not a list': 'ignored',
        },
    })

    assert.deepEqual(override.sections['executive-summary'][0], {
        id: 'executive-summary-domain-1',
        tags: [],
        text: 'Spaced out stem.',
    })
    assert.deepEqual(override.sections['executive-summary'][1].tags, ['ndis', 'funding'])
    assert.equal(override.sections['executive-summary'].length, FCA_LANGUAGE_MANIFEST_MAX_STEMS_PER_SECTION)
    assert.equal(override.sections['not a list'], undefined)

    const [longStem] = normalizeFcaLanguageManifestOverride({
        sections: { 'executive-summary': ['x'.repeat(FCA_LANGUAGE_MANIFEST_MAX_STEM_CHARS + 50)] },
    }).sections['executive-summary']
    assert.equal(longStem.text.length, FCA_LANGUAGE_MANIFEST_MAX_STEM_CHARS)
})

test('sends the domain stems instead of the approved stems for overridden sections', async () => {
    const originalFetch = globalThis.fetch
    const requestBodies = []

    globalThis.fetch = async (_url, init) => {
        requestBodies.push(JSON.parse(String(init?.body || '{}')))
        return {
            ok: true,
            json: async () => ({ choices: [{ message: { content: 'Section body.' } }] }),
        }
    }

    try {
        const draft = await generateFcaReportDraft({
            patientName: 'Test Participant',
            domain: 'example',
            notes: 'Participant reports reduced endurance for community outings.',
            transcripts: [],
            additionalContext: '',
            builderFormData: null,
            provider: 'openai',
            apiKey: 'test-key',
            jobId: 1,
            reportTypeConfig: {
                fcaPromptConfig: {
                    languageManifest: {
                        sections: {
                            'executive-summary': [{ id: 'se-1', tags: [], text: 'Domain-approved executive stem.' }],
                        },
                    },
                },
            },
        })

        const executivePrompt = requestBodies
            .map((body) => body.messages?.find((message) => message.role === 'user')?.content || '')
            .find((content) => content.includes('Executive Summary'))

        assert.ok(executivePrompt, 'expected a prompt for the executive summary')
        assert.match(executivePrompt, /Domain-approved executive stem\./)
        assert.doesNotMatch(executivePrompt, new RegExp(escapeRegExp(FCA_LANGUAGE_MANIFEST.sections['executive-summary'][0].text)))

        assert.equal(draft.meta.manifestSource, 'domain-override')
        assert.deepEqual(draft.meta.manifestOverriddenSections, ['executive-summary'])
        assert.equal(draft.meta.manifestVersion, FCA_LANGUAGE_MANIFEST.version)
    } finally {
        globalThis.fetch = originalFetch
    }
})

test('reports the built-in manifest source when the domain has no override', async () => {
    const originalFetch = globalThis.fetch

    globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({ choices: [{ message: { content: 'Section body.' } }] }),
    })

    try {
        const draft = await generateFcaReportDraft({
            patientName: 'Test Participant',
            domain: 'example',
            notes: 'Participant reports reduced endurance for community outings.',
            transcripts: [],
            additionalContext: '',
            builderFormData: null,
            provider: 'openai',
            apiKey: 'test-key',
            jobId: 1,
        })

        assert.equal(draft.meta.manifestSource, 'builtin')
        assert.deepEqual(draft.meta.manifestOverriddenSections, [])
    } finally {
        globalThis.fetch = originalFetch
    }
})

function escapeRegExp(value) {
    return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
