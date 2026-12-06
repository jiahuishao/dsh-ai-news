/**
 * AI news — AIbase source adapter.
 *
 * The only module that knows how AIbase publishes its feed. The page at
 * `https://www.aibase.com/zh/news` is a Next.js shell that asks a JSON endpoint
 * for everything; there is no article markup to scrape and no `__NEXT_DATA__` in
 * the HTML, so reading the browser bundle's own client (`chunk 28`, module
 * `20028`) and calling the endpoints it calls is both simpler and more stable
 * than parsing a React DOM that is rendered on the client.
 *
 * Endpoints in use (both respond to `GET` with `Referer` set to the site):
 *
 * - `/ai/GetAiInfoList.aspx?flag=<lang>&type=<category>&page=<n>&pagesize=<n>`
 *   returns the newest page of an array of article records, no envelope.
 * - `/ai/GetAiCommunityById.aspx?id=<id>&flag=<lang>` returns `{ code, data }`.
 *
 * Article body: in a normal run the list row already carries the whole `summary`
 * HTML, so a full fetch costs one request per page per category. The detail
 * endpoint is used only for an item whose list row arrived without a body, and
 * its failure is not fatal — the item is still stored with its summary text.
 *
 * Everything here returns plain records for `store.js`; no database knowledge.
 * HTML decoding and the zone-less Beijing timestamp live in `text.js`, because
 * `source-yicai.js` needs exactly the same two rules.
 */

import { htmlToText, parseBeijingTimestamp } from './text.js'

/** Feed endpoint base, read from the site's own client bundle. */
const API_BASE = 'https://app.chinaz.com/djflkdsoisknfoklsyhownfrlewfknoiaewf'
/** Public site origin; article links are built against it, not the API host. */
const SITE_ORIGIN = 'https://www.aibase.com'

/** Path segment used for a language's public article URL. */
const LANG_PATH = { zh: 'zh', en: 'en' }

/** Give up on one request after this long; the source normally answers in ~1s. */
const REQUEST_TIMEOUT_MS = 20_000

/**
 * How far before the newest stored story a page may reach and still stop the walk.
 *
 * The source re-pushes an edited story to the top of the feed, so a page whose rows
 * are all older than the store can still contain one that is not. Two hours covers
 * an edit-and-republish cycle without costing an extra page on a normal run.
 */
const WATERMARK_OVERLAP_MS = 2 * 60 * 60 * 1000

/**
 * Categories the source publishes that this plugin collects, with the label the
 * panel and tool show.
 *
 * The video section (4) is left out on purpose: this feed is read to be judged by a
 * natural-language rule, and a video row has no readable body to judge.
 */
export const CATEGORIES = [
  { id: 1, zh: '新闻资讯', en: 'News' },
  { id: 2, zh: '模型动态', en: 'Models' },
  { id: 3, zh: '工具应用', en: 'Tools' },
  { id: 5, zh: 'API', en: 'API' },
  { id: 6, zh: 'AI日报', en: 'Daily digest' },
]

/** A failed upstream call, carrying the HTTP status when there was one. */
export class SourceError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'SourceError'
    this.status = status
  }
}

/**
 * Build the public article URL for one id.
 * @param id - source article id.
 * @param lang - `zh` or `en`; anything else falls back to `zh`.
 * @returns the absolute article URL.
 */
export function articleUrl(id, lang) {
  return `${SITE_ORIGIN}/${LANG_PATH[lang] ?? 'zh'}/news/${encodeURIComponent(String(id))}`
}

/**
 * `GET` one endpoint and decode its JSON.
 *
 * The source is a third-party site: a redirect to an error page or an HTML
 * challenge page must surface as a `SourceError`, not a JSON parse crash three
 * frames up, so the failure message names the endpoint.
 * @param path - endpoint path, starting with `/`.
 * @param query - query parameters; undefined values are skipped.
 * @returns the decoded JSON value.
 */
async function requestJson(path, query) {
  const url = new URL(`${API_BASE}${path}`)
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value))
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  let response
  try {
    response = await fetch(url, {
      headers: {
        accept: 'application/json, text/plain, */*',
        referer: `${SITE_ORIGIN}/zh/news`,
        'user-agent': 'Mozilla/5.0 (compatible; dsh-ai-news/0.1; +https://www.aibase.com/zh/news)',
      },
      redirect: 'follow',
      signal: controller.signal,
    })
  } catch (error) {
    if (error?.name === 'AbortError') throw new SourceError(`request timed out after ${REQUEST_TIMEOUT_MS}ms: ${path}`)
    throw new SourceError(`request failed: ${path}: ${String(error?.message ?? error)}`)
  } finally {
    clearTimeout(timer)
  }
  if (!response.ok) throw new SourceError(`HTTP ${response.status} from ${path}`, response.status)
  const text = await response.text()
  try {
    return JSON.parse(text)
  } catch {
    throw new SourceError(`${path} did not return JSON (first bytes: ${JSON.stringify(text.slice(0, 80))})`)
  }
}

/**
 * Normalize the source's timestamp.
 *
 * The list endpoint writes `2026-12-04 16:32:20` with no zone, and the site
 * displays that as Beijing time; the detail endpoint writes a full ISO string with
 * `+08:00`. Both are handled by the shared reader.
 * @param value - raw timestamp from either endpoint.
 * @returns epoch milliseconds, or null.
 */
export function parseTimestamp(value) {
  return parseBeijingTimestamp(value)
}

/** Decode the source's `tags` column, which is a JSON string that is sometimes empty or broken. */
function parseTags(value) {
  if (typeof value === 'string' && value.trim() !== '') {
    try {
      const parsed = JSON.parse(value)
      if (Array.isArray(parsed)) {
        return parsed
          .filter((tag) => typeof tag === 'string')
          .map((tag) => tag.trim().slice(0, 60))
          .filter((tag) => tag !== '')
          .slice(0, 20)
      }
    } catch {
      // A plain, non-JSON tag list is still usable: split it on commas.
      return value.split(/[,，]/).map((tag) => tag.trim().slice(0, 60)).filter((tag) => tag !== '').slice(0, 20)
    }
  }
  return []
}

/** @see {@link htmlToText} in `text.js`; re-exported so callers import one module. */
export { htmlToText }

/** The display label of one category id, falling back to the id as text. */
function labelForCategory(id) {
  const entry = CATEGORIES.find((candidate) => candidate.id === id)
  return entry === undefined ? String(id) : entry.zh
}

/**
 * Turn one source row into the record `store.upsertMany` takes.
 *
 * `lang` and `category` are the ones that were requested, not ones read back:
 * the same article id can appear under more than one category, and the row a
 * caller asked for is the row it gets.
 * @param row - one decoded list/detail record.
 * @param context - `{ lang, category, now }`.
 * @returns the record, or null when the row cannot be stored (no id or title).
 */
export function toRecord(row, context) {
  if (row === null || typeof row !== 'object') return null
  const id = row.Id ?? row.id
  const externalId = id === undefined || id === null ? '' : String(id).trim()
  const title = typeof row.title === 'string' ? row.title.trim() : ''
  if (externalId === '' || title === '') return null

  const summaryHtml = typeof row.summary === 'string' ? row.summary : ''
  // The list row carries the whole article as HTML. Only its text is kept: nothing
  // reads the markup, and storing it doubled the file for no reader.
  const contentHtml = typeof row.content === 'string' && row.content !== '' ? row.content : summaryHtml
  const description = typeof row.description === 'string' ? row.description.trim() : ''
  const category = Number.isInteger(context.category) ? context.category : Number(row.type) || 1
  const lang = context.lang === 'en' ? 'en' : 'zh'
  const now = context.now

  return {
    source: 'aibase',
    externalId,
    lang,
    category,
    categoryLabel: labelForCategory(category),
    channel: '',
    title,
    subtitle: typeof row.subtitle === 'string' ? row.subtitle.trim() : '',
    summary: description,
    contentText: htmlToText(contentHtml),
    url: articleUrl(externalId, lang),
    thumb: typeof row.thumb === 'string' ? row.thumb.trim() : '',
    tags: parseTags(row.tags),
    author: typeof row.author === 'string' ? row.author.trim() : '',
    sourceName: typeof row.sourcename === 'string' ? row.sourcename.trim() : 'AIbase',
    publishedAt: parseTimestamp(row.addtime) ?? parseTimestamp(row.updtime),
    fetchedAt: now,
    updatedAt: now,
  }
}

/**
 * Fetch one page of one category.
 *
 * `pagesize` above 50 is not honoured by the source, so the caller's page size is
 * clamped here rather than producing a short page that looks like the end of the
 * feed.
 * @param options - `{ lang, category, page, pageSize }`.
 * @returns the decoded article rows (empty array when the page is past the end).
 */
export async function fetchPage(options) {
  const lang = options.lang === 'en' ? 'en' : 'zh'
  const page = Number.isInteger(options.page) && options.page > 0 ? options.page : 1
  const pageSize = Number.isInteger(options.pageSize) ? Math.min(Math.max(options.pageSize, 1), 50) : 20
  const category = Number.isInteger(options.category) ? options.category : 1
  const payload = await requestJson('/ai/GetAiInfoList.aspx', {
    flag: lang,
    type: category,
    page,
    pagesize: pageSize,
  })
  if (Array.isArray(payload)) return payload
  if (payload !== null && typeof payload === 'object' && Array.isArray(payload.data)) return payload.data
  throw new SourceError(`unexpected list payload from GetAiInfoList.aspx (category ${category}, page ${page})`)
}

/**
 * Fetch one article's full record.
 * @param id - source article id.
 * @param lang - `zh` or `en`.
 * @returns the decoded detail row.
 */
export async function fetchDetail(id, lang) {
  const payload = await requestJson('/ai/GetAiCommunityById.aspx', {
    id: String(id),
    flag: lang === 'en' ? 'en' : 'zh',
  })
  // `data: null` means "no such article" and must not fall back to the envelope,
  // which would look like a usable record one frame later.
  const row = payload !== null && typeof payload === 'object'
    ? ('data' in payload ? payload.data : payload)
    : null
  if (row === null || typeof row !== 'object' || Array.isArray(row)) {
    throw new SourceError(`GetAiCommunityById.aspx returned no article for id ${id}`)
  }
  const code = payload?.code
  if (code !== undefined && String(code) !== '200') {
    throw new SourceError(`GetAiCommunityById.aspx rejected id ${id} (code ${String(code)}: ${String(payload?.msg ?? '')})`)
  }
  return row
}

/**
 * Fetch and normalize a set of pages into records ready for the store.
 *
 * Paging stops at the first empty page per category; the source's own page cap is
 * 10, so a caller asking for more gets 10 quietly rather than a run of empty
 * requests. A failing category does not abort the others: the run reports partial
 * success, which is what the panel shows.
 * @param options - `{ lang, categories, pageSize, maxPages }`.
 * @returns `{ records, pages, errors }`; `errors` is one string per failed page.
 */
export async function fetchNews(options = {}) {
  const lang = options.lang === 'en' ? 'en' : 'zh'
  // Only sections this adapter collects; a stale saved setting naming the video
  // section would otherwise fetch a page of rows that can never be judged.
  const supported = CATEGORIES.map((entry) => entry.id)
  const requested = Array.isArray(options.categories) ? options.categories.filter((id) => supported.includes(id)) : []
  const categories = requested.length > 0 ? requested : [1, 6]
  const pageSize = Number.isInteger(options.pageSize) ? Math.min(Math.max(options.pageSize, 1), 50) : 20
  const maxPages = Math.min(Math.max(Number.isInteger(options.maxPages) ? options.maxPages : 3, 1), 10)
  // Paging stops once a whole page is older than what the store already holds. The
  // source re-pushes edited stories to the top of the feed, so the comparison is
  // pulled back by an overlap window; without it a re-published old story would be
  // read as "nothing new" and the page after it skipped.
  const since = Number.isFinite(options.since) ? options.since - WATERMARK_OVERLAP_MS : null
  const now = Date.now()

  const records = []
  const errors = []
  let pages = 0
  let oldest = null

  for (const category of categories) {
    // Each section is its own newest-first feed, so the watermark is measured per
    // section: carrying one section's oldest row into the next would stop a sparse
    // section (the daily digest) after its first page on a comparison that says
    // nothing about it.
    let oldestHere = null
    for (let page = 1; page <= maxPages; page += 1) {
      let rows
      try {
        rows = await fetchPage({ lang, category, page, pageSize })
      } catch (error) {
        errors.push(`category ${category} page ${page}: ${String(error?.message ?? error)}`)
        break
      }
      pages += 1
      if (rows.length === 0) break
      const rawLength = rows.length
      for (const row of rows) {
        const record = toRecord(row, { lang, category, now })
        if (record === null) continue
        if (record.publishedAt !== null && (oldestHere === null || record.publishedAt < oldestHere)) oldestHere = record.publishedAt
        // The list row already carries the body for this source, so a detail call
        // is only needed when the list row came back without text. It is a
        // best-effort enrichment either way: the headline is still worth keeping.
        if (record.contentText !== '') {
          records.push(record)
          continue
        }
        record.bodyAttempted = true
        let body
        try {
          body = toRecord(await fetchDetail(record.externalId, lang), { lang, category, now })
        } catch {
          body = null
        }
        // The detail record can be missing or unusable; the list row is what was
        // actually advertised, so it is the fallback rather than a lost item.
        records.push(body !== null && body.contentText !== '' ? body : record)
      }
      // A short page is the end of the feed. `rows.length` counts valid-but-skipped
      // rows too, so the page is only "short" when the source sent fewer rows than
      // were asked for.
      if (rawLength < pageSize) break
      // The feed is newest-first, so once a whole page predates the store there is
      // nothing below it left to find. The first page is always read, which keeps
      // the source's in-place edits and re-pushes in play.
      if (oldestHere !== null && (oldest === null || oldestHere < oldest)) oldest = oldestHere
      if (since !== null && oldestHere !== null && oldestHere < since) break
    }
  }

  return { records, pages, errors, oldest }
}
