/**
 * Server-side syntax highlighting for the /code browser.
 *
 * Fine-grained Shiki bundle: only the grammars needed by this repository are
 * imported so the serverless bundle stays small. Falls back to escaped plain
 * text if a grammar cannot highlight a file.
 */

import { createHighlighterCore } from 'shiki/core'
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript'
import githubLightDefault from 'shiki/themes/github-light-default.mjs'
import javascript from 'shiki/langs/javascript.mjs'
import jsx from 'shiki/langs/jsx.mjs'
import typescript from 'shiki/langs/typescript.mjs'
import tsx from 'shiki/langs/tsx.mjs'
import json from 'shiki/langs/json.mjs'
import jsonc from 'shiki/langs/jsonc.mjs'
import css from 'shiki/langs/css.mjs'
import html from 'shiki/langs/html.mjs'
import markdown from 'shiki/langs/markdown.mjs'
import sql from 'shiki/langs/sql.mjs'
import shellscript from 'shiki/langs/shellscript.mjs'
import yaml from 'shiki/langs/yaml.mjs'
import toml from 'shiki/langs/toml.mjs'
import dockerfile from 'shiki/langs/dockerfile.mjs'

const THEME_NAME = 'github-light-default'

let highlighterPromise = null

function getHighlighter() {
  if (!highlighterPromise) {
    highlighterPromise = createHighlighterCore({
      themes: [githubLightDefault],
      langs: [
        javascript, jsx, typescript, tsx,
        json, jsonc, css, html, markdown,
        sql, shellscript, yaml, toml, dockerfile,
      ],
      engine: createJavaScriptRegexEngine(),
    }).catch((error) => {
      highlighterPromise = null
      throw error
    })
  }
  return highlighterPromise
}

export function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/** Render pre-escaped lines in the same structure Shiki emits. */
export function renderPlainCode(code) {
  const lines = String(code).split('\n').map((line) => `<span class="line">${escapeHtml(line)}</span>`)
  return `<pre class="shiki code-plain"><code>${lines.join('\n')}</code></pre>`
}

/**
 * @param {string} code
 * @param {string|null} language Shiki language id, or null for plain text
 * @returns {Promise<string>} highlighted HTML
 */
export async function highlightCode(code, language) {
  if (!language) return renderPlainCode(code)
  try {
    const highlighter = await getHighlighter()
    return highlighter.codeToHtml(code, { lang: language, theme: THEME_NAME })
  } catch {
    return renderPlainCode(code)
  }
}
