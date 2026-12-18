import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    CODE_SNAPSHOT_DIRNAME,
    CODE_SNAPSHOT_FILES_DIRNAME,
    CODE_SNAPSHOT_MANIFEST_FILENAME,
    collectSnapshotFiles,
    getDirectoryEntries,
    isAllowlistedSnapshotFile,
    normalizeCodeRequestPath,
    normalizeRepoPath,
    resolveSnapshotFilePath,
} from '../src/lib/codeSnapshot.js'
import { loadCodeView, readCodeSnapshot } from '../src/lib/codeBrowser.js'
import { sanitizeReleaseLinks } from '../../../scripts/semantic-release/write-release-files.mjs'

function createTempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function writeFile(root, relativePath, content) {
    const filePath = path.join(root, relativePath)
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    fs.writeFileSync(filePath, content)
}

test('release text strips GitHub issue and commit references before release files are written', () => {
    assert.equal(
        sanitizeReleaseLinks('* **identity:** enable RLS ([1beeb94](https://github.com/PracticeTI/practice-manager/commit/1beeb94)), closes [#2](https://github.com/PracticeTI/practice-manager/issues/2)\n'),
        '* **identity:** enable RLS (1beeb94)',
    )
    assert.equal(
        sanitizeReleaseLinks('* add feature ([abc1234]), closes #23\n'),
        '* add feature ([abc1234])',
    )
})

test('snapshot allowlist includes source code and rejects secrets, binaries and private paths', () => {
    assert.equal(isAllowlistedSnapshotFile('apps/core/src/app/layout.jsx', 100), true)
    assert.equal(isAllowlistedSnapshotFile('apps/core/next.config.js', 100), true)
    assert.equal(isAllowlistedSnapshotFile('apps/core/package.json', 100), true)
    assert.equal(isAllowlistedSnapshotFile('deploy/docker/Dockerfile.core', 100), true)
    assert.equal(isAllowlistedSnapshotFile('apps/core/.env.example', 100), true)
    assert.equal(isAllowlistedSnapshotFile('docs/images/admin-dashboard.png', 400000), true)
    assert.equal(isAllowlistedSnapshotFile('README.md', 100), true)
    assert.equal(isAllowlistedSnapshotFile('CHANGELOG.md', 100), true)
    assert.equal(isAllowlistedSnapshotFile('LICENSE', 100), true)
    assert.equal(isAllowlistedSnapshotFile('package.json', 100), true)
    assert.equal(isAllowlistedSnapshotFile('release.config.mjs', 100), false)
    assert.equal(isAllowlistedSnapshotFile('.gitleaks.toml', 100), false)

    assert.equal(isAllowlistedSnapshotFile('apps/core/.env.local', 100), false)
    assert.equal(isAllowlistedSnapshotFile('package-lock.json', 100), false)
    assert.equal(isAllowlistedSnapshotFile('apps/core/public/logo.png', 100), false)
    assert.equal(isAllowlistedSnapshotFile('docs/images/diagram.svg', 100), false)
    assert.equal(isAllowlistedSnapshotFile('apps/core/src/lib/privateDomains.js', 100), false)
    assert.equal(isAllowlistedSnapshotFile('apps/core/src/private/overlay/app/page.jsx', 100), false)
    assert.equal(isAllowlistedSnapshotFile('apps/core/src/app/page.jsx', 1024, 512), false)
})

test('request paths reject traversal and separators inside a segment', () => {
    assert.equal(normalizeCodeRequestPath(['apps', 'core', 'src', 'app', 'layout.jsx']), 'apps/core/src/app/layout.jsx')
    assert.equal(normalizeCodeRequestPath([]), '')
    assert.equal(normalizeCodeRequestPath(['apps', 'core', '%5Bslug%5D', 'page.jsx']), 'apps/core/[slug]/page.jsx')
    assert.equal(normalizeCodeRequestPath(['..', 'secret']), null)
    assert.equal(normalizeCodeRequestPath(['src', '..']), null)
    assert.equal(normalizeCodeRequestPath(['src/app']), null)
    assert.equal(normalizeCodeRequestPath(['src%2Fapp']), null)
    assert.equal(normalizeCodeRequestPath(['%2e%2e']), null)
    assert.equal(normalizeCodeRequestPath(['src\\app']), null)
    assert.equal(normalizeCodeRequestPath(['%E0%A4%A']), null)
    assert.equal(normalizeRepoPath('/absolute/path'), null)
})

test('snapshot file resolution refuses paths outside the snapshot root', () => {
    const snapshotDir = createTempDir('code-snapshot-root-')
    const resolved = resolveSnapshotFilePath(snapshotDir, 'apps/core/src/app/page.jsx')
    assert.ok(resolved)
    assert.ok(resolved.startsWith(path.resolve(snapshotDir, CODE_SNAPSHOT_FILES_DIRNAME) + path.sep))
    assert.equal(resolveSnapshotFilePath(snapshotDir, '../package.json'), null)
    assert.equal(resolveSnapshotFilePath(snapshotDir, '/etc/passwd'), null)
})

test('collectSnapshotFiles filters overlay files, private generated files and large files', () => {
    const repoRoot = createTempDir('code-snapshot-repo-')
    const coreRoot = path.join(repoRoot, 'apps/core')
    writeFile(repoRoot, 'README.md', '# Practice Manager\n')
    writeFile(repoRoot, 'apps/core/src/app/page.jsx', 'export default function Page() { return null }\n')
    writeFile(repoRoot, 'apps/core/src/app/contact/page.jsx', 'private overlay page\n')
    writeFile(repoRoot, 'apps/core/src/lib/privateDomains.data.js', 'export const PRIVATE_DOMAINS = []\n')
    writeFile(repoRoot, 'apps/core/src/lib/privateDomains.js', 'export const PRIVATE_DOMAINS = []\n')
    writeFile(repoRoot, 'apps/core/src/private/overlay/app/page.jsx', 'secret\n')
    writeFile(repoRoot, 'apps/core/public/branding/logo.png', 'png\n')
    writeFile(repoRoot, 'apps/core/.env.local', 'SECRET=1\n')
    writeFile(repoRoot, 'apps/core/src/app/large.js', 'x'.repeat(600))
    writeFile(coreRoot, '.private-overlay.json', JSON.stringify({ files: ['src/app/contact/page.jsx'] }))

    const files = collectSnapshotFiles({ repoRoot, coreRoot, useGit: false, maxBytes: 512 })
    const paths = files.map((entry) => entry.path)

    assert.deepEqual(paths, [
        'README.md',
        'apps/core/src/app/page.jsx',
    ])
})

test('directory entries list immediate folders and files sorted', () => {
    const files = [
        { path: 'apps/core/src/app/page.jsx', size: 10 },
        { path: 'apps/core/src/lib/a.js', size: 5 },
        { path: 'apps/core/src/lib/b.js', size: 6 },
        { path: 'apps/core/README.md', size: 20 },
    ]
    const root = getDirectoryEntries(files, 'apps/core')
    assert.deepEqual(root.folders.map((folder) => folder.path), ['apps/core/src'])
    assert.deepEqual(root.files.map((file) => file.path), ['apps/core/README.md'])

    const lib = getDirectoryEntries(files, 'apps/core/src/lib')
    assert.deepEqual(lib.folders, [])
    assert.deepEqual(lib.files.map((file) => file.name), ['a.js', 'b.js'])
})

test('loadCodeView serves highlighted files and directory listings from a snapshot', async () => {
    const snapshotDir = createTempDir('code-snapshot-view-')
    const filesRoot = path.join(snapshotDir, CODE_SNAPSHOT_FILES_DIRNAME)
    writeFile(filesRoot, 'apps/core/src/demo.js', 'const answer = 42\n// done\n')
    writeFile(
        snapshotDir,
        CODE_SNAPSHOT_MANIFEST_FILENAME,
        JSON.stringify({
            name: 'practice-manager',
            version: '1.2.0',
            commit: 'abcdef1234567890',
            ref: 'main',
            generatedAt: new Date(0).toISOString(),
            files: [{ path: 'apps/core/src/demo.js', size: 30 }],
        })
    )

    const fileView = await loadCodeView({ segments: ['apps', 'core', 'src', 'demo.js'], snapshotDir })
    assert.equal(fileView.kind, 'file')
    assert.equal(fileView.lineCount, 2)
    assert.equal(fileView.language.label, 'JavaScript')
    assert.match(fileView.codeHtml, /class="line"/)

    const directoryView = await loadCodeView({ segments: ['apps', 'core', 'src'], snapshotDir })
    assert.equal(directoryView.kind, 'directory')
    assert.deepEqual(directoryView.entries.files.map((entry) => entry.name), ['demo.js'])

    const traversal = await loadCodeView({ segments: ['..', 'etc', 'passwd'], snapshotDir })
    assert.equal(traversal.kind, 'notFound')

    const missing = await loadCodeView({ segments: ['apps', 'core', 'missing.js'], snapshotDir })
    assert.equal(missing.kind, 'notFound')

    assert.equal((await loadCodeView({ segments: [], snapshotDir: path.join(snapshotDir, 'missing') })).kind, 'unavailable')
    assert.equal(CODE_SNAPSHOT_DIRNAME, '.code-snapshot')
})

test('the root path defaults to README.md and keeps image assets separate', async () => {
    const snapshotDir = createTempDir('code-snapshot-readme-')
    const filesRoot = path.join(snapshotDir, CODE_SNAPSHOT_FILES_DIRNAME)
    writeFile(filesRoot, 'README.md', '# Practice Manager\n\n![Dashboard](docs/images/dashboard.png)\n')
    writeFile(filesRoot, 'docs/images/dashboard.png', 'png-bytes')
    writeFile(
        snapshotDir,
        CODE_SNAPSHOT_MANIFEST_FILENAME,
        JSON.stringify({
            name: 'practice-manager',
            version: '1.2.0',
            commit: 'abcdef1',
            ref: 'main',
            generatedAt: new Date(0).toISOString(),
            files: [{ path: 'README.md', size: 60 }],
            assets: [{ path: 'docs/images/dashboard.png', size: 9 }],
        })
    )

    const snapshot = await readCodeSnapshot(snapshotDir)
    assert.deepEqual(snapshot.files.map((entry) => entry.path), ['README.md'])
    assert.deepEqual(snapshot.assets.map((entry) => entry.path), ['docs/images/dashboard.png'])

    const rootView = await loadCodeView({ segments: [], snapshotDir })
    assert.equal(rootView.kind, 'file')
    assert.equal(rootView.path, 'README.md')
    assert.equal(rootView.isMarkdown, true)
    assert.equal(rootView.content, '# Practice Manager\n\n![Dashboard](docs/images/dashboard.png)')

    const assetAsPage = await loadCodeView({ segments: ['docs', 'images', 'dashboard.png'], snapshotDir })
    assert.equal(assetAsPage.kind, 'notFound')
})
