#!/usr/bin/env node

export const DEFAULT_PREVIEW_DOMAINS = []

export function normalizeHostname(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/\.$/, '')
}

export function parseDomains(value) {
  const domains = String(value || '')
    .split(',')
    .map(normalizeHostname)
    .filter(Boolean)

  return domains.length ? [...new Set(domains)] : DEFAULT_PREVIEW_DOMAINS
}

export function deploymentMatchesCommit(deployment, commitSha, branch = 'preview') {
  if (!deployment || deployment.target !== 'preview') return false

  const meta = deployment.meta || {}
  const deploymentSha = String(meta.githubCommitSha || '').toLowerCase()
  const deploymentRef = String(meta.githubCommitRef || '').toLowerCase()
  const sha = String(commitSha || '').toLowerCase()

  if (sha && deploymentSha) return deploymentSha === sha
  if (deploymentRef) return deploymentRef === String(branch || '').toLowerCase()
  return false
}

export function selectReadyDeployment(deployments, commitSha, branch = 'preview') {
  const matches = (Array.isArray(deployments) ? deployments : [])
    .filter((deployment) => deployment.readyState === 'READY')
    .filter((deployment) => deploymentMatchesCommit(deployment, commitSha, branch))

  return matches.sort((left, right) => {
    const leftTime = new Date(left.createdAt || 0).getTime()
    const rightTime = new Date(right.createdAt || 0).getTime()
    return rightTime - leftTime
  })[0] || null
}

function requiredEnv(name) {
  const value = String(process.env[name] || '').trim()
  if (!value) throw new Error(`${name} is required`)
  return value
}

async function vercelApi(path, token, teamId, options = {}) {
  const url = new URL(`https://api.vercel.com${path}`)
  if (teamId) url.searchParams.set('teamId', teamId)

  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  })

  const text = await response.text()
  const body = text ? JSON.parse(text) : {}
  if (!response.ok) {
    throw new Error(`Vercel API ${response.status}: ${body.error?.message || body.message || text}`)
  }
  return body
}

async function main() {
  const token = requiredEnv('VERCEL_TOKEN')
  const projectId = requiredEnv('VERCEL_PROJECT_ID')
  const teamId = String(process.env.VERCEL_TEAM_ID || '').trim()
  const commitSha = requiredEnv('PREVIEW_COMMIT_SHA')
  const branch = String(process.env.PREVIEW_BRANCH || 'preview').trim()
  let domains = String(process.env.PREVIEW_DOMAINS || '').trim()
    ? parseDomains(process.env.PREVIEW_DOMAINS)
    : DEFAULT_PREVIEW_DOMAINS

  if (!domains.length) {
    const { getPrivatePreviewHostnames } = await import('../src/lib/domainExtension.js')
    domains = getPrivatePreviewHostnames()
  }

  if (!domains.length) {
    throw new Error('No preview domains configured; set PREVIEW_DOMAINS or mount the private overlay')
  }

  const deployments = await vercelApi(
    `/v6/deployments?projectId=${encodeURIComponent(projectId)}&target=preview&limit=100`,
    token,
    teamId
  )
  const deployment = selectReadyDeployment(deployments.deployments, commitSha, branch)

  if (!deployment) {
    throw new Error(`No ready preview deployment found for commit ${commitSha}`)
  }

  const deploymentId = deployment.uid || deployment.id
  for (const domain of domains) {
    await vercelApi(
      `/v2/deployments/${encodeURIComponent(deploymentId)}/aliases`,
      token,
      teamId,
      { method: 'POST', body: JSON.stringify({ alias: domain }) }
    )
  }

  console.log(JSON.stringify({ commitSha, deploymentId, domains }, null, 2))
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
