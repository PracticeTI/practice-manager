#!/usr/bin/env node
/**
 * Generate the read-only source snapshot served by /code.
 *
 * Writes `apps/core/.code-snapshot/manifest.json` plus copies of the public
 * source files under `.code-snapshot/files/`. Runs in `predev` and `prebuild`
 * and is intentionally self-contained: the production server reads only this
 * directory (see next.config.js outputFileTracingIncludes) and never needs the
 * repository checkout or network access.
 */

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { verifyPackageVersions } from '../../../scripts/verify-package-versions.mjs'

const coreRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const repoRoot = path.resolve(coreRoot, '..', '..')

function readJson(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function firstEnv(...names) {
  for (const name of names) {
    const value = String(process.env[name] || '').trim()
    if (value) return value
  }
  return ''
}

function gitOutput(args) {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return ''
  }
}

async function main() {
  const version = verifyPackageVersions(repoRoot)
  const codeSnapshotModule = path.join(coreRoot, 'src/lib/codeSnapshot.js')
  if (!fs.existsSync(codeSnapshotModule)) {
    process.stdout.write('[code-snapshot] skipped: source browser is private and no overlay is mounted\n')
    return
  }

  const {
    CODE_SNAPSHOT_DIRNAME,
    CODE_SNAPSHOT_FILES_DIRNAME,
    CODE_SNAPSHOT_MANIFEST_FILENAME,
    collectSnapshotFiles,
    isImageAssetPath,
    resolveSnapshotFilePath,
  } = await import('../src/lib/codeSnapshot.js')
  const snapshotDir = path.join(coreRoot, CODE_SNAPSHOT_DIRNAME)
  const tempDir = path.join(coreRoot, `${CODE_SNAPSHOT_DIRNAME}.tmp-${process.pid}`)

  const rootPackage = readJson(path.join(repoRoot, 'package.json')) || {}
  const entries = collectSnapshotFiles({ repoRoot, coreRoot })
  const files = entries.filter((entry) => !isImageAssetPath(entry.path))
  const assets = entries.filter((entry) => isImageAssetPath(entry.path))

  const commit = firstEnv('BUILD_COMMIT_SHA', 'VERCEL_GIT_COMMIT_SHA', 'COMMIT_SHA', 'GITHUB_SHA')
    || gitOutput(['rev-parse', 'HEAD'])
  const ref = firstEnv('BUILD_COMMIT_REF', 'VERCEL_GIT_COMMIT_REF', 'GITHUB_REF_NAME')
    || gitOutput(['rev-parse', '--abbrev-ref', 'HEAD'])

  const manifest = {
    name: rootPackage.name || 'practice-manager',
    version,
    commit,
    ref,
    generatedAt: new Date().toISOString(),
    files,
    assets,
  }

  await fsp.rm(tempDir, { recursive: true, force: true })
  await fsp.mkdir(path.join(tempDir, CODE_SNAPSHOT_FILES_DIRNAME), { recursive: true })

  let totalBytes = 0
  for (const entry of entries) {
    const destination = resolveSnapshotFilePath(tempDir, entry.path)
    if (!destination) throw new Error(`Refusing unsafe snapshot path: ${entry.path}`)
    await fsp.mkdir(path.dirname(destination), { recursive: true })
    await fsp.copyFile(path.join(repoRoot, ...entry.path.split('/')), destination)
    totalBytes += entry.size
  }

  await fsp.writeFile(
    path.join(tempDir, CODE_SNAPSHOT_MANIFEST_FILENAME),
    JSON.stringify(manifest)
  )

  await fsp.rm(snapshotDir, { recursive: true, force: true })
  await fsp.rename(tempDir, snapshotDir)

  process.stdout.write(
    `[code-snapshot] ${files.length} files, ${assets.length} assets (${(totalBytes / (1024 * 1024)).toFixed(1)} MB) -> ${path.relative(repoRoot, snapshotDir)}\n`
  )
}

main().catch((error) => {
  process.stderr.write(`[code-snapshot] ${error?.message || error}\n`)
  process.exit(1)
})
