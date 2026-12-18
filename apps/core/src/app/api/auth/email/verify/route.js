import { NextResponse } from 'next/server'
import { verifyAdminEmailChange } from '@/lib/identityEmails.js'

async function handleToken(token) {
    if (!token || typeof token !== 'string') {
        return NextResponse.json({ error: 'This verification link is invalid or has expired.' }, { status: 400 })
    }

    try {
        const result = await verifyAdminEmailChange(token)
        if (result.error) {
            return NextResponse.json({ error: result.error }, { status: result.status || 400 })
        }
        return NextResponse.json({
            success: true,
            email: result.address,
            username: result.username,
        })
    } catch (error) {
        console.error('Verify admin email change error:', error)
        return NextResponse.json({ error: error.message }, { status: 500 })
    }
}

export async function GET(request) {
    const token = new URL(request.url).searchParams.get('token') || ''
    return handleToken(token)
}

export async function POST(request) {
    const body = await request.json().catch(() => ({}))
    return handleToken(body?.token)
}
