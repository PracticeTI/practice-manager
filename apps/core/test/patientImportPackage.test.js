import test from 'node:test'
import assert from 'node:assert/strict'
import JSZip from 'jszip'
import {
    PATIENT_EXPORT_FORMAT,
    PatientImportValidationError,
    importPatientExportPackage,
    parsePatientImportUpload,
} from '../src/lib/patientImportPackage.js'

function upload(name, text) {
    return { name, buffer: Buffer.from(text) }
}

test('parses an exported ZIP and keeps file assets available', async () => {
    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify({
        format: PATIENT_EXPORT_FORMAT,
        version: 1,
        exportedAt: '2026-12-24T00:00:00.000Z',
        domain: 'source',
    }))
    zip.file('patients.csv', [
        'id,patient_name,domain,metadata,external_id,external_source,created_at,updated_at',
        '61,Ada Lovelace,source,"{""diagnosis"":""Test""}",patient-61,splose,,',
    ].join('\r\n'))
    zip.file('patient_files.csv', [
        'id,patient_id,file_name,mime_type,file_size,storage_backend,storage_key,created_at,analysis_evidence,archive_path,export_status',
        '7,61,report.txt,text/plain,5,database,,2026-12-24T00:00:00.000Z,false,patient_files/61/7-report.txt,included',
    ].join('\r\n'))
    zip.file('patient_files/61/7-report.txt', 'hello')

    const parsed = await parsePatientImportUpload([{
        name: 'practice-export.zip',
        buffer: await zip.generateAsync({ type: 'nodebuffer' }),
    }])

    assert.equal(parsed.manifest.domain, 'source')
    assert.equal(parsed.datasets.patients.rows[0].value.patient_name, 'Ada Lovelace')
    assert.equal(parsed.files.rows[0].value.archive_path, 'patient_files/61/7-report.txt')
    assert.equal(parsed.assets.get('patient_files/61/7-report.txt').toString(), 'hello')
})

test('restores CSV attachments as files, not export datasets', async () => {
    const zip = new JSZip()
    const csv = 'ID,Title,Draft,Content,Patient Name\n1,Progress,false,Example,Ada\n'
    zip.file('manifest.json', JSON.stringify({
        format: PATIENT_EXPORT_FORMAT,
        version: 1,
        domain: 'source',
    }))
    zip.file('patients.csv', 'id,patient_name,domain\n61,Ada,source\n')
    zip.file('patient_files.csv', [
        'id,patient_id,file_name,mime_type,file_size,created_at,analysis_evidence,archive_path,export_status',
        `2,61,progressNote.csv,text/csv,${Buffer.byteLength(csv)},2026-12-24T00:00:00.000Z,false,patient_files/61/2-progressNote.csv,included`,
    ].join('\n'))
    zip.file('patient_files/61/2-progressNote.csv', csv)
    zip.file('patient_files/61/3-notes.csv', 'arbitrary,attachment\n')

    const parsed = await parsePatientImportUpload([{
        name: 'practice-export.zip',
        buffer: await zip.generateAsync({ type: 'nodebuffer' }),
    }])
    assert.equal(parsed.assets.get('patient_files/61/2-progressNote.csv').toString(), csv)
    assert.equal(parsed.assets.get('patient_files/61/3-notes.csv').toString(), 'arbitrary,attachment\n')
    assert.equal(parsed.datasets.notes, undefined)

    let fileInsert
    const connection = {
        async query(sql, params) {
            if (sql.startsWith('INSERT INTO patients')) return { rows: [{ id: 900 }] }
            if (sql.startsWith('INSERT INTO patient_files')) fileInsert = params
            return { rows: [] }
        },
    }
    const summary = await importPatientExportPackage(connection, parsed, { domain: 'target' })
    assert.equal(summary.tables.files.inserted, 1)
    assert.equal(fileInsert[1], 900)
    assert.equal(fileInsert[5].toString(), csv)
})

test('accepts individual export CSVs selected together', async () => {
    const parsed = await parsePatientImportUpload([
        upload('patients.csv', [
            'id,patient_name,domain,metadata,external_id,external_source,created_at,updated_at',
            '61,Ada Lovelace,source,,,splose,,',
        ].join('\n')),
        upload('patient_cases.csv', [
            'id,patient_id,case_number,status,case_type,total_allocation,external_id,external_source,created_at,updated_at',
            '8,61,CASE-1,open,hours,12,case-8,splose,,',
        ].join('\n')),
    ])

    assert.equal(parsed.datasets.patients.rows.length, 1)
    assert.equal(parsed.datasets.cases.rows.length, 1)
    assert.equal(parsed.manifest, null)
    assert.equal(parsed.sourceNamespace, 'domain:source')
})

test('restores an appointment by the base patient name when the export decorates it', async () => {
    const packageData = await parsePatientImportUpload([
        upload('patients.csv', [
            'id,patient_name,domain,external_id,external_source',
            '61,Ada Lovelace,source,,,',
        ].join('\n')),
        upload('appointments.csv', [
            'id,patient_id,patient_name,external_patient_id,starts_at,external_id,external_source',
            '71,61,Ada Lovelace - 431580664,431580664,2026-12-24T09:00:00.000Z,appointment-71,splose',
        ].join('\n')),
    ])
    let appointmentInsert
    const connection = {
        async query(sql, params) {
            if (sql.startsWith('SELECT id, patient_name, metadata')) {
                return { rows: [] }
            }
            if (sql.startsWith('INSERT INTO patients')) {
                return { rows: [{ id: 900 }] }
            }
            if (sql.startsWith('INSERT INTO appointments')) {
                appointmentInsert = { sql, params }
                return { rows: [{ id: 701 }] }
            }
            return { rows: [] }
        },
    }

    const summary = await importPatientExportPackage(connection, packageData, {
        domain: 'target',
    })

    assert.equal(summary.tables.appointments.inserted, 1)
    assert.equal(summary.tables.appointments.skipped, 0)
    const columns = appointmentInsert.sql.match(/INSERT INTO appointments \(([^)]+)\)/)[1]
        .split(',').map((column) => column.trim())
    assert.equal(appointmentInsert.params[columns.indexOf('patient_id')], 900)
})

test('restores an appointment without a patient when the patient is outside the export', async () => {
    const packageData = await parsePatientImportUpload([
        upload('appointments.csv', [
            'id,patient_id,patient_name,external_patient_id,starts_at,external_id,external_source',
            '71,,Patient Outside Export,999999,2026-12-24T09:00:00.000Z,appointment-71,splose',
        ].join('\n')),
    ])
    let appointmentInsert
    const connection = {
        async query(sql, params) {
            if (sql.startsWith('INSERT INTO appointments')) {
                appointmentInsert = { sql, params }
                return { rows: [{ id: 701 }] }
            }
            return { rows: [] }
        },
    }

    const summary = await importPatientExportPackage(connection, packageData, {
        domain: 'target',
    })

    assert.equal(summary.tables.appointments.inserted, 1)
    assert.equal(summary.tables.appointments.skipped, 0)
    assert.deepEqual(summary.errors, [])
    const columns = appointmentInsert.sql.match(/INSERT INTO appointments \(([^)]+)\)/)[1]
        .split(',').map((column) => column.trim())
    assert.equal(appointmentInsert.params[columns.indexOf('patient_id')], null)
})

test('accepts zero-byte optional CSVs declared empty by an export manifest', async () => {
    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify({
        format: PATIENT_EXPORT_FORMAT,
        version: 1,
        domain: 'source',
        counts: {
            patients: 1,
            cases: 0,
            appointments: 0,
            notes: 0,
            transcriptions: 0,
            files: 0,
        },
    }))
    zip.file('patients.csv', 'id,patient_name,domain\n61,Ada Lovelace,source\n')
    zip.file('patient_cases.csv', '')
    zip.file('appointments.csv', '')

    const parsed = await parsePatientImportUpload([{
        name: 'practice-export.zip',
        buffer: await zip.generateAsync({ type: 'nodebuffer' }),
    }])

    assert.equal(parsed.datasets.patients.rows.length, 1)
    assert.equal(parsed.datasets.cases.rows.length, 0)
    assert.equal(parsed.datasets.appointments.rows.length, 0)
})

test('rejects ZIPs without a supported export manifest', async () => {
    const zip = new JSZip()
    zip.file('manifest.json', JSON.stringify({ format: 'another-app', version: 1 }))
    zip.file('patients.csv', 'id,patient_name\n61,Ada Lovelace\n')
    const buffer = await zip.generateAsync({ type: 'nodebuffer' })

    await assert.rejects(
        () => parsePatientImportUpload([{ name: 'export.zip', buffer }]),
        (error) => error instanceof PatientImportValidationError
            && /not a Practice Manager patient export/.test(error.message)
    )
})

test('preview import remaps related patient IDs without issuing writes', async () => {
    const packageData = await parsePatientImportUpload([
        upload('patients.csv', [
            'id,patient_name,domain,metadata,external_id,external_source,created_at,updated_at',
            '61,Ada Lovelace,source,{},patient-61,splose,,',
        ].join('\n')),
        upload('patient_cases.csv', [
            'id,patient_id,case_number,status,case_type,total_allocation,external_id,external_source,created_at,updated_at',
            '8,61,CASE-1,open,hours,12,case-8,splose,,',
        ].join('\n')),
    ])
    const queries = []
    const connection = {
        async query(sql) {
            queries.push(sql)
            return { rows: [] }
        },
    }

    const summary = await importPatientExportPackage(connection, packageData, {
        domain: 'target',
        dryRun: true,
    })

    assert.equal(summary.inserted, 2)
    assert.equal(summary.tables.patients.inserted, 1)
    assert.equal(summary.tables.cases.inserted, 1)
    assert.equal(queries.some((sql) => /^\s*(INSERT|UPDATE|DELETE)/i.test(sql)), false)
})

test('writes related records with remapped patient IDs', async () => {
    const packageData = await parsePatientImportUpload([
        upload('patients.csv', [
            'id,patient_name,domain,metadata,external_id,external_source,created_at,updated_at',
            '61,Ada Lovelace,source,{},patient-61,splose,,',
        ].join('\n')),
        upload('patient_cases.csv', [
            'id,patient_id,case_number,status,case_type,total_allocation,external_id,external_source,created_at,updated_at',
            '8,61,CASE-1,open,hours,12,case-8,splose,,',
        ].join('\n')),
    ])
    const inserts = []
    const connection = {
        async query(sql, params) {
            if (sql.startsWith('INSERT INTO patients')) {
                inserts.push({ sql, params })
                return { rows: [{ id: 900 }] }
            }
            if (sql.startsWith('INSERT INTO patient_cases')) {
                inserts.push({ sql, params })
                return { rows: [{ id: 800 }] }
            }
            return { rows: [] }
        },
    }

    const summary = await importPatientExportPackage(connection, packageData, {
        domain: 'target',
    })

    assert.equal(summary.inserted, 2)
    const caseInsert = inserts.find(({ sql }) => sql.startsWith('INSERT INTO patient_cases'))
    const columns = caseInsert.sql.match(/INSERT INTO patient_cases \(([^)]+)\)/)[1]
        .split(',').map((column) => column.trim())
    assert.equal(caseInsert.params[columns.indexOf('patient_id')], 900)
})

test('does not reuse provenance IDs from a different source practice', async () => {
    const packageData = await parsePatientImportUpload([
        upload('patients.csv', [
            'id,patient_name,domain,metadata,external_id,external_source,created_at,updated_at',
            '61,Ada Lovelace,source-b,{},,,',
        ].join('\n')),
    ])
    const connection = {
        async query(sql) {
            if (sql.startsWith('SELECT')) {
                return {
                    rows: [{
                        id: 700,
                        patient_name: 'Ada Lovelace from A',
                        external_id: null,
                        external_source: null,
                        metadata: {
                            practiceManagerImport: {
                                format: PATIENT_EXPORT_FORMAT,
                                version: 1,
                                sourceNamespace: 'domain:source-a',
                                sourceId: '61',
                                entity: 'patientId',
                            },
                        },
                    }],
                }
            }
            return { rows: [] }
        },
    }

    const summary = await importPatientExportPackage(connection, packageData, {
        domain: 'target',
        dryRun: true,
    })

    assert.equal(summary.inserted, 1)
    assert.equal(summary.updated, 0)
})
