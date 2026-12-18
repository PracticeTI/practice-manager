function object(value) {
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
}

export function resolveFcaReportExportOptions(report, fallbackReportTypeId = '') {
    const source = object(report?.sourceMetadata)
    const metadata = object(source.metadata)
    const candidates = [
        source.builderState?.ndisFca?.formData,
        metadata.builderState?.ndisFca?.formData,
        source.reportBuilder?.ndisFca?.formData,
    ]
    const formData = candidates.find((candidate) => candidate && typeof candidate === 'object' && !Array.isArray(candidate))
    const context = object(formData?.fcaReportContext)
    const reportOutput = object(source.reportOutput)
    const includeTableOfContents = typeof reportOutput.includeTableOfContents === 'boolean'
        ? reportOutput.includeTableOfContents
        : context.includeTableOfContents

    const reportTypeId = String(
        fallbackReportTypeId
        || metadata.reportTypeId
        || metadata.reportType
        || source.reportTypeId
        || source.reportType
        || ''
    ).trim()

    return {
        report_type_id: reportTypeId || undefined,
        ...(typeof includeTableOfContents === 'boolean'
            ? { include_table_of_contents: includeTableOfContents }
            : {}),
    }
}
