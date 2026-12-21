import test from 'node:test'
import assert from 'node:assert/strict'

import { POST } from '../src/app/api/auth/login/route.js'

function withEnv(overrides, run) {
    const previous = {}
    for (const key of Object.keys(overrides)) {
        previous[key] = process.env[key]
        if (overrides[key] === undefined) delete process.env[key]
        else process.env[key] = overrides[key]
    }
    return Promise.resolve()
        .then(run)
        .finally(() => {
            for (const [key, value] of Object.entries(previous)) {
                if (value === undefined) delete process.env[key]
                else process.env[key] = value
            }
        })
}

test('the login route ignores ADMIN_USERNAME / ADMIN_PASSWORD break-glass', async () => {
    await withEnv(
        {
            ADMIN_USERNAME: 'ops-root',
            ADMIN_PASSWORD: 'secret-pass',
            POSTGRES_URL: undefined,
            DATABASE_URL: undefined,
            MONGODB_URI: undefined,
        },
        async () => {
            const response = await POST(new Request('http://localhost:3000/api/auth/login', {
                method: 'POST',
                headers: { 'content-type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
                body: JSON.stringify({ email: 'ops-root', password: 'secret-pass' }),
            }))

            assert.equal(response.status, 401)
            const body = await response.json()
            assert.equal(body.error, 'Invalid credentials')
            assert.equal(body.token, undefined)
        }
    )
})
