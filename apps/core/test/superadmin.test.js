import test from 'node:test'
import assert from 'node:assert/strict'

import { buildSuperadminInviteMessage, seedSuperadminAccount } from '../src/lib/superadmin.js'

test('superadmin invite message carries a single-use seven-day link', () => {
    const message = buildSuperadminInviteMessage({
        toEmail: 'admin@example.com',
        username: 'admin-1234abcd',
        inviteUrl: 'https://example.test/reset-password?token=abc&invite=1',
        expiresAt: '2026-12-24T00:00:00.000Z',
    })

    assert.equal(message.toEmail, 'admin@example.com')
    assert.equal(message.category, 'invite')
    assert.equal(message.payload.kind, 'invite')
    assert.match(message.text, /token=abc&invite=1/)
    assert.match(message.text, /7 days/)
})

test('seeding validates its inputs before touching the database', async () => {
    const badEmail = await seedSuperadminAccount({ email: 'not-an-email' })
    assert.match(badEmail.error, /valid email/)

    const badPassword = await seedSuperadminAccount({ email: 'admin@example.com', password: 'short' })
    assert.match(badPassword.error, /at least 6/)
})
