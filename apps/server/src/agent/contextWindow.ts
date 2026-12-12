/**
 * Model context-window resolution, provider metadata extraction, overflow error parsing,
 * and CJK-aware token estimation for Booksmith's 80% auto-compaction loop.
 * See ADR 2026-11-21-agent-session-continuity and ADR 2026-12-12-dynamic-model-context-window-catalog.
 */

import { APICallError, RetryError } from 'ai'
import { getDefaultModelCatalog, type ModelCatalog } from './modelCatalog'

export const DEFAULT_CONTEXT_WINDOW = 128_000
export const AUTO_COMPACT_RATIO = 0.8
export const MIN_CONTEXT_WINDOW = 2_048
export const MAX_CONTEXT_WINDOW = 10_000_000
export const MAX_STORED_MODEL_WINDOWS = 5_000

/** Approximate overhead for tool definitions sent alongside messages when upstream usage is absent. */
export const ESTIMATED_TOOL_SCHEMA_TOKENS = 2_400

export type ContextWindowSource =
  | 'model_override'
  | 'override'
  | 'provider'
  | 'catalog'
  | 'default'

export interface ResolvedContextWindow {
  contextWindow: number
  source: ContextWindowSource
}

export function normalizeContextWindow(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return null
  const rounded = Math.round(num)
  if (rounded < MIN_CONTEXT_WINDOW || rounded > MAX_CONTEXT_WINDOW) return null
  return rounded
}

export function normalizeModelContextWindows(raw: unknown, maxEntries = MAX_STORED_MODEL_WINDOWS): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, number> = {}
  let count = 0
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= maxEntries) break
    const id = key.trim()
    const parsed = normalizeContextWindow(val)
    if (id && parsed !== null) {
      out[id] = parsed
      count += 1
    }
  }
  return out
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readContextLengthFromModelItem(item: Record<string, unknown>): number | null {
  const topProvider = asRecord(item.top_provider) ?? asRecord(item.topProvider)
  const limit = asRecord(item.limit) ?? asRecord(item.limits)
  const meta = asRecord(item.meta) ?? asRecord(item.metadata)

  const candidates = [
    item.context_length,
    item.contextLength,
    item.max_context_length,
    item.maxContextLength,
    item.context_window,
    item.contextWindow,
    item.max_context_window,
    item.maxContextWindow,
    item.input_token_limit,
    item.inputTokenLimit,
    item.max_input_tokens,
    item.maxInputTokens,
    item.max_model_len,
    item.maxModelLen,
    item.context_size,
    item.contextSize,
    item.n_ctx,
    topProvider?.context_length,
    topProvider?.contextLength,
    topProvider?.max_context_length,
    limit?.context,
    limit?.input,
    meta?.context_length,
    meta?.n_ctx_train,
  ]
  for (const candidate of candidates) {
    const normalized = normalizeContextWindow(candidate)
    if (normalized !== null) return normalized
  }
  return null
}

/**
 * Extracts per-model context window limits when an upstream `/models` endpoint exposes them
 * (e.g. OpenRouter `context_length`, Anthropic `max_input_tokens`, vLLM `max_model_len`,
 * Google `inputTokenLimit` / `input_token_limit`).
 */
export function extractModelContextWindows(payload: unknown): Record<string, number> {
  if (!payload || typeof payload !== 'object') return {}
  const record = payload as Record<string, unknown>
  const list =
    Array.isArray(record.data) && record.data.length > 0
      ? record.data
      : Array.isArray(record.models)
        ? record.models
        : []

  const out: Record<string, number> = {}
  let count = 0
  for (const rawItem of list) {
    if (count >= MAX_STORED_MODEL_WINDOWS) break
    if (!rawItem || typeof rawItem !== 'object') continue
    const obj = rawItem as Record<string, unknown>
    const rawId = obj.id ?? obj.model ?? obj.name
    if (typeof rawId !== 'string' || !rawId.trim()) continue
    const ctx = readContextLengthFromModelItem(obj)
    if (ctx !== null) {
      out[rawId.trim()] = ctx
      count += 1
    }
  }
  return out
}

/**
 * Parses Ollama `POST /api/show` payload for the model's effective context window.
 * Explicit `num_ctx` in `parameters` overrides architectural `*.context_length` in `model_info`.
 */
export function extractOllamaShowContextWindow(payload: unknown): number | null {
  const record = asRecord(payload)
  if (!record) return null

  if (typeof record.parameters === 'string') {
    const match = /(?:^|\n)\s*num_ctx\s+(\d+)\b/i.exec(record.parameters)
    if (match?.[1]) {
      const parsed = normalizeContextWindow(Number(match[1]))
      if (parsed !== null) return parsed
    }
  }

  const modelInfo = asRecord(record.model_info)
  if (modelInfo) {
    for (const [key, value] of Object.entries(modelInfo)) {
      if (key.toLowerCase().endsWith('.context_length') || key.toLowerCase() === 'context_length') {
        const parsed = normalizeContextWindow(value)
        if (parsed !== null) return parsed
      }
    }
  }

  return null
}

function lookupModelWindowFromMap(
  model: string,
  map: Record<string, number> | null | undefined,
): number | null {
  if (!model || !map) return null
  const exact = normalizeContextWindow(map[model])
  if (exact !== null) return exact

  const lower = model.toLowerCase()
  const bare = lower.startsWith('models/') ? lower.slice('models/'.length) : lower
  for (const [key, val] of Object.entries(map)) {
    const keyLower = key.trim().toLowerCase()
    const keyBare = keyLower.startsWith('models/') ? keyLower.slice('models/'.length) : keyLower
    if (keyLower === lower || keyBare === bare) {
      const parsed = normalizeContextWindow(val)
      if (parsed !== null) return parsed
    }
  }
  return null
}

/**
 * Resolves a model's context window using a 5-tier priority strategy:
 * 1. Explicit per-model user override (`modelContextOverrides[model]`)
 * 2. Explicit profile-level user override (`profileContextWindow`)
 * 3. Provider-reported metadata (`modelContextWindows[model]` from `/models`, Ollama `/api/show`, or overflow learning)
 * 4. Dynamic `models.dev` catalog (bundled offline snapshot + periodic background refresh)
 * 5. Safe fallback `DEFAULT_CONTEXT_WINDOW` (128K).
 */
export function resolveContextWindow(options: {
  model: string
  profileContextWindow?: number | null
  modelContextOverrides?: Record<string, number> | null
  modelContextWindows?: Record<string, number> | null
  catalog?: ModelCatalog
}): ResolvedContextWindow {
  const trimmedModel = options.model.trim()

  const perModelOverride = lookupModelWindowFromMap(trimmedModel, options.modelContextOverrides)
  if (perModelOverride !== null) {
    return { contextWindow: perModelOverride, source: 'model_override' }
  }

  const profileOverride = normalizeContextWindow(options.profileContextWindow)
  if (profileOverride !== null) {
    return { contextWindow: profileOverride, source: 'override' }
  }

  const reported = lookupModelWindowFromMap(trimmedModel, options.modelContextWindows)
  if (reported !== null) {
    return { contextWindow: reported, source: 'provider' }
  }

  if (trimmedModel) {
    const catalog = options.catalog ?? getDefaultModelCatalog()
    const catalogHit = catalog.lookup(trimmedModel)
    if (catalogHit !== null) {
      return { contextWindow: catalogHit, source: 'catalog' }
    }
  }

  return {
    contextWindow: DEFAULT_CONTEXT_WINDOW,
    source: 'default',
  }
}

export interface ParsedContextOverflowError {
  isContextOverflow: boolean
  maxContextTokens: number | null
  requestedTokens: number | null
}

const CONTEXT_OVERFLOW_SIGNAL_RE =
  /context_length_exceeded|context\s*(?:window|length|limit)\s*(?:exceeded|overflow)|maximum\s*context\s*length|prompt\s*is\s*too\s*long|input\s*(?:is\s*)?too\s*long|exceeds?\s+(?:the\s+)?(?:model'?s?\s+)?(?:maximum\s+)?(?:context|input\s*token)\s*(?:length|window|limit)|too\s*many\s*(?:input\s*)?tokens/i

/**
 * Extracts provider-reported context limits from upstream context-overflow errors so the agent loop
 * can automatically compact history to the true ceiling and persist the learned limit.
 */
export function parseContextWindowExceededError(error: unknown): ParsedContextOverflowError {
  if (RetryError.isInstance(error) && error.lastError) {
    return parseContextWindowExceededError(error.lastError)
  }

  const chunks: string[] = []
  let statusCode: number | undefined
  if (APICallError.isInstance(error)) {
    statusCode = error.statusCode
    if (error.message) chunks.push(error.message)
    if (typeof error.responseBody === 'string' && error.responseBody) {
      chunks.push(error.responseBody)
    }
  } else if (error instanceof Error) {
    if (error.message) chunks.push(error.message)
    const maybeBody = (error as { responseBody?: unknown }).responseBody
    if (typeof maybeBody === 'string' && maybeBody) chunks.push(maybeBody)
  } else if (typeof error === 'string') {
    chunks.push(error)
  }

  const text = chunks.join('\n')
  if (!text) {
    return { isContextOverflow: false, maxContextTokens: null, requestedTokens: null }
  }

  // Only treat client/payload errors (or non-HTTP errors) as context overflows, never 401/403/404/5xx.
  if (statusCode !== undefined && statusCode !== 400 && statusCode !== 413 && statusCode !== 422) {
    return { isContextOverflow: false, maxContextTokens: null, requestedTokens: null }
  }

  const parseNum = (raw: string | undefined): number | null => {
    if (!raw) return null
    const cleaned = raw.replace(/,/g, '')
    const num = Number(cleaned)
    return Number.isFinite(num) ? Math.round(num) : null
  }

  let maxContextTokens: number | null = null
  let requestedTokens: number | null = null

  // Anthropic: "prompt is too long: 215432 tokens > 200000 maximum"
  const anthropicMatch = /prompt\s+is\s+too\s+long:\s*([\d,]+)\s*tokens\s*>\s*([\d,]+)\s*maximum/i.exec(text)
  if (anthropicMatch) {
    requestedTokens = parseNum(anthropicMatch[1])
    maxContextTokens = normalizeContextWindow(parseNum(anthropicMatch[2]))
    return { isContextOverflow: true, maxContextTokens, requestedTokens }
  }

  // Google Gemini: "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576)"
  const geminiMatch = /input\s+token\s+count\s*\(([\d,]+)\)\s*exceeds[\s\S]{0,80}?\(([\d,]+)\)/i.exec(text)
  if (geminiMatch) {
    requestedTokens = parseNum(geminiMatch[1])
    maxContextTokens = normalizeContextWindow(parseNum(geminiMatch[2]))
    return { isContextOverflow: true, maxContextTokens, requestedTokens }
  }

  // OpenAI / vLLM / LiteLLM / DeepSeek / Ollama patterns
  const maxPatterns: RegExp[] = [
    /maximum\s+context\s+length\s+(?:is|of)\s+([\d,]+)\s*tokens?/i,
    /max(?:imum)?\s*(?:context|input|prompt)\s*(?:length|window|tokens?|limit)\s*(?:is|of|:|=)\s*([\d,]+)/i,
    /exceeds?\s+(?:the\s+)?(?:model'?s?\s+)?(?:maximum\s+)?context\s*(?:window|length|limit)\s*(?:of\s*|\(\s*)([\d,]+)/i,
    /context\s*(?:window|length|limit)\s*(?:is|of|:)\s*([\d,]+)\s*tokens?/i,
    /limit\s+(?:of|is)\s+([\d,]+)\s*tokens?/i,
  ]
  for (const re of maxPatterns) {
    const m = re.exec(text)
    if (m?.[1]) {
      const candidate = normalizeContextWindow(parseNum(m[1]))
      if (candidate !== null) {
        maxContextTokens = candidate
        break
      }
    }
  }

  const reqPatterns: RegExp[] = [
    /(?:resulted\s+in|requested|received|got|has)\s+([\d,]+)\s*tokens?/i,
    /\(([\d,]+)\s*(?:in\s+the\s+messages|prompt\s+tokens)/i,
  ]
  for (const re of reqPatterns) {
    const m = re.exec(text)
    if (m?.[1]) {
      const candidate = parseNum(m[1])
      if (candidate !== null && candidate > 0) {
        requestedTokens = candidate
        break
      }
    }
  }

  const isContextOverflow = maxContextTokens !== null || CONTEXT_OVERFLOW_SIGNAL_RE.test(text)
  return { isContextOverflow, maxContextTokens, requestedTokens }
}

/**
 * Calibrated CJK + Latin token estimator used when upstream providers omit `usage.inputTokens`
 * or when estimating incremental prompt growth before sending a request.
 */
export function estimateTextTokens(text: string): number {
  if (!text) return 0
  let asciiChars = 0
  let nonAsciiChars = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x7f) asciiChars += 1
    else nonAsciiChars += 1
  }
  const estimated = Math.ceil(asciiChars * 0.28 + nonAsciiChars * 0.68)
  return Math.max(1, estimated)
}

function estimateUnknownValueTokens(value: unknown): number {
  if (typeof value === 'string') return estimateTextTokens(value)
  if (value === null || value === undefined) return 0
  try {
    return estimateTextTokens(JSON.stringify(value))
  } catch {
    return 16
  }
}

export function estimateMessageTokens(message: { role?: string; content?: unknown }): number {
  let tokens = 6 // role & framing overhead
  const { content } = message
  if (typeof content === 'string') {
    return tokens + estimateTextTokens(content)
  }
  if (Array.isArray(content)) {
    for (const part of content) {
      if (!part || typeof part !== 'object') continue
      const obj = part as Record<string, unknown>
      if (obj.type === 'text' && typeof obj.text === 'string') {
        tokens += estimateTextTokens(obj.text)
      } else if (obj.type === 'tool-call') {
        tokens += 12 + estimateTextTokens(String(obj.toolName ?? '')) + estimateUnknownValueTokens(obj.input)
      } else if (obj.type === 'tool-result') {
        tokens += 12 + estimateTextTokens(String(obj.toolName ?? '')) + estimateUnknownValueTokens(obj.output)
      } else {
        tokens += estimateUnknownValueTokens(obj)
      }
    }
    return tokens
  }
  return tokens + estimateUnknownValueTokens(content)
}

export function estimatePromptTokens(options: {
  system?: string
  messages: ReadonlyArray<{ role?: string; content?: unknown }>
  includeToolsOverhead?: boolean
}): number {
  let total = options.system ? estimateTextTokens(options.system) + 8 : 0
  if (options.includeToolsOverhead) total += ESTIMATED_TOOL_SCHEMA_TOKENS
  for (const msg of options.messages) {
    total += estimateMessageTokens(msg)
  }
  return total
}
