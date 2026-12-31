'use client'

import { useEffect, useState } from 'react'
import { getAdminAuthHeaders } from '@/lib/clientAdminAuth'
import { shortestUniquePrefix } from '@/lib/migrationPatch'

export default function InfoSummary({ activeDatabaseString }) {
  const [migrationStatus, setMigrationStatus] = useState(null)
  const [migrationError, setMigrationError] = useState('')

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
  const latestChecksum = applied[0]?.checksum || applied[0]?.expectedChecksum || ''
  const otherChecksums = applied
    .slice(1)
    .flatMap((migration) => [migration.checksum, migration.expectedChecksum])
    .filter(Boolean)
  const latestPatchPrefix = latestChecksum ? shortestUniquePrefix(latestChecksum, otherChecksums) : ''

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
          <div className="text-gray-600">DB Patch</div>
          {migrationError ? (
            <div className="mt-2 text-xs text-red-700">{migrationError}</div>
          ) : !migrationStatus ? (
            <div className="mt-2 text-xs text-gray-500">Loading migration history...</div>
          ) : migrationStatus.unsupported ? (
            <div className="mt-2 text-xs text-gray-500">{migrationStatus.unsupported}</div>
          ) : !latestPatchPrefix ? (
            <div className="mt-2 font-mono text-xs text-gray-500">Unavailable</div>
          ) : (
            <div
              className="mt-1 font-mono text-xs text-gray-900"
              title={`SHA-256 ${latestChecksum}`}
            >
              {latestPatchPrefix}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
