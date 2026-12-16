/** Helpers for rendering repository markdown in the /code preview. */

/** Resolve a relative markdown link/image against the file that contains it. */
export function resolveMarkdownRelativePath(fromFilePath, target) {
  const raw = String(target || '').trim()
  if (!raw || raw.startsWith('/') || raw.startsWith('#')) return null
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return null

  const pathPart = raw.split('#')[0].split('?')[0]
  if (!pathPart) return null

  const parts = String(fromFilePath || '').split('/').slice(0, -1)
  for (const rawSegment of pathPart.replace(/\\/g, '/').split('/')) {
    let segment
    try {
      segment = decodeURIComponent(rawSegment)
    } catch {
      return null
    }
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (!parts.length) return null
      parts.pop()
      continue
    }
    parts.push(segment)
  }

  return parts.join('/')
}

/** Split a markdown target into its path and hash fragment. */
export function splitMarkdownTarget(target) {
  const raw = String(target || '')
  const hashIndex = raw.indexOf('#')
  const beforeHash = hashIndex === -1 ? raw : raw.slice(0, hashIndex)
  const hash = hashIndex === -1 ? '' : raw.slice(hashIndex + 1)
  const queryIndex = beforeHash.indexOf('?')
  return {
    path: queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex),
    hash,
  }
}

/** GitHub-style heading anchor slug. */
export function slugifyHeading(value) {
  return String(value || '')
    .toLowerCase()
    .trim()
    .replace(/[`*_~[\](){}]/g, '')
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}
