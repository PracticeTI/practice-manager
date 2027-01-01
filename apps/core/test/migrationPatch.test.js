import test from 'node:test'
import assert from 'node:assert/strict'

import { shortestUniquePrefix } from '../src/lib/migrationPatch.js'

const checksumStarting = (prefix) => prefix.padEnd(64, '0')

test('keeps the prefix short when four characters already identify the checksum', () => {
    const checksum = checksumStarting('571d')

    assert.equal(
        shortestUniquePrefix(checksum, [checksumStarting('0247'), checksumStarting('49fd')]),
        '571d'
    )
})

test('grows the prefix until it no longer collides with another checksum', () => {
    const checksum = checksumStarting('abcd12')

    assert.equal(shortestUniquePrefix(checksum, [checksumStarting('abcd13')]), 'abcd12')
})

test('returns the full checksum when another checksum is identical', () => {
    const checksum = checksumStarting('abcd')

    assert.equal(shortestUniquePrefix(checksum, [checksum]), checksum)
})

test('ignores empty candidates and returns nothing without a checksum', () => {
    assert.equal(
        shortestUniquePrefix(checksumStarting('571d'), [null, '', undefined, checksumStarting('49fd')]),
        '571d'
    )
    assert.equal(shortestUniquePrefix(''), '')
    assert.equal(shortestUniquePrefix(null, [checksumStarting('571d')]), '')
})
