/**
 * Card definitions for the Tools dashboard (`/admin/tools`).
 *
 * The Tools page is a deliberately separate surface from /admin. The Recycling,
 * Funders, Content and Activities cards live here rather than on the main
 * dashboard, and `/admin/tools/page.jsx` renders them in their own card style so
 * they are not mistaken for the main Admin dashboard cards.
 *
 * The card *shapes* live here (keys, titles, hrefs, row mapping) while the
 * React bits — icons and the card chrome — stay in the page. That keeps this
 * module pure so it can be unit tested without a browser or JSX runtime.
 *
 * The destination cards retain their alphabetical order. Setup and import/export
 * are utility cards appended after them.
 */

/**
 * The destinations the Tools page collects, as the Admin dashboard's Tools
 * card presents them.
 *
 * The card shortcuts straight to these end pages rather than to `/admin/tools`.
 */
export const TOOLS_DASHBOARD_SHORTCUTS = [
    { key: 'content', href: '/admin/content', primary: 'Content', secondary: 'Manage website content' },
    { key: 'funders', href: '/admin/funders', primary: 'Funders', secondary: 'Funding bodies and their documentation' },
    { key: 'recycling', href: '/admin/recycling', primary: 'Recycling', secondary: 'Review items pending delete' },
    { key: 'activities', href: '/admin/activities', primary: 'Activities', secondary: 'Who changed what, and when' },
    { key: 'import-export', href: '/admin/tools/import-export', primary: 'Import / Export', secondary: 'Move practice data in and out' },
]

/**
 * Build the Tools page cards from the data the page has loaded.
 *
 * Every card is returned (with its `enabled` flag) so the caller can show or
 * hide it; the page renders the enabled ones in order. Recycling is the only
 * card still gated by a domain flag — the other three are always available.
 *
 */
export function buildAdminToolsCards({
    recyclingEnabled = false,
    desktopEnabled = false,
    currentVersion = '',
    desktopVersion = '',
    updateActionLabel = 'Check',
    updateDescription = '',
} = {}) {
    const resolvedCurrentVersion = String(currentVersion || desktopVersion || '').trim()
    const resolvedUpdateDescription = String(updateDescription || '').trim()
    const updateCardDescription = resolvedUpdateDescription
        ? (resolvedCurrentVersion
            ? `Current version ${resolvedCurrentVersion}. ${resolvedUpdateDescription}`
            : resolvedUpdateDescription)
        : (resolvedCurrentVersion
            ? `Current version ${resolvedCurrentVersion}. Check for app and database migrations.`
            : 'Check for desktop app updates and database migrations.')

    const cardsByKey = {
        content: {
            key: 'content',
            enabled: true,
            title: 'Content',
            description: 'Manage website content',
            actionLabel: 'Open',
            actionHref: '/admin/content',
        },
        funders: {
            key: 'funders',
            enabled: true,
            title: 'Funders',
            description: 'Funding bodies and their documentation',
            actionLabel: 'Open',
            actionHref: '/admin/funders',
        },
        recycling: {
            key: 'recycling',
            enabled: recyclingEnabled === true,
            title: 'Recycling',
            description: 'Review items pending delete',
            actionLabel: 'Open',
            actionHref: '/admin/recycling',
        },
        activities: {
            key: 'activities',
            enabled: true,
            title: 'Activities',
            description: 'Who changed what, and when',
            actionLabel: 'Open',
            actionHref: '/admin/activities',
        },
        'import-export': {
            key: 'import-export',
            enabled: true,
            title: 'Import / Export',
            description: 'Move practice data in and out',
            actionHref: '/admin/tools/import-export',
            actionLabel: 'Open',
            actionDisabled: false,
        },
        setup: {
            key: 'setup',
            enabled: true,
            title: 'Setup',
            description: 'Configure database and AI provider',
            actionHref: null,
            action: 'openSetup',
            actionLabel: 'Open',
        },
        update: {
            key: 'update',
            enabled: desktopEnabled === true,
            title: 'Update',
            description: updateCardDescription,
            actionHref: null,
            action: 'openUpdate',
            actionLabel: updateActionLabel,
        },
    }

    const destinationCards = ['activities', 'content', 'funders', 'recycling']
        .map((key) => cardsByKey[key])
    return [
        ...destinationCards,
        cardsByKey['import-export'],
        cardsByKey.setup,
        cardsByKey.update,
    ]
}
