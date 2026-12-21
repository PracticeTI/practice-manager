/**
 * Planning helpers for the `admin_users` -> identity-model backfill.
 *
 * Kept dependency-free so the dry-run report and duplicate-address rules can be
 * unit tested without a database.
 */

/**
 * Normalise an admin_users email into the address stored on `user_emails`.
 * Matches the case-insensitive uniqueness rule (`lower(address)`) and the
 * lowercasing `normalizeAdminUserProfile` applies on write.
 */
export function normalizeBackfillEmail(value) {
    if (typeof value !== 'string') return null
    const email = value.trim().toLowerCase()
    return email || null
}

function toAdminId(value) {
    const id = Number(value)
    if (!Number.isInteger(id)) {
        throw new Error(`Invalid admin_users.id: ${value}`)
    }
    return id
}

function sortAdmins(adminRows) {
    return [...adminRows].sort((a, b) => toAdminId(a.id) - toAdminId(b.id))
}

/**
 * Build the backfill plan from the current `admin_users` rows.
 *
 * Every admin gets an identity entry. Unique addresses are verified primaries; a
 * duplicate address yields one verified primary (lowest `admin_users.id`, unless
 * `verifiedAdminIds` picks another member of that group) and leaves the others
 * as unverified, non-primary claims. Rows without an address are reported and
 * still get a user and credential.
 *
 * @param {Array<{ id: number, username: string, password_hash?: string|null, role?: string, domain?: string|null, email?: string|null, timezone?: string|null, created_at?: string|Date|null }>} adminRows
 * @param {{ verifiedAdminIds?: Iterable<number|string> }} [options]
 */
export function analyzeAdminBackfill(adminRows, options = {}) {
    if (!Array.isArray(adminRows)) {
        throw new Error('adminRows must be an array')
    }

    const admins = sortAdmins(adminRows)
    const decisions = new Set([...(options.verifiedAdminIds || [])].map(toAdminId))
    const adminsById = new Map(admins.map((admin) => [toAdminId(admin.id), admin]))

    for (const id of decisions) {
        if (!adminsById.has(id)) {
            throw new Error(`--verify-admin ${id} does not match any admin_users row`)
        }
    }

    const byAddress = new Map()
    const noAddress = []

    for (const admin of admins) {
        const address = normalizeBackfillEmail(admin.email)
        if (!address) {
            noAddress.push({ id: toAdminId(admin.id), username: admin.username })
            continue
        }
        if (!byAddress.has(address)) byAddress.set(address, [])
        byAddress.get(address).push(admin)
    }

    const verifiedByAdminId = new Map()
    const duplicateGroups = []

    for (const [address, members] of byAddress) {
        if (members.length === 1) {
            const id = toAdminId(members[0].id)
            if (decisions.has(id)) {
                throw new Error(`--verify-admin ${id} is not part of a duplicate email group`)
            }
            verifiedByAdminId.set(id, true)
            continue
        }

        const explicit = members.filter((member) => decisions.has(toAdminId(member.id)))
        if (explicit.length > 1) {
            throw new Error(
                `Multiple --verify-admin values for duplicate address ${address}: ` +
                explicit.map((member) => member.id).join(', ')
            )
        }
        const winner = explicit[0] || members[0]
        const winnerId = toAdminId(winner.id)

        duplicateGroups.push({
            address,
            winnerId,
            members: members.map((member) => ({
                id: toAdminId(member.id),
                username: member.username,
                verified: toAdminId(member.id) === winnerId,
            })),
        })

        for (const member of members) {
            verifiedByAdminId.set(toAdminId(member.id), toAdminId(member.id) === winnerId)
        }
    }

    const entries = admins.map((admin) => {
        const id = toAdminId(admin.id)
        const address = normalizeBackfillEmail(admin.email)
        const verified = address ? verifiedByAdminId.get(id) === true : false

        return {
            legacyAdminId: id,
            username: admin.username,
            displayName: admin.username,
            role: admin.role ?? null,
            domain: admin.domain ?? null,
            timezone: admin.timezone ?? null,
            createdAt: admin.created_at ?? null,
            passwordHash: admin.password_hash ?? null,
            email: address
                ? {
                    address,
                    isPrimary: verified,
                    verified,
                }
                : null,
        }
    })

    return {
        total: admins.length,
        entries,
        noAddress,
        duplicateGroups,
    }
}

function describeMember(member) {
    return `admin_users.id=${member.id} (${member.username}) ${member.verified ? 'verified primary' : 'unverified'}`
}

export function buildBackfillReport(analysis, counts, { apply = false } = {}) {
    const verifiedEmails = analysis.entries.filter((entry) => entry.email?.verified).length
    const unverifiedEmails = analysis.entries.filter((entry) => entry.email && !entry.email.verified).length
    const lines = [
        `admin_users rows: ${analysis.total}`,
        `  with verified email: ${verifiedEmails}`,
        `  with unverified duplicate email: ${unverifiedEmails}`,
        `  with no email address: ${analysis.noAddress.length}`,
        `  duplicate email groups: ${analysis.duplicateGroups.length}`,
    ]

    for (const row of analysis.noAddress) {
        lines.push(`  no address: admin_users.id=${row.id} (${row.username}) - user and credential only`)
    }
    for (const group of analysis.duplicateGroups) {
        lines.push(`  duplicate ${group.address}: ${group.members.map(describeMember).join('; ')}`)
    }

    lines.push(
        `users: ${counts.usersCreated} created, ${counts.usersUpdated} updated, ${counts.usersUnchanged} unchanged`,
        `user_credentials: ${counts.credentialsCreated} created, ${counts.credentialsUpdated} updated, ${counts.credentialsUnchanged} unchanged`,
        `user_emails: ${counts.emailsCreated} created, ${counts.emailsUpdated} updated, ${counts.emailsUnchanged} unchanged, ${counts.emailsMissing} without an address`,
        apply
            ? 'Committed admin identity backfill.'
            : 'Dry run complete; re-run with --apply to commit. No changes were applied.'
    )

    return lines.join('\n')
}
