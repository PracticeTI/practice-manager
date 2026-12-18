import assert from 'node:assert/strict'
import test from 'node:test'

import { getAiProviderMeta } from '../src/lib/ai/providers.js'
import { AI_SERVICE_CHAT, AI_SERVICE_KEYS, AI_SERVICE_TRANSCRIPTION, AI_SERVICE_WEB_SEARCH } from '../src/lib/ai/services.js'
import {
    ALL_FEATURE_PROVIDER_IDS,
    buildAiSetupPatch,
    getAllFeatureProviderOptions,
    listSetupProviders,
    validateAiSetupInput,
} from '../src/lib/ai/setupConfig.js'
import {
    DOMAIN_AI_FEATURE_ADMIN_ASSISTANT,
    DOMAIN_AI_FEATURE_REPORTING,
} from '../src/lib/domainAiFeatures.js'

test('only providers that run every feature are offered as one-provider setups', () => {
    assert.deepEqual(ALL_FEATURE_PROVIDER_IDS, ['openai', 'openrouter'])

    for (const option of getAllFeatureProviderOptions()) {
        assert.equal(option.capabilities.chat, true)
        assert.equal(option.capabilities.webSearch, true)
        assert.equal(option.capabilities.transcription, true)
        assert.ok(option.defaultModel)
        assert.ok(option.transcriptionDefaultModel)
    }

    // Gemini lacks the worker chat transport; Claude and DeepSeek miss transcription.
    for (const provider of ['claude', 'gemini', 'deepseek', '']) {
        const result = validateAiSetupInput({ mode: 'single', provider })
        assert.equal(result.ok, false)
    }
})

test('single-provider setup points chat, web search, transcription and the assistant at one provider', () => {
    const meta = getAiProviderMeta('openrouter')
    const built = buildAiSetupPatch(
        { mode: 'single', provider: 'openrouter', apiKey: ' sk-or-test ' },
        {
            aiProviderApiKeys: { deepseek: 'keep-existing' },
            aiFeaturePresets: { [DOMAIN_AI_FEATURE_REPORTING]: { provider: 'claude', tier: 'flagship' } },
            aiFeatureConfigs: { [DOMAIN_AI_FEATURE_REPORTING]: { provider: 'claude', apiKey: 'old' } },
        }
    )

    assert.equal(built.ok, true)
    for (const service of AI_SERVICE_KEYS) {
        assert.equal(built.services[service].provider, 'openrouter')
    }
    assert.equal(built.services[AI_SERVICE_CHAT].model, meta.defaultModel)
    assert.equal(built.services[AI_SERVICE_WEB_SEARCH].model, meta.defaultModel)
    assert.equal(built.services[AI_SERVICE_TRANSCRIPTION].model, meta.transcriptionDefaultModel)

    assert.equal(built.domainPatch.aiVendor, 'openrouter')
    assert.equal(built.domainPatch.aiModel, meta.defaultModel)
    assert.equal(built.domainPatch.aiApiKey, 'sk-or-test')
    assert.deepEqual(built.domainPatch.aiProviderApiKeys, {
        deepseek: 'keep-existing',
        openrouter: 'sk-or-test',
    })
    assert.equal(built.domainPatch.assistantProvider, 'openrouter')
    assert.equal(built.domainPatch.assistantModel, '')
    // Setup applies to every feature; stale per-feature overrides would win otherwise.
    assert.equal(built.domainPatch.aiFeaturePresets[DOMAIN_AI_FEATURE_REPORTING].provider, '')
    assert.equal(built.domainPatch.aiFeatureConfigs[DOMAIN_AI_FEATURE_REPORTING].provider, '')
    assert.equal(built.domainPatch.aiFeatureConfigs[DOMAIN_AI_FEATURE_REPORTING].apiKey, '')
})

test('advanced setup keeps per-service providers and models, and keys for each provider', () => {
    const openrouterMeta = getAiProviderMeta('openrouter')
    const built = buildAiSetupPatch({
        mode: 'advanced',
        services: {
            [AI_SERVICE_CHAT]: { provider: 'openai', model: 'gpt-6.3-astra' },
            [AI_SERVICE_WEB_SEARCH]: { provider: 'openrouter' },
            [AI_SERVICE_TRANSCRIPTION]: { provider: 'openrouter', model: 'openai/whisper-large-v3' },
        },
        providerApiKeys: {
            openai: 'sk-openai',
            openrouter: 'sk-openrouter',
        },
    })

    assert.equal(built.ok, true)
    assert.equal(built.services[AI_SERVICE_CHAT].provider, 'openai')
    assert.equal(built.services[AI_SERVICE_CHAT].model, 'gpt-6.3-astra')
    assert.equal(built.services[AI_SERVICE_WEB_SEARCH].provider, 'openrouter')
    assert.equal(built.services[AI_SERVICE_WEB_SEARCH].model, openrouterMeta.defaultModel)
    assert.equal(built.services[AI_SERVICE_TRANSCRIPTION].provider, 'openrouter')
    assert.equal(built.services[AI_SERVICE_TRANSCRIPTION].model, 'openai/whisper-large-v3')

    assert.equal(built.domainPatch.aiVendor, 'openai')
    assert.equal(built.domainPatch.aiModel, 'gpt-6.3-astra')
    assert.equal(built.domainPatch.aiApiKey, 'sk-openai')
    assert.equal(built.domainPatch.aiProviderApiKeys.openai, 'sk-openai')
    assert.equal(built.domainPatch.aiProviderApiKeys.openrouter, 'sk-openrouter')
    assert.equal(built.domainPatch.assistantProvider, 'openai')
    assert.equal(listSetupProviders(built.services).join(','), 'openai,openrouter')
})

test('advanced setup rejects a provider that cannot serve the chosen service', () => {
    const invalidWebSearch = validateAiSetupInput({
        mode: 'advanced',
        services: {
            chat: { provider: 'openai' },
            webSearch: { provider: 'deepseek' },
            transcription: { provider: 'openai' },
        },
    })
    assert.equal(invalidWebSearch.ok, false)
    assert.match(invalidWebSearch.error, /web search/i)

    const invalidTranscription = validateAiSetupInput({
        mode: 'advanced',
        services: {
            chat: { provider: 'openai' },
            webSearch: { provider: 'openai' },
            transcription: { provider: 'claude' },
        },
    })
    assert.equal(invalidTranscription.ok, false)
    assert.match(invalidTranscription.error, /transcription/i)
})

test('advanced setup maps Gemini chat to the assistant Google provider id', () => {
    const built = buildAiSetupPatch({
        mode: 'advanced',
        services: {
            chat: { provider: 'gemini' },
            webSearch: { provider: 'gemini' },
            transcription: { provider: 'gemini' },
        },
        providerApiKeys: { gemini: 'gm-key' },
    })
    assert.equal(built.ok, true)
    assert.equal(built.domainPatch.assistantProvider, 'google')
    assert.equal(built.domainPatch.aiApiKey, 'gm-key')
})

test('single-provider setup clears legacy domain-wide override state consistently', () => {
    const built = buildAiSetupPatch(
        { mode: 'single', provider: 'openai', apiKey: 'sk-new' },
        { aiVendor: 'claude', aiApiKey: 'old-claude-key', aiBaseUrl: 'https://old.example.test/v1' }
    )
    assert.equal(built.ok, true)
    assert.equal(built.domainPatch.aiVendor, 'openai')
    assert.equal(built.domainPatch.aiApiKey, 'sk-new')
    assert.equal(built.domainPatch.aiBaseUrl, '')
    assert.equal(built.domainPatch.aiProviderApiKeys.claude, undefined)
})
