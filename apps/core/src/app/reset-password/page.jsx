'use client'

import { useState } from 'react'
import Link from 'next/link'

export default function ResetPasswordPage() {
    const [password, setPassword] = useState('')
    const [confirmPassword, setConfirmPassword] = useState('')
    const [message, setMessage] = useState('')
    const [error, setError] = useState('')
    const [submitting, setSubmitting] = useState(false)
    const [done, setDone] = useState(false)

    async function handleSubmit(event) {
        event.preventDefault()
        setError('')
        setMessage('')

        const token = new URLSearchParams(window.location.search).get('token') || ''
        if (!token) {
            setError('This reset link is invalid or has expired.')
            return
        }
        if (password.length < 6) {
            setError('Password must be at least 6 characters')
            return
        }
        if (password !== confirmPassword) {
            setError('Passwords do not match')
            return
        }

        setSubmitting(true)
        try {
            const response = await fetch('/api/auth/password/reset', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token, password, confirmPassword }),
            })
            const data = await response.json().catch(() => ({}))
            if (!response.ok) {
                setError(data.error || 'Could not reset your password')
                return
            }
            setDone(true)
            setMessage('Your password has been reset. You can now sign in with the new password.')
            setPassword('')
            setConfirmPassword('')
        } catch (err) {
            setError(err.message || 'Could not reset your password')
        } finally {
            setSubmitting(false)
        }
    }

    return (
        <div className="min-h-screen flex items-center justify-center bg-white">
            <div className="border border-gray-300 p-8 w-full max-w-md">
                <div className="text-center mb-8">
                    <h1 className="text-2xl font-semibold text-gray-900 mb-2">Choose a new password</h1>
                    <p className="text-gray-600 text-sm">This link can be used once</p>
                </div>

                {done ? (
                    <div className="space-y-4">
                        <div className="border border-green-200 bg-green-50 text-green-800 px-3 py-2 text-sm">{message}</div>
                        <p className="text-center text-sm">
                            <Link href="/login" className="font-medium text-gray-900 underline">Go to sign in</Link>
                        </p>
                    </div>
                ) : (
                    <form onSubmit={handleSubmit} className="space-y-5">
                        <div>
                            <label htmlFor="reset-password" className="block text-sm font-medium text-gray-700 mb-1">
                                New password
                            </label>
                            <input
                                id="reset-password"
                                type="password"
                                value={password}
                                onChange={(event) => setPassword(event.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 text-gray-900 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-400"
                                placeholder="At least 6 characters"
                                autoComplete="new-password"
                                required
                            />
                        </div>
                        <div>
                            <label htmlFor="reset-confirm" className="block text-sm font-medium text-gray-700 mb-1">
                                Confirm password
                            </label>
                            <input
                                id="reset-confirm"
                                type="password"
                                value={confirmPassword}
                                onChange={(event) => setConfirmPassword(event.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 text-gray-900 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-400"
                                placeholder="Repeat your new password"
                                autoComplete="new-password"
                                required
                            />
                        </div>

                        {error && (
                            <div className="border border-gray-400 bg-white text-gray-900 px-3 py-2 text-sm">{error}</div>
                        )}

                        <button
                            type="submit"
                            disabled={submitting}
                            className="w-full bg-gray-900 text-white py-2 px-4 hover:bg-gray-800 focus:outline-none focus:ring-1 focus:ring-gray-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-medium"
                        >
                            {submitting ? 'Resetting…' : 'Reset password'}
                        </button>
                    </form>
                )}

                {!done && (
                    <div className="mt-6 text-center text-sm">
                        <Link href="/login" className="text-gray-700 underline">Back to sign in</Link>
                    </div>
                )}
            </div>
        </div>
    )
}
