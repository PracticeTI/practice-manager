'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FileJson,
  FileText,
  Folder,
  FolderOpen,
  Search,
} from 'lucide-react'
import { codeHref } from '@/lib/codePaths'

const MAX_FILTER_RESULTS = 150

function buildTree(paths) {
  const root = { dirs: new Map(), files: [] }
  for (const filePath of paths) {
    const parts = filePath.split('/')
    let node = root
    for (let index = 0; index < parts.length - 1; index += 1) {
      const name = parts[index]
      if (!node.dirs.has(name)) {
        node.dirs.set(name, {
          name,
          path: parts.slice(0, index + 1).join('/'),
          dirs: new Map(),
          files: [],
        })
      }
      node = node.dirs.get(name)
    }
    node.files.push({ name: parts[parts.length - 1], path: filePath })
  }
  return root
}

function sortByName(entries) {
  return [...entries].sort((left, right) =>
    left.name.localeCompare(right.name, 'en', { sensitivity: 'base' })
  )
}

function ancestorDirs(repoPath) {
  const parts = String(repoPath || '').split('/').filter(Boolean)
  const ancestors = new Set()
  for (let index = 1; index <= parts.length; index += 1) {
    ancestors.add(parts.slice(0, index).join('/'))
  }
  return ancestors
}

function activeAncestorKey(repoPath) {
  const parts = String(repoPath || '').split('/').filter(Boolean)
  return parts.slice(0, -1).join('/')
}

function FileIcon({ name }) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) {
    return <FileJson className="h-3.5 w-3.5 shrink-0 text-[#59636e]" aria-hidden="true" />
  }
  if (/\.(js|jsx|mjs|cjs|ts|tsx|css|html|xml|sql|sh|yml|yaml|toml)$/.test(lower) || lower.startsWith('dockerfile')) {
    return <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[#59636e]" aria-hidden="true" />
  }
  return <FileText className="h-3.5 w-3.5 shrink-0 text-[#59636e]" aria-hidden="true" />
}

function TreeChildren({ node, depth, openDirs, onToggleDir, activePath, activeRef }) {
  const directories = sortByName(node.dirs.values())
  const files = sortByName(node.files)

  return (
    <ul className="space-y-px">
      {directories.map((directory) => {
        const isOpen = openDirs.has(directory.path)
        const isActive = activePath === directory.path
        return (
          <li key={directory.path}>
            <div
              className="flex items-center gap-0.5"
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
            >
              <button
                type="button"
                onClick={() => onToggleDir(directory.path)}
                aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${directory.name}`}
                aria-expanded={isOpen}
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-[#59636e] hover:bg-[#e6eaef]"
              >
                {isOpen ? (
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
                )}
              </button>
              <Link
                href={codeHref(directory.path)}
                ref={isActive ? activeRef : undefined}
                className={`flex min-w-0 flex-1 items-center gap-1.5 rounded px-1.5 py-1 text-[13px] transition-colors ${
                  isActive
                    ? 'bg-[#ddf4ff] font-medium text-[#0969da]'
                    : 'text-[#1f2328] hover:bg-[#eaeef2]'
                }`}
              >
                {isOpen ? (
                  <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#59636e]" aria-hidden="true" />
                ) : (
                  <Folder className="h-3.5 w-3.5 shrink-0 text-[#59636e]" aria-hidden="true" />
                )}
                <span className="truncate">{directory.name}</span>
              </Link>
            </div>
            {isOpen && (
              <TreeChildren
                node={directory}
                depth={depth + 1}
                openDirs={openDirs}
                onToggleDir={onToggleDir}
                activePath={activePath}
                activeRef={activeRef}
              />
            )}
          </li>
        )
      })}
      {files.map((file) => {
        const isActive = activePath === file.path
        return (
          <li key={file.path}>
            <Link
              href={codeHref(file.path)}
              ref={isActive ? activeRef : undefined}
              className={`flex items-center gap-1.5 rounded py-1 pr-2 text-[13px] transition-colors ${
                isActive
                  ? 'bg-[#ddf4ff] font-medium text-[#0969da]'
                  : 'text-[#1f2328] hover:bg-[#eaeef2]'
              }`}
              style={{ paddingLeft: `${depth * 12 + 38}px` }}
            >
              <FileIcon name={file.name} />
              <span className="truncate">{file.name}</span>
            </Link>
          </li>
        )
      })}
    </ul>
  )
}

export default function CodeTree({ files, activePath = '' }) {
  const [query, setQuery] = useState('')
  const [openDirs, setOpenDirs] = useState(() => ancestorDirs(activePath))
  const navRef = useRef(null)
  const activeRef = useRef(null)

  useEffect(() => {
    const nav = navRef.current
    const active = activeRef.current
    if (!nav || !active) return
    const navRect = nav.getBoundingClientRect()
    const activeRect = active.getBoundingClientRect()
    if (activeRect.top < navRect.top || activeRect.bottom > navRect.bottom) {
      nav.scrollTop += activeRect.top - navRect.top - nav.clientHeight / 2 + activeRect.height / 2
    }
  }, [activePath, query])

  const tree = useMemo(() => buildTree(files), [files])
  const effectiveOpenDirs = useMemo(() => {
    const merged = new Set(openDirs)
    for (const ancestor of ancestorDirs(activePath)) merged.add(ancestor)
    return merged
  }, [openDirs, activePath])
  const activeKey = activeAncestorKey(activePath)
  const normalizedQuery = query.trim().toLowerCase()
  const filterMatches = useMemo(() => {
    if (!normalizedQuery) return []
    return files.filter((filePath) => filePath.toLowerCase().includes(normalizedQuery))
  }, [files, normalizedQuery])

  function toggleDirectory(dirPath) {
    setOpenDirs((previous) => {
      const next = new Set(previous)
      if (next.has(dirPath)) next.delete(dirPath)
      else next.add(dirPath)
      return next
    })
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-[#d1d9e0] p-3">
        <label className="relative block">
          <span className="sr-only">Filter files</span>
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6e7781]"
            aria-hidden="true"
          />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="w-full rounded-md border border-[#d1d9e0] bg-white py-1.5 pl-9 pr-2 text-[13px] text-[#1f2328] focus:border-[#0969da] focus:outline-none focus:ring-2 focus:ring-[#0969da]/20"
          />
        </label>
      </div>

      <nav
        ref={navRef}
        aria-label="Source files"
        className="min-h-0 flex-1 overflow-y-auto px-2 py-2"
      >
        {normalizedQuery ? (
          filterMatches.length ? (
            <div>
              <p className="px-2 pb-2 text-[11px] text-[#59636e]">
                {filterMatches.length > MAX_FILTER_RESULTS
                  ? `Showing ${MAX_FILTER_RESULTS} of ${filterMatches.length} matches`
                  : `${filterMatches.length} ${filterMatches.length === 1 ? 'file' : 'files'}`}
              </p>
              <ul className="space-y-px">
                {filterMatches.slice(0, MAX_FILTER_RESULTS).map((filePath) => (
                  <li key={filePath}>
                    <Link
                      href={codeHref(filePath)}
                      ref={activePath === filePath ? activeRef : undefined}
                      className={`block truncate rounded px-2 py-1 text-[12px] transition-colors ${
                        activePath === filePath
                          ? 'bg-[#ddf4ff] font-medium text-[#0969da]'
                          : 'text-[#1f2328] hover:bg-[#eaeef2]'
                      }`}
                      title={filePath}
                    >
                      {filePath}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className="px-2 py-1 text-[13px] text-[#59636e]">No files match “{query.trim()}”.</p>
          )
        ) : files.length ? (
          <TreeChildren
            key={activeKey}
            node={tree}
            depth={0}
            openDirs={effectiveOpenDirs}
            onToggleDir={toggleDirectory}
            activePath={activePath}
            activeRef={activeRef}
          />
        ) : (
          <p className="px-2 py-1 text-[13px] text-[#59636e]">No source files available.</p>
        )}
      </nav>
    </div>
  )
}
