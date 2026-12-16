/** Build the /code URL for a repository-relative path, encoding each segment. */
export function codeHref(repoPath) {
  if (!repoPath) return '/code'
  return `/code/${String(repoPath).split('/').map(encodeURIComponent).join('/')}`
}

/** Build the /code-assets URL for a snapshot image. */
export function codeAssetHref(repoPath) {
  if (!repoPath) return ''
  return `/code-assets/${String(repoPath).split('/').map(encodeURIComponent).join('/')}`
}
