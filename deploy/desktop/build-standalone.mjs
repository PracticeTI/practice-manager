#!/usr/bin/env node
/**
 * Build and stage the desktop (Solo) standalone server from the public core tree.
 *
 * The private overlay is hosted-only. A developer checkout may have it mounted for local
 * hosted development, so this script excludes it for the core build, stages the public
 * standalone for electron-builder, then restores the overlay if it was mounted.
 *
 *   npm run build:desktop
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const CORE = path.join(REPO_ROOT, 'apps', 'core')
const MANIFEST = path.join(CORE, '.private-overlay.json')

function runNpm(args, options = {}) {
  const npmExecPath = process.env.npm_execpath
  if (npmExecPath) {
    execFileSync(process.execPath, [npmExecPath, ...args], { ...options })
    return
  }

  execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { ...options })
}

function overlayIsMounted() {
  try {
    const manifest = JSON.parse(fs.readFileSync(MANIFEST, 'utf8'))
    return Array.isArray(manifest?.files) && manifest.files.length > 0
  } catch {
    return false
  }
}

const wasMounted = overlayIsMounted()

try {
  runNpm(['run', 'build', '--workspace', '@practice-manager/core'], {
    cwd: REPO_ROOT,
    env: { ...process.env, PRIVATE_OVERLAY_EXCLUDE: '1' },
    stdio: 'inherit',
  })

  execFileSync(process.execPath, [path.join(REPO_ROOT, 'deploy', 'desktop', 'prepare-standalone.mjs')], {
    cwd: REPO_ROOT,
    stdio: 'inherit',
  })
} finally {
  if (wasMounted) {
    const env = { ...process.env }
    delete env.PRIVATE_OVERLAY_EXCLUDE
    runNpm(['run', 'private:sync', '--workspace', '@practice-manager/core'], {
      cwd: REPO_ROOT,
      env,
      stdio: 'inherit',
    })
  }
}
