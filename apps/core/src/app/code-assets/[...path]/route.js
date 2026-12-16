import fs from 'node:fs/promises'

import { getCodeSnapshotDir, readCodeSnapshot } from '@/lib/codeBrowser'
import {
  findSnapshotFile,
  normalizeCodeRequestPath,
  resolveSnapshotFilePath,
} from '@/lib/codeSnapshot'

export const dynamic = 'force-dynamic'

const CONTENT_TYPE_BY_EXTENSION = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
}

function notFound() {
  return new Response('Not found', { status: 404 })
}

export async function GET(_request, { params }) {
  const { path: rawSegments } = await params
  const requestedPath = normalizeCodeRequestPath(Array.isArray(rawSegments) ? rawSegments : [])
  if (!requestedPath) return notFound()

  const snapshot = await readCodeSnapshot()
  if (!snapshot) return notFound()
  if (!findSnapshotFile(snapshot.assets, requestedPath)) return notFound()

  const basename = requestedPath.slice(requestedPath.lastIndexOf('.') + 1).toLowerCase()
  const contentType = CONTENT_TYPE_BY_EXTENSION[basename]
  if (!contentType) return notFound()

  const snapshotDir = getCodeSnapshotDir()
  const absolutePath = resolveSnapshotFilePath(snapshotDir, requestedPath)
  if (!absolutePath) return notFound()

  try {
    const bytes = await fs.readFile(absolutePath)
    return new Response(new Uint8Array(bytes), {
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(bytes.byteLength),
        'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch {
    return notFound()
  }
}
