import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import matter from 'gray-matter'

const docsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../docs')
const guideDir = path.join(docsDir, 'user-guide')

const pages = fs.readdirSync(guideDir)
    .filter((name) => name.endsWith('.md') && name !== 'README.md')
    .map((name) => ({ name, slug: name.slice(0, -3), ...matter(fs.readFileSync(path.join(guideDir, name), 'utf8')) }))

test('every page has the front matter the site builds its menu from', () => {
    const problems = []
    for (const { name, slug, data, content } of pages) {
        const required = slug === 'index' ? ['title', 'summary'] : ['title', 'summary', 'section', 'order']
        for (const field of required) {
            if (!data[field]) problems.push(`${name}: missing "${field}"`)
        }
        if (/^# /m.test(content)) problems.push(`${name}: remove the "#" heading; the title comes from front matter`)
    }
    assert.deepEqual(problems, [])
})

test('page names used in "cards" and "replaces" are unambiguous', () => {
    const slugs = pages.map((page) => page.slug)
    const taken = [...slugs, ...pages.flatMap((page) => page.data.replaces || [])]
    assert.deepEqual(taken.filter((slug, index) => taken.indexOf(slug) !== index), [])

    const cards = pages.flatMap((page) => page.data.cards || [])
    assert.deepEqual(cards.filter((card) => !slugs.includes(card)), [])
})

test('links and images point at files that exist, and images have alt text', () => {
    const problems = []
    for (const name of fs.readdirSync(guideDir).filter((entry) => entry.endsWith('.md'))) {
        const markdown = fs.readFileSync(path.join(guideDir, name), 'utf8').replace(/```[\s\S]*?```|`[^`\n]*`/g, '')
        for (const [, bang, label, target] of markdown.matchAll(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g)) {
            if (bang && !label.trim()) problems.push(`${name}: image ${target} has no alt text`)
            if (/^(https?:|mailto:|#|\/)/i.test(target)) continue
            if (!fs.existsSync(path.resolve(guideDir, target.split('#')[0]))) {
                problems.push(`${name}: ${target} does not exist`)
            }
        }
    }
    assert.deepEqual(problems, [])
})
