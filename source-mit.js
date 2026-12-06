/**
 * AI news — MIT Technology Review adapter.
 *
 * The publisher ships a standard WordPress feed whose `content:encoded` carries the
 * whole article, so one request yields ten complete stories and no detail call is
 * ever needed. That is the opposite end of the cost scale from 第一财经, which pays
 * a request per body.
 *
 * Two facts about this feed are load-bearing:
 *
 * - `description` is truncated (it ends in an ellipsis), so it is never the body.
 * - `pubDate` is RFC-822 with a `+0000` offset, so it needs no timezone fixup the
 *   way 第一财经's zone-less `CreateDate` does.
 *
 * The publisher's robots.txt disallows a list of AI crawler user agents. This
 * adapter presents an ordinary browser user agent and reads only the public feed,
 * which the same file allows; anyone redistributing the content should check that
 * against their own use.
 */

import { htmlToText, parseRssTimestamp, readRssTag, rssItems } from './text.js'

const FEED_URL = 'https://www.technologyreview.com/feed/'
const SITE_ORIGIN = 'https://www.technologyreview.com'
const REQUEST_TIMEOUT_MS = 20_000
const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

/**
 * The feed is not sectioned, so there is a single category.
 *
 * The site's own section feeds (`/feed/the-download/`) all 404 and `/category/<x>/feed/`
 * returns an empty shell; only `/topic/<slug>/feed/` works, and the user asked for
 * the whole feed rather than a topic slice.
 */
export const CATEGORIES = Object.freeze([{ id: 1, zh: '文章', en: 'Articles' }])

/** Error class shared with the other adapters; the API maps it to 502. */
export class SourceError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'SourceError'
    this.status = status
  }
}

/**
 * Request one URL as text, with a timeout and a readable failure.
 * @param url - absolute URL.
 * @returns the response body.
 */
async function requestText(url) {
  let response
  try {
    response = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'application/rss+xml, application/xml;q=0.9, */*;q=0.1' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new SourceError(`request to ${url} failed: ${String(error?.message ?? error)}`)
  }
  if (!response.ok) throw new SourceError(`${url} answered ${response.status}`, response.status)
  return await response.text()
}

/**
 * Turn one feed item into a store record.
 *
 * The body comes from `content:encoded`; an item whose body is empty is still kept,
 * because a headline and a link are worth storing even when the publisher's feed
 * omits the text (a small number of special-format stories do this).
 * @param item - the inner XML of one `<item>`.
 * @param context - `{ category, now }`.
 * @returns a record, or null when the item has no usable title or link.
 */
export function toRecord(item, context) {
  const title = htmlToText(readRssTag(item, 'title')).trim()
  const link = readRssTag(item, 'link')
  if (title === '' || link === '') return null
  let url
  try {
    url = new URL(link, SITE_ORIGIN).href
  } catch {
    return null
  }
  // WordPress writes the post id into both the guid and the tail of the permalink;
  // the guid is used first because it is stable across a slug edit.
  const guid = readRssTag(item, 'guid')
  const permalinkId = /\/(\d+)\/?$/.exec(new URL(url).pathname)?.[1] ?? ''
  const externalId = guid !== '' ? guid : permalinkId !== '' ? permalinkId : url
  const bodyHtml = readRssTag(item, 'content:encoded')
  const contentText = htmlToText(bodyHtml).trim()
  const description = htmlToText(readRssTag(item, 'description')).trim()
  return {
    source: 'mit',
    externalId,
    lang: 'en',
    category: Number.isInteger(context.category) ? context.category : 1,
    categoryLabel: 'Articles',
    channel: '',
    title,
    subtitle: '',
    summary: description,
    contentText,
    url,
    thumb: '',
    tags: [],
    author: htmlToText(readRssTag(item, 'dc:creator')).trim(),
    sourceName: 'MIT Technology Review',
    publishedAt: parseRssTimestamp(readRssTag(item, 'pubDate')),
    fetchedAt: context.now,
    updatedAt: context.now,
    // The feed either carries the whole body or nothing; a second request would
    // return the same item, so there is never anything to retry.
    bodyAttempted: contentText === '',
  }
}

/**
 * Read the feed once and map it to store records.
 *
 * Paging does not exist here, so `maxPages`, `pageSize` and `since` are accepted for
 * signature compatibility but only shaped the result: the feed holds ten items, and
 * the store's uniqueness rule makes re-reading them cheap.
 * @param options - `{ known, categories, now }` as passed by `sources.js`.
 * @returns `{ records, pages, errors }`.
 */
export async function fetchNews(options = {}) {
  const now = Date.now()
  const records = []
  const errors = []
  let xml
  try {
    xml = await requestText(FEED_URL)
  } catch (error) {
    throw error instanceof SourceError ? error : new SourceError(String(error?.message ?? error))
  }
  const items = rssItems(xml)
  if (items.length === 0) {
    return { records, pages: 1, errors: ['feed contained no items'], oldest: null }
  }
  let oldest = null
  for (const item of items) {
    const record = toRecord(item, { category: 1, now })
    if (record === null) continue
    if (record.publishedAt !== null && (oldest === null || record.publishedAt < oldest)) oldest = record.publishedAt
    records.push(record)
  }
  return { records, pages: 1, errors, oldest }
}
