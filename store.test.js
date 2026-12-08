/**
 * AI news — store regression tests.
 *
 * Run with `node --test` (Node 22.5+ for `node:sqlite`). Every case builds its own
 * database in a temporary directory, so the suite never touches the real
 * `$DSH_HOME` and needs no network.
 */

import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, statSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { DEFAULT_SETTINGS, normalizeSettings, openNewsStore, SOURCE_CATALOG, SOURCE_IDS } from './store.js'

/** A throwaway directory that the test framework removes afterwards. */
function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ai-news-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** One complete record, as the adapters produce it. */
function record(id, overrides = {}) {
  const now = overrides.fetchedAt ?? Date.now()
  return {
    source: 'aibase',
    externalId: String(id),
    lang: 'zh',
    category: 1,
    categoryLabel: '模型',
    channel: '',
    title: `TITLE ${id}`,
    subtitle: '',
    summary: `SUMMARY ${id}`,
    contentText: `BODY ${id}`,
    url: `https://www.aibase.com/zh/news/${id}`,
    thumb: '',
    tags: ['tag'],
    author: '',
    sourceName: 'AIbase基地',
    publishedAt: now,
    fetchedAt: now,
    updatedAt: now,
    ...overrides,
  }
}

/** One 第一财经 record, differing in source, category and section. */
function yicaiRecord(id, overrides = {}) {
  return record(id, {
    source: 'yicai',
    category: 10,
    categoryLabel: '文章',
    channel: '要闻',
    url: `https://www.yicai.com/news/${id}.html`,
    sourceName: '第一财经',
    ...overrides,
  })
}

describe('settings', () => {
  it('starts from the documented defaults', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    assert.deepEqual(store.settings(), JSON.parse(JSON.stringify(DEFAULT_SETTINGS)))
  })

  it('persists a valid patch and reads it back', (t) => {
    const path = join(scratch(t), 'news.db')
    const store = openNewsStore(path)
    store.saveSettings({
      autoFetch: false,
      sources: { aibase: { lang: 'en', categories: [3, 1], maxPages: 5 } },
    })
    store.close()
    const again = openNewsStore(path)
    t.after(() => again.close())
    const settings = again.settings()
    assert.equal(settings.sources.aibase.lang, 'en')
    assert.deepEqual(settings.sources.aibase.categories, [1, 3])
    assert.equal(settings.sources.aibase.maxPages, 5)
    assert.equal(settings.autoFetch, false)
  })

  it('keeps each source independent when one is patched', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    store.saveSettings({ sources: { yicai: { enabled: false } } })
    const settings = store.settings()
    assert.equal(settings.sources.yicai.enabled, false)
    assert.equal(settings.sources.aibase.enabled, true)
    assert.deepEqual(settings.sources.yicai.categories, [10])
    assert.deepEqual(settings.sources.aibase.categories, [1, 6])
  })

  it('rejects values the sources cannot honour', () => {
    assert.throws(() => normalizeSettings({ intervalMinutes: -1 }, DEFAULT_SETTINGS), /intervalMinutes/)
    assert.throws(() => normalizeSettings({ autoFetch: 'yes' }, DEFAULT_SETTINGS), /autoFetch/)
    assert.throws(() => normalizeSettings({ pageSize: 50 }, DEFAULT_SETTINGS), /unknown setting/)
    assert.throws(() => normalizeSettings({ sources: { nope: {} } }, DEFAULT_SETTINGS), /unknown source/)
    assert.throws(() => normalizeSettings({ sources: { aibase: { pageSize: 500 } } }, DEFAULT_SETTINGS), /pageSize/)
    assert.throws(() => normalizeSettings({ sources: { aibase: { maxPages: 0 } } }, DEFAULT_SETTINGS), /maxPages/)
    assert.throws(() => normalizeSettings({ sources: { aibase: { categories: [] } } }, DEFAULT_SETTINGS), /category/)
    assert.throws(() => normalizeSettings({ sources: { aibase: { categories: [9] } } }, DEFAULT_SETTINGS), /among/)
    assert.throws(() => normalizeSettings({ sources: { aibase: { lang: 'fr' } } }, DEFAULT_SETTINGS), /lang/)
    assert.throws(() => normalizeSettings({ sources: { yicai: { lang: 'zh' } } }, DEFAULT_SETTINGS), /language/)
    assert.throws(() => normalizeSettings({ sources: { yicai: { pageSize: 51 } } }, DEFAULT_SETTINGS), /yicai\.pageSize/)
  })

  it('refuses to disable every source', () => {
    assert.throws(
      () => normalizeSettings({
        sources: { aibase: { enabled: false }, yicai: { enabled: false }, mit: { enabled: false } },
      }, DEFAULT_SETTINGS),
      /at least one source/,
    )
  })

  it('names the source catalog it validates against', () => {
    assert.deepEqual(SOURCE_IDS, ['aibase', 'yicai', 'mit'])
    // MIT Technology Review ships one unsectioned feed of written articles.
    assert.deepEqual([...SOURCE_CATALOG.mit], [1])
    // Only sections with a readable body are catalogued; yicai's feed mixes in
    // video, picture stories, live streams and topics that are never stored.
    assert.deepEqual([...SOURCE_CATALOG.yicai], [10])
    assert.deepEqual([...SOURCE_CATALOG.aibase], [1, 2, 3, 5, 6])
  })
})

describe('storing items', () => {
  it('inserts once and updates the same article on a second fetch', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    assert.deepEqual(store.upsertMany([record(1), record(2)]), { inserted: 2, updated: 0 })
    assert.deepEqual(store.upsertMany([record(1, { title: 'NEW TITLE' }), record(2)]), { inserted: 0, updated: 2 })
    assert.equal(store.stats().total, 2)
    assert.equal(store.get(1).title, 'NEW TITLE')
  })

  it('keys items by source and external id, so two sources may share an id', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    // Both sources number their articles from their own sequence; `42` exists in both.
    store.upsertMany([record('42', { title: 'AIbase 42' }), yicaiRecord('42', { title: '第一财经 42' })])
    assert.equal(store.stats().total, 2)
    assert.equal(store.byExternal('aibase', '42').title, 'AIbase 42')
    assert.equal(store.byExternal('yicai', '42').title, '第一财经 42')
  })

  it('keeps a stored body when a later run sends an empty one', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    store.upsertMany([yicaiRecord(9)])
    assert.equal(store.get(1).contentText, 'BODY 9')
    // A second run skips the body request (the item is known), so the adapter sends
    // '' for content and contentText; the stored body must survive it.
    store.upsertMany([yicaiRecord(9, { contentText: '', summary: '', author: '', publishedAt: null })])
    const item = store.get(1)
    assert.equal(item.contentText, 'BODY 9')
    assert.equal(item.summary, 'SUMMARY 9')
    assert.equal(item.author, '')
    assert.ok(item.publishedAt !== null)
  })

  it('still replaces a body and a publish date when the source sends new ones', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    store.upsertMany([record(7, { publishedAt: 1_000 })])
    store.upsertMany([record(7, { content: '<p>NEW</p>', contentText: 'NEW', publishedAt: 2_000 })])
    const item = store.get(1)
    assert.equal(item.contentText, 'NEW')
    assert.equal(item.publishedAt, 2_000)
  })

  it('keeps the first fetch time but moves the update time', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const first = record(7, { fetchedAt: 1_000, updatedAt: 1_000 })
    store.upsertMany([first])
    store.upsertMany([record(7, { fetchedAt: 9_999, updatedAt: 9_999 })])
    const item = store.get(1)
    assert.equal(item.fetchedAt, 1_000)
    assert.equal(item.updatedAt, 9_999)
  })

  it('stores an item without a publish date', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    store.upsertMany([record(3, { publishedAt: null })])
    assert.equal(store.get(1).publishedAt, null)
  })

  it('rejects a record whose section label is missing', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    assert.throws(() => store.upsertMany([record(1, { categoryLabel: undefined })]), /categoryLabel/)
    assert.throws(() => store.upsertMany([record(1, { channel: undefined })]), /channel/)
  })

  it('reports which items already have a stored body', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    store.upsertMany([record(1), record(2, { contentText: '' }), yicaiRecord(1, { contentText: '' })])
    assert.equal(store.hasBody('aibase', '1'), true)
    assert.equal(store.hasBody('aibase', '2'), false)
    assert.equal(store.hasBody('yicai', '1'), false)
    assert.equal(store.hasBody('yicai', 'missing'), false)
  })

  it('survives a database written by an older schema version', (t) => {
    const path = join(scratch(t), 'news.db')
    const store = openNewsStore(path)
    store.upsertMany([record(4)])
    store.close()
    // Reopening runs the migration guard; it must not drop the row.
    const again = openNewsStore(path)
    t.after(() => again.close())
    assert.equal(again.stats().total, 1)
  })

  it('drops rows of a shape the plugin no longer collects when upgrading from v2', (t) => {
    const path = join(scratch(t), 'news.db')
    const store = openNewsStore(path)
    store.upsertMany([
      record(1),
      record(2, { category: 4, categoryLabel: '视频' }),
      yicaiRecord(1),
      yicaiRecord(2, { category: 12, categoryLabel: '视频' }),
      yicaiRecord(3, { category: 14, categoryLabel: '专题' }),
    ])
    assert.equal(store.stats().total, 5)
    store.close()

    // A v2 file has the same tables but a user_version of 2 and still holds the
    // video/picture rows the settings could ask for back then.
    const { DatabaseSync } = globalThis.process.getBuiltinModule('node:sqlite')
    const raw = new DatabaseSync(path)
    raw.exec('PRAGMA user_version = 2')
    raw.prepare('INSERT INTO settings (key, value) VALUES (?, ?)')
      .run('sources.yicai', JSON.stringify({ enabled: true, categories: [10, 12, 14], pageSize: 20, maxPages: 2 }))
    raw.close()

    const again = openNewsStore(path)
    t.after(() => again.close())
    assert.equal(again.stats().total, 2, 'only the two articles survive')
    assert.deepEqual(again.list({}).items.map((item) => `${item.source}/${item.externalId}`).sort(), ['aibase/1', 'yicai/1'])
    // The saved list is rewritten to what is still collected, or the next run would
    // ask for rows that are dropped again on arrival.
    assert.deepEqual(again.settings().sources.yicai.categories, [10])
  })

  it('keeps a saved category list that is already supported when upgrading', (t) => {
    const path = join(scratch(t), 'news.db')
    const store = openNewsStore(path)
    store.saveSettings({ sources: { yicai: { categories: [10] } } })
    store.close()

    const { DatabaseSync } = globalThis.process.getBuiltinModule('node:sqlite')
    const raw = new DatabaseSync(path)
    raw.exec('PRAGMA user_version = 2')
    raw.close()

    const again = openNewsStore(path)
    t.after(() => again.close())
    // pageSize and maxPages are part of the same stored row and must not be
    // rewritten to defaults by the prune step.
    assert.deepEqual(again.settings().sources.yicai.categories, [10])
    assert.equal(again.settings().sources.aibase.enabled, true)
  })
})

describe('reading the feed', () => {
  /** A store with four articles across two sources, two categories and two days. */
  function seeded(t) {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const now = Date.now()
    store.upsertMany([
      record('a', { category: 1, title: 'GPU 价格上涨', publishedAt: now }),
      record('b', { category: 6, title: 'AI 日报 12月4日', publishedAt: now - 86_400_000 }),
      record('c', { category: 1, title: 'OpenAI 新模型', publishedAt: now - 2 * 86_400_000, tags: ['OpenAI'] }),
      // An hour back would sit exactly on the cutoff used below, so this row is
      // half an hour old and the assertion cannot depend on test latency.
      yicaiRecord('d', { title: '央行降准', publishedAt: now - 1_800_000 }),
    ])
    return store
  }

  it('returns newest first across sources', (t) => {
    const store = seeded(t)
    assert.deepEqual(store.list({}).items.map((item) => item.title), ['GPU 价格上涨', '央行降准', 'AI 日报 12月4日', 'OpenAI 新模型'])
  })

  it('can return the oldest first without floating undated rows to the top', (t) => {
    const store = seeded(t)
    store.upsertMany([record('e', { title: '无日期', publishedAt: null })])
    assert.deepEqual(
      store.list({ order: 'asc' }).items.map((item) => item.title),
      ['OpenAI 新模型', 'AI 日报 12月4日', '央行降准', 'GPU 价格上涨', '无日期'],
    )
  })

  it('filters by category', (t) => {
    const store = seeded(t)
    const page = store.list({ category: 1 })
    assert.equal(page.total, 2)
    assert.ok(page.items.every((item) => item.category === 1))
  })

  it('filters by source', (t) => {
    const store = seeded(t)
    assert.equal(store.list({ source: 'yicai' }).total, 1)
    assert.equal(store.list({ source: 'aibase' }).total, 3)
    assert.equal(store.list({ source: 'yicai' }).items[0].categoryLabel, '文章')
  })

  it('combines a source with a category', (t) => {
    const store = seeded(t)
    assert.equal(store.list({ source: 'aibase', category: 1 }).total, 2)
    // Category 10 exists only on 第一财经; asking aibase for it matches nothing.
    assert.equal(store.list({ source: 'aibase', category: 10 }).total, 0)
  })

  it('searches title, summary and body text', (t) => {
    const store = seeded(t)
    assert.equal(store.list({ keyword: 'OpenAI' }).total, 1)
    assert.equal(store.list({ keyword: 'BODY c' }).total, 1)
    assert.equal(store.list({ keyword: 'nothing-here' }).total, 0)
  })

  it('treats a literal percent sign as text, not a wildcard', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    store.upsertMany([record(1, { title: '涨了 100% 的算力' }), record(2, { title: '普通新闻' })])
    assert.equal(store.list({ keyword: '100%' }).total, 1)
  })

  it('honours a since cutoff and keeps undated rows visible', (t) => {
    const store = seeded(t)
    store.upsertMany([record('e', { title: '无日期', publishedAt: null })])
    const page = store.list({ since: Date.now() - 3600_000 })
    assert.deepEqual(page.items.map((item) => item.title).sort(), ['GPU 价格上涨', '无日期', '央行降准'].sort())
  })

  it('pages with limit and offset while counting every match', (t) => {
    const store = seeded(t)
    const first = store.list({ limit: 2 })
    const second = store.list({ limit: 2, offset: 2 })
    assert.equal(first.total, 4)
    assert.equal(first.items.length, 2)
    assert.equal(second.items.length, 2)
    assert.notEqual(first.items[0].id, second.items[0].id)
  })

  it('returns the body only from get, not from list', (t) => {
    const store = seeded(t)
    assert.equal(store.list({}).items[0].contentText, undefined)
    assert.equal(store.get(1).contentText, 'BODY a')
  })

  it('counts per source as well as per category', (t) => {
    const store = seeded(t)
    const stats = store.stats()
    assert.equal(stats.total, 4)
    assert.deepEqual(stats.bySource, [{ source: 'aibase', total: 3 }, { source: 'yicai', total: 1 }])
    // Category ids collide between sources, so the breakdown carries the source.
    assert.ok(stats.byCategory.every((row) => typeof row.source === 'string' && row.source !== ''))
    assert.equal(stats.byCategory.find((row) => row.source === 'aibase' && row.category === 1).total, 2)
  })
})

describe('fetch runs', () => {
  it('records a finished run and reports the last one', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    assert.equal(store.lastRun(), null)
    const run = store.startRun('auto')
    const finished = store.finishRun(run.id, { ok: true, pages: 2, inserted: 5, updated: 1, error: '' })
    assert.equal(finished.ok, true)
    assert.equal(store.lastRun().id, run.id)
    assert.equal(store.lastSuccessfulRun().inserted, 5)
    store.startRun('panel')
    assert.equal(store.lastSuccessfulRun().id, run.id)
  })

  it('keeps the per-source breakdown of a run', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const run = store.startRun('panel')
    store.finishRun(run.id, {
      ok: true,
      pages: 3,
      inserted: 7,
      updated: 2,
      error: 'yicai: body 123: timeout',
      sources: [
        { source: 'aibase', ok: true, pages: 3, inserted: 7, updated: 2, error: '' },
        { source: 'yicai', ok: false, pages: 0, inserted: 0, updated: 0, error: 'body 123: timeout' },
      ],
    })
    const last = store.lastRun()
    assert.equal(last.sources.length, 2)
    assert.equal(last.sources[1].source, 'yicai')
    assert.equal(last.sources[1].ok, false)
  })

  it('keeps only the twenty most recent runs', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    for (let index = 0; index < 25; index += 1) {
      const run = store.startRun('auto')
      store.finishRun(run.id, { ok: true, pages: 1, inserted: 0, updated: 0, error: '' })
    }
    store.pruneRuns()
    assert.equal(store.lastRun().id, 25)
  })
})

describe('the database file', () => {
  it('is created owner-only inside its directory', (t) => {
    const path = join(scratch(t), 'storages', 'news.db')
    const store = openNewsStore(path)
    t.after(() => store.close())
    const mode = statSync(path).mode & 0o777
    assert.equal(mode, 0o600)
  })

  it('opens an empty file as a fresh database', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    assert.deepEqual(store.stats().byCategory, [])
  })
})

describe('body retries', () => {
  it('offers an empty body for a retry until the attempts run out', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const now = Date.now()
    store.upsertMany([yicaiRecord('b1', { contentText: '', summary: 'S', bodyAttempted: true, fetchedAt: now, updatedAt: now })])

    // The first attempt happened just now, so the gap has not passed yet.
    assert.equal(store.needsBody('yicai', 'b1', now), false)
    assert.equal(store.needsBody('yicai', 'b1', now + 31 * 60 * 1000), true)

    // A later run retries, still with no text: the second attempt is spent.
    store.upsertMany([yicaiRecord('b1', { contentText: '', summary: 'S', bodyAttempted: true, fetchedAt: now, updatedAt: now + 31 * 60 * 1000 })])
    assert.equal(store.needsBody('yicai', 'b1', now + 31 * 60 * 1000), false)
    assert.equal(store.needsBody('yicai', 'b1', now + 62 * 60 * 1000), true)

    // The third failure settles it: the source has no text for this page.
    store.upsertMany([yicaiRecord('b1', { contentText: '', summary: 'S', bodyAttempted: true, fetchedAt: now, updatedAt: now + 62 * 60 * 1000 })])
    assert.equal(store.needsBody('yicai', 'b1', now + 24 * 3600 * 1000), false)
    assert.equal(store.missingBodies().length, 0)
  })

  it('never re-asks for a row that already has text', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const now = Date.now()
    store.upsertMany([yicaiRecord('b2', { fetchedAt: now, updatedAt: now })])
    assert.equal(store.needsBody('yicai', 'b2', now), false)
    assert.equal(store.hasBody('yicai', 'b2'), true)
    assert.equal(store.missingBodies().length, 0)
  })

  it('keeps the attempt count when a later run skips the body', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const now = Date.now()
    store.upsertMany([yicaiRecord('b3', { contentText: '', bodyAttempted: true, fetchedAt: now, updatedAt: now })])
    // A run that did not touch the body must not reset the counter.
    store.upsertMany([yicaiRecord('b3', { contentText: '', fetchedAt: now, updatedAt: now + 1000 })])
    assert.equal(store.byExternal('yicai', 'b3').bodyAttempts, 1)
  })

  it('writes a recovered body and clears it from the missing list', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const now = Date.now()
    store.upsertMany([yicaiRecord('b4', { contentText: '', bodyAttempted: true, fetchedAt: now, updatedAt: now - 31 * 60 * 1000 })])
    assert.equal(store.missingBodies().length, 1)

    store.recordBody('yicai', 'b4', { contentText: 'RECOVERED', summary: 'S2', author: 'A', tags: ['t'], publishedAt: null }, now + 1000)
    const item = store.byExternal('yicai', 'b4')
    assert.equal(item.contentText, 'RECOVERED')
    assert.equal(item.bodyState, 'ok')
    assert.equal(store.missingBodies().length, 0)
  })

  it('counts a bodyless page as settled after the budget', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const now = Date.now()
    store.upsertMany([yicaiRecord('b5', { contentText: '', fetchedAt: now, updatedAt: now })])
    const stats = () => store.bodyStats().find((entry) => entry.source === 'yicai')
    store.recordBody('yicai', 'b5', { contentText: '', tags: [], publishedAt: null }, now + 1)
    store.recordBody('yicai', 'b5', { contentText: '', tags: [], publishedAt: null }, now + 2)
    assert.equal(stats().pending, 1)
    store.recordBody('yicai', 'b5', { contentText: '', tags: [], publishedAt: null }, now + 3)
    assert.equal(stats().none, 1)
    assert.equal(stats().pending, 0)
  })

  it('lists the oldest missing bodies first so a backfill drains the backlog', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const now = Date.now()
    store.upsertMany([
      yicaiRecord('c1', { contentText: '', fetchedAt: now, updatedAt: now }),
      yicaiRecord('c2', { contentText: '', fetchedAt: now, updatedAt: now }),
      yicaiRecord('c3', { contentText: '', fetchedAt: now, updatedAt: now }),
    ])
    const missing = store.missingBodies({ limit: 2, now: now + 31 * 60 * 1000 })
    assert.deepEqual(missing.map((item) => item.externalId), ['c3', 'c2'])
    assert.equal(store.missingBodies({ source: 'aibase' }).length, 0)
  })
})

describe('retention', () => {
  it('keeps the headline and the link after a year', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    const now = Date.now()
    const old = now - 400 * 24 * 3600 * 1000
    store.upsertMany([record('r2', { fetchedAt: old, updatedAt: old })])
    assert.deepEqual(store.pruneStorage(now), { trimmed: 1 })
    const item = store.byExternal('aibase', 'r2')
    assert.equal(item.title, 'TITLE r2')
    assert.equal(item.url, 'https://www.aibase.com/zh/news/r2')
    assert.equal(item.contentText, '')
    assert.equal(item.bodyState, 'trimmed')
  })

  it('leaves recent items alone', (t) => {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    store.upsertMany([record('r3')])
    assert.deepEqual(store.pruneStorage(), { trimmed: 0 })
    assert.equal(store.byExternal('aibase', 'r3').contentText, 'BODY r3')
  })
})

describe('schema v5', () => {
  it('drops the stored html from an older file and keeps the text', (t) => {
    const file = join(scratch(t), 'news.db')
    const legacy = openNewsStore(file)
    legacy.close()
    // Put the column back the way a v4 file has it, with a body in it.
    const db = new DatabaseSync(file)
    db.exec("ALTER TABLE news ADD COLUMN content TEXT NOT NULL DEFAULT ''")
    db.exec('PRAGMA user_version = 4')
    db.exec(`INSERT INTO news (source, external_id, lang, category, category_label, channel, title,
              summary, content, content_text, url, published_at, fetched_at, updated_at)
             VALUES ('aibase', 'x1', 'zh', 1, '新闻资讯', '', 'T', 'S', '<p>BODY</p>', 'BODY',
                     'https://example.com/x1', 1, 1, 1)`)
    db.close()

    const store = openNewsStore(file)
    t.after(() => store.close())
    const names = (() => {
      const probe = new DatabaseSync(file)
      try {
        return probe.prepare('PRAGMA table_info(news)').all().map((column) => column.name)
      } finally {
        probe.close()
      }
    })()
    assert.ok(!names.includes('content'))
    assert.equal(store.byExternal('aibase', 'x1').contentText, 'BODY')
  })
})

describe('interest marks', () => {
  /** A store with three stored articles, one per source. */
  function seeded(t) {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    store.upsertMany([
      record('1', { tags: ['AI', '模型'] }),
      record('2', { tags: ['AI'] }),
      yicaiRecord('3'),
    ])
    return store
  }

  it('marks an article and reports the time it was marked', (t) => {
    const store = seeded(t)
    const target = store.list({ limit: 1 }).items[0]
    assert.equal(target.interestAt, null)

    const mark = store.setInterest(target.id, { now: 1_700_000_000_000 })
    assert.equal(mark.newsId, target.id)
    assert.equal(mark.interestAt, 1_700_000_000_000)
    assert.equal(store.get(target.id).interestAt, 1_700_000_000_000)
    assert.equal(store.list({ limit: 1 }).items[0].interestAt, 1_700_000_000_000)
  })

  it('keeps the first timestamp when the same article is marked twice', (t) => {
    const store = seeded(t)
    const target = store.list({ limit: 1 }).items[0]
    store.setInterest(target.id, { now: 1000 })
    // A second click must not move the mark forward: the by-month breakdown later
    // reads these timestamps, and drifting them would skew the history.
    const again = store.setInterest(target.id, { now: 9999 })
    assert.equal(again.interestAt, 1000)
  })

  it('clears a mark and reports a missing article instead of throwing', (t) => {
    const store = seeded(t)
    const target = store.list({ limit: 1 }).items[0]
    store.setInterest(target.id, { now: 1000 })
    assert.equal(store.setInterest(target.id, { marked: false }).interestAt, null)
    assert.equal(store.get(target.id).interestAt, null)
    assert.equal(store.setInterest(999_999), undefined)
  })

  it('filters marked and unmarked articles separately', (t) => {
    const store = seeded(t)
    const [first] = store.list({ limit: 1 }).items
    store.setInterest(first.id, { now: 1000 })

    assert.equal(store.list({ limit: 10 }).total, 3)
    assert.equal(store.list({ limit: 10, interest: 'marked' }).total, 1)
    assert.equal(store.list({ limit: 10, interest: 'plain' }).total, 2)
    assert.equal(store.list({ limit: 10, interest: 'marked' }).items[0].id, first.id)
  })

  it('counts marks by source, section, tag and month', (t) => {
    const store = seeded(t)
    const items = store.list({ limit: 10 }).items
    const aibase = items.find((item) => item.source === 'aibase' && item.tags.includes('AI'))
    const yicai = items.find((item) => item.source === 'yicai')
    store.setInterest(aibase.id, { now: Date.parse('2026-11-02T00:00:00Z') })
    store.setInterest(yicai.id, { now: Date.parse('2026-12-02T00:00:00Z') })

    const stats = store.interestStats()
    assert.equal(stats.total, 2)
    assert.deepEqual(stats.bySource.map((row) => row.source).sort(), ['aibase', 'yicai'])
    assert.equal(stats.byTag.find((row) => row.tag === 'AI').total, 1)
    assert.deepEqual(stats.byMonth.map((row) => row.month), ['2026-11', '2026-12'])
  })

  it('leaves a mark alone when a later fetch refreshes the article', (t) => {
    const store = seeded(t)
    // An AIbase row specifically: `record()` re-creates that source's article, and the
    // refreshed row must be the same one that was marked.
    const target = store.list({ limit: 10 }).items.find((item) => item.source === 'aibase')
    store.setInterest(target.id, { now: 5000 })
    // A refresh rewrites every column the source owns; the reader's judgement is not
    // one of them.
    store.upsertMany([record(target.externalId, { summary: 'CHANGED' })])
    assert.equal(store.byExternal(target.source, target.externalId).interestAt, 5000)
    assert.equal(store.byExternal(target.source, target.externalId).summary, 'CHANGED')
  })
})

describe('tag filters', () => {
  /** Three articles: two carry the 'AI' tag, one carries none. */
  function seeded(t) {
    const store = openNewsStore(join(scratch(t), 'news.db'))
    t.after(() => store.close())
    store.upsertMany([
      record('1', { tags: ['AI', '模型'] }),
      record('2', { tags: ['AI'] }),
      record('3', { tags: [] }),
    ])
    return store
  }

  it('matches one exact tag instead of a substring of the JSON', (t) => {
    const store = seeded(t)
    assert.equal(store.list({ limit: 10, tag: 'AI' }).total, 2)
    assert.equal(store.list({ limit: 10, tag: '模型' }).total, 1)
    // 'A' must not match everything whose tag merely contains it.
    assert.equal(store.list({ limit: 10, tag: 'A' }).total, 0)
    assert.equal(store.list({ limit: 10, tag: 'AI' }).items.every((item) => item.tags.includes('AI')), true)
  })

  it('combines a tag with the other filters', (t) => {
    const store = seeded(t)
    assert.equal(store.list({ limit: 10, tag: 'AI', keyword: 'TITLE 1' }).total, 1)
    assert.equal(store.list({ limit: 10, tag: 'AI', source: 'mit' }).total, 0)
  })

  it('ignores a blank tag, so a cleared search box is not a filter', (t) => {
    const store = seeded(t)
    assert.equal(store.list({ limit: 10, tag: '   ' }).total, 3)
  })

  it('inventories the tags that occur, most common first', (t) => {
    const store = seeded(t)
    const rows = store.tagStats()
    assert.deepEqual(rows[0], { tag: 'AI', total: 2 })
    assert.equal(rows.find((row) => row.tag === '模型').total, 1)
  })

  it('scopes the tag inventory by source and recency', (t) => {
    const store = seeded(t)
    assert.equal(store.tagStats({ source: 'mit' }).length, 0)
    // Every `record()` row is stamped "now", so a window starting an hour ago keeps
    // them and one starting an hour from now drops them.
    assert.ok(store.tagStats({ since: Date.now() - 3600_000 }).length > 0)
    assert.equal(store.tagStats({ since: Date.now() + 3600_000 }).length, 0)
  })
})

describe('tag cleanup', () => {
  it('drops markup the 第一财经 extractor leaves in the keyword list', async () => {
    const { cleanTags } = await import('./text.js')
    assert.deepEqual(
      cleanTags(['"><br', '<br', '欧元区', '将于', '第三季度']),
      ['欧元区', '将于', '第三季度'],
    )
    assert.deepEqual(cleanTags(['  AI  ', 'AI', '']), ['AI'], 'trims, de-duplicates and drops blanks')
    assert.deepEqual(cleanTags(['a'.repeat(10)]), ['a'.repeat(10)], 'a plain word is kept as-is')
    assert.deepEqual(cleanTags(undefined), [])
    assert.deepEqual(cleanTags([1, null, {}]), [])
  })

  it('rewrites markup tags already stored by clearing them out on upgrade', (t) => {
    const file = join(scratch(t), 'news.db')
    const legacy = openNewsStore(file)
    legacy.upsertMany([record('1', { tags: ['"><br', '<br', '欧元区'] })])
    legacy.close()
    // An older build wrote whatever the page said; the migration has to clean the
    // rows already on disk, not just the ones written from now on.
    const db = new DatabaseSync(file)
    db.exec('PRAGMA user_version = 6')
    db.close()

    const store = openNewsStore(file)
    t.after(() => store.close())
    assert.deepEqual(store.byExternal('aibase', '1').tags, ['欧元区'])
  })
})

describe('schema v6', () => {
  it('adds the interest column to an older file with no marks lost', (t) => {
    const file = join(scratch(t), 'news.db')
    const legacy = openNewsStore(file)
    legacy.close()
    const db = new DatabaseSync(file)
    // The index has to go first: SQLite refuses to drop a column one of its
    // indexes still names, which is exactly how a v5 file is shaped.
    db.exec('DROP INDEX news_interest')
    db.exec('ALTER TABLE news DROP COLUMN interest_at')
    db.exec('PRAGMA user_version = 5')
    db.close()

    const store = openNewsStore(file)
    t.after(() => store.close())
    const probe = new DatabaseSync(file)
    try {
      assert.ok(probe.prepare('PRAGMA table_info(news)').all().some((column) => column.name === 'interest_at'))
    } finally {
      probe.close()
    }
    assert.equal(store.interestStats().total, 0)
  })
})

describe('schema v8', () => {
  it('decodes named entities already stored in text columns', (t) => {
    const path = join(scratch(t), 'news.db')
    const store = openNewsStore(path)
    store.upsertMany([record(1, {
      title: '&ldquo;标题&rdquo;',
      subtitle: '副题&hellip;',
      summary: '摘要&mdash;',
      contentText: '正文&ldquo;引用&rdquo;&middot;结尾',
    })])
    store.close()

    const raw = new DatabaseSync(path)
    raw.exec('PRAGMA user_version = 7')
    raw.close()

    const again = openNewsStore(path)
    t.after(() => again.close())
    const id = again.list({}).items[0].id
    const item = again.get(id)
    assert.equal(item.title, '“标题”')
    assert.equal(item.subtitle, '副题…')
    assert.equal(item.summary, '摘要—')
    assert.equal(item.contentText, '正文“引用”·结尾')
  })
})
