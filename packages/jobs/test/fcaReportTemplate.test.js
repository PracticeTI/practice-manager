import test from 'node:test'
import assert from 'node:assert/strict'
import {
    FCA_DEFAULT_REPORT_PURPOSE,
    buildFcaCoverVariables,
    buildFcaFrontPagesPreviewMarkdown,
    buildFcaReportDetailsMarkdownFromRows,
    buildReportDetailsRows,
    buildReportFromTemplate,
    formatAppointmentHistoryLines,
    formatAustralianDate,
    removeFcaTemplateScaffolding,
    resolveFcaCoverDefaults,
} from '../src/jobs/fcaReportTemplate.js'

const COVER_TEMPLATE = [
    '<p data-cover-line="name">{{patient_name}}</p>',
    '',
    '> [!notice]',
    '> **Prepared for the National Disability Insurance Agency**',
    '>',
    '> {{report_purpose}}',
    '',
    '<p data-cover-line="provider">{{assessor_name}} · {{assessor_credentials}}</p>',
    '',
    '<p data-cover-line="practice">{{provider_contact}}</p>',
    '',
    '<p data-cover-line="practice">Report date: {{report_date}}</p>',
    '',
    '<div data-page-break></div>',
    '',
    '## Clinical Draft Notice',
    '',
    'This report is a clinical draft.',
    '',
    '## Generated Report Body',
    '',
    '{{generated_report_body}}',
].join('\n')

test('Australian date formatting accepts ISO and Australian entries', () => {
    assert.equal(formatAustralianDate('1961-10-28'), '28/10/1961')
    assert.equal(formatAustralianDate('28/10/1961'), '28/10/1961')
    assert.equal(formatAustralianDate('28 October 1961'), '28/10/1961')
    assert.equal(formatAustralianDate('1961-02-30'), '1961-02-30')
    assert.equal(formatAustralianDate(''), '')
})

test('FCA cover defaults read the report header line and provider details', () => {
    const defaults = resolveFcaCoverDefaults({
        reportConfig: {
            reportHeaderText: "Kate O'Callaghan • Occupational Therapist • AHPRA registered",
            providerDetails: 'Kate O’Callaghan\nSouth East OT',
        },
    })

    assert.equal(defaults.assessorName, "Kate O'Callaghan")
    assert.equal(defaults.assessorCredentials, 'Occupational Therapist · AHPRA registered')
    assert.equal(defaults.reportPurpose, FCA_DEFAULT_REPORT_PURPOSE)
})

test('FCA cover defaults fall back to the provider name and prefer explicit settings', () => {
    const fromProvider = resolveFcaCoverDefaults({
        reportConfig: { providerDetails: 'Kate O’Callaghan\nSouth East OT' },
    })
    assert.equal(fromProvider.assessorName, 'Kate O’Callaghan')
    assert.equal(fromProvider.assessorCredentials, '')

    const explicit = resolveFcaCoverDefaults({
        reportConfig: {
            reportHeaderText: "Kate O'Callaghan • Occupational Therapist • AHPRA registered",
            fcaAssessorName: 'Amelia Brooks',
            fcaAssessorCredentials: 'Senior Occupational Therapist',
            fcaReportPurpose: 'Review of funded supports',
        },
    })
    assert.equal(explicit.assessorName, 'Amelia Brooks')
    assert.equal(explicit.assessorCredentials, 'Senior Occupational Therapist')
    assert.equal(explicit.reportPurpose, 'Review of funded supports')
})

test('cover variables let this report run override the practice defaults', () => {
    const variables = buildFcaCoverVariables({
        builderFormData: {
            assessorName: 'Amelia Brooks',
            assessorCredentials: '',
            reportPurpose: 'Plan reassessment',
        },
        reportConfig: {
            reportHeaderText: "Kate O'Callaghan • Occupational Therapist • AHPRA registered",
        },
    })

    assert.equal(variables.assessor_name, 'Amelia Brooks')
    // An empty per-report value keeps the practice default rather than blanking the cover.
    assert.equal(variables.assessor_credentials, 'Occupational Therapist · AHPRA registered')
    assert.equal(variables.report_purpose, 'Plan reassessment')
})

test('the FCA cover renders the assessor and purpose tokens', () => {
    const markdown = buildReportFromTemplate({
        templateContent: COVER_TEMPLATE,
        generatedReportMarkdown: '## 1. Executive Summary\n\nBody.',
        variableMap: {
            patient_name: 'Justin McAdam',
            assessor_name: 'Amelia Brooks',
            assessor_credentials: 'Senior Occupational Therapist',
            report_purpose: 'Review of funded supports',
        },
    })

    assert.match(markdown, /<p data-cover-line="name">Justin McAdam<\/p>/)
    assert.match(markdown, /<p data-cover-line="provider">Amelia Brooks · Senior Occupational Therapist<\/p>/)
    assert.doesNotMatch(markdown, /<strong>/)
    assert.match(markdown, /Review of funded supports/)
    assert.doesNotMatch(markdown, /\{\{assessor_name\}\}|\{\{assessor_credentials\}\}|\{\{report_purpose\}\}/)
})

test('an empty credentials value does not leave a dangling separator on the cover', () => {
    const markdown = buildReportFromTemplate({
        templateContent: COVER_TEMPLATE,
        generatedReportMarkdown: 'Body.',
        variableMap: {
            patient_name: 'Justin McAdam',
            assessor_name: 'Amelia Brooks',
            assessor_credentials: '',
            report_purpose: FCA_DEFAULT_REPORT_PURPOSE,
        },
    })

    assert.match(markdown, /<p data-cover-line="provider">Amelia Brooks<\/p>/)
    assert.doesNotMatch(markdown, /Amelia Brooks ·/)
})

test('the front pages preview assembles the template cover and drops the draft scaffolding', () => {
    const markdown = buildFcaFrontPagesPreviewMarkdown({
        templateContent: COVER_TEMPLATE,
        patientName: 'Justin McAdam',
        ndisNumber: '431874971',
        providerDetails: 'Kate O’Callaghan\nSouth East OT\nkate@southeastot.com.au',
        reportDate: '2026-12-14',
        builderFormData: {
            assessorName: 'Amelia Brooks',
            assessorCredentials: 'Senior Occupational Therapist',
            reportPurpose: 'Plan reassessment',
        },
        reportConfig: {
            reportHeaderText: "Kate O'Callaghan • Occupational Therapist • AHPRA registered",
        },
        generatedBody: '## Participant Information\n\nBody.',
    })

    assert.match(markdown, /<p data-cover-line="name">Justin McAdam<\/p>/)
    assert.match(markdown, /Plan reassessment/)
    assert.match(markdown, /Senior Occupational Therapist/)
    assert.match(markdown, /<p data-cover-line="practice">South East OT · kate@southeastot\.com\.au<\/p>/)
    assert.doesNotMatch(markdown, /Kate O’Callaghan · South East OT/)
    assert.match(markdown, /Report date: 14\/12\/2026/)
    assert.match(markdown, /## Participant Information/)
    assert.doesNotMatch(markdown, /Clinical Draft Notice|Generated Report Body/)
})

test('the front pages preview uses the report-details table when no draft body is supplied', () => {
    const markdown = buildFcaFrontPagesPreviewMarkdown({
        templateContent: COVER_TEMPLATE,
        patientName: 'Justin McAdam',
        ndisNumber: '431874971',
        providerDetails: 'Kate O’Callaghan\nSouth East OT',
        reportDate: '2026-12-14',
        builderFormData: {
            assessorName: 'Amelia Brooks',
            assessorCredentials: 'Senior Occupational Therapist',
            reportPurpose: 'Plan reassessment',
            diagnosisSummary: 'Myotonic Dystrophy Type 1',
        },
        reportConfig: {},
        participantIdentity: {
            participantName: 'Justin McAdam',
            ndisNumber: '431874971',
            dateOfBirth: '1961-10-28',
            address: '29 Alderford Dr',
        },
        practiceName: 'South East OT',
    })

    assert.match(markdown, /\| Item \| Detail \|/)
    assert.match(markdown, /^## Participant and assessment details$/m)
    assert.match(markdown, /\| Participant \| Justin McAdam \|/)
    assert.match(markdown, /\| Assessing occupational therapist \| Amelia Brooks, Senior Occupational Therapist<br>South East OT \|/)
    assert.doesNotMatch(markdown, /\{\{generated_report_body\}\}/)
})

test('the report-details rows include the critical page-two fields in order', () => {
    const rows = buildReportDetailsRows({
        participantIdentity: {
            participantName: 'Stored Name',
            ndisNumber: '111111111',
            dateOfBirth: '1960-01-01',
            address: 'Stored Address',
        },
        builderFormData: {
            participantName: 'Edited Name',
            ndisNumber: '431874971',
            dateOfBirth: '1961-10-28',
            address: '29 Alderford Dr, Wantirna VIC 3152',
            diagnosisSummary: 'Myotonic Dystrophy Type 1',
            secondaryDisability: 'Atrial fibrillation',
            currentNdisPlan: 'Plan 01/01/2026 to 31/12/2026',
            currentSupportSchedule: '6 hours/day: 4 hours morning + 2 hours afternoon',
            informalSupport: 'Spouse provides overnight supervision',
            planManagement: 'Plan-managed',
            supportCoordinator: 'Yes',
            assessorName: 'Amelia Brooks',
            assessorCredentials: 'Senior Occupational Therapist',
            appointmentHistory: '- 2026-09-01T02:15:00.000Z to 2026-09-01T03:45:00.000Z | OT assessment',
            fundingRequests: [{
                support: 'Core supports - personal care',
                currentSchedule: '4 hours/day',
                requestedSchedule: '20 hours/day',
                rationale: 'Assessed need',
            }],
        },
        patientName: 'Patient Row',
        practiceName: 'South East OT',
    })

    const labels = rows.map((row) => row.label)
    assert.deepEqual(labels, [
        'Participant',
        'NDIS participant number',
        'Date of birth',
        'Address',
        'Primary disability',
        'Secondary disability',
        'Current NDIS plan',
        'Currently funded core supports',
        'Support requested',
        'Informal support',
        'Plan management',
        'Support coordinator',
        'Assessing occupational therapist',
        'Assessment dates',
    ])

    const byLabel = new Map(rows.map((row) => [row.label, row.value]))
    assert.equal(byLabel.get('Participant'), 'Edited Name')
    assert.equal(byLabel.get('NDIS participant number'), '431874971')
    assert.equal(byLabel.get('Date of birth'), '28/10/1961')
    assert.equal(byLabel.get('Address'), '29 Alderford Dr, Wantirna VIC 3152')
    assert.equal(byLabel.get('Secondary disability'), 'Atrial fibrillation')
    assert.equal(byLabel.get('Current NDIS plan'), 'Plan 01/01/2026 to 31/12/2026')
    assert.equal(byLabel.get('Currently funded core supports'), '6 hours/day: 4 hours morning + 2 hours afternoon')
    assert.equal(
        byLabel.get('Support requested'),
        'Core supports - personal care — current: 4 hours/day; requested: 20 hours/day'
    )
    assert.equal(byLabel.get('Informal support'), 'Spouse provides overnight supervision')
    assert.equal(byLabel.get('Plan management'), 'Plan-managed')
    assert.equal(byLabel.get('Assessing occupational therapist'), 'Amelia Brooks, Senior Occupational Therapist<br>South East OT')
    assert.match(byLabel.get('Assessment dates'), /<li>01\/09\/2026, 12:15 pm – 1:45 pm · OT assessment<\/li>/)
})

test('an explicit support requested summary wins over the funding request rows', () => {
    const rows = buildReportDetailsRows({
        builderFormData: {
            supportRequested: 'Increase personal care to 20 hours/day',
            fundingRequests: [{ support: 'Core supports', requestedSchedule: '20 hours/day' }],
        },
    })

    assert.equal(rows.find((row) => row.label === 'Support requested')?.value, 'Increase personal care to 20 hours/day')
})

test('report-details rows keep unfilled fields visible as not provided', () => {
    const rows = buildReportDetailsRows({ builderFormData: {} })

    assert.equal(rows.length, 14)
    assert.equal(rows.find((row) => row.label === 'Secondary disability')?.value, 'Not provided')
    assert.equal(rows.find((row) => row.label === 'Plan management')?.value, 'Not provided')
    const markdown = buildFcaReportDetailsMarkdownFromRows(rows)
    assert.match(markdown, /\| Secondary disability \| Not provided \|/)
    assert.match(markdown, /\| Assessment dates \| Not provided \|/)
})

test('appointment history is listed one appointment per line with Australian dates', () => {
    const value = formatAppointmentHistoryLines([
        'Appointment history (dates are recorded in ISO format):',
        '- 2026-09-01T02:15:00.000Z to 2026-09-01T03:45:00.000Z | TAC & NDIS Face to Face | practitioner: Kate O’Callaghan | location: South East OT',
        '- 2026-07-27T00:45:00.000Z to 2026-07-27T02:15:00.000Z | TAC & NDIS Face to Face | practitioner: Kate O’Callaghan',
    ].join('\n'), { timeZone: 'Australia/Melbourne' })

    assert.equal(value, [
        '<ul>',
        '<li>01/09/2026, 12:15 pm – 1:45 pm · TAC &amp; NDIS Face to Face · practitioner: Kate O’Callaghan · location: South East OT</li>',
        '<li>27/07/2026, 10:45 am – 12:15 pm · TAC &amp; NDIS Face to Face · practitioner: Kate O’Callaghan</li>',
        '</ul>',
    ].join(''))
})

test('the report-details block is headed Participant and assessment details', () => {
    const markdown = buildFcaReportDetailsMarkdownFromRows([
        { label: 'Participant', value: 'Justin McAdam' },
    ])

    assert.match(markdown, /^## Participant and assessment details\n\n\| Item \| Detail \|/)
})

test('scaffolding removal keeps the report body', () => {
    const markdown = removeFcaTemplateScaffolding([
        '# Functional Capacity Assessment (NDIS)',
        '',
        '## Clinical Draft Notice',
        'This report is a clinical draft.',
        '',
        '## Generated Report Body',
        '## 1. Executive Summary',
        'Recommendation.',
    ].join('\n'))

    assert.match(markdown, /^# Functional Capacity Assessment \(NDIS\)/)
    assert.match(markdown, /## 1\. Executive Summary/)
    assert.doesNotMatch(markdown, /Clinical Draft Notice|Generated Report Body/)
})
