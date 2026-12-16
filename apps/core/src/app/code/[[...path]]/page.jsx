import Link from 'next/link'
import { notFound } from 'next/navigation'
import { ArrowLeft, ChevronRight, FileCode2, FileJson, FileText, Folder } from 'lucide-react'

import CodeTree from '@/components/code/CodeTree'
import CopyCodeButton from '@/components/code/CopyCodeButton'
import MarkdownPreview from '@/components/code/MarkdownPreview'
import { formatFileSize, loadCodeView } from '@/lib/codeBrowser'
import { codeHref } from '@/lib/codePaths'

export const dynamic = 'force-dynamic'

function snapshotLabel(snapshot) {
  const parts = []
  if (snapshot.version) parts.push(`v${snapshot.version}`)
  if (snapshot.commit) parts.push(snapshot.commit.slice(0, 7))
  return parts.join(' · ')
}

export async function generateMetadata({ params }) {
  const { path: rawSegments } = await params
  const segments = Array.isArray(rawSegments) ? rawSegments : []
  return {
    title: segments.length ? `${segments.join('/')} | Source code` : 'Practice Manager Source Code',
    description: 'Browse the public source code of practice-manager.',
  }
}

function Breadcrumbs({ rootName, segments }) {
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto whitespace-nowrap text-[13px]">
      <Link
        href="/code"
        className="shrink-0 rounded px-1.5 py-0.5 text-[#0969da] transition-colors hover:bg-[#ddf4ff] hover:underline"
      >
        {rootName}
      </Link>
      {segments.map((segment, index) => {
        const isLast = index === segments.length - 1
        const segmentPath = segments.slice(0, index + 1).join('/')
        return (
          <span key={segmentPath} className="flex shrink-0 items-center gap-0.5">
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[#8c959f]" aria-hidden="true" />
            {isLast ? (
              <span
                className="px-1.5 py-0.5 font-medium text-[#1f2328]"
                aria-current="page"
              >
                {segment}
              </span>
            ) : (
              <Link
                href={codeHref(segmentPath)}
                className="rounded px-1.5 py-0.5 text-[#0969da] transition-colors hover:bg-[#ddf4ff] hover:underline"
              >
                {segment}
              </Link>
            )}
          </span>
        )
      })}
    </nav>
  )
}

function DirectoryFileIcon({ name }) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) {
    return <FileJson className="h-4 w-4 shrink-0 text-[#59636e]" aria-hidden="true" />
  }
  if (/\.(js|jsx|mjs|cjs|ts|tsx|css|html|xml|sql|sh|yml|yaml|toml)$/.test(lower) || lower.startsWith('dockerfile')) {
    return <FileCode2 className="h-4 w-4 shrink-0 text-[#59636e]" aria-hidden="true" />
  }
  return <FileText className="h-4 w-4 shrink-0 text-[#59636e]" aria-hidden="true" />
}

function DirectoryView({ view }) {
  const { folders, files } = view.entries
  if (!folders.length && !files.length) {
    return <p className="px-4 py-6 text-sm text-[#59636e]">This directory is empty.</p>
  }

  return (
    <ul className="divide-y divide-[#d1d9e0] text-sm">
      {folders.map((folder) => (
        <li key={folder.path} className="flex items-center justify-between gap-3 px-4 py-2 hover:bg-[#f6f8fa]">
          <Link
            href={codeHref(folder.path)}
            className="flex min-w-0 items-center gap-2 text-[#0969da] hover:underline"
          >
            <Folder className="h-4 w-4 shrink-0 text-[#59636e]" aria-hidden="true" />
            <span className="truncate">{folder.name}</span>
          </Link>
          <span className="shrink-0 text-xs text-[#59636e]">Directory</span>
        </li>
      ))}
      {files.map((file) => (
        <li key={file.path} className="flex items-center justify-between gap-3 px-4 py-2 hover:bg-[#f6f8fa]">
          <Link
            href={codeHref(file.path)}
            className="flex min-w-0 items-center gap-2 text-[#0969da] hover:underline"
          >
            <DirectoryFileIcon name={file.name} />
            <span className="truncate">{file.name}</span>
          </Link>
          <span className="shrink-0 text-xs text-[#59636e]">{formatFileSize(file.size)}</span>
        </li>
      ))}
    </ul>
  )
}

function MarkdownViewToggle({ baseHref, mode }) {
  const activeClass = 'rounded bg-white px-2.5 py-1 text-[#1f2328] shadow-sm'
  const inactiveClass = 'rounded px-2.5 py-1 text-[#59636e] transition-colors hover:text-[#1f2328]'
  return (
    <div
      role="group"
      aria-label="Markdown view"
      className="inline-flex items-center rounded-md border border-[#d1d9e0] bg-[#f6f8fa] p-0.5 text-xs font-medium"
    >
      <Link
        href={baseHref}
        aria-current={mode === 'preview' ? 'true' : undefined}
        className={mode === 'preview' ? activeClass : inactiveClass}
      >
        Preview
      </Link>
      <Link
        href={`${baseHref}?view=code`}
        aria-current={mode === 'code' ? 'true' : undefined}
        className={mode === 'code' ? activeClass : inactiveClass}
      >
        Code
      </Link>
    </div>
  )
}

function FileView({ view }) {
  const lineNumbers = Array.from({ length: view.lineCount }, (_, index) => index + 1)
  const gutterWidth = `${Math.max(3, String(view.lineCount).length) + 3}ch`

  return (
    <div className="code-viewer flex min-w-0 items-stretch bg-white font-mono text-[12px] leading-[20px]">
      <div
        aria-hidden="true"
        className="shrink-0 select-none border-r border-[#d1d9e0] bg-[#f6f8fa] px-3 py-3 text-right text-[#59636e]"
        style={{ minWidth: gutterWidth }}
      >
        {lineNumbers.map((lineNumber) => (
          <div key={lineNumber}>{lineNumber}</div>
        ))}
      </div>
      <div
        id="code-content"
        className="min-w-0 flex-1 overflow-x-auto px-4 py-3"
        dangerouslySetInnerHTML={{ __html: view.codeHtml }}
      />
    </div>
  )
}

export default async function CodePage({ params, searchParams }) {
  const [{ path: rawSegments }, resolvedSearchParams] = await Promise.all([params, searchParams])
  const segments = Array.isArray(rawSegments) ? rawSegments : []
  const view = await loadCodeView({ segments })

  if (view.kind === 'notFound') notFound()

  if (view.kind === 'unavailable') {
    return (
      <main className="mx-auto max-w-3xl px-4 py-16 text-center">
        <h1 className="text-xl font-semibold text-[#1f2328]">Source code</h1>
        <p className="mt-2 text-sm text-[#59636e]">
          The source snapshot is not available in this build.
        </p>
      </main>
    )
  }

  const filePaths = view.snapshot.files.map((entry) => entry.path)
  const assetPaths = view.snapshot.assets.map((entry) => entry.path)
  const meta = snapshotLabel(view.snapshot)
  const isMarkdown = view.kind === 'file' && view.isMarkdown
  const requestedMarkdownView = typeof resolvedSearchParams?.view === 'string' ? resolvedSearchParams.view : ''
  const markdownMode = requestedMarkdownView === 'code' ? 'code' : 'preview'
  const isRootReadme = segments.length === 0 && view.kind === 'file'
  const markdownBaseHref = isRootReadme ? '/code' : codeHref(view.path)

  return (
    <main className="min-h-[70vh] bg-[#f6f8fa]">
      <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 lg:px-8">
        <header className="mb-4">
          <Link
            href="/"
            className="mb-2 inline-flex items-center gap-1 text-xs font-medium text-[#59636e] transition-colors hover:text-[#0969da]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to site
          </Link>
          <h1 className="text-xl font-semibold tracking-tight text-[#1f2328]">
            Practice Manager Source Code
          </h1>
          <p className="mt-1 text-xs text-[#59636e]">
            Public source browser{meta ? ` · ${meta}` : ''}
          </p>
        </header>

        <div className="overflow-hidden rounded-lg border border-[#d1d9e0] bg-white shadow-sm">
          <div className="flex flex-col lg:flex-row">
            <aside className="h-[320px] border-b border-[#d1d9e0] bg-[#f6f8fa] lg:h-[calc(100vh-210px)] lg:min-h-[420px] lg:w-[300px] lg:shrink-0 lg:border-b-0 lg:border-r">
              <CodeTree files={filePaths} activePath={view.path} />
            </aside>

            <section className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#d1d9e0] bg-[#f6f8fa] px-4 py-2.5 sm:flex-nowrap">
                <Breadcrumbs rootName={view.snapshot.name} segments={view.segments} />
                {view.kind === 'file' && (
                  <div className="flex shrink-0 flex-wrap items-center gap-3 text-xs text-[#59636e]">
                    <span>{view.language.label}</span>
                    <span>
                      {view.lineCount} {view.lineCount === 1 ? 'line' : 'lines'}
                    </span>
                    <span>{formatFileSize(view.file.size)}</span>
                    {isMarkdown ? (
                      <MarkdownViewToggle baseHref={markdownBaseHref} mode={markdownMode} />
                    ) : (
                      <CopyCodeButton />
                    )}
                  </div>
                )}
              </div>

              {view.kind === 'file' ? (
                isMarkdown && markdownMode === 'preview' ? (
                  <MarkdownPreview
                    content={view.content}
                    filePath={view.path}
                    filePaths={filePaths}
                    assetPaths={assetPaths}
                  />
                ) : (
                  <FileView view={view} />
                )
              ) : (
                <DirectoryView view={view} />
              )}
            </section>
          </div>
        </div>
      </div>
    </main>
  )
}
