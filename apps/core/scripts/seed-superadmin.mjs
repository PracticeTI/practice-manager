#!/usr/bin/env node

// Seeds a real superadmin identity and, unless --password is given, queues a
// single-use invite link so no password has to live in an environment variable.
// Run it once per address to create multiple superadmins.
//
// Dry run by default; pass --apply to create the account.
//
//   node scripts/seed-superadmin.mjs --email admin@example.com
//   node scripts/seed-superadmin.mjs --email admin@example.com --apply
//   node scripts/seed-superadmin.mjs --email admin@example.com --origin https://app.example.com --apply

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const workspaceRoot = path.resolve(__dirname, '..')
const APPLY = process.argv.includes('--apply')

function loadEnvFile(filePath) {
    if (!fs.existsSync(filePath)) return
    const raw = fs.readFileSync(filePath, 'utf8')

    for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed || trimmed.startsWith('#')) continue
        const eqIndex = trimmed.indexOf('=')
        if (eqIndex <= 0) continue

        const key = trimmed.slice(0, eqIndex).trim()
        let value = trimmed.slice(eqIndex + 1).trim()
        if (!key) continue
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            value = value.slice(1, -1)
        }
        if (!(key in process.env)) process.env[key] = value
    }
}

function readArg(flag) {
    const index = process.argv.indexOf(flag)
    if (index === -1) return ''
    return String(process.argv[index + 1] || '')
}

async function main() {
    loadEnvFile(path.join(workspaceRoot, '.env.local'))
    loadEnvFile(path.join(workspaceRoot, '.env'))

    const email = readArg('--email')
    const username = readArg('--username') || null
    const password = process.argv.includes('--password') ? readArg('--password') : null
    const origin = readArg('--origin') || ''

    const { isValidEmailAddress, normalizeEmailAddress } = await import('../src/lib/identityEmails.js')
    const address = normalizeEmailAddress(email)
    if (!isValidEmailAddress(address)) {
        throw new Error('Pass a valid address with --email <address>.')
    }
    if (password && password.length < 6) {
        throw new Error('--password must be at least 6 characters.')
    }

    if (!APPLY) {
        console.log(`Email      : ${address}`)
        console.log(`Handle     : ${username || '(generated)'}`)
        console.log(`Setup      : ${password ? 'password provided' : 'invite link emailed (7-day single-use token)'}`)
        console.log('Dry run complete; re-run with --apply to create the superadmin account. No changes were applied.')
        return
    }

    const { seedSuperadminAccount } = await import('../src/lib/superadmin.js')
    const result = await seedSuperadminAccount({
        email: address,
        username,
        password,
        origin: origin || process.env.NEXT_PUBLIC_SITE_URL || '',
    })
    if (result.error) {
        throw new Error(result.error)
    }

    console.log(result.existing
        ? `Superadmin already exists: ${result.username} (${result.email})`
        : `Superadmin created: ${result.username} (${result.email})`)
    if (result.inviteUrl) {
        console.log(`Invite link: ${result.inviteUrl}`)
        console.log(result.inviteSent ? 'Invite email queued.' : 'Invite email was not queued; share the link above.')
    }
}

main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
})
