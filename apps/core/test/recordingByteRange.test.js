import test from 'node:test'
import assert from 'node:assert/strict'

import {
    RANGE_UNSATISFIABLE,
    parseByteRange,
    planChunkReads,
    sumChunkBytes,
} from '../src/lib/recordingByteRange.js'

test('a missing range header asks for the whole recording', () => {
    assert.equal(parseByteRange('', 1000), null)
    assert.equal(parseByteRange(null, 1000), null)
})

test('an explicit window is parsed inclusively', () => {
    assert.deepEqual(parseByteRange('bytes=0-99', 1000), { start: 0, end: 99, length: 100 })
    assert.deepEqual(parseByteRange('bytes=900-', 1000), { start: 900, end: 999, length: 100 })
    assert.deepEqual(parseByteRange('bytes=-100', 1000), { start: 900, end: 999, length: 100 })
})

test('an end past the recording is clamped, and a whole-file suffix covers it', () => {
    assert.deepEqual(parseByteRange('bytes=900-5000', 1000), { start: 900, end: 999, length: 100 })
    assert.deepEqual(parseByteRange('bytes=-5000', 1000), { start: 0, end: 999, length: 1000 })
})

test('unsatisfiable and unsupported ranges are rejected', () => {
    assert.equal(parseByteRange('bytes=1000-', 1000), RANGE_UNSATISFIABLE)
    assert.equal(parseByteRange('bytes=20-10', 1000), RANGE_UNSATISFIABLE)
    assert.equal(parseByteRange('bytes=0-10,20-30', 1000), RANGE_UNSATISFIABLE)
    assert.equal(parseByteRange('items=0-10', 1000), RANGE_UNSATISFIABLE)
    assert.equal(parseByteRange('bytes=-', 1000), RANGE_UNSATISFIABLE)
    assert.equal(parseByteRange('bytes=0-', 0), RANGE_UNSATISFIABLE)
})

test('chunk byte counts add up', () => {
    assert.equal(sumChunkBytes([{ byteLength: 10 }, { byteLength: 5 }, { byteLength: 0 }]), 15)
    assert.equal(sumChunkBytes([]), 0)
})

test('a range inside one chunk reads only that slice', () => {
    const chunks = [{ chunkIndex: 1, byteLength: 10 }, { chunkIndex: 2, byteLength: 10 }]

    assert.deepEqual(planChunkReads(chunks, 3, 5), [{ chunkIndex: 1, offset: 3, length: 3 }])
})

test('a range spanning chunks reads the tail and the head', () => {
    const chunks = [{ chunkIndex: 1, byteLength: 10 }, { chunkIndex: 2, byteLength: 10 }]

    assert.deepEqual(planChunkReads(chunks, 8, 12), [
        { chunkIndex: 1, offset: 8, length: 2 },
        { chunkIndex: 2, offset: 0, length: 3 },
    ])
})

test('a full read covers every chunk', () => {
    const chunks = [{ chunkIndex: 1, byteLength: 4 }, { chunkIndex: 2, byteLength: 6 }]

    assert.deepEqual(planChunkReads(chunks, 0, 9), [
        { chunkIndex: 1, offset: 0, length: 4 },
        { chunkIndex: 2, offset: 0, length: 6 },
    ])
})

test('a range beyond the stored bytes yields no reads', () => {
    const chunks = [{ chunkIndex: 1, byteLength: 4 }]

    assert.deepEqual(planChunkReads(chunks, 4, 9), [])
    assert.deepEqual(planChunkReads([], 0, 9), [])
})
