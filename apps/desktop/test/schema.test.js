import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { applySchema, resolveMigrationsAssets } from '../src/schema.js'

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'pm-desktop-schema-'))
}

function writeFile(file, contents) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, contents)
}

test('falls back to the repository layout when no standalone build is given', () => {
    const repoRoot = tempDir()
    writeFile(path.join(repoRoot, 'apps', 'core', 'src', 'lib', 'migrations.js'), 'export {}')
    fs.mkdirSync(path.join(repoRoot, 'packages', 'db', 'supabase', 'migrations'), { recursive: true })

    const assets = resolveMigrationsAssets({ repoRoot })

    assert.equal(assets.staged, false)
    assert.equal(assets.runner, path.join(repoRoot, 'apps', 'core', 'src', 'lib', 'migrations.js'))
    assert.equal(assets.dir, path.join(repoRoot, 'packages', 'db', 'supabase', 'migrations'))
})

test('prefers the staged runner and migrations inside a packaged app', () => {
    const standaloneDir = tempDir()
    const runner = path.join(standaloneDir, 'apps', 'core', 'migrations-runner', 'migrations.js')
    const dir = path.join(standaloneDir, 'apps', 'core', 'db-migrations')
    writeFile(runner, 'export {}')
    fs.mkdirSync(dir, { recursive: true })

    const assets = resolveMigrationsAssets({ standaloneDir })

    assert.equal(assets.staged, true)
    assert.equal(assets.runner, runner)
    assert.equal(assets.dir, dir)
})

test('ignores an incomplete standalone stage', () => {
    const standaloneDir = tempDir()
    fs.mkdirSync(path.join(standaloneDir, 'apps', 'core', 'db-migrations'), { recursive: true })

    const assets = resolveMigrationsAssets({ standaloneDir, repoRoot: '/repo' })

    assert.equal(assets.staged, false)
    assert.equal(assets.dir, path.join('/repo', 'packages', 'db', 'supabase', 'migrations'))
})

test('loads the migration runner and passes the bundled directory', async () => {
    const standaloneDir = tempDir()
    const runner = path.join(standaloneDir, 'apps', 'core', 'migrations-runner', 'migrations.js')
    const dir = path.join(standaloneDir, 'apps', 'core', 'db-migrations')
    writeFile(runner, 'export {}')
    fs.mkdirSync(dir, { recursive: true })

    let loadedFrom = null
    let seen = null
    const messages = []

    const result = await applySchema({
        connectionString: 'postgresql://localhost/practice_manager',
        standaloneDir,
        log: (message) => messages.push(message),
        loadRunner: async (runnerPath) => {
            loadedFrom = runnerPath
            return {
                applyMigrations: async (options) => {
                    seen = options
                    return { applied: ['0001'], adopted: [] }
                },
            }
        },
    })

    assert.equal(loadedFrom, runner)
    assert.equal(seen.connectionString, 'postgresql://localhost/practice_manager')
    assert.equal(seen.dir, dir)
    assert.equal(typeof seen.log, 'function')
    assert.deepEqual(result, { applied: ['0001'], adopted: [] })
})

test('requires a connection string', async () => {
    await assert.rejects(() => applySchema({}), /connectionString is required/i)
})
