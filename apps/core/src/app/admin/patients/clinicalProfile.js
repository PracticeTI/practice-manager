const MAX_PROFILE_LABEL_LENGTH = 120
const MAX_PROFILE_VALUE_LENGTH = 4000

function cleanText(value, maxLength) {
    return String(value ?? '').trim().slice(0, maxLength)
}

export function resolveFundingReferenceLabel(fundingSource) {
    const normalized = String(fundingSource || '').trim().toLowerCase()

    if (normalized === 'ndis') return 'Participant number'
    if (normalized === 'tac') return 'TAC claim number'
    if (normalized === 'workcover') return 'WorkCover reference number'
    if (normalized === 'dva') return 'DVA file number'
    if (normalized.includes('aged care') || normalized.includes('hcp')) return 'Care recipient number'
    return 'Reference number'
}

export function resolveObjectiveTypeLabel(fundingSource) {
    const normalized = String(fundingSource || '').trim().toLowerCase()
    return normalized === 'ndis' ? 'NDIS objective' : 'Goal'
}

export function normalizeClinicalProfile(entries) {
    if (!Array.isArray(entries)) return []

    return entries
        .filter((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))
        .map((entry, index) => ({
            id: cleanText(entry.id, 120) || `clinical-${index + 1}`,
            label: cleanText(entry.label, MAX_PROFILE_LABEL_LENGTH),
            value: cleanText(entry.value, MAX_PROFILE_VALUE_LENGTH),
            source: cleanText(entry.source, 120),
        }))
        .filter((entry) => entry.label || entry.value)
}

function splitGoals(value) {
    return String(value ?? '')
        .split(/\r?\n|;\s+/)
        .flatMap((line) => line.split(/(?:^|\s)\d{1,2}[.)]\s+(?=\S)/))
        .map((line) => line.replace(/^\s*[-*•]\s*/, '').trim())
        .filter(Boolean)
}

export function buildInitialClinicalProfile(metadata) {
    const source = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
        ? metadata
        : {}

    if (Array.isArray(source.clinicalProfile)) {
        return normalizeClinicalProfile(source.clinicalProfile)
    }

    const entries = []
    const patient = source.splosePatient && typeof source.splosePatient === 'object'
        ? source.splosePatient
        : {}
    const answers = source.sploseAnswers && typeof source.sploseAnswers === 'object'
        ? source.sploseAnswers
        : {}
    const diagnosis = cleanText(
        patient.diagnosis || answers.diagnosis || source.diagnosis,
        MAX_PROFILE_VALUE_LENGTH
    )
    if (diagnosis) {
        entries.push({
            id: 'imported-diagnosis',
            label: 'Diagnosis',
            value: diagnosis,
            source: 'Patient record',
        })
    }

    splitGoals(answers.ndis_goals || patient.ndis_goals).forEach((goal, index) => {
        entries.push({
            id: `imported-ndis-goal-${index + 1}`,
            label: 'NDIS objective',
            value: goal,
            source: 'Intake form',
        })
    })

    return normalizeClinicalProfile(entries)
}

