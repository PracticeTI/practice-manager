#!/usr/bin/env node
/**
 * Assemble the self-contained server the installer ships.
 *
 *   npm run build:desktop
 *
 * `next build` emits `.next/standalone` (server.js, traced node_modules, app code) but
 * leaves out the static assets and `public/`, which it expects the host to copy. This
 * stages one directory that can be pointed at directly — `node server.js` — by the shell,
 * the Docker image or an operator.
 */

import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CORE = path.join(REPO_ROOT, 'apps', 'core')
const STANDALONE = path.join(CORE, '.next', 'standalone')
// Tracing runs from the monorepo root, so the output mirrors the workspace:
// `apps/core/server.js`, `packages/`, and the hoisted `node_modules`.
const APP_IN_STANDALONE = path.join(STANDALONE, 'apps', 'core')
const STAGE = path.join(REPO_ROOT, 'deploy', 'desktop', '.stage', 'standalone')
const MIGRATIONS = path.join(REPO_ROOT, 'packages', 'db', 'supabase', 'migrations')

function fail(message) {
  console.error(`[prepare] ${message}`)
  process.exit(1)
}

if (!existsSync(path.join(APP_IN_STANDALONE, 'server.js'))) {
  fail('no standalone build found — run `npm run build` first')
}

// Next keeps its dev-server cache under `.next/dev`; tracing can drag that cache (including
// stale chunks from a mounted private overlay) into the standalone tree, but the packaged
// server never reads it.
function isNextDevCache(source) {
  const parts = path.relative(STANDALONE, source).split(path.sep)
  const nextIndex = parts.lastIndexOf('.next')
  return nextIndex !== -1 && (parts[nextIndex + 1] === 'dev' || parts[nextIndex + 1] === 'cache')
}

// Next tracing can drag a previous Electron package under apps/desktop/release into the
// standalone tree. That output is large and belongs to the shell package, not the server.
function isDesktopReleaseArtifact(source) {
  const parts = path.relative(STANDALONE, source).split(path.sep)
  return parts[0] === 'apps' && parts[1] === 'desktop' && parts[2] === 'release'
}

rmSync(STAGE, { recursive: true, force: true })
mkdirSync(path.dirname(STAGE), { recursive: true })
cpSync(STANDALONE, STAGE, {
  recursive: true,
  filter: (source) => !isNextDevCache(source) && !isDesktopReleaseArtifact(source),
})

// Developer dotenv files are gitignored but Next can trace them into the standalone
// output. The desktop app reads its configuration from the setup wizard and database,
// so shipping a local .env.local would leak keys and override the admin's choices.
for (const envFile of ['.env', '.env.local', '.env.production', '.env.production.local', '.env.development', '.env.development.local']) {
  rmSync(path.join(STAGE, 'apps', 'core', envFile), { force: true })
}

// Next documents these two as the host's responsibility for standalone output.
cpSync(path.join(CORE, '.next', 'static'), path.join(STAGE, 'apps', 'core', '.next', 'static'), { recursive: true })

if (existsSync(path.join(CORE, 'public'))) {
  cpSync(path.join(CORE, 'public'), path.join(STAGE, 'apps', 'core', 'public'), { recursive: true })
}

// Report templates are read from disk at runtime (outputFileTracingIncludes covers one
// route); copying the tree removes any doubt for the desktop install.
if (existsSync(path.join(CORE, 'content'))) {
  cpSync(path.join(CORE, 'content'), path.join(STAGE, 'apps', 'core', 'content'), { recursive: true })
}

// The schema comes from these files, so they ship with the app even though nothing imports
// them and tracing cannot see them. The desktop shell applies them itself with the core
// migration runner, copied alongside because it is only imported by the db:init script.
if (existsSync(MIGRATIONS)) {
  cpSync(MIGRATIONS, path.join(STAGE, 'apps', 'core', 'db-migrations'), { recursive: true })
}

const MIGRATION_RUNNER = path.join(REPO_ROOT, 'apps', 'core', 'src', 'lib')
const MIGRATION_RUNNER_FILES = ['migrations.js', 'pgClientConfig.js']
const MIGRATION_RUNNER_STAGE = path.join(STAGE, 'apps', 'core', 'migrations-runner')
mkdirSync(MIGRATION_RUNNER_STAGE, { recursive: true })
for (const file of MIGRATION_RUNNER_FILES) {
  cpSync(path.join(MIGRATION_RUNNER, file), path.join(MIGRATION_RUNNER_STAGE, file))
}

console.log(`[prepare] staged ${path.relative(REPO_ROOT, STAGE)}`)
