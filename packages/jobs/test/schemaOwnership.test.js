import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'

import { ensureAnalysisQueueTable } from '../src/jobs/analysisQueue.js'
import { ensureBillingQueueTable } from '../src/jobs/billingQueue.js'
import { ensureEmailQueueTable } from '../src/jobs/emailQueue.js'
import { ensureEquipmentSourcerQueueTable } from '../src/jobs/equipmentSourcerQueue.js'
import { ensureReportQueueTable } from '../src/jobs/reportQueue.js'
import { ensureScribeQueueTable } from '../src/jobs/scribeQueue.js'

test('queue ensure compatibility helpers never query the database', async () => {
    const connection = {
        query() {
            throw new Error('runtime code must not issue schema queries')
        },
        execute() {
            throw new Error('runtime code must not issue schema queries')
        },
    }

    await Promise.all([
        ensureAnalysisQueueTable(connection, 'postgresql', 'patient_analysis_jobs'),
        ensureBillingQueueTable(connection, 'postgresql', 'patient_billing_jobs'),
        ensureEmailQueueTable(connection, 'postgresql', 'outbound_messages'),
        ensureEquipmentSourcerQueueTable(connection, 'postgresql', 'patient_equipment_sourcer_jobs'),
        ensureReportQueueTable(connection, 'postgresql', 'patient_report_jobs'),
        ensureScribeQueueTable(connection, 'postgresql', 'patient_transcript_scribe_jobs'),
    ])
})

test('jobs source contains no runtime schema DDL', async () => {
    const src = new URL('../src/', import.meta.url)
    const files = []
    const visit = async (directory) => {
        for (const entry of await readdir(directory, { withFileTypes: true })) {
            const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
            if (entry.isDirectory()) await visit(path)
            else if (entry.name.endsWith('.js')) files.push(path)
        }
    }
    await visit(src)

    const ddl = /\b(?:CREATE\s+(?:TABLE|UNIQUE\s+INDEX|INDEX|POLICY)|ALTER\s+TABLE|DROP\s+POLICY)\b/i
    for (const file of files) {
        assert.doesNotMatch(await readFile(file, 'utf8'), ddl, file.pathname)
    }
})

test('queue ensure compatibility helpers validate custom identifiers', async () => {
    await assert.rejects(
        () => ensureEmailQueueTable({}, 'postgresql', 'outbound_messages; DROP TABLE patients'),
        /safe SQL identifier/
    )
})
