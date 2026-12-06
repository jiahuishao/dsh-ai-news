// End-to-end check: fetch one page from each live source, store it in a throwaway
// database, and read it back the way the panel does.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openNewsStore } from './store.js'
import { enabledSources, fetchFrom } from './sources.js'

const dir = mkdtempSync(join(tmpdir(), 'ai-news-'))
const file = join(dir, 'test.db')
const store = openNewsStore(file)

const settings = store.settings()
console.log('settings:', JSON.stringify(settings, null, 2))
console.log('enabled sources:', enabledSources(settings).map((entry) => entry.descriptor.id))

const run = store.startRun('smoke')
let pages = 0
let inserted = 0
let updated = 0
const perSource = []

for (const entry of enabledSources(settings)) {
  const source = entry.descriptor
  const config = entry.settings
  const result = await fetchFrom(source.id, { ...config, maxPages: 1, pageSize: 10 }, (id, externalId) => store.hasBody(id, externalId))
  console.log(`\n[${source.id}] pages=${result.pages} records=${result.records.length} errors=${result.errors.length}`)
  if (result.errors.length > 0) console.log(`[${source.id}] first error:`, result.errors[0])
  if (result.records.length === 0) continue
  const first = result.records[0]
  console.log(`[${source.id}] first: ${JSON.stringify({
    externalId: first.externalId,
    category: first.category,
    categoryLabel: first.categoryLabel,
    channel: first.channel,
    title: first.title.slice(0, 40),
    publishedAt: first.publishedAt === null ? null : new Date(first.publishedAt).toISOString(),
    contentText: `${first.contentText.slice(0, 100)}…`,
    tags: first.tags,
    url: first.url,
  }, null, 2)}`)
  const counts = store.upsertMany(result.records)
  // Re-running the same batch must update, not duplicate.
  const again = store.upsertMany(result.records)
  console.log(`[${source.id}] upsert=${JSON.stringify(counts)} re-upsert=${JSON.stringify(again)}`)
  pages += result.pages
  inserted += counts.inserted
  updated += counts.updated
  perSource.push({
    source: source.id,
    ok: result.errors.length === 0,
    pages: result.pages,
    inserted: counts.inserted,
    updated: counts.updated,
    error: result.errors[0] ?? '',
  })
}

store.finishRun(run.id, { ok: true, pages, inserted, updated, error: '', sources: perSource })
console.log('\nlastRun:', JSON.stringify(store.lastRun(), null, 2))
console.log('stats:', JSON.stringify({ total: store.stats().total, bySource: store.stats().bySource, byCategory: store.stats().byCategory }))

const page = store.list({ limit: 5 })
console.log('\nlist total:', page.total)
for (const item of page.items) {
  console.log(`- #${item.id} [${item.source}/${item.category} ${item.categoryLabel}] ${item.title.slice(0, 36)} ${item.publishedAt === null ? 'no-date' : new Date(item.publishedAt).toISOString()}`)
}
console.log('source=yicai total:', store.list({ source: 'yicai' }).total)
console.log('source=aibase total:', store.list({ source: 'aibase' }).total)
console.log('source=mit total:', store.list({ source: 'mit' }).total)
console.log('keyword "OpenAI":', store.list({ limit: 3, keyword: 'OpenAI' }).total)
console.log('keyword "zzzz":', store.list({ limit: 3, keyword: 'zzzz' }).total)

// A settings round-trip through the per-source encoding.
store.saveSettings({ sources: { yicai: { maxPages: 3, categories: [10] } } })
console.log('after save:', JSON.stringify(store.settings().sources.yicai))
store.saveSettings({ sources: { aibase: { enabled: false } } })
console.log('aibase off:', JSON.stringify(store.settings().sources.aibase), 'enabled:', enabledSources(store.settings()).map((entry) => entry.descriptor.id))

store.close()
rmSync(dir, { recursive: true, force: true })
console.log('\nsmoke ok')
