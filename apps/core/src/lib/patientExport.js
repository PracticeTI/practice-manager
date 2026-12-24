import JSZip from 'jszip'
import crypto from 'node:crypto'

export const PATIENT_EXPORT_FORMAT_VERSION = 1

const PATIENT_RECORD_TABLES = [
    'patients',
    'patient_cases',
    'appointments',
    'notes',
    'patient_files',
    'patient_transcriptions',
    'patient_recordings',
]

export async function getRecordModificationFingerprint(connection, domain) {
    const normalizedDomain = String(domain || '').trim().toLowerCase()
    if (!normalizedDomain) throw new Error('domain is required')

    const state = []
    for (const tableName of PATIENT_RECORD_TABLES) {
        if (!await tableExists(connection, tableName)) continue

        const columns = await connection.query(
            `SELECT column_name FROM information_schema.columns
             WHERE table_schema = 'public' AND table_name = $1`,
            [tableName]
        )
        const names = new Set((columns?.rows || []).map((row) => String(row.column_name)))
        if (!names.has('domain')) continue

        const timestampColumns = ['updated_at', 'created_at']
            .filter((column) => names.has(column))
        const selectColumns = ['COUNT(*)::int AS count']
        for (const column of timestampColumns) {
            selectColumns.push(`MAX(${column}) AS ${column}`)
        }
        const countResult = await connection.query(
            `SELECT ${selectColumns.join(', ')} FROM ${tableName} WHERE domain = $1`,
            [normalizedDomain]
        )
        const row = countResult?.rows?.[0] || {}
        const timestampValues = timestampColumns
            .map((column) => row[column])
            .filter(Boolean)
            .map((value) => new Date(value))
            .filter((value) => !Number.isNaN(value.getTime()))
        const latestTimestamp = timestampValues.length > 0
            ? new Date(Math.max(...timestampValues.map((value) => value.getTime())))
            : null
        state.push({
            table: tableName,
            count: Number(row.count) || 0,
            modifiedAt: latestTimestamp ? latestTimestamp.toISOString() : null,
        })
    }

    return crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex')
}

export function escapeCsvFormula(value) {
    if (typeof value === 'string') {
        if (/^[\s]*[=+\-@]|^[\t\r\n]/.test(value)) {
            return `'${value}`
        }
    }
    return value
}

export function rowsToCsv(rows) {
    const source = Array.isArray(rows) ? rows : []
    if (source.length === 0) return ''

    const headers = Array.from(new Set(source.flatMap((row) => Object.keys(row || {}))))
    const encode = (value) => {
        if (value === null || value === undefined) return ''
        const serialized = typeof value === 'object'
            ? JSON.stringify(value)
            : typeof value === 'string'
                ? escapeCsvFormula(value)
                : String(value)
        const normalized = serialized
        return /[",\r\n]/.test(normalized)
            ? `"${String(normalized).replace(/"/g, '""')}"`
            : String(normalized)
    }

    return [
        headers.map(encode).join(','),
        ...source.map((row) => headers.map((header) => encode(row?.[header])).join(',')),
    ].join('\r\n') + '\r\n'
}

function normalizeOptions(options = {}) {
    return {
        patientIds: Array.from(new Set((Array.isArray(options.patientIds) ? options.patientIds : [])
            .map((id) => Number.parseInt(String(id), 10))
            .filter((id) => Number.isFinite(id) && id > 0))),
        includeCases: options.includeCases !== false,
        includeAppointments: options.includeAppointments !== false,
        includeNotes: options.includeNotes !== false,
        includeFiles: options.includeFiles !== false,
        includeTranscripts: options.includeTranscripts !== false,
        modifiedSince: options.modifiedSince ? new Date(options.modifiedSince) : null,
    }
}

async function tableExists(connection, tableName) {
    const result = await connection.query(
        `SELECT to_regclass($1) AS table_name`,
        [`public.${tableName}`]
    )
    return Boolean(result?.rows?.[0]?.table_name)
}

function buildPatientFilter(options, domain) {
    const values = [domain]
    const clauses = ['domain = $1']

    if (options.patientIds.length > 0) {
        values.push(options.patientIds)
        clauses.push(`id = ANY($${values.length}::int[])`)
    }
    if (options.modifiedSince && !Number.isNaN(options.modifiedSince.getTime())) {
        values.push(options.modifiedSince)
        clauses.push(`updated_at >= $${values.length}`)
    }

    return { where: clauses.join(' AND '), values }
}

async function queryPatientRows(connection, options, domain) {
    const filter = buildPatientFilter(options, domain)
    const result = await connection.query(
        `SELECT * FROM patients WHERE ${filter.where} ORDER BY id ASC`,
        filter.values
    )
    return result?.rows || []
}

async function queryRelatedRows(connection, tableName, options, domain, patientIds) {
    if (!await tableExists(connection, tableName)) return []

    const values = [domain]
    const clauses = ['domain = $1']

    if (options.patientIds.length > 0) {
        values.push(options.patientIds)
        clauses.push(`patient_id = ANY($${values.length}::int[])`)
    }
    if (options.modifiedSince && !Number.isNaN(options.modifiedSince.getTime())) {
        values.push(options.modifiedSince)
        clauses.push(`${tableName === 'patient_files' ? 'created_at' : 'updated_at'} >= $${values.length}`)
    }

    const result = await connection.query(
        `SELECT * FROM ${tableName} WHERE ${clauses.join(' AND ')} ORDER BY id ASC`,
        values
    )
    return result?.rows || []
}

function safeFileName(value, fallback = 'file') {
    const safe = String(value || '')
        .replace(/[^A-Za-z0-9._ -]+/g, '')
        .replace(/\s+/g, '-')
        .replace(/-+/g, '-')
        .replace(/^[-_.]+|[-_.]+$/g, '')
    return safe || fallback
}

export async function buildPatientExportZip(connection, rawOptions = {}) {
    const options = normalizeOptions(rawOptions)
    const domain = String(rawOptions.domain || '').trim().toLowerCase()
    if (!domain) throw new Error('domain is required')

    const patients = await queryPatientRows(connection, options, domain)
    const patientIds = patients.map((patient) => Number(patient.id)).filter((id) => Number.isFinite(id))

    const related = {}
    if (options.includeCases) related.cases = await queryRelatedRows(connection, 'patient_cases', options, domain, patientIds)
    if (options.includeAppointments) related.appointments = await queryRelatedRows(connection, 'appointments', options, domain, patientIds)
    if (options.includeNotes) related.notes = await queryRelatedRows(connection, 'notes', options, domain, patientIds)
    if (options.includeTranscripts) related.transcripts = await queryRelatedRows(connection, 'patient_transcriptions', options, domain, patientIds)
    if (options.includeFiles) related.files = await queryRelatedRows(connection, 'patient_files', options, domain, patientIds)

    const zip = new JSZip()
    zip.file('patients.csv', rowsToCsv(patients))

    if (options.includeCases) zip.file('patient_cases.csv', rowsToCsv(related.cases))
    if (options.includeAppointments) zip.file('appointments.csv', rowsToCsv(related.appointments))
    if (options.includeNotes) zip.file('notes.csv', rowsToCsv(related.notes))
    if (options.includeTranscripts) zip.file('patient_transcriptions.csv', rowsToCsv(related.transcripts))

    const fileManifest = []
    if (options.includeFiles) {
        for (const file of related.files || []) {
            const data = file.file_data
            const patientId = Number(file.patient_id)
            const fileId = Number(file.id)
            const sourceName = safeFileName(file.file_name, `patient-file-${fileId || 'unknown'}`)
            const archiveName = `patient_files/${patientId || 'unassigned'}/${fileId || 'unknown'}-${sourceName}`

            fileManifest.push({
                id: fileId,
                patient_id: patientId,
                file_name: file.file_name,
                mime_type: file.mime_type,
                file_size: file.file_size,
                storage_backend: file.storage_backend,
                storage_key: file.storage_key,
                created_at: file.created_at,
                analysis_evidence: file.analysis_evidence,
                archive_path: data ? archiveName : null,
                export_status: data ? 'included' : 'metadata-only',
            })

            if (data) {
                zip.file(archiveName, Buffer.isBuffer(data) ? data : Buffer.from(data))
            }
        }
        zip.file('patient_files.csv', rowsToCsv(fileManifest))
    }

    const exportedAt = new Date().toISOString()
    const counts = {
        patients: patients.length,
        cases: related.cases?.length || 0,
        appointments: related.appointments?.length || 0,
        notes: related.notes?.length || 0,
        transcriptions: related.transcripts?.length || 0,
        files: related.files?.length || 0,
    }
    const manifest = {
        format: 'practice-manager-patient-export',
        version: PATIENT_EXPORT_FORMAT_VERSION,
        exportedAt,
        domain,
        options,
        counts,
        backup: rawOptions.backup === true,
        recordFingerprint: rawOptions.recordFingerprint || null,
    }
    zip.file('manifest.json', `${JSON.stringify(manifest, null, 2)}\n`)

    const zipBuffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
    })

    return { zipBuffer, manifest }
}
