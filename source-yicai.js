/**
 * AI news — 第一财经 (yicai.com) source adapter.
 *
 * The site renders its front page on the server, but the article list is also
 * served as plain JSON, which is what this adapter reads:
 *
 * - list: `GET https://www.yicai.com/api/ajax/getlatest?page=<n>&pagesize=<n>`
 *   returns a bare array of records, no envelope, no cookie, no `Referer`.
 * - article: `GET https://www.yicai.com/<section>/<id>.html` is the public page;
 *   the body is the inner HTML of the `#multi-text` div.
 *
 * Two properties of the endpoint shape the design here:
 *
 * 1. It is one mixed feed of articles, videos, picture stories, live streams and
 *    topic pages — there is no per-channel list endpoint that still returns live
 *    data, so a caller filters by `NewsType` (10 = article, 12/22 = video,
 *    11 = picture story, 14 = topic, 19 = live). Each type has its own URL shape,
 *    which is why the URL comes from the row when the row has one.
 * 2. The list row carries only a summary (`NewsNotes`), never the body. Reading a
 *    body therefore costs one request per article, so the body is fetched once
 *    per item: `known` (supplied by the store) reports items that already have a
 *    stored body, and those are read from the list row alone.
 *
 * Everything here returns plain records for `store.js`; no database knowledge.
 */

import { htmlToText, parseBeijingTimestamp, readInlineVariable } from './text.js'

/** Public origin; both the API and the article pages answer on it. */
const SITE_ORIGIN = 'https://www.yicai.com'
/** Mixed-feed endpoint. No `Referer` is required, unlike AIbase. */
const LIST_PATH = '/api/ajax/getlatest'

/** Give up on one request after this long; the source normally answers in ~0.3s. */
const REQUEST_TIMEOUT_MS = 20_000

/** How far before the newest stored story a page may reach and still stop the walk. */
const WATERMARK_OVERLAP_MS = 2 * 60 * 60 * 1000

/** Browsers are served normally; the default Node UA is not challenged but is impolite. */
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 '
  + '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/**
 * The one `NewsType` this plugin collects.
 *
 * The feed is mixed — 10 article, 12/22 video, 11 picture story, 19 live stream,
 * 14 topic hub — but only an article has a body, and a headline without text is
 * nothing a value rule can judge. So the adapter keeps type 10 and drops the rest,
 * which also means every record it produces has a readable URL and a real body.
 */
export const CATEGORIES = [
  { id: 10, zh: '文章', en: 'Articles' },
]

/** The only section whose pages carry a body. */
const ARTICLE_TYPE = 10

/**
 * The inner HTML of the `<div>` whose opening tag contains `openIndex`.
 *
 * Counting `div` depth is what keeps the body from running into the page below it:
 * an end marker is only present on some article pages, so the wrapper's own
 * closing tag is the reliable boundary. An unclosed element yields the rest of
 * the document rather than throwing.
 * @param html - the page HTML.
 * @param openIndex - index of the substring inside the opening tag (e.g. its id).
 * @returns the inner HTML.
 */
function innerOfDiv(html, openIndex) {
  const bodyStart = html.indexOf('>', openIndex)
  if (bodyStart < 0) return ''
  const from = bodyStart + 1
  const open = /<(\/?)div\b/gi
  open.lastIndex = from
  let depth = 1
  for (let match = open.exec(html); match !== null; match = open.exec(html)) {
    depth += match[1] === '/' ? -1 : 1
    if (depth === 0) return html.slice(from, match.index)
  }
  return html.slice(from)
}

/** A failed upstream call, carrying the HTTP status when there was one. */
export class SourceError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'SourceError'
    this.status = status
  }
}

/**
 * Build the public URL of one article.
 *
 * Every collected row is an article, so the shape is always `.html`; the type
 * parameter stays because call sites pass the row's own type through and a
 * non-article id would still need a URL rather than a crash.
 * @param id - source article id.
 * @param type - `NewsType`, unused beyond documenting the caller's intent.
 * @returns the absolute article URL.
 */
export function articleUrl(id, type = ARTICLE_TYPE) {
  return `${SITE_ORIGIN}/news/${encodeURIComponent(String(id))}.html`
}

/**
 * `GET` one URL as text.
 *
 * The source is a third-party site: an HTML challenge page where JSON was
 * expected must surface as a `SourceError` naming the endpoint, not a parse crash
 * three frames up.
 * @param url - absolute URL.
 * @param accept - the `accept` header value.
 * @returns `{ text, contentType }`.
 */
async function requestText(url, accept) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  let response
  try {
    response = await fetch(url, {
      headers: { accept, 'user-agent': USER_AGENT },
      redirect: 'follow',
      signal: controller.signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw new SourceError(`request timed out after ${REQUEST_TIMEOUT_MS}ms: ${url}`)
    throw new SourceError(`request failed: ${url}: ${String(error?.message ?? error)}`)
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) throw new SourceError(`HTTP ${response.status} from ${url}`, response.status)
  return { text: await response.text(), contentType: String(response.headers?.get?.('content-type') ?? '') }
}

/**
 * Fetch one page of the mixed feed.
 *
 * `pagesize` above 200 is not honoured and the feed ends at page 50, so the caller
 * gets a short page rather than an error at the boundary.
 * @param options - `{ page, pageSize }`.
 * @returns the decoded rows (empty array when the page is past the end).
 */
export async function fetchPage(options = {}) {
  const page = Number.isInteger(options.page) && options.page > 0 ? options.page : 1
  const pageSize = Number.isInteger(options.pageSize) ? Math.min(Math.max(options.pageSize, 1), 50) : 20
  const url = new URL(LIST_PATH, SITE_ORIGIN)
  url.searchParams.set('page', String(page))
  url.searchParams.set('pagesize', String(pageSize))
  const { text } = await requestText(url.href, 'application/json, text/plain, */*')
  let payload
  try {
    payload = JSON.parse(text)
  } catch {
    throw new SourceError(`${LIST_PATH} did not return JSON (first bytes: ${JSON.stringify(text.slice(0, 80))})`)
  }
  if (!Array.isArray(payload)) {
    throw new SourceError(`unexpected list payload from ${LIST_PATH} (page ${page})`)
  }
  return payload
}

/**
 * Read one article's body and metadata from its public page.
 *
 * The body is what the value judgement needs, and it is the only field that costs
 * a request. Every row that reaches here is an article, but the parser still
 * tolerates a page without `#multi-text` and returns an empty body rather than
 * throwing, because a changed page layout should cost one body, not the run.
 * @param id - source article id.
 * @param type - `NewsType`; only an article is ever requested.
 * @returns `{ content, contentText, summary, author, tags, publishedAt }`.
 */
export async function fetchDetail(id, type = ARTICLE_TYPE) {
  const url = articleUrl(id, type)
  const { text } = await requestText(url, 'text/html,application/xhtml+xml')
  return parseArticlePage(text, url)
}

/**
 * Decode one article page.
 *
 * Kept separate from the request so the parsing rules can be tested against a
 * saved page. Every selector below was checked against live pages: the body is
 * the inner HTML of `#multi-text`; everything after its closing tag is related
 * links and a footer.
 * @param html - the page HTML.
 * @param url - the page URL, used in error messages only.
 * @returns the decoded fields; `content` is `''` when the page has no body.
 */
export function parseArticlePage(html, url = '') {
  if (typeof html !== 'string' || html === '') {
    throw new SourceError(`empty article page from ${url}`)
  }
  const start = html.indexOf('id="multi-text"')
  let content = ''
  if (start >= 0) {
    const fragment = innerOfDiv(html, start)
    content = htmlToText(fragment)
  }

  const introMatch = /<div class="intro">([\s\S]*?)<\/div>/.exec(html)
  const summary = introMatch === null ? '' : htmlToText(introMatch[1])

  const timeMatch = /<em class="f-fl">\s*([\s\S]*?)\s*<\/em>/.exec(html)
  const publishedAt = timeMatch === null ? null : parseBeijingTimestamp(htmlToText(timeMatch[1]))

  const author = readInlineVariable(html, 'aauthor', 'string')
  const tags = readInlineVariable(html, 'atag', 'json')

  return {
    content,
    contentText: content,
    summary,
    author: typeof author === 'string' ? author.trim() : '',
    tags: Array.isArray(tags) ? tags.filter((tag) => typeof tag === 'string').map((tag) => tag.trim()).slice(0, 20) : [],
    publishedAt,
  }
}

/**
 * Turn one feed row into the record `store.upsertMany` takes.
 *
 * The feed is mixed, so most rows are not articles and are dropped here. For the
 * ones that are, `category` is the row's own `NewsType` rather than the filter the
 * caller asked for, because that is what the stored row actually is.
 * @param row - one decoded feed row.
 * @param context - `{ now, categories }`, where `categories` is the set the caller
 *   asked for (a row outside it is skipped).
 * @returns the record, or null when the row cannot be stored.
 */
function toRecord(row, context) {
  if (row === null || typeof row !== 'object') return null
  const id = row.NewsID
  const externalId = id === undefined || id === null ? '' : String(id).trim()
  const title = typeof row.NewsTitle === 'string' ? row.NewsTitle.trim() : ''
  if (externalId === '' || title === '') return null

  const type = Number.isInteger(Number(row.NewsType)) && Number(row.NewsType) > 0 ? Number(row.NewsType) : ARTICLE_TYPE
  // Only articles carry a body; a video, picture story, live stream or topic row
  // would cost a request and store a headline with nothing to judge, so it is
  // dropped before the body fetch rather than after.
  if (type !== ARTICLE_TYPE) return null
  if (!context.categories.includes(type)) return null

  const thumb = typeof row.originPic === 'string' ? row.originPic.trim() : ''
  const summary = typeof row.NewsNotes === 'string' ? row.NewsNotes.trim() : ''
  const label = CATEGORIES.find((entry) => entry.id === type)

  return {
    source: 'yicai',
    externalId,
    lang: 'zh',
    category: type,
    categoryLabel: label === undefined ? String(type) : label.zh,
    channel: typeof row.ChannelName === 'string' ? row.ChannelName.trim() : '',
    title,
    subtitle: '',
    summary,
    content: '',
    contentText: '',
    url: typeof row.url === 'string' && row.url.trim() !== ''
      ? new URL(row.url.trim(), SITE_ORIGIN).href
      : articleUrl(externalId, type),
    thumb: thumb.startsWith('//') ? `https:${thumb}` : thumb,
    tags: [],
    author: typeof row.NewsAuthor === 'string' ? row.NewsAuthor.trim() : '',
    sourceName: typeof row.NewsSource === 'string' && row.NewsSource.trim() !== '' ? row.NewsSource.trim() : '第一财经',
    publishedAt: parseBeijingTimestamp(row.CreateDate),
    fetchedAt: context.now,
    updatedAt: context.now,
  }
}

/**
 * Run `work` over `items` with at most `limit` in flight.
 *
 * The feed covers about two days per page and a body costs one request each, so a
 * first run against a 200-row page would otherwise open 200 sockets at once and be
 * throttled by the source. Results keep the input order.
 * @param items - the work list.
 * @param limit - how many may run at the same time.
 * @param work - one item's async job.
 * @returns the settled results, in input order.
 */
async function pool(items, limit, work) {
  const results = new Array(items.length)
  let next = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await work(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

/**
 * Fetch and normalize the newest pages of the feed, keeping only articles.
 *
 * Paging stops at the first empty page or short page. The feed is mixed, so a page
 * can contribute no article at all and still not be the end — the stop conditions
 * therefore look at the raw row count, not at how many records survived mapping. A
 * failing page does not abort the run: the pages already read are returned with one
 * error string each, which is what the panel shows as partial success.
 * @param options - `{ categories, pageSize, maxPages, known }`, where `known` is an
 *   optional `(externalId) => boolean` telling which items already have a stored
 *   body. Without it every item is read in full.
 * @returns `{ records, pages, errors }`.
 */
export async function fetchNews(options = {}) {
  // Every row kept is an article, so the caller's list cannot narrow this further;
  // a stale setting asking for a video would otherwise filter out every row and
  // make the run look empty.
  const categories = [ARTICLE_TYPE]
  const pageSize = Number.isInteger(options.pageSize) ? Math.min(Math.max(options.pageSize, 1), 50) : 20
  const maxPages = Math.min(Math.max(Number.isInteger(options.maxPages) ? options.maxPages : 2, 1), 10)
  const known = typeof options.known === 'function' ? options.known : () => false
  // Same watermark rule as AIbase: a page entirely older than the store ends the
  // walk, pulled back by an overlap window so a re-pushed story is not mistaken for
  // the end of the feed. Page one is always read.
  const since = Number.isFinite(options.since) ? options.since - WATERMARK_OVERLAP_MS : null
  const now = Date.now()

  const records = []
  const errors = []
  let pages = 0
  let oldest = null

  for (let page = 1; page <= maxPages; page += 1) {
    let rows
    try {
      rows = await fetchPage({ page, pageSize })
    } catch (error) {
      errors.push(`page ${page}: ${String(error?.message ?? error)}`)
      break
    }
    pages += 1
    if (rows.length === 0) break

    const mapped = rows.map((row) => toRecord(row, { now, categories })).filter((record) => record !== null)
    // `needsBody` rather than "has no body": a row whose request failed keeps its
    // place in the queue for a later run, while a page the source publishes without
    // text is settled and never asked about again.
    const pending = mapped.filter((record) => !known(record.source, record.externalId, now))

    // Read the bodies in a small pool rather than serially: the source answers in
    // about 150ms, so serial reads would take a minute for a full page. Four in
    // flight keeps a 200-row backfill under the source's burst limit.
    let fetchedBodies = 0
    await pool(pending, 4, async (record) => {
      record.bodyAttempted = true
      try {
        const detail = await fetchDetail(record.externalId, record.category)
        record.content = detail.content
        record.contentText = detail.contentText
        if (detail.summary !== '') record.summary = detail.summary
        if (detail.author !== '') record.author = detail.author
        if (detail.tags.length > 0) record.tags = detail.tags
        if (detail.publishedAt !== null) record.publishedAt = detail.publishedAt
        if (detail.contentText !== '') fetchedBodies += 1
      } catch (error) {
        // The list row is still worth storing, so a failed body is not fatal; the
        // attempt is recorded so the next run tries again until the budget runs out.
        errors.push(`body ${record.externalId}: ${String(error?.message ?? error)}`)
      }
    })

    for (const record of mapped) {
      if (record.publishedAt !== null && (oldest === null || record.publishedAt < oldest)) oldest = record.publishedAt
    }
    records.push(...mapped)
    if (rows.length < pageSize) break
    if (since !== null && oldest !== null && oldest < since) break
    // Every body still pending failed, so the next page would only repeat the same
    // requests; the rows already mapped are returned with their errors instead.
    if (pending.length > 0 && fetchedBodies === 0) break
  }

  return { records, pages, errors, oldest }
}
