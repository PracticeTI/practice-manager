/**
 * Markdown repairs for assessment score sheets.
 *
 * Assessment drafts are model-written from a template, and the model sometimes collapses the
 * blank line that separates a heading from the table, or glues the table's header row onto the
 * preceding sentence ("**Source:** Carer | Item | Activity | ..."). GFM only parses a table when
 * the header row opens a block, so those drafts render the score sheet as pipe-delimited prose.
 *
 * These helpers insert the block breaks a table needs and nothing else, so well-formed drafts
 * render exactly as before.
 */

const CODE_FENCE_PATTERN = /^\s*(```|~~~)/
const SEPARATOR_CELL_PATTERN = /^:?-{3,}:?$/

function countPipes(value) {
    return (String(value || '').match(/\|/g) || []).length
}

function splitCells(line) {
    const trimmed = String(line || '').trim()
    const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '')
    return inner.split('|')
}

/** A line that forms part of a pipe table. */
function isTableRow(line) {
    const trimmed = String(line || '').trim()
    return trimmed.startsWith('|') && countPipes(trimmed) >= 2
}

/** The alignment row under a table header, e.g. `| --- | :--- |`. */
function isSeparatorRow(line) {
    if (!isTableRow(line)) return false
    const cells = splitCells(line).map((cell) => cell.trim())
    return cells.length > 0 && cells.every((cell) => SEPARATOR_CELL_PATTERN.test(cell))
}

function buildSeparatorRow(headerRow) {
    const cellCount = Math.max(1, splitCells(headerRow).length)
    return `| ${Array.from({ length: cellCount }, () => '---').join(' | ')} |`
}

/**
 * Pull a pipe-table row off the end of a prose line.
 *
 * The row must end with a pipe, which is how every assessment template writes its tables, so a
 * sentence that merely contains a couple of pipes is left alone.
 */
function splitGluedTableRow(line) {
    const trimmed = String(line || '').trim()
    if (!trimmed || trimmed.startsWith('|') || !trimmed.endsWith('|')) return null

    const firstPipe = trimmed.indexOf('|')
    if (firstPipe <= 0) return null

    const text = trimmed.slice(0, firstPipe).trim()
    const row = trimmed.slice(firstPipe)
    if (!text || !/[A-Za-z0-9]/.test(text) || countPipes(row) < 2) return null

    return { text, row }
}

function pushBlankLine(lines) {
    if (lines.length === 0) return
    if (lines[lines.length - 1].trim() === '') return
    lines.push('')
}

/**
 * Normalise an assessment draft so every pipe table is parsed by GFM.
 *
 * Handles the three shapes the model actually produces: a header row glued to the previous line,
 * a table with no blank line before or after it, and a table whose separator row was dropped.
 *
 * @param {string} text
 * @returns {string}
 */
export function normalizeAssessmentMarkdown(text) {
    const source = String(text || '').replace(/\r\n?/g, '\n')
    if (!source.trim()) return source

    // Split glued rows first, leaving fenced code blocks untouched.
    const lines = []
    let inCodeFence = false
    for (const rawLine of source.split('\n')) {
        if (CODE_FENCE_PATTERN.test(rawLine)) {
            inCodeFence = !inCodeFence
            lines.push(rawLine)
            continue
        }

        if (inCodeFence) {
            lines.push(rawLine)
            continue
        }

        const glued = splitGluedTableRow(rawLine)
        if (glued) {
            lines.push(glued.text, glued.row)
        } else {
            lines.push(rawLine)
        }
    }

    const output = []
    let index = 0
    let inFence = false
    while (index < lines.length) {
        if (CODE_FENCE_PATTERN.test(lines[index])) {
            inFence = !inFence
            output.push(lines[index])
            index += 1
            continue
        }

        if (inFence || !isTableRow(lines[index])) {
            output.push(lines[index])
            index += 1
            continue
        }

        const block = []
        while (index < lines.length && isTableRow(lines[index])) {
            block.push(lines[index])
            index += 1
        }

        // A header row followed straight by data rows has lost its alignment row.
        if (block.length >= 2 && !isSeparatorRow(block[1])) {
            block.splice(1, 0, buildSeparatorRow(block[0]))
        }

        pushBlankLine(output)
        output.push(...block)
        if (index < lines.length && lines[index].trim() !== '') {
            pushBlankLine(output)
        }
    }

    return output.join('\n')
}
