import { NextResponse } from 'next/server'
import { verifyPassword } from '@/lib/adminUsers.js'
import {
  checkLoginRateLimits,
  normalizeLoginIdentifier,
  resolveAdminLoginCandidate,
} from '@/lib/adminLogin.js'
import { getAdminIdentityByUsername, issueAdminToken } from '@/lib/adminSessions.js'
import { clientIp } from '@/lib/rateLimits.js'

function setCookieOnResponse(response) {
  const isSecure = process.env.NODE_ENV === 'production'
  response.cookies.set('admin_presence_v1', '1', {
    path: '/',
    maxAge: 60 * 60 * 24,
    sameSite: 'lax',
    secure: isSecure,
    httpOnly: false,
  })
}

export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}))
    const rawIdentifier = body?.email ?? body?.username ?? body?.identifier ?? ''
    const password = typeof body?.password === 'string' ? body.password : ''
    const identifier = normalizeLoginIdentifier(rawIdentifier)

    if (!identifier || !password) {
      return NextResponse.json({ error: 'Email and password are required' }, { status: 400 })
    }

    const limited = await checkLoginRateLimits({ identifier, ip: clientIp(request) })
    if (!limited.allowed) {
      const response = NextResponse.json(
        { error: 'Too many login attempts. Please try again later.' },
        { status: 429 }
      )
      if (limited.retryAfterSeconds) {
        response.headers.set('Retry-After', String(limited.retryAfterSeconds))
      }
      return response
    }

    // 1. Optional emergency break-glass: env credentials only when both are explicitly set.
    const adminUsername = process.env.ADMIN_USERNAME
    const adminPassword = process.env.ADMIN_PASSWORD

    if (
      adminUsername &&
      adminPassword &&
      identifier === normalizeLoginIdentifier(adminUsername) &&
      password === adminPassword
    ) {
      const token = await issueAdminToken({ username: adminUsername, role: 'superadmin' })
      const response = NextResponse.json({ token, username: adminUsername })
      setCookieOnResponse(response)
      return response
    }

    // 2. Email login through the verified primary address and credentials,
    // falling back to the legacy username lookup for one release.
    let dbUser = null
    try {
      dbUser = await resolveAdminLoginCandidate(identifier)
    } catch {
      // DB may not be configured; treated as no match
    }

    if (dbUser && (await verifyPassword(password, dbUser.password_hash))) {
      const identity = await getAdminIdentityByUsername(dbUser.username)
      const claims = {
        username: dbUser.username,
        role: dbUser.role,
        sv: identity.sessionVersion,
      }
      if (identity.sub) claims.sub = identity.sub
      if (dbUser.domain) claims.domain = dbUser.domain
      const token = await issueAdminToken(claims)
      const response = NextResponse.json({ token, username: dbUser.username })
      setCookieOnResponse(response)
      return response
    }

    return NextResponse.json({ error: 'Invalid credentials' }, { status: 401 })
  } catch (error) {
    console.error('Login error:', error)
    return NextResponse.json({ error: 'Login failed' }, { status: 500 })
  }
}
