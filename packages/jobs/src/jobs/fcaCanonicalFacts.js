const MAX_CANDIDATES_PER_FACT = 8

const FACT_RULES = [
    { id: 'support-hours', label: 'Current support hours and schedule', critical: true, pattern: /\b(?:support|care|funded|hours?|hrs?)\b/i, value: /\b\d+(?:\.\d+)?\s*(?:-|–|to)\s*\d+(?:\.\d+)?\s*(?:hours?|hrs?)\b|\b\d+(?:\.\d+)?\s*(?:hours?|hrs?)\s+(?:per|a|each)\s+(?:day|week|night|shift)\b|\b\d+(?:\.\d+)?\s*(?:hours?|hrs?)\/(?:day|week|night)\b/ig },
    { id: 'hospital-status', label: 'Current hospital or rehabilitation status', critical: true, pattern: /\b(?:inpatient|hospital|admitted|admission|discharged|discharge|rehab|rehabilitation)\b/i },
    { id: 'feeding', label: 'Feeding assistance and access method', critical: true, pattern: /\b(?:feed|feeding|eat|eating|meals?)\b/i },
    { id: 'home-modifications', label: 'Home modifications and status', critical: true, pattern: /\b(?:home modif\w*|ramp|lift|pathway|gate remov\w*|bathroom modif\w*)\b/i },
    { id: 'communication', label: 'Communication and access method', critical: true, pattern: /\b(?:communication|verbal|speech|tablet|keyboard|typing|text-to-speech|aac)\b/i },
    { id: 'equipment', label: 'Equipment status', critical: true, pattern: /\b(?:wheelchair|commode|sara stedy|hoist|walker|standing frame|equipment|assistive technology|on trial|awaiting)\b/i },
    { id: 'transfers', label: 'Transfer method and assistance', critical: true, pattern: /\b(?:transfer|stand assist|hoist|sling)\b/i },
    { id: 'bed-positioning', label: 'Bed and positioning', critical: true, pattern: /\b(?:bed|mattress|positioning|night-time positioning)\b/i },
    { id: 'falls', label: 'Falls history and count', critical: true, pattern: /\b(?:fall|fell|falls)\b/i, value: /\b\d+\s+(?:fall|falls|falling)\b/ig },
    { id: 'primary-disability', label: 'Primary diagnosis or disability', critical: true, pattern: /\b(?:primary disability|diagnos(?:is|es)|condition)\b/i },
]

const SOURCE_PRIORITY = {
    'clinician-entered builder details': 100,
    'builder-edited-summary': 95,
    'clinical notes': 80,
    'consultation summaries': 70,
    'stored-transcript-structured-evidence+summary': 70,
    'attached documents': 60,
    'structured analysis findings': 50,
}

function safeObject(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

function normalizeLine(value) {
    return String(value || '').replace(/\s+/g, ' ').trim()
}

function parseEvidenceDate(text) {
    const source = String(text || '')
    const iso = source.match(/\b(20\d{2})-(0[1-9]|1[0-2])-([0-2]\d|3[01])\b/)
    if (iso) return Date.parse(`${iso[1]}-${iso[2]}-${iso[3]}T00:00:00Z`)

    const local = source.match(/\b([0-2]?\d|3[01])[/-]([0-1]?\d)[/-](20\d{2})\b/)
    if (local) return Date.UTC(Number(local[3]), Number(local[2]) - 1, Number(local[1]))

    const month = source.match(/\b([0-2]?\d|3[01])\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})\b/i)
    if (month) return Date.parse(`${month[2]} ${month[1]}, ${month[3]} UTC`)

    return null
}

function sourceOf(line) {
    const match = /^\[Evidence source:\s*([^\]]+)\]/i.exec(String(line || ''))
    return match?.[1]?.trim().toLowerCase() || ''
}

function valueTokens(rule, text) {
    if (!rule?.value) return normalizeLine(text).toLowerCase()
    return [...String(text).matchAll(rule.value)]
        .map((match) => normalizeLine(match[0]).toLowerCase())
        .join('|') || normalizeLine(text).toLowerCase()
}

function candidateFromLine(rule, line) {
    const text = normalizeLine(line)
    if (!rule.pattern.test(text)) return null

    const source = sourceOf(text)
    const content = text.replace(/^\[Evidence source:[^\]]+\]\s*/i, '')
    return {
        text: content,
        source: source || 'evidence',
        dateMs: parseEvidenceDate(content),
        priority: SOURCE_PRIORITY[source] || 10,
        valueKey: valueTokens(rule, content),
    }
}

function compareCandidates(a, b) {
    const aDate = Number.isFinite(a.dateMs) ? a.dateMs : -Infinity
    const bDate = Number.isFinite(b.dateMs) ? b.dateMs : -Infinity
    if (aDate !== bDate) return bDate - aDate
    return b.priority - a.priority
}

function builderFacts(builderFormData) {
    const form = safeObject(builderFormData)
    const facts = []
    const add = (id, value) => {
        const text = normalizeLine(value)
        if (!text) return
        facts.push({ id, text, source: 'clinician-entered builder details', dateMs: Date.now(), priority: 100, explicit: true })
    }

    add('support-hours', form.currentSupportSchedule)
    add('hospital-status', form.currentHospitalStatus)
    add('feeding', form.feedingAssistance)
    add('home-modifications', form.homeModificationStatus)
    add('communication', form.communicationStatus)
    add('equipment', form.equipmentStatus)
    add('transfers', form.transferAssistance)
    add('bed-positioning', form.bedAndPositioning)
    add('falls', form.fallsHistory)
    add('primary-disability', form.diagnosisSummary)
    return facts
}

export function buildFcaCanonicalFactSheet({ evidenceLines = [], builderFormData = null } = {}) {
    const explicit = builderFacts(builderFormData)
    const facts = []

    for (const rule of FACT_RULES) {
        const explicitCandidates = explicit
            .filter((fact) => fact.id === rule.id)
            .map((fact) => ({ ...fact, valueKey: valueTokens(rule, fact.text) }))
        const inferredCandidates = (Array.isArray(evidenceLines) ? evidenceLines : [])
            .map((line) => candidateFromLine(rule, line))
            .filter(Boolean)
            .slice(0, 120)
        const candidates = [...explicitCandidates, ...inferredCandidates]
            .sort(compareCandidates)
            .slice(0, MAX_CANDIDATES_PER_FACT)
        const canonical = candidates[0]
        if (!canonical) continue

        const conflicts = candidates
            .slice(1)
            .filter((candidate) => candidate.valueKey !== canonical.valueKey)
            .filter((candidate, index, all) => all.findIndex((item) => item.valueKey === candidate.valueKey) === index)

        facts.push({
            id: rule.id,
            label: rule.label,
            critical: rule.critical,
            value: canonical.text,
            source: canonical.source,
            dateMs: Number.isFinite(canonical.dateMs) ? canonical.dateMs : null,
            explicit: canonical.explicit === true,
            conflicts: conflicts.map((candidate) => ({
                value: candidate.text,
                source: candidate.source,
                dateMs: Number.isFinite(candidate.dateMs) ? candidate.dateMs : null,
            })),
        })
    }

    const requests = Array.isArray(safeObject(builderFormData).fundingRequests)
        ? safeObject(builderFormData).fundingRequests
        : []
    const normalizedRequests = requests
        .map((request) => ({
            support: normalizeLine(request?.support),
            current: normalizeLine(request?.currentSchedule),
            requested: normalizeLine(request?.requestedSchedule),
            rationale: normalizeLine(request?.rationale),
        }))
        .filter((request) => request.support && request.requested)
    if (normalizedRequests.length > 0) {
        facts.push({
            id: 'funding-request',
            label: 'Explicit funding request',
            critical: true,
            value: normalizedRequests.map((request) => [
                request.support,
                request.current ? `current: ${request.current}` : '',
                `requested: ${request.requested}`,
                request.rationale ? `rationale: ${request.rationale}` : '',
            ].filter(Boolean).join('; ')).join(' | '),
            source: 'clinician-entered builder details',
            dateMs: null,
            explicit: true,
            conflicts: [],
        })
    }

    const assessmentStatuses = safeObject(safeObject(builderFormData).assessmentStatuses)
    for (const [instrument, status] of Object.entries(assessmentStatuses)) {
        const normalizedStatus = normalizeLine(status)
        if (!normalizedStatus) continue
        facts.push({
            id: `assessment-status-${String(instrument).toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
            label: `${instrument} status`,
            critical: false,
            value: normalizedStatus === 'completed'
                ? 'Completed; use the linked score sheet and quote its exact results.'
                : normalizedStatus === 'unavailable'
                    ? 'Completed elsewhere or score sheet unavailable; do not claim it was not completed.'
                    : 'Not completed for this report.',
            source: 'clinician-entered builder details',
            dateMs: null,
            explicit: true,
            conflicts: [],
        })
    }

    return facts
}

export function formatFcaCanonicalFactSheet(facts) {
    const lines = (Array.isArray(facts) ? facts : []).map((fact) => {
        const conflict = Array.isArray(fact.conflicts) && fact.conflicts.length > 0
            ? ` Conflicts retained for review: ${fact.conflicts.map((item) => item.value).join(' || ')}.`
            : ''
        return `[Canonical fact: ${fact.id}] ${fact.label}: ${fact.value}${conflict}`
    })
    return lines.join('\n')
}

function uniqueNumericValues(text, pattern) {
    return [...new Set([...String(text || '').matchAll(pattern)].map((match) => normalizeLine(match[0]).toLowerCase()))]
}

const FACT_STATE_MARKERS = {
    'hospital-status': [
        ['inpatient', /\binpatient\b|\badmitted\b|\bawaiting (?:rehab|discharge)\b/i],
        ['discharged-home', /\bdischarg(?:ed|e)\b|\breturned home\b/i],
        ['rehabilitation', /\brehab(?:ilitation)?\b/i],
    ],
    feeding: [
        ['independent', /\bself[- ]feed\w*\b|\bno (?:need|requirement) for feeding assistance\b|\bindependent(?:ly)? (?:with )?meals?\b/i],
        ['requires-assistance', /\bfeeding assistance\b|\b(?:needs|requires) (?:help|assistance) (?:to|with) (?:eat|feed)|\bdependent for feeding\b/i],
    ],
    communication: [
        ['no-limitation', /\bno (?:documented )?(?:communication )?limitation\b/i],
        ['access-limitation', /\bfine motor (?:difficulty|impairment)\b|\btablet\b|\bkeyboard\b|\btyping\b|\btext-to-speech\b/i],
    ],
    'home-modifications': [
        ['none-identified', /\bno (?:specific )?(?:home )?modification\w* (?:has been |were |was )?identified\b|\bno home modifications?\b/i],
        ['modification-identified', /\bramp\b|\blift\b|\bpathway\b|\bgate remov\w*\b|\bbathroom modif\w*/i],
    ],
    equipment: [
        ['in-use', /\b(?:sara stedy|wheelchair|commode|hoist|walker|standing frame)\b[^.!?]{0,80}\bin use\b|\buses? (?:a |an |the )?(?:sara stedy|wheelchair|commode|hoist|walker|standing frame)\b/i],
        ['awaiting', /\bawaiting\b|\bordered\b|\bapproved\b/i],
        ['trial', /\bon trial\b|\btriall?(?:ed|ing)\b/i],
    ],
    transfers: [
        ['maximum-assist', /\bmaximum assist(?:ance)?\b|\bmax assist(?:ance)?\b|\b2[- ]person assist\b/i],
        ['minimum-assist', /\bminimum assist(?:ance)?\b|\bmin assist(?:ance)?\b|\bstandby assist\b|\bone[- ]person assist\b/i],
        ['independent', /\bindependent(?:ly)? transfers?\b|\bno (?:physical )?assist(?:ance)?\b/i],
    ],
}

function stateMarkers(text, factId) {
    const source = String(text || '')
    return (FACT_STATE_MARKERS[factId] || [])
        .filter(([, pattern]) => pattern.test(source))
        .map(([key]) => key)
}

export function runFcaCanonicalFactQa({ markdown, facts }) {
    const findings = []
    const source = String(markdown || '')

    for (const fact of Array.isArray(facts) ? facts : []) {
        if (!fact?.critical || !fact.value) continue
        const alternatives = Array.isArray(fact.conflicts) ? fact.conflicts.map((item) => item.value).filter(Boolean) : []
        if (alternatives.length === 0) continue

        if (fact.id === 'support-hours' || fact.id === 'funding-request' || fact.id === 'falls') {
            const pattern = fact.id === 'falls'
                ? /\b\d+\s+(?:fall|falls)\b/ig
                : /\b\d+(?:\.\d+)?\s*(?:hours?|hrs?)(?:\s*(?:\/|per|a|each)\s*(?:day|week|night|shift))?\b/ig
            const canonicalValues = uniqueNumericValues(fact.value, pattern)
            const conflictingValues = alternatives.flatMap((value) => uniqueNumericValues(value, pattern))
            const outputValues = uniqueNumericValues(source, pattern)
            const contradiction = outputValues.find((value) => conflictingValues.includes(value) && !canonicalValues.includes(value))
            if (contradiction) {
                findings.push({
                    severity: 'high',
                    code: 'canonical-fact-conflict',
                    factId: fact.id,
                    message: `Report output uses a conflicting ${fact.label.toLowerCase()} value: ${contradiction}.`,
                })
            }
            continue
        }

        const canonicalStates = new Set(stateMarkers(fact.value, fact.id))
        const conflictingStates = new Set(alternatives.flatMap((value) => stateMarkers(value, fact.id)))
        const outputStates = new Set(stateMarkers(source, fact.id))
        const contradiction = [...outputStates].find(
            (state) => conflictingStates.has(state) && !canonicalStates.has(state)
        )
        if (contradiction) {
            findings.push({
                severity: 'high',
                code: 'canonical-fact-conflict',
                factId: fact.id,
                message: `Report output uses the conflicting state "${contradiction}" for ${fact.label.toLowerCase()}.`,
            })
        }
    }

    return findings
}
