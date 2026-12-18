import test from 'node:test'
import assert from 'node:assert/strict'

import {
    analyzeAdminBackfill,
    buildBackfillReport,
    normalizeBackfillEmail,
} from '../src/lib/adminIdentityBackfill.js'

const admins = [
    {
        id: 1,
        username: 'alice',
        password_hash: 'salt:alicehash',
        role: 'domain_admin',
        domain: 'southeastot',
        email: ' Alice@Example.COM ',
        timezone: 'Australia/Sydney',
        created_at: '2026-01-01T00:00:00.000Z',
    },
    {
        id: 2,
        username: 'bob',
        password_hash: 'salt:bobhash',
        role: 'domain_admin',
        domain: 'trafford',
        email: null,
        timezone: null,
        created_at: '2026-01-02T00:00:00.000Z',
    },
]

test('normalises addresses the way the partial unique index compares them', () => {
    assert.equal(normalizeBackfillEmail(' Alice@Example.COM '), 'alice@example.com')
    assert.equal(normalizeBackfillEmail('   '), null)
    assert.equal(normalizeBackfillEmail(null), null)
})

test('copies profile fields, username, hash and a verified primary address', () => {
    const analysis = analyzeAdminBackfill(admins)
    const alice = analysis.entries.find((entry) => entry.legacyAdminId === 1)
    const bob = analysis.entries.find((entry) => entry.legacyAdminId === 2)

    assert.deepEqual(alice.email, {
        address: 'alice@example.com',
        isPrimary: true,
        verified: true,
    })
    assert.equal(alice.passwordHash, 'salt:alicehash')
    assert.equal(alice.username, 'alice')
    assert.equal(alice.role, 'domain_admin')
    assert.equal(alice.domain, 'southeastot')
    assert.equal(alice.timezone, 'Australia/Sydney')

    assert.equal(bob.email, null)
    assert.deepEqual(analysis.noAddress, [{ id: 2, username: 'bob' }])
    assert.deepEqual(analysis.duplicateGroups, [])
})

test('duplicate addresses keep one verified primary and leave the others unverified', () => {
    const duplicates = [
        { ...admins[0], id: 9, username: 'carol', email: 'shared@example.com' },
        { ...admins[0], id: 2, username: 'bob', email: 'SHARED@example.com' },
        { ...admins[0], id: 5, username: 'dave', email: ' shared@example.com' },
    ]

    const analysis = analyzeAdminBackfill(duplicates)
    assert.equal(analysis.duplicateGroups.length, 1)
    assert.equal(analysis.duplicateGroups[0].address, 'shared@example.com')
    assert.equal(analysis.duplicateGroups[0].winnerId, 2)

    const byId = new Map(analysis.entries.map((entry) => [entry.legacyAdminId, entry]))
    assert.deepEqual(byId.get(2).email, {
        address: 'shared@example.com',
        isPrimary: true,
        verified: true,
    })
    for (const id of [5, 9]) {
        assert.deepEqual(byId.get(id).email, {
            address: 'shared@example.com',
            isPrimary: false,
            verified: false,
        })
    }
})

test('--verify-admin selects a different duplicate owner', () => {
    const duplicates = [
        { ...admins[0], id: 1, username: 'alice', email: 'shared@example.com' },
        { ...admins[0], id: 2, username: 'bob', email: 'shared@example.com' },
    ]

    const analysis = analyzeAdminBackfill(duplicates, { verifiedAdminIds: [2] })
    const byId = new Map(analysis.entries.map((entry) => [entry.legacyAdminId, entry]))

    assert.equal(byId.get(2).email.verified, true)
    assert.equal(byId.get(1).email.verified, false)
    assert.throws(() => analyzeAdminBackfill(duplicates, { verifiedAdminIds: [99] }), /does not match/)
    assert.throws(
        () => analyzeAdminBackfill(duplicates, { verifiedAdminIds: [1, 2] }),
        /Multiple --verify-admin values/
    )
    assert.throws(
        () => analyzeAdminBackfill(admins, { verifiedAdminIds: [1] }),
        /not part of a duplicate email group/
    )
})

test('report names duplicate addresses, no-address rows and counts', () => {
    const analysis = analyzeAdminBackfill([
        ...admins,
        { ...admins[0], id: 3, username: 'carol', email: 'alice@example.com' },
    ])
    const report = buildBackfillReport(
        analysis,
        {
            usersCreated: 3,
            usersUpdated: 0,
            usersUnchanged: 0,
            credentialsCreated: 3,
            credentialsUpdated: 0,
            credentialsUnchanged: 0,
            emailsCreated: 3,
            emailsUpdated: 0,
            emailsUnchanged: 0,
            emailsMissing: 1,
        },
        { apply: false }
    )

    assert.match(report, /admin_users rows: 3/)
    assert.match(report, /duplicate alice@example\.com/)
    assert.match(report, /admin_users\.id=1 \(alice\) verified primary/)
    assert.match(report, /admin_users\.id=3 \(carol\) unverified/)
    assert.match(report, /no address: admin_users\.id=2 \(bob\)/)
    assert.match(report, /Dry run complete/)
})
