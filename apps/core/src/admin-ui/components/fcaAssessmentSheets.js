// Standardised assessment sheets (WHODAS/CANS/FIM) attached to an FCA report.
//
// The builder links the latest draft an instrument already has, so a practitioner moving past the
// assessments step cannot leave an available assessment out of the report. A status of
// "not-completed" or "unavailable" is an explicit decision to leave the instrument out, so it is
// never overridden.

function draftTimestamp(draft) {
    const value = draft?.updatedAt || draft?.createdAt
    const parsed = value ? new Date(value).getTime() : 0
    return Number.isFinite(parsed) ? parsed : 0
}

function latestAssessmentDraftForStyle(drafts, summaryStyle) {
    let latest = null

    for (const draft of Array.isArray(drafts) ? drafts : []) {
        if (String(draft?.summaryStyle || '').trim() !== summaryStyle) continue
        if (!String(draft?.summaryText || '').trim()) continue
        if (!latest || draftTimestamp(draft) > draftTimestamp(latest)) latest = draft
    }

    return latest
}

/**
 * Adds a sheet for every instrument that has a draft but no sheet yet, and reports each one as
 * completed for the report. Returns `null` when there is nothing to add, so callers can leave the
 * form untouched.
 */
function autoLinkAssessmentSheets({ sheets, statuses, drafts, instruments, buildSheet }) {
    const current = (Array.isArray(sheets) ? sheets : []).filter(Boolean)
    const linked = new Set(
        current
            .filter((sheet) => String(sheet?.content || '').trim())
            .map((sheet) => sheet.instrument)
    )
    const nextStatuses = { ...(statuses || {}) }
    const additions = []

    for (const item of Array.isArray(instruments) ? instruments : []) {
        if (linked.has(item.instrument)) continue

        const status = String(nextStatuses[item.instrument] || '').trim()
        if (status === 'not-completed' || status === 'unavailable') continue

        const draft = latestAssessmentDraftForStyle(drafts, item.summaryStyle)
        if (!draft) continue

        const sheet = buildSheet?.(item, draft)
        if (!sheet) continue

        additions.push(sheet)
        nextStatuses[item.instrument] = 'completed'
    }

    if (additions.length === 0) return null

    const order = (Array.isArray(instruments) ? instruments : []).map((item) => item.instrument)
    const linkedSheets = [...current, ...additions]
        .sort((a, b) => order.indexOf(a.instrument) - order.indexOf(b.instrument))

    return { sheets: linkedSheets, statuses: nextStatuses }
}

export {
    autoLinkAssessmentSheets,
    draftTimestamp,
    latestAssessmentDraftForStyle,
}
