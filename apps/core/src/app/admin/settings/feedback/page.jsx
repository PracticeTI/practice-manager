import AdminHeader from '@/admin-ui/components/AdminHeader'
import FeedbackLog from '@/admin-ui/components/FeedbackLog'
import SuperAdminOnly from '@/components/SuperAdminOnly'

// The list is fetched by the client from a superadmin-only API, and an internal
// view must never be served from a cache.
export const dynamic = 'force-dynamic'

export const metadata = {
    title: 'Feedback',
}

/**
 * Superadmin view of every domain's feedback.
 *
 * Implemented under `admin/settings/` alongside the other settings tools so it inherits
 * the settings chrome, and `/settings/feedback` re-exports it (see
 * `src/app/settings/feedback/page.jsx`), the same alias arrangement `/settings/system-state`
 * and `/settings/activities` use.
 *
 * The gate resolves the role in the browser (the admin session lives in localStorage, so
 * the server cannot see it) and provides the redirect/access-denied UX;
 * `/api/settings/feedback` is the actual boundary and refuses non-superadmins on its own.
 */
export default function FeedbackSettingsPage() {
    return (
        <div className="min-h-screen bg-gray-50">
            <AdminHeader title="Feedback" />
            <main className="mx-auto max-w-7xl px-4 py-8 sm:px-6 lg:px-8 space-y-6">
                <SuperAdminOnly
                    title="Feedback is superadmin-only"
                    description="Sign in with a superadmin account to see feedback submitted by every domain."
                >
                    <FeedbackLog
                        endpoint="/api/settings/feedback"
                        showDomainFilter
                        description="Feedback submitted by every domain."
                    />
                </SuperAdminOnly>
            </main>
        </div>
    )
}
