'use client'

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { getAdminSetupStatus, getOrCreateAdminTokenForLocalhost, persistAdminSession } from '@/lib/clientAdminAuth'

export default function LoginPage() {
    const [identifier, setIdentifier] = useState('')
    const [password, setPassword] = useState('')
    const [confirmPassword, setConfirmPassword] = useState('')
    const [error, setError] = useState('')
    const [loading, setLoading] = useState(false)
    const [credentialsConfigured, setCredentialsConfigured] = useState(null)
    const [isLocalhost, setIsLocalhost] = useState(false)
    const [isProduction, setIsProduction] = useState(false)
    const [setupMode, setSetupMode] = useState(false)
    const [checkingAuth, setCheckingAuth] = useState(true)
    const router = useRouter()

    async function checkSetupStatus() {
        try {
            const data = await getAdminSetupStatus({ forceRefresh: true })
            if (!data) {
                return null
            }

            setCredentialsConfigured(data.configured)
            setIsLocalhost(data.isLocalhost)
            setIsProduction(data.isProduction || data.isVercel)

            if (!data.configured && data.isLocalhost) {
                setSetupMode(true)
            }

            setCheckingAuth(false)
            return data
        } catch (err) {
            console.error('Failed to check setup status:', err)
            return null
        }
    }

    useEffect(() => {
        let cancelled = false

        async function bootstrapAuth() {
            const token = await getOrCreateAdminTokenForLocalhost()
            if (cancelled) {
                return
            }

            if (token) {
                router.replace('/admin')
                return
            }

            const setupStatus = await checkSetupStatus()
            if (!cancelled && !setupStatus) {
                setCheckingAuth(false)
            }
        }

        bootstrapAuth()

        return () => {
            cancelled = true
        }
    }, [router])

    const handleSetupSubmit = async (e) => {
        e.preventDefault()
        setError('')

        if (!identifier || !password) {
            setError('Email and password are required')
            return
        }

        if (password !== confirmPassword) {
            setError('Passwords do not match')
            return
        }

        setLoading(true)

        try {
            const response = await fetch('/api/auth/setup', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ email: identifier, password }),
            })

            const data = await response.json()

            if (response.ok && data.success) {
                setError('')
                setCredentialsConfigured(true)
                setSetupMode(false)
                setPassword('')
                setConfirmPassword('')
            } else if (data.isProduction) {
                setError(data.message)
            } else {
                setError(data.error || 'Setup failed')
            }
        } catch (err) {
            setError('An error occurred. Please try again.')
        } finally {
            setLoading(false)
        }
    }

    const handleLoginSubmit = async (e) => {
        e.preventDefault()
        setError('')
        if (!identifier || !password) {
            setError('Email and password are required')
            return
        }
        setLoading(true)

        try {
            const response = await fetch('/api/auth/login', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify({ email: identifier, password }),
            })

            const data = await response.json()

            if (response.ok) {
                persistAdminSession(data.token, data.username || identifier)
                router.replace('/admin')
            } else {
                setError(data.error || 'Login failed')
            }
        } catch (err) {
            setError('An error occurred. Please try again.')
        } finally {
            setLoading(false)
        }
    }

    if (checkingAuth) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-white">
                <div className="text-gray-600 text-sm">Checking session...</div>
            </div>
        )
    }

    if (setupMode && isLocalhost) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-white">
                <div className="border border-gray-300 p-8 w-full max-w-md">
                    <div className="text-center mb-8">
                        <h1 className="text-2xl font-semibold text-gray-900 mb-2">Superadmin Setup Required</h1>
                        <p className="text-gray-600 text-sm">Create the real superadmin account to get started</p>
                    </div>

                    <form onSubmit={handleSetupSubmit} className="space-y-5">
                        <div>
                            <label htmlFor="setup-email" className="block text-sm font-medium text-gray-700 mb-1">
                                Email address
                            </label>
                            <input
                                id="setup-email"
                                type="email"
                                value={identifier}
                                onChange={(e) => setIdentifier(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 text-gray-900 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-400"
                                placeholder="you@example.com"
                                autoComplete="email"
                                required
                            />
                        </div>

                        <div>
                            <label htmlFor="setup-password" className="block text-sm font-medium text-gray-700 mb-1">
                                Password
                            </label>
                            <input
                                id="setup-password"
                                type="password"
                                value={password}
                                onChange={(e) => setPassword(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 text-gray-900 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-400"
                                placeholder="Choose a password (min 6 chars)"
                                required
                            />
                        </div>

                        <div>
                            <label htmlFor="setup-confirm-password" className="block text-sm font-medium text-gray-700 mb-1">
                                Confirm Password
                            </label>
                            <input
                                id="setup-confirm-password"
                                type="password"
                                value={confirmPassword}
                                onChange={(e) => setConfirmPassword(e.target.value)}
                                className="w-full px-3 py-2 border border-gray-300 text-gray-900 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-400"
                                placeholder="Confirm your password"
                                required
                            />
                        </div>

                        {error && (
                            <div className="border border-gray-400 bg-white text-gray-900 px-3 py-2 text-sm">
                                {error}
                            </div>
                        )}

                        <button
                            type="submit"
                            disabled={loading}
                            className="w-full bg-gray-900 text-white py-2 px-4 hover:bg-gray-800 focus:outline-none focus:ring-1 focus:ring-gray-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-medium"
                        >
                            {loading ? 'Setting up...' : 'Create Admin Account'}
                        </button>
                    </form>

                    <div className="mt-6 p-4 bg-gray-50 border border-gray-300">
                        <p className="text-xs text-gray-600">
                            <strong>Note:</strong> This creates a real identity account with a verified email address. You can sign in with that email and password immediately.
                        </p>
                    </div>
                </div>
            </div>
        )
    }

    if (credentialsConfigured === false && isProduction) {
        return (
            <div className="min-h-screen flex items-center justify-center bg-white">
                <div className="border border-gray-300 p-8 w-full max-w-2xl">
                    <div className="text-center mb-8">
                        <h1 className="text-2xl font-semibold text-gray-900 mb-2">Superadmin Setup Required</h1>
                        <p className="text-gray-600 text-sm">Seed the real superadmin account and set its password from an invite link</p>
                    </div>

                    <div className="border border-gray-300 p-4">
                        <h2 className="font-semibold text-gray-900 mb-3">Seed a superadmin</h2>
                        <ol className="list-decimal list-inside space-y-2 text-sm text-gray-700">
                            <li>Run <code className="bg-gray-100 px-1">npm run seed:superadmin --workspace @practice-manager/core -- --email you@example.com --apply</code></li>
                            <li>Open the single-use invite link mailed to that address and choose a password.</li>
                            <li>Sign in with the email address and password.</li>
                        </ol>
                    </div>

                    <div className="mt-6 p-4 bg-gray-50 border border-gray-300">
                        <p className="text-xs text-gray-600">
                            <strong>Emergency access:</strong> <code className="bg-gray-100 px-1">ADMIN_USERNAME</code> and
                            {' '}<code className="bg-gray-100 px-1">ADMIN_PASSWORD</code> are honoured only when both are explicitly set in the server environment.
                        </p>
                    </div>
                </div>
            </div>
        )
    }

    return (
        <div className="min-h-screen flex items-center justify-center bg-white">
            <div className="border border-gray-300 p-8 w-full max-w-md">
                <div className="text-center mb-8">
                    <h1 className="text-2xl font-semibold text-gray-900 mb-2">Admin Portal</h1>
                    <p className="text-gray-600 text-sm">Sign in to manage your content</p>
                </div>

                <form onSubmit={handleLoginSubmit} className="space-y-5">
                    <div>
                        <label htmlFor="email" className="block text-sm font-medium text-gray-700 mb-1">
                            Email address
                        </label>
                        <input
                            id="email"
                            type="text"
                            value={identifier}
                            onChange={(e) => setIdentifier(e.target.value)}
                            className="w-full px-3 py-2 border border-gray-300 text-gray-900 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-400"
                            placeholder="Enter your email address"
                            autoComplete="username"
                            required
                        />
                        <p className="mt-1 text-xs text-gray-500">Existing usernames still work during the transition.</p>
                    </div>

                    <div>
                        <label htmlFor="password" className="block text-sm font-medium text-gray-700 mb-1">
                            Password
                        </label>
                        <input
                            id="password"
                            type="password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            className="w-full px-3 py-2 border border-gray-300 text-gray-900 focus:outline-none focus:border-gray-400 focus:ring-1 focus:ring-gray-400"
                            placeholder="Enter your password"
                            required
                        />
                    </div>

                    {error && (
                        <div className="border border-gray-400 bg-white text-gray-900 px-3 py-2 text-sm">
                            {error}
                        </div>
                    )}

                    <button
                        type="submit"
                        disabled={loading}
                        className="w-full bg-gray-900 text-white py-2 px-4 hover:bg-gray-800 focus:outline-none focus:ring-1 focus:ring-gray-900 disabled:opacity-50 disabled:cursor-not-allowed transition-colors text-sm font-medium"
                    >
                        {loading ? 'Signing in...' : 'Sign In'}
                    </button>
                </form>

                <div className="mt-6 text-center text-sm text-gray-600">
                    <Link href="/forgot-password" className="text-gray-700 underline">
                        Forgot password?
                    </Link>
                </div>
            </div>
        </div>
    )
}