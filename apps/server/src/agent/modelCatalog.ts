import { readFileSync } from 'node:fs'

export const DEFAULT_MODELS_DEV_URL = 'https://models.dev/api.json'
export const DEFAULT_CATALOG_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000
const CATALOG_FETCH_TIMEOUT_MS = 12_000

const MIN_VALID_WINDOW = 2_048
const MAX_VALID_WINDOW = 10_000_000

/**
 * First-party & authoritative catalog providers take precedence over third-party relays when
 * resolving bare model IDs (e.g. `gpt-4.1`, `claude-sonnet-4-6`, `deepseek-v4-pro`).
 */
const FIRST_PARTY_PROVIDERS: ReadonlyArray<string> = [
  'openai',
  'anthropic',
  'google',
  'deepseek',
  'alibaba',
  'alibaba-cn',
  'moonshotai',
  'moonshotai-cn',
  'zhipuai',
  'zai',
  'xai',
  'mistral',
  'minimax',
  'minimax-cn',
  'cohere',
  'nvidia',
  'meta',
  'perplexity',
]

const TIER1_AGGREGATORS: ReadonlyArray<string> = [
  'openrouter',
  'google-vertex',
  'google-vertex-anthropic',
  'amazon-bedrock',
  'azure',
  'groq',
  'togetherai',
  'fireworks-ai',
  'deepinfra',
  'cerebras',
  'huggingface',
]

const FIRST_PARTY_RANK = new Map(FIRST_PARTY_PROVIDERS.map((id, index) => [id, index]))
const TIER1_RANK = new Map(TIER1_AGGREGATORS.map((id, index) => [id, 100 + index]))

export interface ModelCatalogSnapshot {
  source: string
  generatedAt: string
  models: Record<string, number>
}

export interface ModelCatalogStatus {
  source: 'snapshot' | 'remote'
  modelCount: number
  updatedAt: string
  lastRefreshAttemptAt: string | null
  lastRefreshError: string | null
}

function normalizeWindowValue(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  const rounded = Math.round(value)
  if (rounded < MIN_VALID_WINDOW || rounded > MAX_VALID_WINDOW) return null
  return rounded
}

interface CandidateBucket {
  bestRank: number
  bestValue: number
  tier2Values: number[]
}

function recordCandidate(buckets: Map<string, CandidateBucket>, key: string, value: number, rank: number): void {
  const clean = key.trim().toLowerCase()
  if (!clean) return
  let bucket = buckets.get(clean)
  if (!bucket) {
    bucket = { bestRank: Number.POSITIVE_INFINITY, bestValue: value, tier2Values: [] }
    buckets.set(clean, bucket)
  }
  if (rank < 1_000) {
    if (rank < bucket.bestRank) {
      bucket.bestRank = rank
      bucket.bestValue = value
    }
  } else {
    bucket.tier2Values.push(value)
  }
}

function finalizeBuckets(buckets: Map<string, CandidateBucket>): Record<string, number> {
  const out: Record<string, number> = {}
  const sortedKeys = Array.from(buckets.keys()).sort()
  for (const key of sortedKeys) {
    const bucket = buckets.get(key)!
    if (bucket.bestRank < 1_000) {
      out[key] = bucket.bestValue
    } else if (bucket.tier2Values.length > 0) {
      // Lower median prevents outlier relays from inflating context window estimates.
      const sorted = [...bucket.tier2Values].sort((a, b) => a - b)
      out[key] = sorted[Math.floor((sorted.length - 1) / 2)]!
    }
  }
  return out
}

/**
 * Parses the upstream `https://models.dev/api.json` payload into a compact, deterministic
 * lowercase `modelId -> contextWindow` map, prioritizing first-party providers and compacting
 * redundant `provider/model` aliases that match their bare model ID.
 */
export function parseModelsDevPayload(payload: unknown): Record<string, number> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return {}
  const buckets = new Map<string, CandidateBucket>()

  for (const [rawProviderId, rawProvider] of Object.entries(payload as Record<string, unknown>)) {
    if (!rawProvider || typeof rawProvider !== 'object' || Array.isArray(rawProvider)) continue
    const providerId = rawProviderId.trim().toLowerCase()
    const providerModels = (rawProvider as Record<string, unknown>).models
    if (!providerModels || typeof providerModels !== 'object' || Array.isArray(providerModels)) continue

    const rank = FIRST_PARTY_RANK.get(providerId) ?? TIER1_RANK.get(providerId) ?? 1_000

    for (const [rawModelId, rawModel] of Object.entries(providerModels as Record<string, unknown>)) {
      if (!rawModel || typeof rawModel !== 'object' || Array.isArray(rawModel)) continue
      const modelObj = rawModel as Record<string, unknown>
      const limit =
        modelObj.limit && typeof modelObj.limit === 'object'
          ? (modelObj.limit as Record<string, unknown>)
          : null
      const ctx = normalizeWindowValue(limit?.context) ?? normalizeWindowValue(limit?.input)
      if (ctx === null) continue

      const modelId = rawModelId.trim().toLowerCase()
      if (!modelId) continue

      recordCandidate(buckets, modelId, ctx, rank)
      if (modelId.includes('/')) {
        const bare = modelId.slice(modelId.lastIndexOf('/') + 1)
        if (bare) recordCandidate(buckets, bare, ctx, rank + 300)
      } else if (rank < 1_000) {
        recordCandidate(buckets, `${providerId}/${modelId}`, ctx, rank)
      }
    }
  }

  const merged = finalizeBuckets(buckets)
  // Drop redundant `provider/model` keys whose value already equals the bare `model` key to keep snapshot compact.
  const compacted: Record<string, number> = {}
  for (const [key, value] of Object.entries(merged)) {
    const slash = key.lastIndexOf('/')
    if (slash >= 0) {
      const bare = key.slice(slash + 1)
      if (bare && merged[bare] === value) continue
    }
    compacted[key] = value
  }
  return compacted
}

const ROUTING_TAG_SUFFIX_RE = /:(?:free|beta|extended|exacto|nitro|floor|online|thinking|vision)$/
const BEDROCK_PREFIX_RE = /^(?:(?:us|eu|ap|global|apac)\.)?(?:anthropic|amazon|meta|mistral|cohere|deepseek|ai21|qwen|openai)\./
const BEDROCK_VERSION_SUFFIX_RE = /-v\d+:\d+$/
const VERTEX_DATE_SUFFIX_RE = /@\d{8}$/
const TRAILING_DATE_SUFFIX_RE = /-(?:20\d{2}-?\d{2}-?\d{2}|latest|preview)$/

/**
 * Generates normalized candidate lookup keys for a user-supplied model ID, preserving
 * highest-specificity keys first (exact -> routing-stripped -> provider-stripped -> version/dot variants).
 */
export function buildModelLookupCandidates(rawModel: string): string[] {
  const base = rawModel.trim().toLowerCase()
  if (!base) return []

  const seen = new Set<string>()
  const out: string[] = []
  const push = (candidate: string) => {
    const cleaned = candidate.trim()
    if (!cleaned || seen.has(cleaned)) return
    seen.add(cleaned)
    out.push(cleaned)
  }

  const expandVariants = (id: string) => {
    push(id)
    const withoutRoutingTag = id.replace(ROUTING_TAG_SUFFIX_RE, '')
    push(withoutRoutingTag)

    const withoutBedrockVer = withoutRoutingTag.replace(BEDROCK_VERSION_SUFFIX_RE, '').replace(VERTEX_DATE_SUFFIX_RE, '')
    push(withoutBedrockVer)

    const withoutDate = withoutBedrockVer.replace(TRAILING_DATE_SUFFIX_RE, '')
    push(withoutDate)

    // Handle dot vs hyphen minor version naming (e.g. `claude-sonnet-4.6` <-> `claude-sonnet-4-6`).
    for (const seed of [withoutBedrockVer, withoutDate]) {
      const dotToHyphen = seed.replace(/(\d)\.(\d)/g, '$1-$2')
      const hyphenToDot = seed.replace(/(claude-(?:opus|sonnet|haiku)|gpt|gemini|kimi-k|glm|qwen|grok)-(\d+)-(\d+)/g, '$1-$2.$3')
      push(dotToHyphen)
      push(hyphenToDot)
    }
  }

  expandVariants(base)

  if (base.startsWith('models/')) {
    expandVariants(base.slice('models/'.length))
  }

  const slash = base.lastIndexOf('/')
  if (slash >= 0) {
    const bare = base.slice(slash + 1)
    if (bare) expandVariants(bare)
  }

  const bedrockStripped = base.replace(BEDROCK_PREFIX_RE, '')
  if (bedrockStripped !== base) {
    expandVariants(bedrockStripped)
  }

  return out
}

function loadBundledSnapshot(): ModelCatalogSnapshot {
  try {
    const raw = readFileSync(new URL('./modelCatalogSnapshot.json', import.meta.url), 'utf8')
    const parsed = JSON.parse(raw) as Partial<ModelCatalogSnapshot>
    if (parsed && typeof parsed === 'object' && parsed.models && typeof parsed.models === 'object') {
      const cleaned: Record<string, number> = {}
      for (const [k, v] of Object.entries(parsed.models)) {
        const normalized = normalizeWindowValue(v)
        if (k.trim() && normalized !== null) cleaned[k.trim().toLowerCase()] = normalized
      }
      return {
        source: typeof parsed.source === 'string' ? parsed.source : DEFAULT_MODELS_DEV_URL,
        generatedAt: typeof parsed.generatedAt === 'string' ? parsed.generatedAt : new Date(0).toISOString(),
        models: cleaned,
      }
    }
  } catch {
    // Missing or unreadable snapshot falls back to empty catalog until refreshed.
  }
  return {
    source: DEFAULT_MODELS_DEV_URL,
    generatedAt: new Date(0).toISOString(),
    models: {},
  }
}

export interface ModelCatalogOptions {
  url?: string
  refreshIntervalMs?: number
  fetchImpl?: typeof fetch
  initialModels?: Record<string, number>
  initialUpdatedAt?: string
}

/**
 * In-memory model context-window catalog backed by a bundled `models.dev` snapshot for instant
 * offline lookups, with optional periodic background refreshes using HTTP ETag caching.
 * See ADR 2026-12-12-dynamic-model-context-window-catalog.
 */
export class ModelCatalog {
  private models: Record<string, number>
  private source: 'snapshot' | 'remote' = 'snapshot'
  private updatedAt: string
  private etag: string | null = null
  private lastRefreshAttemptAt: string | null = null
  private lastRefreshError: string | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private inflightRefresh: Promise<boolean> | null = null
  private readonly url: string
  private readonly refreshIntervalMs: number
  private readonly fetchImpl: typeof fetch

  constructor(options: ModelCatalogOptions = {}) {
    const snapshot = options.initialModels
      ? {
          source: options.url ?? DEFAULT_MODELS_DEV_URL,
          generatedAt: options.initialUpdatedAt ?? new Date().toISOString(),
          models: options.initialModels,
        }
      : loadBundledSnapshot()
    this.models = { ...snapshot.models }
    this.updatedAt = snapshot.generatedAt
    this.url = options.url ?? DEFAULT_MODELS_DEV_URL
    this.refreshIntervalMs = options.refreshIntervalMs ?? DEFAULT_CATALOG_REFRESH_INTERVAL_MS
    this.fetchImpl = options.fetchImpl ?? fetch
  }

  lookup(model: string): number | null {
    const candidates = buildModelLookupCandidates(model)
    for (const candidate of candidates) {
      const value = this.models[candidate]
      if (typeof value === 'number' && value >= MIN_VALID_WINDOW && value <= MAX_VALID_WINDOW) {
        return value
      }
    }
    return null
  }

  getStatus(): ModelCatalogStatus {
    return {
      source: this.source,
      modelCount: Object.keys(this.models).length,
      updatedAt: this.updatedAt,
      lastRefreshAttemptAt: this.lastRefreshAttemptAt,
      lastRefreshError: this.lastRefreshError,
    }
  }

  async refresh(): Promise<boolean> {
    if (!this.url || this.url.toLowerCase() === 'off' || this.url.toLowerCase() === 'disabled') {
      return false
    }
    if (this.inflightRefresh) return this.inflightRefresh

    this.inflightRefresh = (async () => {
      this.lastRefreshAttemptAt = new Date().toISOString()
      try {
        const headers: Record<string, string> = { accept: 'application/json' }
        if (this.etag) headers['if-none-match'] = this.etag

        const response = await this.fetchImpl(this.url, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(CATALOG_FETCH_TIMEOUT_MS),
        })

        if (response.status === 304) {
          this.lastRefreshError = null
          return false
        }
        if (!response.ok) {
          this.lastRefreshError = `HTTP ${response.status}`
          return false
        }

        const payload = (await response.json()) as unknown
        const parsed = parseModelsDevPayload(payload)
        if (Object.keys(parsed).length === 0) {
          this.lastRefreshError = 'empty_catalog_payload'
          return false
        }

        // Merge over bundled snapshot so retired model IDs stay resolvable while active IDs update.
        this.models = { ...this.models, ...parsed }
        this.source = 'remote'
        this.updatedAt = new Date().toISOString()
        this.etag = response.headers.get('etag')
        this.lastRefreshError = null
        return true
      } catch (error) {
        this.lastRefreshError = error instanceof Error ? error.message.slice(0, 160) : String(error)
        return false
      } finally {
        this.inflightRefresh = null
      }
    })()

    return this.inflightRefresh
  }

  startPeriodicRefresh(options?: { immediate?: boolean }): void {
    if (!this.url || this.url.toLowerCase() === 'off' || this.url.toLowerCase() === 'disabled') return
    if (this.timer) return
    if (options?.immediate !== false) {
      void this.refresh()
    }
    if (this.refreshIntervalMs > 0) {
      this.timer = setInterval(() => {
        void this.refresh()
      }, this.refreshIntervalMs)
      this.timer.unref?.()
    }
  }

  stopPeriodicRefresh(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  /** Test/helper override to inject custom catalog entries without hitting network. */
  setModelsForTest(models: Record<string, number>): void {
    this.models = { ...models }
  }
}

let defaultCatalog: ModelCatalog | null = null

export function getDefaultModelCatalog(): ModelCatalog {
  if (!defaultCatalog) {
    const configuredUrl = process.env.MODEL_CATALOG_URL
    defaultCatalog = new ModelCatalog({
      url: configuredUrl !== undefined ? configuredUrl : DEFAULT_MODELS_DEV_URL,
    })
  }
  return defaultCatalog
}

export function lookupCatalogContextWindow(model: string, catalog: ModelCatalog = getDefaultModelCatalog()): number | null {
  return catalog.lookup(model)
}
