/**
 * Short-lived, scoped links for recorded audio.
 *
 * A `<audio>` element cannot send an Authorization header, and putting an admin
 * token in a media URL would leak a full session into history and request logs. The
 * audio route therefore accepts a token that grants read access to exactly one
 * recording in one domain, for a few minutes, and nothing else.
 *
 * The payload is HMAC-signed, so verifying it needs no database row and the holder
 * cannot widen its scope. These tokens are not admin tokens and must never be
 * accepted by an admin API.
 */

import { createHmac, timingSafeEqual } from 'node:crypto'

export const RECORDING_TOKEN_PREFIX = 'rec1'
export const RECORDING_TOKEN_AUDIENCE = 'patient-recording'
export const RECORDING_TOKEN_TTL_SECONDS = 30 * 60

// Same fallback as lib/auth.js: without JWT_SECRET the deployment already signs admin
// sessions with this value, so playback links add no new exposure, and local
// development works without extra configuration.
const DEFAULT_SECRET = 'your-secret-key-change-in-production'

function resolveSecret(secret) {
    if (secret !== undefined && secret !== null) {
        return String(secret).trim()
    }
    return String(process.env.RECORDING_TOKEN_SECRET || process.env.JWT_SECRET || DEFAULT_SECRET).trim()
}

function base64UrlEncode(value) {
    return Buffer.from(value).toString('base64url')
}

function signPayload(payloadSegment, secret) {
    return createHmac('sha256', secret)
        .update(`${RECORDING_TOKEN_PREFIX}.${payloadSegment}`)
        .digest('base64url')
}

function safeEqual(left, right) {
    const leftBuffer = Buffer.from(String(left || ''))
    const rightBuffer = Buffer.from(String(right || ''))
    if (leftBuffer.length !== rightBuffer.length) return false
    return timingSafeEqual(leftBuffer, rightBuffer)
}

function normalizeDomain(value) {
    return String(value || '').trim().toLowerCase()
}

/**
 * Sign a token that authorises playback of one recording.
 *
 * @param {{ recordingId: number|string, domain: string, now?: Date|number|string, ttlSeconds?: number, secret?: string }} options
 * @returns {string}
 */
export function createRecordingAccessToken({
    recordingId,
    domain,
    now = new Date(),
    ttlSeconds = RECORDING_TOKEN_TTL_SECONDS,
    secret,
} = {}) {
    const normalizedId = Number.parseInt(String(recordingId ?? ''), 10)
    if (!Number.isFinite(normalizedId) || normalizedId <= 0) {
        throw new Error('A valid recording id is required to create a playback token')
    }

    const normalizedDomain = normalizeDomain(domain)
    if (!normalizedDomain) {
        throw new Error('A domain is required to create a playback token')
    }

    const normalizedTtl = Number(ttlSeconds)
    if (!Number.isFinite(normalizedTtl) || normalizedTtl <= 0) {
        throw new Error('Playback token lifetime must be a positive number of seconds')
    }

    const secretValue = resolveSecret(secret)
    if (!secretValue) {
        throw new Error('RECORDING_TOKEN_SECRET or JWT_SECRET must be configured to create playback tokens')
    }

    const issuedAt = new Date(now).getTime()
    if (!Number.isFinite(issuedAt)) {
        throw new Error('Invalid issue date for a playback token')
    }

    const payload = {
        v: 1,
        aud: RECORDING_TOKEN_AUDIENCE,
        rec: normalizedId,
        dom: normalizedDomain,
        iat: Math.floor(issuedAt / 1000),
        exp: Math.floor((issuedAt + normalizedTtl * 1000) / 1000),
    }
    const payloadSegment = base64UrlEncode(JSON.stringify(payload))
    return `${RECORDING_TOKEN_PREFIX}.${payloadSegment}.${signPayload(payloadSegment, secretValue)}`
}

/**
 * Verify a playback token. Never throws: an invalid token is a normal outcome for a
 * URL that expired while a tab stayed open.
 *
 * @param {string} token
 * @param {{ now?: Date|number|string, secret?: string, recordingId?: number|string }} [options]
 * @returns {{ ok: true, recordingId: number, domain: string, expiresAt: number } | { ok: false, reason: string }}
 */
export function verifyRecordingAccessToken(token, { now = new Date(), secret, recordingId } = {}) {
    const text = String(token || '').trim()
    if (!text) return { ok: false, reason: 'missing token' }

    const parts = text.split('.')
    if (parts.length !== 3 || parts[0] !== RECORDING_TOKEN_PREFIX) {
        return { ok: false, reason: 'invalid token' }
    }

    const secretValue = resolveSecret(secret)
    if (!secretValue) return { ok: false, reason: 'token signing is not configured' }

    const [, payloadSegment, signature] = parts
    if (!safeEqual(signature, signPayload(payloadSegment, secretValue))) {
        return { ok: false, reason: 'invalid signature' }
    }

    let payload = null
    try {
        payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8'))
    } catch {
        return { ok: false, reason: 'invalid payload' }
    }
    if (!payload || typeof payload !== 'object') return { ok: false, reason: 'invalid payload' }
    if (payload.aud !== RECORDING_TOKEN_AUDIENCE) return { ok: false, reason: 'invalid audience' }

    const expiresAt = Number(payload.exp) * 1000
    const nowMs = new Date(now).getTime()
    if (!Number.isFinite(expiresAt) || !Number.isFinite(nowMs) || expiresAt <= nowMs) {
        return { ok: false, reason: 'expired' }
    }

    const normalizedId = Number.parseInt(String(payload.rec ?? ''), 10)
    if (!Number.isFinite(normalizedId) || normalizedId <= 0) return { ok: false, reason: 'invalid recording' }

    if (recordingId !== undefined && recordingId !== null) {
        const expectedId = Number.parseInt(String(recordingId), 10)
        if (!Number.isFinite(expectedId) || expectedId !== normalizedId) {
            return { ok: false, reason: 'recording mismatch' }
        }
    }

    const domain = normalizeDomain(payload.dom)
    if (!domain) return { ok: false, reason: 'invalid domain' }

    return { ok: true, recordingId: normalizedId, domain, expiresAt }
}
