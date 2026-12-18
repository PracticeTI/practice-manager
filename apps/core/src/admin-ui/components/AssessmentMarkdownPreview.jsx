'use client'

import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { normalizeAssessmentMarkdown } from '@/lib/assessmentMarkdown'

const ASSESSMENT_MARKDOWN_COMPONENTS = {
    h1: ({ children }) => <h1 className="mt-5 text-xl font-bold text-gray-900 first:mt-0">{children}</h1>,
    h2: ({ children }) => <h2 className="mt-5 border-b border-gray-200 pb-1 text-lg font-bold text-gray-900 first:mt-0">{children}</h2>,
    h3: ({ children }) => <h3 className="mt-4 text-base font-semibold text-gray-900 first:mt-0">{children}</h3>,
    h4: ({ children }) => <h4 className="mt-4 text-sm font-semibold text-gray-900 first:mt-0">{children}</h4>,
    p: ({ children }) => <p className="mt-2 text-sm leading-6 text-gray-800 first:mt-0">{children}</p>,
    ul: ({ children }) => <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-gray-800">{children}</ul>,
    ol: ({ children }) => <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-gray-800">{children}</ol>,
    blockquote: ({ children }) => <blockquote className="mt-3 border-l-4 border-gray-200 pl-3 text-sm text-gray-700">{children}</blockquote>,
    table: ({ children }) => (
        <div className="mt-3 overflow-x-auto">
            <table className="w-full border-collapse border border-gray-300 text-sm text-gray-800">{children}</table>
        </div>
    ),
    thead: ({ children }) => <thead className="bg-gray-100">{children}</thead>,
    th: ({ children }) => <th className="border border-gray-300 px-3 py-2 text-left font-semibold align-top">{children}</th>,
    td: ({ children }) => <td className="border border-gray-300 px-3 py-2 align-top">{children}</td>,
}

export default function AssessmentMarkdownPreview({ text, className = '' }) {
    return (
        <div className={className}>
            <ReactMarkdown remarkPlugins={[remarkGfm]} components={ASSESSMENT_MARKDOWN_COMPONENTS}>
                {normalizeAssessmentMarkdown(text)}
            </ReactMarkdown>
        </div>
    )
}
