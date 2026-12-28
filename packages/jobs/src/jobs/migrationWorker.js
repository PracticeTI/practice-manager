export function isLocalMigrationEnvironment(env = process.env) {
  const appEnvironment = String(env.APP_ENV || env.VERCEL_ENV || '').trim().toLowerCase()
  const nodeEnvironment = String(env.NODE_ENV || '').trim().toLowerCase()

  if (appEnvironment === 'production' || nodeEnvironment === 'production') return false
  if (appEnvironment === 'preview' || appEnvironment === 'staging') return false
  return nodeEnvironment === 'development' || appEnvironment === 'development'
}

function isFlagTrue(value) {
  return String(value ?? '').trim().toLowerCase() === 'true'
}

export async function runMigrationWorkerCycle(options = {}, env = process.env) {
  if (!isLocalMigrationEnvironment(env)) {
    return { skipped: true, reason: 'Database migrations are disabled outside local development' }
  }

  if (!options.explicit && !isFlagTrue(env.DB_MIGRATION_WORKER_ENABLED)) {
    return { skipped: true, reason: 'DB_MIGRATION_WORKER_ENABLED=true is required' }
  }

  const migrationModuleUrl = new URL('../../../../apps/core/src/lib/migrations.js', import.meta.url)
  const { applyMigrations } = await import(migrationModuleUrl.href)
  const result = await applyMigrations({
    log: (message) => console.log(`[db-migration-worker] ${message}`),
  })

  return {
    skipped: false,
    applied: result.applied,
    adopted: result.adopted,
  }
}
