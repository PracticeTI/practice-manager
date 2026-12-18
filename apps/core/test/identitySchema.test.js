import test from 'node:test'
import assert from 'node:assert/strict'

import {
    IDENTITY_COLUMN_STATEMENTS,
    IDENTITY_INDEX_STATEMENTS,
    IDENTITY_RLS_STATEMENTS,
    IDENTITY_TABLE_STATEMENTS,
    IDENTITY_TABLES,
} from '../src/lib/identitySchema.js'

function tableStatement(table) {
    return IDENTITY_TABLE_STATEMENTS.find((sql) => sql.includes(`IF NOT EXISTS ${table} (`))
}

test('creates every identity table, users first', () => {
    assert.deepEqual(IDENTITY_TABLES, [
        'users',
        'user_emails',
        'user_credentials',
        'user_tokens',
        'auth_identities',
    ])
    assert.equal(IDENTITY_TABLE_STATEMENTS.length, IDENTITY_TABLES.length)

    IDENTITY_TABLE_STATEMENTS.forEach((sql, index) => {
        assert.match(sql, /CREATE TABLE IF NOT EXISTS/, `${IDENTITY_TABLES[index]} is idempotent`)
        assert.ok(sql.includes(`IF NOT EXISTS ${IDENTITY_TABLES[index]} (`), `${IDENTITY_TABLES[index]} matches its name`)
    })

    assert.equal(IDENTITY_TABLE_STATEMENTS[0], tableStatement('users'), 'users is created before its children')
})

test('every attribute row points at users.id and is removed with the user', () => {
    for (const table of ['user_emails', 'user_credentials', 'user_tokens', 'auth_identities']) {
        assert.match(
            tableStatement(table),
            /user_id UUID (?:PRIMARY KEY |NOT NULL )*REFERENCES users\(id\) ON DELETE CASCADE/,
            `${table} is owned by users.id`
        )
    }
})

test('only verified addresses are unique, case-insensitively', () => {
    const index = IDENTITY_INDEX_STATEMENTS.find((sql) => sql.includes('user_emails_verified_address_key'))

    assert.ok(index, 'the verified-address index exists')
    assert.match(index, /ON user_emails \(lower\(address\)\)/)
    assert.match(index, /WHERE verified_at IS NOT NULL/)
    assert.doesNotMatch(index, /removed_at IS NULL/, 'a retired address keeps blocking the address')
})

test('federated identities are unique on the provider subject', () => {
    const sql = tableStatement('auth_identities')

    assert.match(sql, /UNIQUE \(provider, provider_account_id\)/)
    assert.doesNotMatch(sql, /email/i, 'a provider identity never links on email')
})

test('every table explicitly enables RLS', () => {
    assert.equal(IDENTITY_RLS_STATEMENTS.length, IDENTITY_TABLES.length)

    for (const table of IDENTITY_TABLES) {
        assert.ok(
            IDENTITY_RLS_STATEMENTS.includes(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY`),
            `${table} fails closed`
        )
    }

    // Policies are installed separately by rlsPolicies.js and the runtime fallback.
    assert.ok(!IDENTITY_RLS_STATEMENTS.some((sql) => sql.includes('CREATE POLICY')))
})

test('users carries the admin backfill mapping and profile columns', () => {
    const sql = tableStatement('users')
    for (const column of ['username', 'role', 'domain', 'timezone', 'legacy_admin_user_id']) {
        assert.match(sql, new RegExp(`\\b${column}\\b`), `${column} is on users`)
    }

    for (const statement of IDENTITY_COLUMN_STATEMENTS) {
        assert.match(statement, /^ALTER TABLE users ADD COLUMN IF NOT EXISTS /)
        assert.match(statement, /\b(username|role|domain|timezone|legacy_admin_user_id|session_version)\b/)
    }

    assert.match(sql, /\bsession_version INTEGER NOT NULL DEFAULT 1\b/)
    assert.ok(
        IDENTITY_COLUMN_STATEMENTS.includes('ALTER TABLE users ADD COLUMN IF NOT EXISTS session_version INTEGER NOT NULL DEFAULT 1')
    )

    assert.ok(IDENTITY_INDEX_STATEMENTS.some((sql) => /UNIQUE INDEX.*users_legacy_admin_user_id_key/.test(sql)))
    assert.ok(IDENTITY_INDEX_STATEMENTS.some((sql) => /UNIQUE INDEX.*users_username_key/.test(sql)))
})
