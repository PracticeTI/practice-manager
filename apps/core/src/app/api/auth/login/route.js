import { NextResponse } from 'next/server'
import { SignJWT } from 'jose'
import { verifyPassword } from '@/lib/adminUsers.js'
import {
  checkLoginRateLimits,
  normalizeLoginIdentifier,
  resolveAdminLoginCandidate,
} from '@/lib/adminLogin.js'
import { clientIp } from '@/lib/rateLimits.js'

const JWT_SECRET = new TextEncoder().encode(
  process.env.JWT_SECRET || 'your-secret-key-change-in-production'
)

async function issueToken(claims) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('24h')
    .sign(JWT_SECRET)
}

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

    // 1. Check superadmin env-var credentials first
    const adminUsername = process.env.ADMIN_USERNAME
    const adminPassword = process.env.ADMIN_PASSWORD

    if (
      adminUsername &&
      adminPassword &&
      identifier === normalizeLoginIdentifier(adminUsername) &&
      password === adminPassword
    ) {
      const token = await issueToken({ username: adminUsername, role: 'superadmin' })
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
      const claims = { username: dbUser.username, role: dbUser.role }
      if (dbUser.domain) claims.domain = dbUser.domain
      const token = await issueToken(claims)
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
