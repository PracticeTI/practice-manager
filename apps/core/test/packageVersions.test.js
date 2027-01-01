import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { verifyPackageVersions } from '../../../scripts/verify-package-versions.mjs'

const ALIGNED = {
  root: '1.5.0',
  core: '1.5.0',
  desktop: '1.5.0',
  lockRoot: '1.5.0',
  lockCore: '1.5.0',
  lockDesktop: '1.5.0',
}

function createRepo(t, overrides = {}) {
  const versions = { ...ALIGNED, ...overrides }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'package-versions-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))

  const manifests = {
    'package.json': versions.root,
    'apps/core/package.json': versions.core,
    'apps/desktop/package.json': versions.desktop,
  }
  for (const [relativePath, version] of Object.entries(manifests)) {
    const filePath = path.join(root, relativePath)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, JSON.stringify({ version }))
  }

  fs.writeFileSync(
    path.join(root, 'package-lock.json'),
    JSON.stringify({
      packages: {
        '': { version: versions.lockRoot },
        'apps/core': { version: versions.lockCore },
        'apps/desktop': { version: versions.lockDesktop },
      },
    }),
  )

  return root
}

test('package version verification accepts aligned core and desktop manifests', (t) => {
  assert.equal(verifyPackageVersions(createRepo(t)), '1.5.0')
})

test('package version verification rejects a stale desktop manifest', (t) => {
  const root = createRepo(t, { desktop: '1.3.0' })

  assert.throws(
    () => verifyPackageVersions(root),
    /package\.json is 1\.5\.0, but apps\/desktop\/package\.json is 1\.3\.0/,
  )
})

test('package version verification rejects a stale desktop lockfile entry', (t) => {
  const root = createRepo(t, { lockDesktop: '1.3.0' })

  assert.throws(
    () => verifyPackageVersions(root),
    /package\.json is 1\.5\.0, but package-lock\.json#apps\/desktop is 1\.3\.0/,
  )
})
