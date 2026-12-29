import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { listMigrations, migrationDirectoryCandidates, resolveMigrationsDir, migrationChecksum } from '../src/lib/migrations.js'

function tempDir(files = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pm-migrations-'))
    for (const [name, contents] of Object.entries(files)) {
        fs.writeFileSync(path.join(dir, name), contents)
    }
    return dir
}

test('lists versioned SQL files in order and ignores everything else', () => {
    const dir = tempDir({
        '20260101000000_first.sql': 'select 1;',
        '20260301000000_second.sql': 'select 2;',
        '20260201000000_middle.sql': 'select 3;',
        '.gitkeep': '',
        'notes.md': 'not a migration',
        '2026_short.sql': 'not a migration',
    })

    assert.deepEqual(
        listMigrations(dir).map((migration) => migration.name),
        ['20260101000000_first.sql', '20260201000000_middle.sql', '20260301000000_second.sql']
    )
})

test('migration history records SHA-256 checksums and includes a repository migration for it', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
    const migrations = listMigrations(path.join(repoRoot, 'packages', 'db', 'supabase', 'migrations'))
    const migration = migrations.find((entry) => entry.name.includes('migration_history_checksum'))
    assert.ok(migration, 'checksum migration exists')

    const sql = fs.readFileSync(migration.file, 'utf8')
    assert.match(sql, /ADD COLUMN IF NOT EXISTS checksum char\(64\)/i)
    assert.match(sql, /DROP COLUMN IF EXISTS app_version/i)
    assert.match(sql, /schema_migrations_status_policy/i)
    assert.doesNotMatch(sql, /\binserted_at\b/i)
    assert.match(migrationChecksum(migration.file), /^[a-f0-9]{64}$/)
})

test('migration checksums are identical for identical migration file bytes', () => {
    const dir = tempDir({
        '20260101000000_copy.sql': 'alter table public.patients add column if not exists test text;',
    })
    const source = path.join(dir, '20260101000000_copy.sql')
    const copy = path.join(dir, '20260101000000_copy-copy.sql')
    fs.copyFileSync(source, copy)

    assert.equal(migrationChecksum(source), migrationChecksum(copy))
})

test('refuses two files that share a version', () => {
    const dir = tempDir({
        '20260101000000_a.sql': 'select 1;',
        '20260101000000_b.sql': 'select 2;',
    })

    assert.throws(() => listMigrations(dir), /Duplicate migration version 20260101000000/)
})

test('DB_MIGRATIONS_DIR wins over the repository layout', () => {
    const dir = tempDir({ '20260101000000_only.sql': 'select 1;' })
    const resolved = resolveMigrationsDir({ cwd: os.tmpdir(), env: { DB_MIGRATIONS_DIR: dir } })

    assert.equal(resolved, path.resolve(dir))
    assert.equal(migrationDirectoryCandidates({ cwd: os.tmpdir(), env: { DB_MIGRATIONS_DIR: dir } })[0], path.resolve(dir))
})

test('finds the repository migrations from the repo root', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
    const resolved = resolveMigrationsDir({ cwd: repoRoot, env: {} })

    assert.equal(resolved, path.join(repoRoot, 'packages', 'db', 'supabase', 'migrations'))
    assert.ok(listMigrations(resolved).length >= 1)
})

test('user_settings is re-keyed on user_id with a compatibility RLS predicate', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
    const migration = listMigrations(path.join(repoRoot, 'packages', 'db', 'supabase', 'migrations'))
        .find((entry) => entry.name.includes('rekey_user_settings_user_id'))
    assert.ok(migration, 're-key migration exists')

    const sql = fs.readFileSync(migration.file, 'utf8')
    assert.match(sql, /ADD COLUMN IF NOT EXISTS user_id UUID/i)
    assert.match(sql, /UPDATE public\.user_settings s\s+SET user_id/i)
    assert.match(sql, /PRIMARY KEY \(domain, user_id, key\)/i)
    assert.match(sql, /app\.current_user_id/)
    assert.match(sql, /app\.current_username/)
})

test('retires the legacy admin_users password column while preserving unmapped hashes', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
    const migration = listMigrations(path.join(repoRoot, 'packages', 'db', 'supabase', 'migrations'))
        .find((entry) => entry.name.includes('retire_legacy_admin_auth'))
    assert.ok(migration, 'legacy auth retirement migration exists')

    const sql = fs.readFileSync(migration.file, 'utf8')
    assert.match(sql, /INSERT INTO public\.user_credentials/i)
    assert.match(sql, /ON CONFLICT \(user_id\) DO NOTHING/i)
    assert.match(sql, /ALTER TABLE public\.admin_users DROP COLUMN IF EXISTS password_hash/i)
})

test('restores admin_users identity keys and lets an admin update only their own row', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..', '..', '..')
    const migration = listMigrations(path.join(repoRoot, 'packages', 'db', 'supabase', 'migrations'))
        .find((entry) => entry.name.includes('admin_users_keys_and_self_update'))
    assert.ok(migration, 'admin_users keys/self-update migration exists')

    const sql = fs.readFileSync(migration.file, 'utf8')
    assert.match(sql, /ADD CONSTRAINT admin_users_pkey PRIMARY KEY \(id\)/i)
    assert.match(sql, /ADD CONSTRAINT admin_users_username_key UNIQUE \(username\)/i)
    assert.match(sql, /row_number\(\) OVER \(PARTITION BY id/i)
    assert.match(sql, /app\.current_role/)
    assert.match(sql, /app\.current_username/)
})
