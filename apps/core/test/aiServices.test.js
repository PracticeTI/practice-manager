import assert from 'node:assert/strict'
import test from 'node:test'

import { AI_PROVIDER_IDS } from '../src/lib/ai/providers.js'
import {
    AI_SERVICE_CHAT,
    AI_SERVICE_KEYS,
    AI_SERVICE_TRANSCRIPTION,
    AI_SERVICE_WEB_SEARCH,
    DEFAULT_SERVICE_PROVIDERS,
    getServiceProviderOptions,
    listServiceProviders,
    normalizeAiServiceSettings,
    resolveServiceProvider,
    serviceSupportsProvider,
} from '../src/lib/ai/services.js'

test('each service only offers providers that support it', () => {
    assert.deepEqual(listServiceProviders(AI_SERVICE_CHAT), AI_PROVIDER_IDS)

    // Claude cannot transcribe; DeepSeek can neither search nor transcribe.
    assert.deepEqual(listServiceProviders(AI_SERVICE_WEB_SEARCH), ['openai', 'claude', 'gemini', 'openrouter'])
    assert.deepEqual(listServiceProviders(AI_SERVICE_TRANSCRIPTION), ['openai', 'gemini', 'openrouter'])

    assert.equal(serviceSupportsProvider(AI_SERVICE_TRANSCRIPTION, 'claude'), false)
    assert.equal(serviceSupportsProvider(AI_SERVICE_WEB_SEARCH, 'deepseek'), false)
    assert.equal(serviceSupportsProvider(AI_SERVICE_CHAT, 'openrouter'), true)
    assert.equal(serviceSupportsProvider(AI_SERVICE_WEB_SEARCH, 'openrouter'), true)
    assert.equal(serviceSupportsProvider(AI_SERVICE_TRANSCRIPTION, 'openrouter'), true)
})

test('every service has a default provider that can serve it', () => {
    for (const service of AI_SERVICE_KEYS) {
        const provider = DEFAULT_SERVICE_PROVIDERS[service]
        assert.ok(provider, `${service} has no default`)
        assert.equal(serviceSupportsProvider(service, provider), true, `${service} default ${provider}`)
    }
})

test('a service keeps its own provider independently of chat', () => {
    const settings = normalizeAiServiceSettings({
        chat: { provider: 'deepseek' },
        webSearch: { provider: 'claude' },
        transcription: { provider: 'openai' },
    })

    assert.equal(settings.chat.provider, 'deepseek')
    assert.equal(settings.webSearch.provider, 'claude')
    assert.equal(settings.transcription.provider, 'openai')
})

test('an unsupported provider is replaced by a capable one', () => {
    // DeepSeek cannot search the web, so the setting cannot strand the feature.
    assert.equal(resolveServiceProvider(AI_SERVICE_WEB_SEARCH, 'deepseek'), 'openai')
    assert.equal(resolveServiceProvider(AI_SERVICE_TRANSCRIPTION, 'claude'), 'openai')
    // Supported choices are preserved.
    assert.equal(resolveServiceProvider(AI_SERVICE_TRANSCRIPTION, 'gemini'), 'gemini')
})

test('vendor aliases resolve inside service settings', () => {
    const settings = normalizeAiServiceSettings({ webSearch: 'anthropic' })
    assert.equal(settings.webSearch.provider, 'claude')
})

test('models default per service', () => {
    const settings = normalizeAiServiceSettings({})
    // Chat and search share the provider's chat default.
    assert.equal(settings.chat.model, settings.webSearch.model)
    // Transcription uses a transcription model, never a chat model.
    assert.notEqual(settings.transcription.model, '')
    assert.match(settings.transcription.model, /transcribe|whisper/)
})

test('unconfigured services default to the current provider model', () => {
    const settings = normalizeAiServiceSettings({})
    const openaiOption = getServiceProviderOptions(AI_SERVICE_CHAT).find((option) => option.id === 'openai')

    assert.equal(settings.chat.provider, 'openai')
    assert.equal(settings.chat.model, openaiOption.defaultModel)
    assert.equal(settings.chat.model, 'gpt-6.2-sol')
    assert.equal(settings.transcription.model, 'gpt-transcribe')
})

test('an explicit model is kept', () => {
    const settings = normalizeAiServiceSettings({
        transcription: { provider: 'openai', model: 'whisper-1' },
        chat: { provider: 'openrouter', model: 'anthropic/claude-sonnet-4' },
    })
    assert.equal(settings.transcription.model, 'whisper-1')
    assert.equal(settings.chat.provider, 'openrouter')
    assert.equal(settings.chat.model, 'anthropic/claude-sonnet-4')
})

test('provider options expose only capable providers with models', () => {
    const transcriptionOptions = getServiceProviderOptions(AI_SERVICE_TRANSCRIPTION)
    assert.deepEqual(transcriptionOptions.map((option) => option.id), ['openai', 'gemini', 'openrouter'])
    for (const option of transcriptionOptions) {
        assert.ok(option.models.length > 0, `${option.id} has no transcription models`)
    }

    const openRouter = getServiceProviderOptions(AI_SERVICE_CHAT).find((option) => option.id === 'openrouter')
    assert.equal(openRouter.defaultModel, 'minimax/minimax-m4')
    assert.deepEqual(openRouter.models, [])
})

test('OpenRouter transcription offers hosted and open-weight speech models', () => {
    const option = getServiceProviderOptions(AI_SERVICE_TRANSCRIPTION)
        .find((item) => item.id === 'openrouter')

    assert.ok(option, 'OpenRouter is not selectable for transcription')
    assert.ok(option.models.includes(option.defaultModel), 'default model is missing from the catalogue')
    // Hosted: OpenAI, ElevenLabs, xAI, Google
    assert.ok(option.models.includes('openai/gpt-4o-transcribe'))
    assert.ok(option.models.includes('elevenlabs/scribe-v2-medical'))
    assert.ok(option.models.includes('google/gemini-3.5-transcribe'))
    // Open weights: Whisper, NVIDIA, Qwen, Mistral
    assert.ok(option.models.includes('openai/whisper-large-v3'))
    assert.ok(option.models.includes('nvidia/nemotron-3.5-transcribe'))
    assert.ok(option.models.includes('qwen/qwen3-asr-1.7b'))
    assert.ok(option.models.includes('mistralai/voxtral-mini-transcribe'))

    const settings = normalizeAiServiceSettings({
        webSearch: { provider: 'openrouter' },
        transcription: { provider: 'openrouter' },
    })
    assert.equal(settings.webSearch.provider, 'openrouter')
    assert.equal(settings.transcription.provider, 'openrouter')
    assert.equal(settings.transcription.model, option.defaultModel)
    assert.equal(resolveServiceProvider(AI_SERVICE_WEB_SEARCH, 'openrouter'), 'openrouter')
    assert.equal(resolveServiceProvider(AI_SERVICE_TRANSCRIPTION, 'openrouter'), 'openrouter')
})
