/**
 * AI news — MIT Technology Review adapter tests.
 *
 * Offline: `fetch` is replaced for the duration of each case. The feed fixture is a
 * real response saved from the live site, because the two facts that matter (the
 * body lives in `content:encoded`, not the truncated `description`) only show up in
 * a real document.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { CATEGORIES, fetchNews, SourceError, toRecord } from './source-mit.js'

const realFetch = globalThis.fetch
const feedXml = readFileSync(fileURLToPath(new URL('./fixtures/mit-feed.xml', import.meta.url)), 'utf8')

/** Replace `fetch` for one case; the returned list records every request made. */
function stubFetch(t, responder) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    const result = responder(String(url), init)
    if (result instanceof Error) throw result
    const { status = 200, text = '', headers = {} } = result
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => headers[name] ?? null },
      text: async () => text,
    }
  }
  t.after(() => { globalThis.fetch = realFetch })
  return calls
}

/** One `<item>` block pulled out of the saved feed, by index. */
function item(index) {
  return [...feedXml.matchAll(/<item[^>]*>([\s\S]*?)<\/item>/g)][index][1]
}

describe('category list', () => {
  it('is one unsectioned article bucket', () => {
    assert.deepEqual(CATEGORIES.map((entry) => entry.id), [1])
    assert.equal(CATEGORIES[0].en, 'Articles')
  })
})

describe('one feed item', () => {
  it('takes the body from content:encoded, not the truncated description', () => {
    const record = toRecord(item(0), { category: 1, now: 1 })
    assert.equal(record.source, 'mit')
    assert.equal(record.lang, 'en')
    assert.equal(record.categoryLabel, 'Articles')
    // The description ends in an ellipsis; the body does not.
    assert.ok(record.contentText.length > record.summary.length)
    assert.ok(!/…\s*$/.test(record.contentText))
    assert.ok(record.contentText.length > 1_000)
  })

  it('reads the author, the date and the permalink', () => {
    const record = toRecord(item(0), { category: 1, now: 1 })
    assert.ok(record.author.length > 0)
    assert.equal(record.sourceName, 'MIT Technology Review')
    assert.ok(record.publishedAt !== null)
    assert.match(record.url, /^https:\/\/www\.technologyreview\.com\/\d{4}\/\d{2}\/\d{2}\//)
    assert.match(record.externalId, /^https:\/\/www\.technologyreview\.com\/\?p=\d+$/)
  })

  it('does not ask for a second body request', () => {
    // The feed either carries the whole article or nothing, so an empty body is a
    // settled fact rather than something to retry.
    const record = toRecord(item(0), { category: 1, now: 1 })
    assert.equal(record.bodyAttempted, false)
  })

  it('rejects an item with no title or no link', () => {
    assert.equal(toRecord('<title></title><link>https://x/y</link>', { category: 1, now: 1 }), null)
    assert.equal(toRecord('<title>T</title>', { category: 1, now: 1 }), null)
  })
})

describe('a whole fetch', () => {
  it('maps the saved feed into records and reports its oldest item', async (t) => {
    stubFetch(t, () => ({ text: feedXml }))
    const result = await fetchNews({})
    assert.equal(result.records.length, 10)
    assert.equal(result.pages, 1)
    assert.deepEqual(result.errors, [])
    assert.ok(result.oldest !== null)
    for (const record of result.records) {
      assert.equal(record.lang, 'en')
      assert.ok(record.title.length > 0)
    }
  })

  it('requests the feed once, with a browser user agent', async (t) => {
    const calls = stubFetch(t, () => ({ text: feedXml }))
    await fetchNews({})
    assert.equal(calls.length, 1)
    assert.equal(calls[0].url, 'https://www.technologyreview.com/feed/')
    assert.match(calls[0].init.headers['user-agent'], /Mozilla\/5\.0/)
  })

  it('throws a SourceError when the feed answers a failure', async (t) => {
    stubFetch(t, () => ({ status: 503, text: 'down' }))
    await assert.rejects(fetchNews({}), (error) => error instanceof SourceError && error.status === 503)
  })

  it('reports an empty feed instead of pretending it succeeded', async (t) => {
    stubFetch(t, () => ({ text: '<rss><channel></channel></rss>' }))
    const result = await fetchNews({})
    assert.deepEqual(result.records, [])
    assert.deepEqual(result.errors, ['feed contained no items'])
  })
})
