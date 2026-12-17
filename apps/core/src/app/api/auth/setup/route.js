import { NextResponse } from 'next/server'
import { seedSuperadminAccount } from '@/lib/superadmin.js'
import { resolveRequestOrigin } from '@/lib/identityEmails.js'

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}))
    const email = body?.email || (String(body?.username || '').includes('@') ? body.username : '')
    const username = body?.username && !String(body.username).includes('@') ? body.username : null
    const password = body?.password

    // Only allow setup in development
    if (process.env.NODE_ENV !== 'development') {
      return NextResponse.json(
        {
          error: 'Setup not allowed in production',
          message: 'Create the superadmin with `npm run seed:superadmin --workspace @practice-manager/core -- --email <address> --apply` (invite email) or set ADMIN_USERNAME / ADMIN_PASSWORD as temporary break-glass.',
          isProduction: true
        },
        { status: 403 }
      )
    }

    if (!email) {
      return NextResponse.json({ error: 'Email address is required' }, { status: 400 })
    }
    if (!password || password.length < 6) {
      return NextResponse.json({ error: 'Password must be at least 6 characters' }, { status: 400 })
    }

    const result = await seedSuperadminAccount({
      email,
      username,
      password,
      origin: resolveRequestOrigin(request),
    })
    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: result.status || 400 })
    }

    return NextResponse.json({
      success: true,
      username: result.username,
      email: result.email,
      message: result.existing
        ? 'Superadmin account already exists'
        : 'Superadmin account created',
    })
  } catch (error) {
    console.error('Setup error:', error)
    return NextResponse.json(
      { error: 'Setup failed: ' + error.message },
      { status: 500 }
    )
  }
}
