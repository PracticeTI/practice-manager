/** Link a contact to a patient. Repeating the same pair is a no-op. */
export async function linkContactToPatient(connection, { domain, contactId, patientId }) {
    if (!connection?.query) return
    await connection.query(
        `INSERT INTO contact_patients (domain, contact_id, patient_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (contact_id, patient_id) DO NOTHING`,
        [domain, contactId, patientId]
    )
}

/** Remove a single patient link, leaving any other links (and the contact) alone. */
export async function unlinkContactFromPatient(connection, { domain, contactId, patientId }) {
    if (!connection?.query) return
    await connection.query(
        'DELETE FROM contact_patients WHERE domain = $1 AND contact_id = $2 AND patient_id = $3',
        [domain, contactId, patientId]
    )
}

/** Drop every patient link a contact has — used when the contact itself goes. */
export async function deleteContactPatientLinks(connection, { domain, contactId }) {
    if (!connection?.query) return
    await connection.query(
        'DELETE FROM contact_patients WHERE domain = $1 AND contact_id = $2',
        [domain, contactId]
    )
}

/**
 * Make a contact's patient links exactly `patientIds`. The additions and
 * removals run as separate statements so a concurrent read never sees the
 * contact momentarily linked to nobody.
 */
export async function replaceContactPatients(connection, { domain, contactId, patientIds }) {
    if (!connection?.query) return

    const ids = Array.isArray(patientIds) ? patientIds : []

    await connection.query(
        `DELETE FROM contact_patients
          WHERE domain = $1 AND contact_id = $2 AND patient_id <> ALL($3::int[])`,
        [domain, contactId, ids]
    )

    if (ids.length === 0) return

    await connection.query(
        `INSERT INTO contact_patients (domain, contact_id, patient_id)
         SELECT $1, $2, pid FROM unnest($3::int[]) AS pid
         ON CONFLICT (contact_id, patient_id) DO NOTHING`,
        [domain, contactId, ids]
    )
}

/** How many patients a contact is linked to. */
export async function countContactPatientLinks(connection, contactId) {
    if (!connection?.query) return 0
    const result = await connection.query(
        'SELECT COUNT(*)::int AS total FROM contact_patients WHERE contact_id = $1',
        [contactId]
    )
    return result.rows?.[0]?.total || 0
}
