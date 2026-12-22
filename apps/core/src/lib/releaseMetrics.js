import crypto from 'node:crypto'

export const RELEASE_METRICS_PROJECT_ENV = 'RELEASE_METRICS_PROJECT_ID'
export const RELEASE_METRICS_TABLE_ENV = 'RELEASE_METRICS_TABLE'
export const DEFAULT_RELEASE_METRICS_PROJECT_ID = 'practice-manager-files'

let cachedToken = null

export function normalizeReleaseAsset(fileName) {
    const name = String(fileName || '').toLowerCase()
    if (name.includes('mac') && name.includes('arm64')) return { platform: 'macOS', architecture: 'Apple Silicon' }
    if (name.includes('mac') && name.includes('x64')) return { platform: 'macOS', architecture: 'Intel' }
    if (name.endsWith('.dmg')) return { platform: 'macOS', architecture: 'Unknown' }
    if (name.endsWith('.exe')) return { platform: 'Windows', architecture: 'x64' }
    if (name.endsWith('.zip') && name.includes('source')) return { platform: 'Source', architecture: 'Any' }
    if (name.endsWith('.zip')) return { platform: 'Other', architecture: 'Any' }
    return { platform: 'Other', architecture: 'Any' }
}

export function parseReleaseVersion(fileName) {
    const match = String(fileName || '').match(/(?:Practice-Manager-|Practice[- ]Manager[- ])(\d+\.\d+\.\d+)/i)
    return match?.[1] || 'Unknown'
}

export function resolveMetricsConfig(env = process.env) {
    const projectId = String(env[RELEASE_METRICS_PROJECT_ENV] || DEFAULT_RELEASE_METRICS_PROJECT_ID).trim()
    const table = String(env[RELEASE_METRICS_TABLE_ENV] || 'release_metrics.release_downloads').trim()
    return { projectId, table }
}

function readMetadataToken() {
    const host = String(process.env.GCE_METADATA_HOST || 'metadata.google.internal').replace(/\/+$/, '')
    return fetch(`http://${host}/computeMetadata/v1/instance/service-accounts/default/token`, {
        headers: { 'Metadata-Flavor': 'Google' },
        cache: 'no-store',
    })
}

function createServiceAccountJwt(account, audience) {
    const now = Math.floor(Date.now() / 1000)
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url')
    const payload = Buffer.from(JSON.stringify({
        iss: account.client_email,
        scope: 'https://www.googleapis.com/auth/bigquery',
        aud: audience,
        iat: now,
        exp: now + 3600,
    })).toString('base64url')
    const unsigned = `${header}.${payload}`
    const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), account.private_key).toString('base64url')
    return `${unsigned}.${signature}`
}

async function readServiceAccountToken() {
    const raw = String(process.env.RELEASE_METRICS_SERVICE_ACCOUNT_JSON || '').trim()
    if (!raw) return null
    const account = JSON.parse(raw)
    const assertion = createServiceAccountJwt(account, 'https://oauth2.googleapis.com/token')
    const response = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
        }),
        cache: 'no-store',
    })
    if (!response.ok) throw new Error(`Could not authorize BigQuery (${response.status})`)
    const payload = await response.json()
    return {
        token: payload.access_token,
        expiresAt: Date.now() + Math.max(60, Number(payload.expires_in) || 3600) * 1000,
    }
}

export async function getBigQueryAccessToken() {
    if (cachedToken?.expiresAt > Date.now() + 60_000) return cachedToken.token
    const serviceToken = await readServiceAccountToken()
    if (serviceToken) {
        cachedToken = serviceToken
        return serviceToken.token
    }

    if (!process.env.K_SERVICE && !process.env.GCE_METADATA_HOST) {
        throw new Error('BigQuery credentials are not configured; set RELEASE_METRICS_SERVICE_ACCOUNT_JSON')
    }

    let response
    try {
        response = await readMetadataToken()
    } catch (error) {
        throw new Error(`Could not authorize BigQuery from Cloud Run (${error?.message || 'metadata fetch failed'})`)
    }
    if (!response.ok) throw new Error(`Could not authorize BigQuery from Cloud Run (${response.status})`)
    const payload = await response.json()
    cachedToken = {
        token: payload.access_token,
        expiresAt: Date.now() + Math.max(60, Number(payload.expires_in) || 3600) * 1000,
    }
    return cachedToken.token
}

function bigQueryRows(payload) {
    const fields = payload?.schema?.fields || []
    return (payload?.rows || []).map((row) =>
        Object.fromEntries(fields.map((field, index) => [field.name, row.f?.[index]?.v ?? null]))
    )
}

export async function queryReleaseMetrics({ fetchImpl = fetch, env = process.env } = {}) {
    const { projectId, table } = resolveMetricsConfig(env)
    if (!projectId) throw new Error('RELEASE_METRICS_PROJECT_ID or GOOGLE_CLOUD_PROJECT is required')

    const token = await getBigQueryAccessToken()
    const query = `
        SELECT
            download_date,
            release_version,
            platform,
            architecture,
            asset_name,
            CAST(download_count AS STRING) AS download_count,
            CAST(bytes_downloaded AS STRING) AS bytes_downloaded
        FROM \`${projectId}.${table.replace(/`/g, '')}\`
        WHERE download_date >= DATE_SUB(CURRENT_DATE(), INTERVAL 365 DAY)
        ORDER BY download_date DESC, download_count DESC
    `
    const response = await fetchImpl(
        `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(projectId)}/queries`,
        {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({ query, useLegacySql: false, useQueryCache: true }),
            cache: 'no-store',
        }
    )
    const payload = await response.json().catch(() => ({}))
    if (!response.ok) {
        const reason = payload?.error?.message || `BigQuery returned HTTP ${response.status}`
        throw new Error(reason)
    }
    if (payload.jobComplete === false) throw new Error('BigQuery query is still running')

    return bigQueryRows(payload).map((row) => ({
        date: String(row.download_date || ''),
        version: String(row.release_version || 'Unknown'),
        platform: String(row.platform || 'Other'),
        architecture: String(row.architecture || 'Any'),
        asset: String(row.asset_name || ''),
        downloads: Number(row.download_count) || 0,
        bytes: Number(row.bytes_downloaded) || 0,
    }))
}
