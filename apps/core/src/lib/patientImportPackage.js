import JSZip from 'jszip'
import { parseCsv } from './csv.js'
import { PATIENT_EXPORT_FORMAT_VERSION } from './patientExport.js'

export const PATIENT_EXPORT_FORMAT = 'practice-manager-patient-export'

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024
const MAX_ZIP_UNCOMPRESSED_BYTES = 250 * 1024 * 1024
const MAX_ZIP_ENTRIES = 10_000
const MAX_CSV_BYTES = 25 * 1024 * 1024
const MAX_ROWS_PER_FILE = 5000
const MAX_REPORTED_ERRORS = 50
const MAX_MANIFEST_BYTES = 1024 * 1024

const DATASET_DEFINITIONS = {
    patients: {
        fileName: 'patients.csv',
        table: 'patients',
        idKey: 'patientId',
        requiredHeaders: ['id', 'patient_name'],
        jsonColumns: new Set(['metadata']),
        dateColumns: new Set(['created_at', 'updated_at']),
        writableColumns: [
            'patient_name', 'metadata', 'external_id', 'external_source',
            'created_at', 'updated_at',
        ],
    },
    cases: {
        fileName: 'patient_cases.csv',
        table: 'patient_cases',
        idKey: 'caseId',
        requiredHeaders: ['id', 'patient_id', 'case_number'],
        jsonColumns: new Set(['metadata']),
        booleanColumns: new Set(['disable_exceeding']),
        numberColumns: new Set(['total_allocation']),
        dateColumns: new Set(['issue_date', 'expiry_date', 'referral_issue_date', 'created_at', 'updated_at']),
        writableColumns: [
            'case_number', 'status', 'case_type', 'total_allocation',
            'practitioner', 'issue_date', 'expiry_date', 'disable_exceeding',
            'referral_contact', 'referral_issue_date', 'referral_period',
            'notes', 'metadata', 'external_id', 'external_source',
            'external_patient_id', 'created_at', 'updated_at',
        ],
    },
    appointments: {
        fileName: 'appointments.csv',
        table: 'appointments',
        idKey: 'appointmentId',
        requiredHeaders: ['id', 'patient_id', 'starts_at'],
        jsonColumns: new Set(['metadata']),
        booleanColumns: new Set(['unavailable_block', 'is_group', 'is_repeating', 'archived']),
        numberColumns: new Set(['max_patients', 'price', 'tax_rate', 'case_id']),
        dateColumns: new Set([
            'starts_at', 'ends_at', 'arrived_at', 'completed_at',
            'cancelled_at', 'confirmed_at', 'created_at', 'updated_at',
        ]),
        writableColumns: [
            'external_id', 'external_source', 'patient_name',
            'external_patient_id', 'practitioner', 'external_practitioner_id',
            'service', 'external_service_id', 'location', 'external_location_id',
            'starts_at', 'ends_at', 'progress_note_status', 'patient_status',
            'unavailable_block', 'is_group', 'is_repeating', 'repeating_rule',
            'max_patients', 'price', 'unit', 'tax_type', 'tax_rate', 'notes',
            'archived', 'metadata', 'appointment_status', 'booking_source',
            'booked_by', 'arrived_at', 'completed_at', 'cancelled_at',
            'cancellation_reason', 'telehealth_url', 'timezone',
            'confirmation_status', 'confirmed_at', 'confirmation_channel',
            'case_id', 'created_at', 'updated_at',
        ],
    },
    notes: {
        fileName: 'notes.csv',
        table: 'notes',
        idKey: 'noteId',
        requiredHeaders: ['id'],
        jsonColumns: new Set(['content', 'metadata']),
        booleanColumns: new Set(['draft']),
        dateColumns: new Set(['created_at', 'updated_at']),
        writableColumns: [
            'external_id', 'external_source', 'title', 'draft', 'content',
            'content_text', 'patient_name', 'external_patient_id',
            'external_appointment_id', 'practitioner_name',
            'external_practitioner_id', 'metadata', 'created_at', 'updated_at',
        ],
    },
    transcriptions: {
        fileName: 'patient_transcriptions.csv',
        table: 'patient_transcriptions',
        idKey: 'transcriptionId',
        requiredHeaders: ['id', 'patient_id'],
        jsonColumns: new Set(['metadata']),
        numberColumns: new Set(['audio_seconds']),
        dateColumns: new Set(['created_at', 'updated_at']),
        writableColumns: [
            'status', 'source', 'title', 'meeting_external_id',
            'audio_mime_type', 'audio_seconds', 'transcript_text', 'metadata',
            'created_at', 'updated_at',
        ],
    },
}

const DATASET_BY_FILE_NAME = new Map(
    Object.entries(DATASET_DEFINITIONS).map(([key, definition]) => [
        definition.fileName,
        key,
    ])
)

const FILE_DATASET_FILE_NAME = 'patient_files.csv'
const FILE_REQUIRED_HEADERS = ['id', 'patient_id', 'file_name', 'file_size']

export class PatientImportValidationError extends Error {
    constructor(message, { status = 400 } = {}) {
        super(message)
        this.name = 'PatientImportValidationError'
        this.status = status
    }
}

function normalizeFileName(value) {
    return String(value || '').replace(/\\/g, '/').split('/').filter(Boolean).pop() || ''
}

function parseBoolean(value) {
    const text = String(value ?? '').trim().toLowerCase()
    if (!text) return null
    if (['true', 't', '1', 'yes', 'y', 'on'].includes(text)) return true
    if (['false', 'f', '0', 'no', 'n', 'off'].includes(text)) return false
    return null
}

function unescapeCsvFormula(value) {
    const text = String(value ?? '')
    return /^'[\s]*[=+\-@]|^'[\t\r\n]/.test(text) ? text.slice(1) : text
}

function parseOptionalInteger(value) {
    const text = String(value ?? '').trim()
    if (!text) return null
    const parsed = Number.parseInt(text, 10)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
}

function parseJsonCell(value, column, rowNumber, fileName) {
    const text = String(value ?? '').trim()
    if (!text) return null
    try {
        return JSON.parse(text)
    } catch {
        throw new PatientImportValidationError(
            `${fileName} row ${rowNumber}: ${column} is not valid JSON`
        )
    }
}

function parseCsvDataset(fileName, text, { allowEmpty = false } = {}) {
    if (Buffer.byteLength(text, 'utf8') > MAX_CSV_BYTES) {
        throw new PatientImportValidationError(`${fileName} is larger than the supported CSV limit`)
    }

    if (allowEmpty && text.trim() === '') {
        return { headers: [], rows: [] }
    }

    const parsedRows = parseCsv(text)
    if (parsedRows.length === 0) {
        throw new PatientImportValidationError(`${fileName} is empty`)
    }

    const headers = parsedRows[0].map((header) => String(header || '').trim().toLowerCase())
    const duplicate = headers.find((header, index) => header && headers.indexOf(header) !== index)
    if (duplicate) {
        throw new PatientImportValidationError(`${fileName} contains duplicate header "${duplicate}"`)
    }

    const rows = parsedRows.slice(1)
    if (rows.length > MAX_ROWS_PER_FILE) {
        throw new PatientImportValidationError(
            `${fileName} contains ${rows.length} rows; the maximum is ${MAX_ROWS_PER_FILE}`
        )
    }

    return {
        headers,
        rows: rows.map((cells, index) => {
            const value = {}
            headers.forEach((header, columnIndex) => {
                if (header) value[header] = cells[columnIndex] ?? ''
            })
            return { rowNumber: index + 2, value }
        }),
    }
}

function requireHeaders(dataset, requiredHeaders, fileName) {
    const missing = requiredHeaders.filter((header) => !dataset.headers.includes(header))
    if (missing.length > 0) {
        throw new PatientImportValidationError(
            `${fileName} is missing required column${missing.length === 1 ? '' : 's'}: ${missing.join(', ')}`
        )
    }
}

function classifyCsvFile(name, text) {
    const fileName = normalizeFileName(name).toLowerCase()
    const datasetKey = DATASET_BY_FILE_NAME.get(fileName)
    if (datasetKey) return { kind: 'dataset', datasetKey, fileName: DATASET_DEFINITIONS[datasetKey].fileName }
    if (fileName === FILE_DATASET_FILE_NAME) return { kind: 'files', fileName: FILE_DATASET_FILE_NAME }

    const parsed = parseCsv(text)
    const headers = new Set((parsed[0] || []).map((header) => String(header || '').trim().toLowerCase()))
    if (headers.has('patient_name') && headers.has('domain') && !headers.has('case_number')) {
        return { kind: 'dataset', datasetKey: 'patients', fileName: DATASET_DEFINITIONS.patients.fileName }
    }
    if (headers.has('case_number') && headers.has('total_allocation')) {
        return { kind: 'dataset', datasetKey: 'cases', fileName: DATASET_DEFINITIONS.cases.fileName }
    }
    if (headers.has('starts_at') && headers.has('appointment_status')) {
        return { kind: 'dataset', datasetKey: 'appointments', fileName: DATASET_DEFINITIONS.appointments.fileName }
    }
    if (headers.has('content_text') && headers.has('external_appointment_id')) {
        return { kind: 'dataset', datasetKey: 'notes', fileName: DATASET_DEFINITIONS.notes.fileName }
    }
    if (headers.has('transcript_text') && headers.has('meeting_external_id')) {
        return { kind: 'dataset', datasetKey: 'transcriptions', fileName: DATASET_DEFINITIONS.transcriptions.fileName }
    }
    if (headers.has('archive_path') && headers.has('export_status')) {
        return { kind: 'files', fileName: FILE_DATASET_FILE_NAME }
    }

    throw new PatientImportValidationError(
        `"${normalizeFileName(name)}" is not a recognised Practice Manager export CSV`
    )
}

function parseManifest(text) {
    let manifest
    try {
        manifest = JSON.parse(text)
    } catch {
        throw new PatientImportValidationError('The ZIP manifest is not valid JSON')
    }

    if (manifest?.format !== PATIENT_EXPORT_FORMAT) {
        throw new PatientImportValidationError('The ZIP is not a Practice Manager patient export')
    }
    if (manifest?.version !== PATIENT_EXPORT_FORMAT_VERSION) {
        throw new PatientImportValidationError(
            `Unsupported patient export version ${String(manifest?.version ?? 'unknown')}`
        )
    }
    return manifest
}

async function parseCsvDocuments(documents, { manifest = null, assets = new Map() } = {}) {
    const datasets = {}
    let files = null
    const sourceDomains = new Set()

    for (const document of documents) {
        const classified = classifyCsvFile(document.name, document.text)
        const countKey = classified.kind === 'files'
            ? 'files'
            : classified.datasetKey === 'transcriptions'
                ? 'transcriptions'
                : classified.datasetKey
        const allowEmpty = Boolean(
            manifest
            && Number(manifest.counts?.[countKey]) === 0
            && document.text.trim() === ''
        )
        const dataset = parseCsvDataset(classified.fileName, document.text, { allowEmpty })
        dataset.rows.forEach((row) => {
            const domain = String(row.value.domain || '').trim().toLowerCase()
            if (domain) sourceDomains.add(domain)
        })
        if (classified.kind === 'files') {
            if (files) throw new PatientImportValidationError('patient_files.csv was supplied more than once')
            if (!allowEmpty) requireHeaders(dataset, FILE_REQUIRED_HEADERS, classified.fileName)
            files = dataset
            continue
        }

        const definition = DATASET_DEFINITIONS[classified.datasetKey]
        if (!allowEmpty) requireHeaders(dataset, definition.requiredHeaders, classified.fileName)
        if (datasets[classified.datasetKey]) {
            throw new PatientImportValidationError(`${classified.fileName} was supplied more than once`)
        }
        datasets[classified.datasetKey] = dataset
    }

    if (Object.keys(datasets).length === 0 && !files) {
        throw new PatientImportValidationError('No supported export CSV files were provided')
    }
    const manifestDomain = String(manifest?.domain || '').trim().toLowerCase()
    if (manifestDomain) sourceDomains.add(manifestDomain)
    if (sourceDomains.size > 1) {
        throw new PatientImportValidationError('The selected CSV files came from different source practices')
    }

    return {
        manifest,
        sourceNamespace: `domain:${[...sourceDomains][0] || 'individual-export'}`,
        datasets,
        files,
        assets,
        fileNames: documents.map((document) => normalizeFileName(document.name)),
    }
}

async function readZipEntryBytes(entry, budget, maxBytes) {
    return new Promise((resolve, reject) => {
        const chunks = []
        let total = 0
        const stream = entry.internalStream('uint8array')
        let settled = false
        const fail = (error) => {
            if (settled) return
            settled = true
            reject(error)
        }

        stream.on('data', (chunk) => {
            if (settled) return
            const bytes = Buffer.from(chunk)
            total += bytes.length
            budget.remaining -= bytes.length
            if (total > maxBytes || budget.remaining < 0) {
                chunks.length = 0
                stream.pause()
                fail(new PatientImportValidationError(
                    total > maxBytes
                        ? `${entry.name} expands beyond its supported size limit`
                        : 'The ZIP expands beyond the 250 MB import limit'
                ))
                return
            }
            chunks.push(bytes)
        })
        stream.on('error', () => fail(new PatientImportValidationError('The uploaded ZIP could not be decompressed')))
        stream.on('end', () => {
            if (settled) return
            settled = true
            resolve(Buffer.concat(chunks, total))
        })
        stream.resume()
    })
}

/**
 * Validate and unpack uploaded Practice Manager exports without writing data.
 * `files` entries are { name, buffer }.
 */
export async function parsePatientImportUpload(files) {
    const uploads = (Array.isArray(files) ? files : []).filter(Boolean)
    if (uploads.length === 0) throw new PatientImportValidationError('Choose a ZIP or CSV file to import')

    const totalBytes = uploads.reduce((sum, file) => sum + Number(file.buffer?.length || 0), 0)
    if (totalBytes > MAX_UPLOAD_BYTES) {
        throw new PatientImportValidationError('The selected files exceed the 25 MB import limit')
    }

    const zipUploads = uploads.filter((file) => normalizeFileName(file.name).toLowerCase().endsWith('.zip'))
    if (zipUploads.length > 1 || (zipUploads.length === 1 && uploads.length !== 1)) {
        throw new PatientImportValidationError('Import one ZIP at a time, without additional CSV files')
    }

    if (zipUploads.length === 1) {
        let zip
        try {
            zip = await JSZip.loadAsync(zipUploads[0].buffer, { createFolders: false })
        } catch {
            throw new PatientImportValidationError('The uploaded ZIP could not be read')
        }

        const entries = Object.values(zip.files).filter((entry) => !entry.dir)
        if (entries.length > MAX_ZIP_ENTRIES) {
            throw new PatientImportValidationError('The ZIP contains too many files')
        }
        const manifestEntry = zip.file('manifest.json')
        if (!manifestEntry) throw new PatientImportValidationError('The ZIP is missing manifest.json')
        const budget = { remaining: MAX_ZIP_UNCOMPRESSED_BYTES }
        const manifestBuffer = await readZipEntryBytes(
            manifestEntry,
            budget,
            MAX_MANIFEST_BYTES
        )
        const manifest = parseManifest(manifestBuffer.toString('utf8'))
        const documents = []
        const assets = new Map()

        for (const entry of entries) {
            const path = entry.name.replace(/^\.?\//, '')
            if (path === 'manifest.json') continue
            const baseName = normalizeFileName(path).toLowerCase()
            if (!path.startsWith('patient_files/') && baseName.endsWith('.csv')) {
                const bytes = await readZipEntryBytes(entry, budget, MAX_CSV_BYTES)
                documents.push({ name: path, text: bytes.toString('utf8') })
            } else {
                assets.set(
                    path,
                    await readZipEntryBytes(entry, budget, MAX_ZIP_UNCOMPRESSED_BYTES)
                )
            }
        }

        return parseCsvDocuments(documents, { manifest, assets })
    }

    const documents = uploads.map((file) => {
        const name = normalizeFileName(file.name)
        if (!name.toLowerCase().endsWith('.csv')) {
            throw new PatientImportValidationError(`"${name}" is not a CSV or ZIP file`)
        }
        if (Number(file.buffer?.length || 0) > MAX_CSV_BYTES) {
            throw new PatientImportValidationError(`${name} is larger than the supported CSV limit`)
        }
        return { name, text: file.buffer.toString('utf8') }
    })

    return parseCsvDocuments(documents)
}

function parseRowValue(definition, column, value, row) {
    if (definition.jsonColumns.has(column)) {
        return parseJsonCell(unescapeCsvFormula(value), column, row.rowNumber, definition.fileName)
    }
    const text = unescapeCsvFormula(value)
    if (text === '') return null
    if (definition.booleanColumns?.has(column)) {
        const parsed = parseBoolean(text)
        if (parsed === null) {
            throw new PatientImportValidationError(
                `${definition.fileName} row ${row.rowNumber}: ${column} is not a boolean`
            )
        }
        return parsed
    }
    if (definition.numberColumns?.has(column)) {
        const parsed = Number(text)
        if (!Number.isFinite(parsed)) {
            throw new PatientImportValidationError(
                `${definition.fileName} row ${row.rowNumber}: ${column} is not a number`
            )
        }
        return parsed
    }
    return text
}

function rowWithDefinition(definition, row) {
    const value = {}
    definition.writableColumns.forEach((column) => {
        if (Object.prototype.hasOwnProperty.call(row.value, column)) {
            value[column] = parseRowValue(definition, column, row.value[column], row)
        }
    })
    return value
}

function parseJsonValue(value) {
    if (value === null || value === undefined || value === '') return null
    if (typeof value === 'object') return value
    try {
        const parsed = JSON.parse(value)
        return parsed && typeof parsed === 'object' ? parsed : null
    } catch {
        return null
    }
}

function addImportProvenance(metadata, definition, sourceId, manifest, sourceNamespace) {
    const base = parseJsonValue(metadata) || {}
    return {
        ...base,
        practiceManagerImport: {
            format: PATIENT_EXPORT_FORMAT,
            version: PATIENT_EXPORT_FORMAT_VERSION,
            sourceId: String(sourceId),
            sourceNamespace,
            entity: definition.idKey,
            exportedAt: manifest?.exportedAt || null,
        },
    }
}

function stableSort(value) {
    if (Array.isArray(value)) return value.map(stableSort)
    if (value && typeof value === 'object') {
        return Object.keys(value).sort().reduce((result, key) => {
            result[key] = stableSort(value[key])
            return result
        }, {})
    }
    return value
}

function comparable(column, value, definition) {
    if (value === null || value === undefined || value === '') return null
    if (definition.jsonColumns?.has(column)) return JSON.stringify(stableSort(parseJsonValue(value)))
    if (definition.booleanColumns?.has(column)) return parseBoolean(value)
    if (definition.numberColumns?.has(column)) return Number(value)
    if (definition.dateColumns.has(column)) {
        const date = value instanceof Date ? value : new Date(String(value))
        return Number.isNaN(date.getTime()) ? String(value) : date.toISOString()
    }
    return String(value)
}

function changedColumns(existing, incoming, definition) {
    const columns = [...definition.writableColumns]
    if (definition.table !== 'patients' && !columns.includes('patient_id')) {
        columns.push('patient_id')
    }
    return columns.filter((column) => {
        if (!Object.prototype.hasOwnProperty.call(incoming, column)) return false
        return comparable(column, existing?.[column], definition)
            !== comparable(column, incoming[column], definition)
    })
}

function externalKey(row) {
    const id = String(row?.external_id ?? '').trim()
    const source = String(row?.external_source ?? '').trim().toLowerCase()
    return id && source ? `${source}:${id}` : null
}

function provenanceId(row, idKey, sourceNamespace) {
    const metadata = parseJsonValue(row?.metadata)
    const marker = metadata?.practiceManagerImport
    return marker?.entity === idKey
        && marker?.sourceNamespace === sourceNamespace
        ? String(marker.sourceId || '')
        : ''
}

function buildIndexes(rows, idKey, sourceNamespace) {
    const bySourceId = new Map()
    const byExternal = new Map()
    const byId = new Map()
    for (const row of rows || []) {
        const id = parseOptionalInteger(row?.id)
        if (!id) continue
        byId.set(id, row)
        const sourceId = provenanceId(row, idKey, sourceNamespace)
        if (sourceId) bySourceId.set(sourceId, row)
        const key = externalKey(row)
        if (key) byExternal.set(key, row)
    }
    return { bySourceId, byExternal, byId }
}

function buildPatientTargetIndexes(rows, sourceNamespace) {
    const indexes = buildIndexes(rows, 'patientId', sourceNamespace)
    indexes.byNameCandidates = new Map()
    indexes.byExternalIdCandidates = new Map()
    indexes.byName = new Map()
    indexes.byExternalId = new Map()
    for (const row of rows || []) {
        const id = parseOptionalInteger(row?.id)
        if (id) {
            registerTargetPatient(indexes, row, id)
        }
    }
    return indexes
}

function patientNameKeys(value) {
    const full = String(value || '').trim().toLowerCase().replace(/\s+/g, ' ')
    if (!full) return []
    const base = full.split(' - ')[0].trim()
    return base && base !== full ? [full, base] : [full]
}

function registerTargetPatient(patientIndexes, row, id) {
    const targetId = parseOptionalInteger(id)
    if (!targetId) return

    for (const name of patientNameKeys(row?.patient_name)) {
        const bucket = patientIndexes.byNameCandidates.get(name) || new Set()
        bucket.add(targetId)
        patientIndexes.byNameCandidates.set(name, bucket)
    }
    const externalId = String(row?.external_id || '').trim()
    if (externalId) {
        const bucket = patientIndexes.byExternalIdCandidates.get(externalId) || new Set()
        bucket.add(targetId)
        patientIndexes.byExternalIdCandidates.set(externalId, bucket)
    }

    patientIndexes.byName = new Map(
        [...patientIndexes.byNameCandidates].filter(([, ids]) => ids.size === 1).map(([name, ids]) => [name, [...ids][0]])
    )
    patientIndexes.byExternalId = new Map(
        [...patientIndexes.byExternalIdCandidates].filter(([, ids]) => ids.size === 1).map(([externalId, ids]) => [externalId, [...ids][0]])
    )
}

function resolveImportedPatientId(row, patientIndexes, sourcePatientId) {
    if (sourcePatientId) {
        const byOrigin = patientIndexes.bySourceId.get(String(sourcePatientId))
        if (byOrigin?.id) return Number(byOrigin.id)
    }
    const key = externalKey({
        external_id: row?.external_patient_id,
        external_source: row?.external_source,
    })
    if (key) {
        const byExternal = patientIndexes.byExternal.get(key)
        if (byExternal?.id) return Number(byExternal.id)
    }
    const externalId = String(row?.external_patient_id || '').trim()
    if (externalId) {
        const byExternalId = patientIndexes.byExternalId.get(externalId)
        if (byExternalId) return Number(byExternalId)
    }
    for (const name of patientNameKeys(row?.patient_name)) {
        const byName = patientIndexes.byName.get(name)
        if (byName) return Number(byName)
    }
    return null
}

function summaryForTable() {
    return { total: 0, inserted: 0, updated: 0, unchanged: 0, skipped: 0 }
}

function normalizeDomain(value) {
    const domain = String(value || '').trim().toLowerCase()
    if (!domain) throw new PatientImportValidationError('A target domain is required')
    return domain
}

async function loadTableRows(connection, definition, domain) {
    const columns = [
        'id',
        ...definition.writableColumns,
        ...(definition.table === 'patients' ? [] : ['patient_id']),
    ]
        .filter((column, index, all) => all.indexOf(column) === index)
    const result = await connection.query(
        `SELECT ${columns.join(', ')} FROM ${definition.table} WHERE domain = $1`,
        [domain]
    )
    return result.rows || []
}

function serializeSqlValue(column, value) {
    if (value === null || value === undefined) return null
    if ((column === 'metadata' || column === 'content') && typeof value === 'object') {
        return JSON.stringify(value)
    }
    return value
}

async function upsertDatasetRows(connection, {
    definition,
    dataset,
    domain,
    manifest,
    dryRun,
    patientIndexes = null,
    patientIdMap = new Map(),
    caseIdMap = new Map(),
    sourceToTarget = new Map(),
    sourceNamespace,
    summary,
    errors,
} = {}) {
    const existingRows = await loadTableRows(connection, definition, domain)
    const indexes = buildIndexes(existingRows, definition.idKey, sourceNamespace)
    const seenSourceIds = new Set()

    for (const row of dataset.rows) {
        summary.total += 1
        const sourceId = parseOptionalInteger(row.value.id)
        if (!sourceId) {
            errors.push({ file: definition.fileName, row: row.rowNumber, message: 'Missing record ID' })
            summary.skipped += 1
            continue
        }
        if (seenSourceIds.has(sourceId)) {
            errors.push({
                file: definition.fileName,
                row: row.rowNumber,
                message: `Duplicate record ID ${sourceId}`,
            })
            summary.skipped += 1
            continue
        }
        seenSourceIds.add(sourceId)

        let incoming
        try {
            incoming = rowWithDefinition(definition, row)
        } catch (error) {
            errors.push({ file: definition.fileName, row: row.rowNumber, message: error.message })
            summary.skipped += 1
            continue
        }

        let hasPatientReference = false
        if (definition.table !== 'patients') {
            const sourcePatientId = parseOptionalInteger(row.value.patient_id)
            hasPatientReference = Boolean(
                sourcePatientId
                || String(row.value.external_patient_id || '').trim()
                || String(row.value.patient_name || '').trim()
            )
            const targetPatientId = patientIdMap.get(sourcePatientId)
                || resolveImportedPatientId(
                    row.value,
                    patientIndexes,
                    sourcePatientId
                )
            if (!targetPatientId && hasPatientReference) {
                if (!['appointments', 'notes'].includes(definition.table)) {
                    errors.push({
                        file: definition.fileName,
                        row: row.rowNumber,
                        message: `Patient ${sourcePatientId || 'unknown'} is not present in this import or the target practice`,
                    })
                    summary.skipped += 1
                    continue
                }
            }
            incoming.patient_id = targetPatientId || null
        }

        let sourceCaseId = null
        if (definition.table === 'appointments') {
            sourceCaseId = parseOptionalInteger(row.value.case_id)
            if (sourceCaseId && !caseIdMap.has(sourceCaseId)) {
                errors.push({
                    file: definition.fileName,
                    row: row.rowNumber,
                    message: `Case ${sourceCaseId} is not present in this import or the target practice`,
                })
                summary.skipped += 1
                continue
            }
            incoming.case_id = sourceCaseId ? caseIdMap.get(sourceCaseId) : null
        }

        if (definition.jsonColumns.has('metadata')) {
            incoming.metadata = addImportProvenance(
                incoming.metadata,
                definition,
                sourceId,
                manifest,
                sourceNamespace
            )
        }

        const existing = indexes.bySourceId.get(String(sourceId))
            || indexes.byExternal.get(externalKey(incoming))
            || null
        if (existing && definition.table !== 'patients' && !hasPatientReference) {
            incoming.patient_id = existing.patient_id || null
        }
        if (existing && ['appointments', 'notes'].includes(definition.table) && !incoming.patient_id) {
            incoming.patient_id = existing.patient_id || null
        }
        if (existing && definition.table === 'appointments' && !sourceCaseId) {
            incoming.case_id = existing.case_id || null
        }
        if (existing && definition.table === 'patients') {
            registerTargetPatient(patientIndexes, incoming, existing.id)
        }

        if (!existing) {
            if (!dryRun) {
                const columns = ['domain', ...Object.keys(incoming)]
                const values = [domain, ...columns.slice(1).map((column) => serializeSqlValue(column, incoming[column]))]
                const placeholders = columns.map((_column, index) => `$${index + 1}`)
                const result = await connection.query(
                    `INSERT INTO ${definition.table} (${columns.join(', ')})
                     VALUES (${placeholders.join(', ')}) RETURNING id`,
                    values
                )
                const targetId = parseOptionalInteger(result.rows?.[0]?.id)
                if (targetId) {
                    sourceToTarget.set(sourceId, targetId)
                    if (definition.table === 'patients') {
                        registerTargetPatient(patientIndexes, incoming, targetId)
                        patientIndexes.bySourceId.set(
                            String(sourceId),
                            { ...incoming, id: targetId, domain }
                        )
                        patientIndexes.byId.set(targetId, { ...incoming, id: targetId, domain })
                    }
                }
            } else {
                const targetId = sourceToTarget.size + 1
                sourceToTarget.set(sourceId, targetId)
                if (definition.table === 'patients') {
                    registerTargetPatient(patientIndexes, incoming, targetId)
                }
            }
            summary.inserted += 1
            continue
        }

        const columns = changedColumns(existing, incoming, definition)
        if (columns.length === 0) {
            sourceToTarget.set(sourceId, Number(existing.id))
            summary.unchanged += 1
            continue
        }

        if (!dryRun) {
            await connection.query(
                `UPDATE ${definition.table}
                 SET ${columns.map((column, index) => `${column} = $${index + 1}${definition.jsonColumns.has(column) ? '::jsonb' : ''}`).join(', ')}
                 WHERE id = $${columns.length + 1} AND domain = $${columns.length + 2}`,
                [...columns.map((column) => serializeSqlValue(column, incoming[column])), existing.id, domain]
            )
        }
        sourceToTarget.set(sourceId, Number(existing.id))
        summary.updated += 1
    }
}

async function importFiles(connection, {
    dataset,
    assets,
    domain,
    dryRun,
    patientIndexes,
    patientIdMap,
    sourceNamespace,
    summary,
    errors,
}) {
    if (!dataset) return

    const existingResult = await connection.query(
        `SELECT id, patient_id, file_name, file_size, created_at, analysis_evidence
         FROM patient_files
         WHERE domain = $1`,
        [domain]
    )
    const existingRows = existingResult.rows || []
    const keyFor = (row) => [
        String(row?.patient_id || ''),
        unescapeCsvFormula(row?.file_name || ''),
        String(row?.file_size || ''),
        comparable('created_at', row?.created_at, { dateColumns: new Set(['created_at']) }) || '',
    ].join('|')
    const byKey = new Map(existingRows.map((row) => [keyFor(row), row]))

    for (const row of dataset.rows) {
        summary.total += 1
        const sourcePatientId = parseOptionalInteger(row.value.patient_id)
        const patientId = patientIdMap.get(sourcePatientId)
            || resolveImportedPatientId(
                row.value,
                patientIndexes,
                sourcePatientId
            )
        if (!patientId) {
            errors.push({
                file: FILE_DATASET_FILE_NAME,
                row: row.rowNumber,
                message: `Patient ${sourcePatientId || 'unknown'} is not present in this import or the target practice`,
            })
            summary.skipped += 1
            continue
        }

        const archivePath = String(row.value.archive_path || '').trim().replace(/^\.?\//, '')
        const bytes = archivePath ? assets.get(archivePath) : null
        if (!bytes) {
            errors.push({
                file: FILE_DATASET_FILE_NAME,
                row: row.rowNumber,
                message: 'File bytes are unavailable; files must be restored from the exported ZIP',
            })
            summary.skipped += 1
            continue
        }

        const fileName = unescapeCsvFormula(row.value.file_name)
        const fileSize = Number(row.value.file_size)
        const createdAt = row.value.created_at || null
        const analysisEvidence = parseBoolean(row.value.analysis_evidence) === true
        const key = keyFor({
            patient_id: patientId,
            file_name: fileName,
            file_size: Number.isFinite(fileSize) ? fileSize : bytes.length,
            created_at: createdAt,
        })
        const existing = byKey.get(key)

        if (existing) {
            if (!dryRun && parseBoolean(existing.analysis_evidence) !== analysisEvidence) {
                await connection.query(
                    'UPDATE patient_files SET analysis_evidence = $1 WHERE id = $2 AND domain = $3',
                    [analysisEvidence, existing.id, domain]
                )
                summary.updated += 1
            } else {
                summary.unchanged += 1
            }
            continue
        }

        if (!dryRun) {
            await connection.query(
                `INSERT INTO patient_files
                    (domain, patient_id, file_name, mime_type, file_size, file_data,
                     storage_backend, storage_key, created_at, analysis_evidence)
                 VALUES ($1, $2, $3, $4, $5, $6, 'database', NULL, $7, $8)`,
                [
                    domain,
                    patientId,
                    fileName,
                    unescapeCsvFormula(row.value.mime_type || '') || 'application/octet-stream',
                    Number.isFinite(fileSize) ? fileSize : bytes.length,
                    bytes,
                    createdAt,
                    analysisEvidence,
                ]
            )
        }
        byKey.set(key, {
            patient_id: patientId,
            file_name: fileName,
            file_size: Number.isFinite(fileSize) ? fileSize : bytes.length,
            created_at: createdAt,
            analysis_evidence: analysisEvidence,
        })
        summary.inserted += 1
    }
}

/**
 * Import a parsed Practice Manager export. The caller owns the transaction.
 */
export async function importPatientExportPackage(connection, packageData, {
    domain,
    dryRun = false,
} = {}) {
    const normalizedDomain = normalizeDomain(domain)
    const sourceNamespace = String(packageData?.sourceNamespace || 'domain:individual-export')
    const errors = []
    const warnings = []
    const pushError = (error) => {
        if (errors.length < MAX_REPORTED_ERRORS) errors.push(error)
    }

    const patientDefinition = DATASET_DEFINITIONS.patients
    const patientRows = packageData?.datasets?.patients
        ? await loadTableRows(connection, patientDefinition, normalizedDomain)
        : await connection.query('SELECT id, patient_name, metadata, external_id, external_source FROM patients WHERE domain = $1', [normalizedDomain])
            .then((result) => result.rows || [])
    const patientIndexes = buildPatientTargetIndexes(patientRows, sourceNamespace)
    const patientIdMap = new Map()
    const caseIdMap = new Map()
    const tableSummaries = {}

    if (packageData?.datasets?.appointments) {
        const caseRows = await loadTableRows(connection, DATASET_DEFINITIONS.cases, normalizedDomain)
        const existingCases = buildIndexes(caseRows, DATASET_DEFINITIONS.cases.idKey, sourceNamespace)
        for (const [sourceId, row] of existingCases.bySourceId) {
            caseIdMap.set(Number(sourceId), Number(row.id))
        }
    }

    const errorsArray = new Proxy(errors, {
        get(target, property, receiver) {
            if (property === 'push') return (...values) => values.forEach(pushError)
            return Reflect.get(target, property, receiver)
        },
    })

    const patientDataset = packageData?.datasets?.patients
    if (patientDataset) {
        const summary = summaryForTable()
        tableSummaries.patients = summary
        await upsertDatasetRows(connection, {
            definition: patientDefinition,
            dataset: patientDataset,
            domain: normalizedDomain,
            manifest: packageData.manifest,
            dryRun,
            patientIndexes,
            sourceToTarget: patientIdMap,
            sourceNamespace,
            summary,
            errors: errorsArray,
        })
        for (const [sourceId, targetId] of patientIdMap) {
            patientIndexes.bySourceId.set(String(sourceId), {
                id: targetId,
                metadata: {
                    practiceManagerImport: { entity: 'patientId', sourceId: String(sourceId) },
                },
            })
        }
    }

    for (const key of ['cases', 'appointments', 'notes', 'transcriptions']) {
        const dataset = packageData?.datasets?.[key]
        if (!dataset) continue
        const summary = summaryForTable()
        tableSummaries[key] = summary
        const map = key === 'cases' ? caseIdMap : new Map()
        await upsertDatasetRows(connection, {
            definition: DATASET_DEFINITIONS[key],
            dataset,
            domain: normalizedDomain,
            manifest: packageData.manifest,
            dryRun,
            patientIndexes,
            patientIdMap,
            caseIdMap,
            sourceToTarget: map,
            sourceNamespace,
            summary,
            errors: errorsArray,
        })
    }

    if (packageData?.files) {
        const summary = summaryForTable()
        tableSummaries.files = summary
        await importFiles(connection, {
            dataset: packageData.files,
            assets: packageData.assets,
            domain: normalizedDomain,
            dryRun,
            patientIndexes,
            patientIdMap,
            sourceNamespace,
            summary,
            errors: errorsArray,
        })
    }

    const totals = Object.values(tableSummaries).reduce((result, table) => {
        result.total += table.total
        result.inserted += table.inserted
        result.updated += table.updated
        result.unchanged += table.unchanged
        result.skipped += table.skipped
        return result
    }, summaryForTable())

    if (!packageData?.datasets?.patients && ['cases', 'transcriptions', 'files'].some((key) => tableSummaries[key])) {
        warnings.push('Patient IDs in related CSVs were matched to the target practice or a previous ZIP import.')
    }

    return {
        ...totals,
        dryRun: dryRun === true,
        errors,
        warnings,
        tables: tableSummaries,
        files: packageData?.fileNames || [],
    }
}
