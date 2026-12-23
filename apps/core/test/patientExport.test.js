import test from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import { buildPatientExportZip, getRecordModificationFingerprint, rowsToCsv } from '../src/lib/patientExport.js'

test('rowsToCsv escapes values and spreadsheet formulas', () => {
    const csv = rowsToCsv([
        { id: 1, name: 'Ada Lovelace', note: '=SUM(1,2)' },
        { id: 2, name: 'A, B', note: 'Line 1\nLine 2' },
        { id: 3, name: '  =HYPERLINK("bad")', note: 'safe' },
        { id: -12, name: 'Negative number', note: 'safe' },
    ])

    assert.match(csv, /id,name,note/)
    assert.match(csv, /Ada Lovelace/)
    assert.match(csv, /'=SUM/)
    assert.match(csv, /"A, B"/)
    assert.match(csv, /"Line 1\nLine 2"/)
    assert.match(csv, /'  =HYPERLINK/)
    assert.match(csv, /\r\n-12,/)
})

test('buildPatientExportZip creates the manifest and patient CSV', async () => {
    const mockConnection = {
        async query(sql) {
            if (sql.includes('to_regclass')) return { rows: [{ table_name: null }] }
            if (sql.includes('FROM patients')) {
                return {
                    rows: [{
                        id: 61,
                        patient_name: 'Emil Livshits',
                        domain: 'southeastot',
                        metadata: { diagnosis: 'Test' },
                    }],
                }
            }
            return { rows: [] }
        },
    }

    const result = await buildPatientExportZip(mockConnection, {
        domain: 'southeastot',
        includeCases: false,
        includeAppointments: false,
        includeNotes: false,
        includeFiles: false,
        includeTranscripts: false,
    })

    assert.equal(result.manifest.counts.patients, 1)
    assert.equal(result.manifest.format, 'practice-manager-patient-export')

    const zip = await JSZip.loadAsync(result.zipBuffer)
    assert.ok(await zip.file('patients.csv').async('string'))
    const manifest = JSON.parse(await zip.file('manifest.json').async('string'))
    assert.equal(manifest.domain, 'southeastot')
})

test('getRecordModificationFingerprint changes when record counts or timestamps change', async () => {
    let count = 1
    let updatedAt = '2026-12-23T00:00:00.000Z'
    const mockConnection = {
        async query(sql) {
            if (sql.includes('to_regclass')) {
                return { rows: [{ table_name: 'table' }] }
            }
            if (sql.includes('information_schema.columns')) {
                return { rows: [{ column_name: 'domain' }, { column_name: 'updated_at' }] }
            }
            if (sql.includes('COUNT(*)')) {
                return { rows: [{ count, updated_at: updatedAt }] }
            }
            return { rows: [] }
        },
    }

    const first = await getRecordModificationFingerprint(mockConnection, 'southeastot')
    count = 2
    updatedAt = '2026-12-24T00:00:00.000Z'
    const second = await getRecordModificationFingerprint(mockConnection, 'southeastot')

    assert.notEqual(first, second)
    assert.match(first, /^[a-f0-9]{64}$/)
})
