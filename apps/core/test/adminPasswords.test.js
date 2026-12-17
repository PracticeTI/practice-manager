import test from 'node:test'
import assert from 'node:assert/strict'

import {
    PASSWORD_RESET_RATE_LIMITS,
    buildPasswordResetMessage,
} from '../src/lib/adminPasswords.js'
import { readTokenSessionVersion } from '../src/lib/adminSessions.js'

test('password reset messages carry a single reset link', () => {
    const message = buildPasswordResetMessage({
        toEmail: 'alice@example.com',
        username: 'alice',
        resetUrl: 'https://example.test/reset-password?token=abc',
        expiresAt: '2026-12-17T14:00:00.000Z',
    })

    assert.equal(message.toEmail, 'alice@example.com')
    assert.equal(message.category, 'password_reset')
    assert.equal(message.payload.kind, 'reset')
    assert.match(message.text, /reset-password\?token=abc/)
    assert.match(message.html, /reset-password\?token=abc/)
    assert.match(message.text, /1 hour/)
})

test('old tokens without sv are treated as session generation 1', () => {
    assert.equal(readTokenSessionVersion({}), 1)
    assert.equal(readTokenSessionVersion({ sv: 2 }), 2)
    assert.equal(readTokenSessionVersion({ sv: '3' }), 3)
    assert.equal(readTokenSessionVersion({ sv: 'nope' }), 1)
})

test('password reset is rate limited per address and per account', () => {
    assert.ok(PASSWORD_RESET_RATE_LIMITS.address.limit > 0)
    assert.ok(PASSWORD_RESET_RATE_LIMITS.address.windowSeconds > 0)
    assert.ok(PASSWORD_RESET_RATE_LIMITS.account.limit > 0)
    assert.ok(PASSWORD_RESET_RATE_LIMITS.account.windowSeconds > 0)
})
