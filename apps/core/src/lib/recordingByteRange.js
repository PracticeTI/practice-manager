/**
 * Byte-range arithmetic for streamed audio playback.
 *
 * A recording is stored as ordered fragments, so serving a `Range` request means
 * mapping a byte window onto the fragments that cover it. These helpers are pure so
 * the HTTP edge cases (open-ended, suffix and out-of-bounds ranges) are testable
 * without a database.
 */

/** A range the client asked for that the recording cannot satisfy. */
export const RANGE_UNSATISFIABLE = 'unsatisfiable'

/**
 * Parse one `Range` header against a known total size.
 *
 * Returns `null` when the header is absent (serve the whole recording),
 * `RANGE_UNSATISFIABLE` when it cannot be served (answer 416), or `{ start, end }`
 * with an inclusive end byte.
 *
 * @param {string|null|undefined} header
 * @param {number} totalBytes
 * @returns {{ start: number, end: number, length: number } | null | 'unsatisfiable'}
 */
export function parseByteRange(header, totalBytes) {
    const text = String(header || '').trim()
    if (!text) return null
    if (!Number.isFinite(totalBytes) || totalBytes <= 0) return RANGE_UNSATISFIABLE

    // Multipart ranges are legal but not worth supporting for a single audio element.
    const match = /^bytes=(\d*)-(\d*)$/i.exec(text)
    if (!match) return RANGE_UNSATISFIABLE

    const [, rawStart, rawEnd] = match
    if (!rawStart && !rawEnd) return RANGE_UNSATISFIABLE

    if (!rawStart) {
        const suffixLength = Number.parseInt(rawEnd, 10)
        if (!Number.isFinite(suffixLength) || suffixLength <= 0) return RANGE_UNSATISFIABLE
        const start = Math.max(0, totalBytes - suffixLength)
        return { start, end: totalBytes - 1, length: totalBytes - start }
    }

    const start = Number.parseInt(rawStart, 10)
    if (!Number.isFinite(start) || start < 0 || start >= totalBytes) return RANGE_UNSATISFIABLE

    const requestedEnd = rawEnd ? Number.parseInt(rawEnd, 10) : totalBytes - 1
    if (!Number.isFinite(requestedEnd) || requestedEnd < start) return RANGE_UNSATISFIABLE

    const end = Math.min(requestedEnd, totalBytes - 1)
    return { start, end, length: end - start + 1 }
}

/**
 * Total stored bytes across fragments.
 *
 * @param {Array<{ byteLength?: number }>} chunks
 * @returns {number}
 */
export function sumChunkBytes(chunks) {
    const list = Array.isArray(chunks) ? chunks : []
    return list.reduce((total, chunk) => {
        const length = Number(chunk?.byteLength)
        return Number.isFinite(length) && length > 0 ? total + length : total
    }, 0)
}

/**
 * Map an inclusive byte window onto the fragments that cover it.
 *
 * Fragments are concatenated in `chunkIndex` order to form the recording, so the
 * offsets here must match that order. Each read says which fragment to fetch and
 * which slice of it to send.
 *
 * @param {Array<{ chunkIndex: number, byteLength: number }>} chunks in playback order
 * @param {number} start inclusive byte offset in the assembled recording
 * @param {number} end inclusive byte offset in the assembled recording
 * @returns {Array<{ chunkIndex: number, offset: number, length: number }>}
 */
export function planChunkReads(chunks, start, end) {
    const reads = []
    if (!Array.isArray(chunks) || chunks.length === 0) return reads
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return reads

    let cursor = 0
    for (const chunk of chunks) {
        const byteLength = Number(chunk?.byteLength)
        if (!Number.isFinite(byteLength) || byteLength <= 0) continue

        const chunkStart = cursor
        const chunkEnd = cursor + byteLength - 1
        cursor += byteLength

        if (chunkEnd < start) continue
        if (chunkStart > end) break

        const offset = Math.max(0, start - chunkStart)
        const length = Math.min(byteLength - 1, end - chunkStart) - offset + 1
        if (length > 0) {
            reads.push({ chunkIndex: Number(chunk.chunkIndex), offset, length })
        }
    }

    return reads
}
