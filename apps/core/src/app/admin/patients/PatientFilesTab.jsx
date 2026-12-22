'use client'

import { PatientUploadedFilesPanel } from './PatientPageParts'
export default function PatientFilesTab({
    onDeletePatientFile,
    onDownloadPatientFile,
    onExtractPatientFileText,
    onPreviewPatientFile,
    onUploadPatientFile,
    patientFileDeletingId,
    patientFileUploading,
    patientFiles,
    patientFilesError,
    patientFilesLoading,
}) {
    return (
        <PatientUploadedFilesPanel
            files={patientFiles}
            loading={patientFilesLoading}
            uploading={patientFileUploading}
            deletingId={patientFileDeletingId}
            error={patientFilesError}
            onUpload={onUploadPatientFile}
            onPreview={onPreviewPatientFile}
            onExtractText={onExtractPatientFileText}
            onDownload={onDownloadPatientFile}
            onDelete={onDeletePatientFile}
        />
    )
}
