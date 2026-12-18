import test from 'node:test'
import assert from 'node:assert/strict'

import {
    resolveMarkdownRelativePath,
    slugifyHeading,
    splitMarkdownTarget,
} from '../src/lib/codeMarkdown.js'

test('resolves relative markdown targets against the containing file', () => {
    assert.equal(resolveMarkdownRelativePath('README.md', 'docs/licensing.md'), 'docs/licensing.md')
    assert.equal(resolveMarkdownRelativePath('README.md', './docs/file-storage.md'), 'docs/file-storage.md')
    assert.equal(
        resolveMarkdownRelativePath('apps/core/README.md', '../runtime/README.md'),
        'apps/runtime/README.md'
    )
    assert.equal(
        resolveMarkdownRelativePath('README.md', 'docs/images/dashboard.png'),
        'docs/images/dashboard.png'
    )
    assert.equal(resolveMarkdownRelativePath('README.md', 'docs/my%20file.md'), 'docs/my file.md')
    assert.equal(resolveMarkdownRelativePath('README.md', '#section'), null)
    assert.equal(resolveMarkdownRelativePath('README.md', 'https://example.com/x.md'), null)
    assert.equal(resolveMarkdownRelativePath('README.md', '/absolute.md'), null)
    assert.equal(resolveMarkdownRelativePath('README.md', '../../outside.md'), null)
})

test('splits markdown target path and hash', () => {
    assert.deepEqual(splitMarkdownTarget('docs/file.md#section'), { path: 'docs/file.md', hash: 'section' })
    assert.deepEqual(splitMarkdownTarget('docs/file.md?raw=1#top'), { path: 'docs/file.md', hash: 'top' })
    assert.deepEqual(splitMarkdownTarget('#top'), { path: '', hash: 'top' })
})

test('builds GitHub-style heading slugs', () => {
    assert.equal(slugifyHeading('Inline workers'), 'inline-workers')
    assert.equal(slugifyHeading('Solo (Desktop)'), 'solo-desktop')
    assert.equal(slugifyHeading('`/code` browser'), 'code-browser')
})
