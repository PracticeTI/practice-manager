/**
 * FCA cover and template assembly, owned by the jobs package because the report worker is what
 * writes the finished front pages. The builder's front-page preview imports the same module, so
 * the two cannot show different covers.
 */
export {
    FCA_DEFAULT_REPORT_PURPOSE,
    FCA_PARTICIPANT_DETAILS_HEADING,
    buildFcaCoverVariables,
    buildFcaFrontPagesPreviewMarkdown,
    buildFcaReportDetailsMarkdown,
    buildReportDetailsRows,
    buildReportDetailsTable,
    buildReportFromTemplate,
    formatAppointmentHistoryLines,
    formatAustralianDate,
    removeFcaTemplateScaffolding,
    resolveFcaCoverDefaults,
} from '@practice-manager/jobs/fcaReportTemplate'
