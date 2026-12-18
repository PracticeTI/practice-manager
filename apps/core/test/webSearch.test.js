import test from 'node:test'
import assert from 'node:assert/strict'

import { generateWebSearch } from '../src/lib/ai/webSearch.js'

function withOpenRouterEnv(fn) {
    const saved = {
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
        OPENROUTER_BASE_URL: process.env.OPENROUTER_BASE_URL,
        OPENROUTER_MODEL: process.env.OPENROUTER_MODEL,
    }
    process.env.OPENROUTER_API_KEY = 'or-test-key'
    delete process.env.OPENROUTER_BASE_URL
    delete process.env.OPENROUTER_MODEL

    const originalFetch = globalThis.fetch

    return Promise.resolve()
        .then(() => fn(originalFetch))
        .finally(() => {
            globalThis.fetch = originalFetch
            for (const [key, value] of Object.entries(saved)) {
                if (value === undefined) delete process.env[key]
                else process.env[key] = value
            }
        })
}

test('OpenRouter web search uses the web plugin and returns citation sources', async () => {
    await withOpenRouterEnv(async () => {
        let requestBody = null

        globalThis.fetch = async (url, init) => {
            assert.equal(String(url), 'https://openrouter.ai/api/v1/chat/completions')
            assert.equal(init.method, 'POST')
            requestBody = JSON.parse(init.body)
            return new Response(JSON.stringify({
                choices: [
                    {
                        message: {
                            role: 'assistant',
                            content: 'Answer with sources [example.com](https://example.com/a).',
                            annotations: [
                                {
                                    type: 'url_citation',
                                    url_citation: { url: 'https://example.com/a', title: 'Example A', content: 'excerpt' },
                                },
                                {
                                    type: 'url_citation',
                                    url_citation: { url: 'https://example.com/a', title: 'Duplicate' },
                                },
                                {
                                    type: 'url_citation',
                                    url_citation: { url: 'https://example.org/b', title: 'Example B' },
                                },
                            ],
                        },
                    },
                ],
                usage: { prompt_tokens: 12, completion_tokens: 8 },
            }), { status: 200, headers: { 'content-type': 'application/json' } })
        }

        const result = await generateWebSearch({
            query: 'latest alt text guidance',
            system: 'Research assistant',
            provider: 'openrouter',
            model: 'anthropic/claude-sonnet-4',
        })

        assert.equal(result.ok, true)
        assert.equal(result.provider, 'openrouter')
        assert.equal(result.model, 'anthropic/claude-sonnet-4')
        assert.match(result.text, /Answer with sources/)
        assert.deepEqual(result.searchQueries, [])
        assert.deepEqual(result.sources.map((source) => source.url), [
            'https://example.com/a',
            'https://example.org/b',
        ])
        assert.equal(result.sources[0].title, 'Example A')
        assert.deepEqual(result.usage, { prompt_tokens: 12, completion_tokens: 8 })

        assert.equal(requestBody.model, 'anthropic/claude-sonnet-4')
        assert.deepEqual(requestBody.plugins, [{ id: 'web', max_results: 5 }])
        assert.equal(requestBody.messages[0].role, 'system')
        assert.equal(requestBody.messages[0].content, 'Research assistant')
        assert.equal(requestBody.messages.at(-1).role, 'user')
        assert.equal(requestBody.messages.at(-1).content, 'latest alt text guidance')
    })
})

test('OpenRouter web search surfaces provider errors', async () => {
    await withOpenRouterEnv(async () => {
        globalThis.fetch = async () => new Response(JSON.stringify({
            error: { message: 'Rate limited' },
        }), { status: 429, headers: { 'content-type': 'application/json' } })

        const result = await generateWebSearch({
            query: 'latest guidance',
            provider: 'openrouter',
            model: 'anthropic/claude-sonnet-4',
        })

        assert.equal(result.ok, false)
        assert.equal(result.status, 429)
        assert.match(result.error, /Rate limited/)
        assert.deepEqual(result.sources, [])
    })
})
