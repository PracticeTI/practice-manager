import assert from 'node:assert/strict'
import test from 'node:test'

import {
    configuredMigrationConnection,
    describeDatabaseTarget,
    formatMigrationError,
    resolveMigrationConnectionString,
} from '../src/lib/migrationConnection.js'

const PROD_URL = 'postgresql://owner:secret@db.example.test:5432/practice'
const RUNTIME_URL = 'postgresql://app:secret@runtime.example.test:6543/practice'

test('prefers an explicit migration connection over the runtime connection', () => {
    assert.deepEqual(
        configuredMigrationConnection({
            DATABASE_MIGRATION_URL: 'postgresql://migrator:secret@migrate.example.test:5432/practice',
            SUPABASE_OWNER_URL: PROD_URL,
            POSTGRES_URL: RUNTIME_URL,
            DATABASE_URL: RUNTIME_URL,
        }),
        {
            connectionString: 'postgresql://migrator:secret@migrate.example.test:5432/practice',
            source: 'DATABASE_MIGRATION_URL',
        }
    )
})

test('falls back through the owner and runtime database variables', () => {
    assert.equal(
        configuredMigrationConnection({ SUPABASE_OWNER_URL: PROD_URL, POSTGRES_URL: RUNTIME_URL, DATABASE_URL: RUNTIME_URL })?.source,
        'SUPABASE_OWNER_URL'
    )
    assert.equal(
        configuredMigrationConnection({ POSTGRES_URL: RUNTIME_URL, DATABASE_URL: 'postgresql://local/app' })?.source,
        'POSTGRES_URL'
    )
    assert.equal(
        configuredMigrationConnection({ DATABASE_URL: RUNTIME_URL })?.source,
        'DATABASE_URL'
    )
})

test('ignores non-PostgreSQL connection strings', () => {
    assert.equal(configuredMigrationConnection({ MONGODB_URI: 'mongodb://localhost/app' }), null)
    assert.equal(
        configuredMigrationConnection({ DATABASE_MIGRATION_URL: 'mongodb://localhost/app', DATABASE_URL: RUNTIME_URL })?.source,
        'DATABASE_URL'
    )
})

test('fails clearly when no migration connection is configured', () => {
    assert.throws(() => resolveMigrationConnectionString({}), /No PostgreSQL connection is configured for migrations/)
})

test('honours the deployment database-environment guard', () => {
    assert.throws(
        () => configuredMigrationConnection({
            VERCEL_ENV: 'preview',
            DATABASE_ENVIRONMENT: 'production',
            DATABASE_MIGRATION_URL: PROD_URL,
        }),
        /Refusing to connect: this preview deployment has DATABASE_ENVIRONMENT=production/
    )
})

test('describes the migration target without leaking its password', () => {
    const target = describeDatabaseTarget('postgresql://owner:super-secret@db.example.test:5432/practice')
    assert.equal(target, 'owner@db.example.test:5432/practice')
    assert.doesNotMatch(target, /super-secret/)
})

test('permission failures explain the owner-credential requirement', () => {
    assert.match(
        formatMigrationError({ code: '42501', message: 'permission denied for schema public' }),
        /DATABASE_MIGRATION_URL/
    )
    assert.equal(formatMigrationError(new Error('relation already exists')), 'relation already exists')
})
