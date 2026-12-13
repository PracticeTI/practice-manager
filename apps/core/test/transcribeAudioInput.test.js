import test from 'node:test'
import assert from 'node:assert/strict'

import { normalizeAudioInput } from '../src/lib/ai/transcribe.js'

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
