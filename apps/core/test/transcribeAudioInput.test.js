import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizeAudioInput, transcribeAudio } from '../src/lib/ai/transcribe.js'

test('audio already in an SDK-accepted shape is passed through', async () => {
    const bytes = new Uint8Array([1, 2, 3])

    assert.equal(await normalizeAudioInput('base64-data'), 'base64-data')
    assert.equal(await normalizeAudioInput(bytes), bytes)
})

test('an ArrayBuffer becomes a view over the same bytes', async () => {
    const buffer = new Uint8Array([4, 5, 6]).buffer
    const result = await normalizeAudioInput(buffer)

    assert.ok(result instanceof Uint8Array)
    assert.deepEqual([...result], [4, 5, 6])
})

test('an uploaded File or Blob becomes raw bytes', async () => {
    const result = await normalizeAudioInput(new Blob(['wav-bytes'], { type: 'audio/wav' }))

    assert.ok(result instanceof Uint8Array)
    assert.equal(Buffer.from(result).toString(), 'wav-bytes')
})

test('missing audio is left for the caller to reject', async () => {
    assert.equal(await normalizeAudioInput(null), null)
    assert.equal(await normalizeAudioInput(undefined), undefined)
})

test('OpenRouter transcription sends multipart audio to its STT endpoint', async () => {
    const savedEnv = {
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
        OPENROUTER_BASE_URL: process.env.OPENROUTER_BASE_URL,
        OPENROUTER_MODEL: process.env.OPENROUTER_MODEL,
    }
    const originalFetch = globalThis.fetch
    const requests = []

    process.env.OPENROUTER_API_KEY = 'or-test-key'
    delete process.env.OPENROUTER_BASE_URL
    delete process.env.OPENROUTER_MODEL

    globalThis.fetch = async (url, init) => {
        requests.push({ url: String(url), init })
        return new Response(JSON.stringify({ text: '  hello there  ' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        })
    }

    try {
        const result = await transcribeAudio({
            audio: new Uint8Array([1, 2, 3, 4]),
            mimeType: 'audio/wav',
            language: 'en',
            provider: 'openrouter',
            model: 'openai/whisper-large-v3',
        })

        assert.equal(result.ok, true)
        assert.equal(result.text, 'hello there')
        assert.equal(result.provider, 'openrouter')
        assert.equal(result.model, 'openai/whisper-large-v3')
        assert.equal(requests.length, 1)

        const [{ url, init }] = requests
        assert.equal(url, 'https://openrouter.ai/api/v1/audio/transcriptions')
        assert.equal(init.method, 'POST')
        assert.ok(init.body instanceof FormData)
        assert.equal(init.body.get('model'), 'openai/whisper-large-v3')
        assert.equal(init.body.get('language'), 'en')
        assert.ok(init.body.get('file'), 'audio file was not attached')

        const authorization = typeof init.headers?.get === 'function'
            ? init.headers.get('authorization')
            : (init.headers?.Authorization || init.headers?.authorization)
        assert.equal(authorization, 'Bearer or-test-key')
    } finally {
        globalThis.fetch = originalFetch
        for (const [key, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    }
})

test('an explicit per-feature API key and base URL override provider env', async () => {
    const savedEnv = {
        OPENAI_API_KEY: process.env.OPENAI_API_KEY,
        OPENAI_BASE_URL: process.env.OPENAI_BASE_URL,
    }
    const originalFetch = globalThis.fetch
    const requests = []

    delete process.env.OPENAI_API_KEY
    delete process.env.OPENAI_BASE_URL

    globalThis.fetch = async (url, init) => {
        requests.push({ url: String(url), init })
        return new Response(JSON.stringify({ text: 'feature key worked' }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
        })
    }

    try {
        const result = await transcribeAudio({
            audio: new Uint8Array([9, 8, 7]),
            mimeType: 'audio/wav',
            language: 'fr',
            provider: 'openai',
            model: 'gpt-transcribe',
            apiKey: 'sk-feature-key',
            baseUrl: 'https://gateway.example.test/v1',
        })

        assert.equal(result.ok, true)
        assert.equal(result.text, 'feature key worked')
        assert.equal(requests.length, 1)

        const [{ url, init }] = requests
        assert.equal(url, 'https://gateway.example.test/v1/audio/transcriptions')
        assert.equal(init.body.get('model'), 'gpt-transcribe')
        assert.equal(init.body.get('language'), 'fr')
        const authorization = typeof init.headers?.get === 'function'
            ? init.headers.get('authorization')
            : (init.headers?.Authorization || init.headers?.authorization)
        assert.equal(authorization, 'Bearer sk-feature-key')
    } finally {
        globalThis.fetch = originalFetch
        for (const [key, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    }
})
