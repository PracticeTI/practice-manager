export function isScheduleConflictError(error) {
    return error?.code === '23P01'
        || /exclusion constraint|conflicting key value/i.test(error?.message || '')
}

export const SCHEDULE_CONFLICT_MESSAGE = 'This practitioner already has an appointment during that time'
