import { formatAustralianDate } from './fcaReportTemplate.js'

export { formatAustralianDate }

const ISO_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/
const AUSTRALIAN_DATE_PATTERN = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/

function isValidCalendarDate(year, month, day) {
    const date = new Date(Date.UTC(year, month - 1, day))
    return date.getUTCFullYear() === year
        && date.getUTCMonth() === month - 1
        && date.getUTCDate() === day
}

/**
 * Read a dd/mm/yyyy (or d/m/yyyy) field entry, or an existing ISO date, as the
 * ISO YYYY-MM-DD value the intake and patient records store. Blank or invalid
 * text returns ''.
 */
export function parseAustralianDateInput(value) {
    const text = String(value ?? '').trim()
    if (!text) return ''

    const iso = ISO_DATE_PATTERN.exec(text)
    if (iso) {
        const [, year, month, day] = iso
        return isValidCalendarDate(Number(year), Number(month), Number(day))
            ? `${year}-${month}-${day}`
            : ''
    }

    const australian = AUSTRALIAN_DATE_PATTERN.exec(text)
    if (!australian) return ''
    const [, dayText, monthText, yearText] = australian
    const year = Number(yearText)
    const month = Number(monthText)
    const day = Number(dayText)
    if (!isValidCalendarDate(year, month, day)) return ''
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
