'use client'

import { useState } from 'react'

export default function PdfPreviewViewer({ file, originalUrl, onExtractText }) {
    const [viewMode, setViewMode] = useState('original')
    const [text, setText] = useState('')
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [metadata, setMetadata] = useState(null)

    const selectText = async () => {
        setViewMode('text')
        if (text || loading) return

        setLoading(true)
        setError('')
        try {
            const result = await onExtractText(file)
            setText(String(result?.text || ''))
            setMetadata(result || null)
        } catch (extractError) {
            setError(extractError?.message || 'Failed to extract text from this PDF')
        } finally {
            setLoading(false)
        }
    }

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <div className="mb-3 flex items-center justify-end">
                <div className="inline-flex rounded-md border border-gray-300 bg-white p-0.5" role="group" aria-label="PDF view">
                    <button
                        type="button"
                        onClick={() => setViewMode('original')}
                        aria-pressed={viewMode === 'original'}
                        className={`rounded px-3 py-1.5 text-xs font-medium ${viewMode === 'original' ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-50'}`}
                    >
                        Original
                    </button>
                    <button
                        type="button"
                        onClick={selectText}
                        aria-pressed={viewMode === 'text'}
                        className={`rounded px-3 py-1.5 text-xs font-medium ${viewMode === 'text' ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-50'}`}
                    >
                        Text
                    </button>
                </div>
            </div>

            {viewMode === 'original' ? (
                <iframe
                    src={originalUrl}
                    title={file?.file_name || 'PDF preview'}
                    className="h-[70vh] w-full rounded-md border border-gray-200 bg-white"
                />
            ) : (
                <div className="min-h-[70vh] rounded-md border border-gray-200 bg-white">
                    {loading ? (
                        <p className="py-12 text-center text-sm text-gray-500">Extracting PDF text...</p>
                    ) : error ? (
                        <p className="m-4 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">{error}</p>
                    ) : text ? (
                        <>
                            {metadata?.truncated ? (
                                <p className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
                                    This text preview is truncated. Download the original PDF to read the complete document.
                                </p>
                            ) : null}
                            <pre className="whitespace-pre-wrap break-words p-4 text-xs leading-5 text-gray-800">{text}</pre>
                        </>
                    ) : (
                        <p className="py-12 text-center text-sm text-gray-500">No text could be extracted from this PDF.</p>
                    )}
                </div>
            )}
        </div>
    )
}
