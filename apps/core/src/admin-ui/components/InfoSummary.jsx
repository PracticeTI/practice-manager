'use client'

import { useEffect, useState } from 'react'
import { getAdminAuthHeaders } from '@/lib/clientAdminAuth'

export default function InfoSummary({ activeDatabaseString }) {
  const [migrationStatus, setMigrationStatus] = useState(null)
  const [migrationError, setMigrationError] = useState('')
  const [showAllMigrations, setShowAllMigrations] = useState(false)

  useEffect(() => {
    let cancelled = false

    async function loadMigrationStatus() {
      try {
        const response = await fetch('/api/database/migrations', {
          headers: await getAdminAuthHeaders(),
          cache: 'no-store',
        })
        const data = await response.json().catch(() => ({}))
        if (!cancelled) {
          if (!response.ok || !data?.success) {
            setMigrationError(data?.error || 'Migration history unavailable')
          } else {
            setMigrationStatus(data)
          }
        }
      } catch (error) {
        if (!cancelled) setMigrationError(error?.message || 'Migration history unavailable')
      }
    }

    loadMigrationStatus()
    return () => {
      cancelled = true
    }
  }, [])

  const dashboardHost = typeof window !== 'undefined'
    ? `${window.location.hostname}${window.location.port ? ':' + window.location.port : ''}`
    : 'localhost:3000'

  const applied = Array.isArray(migrationStatus?.applied) ? migrationStatus.applied : []
  const visibleApplied = showAllMigrations ? applied : applied.slice(0, 5)

  return (
    <div className="bg-white rounded-lg shadow p-6 h-full flex flex-col">
      <h2 className="text-lg font-bold text-gray-900 mb-4">Info</h2>
      <div className="space-y-5 text-sm">
        <div>
          <div className="text-gray-600">Core Dashboard</div>
          <div className="mt-1 min-w-0 break-all font-mono text-xs text-gray-900">
            {dashboardHost}
          </div>
        </div>
        <div>
          <div className="text-gray-600">Active Database</div>
          <div className="mt-1 min-w-0 break-all font-mono text-xs text-gray-900">
            {activeDatabaseString || 'Not configured'}
          </div>
        </div>
        <div>
          <div className="text-gray-600">App / Database Version</div>
          <div className="mt-1 text-xs text-gray-900">
            {migrationStatus?.currentAppVersion
              ? `App v${migrationStatus.currentAppVersion}`
              : 'App version unavailable'}
            {migrationStatus?.latestSchemaVersion
              ? ` · Schema ${migrationStatus.latestSchemaVersion}`
              : ' · Schema history unavailable'}
          </div>
        </div>
        <div>
          <div className="flex items-center justify-between gap-3">
            <div className="text-gray-600">Database Migrations</div>
            {migrationStatus && (
              <div className="text-xs text-gray-500">
                {applied.length} applied
                {migrationStatus.pending?.length ? ` · ${migrationStatus.pending.length} pending` : ''}
              </div>
            )}
          </div>
          {migrationError ? (
            <div className="mt-2 text-xs text-red-700">{migrationError}</div>
          ) : !migrationStatus ? (
            <div className="mt-2 text-xs text-gray-500">Loading migration history...</div>
          ) : migrationStatus.unsupported ? (
            <div className="mt-2 text-xs text-gray-500">{migrationStatus.unsupported}</div>
          ) : applied.length === 0 ? (
            <div className="mt-2 text-xs text-gray-500">No migration history recorded.</div>
          ) : (
            <div className="mt-2 space-y-2">
              {visibleApplied.map((migration) => (
                <div key={migration.version} className="border-l-2 border-gray-200 pl-3">
                  <div className="font-mono text-xs text-gray-900 break-all">{migration.version}</div>
                  <div className="mt-0.5 text-xs text-gray-600 break-all">{migration.file || migration.name}</div>
                  <div className="mt-0.5 text-xs text-gray-500">
                    {migration.checksum
                      ? `SHA-256 ${migration.checksum.slice(0, 12)}`
                      : 'Checksum not recorded'}
                    {migration.checksumMatches === false ? ' · changed from applied file' : ''}
                    {migration.appliedAt ? ` · ${new Date(migration.appliedAt).toLocaleDateString()}` : ''}
                  </div>
                </div>
              ))}
              {applied.length > 5 && (
                <button
                  type="button"
                  onClick={() => setShowAllMigrations((current) => !current)}
                  className="text-xs font-medium text-gray-700 hover:text-gray-900"
                >
                  {showAllMigrations ? 'Show latest 5' : `Show all ${applied.length}`}
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
