import { createServer } from 'node:http'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { APICallError } from 'ai'
import {
  DEFAULT_CONTEXT_WINDOW,
  estimatePromptTokens,
  estimateTextTokens,
  extractModelContextWindows,
  extractOllamaShowContextWindow,
  normalizeContextWindow,
  parseContextWindowExceededError,
  resolveContextWindow,
} from '../src/agent/contextWindow'
import {
  buildModelLookupCandidates,
  ModelCatalog,
  parseModelsDevPayload,
} from '../src/agent/modelCatalog'
import {
  clearProviderProbeCache,
  fetchProviderModels,
  probeModelContextWindowFromProvider,
} from '../src/agent/providers'

describe('agent contextWindow resolution, catalog refresh, provider probing & overflow parsing', () => {
  let mockServer: ReturnType<typeof createServer>
  let mockUrl = ''
  let catalogHits = 0
  let catalogVersion = 1

  beforeAll(async () => {
    mockServer = createServer(async (req, res) => {
      if (req.url === '/openrouter/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            data: [
              { id: 'custom/fast-model', context_length: 65536 },
              { id: 'custom/tiny-model', top_provider: { context_length: 16384 } },
              { id: 'models/gemini-custom', inputTokenLimit: 1048576 },
              { id: 'custom/camel-model', contextWindow: 98304 },
              { id: 'custom/no-meta-model' },
            ],
          }),
        )
        return
      }

      if (req.url === '/ollama-mock/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify({
            data: [
              { id: 'qwen3:14b', owned_by: 'library' },
              { id: 'llama3.3:latest', owned_by: 'library' },
            ],
          }),
        )
        return
      }

      if (req.url === '/ollama-mock/api/show' && req.method === 'POST') {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { name?: string }
        if (body.name === 'qwen3:14b') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              parameters: 'temperature 0.7\nnum_ctx 16384\n',
              model_info: { 'qwen3.context_length': 40960 },
            }),
          )
          return
        }
        if (body.name === 'llama3.3:latest') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(
            JSON.stringify({
              model_info: { 'llama.context_length': 131072 },
            }),
          )
          return
        }
        res.writeHead(404)
        res.end()
        return
      }

      if (req.url === '/catalog/api.json') {
        catalogHits += 1
        const etag = `"v${catalogVersion}"`
        if (req.headers['if-none-match'] === etag) {
          res.writeHead(304, { etag })
          res.end()
          return
        }
        res.writeHead(200, { 'content-type': 'application/json', etag })
        res.end(
          JSON.stringify({
            openai: {
              models: {
                'gpt-future-9': { limit: { context: catalogVersion === 1 ? 512000 : 2000000 } },
              },
            },
            'random-relay-a': {
              models: { 'shared-relay-model': { limit: { context: 64000 } } },
            },
            'random-relay-b': {
              models: { 'shared-relay-model': { limit: { context: 128000 } } },
            },
            'random-relay-c': {
              models: { 'shared-relay-model': { limit: { context: 1000000 } } },
            },
          }),
        )
        return
      }

      res.writeHead(404)
      res.end()
    })

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => {
        const addr = mockServer.address()
        if (addr && typeof addr === 'object') mockUrl = `http://127.0.0.1:${addr.port}`
        resolve()
      })
    })
  })

  beforeEach(() => {
    clearProviderProbeCache()
    catalogHits = 0
    catalogVersion = 1
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()))
  })

  it('normalizes valid context windows and rejects out-of-range values', () => {
    expect(normalizeContextWindow(32768)).toBe(32768)
    expect(normalizeContextWindow('128000')).toBe(128000)
    expect(normalizeContextWindow(null)).toBeNull()
    expect(normalizeContextWindow('')).toBeNull()
    expect(normalizeContextWindow(512)).toBeNull()
    expect(normalizeContextWindow(-100)).toBeNull()
  })

  it('resolves context window with 5-tier priority: model override > profile override > provider > catalog > default', () => {
    expect(
      resolveContextWindow({
        model: 'claude-sonnet-4-6',
        profileContextWindow: 32_000,
        modelContextOverrides: { 'claude-sonnet-4-6': 48_000 },
        modelContextWindows: { 'claude-sonnet-4-6': 200_000 },
      }),
    ).toEqual({ contextWindow: 48_000, source: 'model_override' })

    expect(
      resolveContextWindow({
        model: 'claude-sonnet-4-6',
        profileContextWindow: 32_000,
        modelContextWindows: { 'claude-sonnet-4-6': 200_000 },
      }),
    ).toEqual({ contextWindow: 32_000, source: 'override' })

    expect(
      resolveContextWindow({
        model: 'custom/fast-model',
        modelContextWindows: { 'custom/fast-model': 65_536 },
      }),
    ).toEqual({ contextWindow: 65_536, source: 'provider' })

    // Case-insensitive and Google `models/` prefix matching against provider map
    expect(
      resolveContextWindow({
        model: 'gemini-custom',
        modelContextWindows: { 'models/gemini-custom': 1_048_576 },
      }),
    ).toEqual({ contextWindow: 1_048_576, source: 'provider' })

    // Bundled models.dev catalog matches modern models across vendor naming variants
    const claudeResolved = resolveContextWindow({ model: 'us.anthropic.claude-sonnet-4-6-v1:0' })
    expect(claudeResolved.source).toBe('catalog')
    expect(claudeResolved.contextWindow).toBeGreaterThanOrEqual(200_000)

    const gptResolved = resolveContextWindow({ model: 'openai/gpt-4.1-mini:free' })
    expect(gptResolved.source).toBe('catalog')
    expect(gptResolved.contextWindow).toBeGreaterThanOrEqual(1_000_000)

    const geminiResolved = resolveContextWindow({ model: 'models/gemini-2.5-pro' })
    expect(geminiResolved.source).toBe('catalog')
    expect(geminiResolved.contextWindow).toBeGreaterThanOrEqual(1_000_000)

    expect(resolveContextWindow({ model: 'completely-unknown-relay-alias' })).toEqual({
      contextWindow: DEFAULT_CONTEXT_WINDOW,
      source: 'default',
    })
  })

  it('refreshes models.dev catalog with ETag caching and lower-median conflict resistance', async () => {
    const parsed = parseModelsDevPayload({
      openai: { models: { 'gpt-4o': { limit: { context: 128000 } } } },
      'untrusted-relay': { models: { 'gpt-4o': { limit: { context: 999999 } } } },
    })
    expect(parsed['gpt-4o']).toBe(128000)

    expect(buildModelLookupCandidates('us.anthropic.claude-sonnet-4-6-v1:0')).toContain('claude-sonnet-4-6')

    const catalog = new ModelCatalog({
      url: `${mockUrl}/catalog/api.json`,
      initialModels: { 'legacy-model': 65536 },
    })
    expect(catalog.lookup('gpt-future-9')).toBeNull()

    const updated1 = await catalog.refresh()
    expect(updated1).toBe(true)
    expect(catalog.lookup('gpt-future-9')).toBe(512000)
    // Median of [64000, 128000, 1000000] resists the 1M outlier relay.
    expect(catalog.lookup('shared-relay-model')).toBe(128000)
    // Bundled/initial retired models remain preserved across remote merges.
    expect(catalog.lookup('legacy-model')).toBe(65536)

    // Unchanged ETag returns 304 without rewriting
    const updated304 = await catalog.refresh()
    expect(updated304).toBe(false)
    expect(catalogHits).toBe(2)

    // Updated ETag refreshes live values
    catalogVersion = 2
    const updated2 = await catalog.refresh()
    expect(updated2).toBe(true)
    expect(catalog.lookup('gpt-future-9')).toBe(2000000)
  })

  it('extracts snake_case & camelCase windows from /models and probes Ollama /api/show', async () => {
    const direct = extractModelContextWindows({
      data: [],
      models: [{ name: 'local-8k', max_model_len: 8192 }],
    })
    expect(direct).toEqual({ 'local-8k': 8192 })

    expect(
      extractOllamaShowContextWindow({
        parameters: 'num_ctx 16384\n',
        model_info: { 'qwen2.context_length': 32768 },
      }),
    ).toBe(16384)
    expect(
      extractOllamaShowContextWindow({
        model_info: { 'llama.context_length': 131072 },
      }),
    ).toBe(131072)

    const fetched = await fetchProviderModels({
      provider: 'openai-compatible',
      baseUrl: `${mockUrl}/openrouter/v1`,
      apiKey: null,
    })
    expect(fetched.ok).toBe(true)
    expect(fetched.modelContextWindows).toEqual({
      'custom/fast-model': 65536,
      'custom/tiny-model': 16384,
      'models/gemini-custom': 1048576,
      'custom/camel-model': 98304,
    })

    const ollamaFetched = await fetchProviderModels({
      provider: 'openai-compatible',
      baseUrl: `${mockUrl}/ollama-mock/v1`,
      apiKey: null,
    })
    expect(ollamaFetched.ok).toBe(true)
    expect(ollamaFetched.modelContextWindows).toEqual({
      'qwen3:14b': 16384,
      'llama3.3:latest': 131072,
    })

    const singleProbed = await probeModelContextWindowFromProvider({
      provider: 'openai-compatible',
      baseUrl: `${mockUrl}/ollama-mock/v1`,
      model: 'qwen3:14b',
      apiKey: null,
    })
    expect(singleProbed).toBe(16384)
  })

  it('parses provider context-overflow errors accurately and ignores unrelated HTTP errors', () => {
    const openAiErr = new APICallError({
      message: "This model's maximum context length is 32768 tokens. However, your messages resulted in 41200 tokens.",
      url: 'https://api.example.com/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 400,
      responseHeaders: {},
      isRetryable: false,
    })
    expect(parseContextWindowExceededError(openAiErr)).toEqual({
      isContextOverflow: true,
      maxContextTokens: 32768,
      requestedTokens: 41200,
    })

    const anthropicErr = new APICallError({
      message: 'prompt is too long: 215432 tokens > 200000 maximum',
      url: 'https://api.anthropic.com/v1/messages',
      requestBodyValues: {},
      statusCode: 400,
      responseHeaders: {},
      isRetryable: false,
    })
    expect(parseContextWindowExceededError(anthropicErr)).toEqual({
      isContextOverflow: true,
      maxContextTokens: 200000,
      requestedTokens: 215432,
    })

    const geminiErr = new APICallError({
      message: 'The input token count (1,200,000) exceeds the maximum number of tokens allowed (1,048,576).',
      url: 'https://generativelanguage.googleapis.com/v1',
      requestBodyValues: {},
      statusCode: 400,
      responseHeaders: {},
      isRetryable: false,
    })
    expect(parseContextWindowExceededError(geminiErr)).toEqual({
      isContextOverflow: true,
      maxContextTokens: 1048576,
      requestedTokens: 1200000,
    })

    const authErr = new APICallError({
      message: 'Invalid API key (maximum context length is 32768 tokens)',
      url: 'https://api.example.com/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 401,
      responseHeaders: {},
      isRetryable: false,
    })
    expect(parseContextWindowExceededError(authErr).isContextOverflow).toBe(false)
  })

  it('estimates CJK and Latin tokens reasonably for fallback budgeting', () => {
    const english = estimateTextTokens('The quick brown fox jumps over the lazy dog.')
    const chinese = estimateTextTokens('请帮我校对当前章节的错别字、标点与语病并说明修改原因。')
    expect(english).toBeGreaterThan(8)
    expect(english).toBeLessThan(25)
    expect(chinese).toBeGreaterThan(12)
    expect(chinese).toBeLessThan(35)

    const promptTokens = estimatePromptTokens({
      system: '你是 Booksmith 助手',
      messages: [
        { role: 'user', content: '你好' },
        {
          role: 'assistant',
          content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'read_file', input: { path: 'a.xhtml' } }],
        },
        {
          role: 'tool',
          content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'read_file', output: { type: 'json', value: { ok: true } } }],
        },
      ],
      includeToolsOverhead: true,
    })
    expect(promptTokens).toBeGreaterThan(2400)
  })
})
