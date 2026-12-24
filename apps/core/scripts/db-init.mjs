#!/usr/bin/env node
/**
 * Bring a database up to the schema in `packages/db/supabase/migrations`.
 *
 *   npm run db:init
 *
 * Idempotent: applied versions are recorded in `public.schema_migrations`, and a database
 * that already has the schema but no history adopts the pending files instead of replaying
 * them over existing tables. Exits non-zero on failure, so a container entrypoint can refuse
 * to serve a half-built database.
 */

import { applyMigrations } from '../src/lib/migrations.js'

if (process.argv.includes('--bootstrap')) {
  console.error('[db:init] --bootstrap was removed; apply packages/db/supabase/migrations instead')
  process.exit(1)
}

const result = await applyMigrations({ log: (message) => console.log(`[db:init] ${message}`) })
console.log(
  `[db:init] migrations: ${result.applied.length} applied, ${result.adopted.length} adopted (${result.dir})`
)
