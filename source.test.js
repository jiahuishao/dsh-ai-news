/**
 * AI news — source adapter tests.
 *
 * Everything here runs offline: `fetch` is replaced for the duration of a case, so
 * the suite asserts the adapter's own parsing, normalization and paging rules
 * without depending on aibase.com being up or its content being unchanged.
 */

import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'
import {
  CATEGORIES,
  SourceError,
  articleUrl,
  fetchDetail,
  fetchNews,
  fetchPage,
  htmlToText,
  parseTimestamp,
} from './source-aibase.js'

const realFetch = globalThis.fetch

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
      text: async () => (text !== undefined ? text : JSON.stringify(body)),
    }
  }
  t.after(() => { globalThis.fetch = realFetch })
  return calls
}

/** One list row shaped like the source's own record. */
function row(id, overrides = {}) {
  return {
    Id: id,
    title: `TITLE ${id}`,
    subtitle: '',
    description: `DESC ${id}`,
    thumb: 'https://pic.example/t.jpg',
    classname: '',
    summary: `<p>BODY ${id}</p>`,
    tags: '["a","b"]',
    sourcename: 'AIbase基地',
    author: '',
    status: '1',
    url: '',
    type: 1,
    addtime: '2026-12-04 16:32:20',
    updtime: '2026-12-04 16:32:20',
    weight: 1,
    pv: 10,
    ...overrides,
  }
}

describe('article urls and timestamps', () => {
  it('builds the public article url from the id and language', () => {
    assert.equal(articleUrl(32719, 'zh'), 'https://www.aibase.com/zh/news/32719')
    assert.equal(articleUrl(32719, 'en'), 'https://www.aibase.com/en/news/32719')
    assert.equal(articleUrl(7, 'fr'), 'https://www.aibase.com/zh/news/7')
  })

  it('reads the list format as Beijing time', () => {
    const epoch = parseTimestamp('2026-12-04 16:32:20')
    assert.equal(epoch, Date.UTC(2026, 11, 4, 8, 32, 20))
    assert.equal(new Date(epoch).toISOString(), '2026-12-04T08:32:20.000Z')
  })

  it('reads the detail format with an explicit offset', () => {
    assert.equal(parseTimestamp('2026-12-04T16:32:20+08:00'), Date.UTC(2026, 11, 4, 8, 32, 20))
  })

  it('returns null rather than NaN for a value it cannot read', () => {
    assert.equal(parseTimestamp(''), null)
    assert.equal(parseTimestamp('not a date'), null)
    assert.equal(parseTimestamp(undefined), null)
  })
})

describe('body html to text', () => {
  it('turns block tags into line breaks and drops markup', () => {
    const text = htmlToText('<p>第一段</p><p>第二段</p>')
    assert.equal(text, '第一段\n第二段')
  })

  it('keeps the text of the source’s inline wrappers', () => {
    const text = htmlToText('<p>用 <link-block>Ollama</link-block> 跑 <b>本地模型</b></p>')
    assert.equal(text, '用 Ollama 跑 本地模型')
  })

  it('drops scripts and styles entirely', () => {
    const text = htmlToText('<style>p{color:red}</style><p>正文</p><script>alert(1)</script>')
    assert.equal(text, '正文')
  })

  it('marks list items and decodes the common entities', () => {
    const text = htmlToText('<ul><li>A &amp; B</li><li>C</li></ul>')
    assert.equal(text, '• A & B\n• C')
  })

  it('decodes the typographic entities Yicai puts in its prose', () => {
    const text = htmlToText('<p>&ldquo;增长&rdquo;&hellip;&mdash;&middot;&times;</p>')
    assert.equal(text, '“增长”…—·×')
  })

  it('decodes an entity that was escaped twice', () => {
    const text = htmlToText('<p>&amp;ldquo;引用&amp;rdquo;</p>')
    assert.equal(text, '“引用”')
  })

  it('leaves an unknown entity alone instead of deleting it', () => {
    assert.equal(htmlToText('<p>A &madeup; B</p>'), 'A &madeup; B')
  })

  it('returns an empty string for empty or non-string input', () => {
    assert.equal(htmlToText(''), '')
    assert.equal(htmlToText(null), '')
  })
})

describe('one page of the feed', () => {
  it('calls the list endpoint with the requested paging and language', (t) => {
    const calls = stubFetch(t, () => ({ body: [row(1), row(2)] }))
    return fetchPage({ lang: 'zh', category: 1, page: 2, pageSize: 30 }).then((rows) => {
      assert.equal(rows.length, 2)
      const url = new URL(calls[0].url)
      assert.equal(url.pathname, '/djflkdsoisknfoklsyhownfrlewfknoiaewf/ai/GetAiInfoList.aspx')
      assert.equal(url.searchParams.get('flag'), 'zh')
      assert.equal(url.searchParams.get('type'), '1')
      assert.equal(url.searchParams.get('page'), '2')
      assert.equal(url.searchParams.get('pagesize'), '30')
      assert.equal(calls[0].init.headers.referer, 'https://www.aibase.com/zh/news')
    })
  })

  it('clamps a page size the source would ignore', async (t) => {
    const calls = stubFetch(t, () => ({ body: [] }))
    await fetchPage({ lang: 'en', category: 6, page: 1, pageSize: 500 })
    assert.equal(new URL(calls[0].url).searchParams.get('pagesize'), '50')
    assert.equal(new URL(calls[0].url).searchParams.get('flag'), 'en')
  })

  it('reports a non-JSON response as a source error', async (t) => {
    stubFetch(t, () => ({ status: 200, text: '<html>blocked</html>' }))
    await assert.rejects(fetchPage({ lang: 'zh', category: 1, page: 1 }), (error) => {
      assert.ok(error instanceof SourceError)
      assert.match(error.message, /did not return JSON/)
      return true
    })
  })

  it('reports an HTTP failure with its status', async (t) => {
    stubFetch(t, () => ({ status: 502, body: {} }))
    await assert.rejects(fetchPage({ lang: 'zh', category: 1, page: 1 }), (error) => {
      assert.ok(error instanceof SourceError)
      assert.equal(error.status, 502)
      return true
    })
  })

  it('reports a network failure as a source error, not a crash', async (t) => {
    stubFetch(t, () => new Error('getaddrinfo ENOTFOUND'))
    await assert.rejects(fetchPage({ lang: 'zh', category: 1, page: 1 }), (error) => {
      assert.ok(error instanceof SourceError)
      assert.match(error.message, /ENOTFOUND/)
      return true
    })
  })
})

describe('one article', () => {
  it('unwraps the {code, data} envelope', async (t) => {
    stubFetch(t, () => ({ body: { code: '200', data: row(9), msg: '' } }))
    const detail = await fetchDetail(9, 'zh')
    assert.equal(detail.Id, 9)
  })

  it('rejects a payload that carries no article', async (t) => {
    stubFetch(t, () => ({ body: { code: '200', data: null } }))
    await assert.rejects(fetchDetail(9, 'zh'), SourceError)
  })

  it('rejects a source-level error code', async (t) => {
    stubFetch(t, () => ({ body: { code: '404', data: row(9), msg: 'not found' } }))
    await assert.rejects(fetchDetail(9, 'zh'), /rejected id 9/)
  })
})

describe('a whole fetch', () => {
  it('walks the pages of each category and normalizes every row', async (t) => {
    const calls = stubFetch(t, (url) => {
      const parsed = new URL(url)
      const page = Number(parsed.searchParams.get('page'))
      const type = Number(parsed.searchParams.get('type'))
      return { body: page === 1 ? [row(`${type}-1`), row(`${type}-2`)] : [] }
    })
    const result = await fetchNews({ lang: 'zh', categories: [1, 6], pageSize: 20, maxPages: 3 })
    assert.equal(result.errors.length, 0)
    assert.equal(result.records.length, 4)
    assert.equal(result.pages, 2)
    const item = result.records[0]
    assert.equal(item.source, 'aibase')
    assert.equal(item.externalId, '1-1')
    assert.equal(item.category, 1)
    assert.equal(item.contentText, 'BODY 1-1')
    assert.deepEqual(item.tags, ['a', 'b'])
    assert.equal(item.url, 'https://www.aibase.com/zh/news/1-1')
    assert.equal(item.publishedAt, Date.UTC(2026, 11, 4, 8, 32, 20))
    // Two rows against a page size of 20 is a short page: one request per
    // category, and no second page.
    assert.equal(calls.filter((call) => call.url.includes('type=1')).length, 1)
    assert.equal(calls.filter((call) => call.url.includes('type=6')).length, 1)
  })

  it('stops after maxPages even if every page is full', async (t) => {
    const calls = stubFetch(t, (url) => {
      const parsed = new URL(url)
      const page = Number(parsed.searchParams.get('page'))
      return { body: [row(`${parsed.searchParams.get('type')}-${page}`)] }
    })
    const result = await fetchNews({ lang: 'zh', categories: [1], pageSize: 1, maxPages: 2 })
    assert.equal(result.records.length, 2)
    assert.equal(calls.length, 2)
  })

  it('never asks for more than the source’s ten-page cap', async (t) => {
    const calls = stubFetch(t, (url) => ({
      body: [row(new URL(url).searchParams.get('page'))],
    }))
    await fetchNews({ lang: 'zh', categories: [1], pageSize: 1, maxPages: 50 })
    assert.equal(calls.length, 10)
  })

  it('keeps the other categories when one page fails', async (t) => {
    stubFetch(t, (url) => {
      const parsed = new URL(url)
      if (parsed.searchParams.get('type') === '2') return { status: 500, body: {} }
      return { body: [row(`${parsed.searchParams.get('type')}-x`)] }
    })
    const result = await fetchNews({ lang: 'zh', categories: [1, 2], pageSize: 5, maxPages: 1 })
    assert.equal(result.records.length, 1)
    assert.equal(result.errors.length, 1)
    assert.match(result.errors[0], /category 2 page 1/)
  })

  it('skips a row without an id or a title instead of failing the page', async (t) => {
    stubFetch(t, () => ({ body: [row(1), { Id: null, title: 'x' }, { Id: 3, title: '' }, row(4)] }))
    const result = await fetchNews({ lang: 'zh', categories: [1], pageSize: 10, maxPages: 1 })
    assert.deepEqual(result.records.map((item) => item.externalId), ['1', '4'])
  })

  it('fills a missing body from the detail endpoint', async (t) => {
    const calls = stubFetch(t, (url) => {
      if (url.includes('GetAiCommunityById')) {
        return { body: { code: '200', data: row(5, { summary: '<p>DETAIL BODY</p>' }), msg: '' } }
      }
      return { body: [row(5, { summary: '' })] }
    })
    const result = await fetchNews({ lang: 'zh', categories: [1], pageSize: 10, maxPages: 1 })
    assert.equal(result.records.length, 1)
    assert.equal(result.records[0].contentText, 'DETAIL BODY')
    assert.ok(calls.some((call) => call.url.includes('GetAiCommunityById')))
  })

  it('still stores the item when the detail call fails', async (t) => {
    stubFetch(t, (url) => {
      if (url.includes('GetAiCommunityById')) return { status: 500, body: {} }
      return { body: [row(6, { summary: '' })] }
    })
    const result = await fetchNews({ lang: 'zh', categories: [1], pageSize: 10, maxPages: 1 })
    assert.equal(result.records.length, 1)
    assert.equal(result.records[0].contentText, '')
  })

  it('never calls the detail endpoint when the list row already has a body', async (t) => {
    const calls = stubFetch(t, () => ({ body: [row(7)] }))
    await fetchNews({ lang: 'zh', categories: [1], pageSize: 10, maxPages: 1 })
    assert.equal(calls.filter((call) => call.url.includes('GetAiCommunityById')).length, 0)
  })

  it('falls back to comma splitting for a non-JSON tag column', async (t) => {
    stubFetch(t, () => ({ body: [row(8, { tags: '甲，乙,丙' })] }))
    const result = await fetchNews({ lang: 'zh', categories: [1], pageSize: 10, maxPages: 1 })
    assert.deepEqual(result.records[0].tags, ['甲', '乙', '丙'])
  })
})

describe('the category list', () => {
  it('covers every written category the source publishes', () => {
    assert.deepEqual(CATEGORIES.map((entry) => entry.id), [1, 2, 3, 5, 6])
    assert.ok(CATEGORIES.every((entry) => entry.zh !== '' && entry.en !== ''))
    // The video section has no readable body, so it is never collected.
    assert.ok(!CATEGORIES.some((entry) => entry.id === 4))
  })
})

afterEach(() => {
  globalThis.fetch = realFetch
})
