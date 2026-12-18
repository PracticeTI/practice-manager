/**
 * Apply the bundled schema migrations without shelling out to npm.
 *
 * In a packaged app the runner and SQL live under `resources/app/standalone/apps/core`
 * (placed there by `deploy/desktop/prepare-standalone.mjs`). In a repository checkout
 * they are read straight from `apps/core` and `packages/db/supabase/migrations`.
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')

export function resolveMigrationsAssets({ repoRoot = REPO_ROOT, standaloneDir = null } = {}) {
  if (standaloneDir) {
    const dir = path.join(standaloneDir, 'apps', 'core', 'db-migrations')
    const runner = path.join(standaloneDir, 'apps', 'core', 'migrations-runner', 'migrations.js')
    if (fs.existsSync(dir) && fs.existsSync(runner)) return { dir, runner, staged: true }
  }

  return {
    dir: path.join(repoRoot, 'packages', 'db', 'supabase', 'migrations'),
    runner: path.join(repoRoot, 'apps', 'core', 'src', 'lib', 'migrations.js'),
    staged: false,
  }
}

/**
 * @param {{ connectionString: string, repoRoot?: string, standaloneDir?: string|null, log?: (message: string) => void, loadRunner?: (runnerPath: string) => Promise<any> }} options
 */
export async function applySchema({ connectionString, repoRoot = REPO_ROOT, standaloneDir = null, log = () => {}, loadRunner } = {}) {
  if (!connectionString) throw new Error('connectionString is required to apply the schema')

  const assets = resolveMigrationsAssets({ repoRoot, standaloneDir })
  if (!fs.existsSync(assets.dir)) throw new Error(`Migrations directory not found: ${assets.dir}`)
  if (!fs.existsSync(assets.runner)) throw new Error(`Migration runner not found: ${assets.runner}`)

  const runner = loadRunner
    ? await loadRunner(assets.runner)
    : await import(pathToFileURL(assets.runner).href)
  const applyMigrations = runner.applyMigrations || runner.default?.applyMigrations
  if (typeof applyMigrations !== 'function') {
    throw new Error(`Migration runner ${assets.runner} did not export applyMigrations`)
  }

  return applyMigrations({ connectionString, dir: assets.dir, log })
}
