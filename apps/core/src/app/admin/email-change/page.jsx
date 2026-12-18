'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import AdminHeader from '@/admin-ui/components/AdminHeader'

export default function AdminEmailChangePage() {
    const [loading, setLoading] = useState(true)
    const [success, setSuccess] = useState(false)
    const [message, setMessage] = useState('')
    const [email, setEmail] = useState('')

    useEffect(() => {
        let cancelled = false

        async function run() {
            const params = new URLSearchParams(window.location.search)
            const action = params.get('action') === 'revert' ? 'revert' : 'verify'
            const token = params.get('token') || ''

            if (!token) {
                if (!cancelled) {
                    setMessage('This link is missing its token.')
                    setLoading(false)
                }
                return
            }

            try {
                const response = await fetch(`/api/auth/email/${action}`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token }),
                })
                const data = await response.json().catch(() => ({}))
                if (cancelled) return
                if (!response.ok) {
                    setMessage(data.error || 'This link is invalid or has expired.')
                    return
                }
                if (action === 'verify' && data.email && window.practiceManager?.updateAdminCredentials) {
                    await window.practiceManager
                        .updateAdminCredentials({ email: data.email })
                        .catch(() => {})
                }
                setSuccess(true)
                setEmail(data.email || '')
                setMessage(
                    action === 'revert'
                        ? 'The pending email change was cancelled. Your current address remains active.'
                        : 'Your new email address is verified and is now the primary address.'
                )
            } catch (error) {
                if (!cancelled) setMessage(error.message || 'Something went wrong.')
            } finally {
                if (!cancelled) setLoading(false)
            }
        }

        run()
        return () => { cancelled = true }
    }, [])

    return (
        <div className="min-h-screen bg-gray-50">
            <AdminHeader title="Email change" />
            <main className="max-w-2xl mx-auto px-4 py-16">
                <section className="bg-white border border-gray-200 rounded-lg shadow-sm p-6">
                    {loading ? (
                        <p className="text-sm text-gray-500">Checking your link…</p>
                    ) : (
                        <>
                            <h2 className="text-base font-semibold text-gray-900 mb-2">
                                {success ? 'Email change updated' : 'Email change link'}
                            </h2>
                            <p className={`text-sm ${success ? 'text-green-700' : 'text-red-600'}`}>
                                {message}
                            </p>
                            {success && email && (
                                <p className="mt-2 text-sm text-gray-600">
                                    Address: <span className="font-mono">{email}</span>
                                </p>
                            )}
                            <p className="mt-4 text-sm">
                                <Link href="/admin/profile" className="font-medium text-gray-900 underline">
                                    Back to your profile
                                </Link>
                            </p>
                        </>
                    )}
                </section>
            </main>
        </div>
    )
}
