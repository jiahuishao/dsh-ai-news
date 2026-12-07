import test from 'node:test'
import assert from 'node:assert/strict'

import { newsTool } from './tool.js'

/**
 * A stored-list row, in the shape `store.list()` returns (`toListItem`, not
 * `toItem`: the list projection carries no body).
 */
function record(overrides = {}) {
  return {
    id: 1,
    source: 'aibase',
    externalId: '1',
    lang: 'zh',
    category: 1,
    categoryLabel: '模型',
    channel: '',
    title: 'TITLE',
    subtitle: '',
    summary: 'SUMMARY',
    url: 'https://www.aibase.com/zh/news/1',
    thumb: '',
    tags: ['tag'],
    sourceName: 'AIbase基地',
    publishedAt: Date.now(),
    fetchedAt: Date.now(),
    interestAt: null,
    ...overrides,
  }
}

/**
 * A store stub: the tool is a pure function of the store interface, so the tests
 * count calls instead of writing to SQLite. `list` echoes its own arguments back,
 * which is how the filter-forwarding tests assert without a database.
 */
function stubStore(overrides = {}) {
  const calls = { list: [], tagStats: [], setInterest: [] }
  const base = {
    stats: () => ({ total: 3 }),
    list: (options) => { calls.list.push(options); return { items: [record({ id: 1, title: 'TITLE 1', summary: 'SUMMARY 1' })], total: 1 } },
    tagStats: (options) => { calls.tagStats.push(options); return [{ tag: '大模型', total: 7 }] },
    get: () => undefined,
    setInterest: (id, options) => { calls.setInterest.push({ id, options }); return { newsId: id, interestAt: null } },
    interestStats: () => ({ total: 0, bySource: [], byCategory: [], byChannel: [], byTag: [], byMonth: [] }),
    settings: () => ({ autoFetch: false, intervalMinutes: 60, sources: {} }),
    lastRun: () => null,
  }
  return { store: { ...base, ...overrides }, calls }
}

/** Run one action against a stub and return the text. */
async function run(options, args) {
  const tool = newsTool({ fetchMore: async () => ({ ok: true, pages: 0, inserted: 0, updated: 0, error: '', sources: [] }), backfill: async () => ({ total: 0, fetched: 0, sources: [], errors: [] }), lastError: () => null, ...options })
  return tool.execute(args)
}

test('ai_news tool', async (t) => {
  await t.test('backfill forwards its source instead of throwing on an undefined variable', async () => {
    // The regression: the inline version read `params.source`, which did not exist
    // in that scope, so every backfill call failed with "params is not defined".
    const seen = []
    const result = await run({
      store: stubStore().store,
      backfill: async (options) => { seen.push(options); return { total: 0, fetched: 0, sources: [], errors: [] } },
    }, { action: 'backfill', source: 'yicai' })
    assert.deepEqual(seen, [{ source: 'yicai' }])
    assert.match(result.text, /Backfilled 0 of 0/)
  })

  await t.test('backfill without a source passes undefined, meaning every source', async () => {
    const seen = []
    await run({
      store: stubStore().store,
      backfill: async (options) => { seen.push(options); return { total: 0, fetched: 0, sources: [], errors: [] } },
    }, { action: 'backfill' })
    assert.deepEqual(seen, [{ source: undefined }])
  })

  await t.test('backfill rejects an unknown source', async () => {
    await assert.rejects(
      run({ store: stubStore().store }, { action: 'backfill', source: 'nope' }),
      /source must be one of aibase, yicai, mit/,
    )
  })

  await t.test('list forwards tag, keyword, recency and interest to the store', async () => {
    const { store, calls } = stubStore()
    await run({ store }, { action: 'list', tag: '大模型', keyword: '芯片', sinceHours: 24, interest: 'marked', source: 'mit', category: 1 })
    const options = calls.list[0]
    assert.equal(options.tag, '大模型')
    assert.equal(options.keyword, '芯片')
    assert.equal(options.source, 'mit')
    assert.equal(options.category, 1)
    assert.equal(options.interest, 'marked')
    // The bound is absolute, so allow the couple of milliseconds the call takes.
    assert.ok(Math.abs(options.since - (Date.now() - 24 * 3600 * 1000)) < 5000)
  })

  await t.test('list clamps limit and drops junk filters', async () => {
    const { store, calls } = stubStore()
    await run({ store }, { action: 'list', limit: 5000, interest: 'sideways', sinceHours: -3 })
    assert.equal(calls.list[0].limit, 100, 'limit is capped at MAX_LIST')
    assert.equal(calls.list[0].interest, '', 'an unknown interest value is not a filter')
    assert.equal(calls.list[0].since, 0, 'a negative window means no bound')
  })

  await t.test('list rejects a source that does not exist before touching the store', async () => {
    const { store, calls } = stubStore()
    await assert.rejects(run({ store }, { action: 'list', source: 'reuters' }), /source must be one of/)
    assert.equal(calls.list.length, 0)
  })

  await t.test('list rejects a category that belongs to no source', async () => {
    await assert.rejects(run({ store: stubStore().store }, { action: 'list', category: 99 }), /category 99 is not a section/)
  })

  await t.test('list says how to start when the archive is empty', async () => {
    const result = await run({ store: stubStore({ stats: () => ({ total: 0 }) }).store }, { action: 'list' })
    assert.match(result.text, /No articles are stored yet/)
  })

  await t.test('tags reports counts plus how to use them', async () => {
    const { store, calls } = stubStore()
    const result = await run({ store }, { action: 'tags', source: 'aibase', limit: 10 })
    assert.equal(calls.tagStats[0].source, 'aibase')
    assert.equal(calls.tagStats[0].limit, 10)
    assert.match(result.text, /大模型 \(7\)/)
    assert.match(result.text, /Pass one of these as `tag`/)
  })

  await t.test('tags says so when nothing matches', async () => {
    const result = await run({ store: stubStore({ tagStats: () => [] }).store }, { action: 'tags' })
    assert.match(result.text, /No tagged article/)
  })

  await t.test('get requires a positive id and names the action', async () => {
    await assert.rejects(run({ store: stubStore().store }, { action: 'get' }), /required for get/)
    await assert.rejects(run({ store: stubStore().store }, { action: 'get', id: 0 }), /required for get/)
  })

  await t.test('get reports a missing article', async () => {
    await assert.rejects(run({ store: stubStore().store }, { action: 'get', id: 42 }), /no stored article with id 42/)
  })

  await t.test('mark clears when marked is false and defaults to marking', async () => {
    const { store, calls } = stubStore()
    await run({ store }, { action: 'mark', id: 7 })
    await run({ store }, { action: 'mark', id: 8, marked: false })
    assert.deepEqual(calls.setInterest, [
      { id: 7, options: { marked: true } },
      { id: 8, options: { marked: false } },
    ])
  })

  await t.test('fetch reports per-source counts', async () => {
    const result = await run({
      store: stubStore().store,
      fetchMore: async () => ({
        ok: true, pages: 4, inserted: 2, updated: 9, error: '',
        sources: [{ source: 'aibase', ok: true, pages: 2, inserted: 2, updated: 5 }, { source: 'mit', ok: true, pages: 2, inserted: 0, updated: 4 }],
      }),
    }, { action: 'fetch' })
    assert.match(result.text, /Fetched 4 pages: 2 new articles, 9 refreshed/)
    assert.match(result.text, /aibase: ok 2p \+2\/~5/)
  })

  await t.test('fetch surfaces a failed run', async () => {
    const result = await run({
      store: stubStore().store,
      fetchMore: async () => ({ ok: false, pages: 0, inserted: 0, updated: 0, error: 'network down', sources: [] }),
    }, { action: 'fetch' })
    assert.match(result.text, /Fetch failed: network down/)
  })

  await t.test('interests explains an empty history', async () => {
    const result = await run({ store: stubStore().store }, { action: 'interests' })
    assert.match(result.text, /Nothing is marked/)
  })

  await t.test('an unknown action lists the valid ones', async () => {
    await assert.rejects(run({ store: stubStore().store }, { action: 'delete' }), /expected list, get, tags, fetch, backfill, mark, interests or status/)
  })

  await t.test('every action the schema advertises is handled', async () => {
    const tool = newsTool({ store: stubStore().store, fetchMore: async () => ({ ok: true, pages: 0, inserted: 0, updated: 0, error: '', sources: [] }), backfill: async () => ({ total: 0, fetched: 0, sources: [], errors: [] }), lastError: () => null })
    const advertised = tool.parameters.properties.action.enum
    for (const action of advertised) {
      // A handled action either resolves or throws a message that is not the
      // "unknown action" one; both are fine, an unhandled action is not.
      try {
        await tool.execute({ action })
      } catch (error) {
        assert.doesNotMatch(String(error.message), /unknown action/, `action '${action}' is advertised but unhandled`)
      }
    }
  })
})
