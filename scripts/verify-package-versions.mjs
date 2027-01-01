#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

export function readPackageVersion(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')).version
}

export function verifyPackageVersions(cwd = repoRoot) {
  const rootManifest = path.join(cwd, 'package.json')
  const coreManifest = path.join(cwd, 'apps', 'core', 'package.json')
  const desktopManifest = path.join(cwd, 'apps', 'desktop', 'package.json')
  const lockfile = path.join(cwd, 'package-lock.json')

  const rootVersion = readPackageVersion(rootManifest)
  const coreVersion = readPackageVersion(coreManifest)
  const desktopVersion = readPackageVersion(desktopManifest)
  const lock = JSON.parse(fs.readFileSync(lockfile, 'utf8'))
  const lockRootVersion = lock.packages?.['']?.version
  const lockCoreVersion = lock.packages?.['apps/core']?.version
  const lockDesktopVersion = lock.packages?.['apps/desktop']?.version

  const versions = {
    'package.json': rootVersion,
    'apps/core/package.json': coreVersion,
    'apps/desktop/package.json': desktopVersion,
    'package-lock.json#root': lockRootVersion,
    'package-lock.json#apps/core': lockCoreVersion,
    'package-lock.json#apps/desktop': lockDesktopVersion,
  }
  const mismatches = Object.entries(versions).filter(([, version]) => version !== rootVersion)

  if (mismatches.length) {
    throw new Error(
      `Version mismatch: package.json is ${rootVersion}, but ${mismatches
        .map(([name, version]) => `${name} is ${version}`)
        .join(', ')}. Run npm install --package-lock-only --ignore-scripts to regenerate lockfile versions.`
    )
  }

  return rootVersion
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const version = verifyPackageVersions()
    console.log(`[version-check] all manifests are aligned at ${version}`)
  } catch (error) {
    console.error(`[version-check] ${error.message}`)
    process.exit(1)
  }
}
