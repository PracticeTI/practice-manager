// Report markdown -> the HTML the A4 paginator paints.
//
// The report viewer and the FCA builder's front-page preview must agree on how a template's raw
// cover markup, callouts and tables become HTML, otherwise the preview would disagree with the
// document the clinician later opens. The transforms live here rather than in either component.

import { remark } from 'remark'
import remarkGfm from 'remark-gfm'
import remarkHtml from 'remark-html'
import { remarkReportCallouts } from './reportCallouts.js'
import { isTacSectionLabel, normalizeTacHeading } from './tacReportHeadings.js'

function escapeHtml(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;')
}

function normalizeReportText(value) {
    return String(value || '').replace(/\u00a0/g, ' ')
}

function normalizeTacSectionHeadings(html) {
    if (typeof DOMParser === 'undefined') {
        return html
    }

    const document = new DOMParser().parseFromString(String(html || ''), 'text/html')
    for (const sectionLabel of Array.from(document.querySelectorAll('h1'))) {
        if (!isTacSectionLabel(sectionLabel.textContent)) continue

        sectionLabel.textContent = normalizeTacHeading(sectionLabel.textContent)
        sectionLabel.setAttribute('data-tac-section-label', 'true')

        const sectionTitle = sectionLabel.nextElementSibling
        if (sectionTitle?.tagName === 'H2') {
            sectionTitle.textContent = normalizeTacHeading(sectionTitle.textContent)
            sectionTitle.setAttribute('data-tac-section-title', 'true')
        }
    }

    return document.body.innerHTML
}

function normalizeStandaloneReportImages(html) {
    if (typeof DOMParser === 'undefined') {
        return html
    }

    const document = new DOMParser().parseFromString(String(html || ''), 'text/html')
    for (const image of Array.from(document.body.children).filter((node) => node.tagName === 'IMG')) {
        const wrapper = document.createElement('div')
        wrapper.setAttribute('data-report-image-block', 'true')
        image.replaceWith(wrapper)
        wrapper.appendChild(image)
    }

    return document.body.innerHTML
}

function normalizeTableCellLists(html) {
    if (typeof DOMParser === 'undefined') {
        return html
    }

    const document = new DOMParser().parseFromString(String(html || ''), 'text/html')
    for (const block of Array.from(document.querySelectorAll('td p, th p, td div, th div'))) {
        if (block.querySelector('ul, ol')) continue

        const lines = normalizeReportText(block.textContent || '')
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
        if (lines.length < 2) continue

        const isUnordered = lines.every((line) => /^[-*+]\s+\S/.test(line))
        const isOrdered = lines.every((line) => /^\d+[.)]\s+\S/.test(line))
        if (!isUnordered && !isOrdered) continue

        const list = document.createElement(isOrdered ? 'ol' : 'ul')
        for (const line of lines) {
            const item = document.createElement('li')
            item.textContent = line.replace(isOrdered ? /^\d+[.)]\s+/ : /^[-*+]\s+/, '')
            list.appendChild(item)
        }
        block.replaceWith(list)
    }

    return document.body.innerHTML
}

function removeSyntheticTableHeaders(html) {
    if (typeof DOMParser === 'undefined') {
        return html
    }

    const document = new DOMParser().parseFromString(String(html || ''), 'text/html')
    for (const table of Array.from(document.querySelectorAll('table'))) {
        const headerRow = table.querySelector('thead tr')
        const headerCells = Array.from(headerRow?.children || [])
            .filter((cell) => String(cell?.tagName || '').toUpperCase() === 'TH')
        const hasSyntheticHeaders = headerCells.length > 0
            && headerCells.every((cell, index) => String(cell.textContent || '').trim() === `Column ${index + 1}`)

        if (hasSyntheticHeaders) {
            headerRow.parentElement?.remove()
        }
    }

    return document.body.innerHTML
}

function normalizeEmbeddedImageMarkup(markdown) {
    let source = String(markdown || '')
    if (!source) {
        return ''
    }

    // Remove accidental leading quote marks before embedded markdown images.
    source = source.replace(/^["'](!\[[^\]]*\]\(\s*data:image\/[^)\s]+\s*\))\s*$/gim, '$1')

    const htmlDataImageSources = new Set(
        Array.from(source.matchAll(/<img\b[^>]*\bsrc=(['"])(data:image\/[^'"\s]+)\1[^>]*>/gi), (match) => String(match[2] || '').trim())
            .filter(Boolean)
    )

    if (htmlDataImageSources.size === 0) {
        return source
    }

    source = source.replace(/^\s*!\[[^\]]*\]\(\s*(data:image\/[^)\s]+)\s*\)\s*$/gim, (full, dataUrl) => {
        const normalized = String(dataUrl || '').trim()
        return htmlDataImageSources.has(normalized) ? '' : full
    })

    return source.replace(/\n{3,}/g, '\n\n')
}

export function markdownToReportHtml(markdown) {
    const source = normalizeEmbeddedImageMarkup(String(markdown || ''))
        .replace(/\r\n/g, '\n')
        .replace(/\\r\\n/g, '\n')
        .replace(/\\n/g, '\n')
        .replace(/\\t/g, '\t')
        .trim()

    if (!source) {
        return ''
    }

    try {
        const rendered = String(remark().use(remarkGfm).use(remarkReportCallouts).use(remarkHtml, { sanitize: false }).processSync(source))
        return normalizeTacSectionHeadings(
            normalizeStandaloneReportImages(normalizeTableCellLists(removeSyntheticTableHeaders(rendered)))
        )
    } catch {
        return `<p>${escapeHtml(source).replace(/\n/g, '<br />')}</p>`
    }
}
