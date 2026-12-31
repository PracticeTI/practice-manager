import { NextResponse } from 'next/server'
import { configuredMigrationConnection, formatMigrationError } from '@/lib/migrationConnection'
import { requireOperatorAuth } from '@/lib/operatorRouteAuth'
import { applyMigrations } from '@/lib/migrations'

export const runtime = 'nodejs'
export const maxDuration = 60

/**
 * Create database tables
 * POST /api/database/create-tables
 */
export async function POST(request) {
    const auth = await requireOperatorAuth(request)
    if (auth.response) return auth.response
  try {
    const { dbType } = await request.json()

    if (!dbType) {
      return NextResponse.json(
        { success: false, error: 'Database type is required' },
        { status: 400 }
      )
    }

    const configured = configuredMigrationConnection()
    if (!configured) {
      return NextResponse.json(
        { success: false, error: 'No PostgreSQL connection is configured for migrations.' },
        { status: 400 }
      )
    }

    const result = await applyMigrations({ connectionString: configured.connectionString })

    return NextResponse.json({
      success: true,
      message: 'Database migrations applied successfully',
      applied: result.applied,
      adopted: result.adopted
    })

  } catch (error) {
    console.error('Error creating tables:', error)
    return NextResponse.json(
      { success: false, error: formatMigrationError(error) },
      { status: 500 }
    )
  }
}
