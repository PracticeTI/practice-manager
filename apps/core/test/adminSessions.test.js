import test from 'node:test'
import assert from 'node:assert/strict'

import { readTokenSessionVersion, resolveAdminSubject } from '../src/lib/adminSessions.js'

test('the stable subject prefers sub and falls back to username', () => {
    assert.equal(resolveAdminSubject({ sub: '9f1c-uuid', username: 'alice' }), '9f1c-uuid')
    assert.equal(resolveAdminSubject({ username: 'alice' }), 'alice')
    assert.equal(resolveAdminSubject({ sub: '  ', username: 'alice' }), 'alice')
    assert.equal(resolveAdminSubject({}), null)
    assert.equal(resolveAdminSubject(null), null)
})

test('legacy tokens without sub are treated as session generation 1', () => {
    assert.equal(readTokenSessionVersion({ username: 'alice' }), 1)
    assert.equal(readTokenSessionVersion({ username: 'alice', sv: 4 }), 4)
})
