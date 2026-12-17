// Audio transcription across providers.
//
// The AI SDK exposes a single `transcribe()` call over a provider transcription
// model, so switching vendors is a factory swap. OpenAI, Gemini and OpenRouter
// offer speech-to-text; Claude and DeepSeek do not, and say so explicitly.

import { transcribe } from 'ai'
import { createOpenAI } from '@ai-sdk/openai'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import {
    AI_PROVIDER_GEMINI,
    AI_PROVIDER_OPENAI,
    AI_PROVIDER_OPENROUTER,
    getAiProviderMeta,
} from './providers.js'
import { resolveAiConfig } from './credentials.js'
import { AI_SERVICE_TRANSCRIPTION, resolveServiceProvider } from './services.js'
import { recordNonRedactableEgress } from '../privacy/index.js'

function createTranscriptionModel(config) {
    const { apiKey, baseUrl, model, provider } = config

    // OpenRouter serves an OpenAI-shaped multipart /audio/transcriptions endpoint,
    // so the OpenAI transcription adapter can talk to it with its base URL.
    if (provider === AI_PROVIDER_OPENAI || provider === AI_PROVIDER_OPENROUTER) {
        return createOpenAI({ apiKey, baseURL: baseUrl }).transcription(model)
    }
    if (provider === AI_PROVIDER_GEMINI) {
        return createGoogleGenerativeAI({ apiKey, baseURL: baseUrl }).transcription(model)
    }

    return null
}

function isNoTranscriptError(error) {
    const name = String(error?.name || '')
    return name.includes('NoTranscriptGenerated')
}

/**
 * The AI SDK accepts raw audio bytes or a base64 string, not a `File`/`Blob`.
 * Routes upload multipart bodies, so a `File` is the normal input here; convert it
 * once rather than leaving every caller to know the provider's expectation.
 *
 * @param {unknown} audio
 * @returns {Promise<unknown>}
 */
export async function normalizeAudioInput(audio) {
    if (!audio) return audio
    if (typeof audio === 'string') return audio
    if (audio instanceof Uint8Array) return audio
    if (audio instanceof ArrayBuffer) return new Uint8Array(audio)
    if (typeof audio.arrayBuffer === 'function') {
        return new Uint8Array(await audio.arrayBuffer())
    }
    return audio
}

/**
 * Transcribe one audio chunk.
 *
 * Returns `{ ok, status, text, provider, model, error }`. An empty transcript is
 * a successful, non-error outcome: silence produces no text.
 */
export async function transcribeAudio({
    audio,
    mimeType,
    language = '',
    provider,
    model,
    apiKey,
    baseUrl,
    signal,
} = {}) {
    const resolvedProvider = resolveServiceProvider(AI_SERVICE_TRANSCRIPTION, provider)
    // Never inherit the chat model: a chat model id is rejected by the audio
    // endpoint. An explicit transcription model always wins.
    const transcriptionModelId = String(model || '').trim()
        || getAiProviderMeta(resolvedProvider).transcriptionDefaultModel
        || ''
    const config = resolveAiConfig({
        provider: resolvedProvider,
        model: transcriptionModelId,
        ...(baseUrl ? { baseUrl } : {}),
    })

    const explicitApiKey = String(apiKey || '').trim()
    if (explicitApiKey) {
        config.apiKey = explicitApiKey
        config.hasApiKey = true
    }

    if (!config.hasApiKey) {
        return {
            ok: false,
            status: 503,
            text: '',
            provider: config.provider,
            model: config.model,
            error: `${config.providerLabel} API key is not configured.`,
        }
    }

    const transcriptionModel = createTranscriptionModel(config)
    if (!transcriptionModel) {
        return {
            ok: false,
            status: 400,
            text: '',
            provider: config.provider,
            model: config.model,
            error: `${config.providerLabel} does not support audio transcription.`,
        }
    }

    if (!audio) {
        return {
            ok: false,
            status: 400,
            text: '',
            provider: config.provider,
            model: config.model,
            error: 'Audio data is required.',
        }
    }

    // Session audio is the one channel that cannot be de-identified before it is sent: a name
    // spoken aloud is not a string we can rewrite. Every request is recorded as a disclosed,
    // non-redactable egress so the audit shows the exception rather than implying full coverage.
    recordNonRedactableEgress({ model: transcriptionModelId })

    try {
        const result = await transcribe({
            model: transcriptionModel,
            audio: await normalizeAudioInput(audio),
            // OpenAI and OpenRouter accept a language hint today; other providers ignore it.
            ...(language && (config.provider === AI_PROVIDER_OPENAI || config.provider === AI_PROVIDER_OPENROUTER)
                ? { providerOptions: { openai: { language } } }
                : {}),
            ...(signal ? { abortSignal: signal } : {}),
        })

        return {
            ok: true,
            status: 200,
            text: String(result.text || '').trim(),
            segments: Array.isArray(result.segments) ? result.segments : [],
            language: result.language || '',
            durationInSeconds: result.durationInSeconds,
            provider: config.provider,
            model: config.model,
            mimeType,
        }
    } catch (error) {
        // Silence legitimately yields no transcript; the caller treats '' as
        // "nothing said in this chunk" rather than a failure.
        if (isNoTranscriptError(error)) {
            return {
                ok: true,
                status: 200,
                text: '',
                segments: [],
                provider: config.provider,
                model: config.model,
                mimeType,
            }
        }

        const status = Number(error?.statusCode || error?.status)
        return {
            ok: false,
            status: Number.isFinite(status) && status >= 400 && status <= 599 ? status : 502,
            text: '',
            provider: config.provider,
            model: config.model,
            error: String(error?.responseBody || error?.message || 'Transcription failed').slice(0, 600),
        }
    }
}

export { AI_SERVICE_TRANSCRIPTION }
