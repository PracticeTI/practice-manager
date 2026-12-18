import test from 'node:test'
import assert from 'node:assert/strict'

import {
    RECORDING_TOKEN_TTL_SECONDS,
    createRecordingAccessToken,
    verifyRecordingAccessToken,
} from '../src/lib/recordingAccessToken.js'

const SECRET = 'test-recording-secret'
const NOW = new Date('2026-12-11T00:00:00Z')

test('a token round-trips the recording and domain it was issued for', () => {
    const token = createRecordingAccessToken({ recordingId: 42, domain: 'SoutheastOT', now: NOW, secret: SECRET })
    const result = verifyRecordingAccessToken(token, { now: NOW, secret: SECRET })

    assert.equal(result.ok, true)
    assert.equal(result.recordingId, 42)
    assert.equal(result.domain, 'southeastot')
    assert.equal(result.expiresAt, NOW.getTime() + RECORDING_TOKEN_TTL_SECONDS * 1000)
})

test('a token only authorises the recording in its URL', () => {
    const token = createRecordingAccessToken({ recordingId: 42, domain: 'southeastot', now: NOW, secret: SECRET })

    assert.equal(verifyRecordingAccessToken(token, { now: NOW, secret: SECRET, recordingId: 42 }).ok, true)
    assert.deepEqual(
        verifyRecordingAccessToken(token, { now: NOW, secret: SECRET, recordingId: 43 }),
        { ok: false, reason: 'recording mismatch' }
    )
})

test('an expired token is refused', () => {
    const token = createRecordingAccessToken({ recordingId: 1, domain: 'd', now: NOW, ttlSeconds: 60, secret: SECRET })

    assert.equal(verifyRecordingAccessToken(token, { now: NOW.getTime() + 59_000, secret: SECRET }).ok, true)
    assert.deepEqual(
        verifyRecordingAccessToken(token, { now: NOW.getTime() + 60_000, secret: SECRET }),
        { ok: false, reason: 'expired' }
    )
})

test('a tampered payload or a different secret is refused', () => {
    const token = createRecordingAccessToken({ recordingId: 7, domain: 'd', now: NOW, secret: SECRET })
    const [prefix, payload, signature] = token.split('.')
    const widened = Buffer.from(JSON.stringify({
        v: 1,
        aud: 'patient-recording',
        rec: 8,
        dom: 'd',
        iat: Math.floor(NOW.getTime() / 1000),
        exp: Math.floor(NOW.getTime() / 1000) + 600,
    })).toString('base64url')

    assert.deepEqual(
        verifyRecordingAccessToken(`${prefix}.${widened}.${signature}`, { now: NOW, secret: SECRET }),
        { ok: false, reason: 'invalid signature' }
    )
    assert.deepEqual(
        verifyRecordingAccessToken(token, { now: NOW, secret: 'other-secret' }),
        { ok: false, reason: 'invalid signature' }
    )
    assert.deepEqual(
        verifyRecordingAccessToken(`${payload}.${signature}`, { now: NOW, secret: SECRET }),
        { ok: false, reason: 'invalid token' }
    )
})

test('invalid input is rejected rather than thrown', () => {
    assert.deepEqual(verifyRecordingAccessToken('', { secret: SECRET }), { ok: false, reason: 'missing token' })
    assert.deepEqual(
        verifyRecordingAccessToken('rec1.not-base64.not-a-signature', { now: NOW, secret: SECRET }),
        { ok: false, reason: 'invalid signature' }
    )
    assert.throws(() => createRecordingAccessToken({ recordingId: 0, domain: 'd', secret: SECRET }), /valid recording id/)
    assert.throws(() => createRecordingAccessToken({ recordingId: 1, domain: '', secret: SECRET }), /domain is required/)
})
