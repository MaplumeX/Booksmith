#!/usr/bin/env node
/**
 * Syncs the bundled offline `models.dev` context-window snapshot (`src/agent/modelCatalogSnapshot.json`).
 * Usage:
 *   node scripts/sync-model-catalog.mjs [optional-local-json-path]
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { DEFAULT_MODELS_DEV_URL, parseModelsDevPayload } from '../src/agent/modelCatalog.ts'

const localPath = process.argv[2]
let payload
if (localPath) {
  payload = JSON.parse(readFileSync(localPath, 'utf8'))
} else {
  const res = await fetch(DEFAULT_MODELS_DEV_URL, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok) {
    throw new Error(`Failed to fetch ${DEFAULT_MODELS_DEV_URL}: HTTP ${res.status}`)
  }
  payload = await res.json()
}

const models = parseModelsDevPayload(payload)
const count = Object.keys(models).length
if (count < 100) {
  throw new Error(`Refusing to write unexpectedly small catalog snapshot (${count} models)`)
}

const snapshot = {
  source: DEFAULT_MODELS_DEV_URL,
  generatedAt: new Date().toISOString(),
  models,
}

const targetPath = fileURLToPath(new URL('../src/agent/modelCatalogSnapshot.json', import.meta.url))
writeFileSync(targetPath, `${JSON.stringify(snapshot)}\n`, 'utf8')
console.log(`Wrote ${count} models to ${targetPath}`)
