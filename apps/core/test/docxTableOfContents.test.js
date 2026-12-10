import assert from 'node:assert/strict'
import test from 'node:test'
import JSZip from 'jszip'
import {
    addWordSettingsContentType,
    addWordSettingsRelationship,
    addWordUpdateFields,
    buildWordTableOfContentsXml,
    configureWordFieldsOnOpen,
    insertWordTableOfContents,
} from '../src/lib/docxTableOfContents.js'

test('builds an updateable Word TOC field from heading styles', () => {
    const xml = buildWordTableOfContentsXml()

    assert.match(xml, /Table of Contents/)
    assert.match(xml, /w:fldCharType="begin" w:dirty="true"/)
    assert.match(xml, /TOC \\o "2-3" \\h \\z \\u/)
    assert.doesNotMatch(xml, /w:pStyle w:val="Heading/)
})

test('places the TOC after a cover page break and keeps report content afterwards', () => {
    const body = '<w:p><w:t>Cover</w:t></w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:t>Body</w:t></w:p>'
    const result = insertWordTableOfContents(body)

    assert.ok(result.indexOf('<w:t>Cover</w:t>') < result.indexOf('Table of Contents'))
    assert.ok(result.indexOf('Table of Contents') < result.indexOf('<w:t>Body</w:t>'))
})

test('does not insert a second TOC field', () => {
    const body = `${buildWordTableOfContentsXml()}<w:p>Body</w:p>`
    assert.equal(insertWordTableOfContents(body), body)
})

test('marks fields for update when Word opens an exported document', () => {
    const settings = addWordUpdateFields(
        '<w:settings xmlns:w="word"><w:zoom w:percent="100"/></w:settings>'
    )
    assert.match(settings, /<w:updateFields w:val="true"\/><\/w:settings>/)
})

test('adds missing settings package declarations without duplicating them', () => {
    const contentTypes = addWordSettingsContentType('<Types><Default Extension="xml"/></Types>')
    const relationships = addWordSettingsRelationship('<Relationships><Relationship Id="rId1"/></Relationships>')

    assert.match(contentTypes, /\/word\/settings\.xml/)
    assert.equal((addWordSettingsContentType(contentTypes).match(/settings\.xml/g) || []).length, 1)
    assert.match(relationships.xml, /relationships\/settings/)
})

test('adds settings.xml and its package relationships to a DOCX archive', async () => {
    const zip = new JSZip()
    zip.file('[Content_Types].xml', '<Types xmlns="types"><Override PartName="/word/document.xml"/></Types>')
    zip.file('word/_rels/document.xml.rels', '<Relationships xmlns="rels"><Relationship Id="rId1"/></Relationships>')

    await configureWordFieldsOnOpen(zip)

    const settings = await zip.file('word/settings.xml').async('string')
    const contentTypes = await zip.file('[Content_Types].xml').async('string')
    const relationships = await zip.file('word/_rels/document.xml.rels').async('string')
    assert.match(settings, /w:updateFields w:val="true"/)
    assert.match(contentTypes, /PartName="\/word\/settings\.xml"/)
    assert.match(relationships, /Target="settings\.xml"/)
})
