import test from 'node:test'
import assert from 'node:assert/strict'

import { isSuperAdmin } from '../src/lib/auth.js'

test('superadmin comes from the identity role, not ADMIN_USERNAME', () => {
    const previous = process.env.ADMIN_USERNAME
    process.env.ADMIN_USERNAME = 'ops-root'
    try {
        assert.equal(isSuperAdmin({ username: 'ops-root', role: 'domain_admin' }), false)
        assert.equal(isSuperAdmin({ username: 'someone-else', role: 'domain_admin' }), false)
        assert.equal(isSuperAdmin({ username: 'someone-else', role: 'superadmin' }), true)
        assert.equal(isSuperAdmin(null), false)
    } finally {
        if (previous === undefined) delete process.env.ADMIN_USERNAME
        else process.env.ADMIN_USERNAME = previous
    }
})
