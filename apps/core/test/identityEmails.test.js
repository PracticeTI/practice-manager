import test from 'node:test'
import assert from 'node:assert/strict'

import {
    EMAIL_STATUS,
    applyAdminEmailState,
    buildAdminEmailState,
    buildEmailChangeNoticeMessage,
    buildEmailChangeVerificationMessage,
    classifyEmailRow,
    ensureAdminIdentity,
    generateEmailToken,
    hashEmailToken,
    isValidEmailAddress,
    normalizeEmailAddress,
} from '../src/lib/identityEmails.js'

test('normalises and validates email addresses', () => {
    assert.equal(normalizeEmailAddress('  Alice@Example.COM '), 'alice@example.com')
    assert.equal(normalizeEmailAddress('   '), null)
    assert.equal(isValidEmailAddress('alice@example.com'), true)
    assert.equal(isValidEmailAddress('not-an-email'), false)
})

test('tokens are random and only their hash is stored', () => {
    const first = generateEmailToken()
    const second = generateEmailToken()
    assert.notEqual(first, second)
    assert.match(hashEmailToken(first), /^[0-9a-f]{64}$/)
    assert.equal(hashEmailToken(first), hashEmailToken(first))
    assert.equal(hashEmailToken(''), null)
})

test('classifies verified, pending and unverified rows', () => {
    assert.equal(
        classifyEmailRow({ id: '1', address: 'a@example.com', is_primary: true, verified_at: '2026-12-17T00:00:00Z' }).status,
        EMAIL_STATUS.VERIFIED
    )
    assert.equal(
        classifyEmailRow({
            id: '2',
            address: 'b@example.com',
            is_primary: false,
            verified_at: null,
            has_verification_token: true,
        }).status,
        EMAIL_STATUS.PENDING
    )
    assert.equal(
        classifyEmailRow({ id: '3', address: 'c@example.com', verified_at: null }).status,
        EMAIL_STATUS.UNVERIFIED
    )
})

test('keeps the verified primary while exposing the pending claim', () => {
    const state = buildAdminEmailState(
        { id: 1, email: 'old@example.com' },
        [
            {
                id: 'verified',
                address: 'Old@Example.com',
                is_primary: true,
                verified_at: '2026-12-01T00:00:00Z',
            },
            {
                id: 'pending',
                address: 'new@example.com',
                is_primary: false,
                verified_at: null,
                has_verification_token: true,
            },
            {
                id: 'retired',
                address: 'gone@example.com',
                verified_at: '2026-01-01T00:00:00Z',
                removed_at: '2026-02-01T00:00:00Z',
            },
        ]
    )

    assert.equal(state.email, 'old@example.com')
    assert.equal(state.emailStatus, EMAIL_STATUS.VERIFIED)
    assert.equal(state.pendingEmail, 'new@example.com')
    assert.deepEqual(state.emails.map((email) => [email.address, email.status]), [
        ['old@example.com', 'verified'],
        ['new@example.com', 'pending'],
    ])

    const decorated = applyAdminEmailState({ username: 'alice', email: 'old@example.com' }, state)
    assert.equal(decorated.email, 'old@example.com')
    assert.equal(decorated.pendingEmail, 'new@example.com')
})

test('a legacy address without identity rows is shown as unverified', () => {
    const state = buildAdminEmailState({ email: 'Legacy@Example.com' }, [])
    assert.equal(state.email, 'legacy@example.com')
    assert.equal(state.emailStatus, EMAIL_STATUS.UNVERIFIED)
    assert.deepEqual(state.emails, [])
})

test('verification and notice messages carry the right links', () => {
    const expiresAt = '2026-12-18T00:00:00.000Z'
    const verify = buildEmailChangeVerificationMessage({
        toEmail: 'new@example.com',
        username: 'alice',
        domain: 'example',
        verifyUrl: 'https://example.test/admin/email-change?action=verify&token=abc',
        expiresAt,
    })
    assert.equal(verify.toEmail, 'new@example.com')
    assert.equal(verify.payload.kind, 'verify')
    assert.match(verify.text, /action=verify&token=abc/)
    assert.match(verify.text, /24 hours/)

    const notice = buildEmailChangeNoticeMessage({
        toEmail: 'old@example.com',
        username: 'alice',
        newAddress: 'new@example.com',
        revertUrl: 'https://example.test/admin/email-change?action=revert&token=xyz',
        expiresAt,
    })
    assert.equal(notice.toEmail, 'old@example.com')
    assert.equal(notice.payload.kind, 'revert')
    assert.match(notice.text, /new@example\.com/)
    assert.match(notice.text, /action=revert&token=xyz/)
})

test('creating a legacy admin identity uses the supplied credential hash', async () => {
    const queries = []
    const connection = {
        async query(sql, params = []) {
            queries.push({ sql, params })
            if (/FROM users\s+WHERE legacy_admin_user_id/.test(sql)) return { rows: [] }
            if (/INSERT INTO users/.test(sql)) return { rows: [{ id: 'user-1', username: 'traff' }] }
            return { rows: [] }
        },
    }

    const user = await ensureAdminIdentity(connection, {
        id: 1,
        username: 'traff',
        role: 'domain_admin',
        domain: 'trafford',
        email: null,
        password_hash: 'salt:hash',
    })

    assert.equal(user.id, 'user-1')
    assert.equal(queries.some(({ sql }) => /admin_users/.test(sql)), false)
    const credential = queries.find(({ sql }) => /INSERT INTO user_credentials/.test(sql))
    assert.deepEqual(credential.params, ['user-1', 'salt:hash'])
})

test('ensuring an identity does not read the retired admin_users password column', async () => {
    const queries = []
    const connection = {
        async query(sql, params = []) {
            queries.push({ sql, params })
            if (/FROM users\s+WHERE legacy_admin_user_id/.test(sql)) return { rows: [] }
            if (/INSERT INTO users/.test(sql)) return { rows: [{ id: 'user-1', username: 'traff' }] }
            return { rows: [] }
        },
    }

    const user = await ensureAdminIdentity(connection, {
        id: 1,
        username: 'traff',
        role: 'domain_admin',
        domain: 'trafford',
        email: null,
    })

    assert.equal(user.id, 'user-1')
    assert.equal(queries.some(({ sql }) => /admin_users/.test(sql)), false)
    assert.equal(queries.some(({ sql }) => /INSERT INTO user_credentials/.test(sql)), false)
})
