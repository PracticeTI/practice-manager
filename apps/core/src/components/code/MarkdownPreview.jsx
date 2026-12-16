import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { codeAssetHref, codeHref } from '@/lib/codePaths'
import { resolveMarkdownRelativePath, slugifyHeading, splitMarkdownTarget } from '@/lib/codeMarkdown'

/* Markdown images have unknown dimensions, so next/image cannot size them reliably. */
/* eslint-disable @next/next/no-img-element */

const LINK_CLASS = 'text-[#0969da] underline underline-offset-2 hover:text-[#0550ae]'
const IMAGE_CLASS = 'my-3 max-w-full rounded-md border border-[#d1d9e0]'

function extractText(node) {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(extractText).join('')
  if (node && typeof node === 'object' && node.props) return extractText(node.props.children)
  return ''
}

function MarkdownImage({ src, alt }) {
  return (
    <img
      src={src}
      alt={alt || ''}
      loading="lazy"
      referrerPolicy="no-referrer"
      className={IMAGE_CLASS}
    />
  )
}

export default function MarkdownPreview({
  content,
  filePath,
  filePaths = [],
  assetPaths = [],
}) {
  const filePathSet = new Set(filePaths)
  const assetPathSet = new Set(assetPaths)
  const directoryPaths = new Set()
  for (const entryPath of filePaths) {
    const parts = entryPath.split('/')
    for (let index = 1; index < parts.length; index += 1) {
      directoryPaths.add(parts.slice(0, index).join('/'))
    }
  }
  const headingSlugs = new Map()

  function nextHeadingId(children) {
    const base = slugifyHeading(extractText(children)) || 'section'
    const seen = headingSlugs.get(base) || 0
    headingSlugs.set(base, seen + 1)
    return seen === 0 ? base : `${base}-${seen}`
  }

  function renderLink({ href, children }) {
    const target = String(href || '')
    if (/^(https?:|mailto:)/i.test(target)) {
      return (
        <a href={target} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>
          {children}
        </a>
      )
    }
    if (target.startsWith('#')) {
      return (
        <a href={target} className={LINK_CLASS}>
          {children}
        </a>
      )
    }

    const { path: targetPath, hash } = splitMarkdownTarget(target)
    const resolved = resolveMarkdownRelativePath(filePath, targetPath)
    if (resolved && (filePathSet.has(resolved) || directoryPaths.has(resolved))) {
      return (
        <a href={`${codeHref(resolved)}${hash ? `#${hash}` : ''}`} className={LINK_CLASS}>
          {children}
        </a>
      )
    }
    return (
      <a href={target} className={LINK_CLASS}>
        {children}
      </a>
    )
  }

  function renderImage({ src, alt }) {
    const target = String(src || '')
    if (/^https?:\/\//i.test(target)) {
      return <MarkdownImage src={target} alt={alt} />
    }
    if (target.startsWith('/code-assets/')) {
      return <MarkdownImage src={target} alt={alt} />
    }

    const resolved = resolveMarkdownRelativePath(filePath, target)
    if (resolved && assetPathSet.has(resolved)) {
      return <MarkdownImage src={codeAssetHref(resolved)} alt={alt} />
    }
    return (
      <span className="inline-flex items-center rounded border border-dashed border-[#d1d9e0] bg-[#f6f8fa] px-2 py-1 text-xs text-[#59636e]">
        {alt || 'Image'}
      </span>
    )
  }

  function heading(tagName, className) {
    return function MarkdownHeading({ children }) {
      const Tag = tagName
      return (
        <Tag id={nextHeadingId(children)} className={className}>
          {children}
        </Tag>
      )
    }
  }

  const components = {
    h1: heading('h1', 'mb-4 mt-6 scroll-mt-4 border-b border-[#d1d9e0] pb-2 text-2xl font-semibold text-[#1f2328] first:mt-0'),
    h2: heading('h2', 'mb-3 mt-6 scroll-mt-4 border-b border-[#d1d9e0] pb-1.5 text-xl font-semibold text-[#1f2328] first:mt-0'),
    h3: heading('h3', 'mb-2 mt-5 scroll-mt-4 text-lg font-semibold text-[#1f2328] first:mt-0'),
    h4: heading('h4', 'mb-2 mt-4 scroll-mt-4 text-base font-semibold text-[#1f2328] first:mt-0'),
    h5: heading('h5', 'mb-2 mt-3 scroll-mt-4 text-sm font-semibold text-[#1f2328] first:mt-0'),
    h6: heading('h6', 'mb-2 mt-3 scroll-mt-4 text-xs font-semibold uppercase tracking-wide text-[#59636e] first:mt-0'),
    p: ({ children }) => <p className="mb-3 leading-6 last:mb-0">{children}</p>,
    a: renderLink,
    ul: ({ children }) => <ul className="mb-3 list-disc space-y-1 pl-6">{children}</ul>,
    ol: ({ children }) => <ol className="mb-3 list-decimal space-y-1 pl-6">{children}</ol>,
    li: ({ children }) => <li className="leading-6">{children}</li>,
    blockquote: ({ children }) => (
      <blockquote className="my-3 border-l-4 border-[#d1d9e0] pl-4 text-[#59636e]">{children}</blockquote>
    ),
    hr: () => <hr className="my-5 border-[#d1d9e0]" />,
    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
    del: ({ children }) => <del className="line-through">{children}</del>,
    table: ({ children }) => (
      <div className="mb-3 mt-3 overflow-x-auto">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead className="bg-[#f6f8fa]">{children}</thead>,
    th: ({ children }) => (
      <th className="border border-[#d1d9e0] px-3 py-1.5 text-left font-semibold">{children}</th>
    ),
    td: ({ children }) => (
      <td className="border border-[#d1d9e0] px-3 py-1.5 align-top">{children}</td>
    ),
    pre: ({ children }) => (
      <pre className="mb-3 mt-3 overflow-x-auto rounded-md border border-[#d1d9e0] bg-[#f6f8fa] p-3 font-mono text-[12px] leading-5 text-[#1f2328]">
        {children}
      </pre>
    ),
    code: ({ className, children }) => <code className={className}>{children}</code>,
    img: renderImage,
    input: ({ type, checked }) => {
      if (type !== 'checkbox') return null
      return (
        <input
          type="checkbox"
          checked={Boolean(checked)}
          disabled
          readOnly
          className="mr-1.5 h-3.5 w-3.5 align-middle accent-[#0969da]"
        />
      )
    },
  }

  return (
    <article className="markdown-preview max-w-none break-words px-6 py-5 text-sm leading-6 text-[#1f2328]">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
        {content}
      </ReactMarkdown>
    </article>
  )
}
