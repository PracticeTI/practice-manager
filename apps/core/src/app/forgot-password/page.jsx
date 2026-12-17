'use client'

import { useState } from 'react'
import Link from 'next/link'

export default function ForgotPasswordPage() {
    const [email, setEmail] = useState('')
    const [message, setMessage] = useState('')
    const [error, setError] = useState('')
    const [submitting, setSubmitting] = useState(false)

    async function handleSubmit(event) {
        event.preventDefault()
        setMessage('')
        setError('')
        setSubmitting(true)

        try {
            const response = await fetch('/api/auth/password/forgot', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: email.trim() }),
            })
            const data = await response.json().catch(() => ({}))
            if (!response.ok) {
                setError(data.error || 'Could not send the reset email')
                return
            }
            setMessage(data.message || 'If that address matches an account, a reset link has been sent.')
        } catch (err) {
            setError(err.message || 'Could not send the reset email')
        } finally {
            setSubmitting(false)
        }
    }

    return (
        <div className="min-h-screen flex items-center justify-center bg-white">
            <div className="border border-gray-300 p-8 w-full max-w-md">
                <div className="text-center mb-8">
                    <h1 className="text-2xl font-semibold text-gray-900 mb-2">Reset your password</h1>
                    <p className="text-gray-600 text-sm">We will email a reset link to your verified address</p>
                </div>

                <form onSubmit={handleSubmit} className="space-y-5">
                    <div>
                        <label htmlFor="forgot-email" className="block text-sm font-medium text-gray-700 mb-1">
                            Email address
                        </label>
                        <input
                            id="forgot-email"
                            type="email"
                            value={email}
                            onChange={(event) => setEmail(event.target.value)}
                            className="w-full px-3 py-2 border border-gray-300 text-gray-900 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-400"
                            placeholder="Enter your email address"
                            autoComplete="email"
                            required
                        />
                    </div>

                    {message && (
                        <div className="border border-gray-300 bg-gray-50 text-gray-800 px-3 py-2 text-sm">{message}</div>
                    )}
                    {error && (
                        <div className="border border-gray-400 bg-white text-gray-900 px-3 py-2 text-sm">{error}</div>
                    )}

                    <button
                        type="submit"
                        disabled={submitting}
                        className="w-full bg-gray-900 text-white py-2 px-4 hover:bg-gray-800 focus:outline-none focus:ring-1 focus:ring-gray-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-medium"
                    >
                        {submitting ? 'Sending…' : 'Send reset link'}
                    </button>
                </form>

                <div className="mt-6 text-center text-sm">
                    <Link href="/login" className="text-gray-700 underline">Back to sign in</Link>
                </div>
            </div>
        </div>
    )
}
