import { NextResponse } from 'next/server'
import { requireOperatorAuth } from '@/lib/operatorRouteAuth'
import { applyMigrations } from '@/lib/migrations'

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

    const result = await applyMigrations()

    return NextResponse.json({
      success: true,
      message: 'Database migrations applied successfully',
      applied: result.applied,
      adopted: result.adopted
    })

  } catch (error) {
    console.error('Error creating tables:', error)
    return NextResponse.json(
      { success: false, error: error.message },
      { status: 500 }
    )
  }
}
