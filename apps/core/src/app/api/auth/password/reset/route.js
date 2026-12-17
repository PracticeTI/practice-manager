import { NextResponse } from 'next/server'
import { resetPasswordWithToken } from '@/lib/adminPasswords.js'

export async function POST(request) {
    try {
        const body = await request.json().catch(() => ({}))
        const result = await resetPasswordWithToken({
            token: body?.token,
            password: body?.password,
            confirmPassword: body?.confirmPassword,
        })
        if (result.error) {
            return NextResponse.json({ error: result.error }, { status: result.status || 400 })
        }
        return NextResponse.json({ success: true })
    } catch (error) {
        console.error('Reset password error:', error)
        return NextResponse.json({ error: 'Failed to reset password' }, { status: 500 })
    }
}
