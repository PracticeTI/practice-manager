// The `patients` table is owned by the domain settings flow, so consumers that
// only want to *read* alongside it (for example the Contacts list showing which
// patients a contact is linked to) need to know whether it exists before joining.
// `to_regclass` resolves the name through the current search_path and returns
// NULL when the table has never been created, which keeps a domain that has no
// patients from failing a query that would otherwise work.
export async function patientsTableExists(connection) {
    if (!connection?.query) return false

    const result = await connection.query("SELECT to_regclass('patients') AS reg")
    return Boolean(result.rows?.[0]?.reg)
}

// Guards the optional contact->patient links: a contact may only be linked to
// patients that exist in the same domain, so a stale id or a cross-domain value is
// rejected instead of silently attaching to someone else's record. A missing
// patients table reads as "no match" rather than an error.
export async function patientsBelongToDomain(connection, patientIds, domain) {
    const ids = (Array.isArray(patientIds) ? patientIds : [])
        .map((value) => Number.parseInt(String(value || ''), 10))
        .filter((id) => Number.isFinite(id) && id > 0)

    if (ids.length === 0) return true
    if (!connection?.query || !domain) return false
    if (!(await patientsTableExists(connection))) return false

    const unique = Array.from(new Set(ids))
    const result = await connection.query(
        'SELECT COUNT(*)::int AS total FROM patients WHERE domain = $1 AND id = ANY($2::int[])',
        [domain, unique]
    )
    return (result.rows?.[0]?.total || 0) === unique.length
}
