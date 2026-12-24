#!/usr/bin/env node

/**
 * Verify that schema ownership remains in migrations.
 *
 * The old implementation built a temporary schema with runtime table initialisers.
 * Runtime initialisers are gone, so this check instead verifies migrations are current
 * and rejects DDL creeping into normal request/data modules.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { applyMigrations } from '../src/lib/migrations.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const roots = [
  path.resolve(here, '../src/lib'),
  path.resolve(here, '../src/app/api'),
  path.resolve(here, '../../../packages/jobs/src'),
]
const allowedRuntimeDdl = new Set([
  path.resolve(here, '../src/lib/migrations.js'),
  path.resolve(here, '../src/lib/rlsPolicies.js'),
])
const operatorRoute = /\/api\/database\/(?:migrate(?:-to-attributes)?(?:\/|$)|productions\/|fix-content-id-sequence\/)/
const ddl = /\b(?:(?:CREATE|ALTER|DROP)\s+(?:UNIQUE\s+)?(?:TABLE|INDEX|POLICY|SEQUENCE|SCHEMA|TYPE|EXTENSION)|ENABLE\s+ROW\s+LEVEL\s+SECURITY)\b/i

function sourceFiles(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(file)
    return /\.(?:js|jsx|mjs)$/.test(entry.name) ? [file] : []
  })
}

const violations = roots.flatMap(sourceFiles).filter((file) => {
  const normalized = file.split(path.sep).join('/')
  return !allowedRuntimeDdl.has(file)
    && !operatorRoute.test(normalized)
    && ddl.test(fs.readFileSync(file, 'utf8'))
})

if (violations.length > 0) {
  for (const file of violations) {
    console.error(`[db:check-drift] runtime DDL is not allowed: ${path.relative(process.cwd(), file)}`)
  }
  process.exit(1)
}

const result = await applyMigrations({
  log: (message) => console.log(`[db:check-drift] ${message}`),
})

if (result.applied.length > 0 || result.adopted.length > 0) {
  console.error('[db:check-drift] migrations were not current; run db:init before this check')
  process.exit(1)
}

console.log('[db:check-drift] migrations are current and normal runtime modules contain no schema DDL')
