/**
 * Build-time snapshot of the public source tree shown at /code.
 *
 * The production server does not carry the repository checkout (and `.git` is
 * stripped from the Docker build context), so the browser reads a snapshot
 * generated at build time. Only text files from the public source roots are
 * copied, and anything supplied by the private overlay or generated from it is
 * excluded explicitly — the hosted site must never serve customer code.
 *
 * Pure Node module shared by the snapshot generator script, the /code page and
 * the unit tests.
 */

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export const CODE_SNAPSHOT_DIRNAME = '.code-snapshot'
export const CODE_SNAPSHOT_FILES_DIRNAME = 'files'
export const CODE_SNAPSHOT_MANIFEST_FILENAME = 'manifest.json'
export const MAX_SNAPSHOT_FILE_BYTES = 512 * 1024
export const MAX_SNAPSHOT_IMAGE_BYTES = 2 * 1024 * 1024

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp'])

const ALLOWED_EXTENSIONS = new Set([
  'js', 'jsx', 'mjs', 'cjs',
  'ts', 'tsx',
  'json', 'jsonc',
  'md', 'mdx',
  'css', 'scss',
  'html', 'xml',
  'sql',
  'yml', 'yaml', 'toml',
  'sh', 'command',
  'txt', 'example', 'npmrc', 'nvmrc', 'gitignore', 'gitattributes', 'dockerignore',
  ...IMAGE_EXTENSIONS,
])

const ALLOWED_BASENAMES = new Set(['LICENSE', 'Makefile'])

/** Root-level files shown in the browser; other repository root files stay hidden. */
const ROOT_SNAPSHOT_FILES = new Set(['README.md', 'LICENSE', 'CHANGELOG.md', 'package.json'])

const EXCLUDED_PATH_PREFIXES = [
  '.git/',
  '.github/',
  'node_modules/',
  'coverage/',
  'out/',
  'media/',
  'apps/core/.next/',
  'apps/core/.code-snapshot/',
  'apps/core/.private-overlay-src/',
  'apps/core/content/',
  'apps/core/public/',
  'apps/core/src/private/',
  'apps/desktop/release/',
  'deploy/desktop/.stage/',
]

/** Generated or private-overlay files that never belong in the public snapshot. */
const PRIVATE_PATHS = new Set([
  'apps/core/.private-overlay.json',
  'apps/core/src/lib/privateDomains.js',
  'apps/core/src/lib/privateDomains.data.js',
  'apps/core/src/lib/landings.json',
  'apps/core/src/lib/fcaReviewToken.js',
  'apps/core/src/components/privateLandings.jsx',
  'apps/core/tailwind.private.cjs',
  'apps/core/src/app/private-overlay-sources.css',
  'apps/core/docs/licensing-trademark.md',
])

const FALLBACK_ROOTS = [
  'apps/core/src',
  'apps/core/scripts',
  'apps/core/test',
  'apps/core/docs',
  'apps/runtime',
  'apps/desktop',
  'packages',
  'deploy',
  'docs',
  'scripts',
  'test',
]

const FALLBACK_ROOT_FILES = [
  'README.md',
  'LICENSE',
  'CHANGELOG.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'package.json',
  'release.config.mjs',
  '.gitignore',
  '.gitattributes',
  '.dockerignore',
  '.npmrc',
  'apps/core/package.json',
  'apps/core/.env.example',
  'apps/core/.npmrc',
  'apps/core/.nvmrc',
  'apps/core/middleware.js',
  'apps/core/next.config.js',
  'apps/core/eslint.config.mjs',
  'apps/core/jsconfig.json',
  'apps/core/postcss.config.cjs',
  'apps/core/tailwind.config.cjs',
  'apps/core/vercel.json',
  'apps/runtime/.env.example',
]

/**
 * Normalize a repository-relative, forward-slash path. Returns null when the
 * value is absolute, empty, or contains traversal segments.
 *
 * @param {string} input
 * @returns {string|null}
 */
export function normalizeRepoPath(input) {
  const raw = String(input ?? '')
  if (!raw || raw.includes('\0') || raw.includes('\\') || raw.startsWith('/')) return null
  const parts = raw.split('/').filter(Boolean)
  if (!parts.length || parts.some((part) => part === '.' || part === '..')) return null
  return parts.join('/')
}

/** True when a repository-relative path is safe to build into a /code URL. */
export function isSafeCodePath(repoPath) {
  return normalizeRepoPath(repoPath) === repoPath
}

/**
 * Validate URL segments for a /code request and return the repository-relative
 * path, or null when any segment could escape the snapshot root.
 *
 * @param {string[]} segments
 * @returns {string|null}
 */
export function normalizeCodeRequestPath(segments) {
  const parts = Array.isArray(segments) ? segments : []
  const clean = []
  for (const rawSegment of parts) {
    let segment
    try {
      // Next.js leaves percent-encoded segments (e.g. `[slug]`) encoded in params.
      segment = decodeURIComponent(String(rawSegment ?? ''))
    } catch {
      return null
    }
    if (!segment || segment === '.' || segment === '..') return null
    if (segment.includes('/') || segment.includes('\\') || segment.includes('\0')) return null
    clean.push(segment)
  }
  return clean.join('/')
}

/** True when the path has an excluded directory prefix or a sensitive name. */
function isExcludedSnapshotPath(repoPath) {
  if (EXCLUDED_PATH_PREFIXES.some((prefix) => repoPath === prefix.slice(0, -1) || repoPath.startsWith(prefix))) {
    return true
  }
  if (PRIVATE_PATHS.has(repoPath)) return true

  const basename = repoPath.slice(repoPath.lastIndexOf('/') + 1)
  if (!basename || basename === '.DS_Store' || basename === '.gitkeep' || basename === 'package-lock.json') {
    return true
  }
  if (basename.startsWith('.env') && basename !== '.env.example') return true
  if (basename.endsWith('.log')) return true
  return false
}

/** True when a file is a safe raster image used by markdown previews. */
export function isImageAssetPath(repoPath) {
  const basename = String(repoPath || '').slice(String(repoPath || '').lastIndexOf('/') + 1)
  const dotIndex = basename.lastIndexOf('.')
  if (dotIndex <= 0) return false
  return IMAGE_EXTENSIONS.has(basename.slice(dotIndex + 1).toLowerCase())
}

/** Size limit for a snapshot entry, allowing larger files for images. */
export function getSnapshotByteLimit(repoPath, maxBytes = MAX_SNAPSHOT_FILE_BYTES) {
  return isImageAssetPath(repoPath) ? Math.max(maxBytes, MAX_SNAPSHOT_IMAGE_BYTES) : maxBytes
}

/** True when a file should be copied into the public source snapshot. */
export function isAllowlistedSnapshotFile(repoPath, size = 0, maxBytes = MAX_SNAPSHOT_FILE_BYTES) {
  const normalized = normalizeRepoPath(repoPath)
  if (!normalized || normalized !== repoPath) return false
  if (isExcludedSnapshotPath(normalized)) return false
  if (!normalized.includes('/') && !ROOT_SNAPSHOT_FILES.has(normalized)) return false
  if (Number.isFinite(size) && size > getSnapshotByteLimit(normalized, maxBytes)) return false

  const basename = normalized.slice(normalized.lastIndexOf('/') + 1)
  if (ALLOWED_BASENAMES.has(basename) || basename.startsWith('Dockerfile')) return true

  const dotIndex = basename.lastIndexOf('.')
  if (dotIndex <= 0) return false
  return ALLOWED_EXTENSIONS.has(basename.slice(dotIndex + 1).toLowerCase())
}

/**
 * Repository-relative paths the private overlay owns, collected from the sync
 * manifest plus the generated bridge modules. Manifest entries are relative to
 * `apps/core`.
 */
export function readOverlayExclusions(coreRoot) {
  const excluded = new Set(PRIVATE_PATHS)
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(coreRoot, '.private-overlay.json'), 'utf8')
    )
    for (const entry of Array.isArray(manifest?.files) ? manifest.files : []) {
      const normalized = normalizeRepoPath(`apps/core/${entry}`)
      if (normalized) excluded.add(normalized)
    }
  } catch {
    // No manifest means no overlay has been mounted in this checkout.
  }
  return excluded
}

function listGitTrackedFiles(repoRoot) {
  try {
    const output = execFileSync(
      'git',
      ['-c', 'core.quotepath=false', 'ls-files', '--cached', '--others', '--exclude-standard', '-z'],
      { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }
    )
    const files = output.split('\0').filter(Boolean)
    return files.length ? files : null
  } catch {
    return null
  }
}

function walkDirectory(repoRoot, relativeDir, output) {
  const absolute = path.join(repoRoot, relativeDir)
  let entries
  try {
    entries = fs.readdirSync(absolute, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.name === '.' || entry.name === '..' || entry.name.startsWith('.')) continue
    const childRelative = `${relativeDir}/${entry.name}`
    if (isExcludedSnapshotPath(childRelative)) continue
    if (entry.isDirectory()) {
      walkDirectory(repoRoot, childRelative, output)
    } else if (entry.isFile()) {
      output.push(childRelative)
    }
  }
}

function listFallbackFiles(repoRoot) {
  const output = []
  for (const relativeFile of FALLBACK_ROOT_FILES) {
    try {
      if (fs.statSync(path.join(repoRoot, relativeFile)).isFile()) output.push(relativeFile)
    } catch {
      // Optional root file missing in this checkout.
    }
  }
  for (const relativeRoot of FALLBACK_ROOTS) {
    walkDirectory(repoRoot, relativeRoot, output)
  }
  return output
}

/**
 * Collect the metadata entries for the snapshot. Uses `git ls-files` when a
 * checkout is available so ignored private files are excluded by construction;
 * falls back to an allowlisted walk for Docker builds where `.git` is absent.
 *
 * @param {{ repoRoot: string, coreRoot: string, useGit?: boolean, maxBytes?: number }} options
 * @returns {{ path: string, size: number }[]}
 */
export function collectSnapshotFiles({
  repoRoot,
  coreRoot,
  useGit = true,
  maxBytes = MAX_SNAPSHOT_FILE_BYTES,
}) {
  const overlayExclusions = readOverlayExclusions(coreRoot)
  const candidates = (useGit ? listGitTrackedFiles(repoRoot) : null) || listFallbackFiles(repoRoot)
  const seen = new Set()
  const files = []

  for (const rawPath of candidates) {
    const repoPath = normalizeRepoPath(rawPath)
    if (!repoPath || seen.has(repoPath)) continue
    seen.add(repoPath)
    if (overlayExclusions.has(repoPath)) continue
    if (!isAllowlistedSnapshotFile(repoPath, 0, maxBytes)) continue

    let stat
    try {
      stat = fs.lstatSync(path.join(repoRoot, repoPath))
    } catch {
      continue
    }
    if (!stat.isFile() || stat.size > getSnapshotByteLimit(repoPath, maxBytes)) continue
    files.push({ path: repoPath, size: stat.size })
  }

  files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  return files
}

/** Immediate child folders and files of a directory in the snapshot. */
export function getDirectoryEntries(files, dirPath) {
  const prefix = dirPath ? `${dirPath}/` : ''
  const folders = new Map()
  const childFiles = []

  for (const entry of files) {
    if (!entry.path.startsWith(prefix)) continue
    const rest = entry.path.slice(prefix.length)
    const slashIndex = rest.indexOf('/')
    if (slashIndex === -1) {
      childFiles.push({ name: rest, path: entry.path, size: entry.size })
      continue
    }
    const name = rest.slice(0, slashIndex)
    const folderPath = `${prefix}${name}`
    if (!folders.has(folderPath)) folders.set(folderPath, { name, path: folderPath })
  }

  const sortedFolders = [...folders.values()].sort((a, b) =>
    a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
  )
  const sortedFiles = childFiles.sort((a, b) =>
    a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })
  )
  return { folders: sortedFolders, files: sortedFiles }
}

/** True when the requested path is a directory that contains snapshot files. */
export function isSnapshotDirectory(files, requestedPath) {
  if (!requestedPath) return true
  const prefix = `${requestedPath}/`
  return files.some((entry) => entry.path.startsWith(prefix))
}

/** Find an exact file entry in the snapshot. */
export function findSnapshotFile(files, requestedPath) {
  return files.find((entry) => entry.path === requestedPath) || null
}

/** Resolve a snapshot file on disk, refusing any path outside the files root. */
export function resolveSnapshotFilePath(snapshotDir, repoPath) {
  if (!isSafeCodePath(repoPath)) return null
  const filesRoot = path.resolve(snapshotDir, CODE_SNAPSHOT_FILES_DIRNAME)
  const candidate = path.resolve(filesRoot, ...repoPath.split('/'))
  if (!candidate.startsWith(`${filesRoot}${path.sep}`)) return null
  return candidate
}
