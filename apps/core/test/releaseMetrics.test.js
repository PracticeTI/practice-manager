import test from 'node:test'
import assert from 'node:assert/strict'

import {
    getBigQueryAccessToken,
    normalizeReleaseAsset,
    parseReleaseVersion,
    resolveMetricsConfig,
} from '../src/lib/releaseMetrics.js'

test('classifies macOS and Windows release assets', () => {
    assert.deepEqual(normalizeReleaseAsset('Practice-Manager-macOS-arm64.zip'), {
        platform: 'macOS',
        architecture: 'Apple Silicon',
    })
    assert.deepEqual(normalizeReleaseAsset('Practice-Manager-macOS-x64.dmg'), {
        platform: 'macOS',
        architecture: 'Intel',
    })
    assert.deepEqual(normalizeReleaseAsset('Practice-Manager-Windows-x64.exe'), {
        platform: 'Windows',
        architecture: 'x64',
    })
})

test('extracts semantic release versions from asset names', () => {
    assert.equal(parseReleaseVersion('Practice-Manager-1.4.0-mac-arm64.zip'), '1.4.0')
    assert.equal(parseReleaseVersion('Practice-Manager-Windows-x64.exe'), 'Unknown')
})

test('uses explicit metrics project and table configuration', () => {
    assert.deepEqual(resolveMetricsConfig({
        RELEASE_METRICS_PROJECT_ID: 'practice-manager-prod',
        RELEASE_METRICS_TABLE: 'metrics.downloads',
        GOOGLE_CLOUD_PROJECT: 'ignored',
    }), {
        projectId: 'practice-manager-prod',
        table: 'metrics.downloads',
    })
})

test('defaults to the configured metrics project and table', () => {
    assert.deepEqual(resolveMetricsConfig({}), {
        projectId: 'practice-manager-files',
        table: 'release_metrics.release_downloads',
    })
})

test('reports missing BigQuery credentials outside Cloud Run', async () => {
    const originalServiceAccount = process.env.RELEASE_METRICS_SERVICE_ACCOUNT_JSON
    const originalKService = process.env.K_SERVICE
    const originalMetadataHost = process.env.GCE_METADATA_HOST
    delete process.env.RELEASE_METRICS_SERVICE_ACCOUNT_JSON
    delete process.env.K_SERVICE
    delete process.env.GCE_METADATA_HOST
    try {
        await assert.rejects(
            getBigQueryAccessToken(),
            /BigQuery credentials are not configured/
        )
    } finally {
        if (originalServiceAccount === undefined) delete process.env.RELEASE_METRICS_SERVICE_ACCOUNT_JSON
        else process.env.RELEASE_METRICS_SERVICE_ACCOUNT_JSON = originalServiceAccount
        if (originalKService === undefined) delete process.env.K_SERVICE
        else process.env.K_SERVICE = originalKService
        if (originalMetadataHost === undefined) delete process.env.GCE_METADATA_HOST
        else process.env.GCE_METADATA_HOST = originalMetadataHost
    }
})
