/**
 * AI news — 第一财经 adapter tests.
 *
 * Offline: `fetch` is replaced for the duration of each case, and the two facts
 * that matter (the `#multi-text` body container and the zone-less `CreateDate`)
 * are pinned with pages saved from the live site in `fixtures/`.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  CATEGORIES,
  articleUrl,
  fetchNews,
  fetchPage,
  parseArticlePage,
} from './source-yicai.js'

const realFetch = globalThis.fetch

/** One article page saved from the live site (2026-12-06, 北京市发布暴雪蓝色预警). */
const articleHtml = readFileSync(fileURLToPath(new URL('./fixtures/yicai-article.html', import.meta.url)), 'utf8')
/** Five rows of the live mixed feed, one of them a video and one from the A股 channel. */
const listRows = JSON.parse(readFileSync(fileURLToPath(new URL('./fixtures/yicai-list.json', import.meta.url)), 'utf8'))

/** Replace `fetch` for one case; the returned list records every request made. */
function stubFetch(t, responder) {
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init })
    const result = responder(String(url), init)
    if (result instanceof Error) throw result
    const { status = 200, body, text } = result
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => (text === undefined ? 'application/json' : 'text/html') },
      text: async () => (text !== undefined ? text : JSON.stringify(body)),
    }
  }
  t.after(() => { globalThis.fetch = realFetch })
  return calls
}

/** One feed row, shaped like the endpoint's own record. */
function row(id, overrides = {}) {
  return {
    NewsID: id,
    NewsTitle: `TITLE ${id}`,
    NewsNotes: `NOTES ${id}`,
    NewsType: 10,
    CreateDate: '2026-12-06T09:46:57',
    ChannelName: '资讯',
    NewsAuthor: '',
    NewsSource: '第一财经',
    originPic: '',
    url: `/news/${id}.html`,
    ...overrides,
  }
}

describe('article urls', () => {
  it('always builds the article shape, whatever type the row claims', () => {
    assert.equal(articleUrl(103469568), 'https://www.yicai.com/news/103469568.html')
    // A row of another type is dropped before this is called, but the URL builder
    // must still answer rather than crash on an id it was handed.
    assert.equal(articleUrl(103469568, 12), 'https://www.yicai.com/news/103469568.html')
    assert.equal(articleUrl(103469568, 14), 'https://www.yicai.com/news/103469568.html')
  })
})

describe('one article page', () => {
  it('reads exactly the body element from a live page', () => {
    const detail = parseArticlePage(articleHtml)
    assert.match(detail.contentText, /^据央视新闻，北京市气象局今天9时发布暴雪蓝色预警/)
    // The report button follows the body's closing div and must not be captured.
    assert.match(detail.contentText, /请注意防范。$/)
    assert.ok(!detail.contentText.includes('举报'))
  })

  it('reads the intro, the timestamp, the author and the tags', () => {
    const detail = parseArticlePage(articleHtml)
    assert.equal(detail.summary, '北京市发布暴雪蓝色预警')
    assert.equal(detail.author, '')
    assert.deepEqual(detail.tags, ['山区', '降雪量', '地区', '毫米', '北京市'])
  })

  it('reads the zone-less timestamp as Beijing time', () => {
    const detail = parseArticlePage(articleHtml)
    assert.equal(new Date(detail.publishedAt).toISOString(), '2026-12-06T01:28:27.000Z')
  })

  it('returns an empty body for a page without one (video, picture story, topic)', () => {
    const detail = parseArticlePage('<html><body><div class="intro">视频简介</div></body></html>')
    assert.equal(detail.contentText, '')
    assert.equal(detail.summary, '视频简介')
    assert.equal(detail.publishedAt, null)
  })

  it('stops at the body element even when nested divs and a footer follow', () => {
    const page = '<div id="multi-text" class="f-cb"><p>只有正文</p><div>嵌套</div></div><div>页脚</div>'
    assert.equal(parseArticlePage(page).contentText, '只有正文\n嵌套')
  })

  it('does not run past the body when the end marker is missing', () => {
    const page = '<div id="multi-text"><p>只有正文</p></div><div>页脚</div>'
    assert.equal(parseArticlePage(page).contentText, '只有正文')
  })

  it('rejects an empty page instead of storing a blank item', () => {
    assert.throws(() => parseArticlePage(''), /empty article page/)
    assert.throws(() => parseArticlePage(null), /empty article page/)
  })
})

describe('one page of the feed', () => {
  it('calls the list endpoint with the requested paging', async (t) => {
    const calls = stubFetch(t, () => ({ body: listRows }))
    const rows = await fetchPage({ page: 2, pageSize: 50 })
    assert.equal(rows.length, listRows.length)
    assert.match(calls[0].url, /\/api\/ajax\/getlatest\?page=2&pagesize=50$/)
  })

  it('clamps a page size the endpoint would ignore', async (t) => {
    const calls = stubFetch(t, () => ({ body: [] }))
    await fetchPage({ pageSize: 900 })
    assert.match(calls[0].url, /pagesize=50$/)
    await fetchPage({ pageSize: 0 })
    assert.match(calls[1].url, /pagesize=1$/)
  })

  it('reports a non-JSON response as a source error with the first bytes', async (t) => {
    stubFetch(t, () => ({ text: '<html>challenge</html>' }))
    await assert.rejects(fetchPage({}), /did not return JSON/)
  })

  it('reports an HTTP failure with its status', async (t) => {
    stubFetch(t, () => ({ status: 503, text: '' }))
    await assert.rejects(fetchPage({}), (error) => error.status === 503)
  })

  it('reports a network failure as a source error, not a crash', async (t) => {
    stubFetch(t, () => new Error('ECONNRESET'))
    await assert.rejects(fetchPage({}), /request failed.*ECONNRESET/)
  })

  it('rejects an array-shaped payload that is not a list of rows', async (t) => {
    stubFetch(t, () => ({ body: { error: 'nope' } }))
    await assert.rejects(fetchPage({}), /unexpected list payload/)
  })
})

describe('a whole fetch', () => {
  /** Answer the list endpoint with fixed rows and the article pages with a body. */
  function site(rows, bodyFor = (id) => `<div id="multi-text"><p>BODY ${id}</p></div><div id="jb_report">举报</div>`) {
    return (url) => {
      if (url.includes('/api/ajax/getlatest')) return { body: rows }
      const id = /(\d+)\.html$/.exec(url)?.[1] ?? ''
      return { text: bodyFor(id) }
    }
  }

  it('keeps the article rows of a mixed page', async (t) => {
    stubFetch(t, site([row(1), row(2)]))
    const result = await fetchNews({ categories: [10], maxPages: 1 })
    assert.equal(result.records.length, 2)
    assert.equal(result.records[0].source, 'yicai')
    assert.equal(result.records[0].category, 10)
    assert.equal(result.records[0].categoryLabel, '文章')
    // The row's own url is trusted over the type-derived one; it is what the site links to.
    assert.equal(result.records[1].url, 'https://www.yicai.com/news/2.html')
    assert.equal(result.records[1].channel, '资讯')
  })

  it('drops every non-article row before fetching a body', async (t) => {
    const calls = stubFetch(t, site([
      row(1),
      row(2, { NewsType: 12, url: '/video/2.html' }),
      row(3, { NewsType: 11, url: '/image/3.html' }),
      row(4, { NewsType: 14, url: '/topic/4/' }),
      row(5, { NewsType: 19, url: '/live/5.html' }),
    ]))
    const result = await fetchNews({ categories: [10], maxPages: 1 })
    assert.deepEqual(result.records.map((record) => record.externalId), ['1'])
    // One body request for the one article, and none for the four other types.
    const bodyCalls = calls.filter((call) => !call.url.includes('/api/ajax/getlatest'))
    assert.deepEqual(bodyCalls.map((call) => call.url), ['https://www.yicai.com/news/1.html'])
  })

  it('keeps articles even when the saved setting still asks for another type', async (t) => {
    stubFetch(t, site([row(1)]))
    const result = await fetchNews({ categories: [12], maxPages: 1 })
    assert.deepEqual(result.records.map((record) => record.externalId), ['1'])
  })

  it('reads the body once per item and skips it when the store already has it', async (t) => {
    const calls = stubFetch(t, site([row(1), row(2)]))
    const first = await fetchNews({ categories: [10], maxPages: 1 })
    assert.equal(first.records.filter((record) => record.contentText !== '').length, 2)
    const bodyCalls = calls.filter((call) => !call.url.includes('/api/ajax/getlatest'))
    assert.equal(bodyCalls.length, 2)

    // `needsBody` is the store's answer to "is this item still owed a body", so a
    // store that has every body answers false for all of them.
    const needsBody = () => false
    const second = await fetchNews({ categories: [10], maxPages: 1, needsBody })
    const secondBodyCalls = calls.filter((call) => !call.url.includes('/api/ajax/getlatest'))
    assert.equal(secondBodyCalls.length, 2, 'no extra body request for an item that already has one')
    assert.equal(second.records.every((record) => record.contentText === ''), true)
  })

  it('reads the body of an item the store says still needs one', async (t) => {
    // The regression this guards: the store's answer is "needs a body", not
    // "already has one". Inverting it here silently stores every article as a
    // headline with no text, which is invisible until someone reads the rows.
    const calls = stubFetch(t, site([row(1), row(2)]))
    const asked = []
    const needsBody = (source, externalId) => {
      asked.push(externalId)
      return externalId === '2'
    }
    const result = await fetchNews({ categories: [10], maxPages: 1, needsBody })
    assert.deepEqual(asked, ['1', '2'])
    const bodyCalls = calls.filter((call) => !call.url.includes('/api/ajax/getlatest'))
    assert.equal(bodyCalls.length, 1, 'only the item that still needs a body is requested')
    assert.match(bodyCalls[0].url, /\/news\/2\.html$/)
    assert.equal(result.records.find((record) => record.externalId === '2').contentText !== '', true)
    assert.equal(result.records.find((record) => record.externalId === '1').contentText, '')
  })

  it('still stores the row when its body fails', async (t) => {
    stubFetch(t, (url) => {
      if (url.includes('/api/ajax/getlatest')) return { body: [row(1)] }
      return new Error('ECONNRESET')
    })
    const result = await fetchNews({ categories: [10], maxPages: 1 })
    assert.equal(result.records.length, 1)
    assert.equal(result.records[0].contentText, '')
    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /body 1/)
  })

  it('falls back to the row url and keeps an absolute one as given', async (t) => {
    stubFetch(t, site([row(1, { url: '' }), row(2, { url: 'https://www.yicai.com/news/999.html' })]))
    const result = await fetchNews({ categories: [10], maxPages: 1 })
    assert.equal(result.records[0].url, 'https://www.yicai.com/news/1.html')
    assert.equal(result.records[1].url, 'https://www.yicai.com/news/999.html')
  })

  it('skips a row without an id or a title instead of failing the page', async (t) => {
    stubFetch(t, site([row(1), { ...row(2), NewsTitle: '  ' }, { ...row(3), NewsID: null }]))
    const result = await fetchNews({ categories: [10], maxPages: 1 })
    assert.deepEqual(result.records.map((record) => record.externalId), ['1'])
  })

  it('stops at the end of the feed instead of walking empty pages', async (t) => {
    const calls = stubFetch(t, site([row(1)]))
    const result = await fetchNews({ categories: [10], pageSize: 5, maxPages: 4 })
    assert.equal(result.pages, 1)
    assert.equal(calls.filter((call) => call.url.includes('/api/ajax/getlatest')).length, 1)
  })

  it('keeps the rows already read when a later page fails', async (t) => {
    let page = 0
    stubFetch(t, (url) => {
      if (!url.includes('/api/ajax/getlatest')) return { text: '<div id="multi-text"><p>x</p></div>' }
      page += 1
      return page === 1 ? { body: [row(1)] } : { status: 500, text: '' }
    })
    const result = await fetchNews({ categories: [10], pageSize: 1, maxPages: 3 })
    assert.equal(result.records.length, 1)
    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /page 2/)
  })

  it('reads a page of many items with bounded concurrency', async (t) => {
    // Ten rows, and the body responder reports how many requests overlapped.
    let active = 0
    let peak = 0
    const rows = Array.from({ length: 10 }, (_value, index) => row(index + 1))
    globalThis.fetch = async (url) => {
      const text = String(url)
      if (text.includes('/api/ajax/getlatest')) {
        return { ok: true, status: 200, text: async () => JSON.stringify(rows), headers: { get: () => 'application/json' } }
      }
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return { ok: true, status: 200, text: async () => '<div id="multi-text"><p>b</p></div>', headers: { get: () => 'text/html' } }
    }
    t.after(() => { globalThis.fetch = realFetch })
    const result = await fetchNews({ categories: [10], pageSize: 10, maxPages: 1 })
    assert.equal(result.records.length, 10)
    assert.ok(peak <= 6, `expected at most 6 concurrent body reads, saw ${peak}`)
    assert.ok(peak > 1, 'expected the bodies to be read concurrently')
  })
})

describe('the category list', () => {
  it('offers the article section only', () => {
    assert.deepEqual(CATEGORIES.map((entry) => entry.id), [10])
    for (const entry of CATEGORIES) assert.ok(entry.zh !== '' && entry.en !== '')
  })
})

describe('the watermark stop', () => {
  /** Two pages: a fresh one and one that is entirely older than the store. */
  function twoPages() {
    return (url) => {
      if (!url.includes('/api/ajax/getlatest')) return { text: '<div id="multi-text"><p>B</p></div>' }
      const page = Number(new URL(url).searchParams.get('page') ?? '1')
      if (page === 1) return { body: [row(11, { CreateDate: '2026-12-06T09:00:00' })] }
      return { body: [row(12, { CreateDate: '2026-12-04T09:00:00' })] }
    }
  }

  it('does not walk past a page that predates the store', async (t) => {
    const calls = stubFetch(t, twoPages())
    // Newest stored story is 2026-12-06T08:00 Beijing; page 2 is two days older, so
    // it is past the two-hour overlap and the walk ends there.
    const since = Date.parse('2026-12-06T08:00:00+08:00')
    // One row per page: a page shorter than the requested size ends the walk on its
    // own, which would hide what this case is about.
    const result = await fetchNews({ categories: [10], pageSize: 1, maxPages: 5, since })
    const listPages = calls.filter((call) => call.url.includes('/api/ajax/getlatest'))
    assert.equal(listPages.length, 2)
    assert.equal(result.pages, 2)
  })

  it('always reads the first page, even when the store is ahead of it', async (t) => {
    const calls = stubFetch(t, twoPages())
    const since = Date.parse('2026-12-07T00:00:00+08:00')
    const result = await fetchNews({ categories: [10], pageSize: 1, maxPages: 5, since })
    const listPages = calls.filter((call) => call.url.includes('/api/ajax/getlatest'))
    assert.equal(listPages.length, 1)
    assert.equal(result.pages, 1)
  })

  it('reports the oldest publish time it saw', async (t) => {
    stubFetch(t, twoPages())
    const result = await fetchNews({ categories: [10], maxPages: 1 })
    assert.equal(result.oldest, Date.parse('2026-12-06T09:00:00+08:00'))
  })
})
