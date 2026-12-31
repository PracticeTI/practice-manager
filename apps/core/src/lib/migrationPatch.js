const MIN_PREFIX_LENGTH = 4

/**
 * Shortest prefix of `value` that none of `others` shares, growing past
 * `MIN_PREFIX_LENGTH` one character at a time (like a git abbreviated hash).
 * Falls back to the full value when no shorter prefix is unique.
 */
export function shortestUniquePrefix(value, others = [], minLength = MIN_PREFIX_LENGTH) {
    const checksum = typeof value === 'string' ? value : ''
    if (!checksum) return ''

    const candidates = (Array.isArray(others) ? others : []).filter(
        (other) => typeof other === 'string' && other,
    )

    for (let length = minLength; length < checksum.length; length += 1) {
        const prefix = checksum.slice(0, length)
        if (!candidates.some((other) => other.startsWith(prefix))) return prefix
    }
    return checksum
}
