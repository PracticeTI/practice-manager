import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_PREVIEW_DOMAINS,
  deploymentMatchesCommit,
  normalizeHostname,
  parseDomains,
  selectReadyDeployment,
} from '../scripts/promote-vercel-preview.mjs'

test('matches a preview deployment to the exact preview commit', () => {
  const deployment = {
    target: 'preview',
    meta: { githubCommitSha: 'ABC123', githubCommitRef: 'preview' },
  }

  assert.equal(deploymentMatchesCommit(deployment, 'abc123', 'preview'), true)
  assert.equal(deploymentMatchesCommit(deployment, 'def456', 'preview'), false)
  assert.equal(deploymentMatchesCommit({ ...deployment, target: 'production' }, 'abc123', 'preview'), false)
})

test('falls back to the preview branch when commit metadata is absent', () => {
  assert.equal(
    deploymentMatchesCommit(
      { target: 'preview', meta: { githubCommitRef: 'preview' } },
      'abc123',
      'preview'
    ),
    true
  )
})

test('selects only a ready deployment for the commit', () => {
  const deployments = [
    { uid: 'old', target: 'preview', readyState: 'READY', meta: { githubCommitSha: 'other' } },
    { uid: 'building', target: 'preview', readyState: 'BUILDING', meta: { githubCommitSha: 'abc123' } },
    { uid: 'new', target: 'preview', readyState: 'READY', meta: { githubCommitSha: 'abc123' } },
  ]

  assert.equal(selectReadyDeployment(deployments, 'abc123')?.uid, 'new')
})

test('normalizes and de-duplicates preview domains', () => {
  assert.equal(normalizeHostname('  https://WWW.Asentic.co/  '), 'www.asentic.co')
  assert.deepEqual(
    parseDomains('www.asentic.co, trafford.com.au,WWW.ASENTIC.CO'),
    ['www.asentic.co', 'trafford.com.au']
  )
  assert.deepEqual(parseDomains(''), DEFAULT_PREVIEW_DOMAINS)
  assert.deepEqual(DEFAULT_PREVIEW_DOMAINS, [])
})
