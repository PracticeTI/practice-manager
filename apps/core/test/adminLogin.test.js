import test from 'node:test'
import assert from 'node:assert/strict'

import { buildLoginRateLimitBuckets, normalizeLoginIdentifier } from '../src/lib/adminLogin.js'
import { ADMIN_USERNAME_PREFIX_MAX_LENGTH, generateAdminUsername } from '../src/lib/adminUsers.js'

test('login identifiers are matched case-insensitively', () => {
    assert.equal(normalizeLoginIdentifier('  Alice@Example.COM '), 'alice@example.com')
    assert.equal(normalizeLoginIdentifier(' Practice.Owner '), 'practice.owner')
    assert.equal(normalizeLoginIdentifier(undefined), '')
})

test('login rate limits cover both the ip and the account', () => {
    const buckets = buildLoginRateLimitBuckets({ identifier: 'Alice@Example.com', ip: '203.0.113.4' })

    assert.equal(buckets.ip.bucketKey, 'login:ip:203.0.113.4')
    assert.equal(buckets.account.bucketKey, 'login:account:alice@example.com')
    assert.ok(buckets.ip.limit > 0 && buckets.ip.windowSeconds > 0)
    assert.ok(buckets.account.limit > 0 && buckets.account.windowSeconds > 0)
})

test('new admin handles are generated from the email with a random suffix', () => {
    const first = generateAdminUsername({ email: 'Front.Desk+Admin@Example.com' })
    const second = generateAdminUsername({ email: 'Front.Desk+Admin@Example.com' })

    assert.match(first, /^front-desk-admin-[0-9a-f]{8}$/)
    assert.notEqual(first, second)
    assert.match(generateAdminUsername({ email: '' }), /^admin-[0-9a-f]{8}$/)
})

test('the email-derived prefix in new admin handles is capped', () => {
    const longHandle = generateAdminUsername({ email: `${'A'.repeat(80)}@example.com` })
    const [prefix, suffix] = [longHandle.slice(0, -9), longHandle.slice(-9)]

    assert.match(suffix, /^-[0-9a-f]{8}$/)
    assert.equal(prefix.length, ADMIN_USERNAME_PREFIX_MAX_LENGTH)
    assert.match(longHandle, /^a{24}-[0-9a-f]{8}$/)
})

test('truncating a long prefix does not leave a trailing hyphen', () => {
    const handle = generateAdminUsername({ email: `${'a'.repeat(23)}-tail@example.com` })

    assert.match(handle, /^a{23}-[0-9a-f]{8}$/)
    assert.equal(handle.includes('--'), false)
    assert.ok(handle.slice(0, -9).length <= ADMIN_USERNAME_PREFIX_MAX_LENGTH)
})
