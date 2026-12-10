const SETTINGS_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml'
const SETTINGS_RELATIONSHIP_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings'

function xmlEscape(value) {
    return String(value || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;')
}

export function buildWordTableOfContentsXml(title = 'Table of Contents') {
    return `<w:p><w:pPr><w:keepNext/><w:spacing w:before="0" w:after="200"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="32"/></w:rPr><w:t>${xmlEscape(title)}</w:t></w:r></w:p>
<w:p><w:pPr><w:keepNext/></w:pPr><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "2-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Update this field to build the table of contents.</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>
<w:p><w:r><w:br w:type="page"/></w:r></w:p>`
}

export function insertWordTableOfContents(paragraphXml, title) {
    const source = String(paragraphXml || '')
    if (!source || /\bTOC\s+\\o\b/i.test(source)) return source

    const toc = buildWordTableOfContentsXml(title)
    const pageBreak = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
    const coverBreakIndex = source.indexOf(pageBreak)
    if (coverBreakIndex >= 0) {
        const afterCover = coverBreakIndex + pageBreak.length
        return `${source.slice(0, afterCover)}${toc}${source.slice(afterCover)}`
    }

    return `${toc}${source}`
}

export function addWordUpdateFields(settingsXml) {
    const source = String(settingsXml || '').trim()
    if (source && /<w:updateFields\b/i.test(source)) {
        return source.replace(
            /<w:updateFields\b[^>]*\/?>/,
            '<w:updateFields w:val="true"/>'
        )
    }

    if (source && source.includes('</w:settings>')) {
        return source.replace(
            '</w:settings>',
            '<w:updateFields w:val="true"/></w:settings>'
        )
    }

    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
    <w:updateFields w:val="true"/>
</w:settings>`
}

export function addWordSettingsContentType(contentTypesXml) {
    const source = String(contentTypesXml || '')
    if (/PartName="\/word\/settings\.xml"/i.test(source)) return source
    return source.replace(
        '</Types>',
        `    <Override PartName="/word/settings.xml" ContentType="${SETTINGS_CONTENT_TYPE}"/>\n</Types>`
    )
}

export function addWordSettingsRelationship(relationshipsXml, relationshipId = 'rIdTocSettings') {
    const source = String(relationshipsXml || '')
    if (new RegExp(`${SETTINGS_RELATIONSHIP_TYPE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`, 'i').test(source)) {
        return { xml: source, relationshipId }
    }

    const safeId = xmlEscape(relationshipId)
    return {
        relationshipId,
        xml: source.replace(
            '</Relationships>',
            `    <Relationship Id="${safeId}" Type="${SETTINGS_RELATIONSHIP_TYPE}" Target="settings.xml"/>\n</Relationships>`
        ),
    }
}

export async function configureWordFieldsOnOpen(zip) {
    const settingsFile = zip.file('word/settings.xml')
    const settingsXml = settingsFile
        ? await settingsFile.async('string')
        : ''
    zip.file('word/settings.xml', addWordUpdateFields(settingsXml))

    const contentTypesFile = zip.file('[Content_Types].xml')
    if (contentTypesFile) {
        zip.file('[Content_Types].xml', addWordSettingsContentType(await contentTypesFile.async('string')))
    }

    const relationshipsPath = 'word/_rels/document.xml.rels'
    const relationshipsFile = zip.file(relationshipsPath)
    if (relationshipsFile) {
        const relationships = addWordSettingsRelationship(await relationshipsFile.async('string'))
        zip.file(relationshipsPath, relationships.xml)
    }
}
