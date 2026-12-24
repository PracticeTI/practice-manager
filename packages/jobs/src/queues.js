/**
 * Queue-table helpers.
 *
 * Queue table compatibility helpers. Schema is migration-owned; the exported ensure
 * functions only retain identifier validation for existing callers.
 */

export { ensureReportQueueTable, resolveReportQueueTableName, reportQueueAvailable } from './jobs/reportQueue.js'
export { ensureAnalysisQueueTable, analysisQueueAvailable } from './jobs/analysisQueue.js'
export { ensureBillingQueueTable, billingQueueAvailable } from './jobs/billingQueue.js'
export { ensureScribeQueueTable, ensureScribeQueueTableForCurrentDb } from './jobs/scribeQueue.js'
export { ensureEmailQueueTable } from './jobs/emailQueue.js'
export { ensureInboundEmailTable } from './jobs/inboundEmailWorker.js'
export { ensureEquipmentSourcerQueueTable, equipmentSourcerQueueAvailable } from './jobs/equipmentSourcerQueue.js'
