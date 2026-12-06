/**
 * AI news — the source registry.
 *
 * One adapter per publisher, behind a name. `index.js` drives the store and the
 * timer but never imports an adapter directly, so adding a third source is a new
 * module plus one entry here.
 *
 * An adapter's contract, all created by `fetchNews` and consumed by `runFetch`:
 *
 * - `options.needsBody(source, externalId, now)` tells it which items still owe a
 *   body, so a source that charges one request per article (第一财经) pays that
 *   cost once per item rather than once per run, and retries only what failed.
 * - it resolves to `{ records, pages, errors }`, where `records` are store records
 *   (see `store.js`'s `assertRecord`) and `errors` is one string per failed page or
 *   body, never a thrown error for a partial failure.
 */

import * as aibase from './source-aibase.js'
import * as mit from './source-mit.js'
import * as yicai from './source-yicai.js'

/** The adapters, keyed by the `source` value they write on every record. */
const ADAPTERS = { aibase, mit, yicai }

/**
 * Every source in display order, with the labels the panel and the tool show.
 *
 * `lang` marks the sources that publish more than one language; only those get a
 * language switch in the settings dialog. `note` is the language the source
 * publishes in when it has no switch of its own, so the panel can label a
 * non-Chinese row without asking the adapter.
 */
export const SOURCES = [
  {
    id: 'aibase',
    name: 'AIbase',
    zh: 'AIbase',
    en: 'AIbase',
    home: 'https://www.aibase.com/zh/news',
    categories: aibase.CATEGORIES,
    lang: true,
    note: 'zh',
  },
  {
    id: 'yicai',
    name: '第一财经',
    zh: '第一财经',
    en: 'Yicai',
    home: 'https://www.yicai.com/',
    categories: yicai.CATEGORIES,
    lang: false,
    note: 'zh',
  },
  {
    id: 'mit',
    name: 'MIT Technology Review',
    zh: '麻省理工科技评论',
    en: 'MIT Technology Review',
    home: 'https://www.technologyreview.com/',
    categories: mit.CATEGORIES,
    lang: false,
    note: 'en',
  },
]

/** Error class shared by both adapters; the API maps it to 502. */
export class SourceError extends Error {
  constructor(message, status) {
    super(message)
    this.name = 'SourceError'
    this.status = status
  }
}

/**
 * One source descriptor by id.
 * @param sourceId - `aibase` or `yicai`.
 * @returns the descriptor, or undefined for an unknown id.
 */
export function sourceInfo(sourceId) {
  return SOURCES.find((entry) => entry.id === sourceId)
}

/**
 * The display label of one stored item's category.
 *
 * The row's own `categoryLabel` is preferred because it was written by the adapter
 * that knew the source's section list at the time; the descriptor is the fallback
 * for a row stored before that column existed.
 * @param sourceId - the item's source.
 * @param category - the item's numeric category.
 * @param storedLabel - the label stored on the row, if any.
 * @returns a label, or the numeric id as text when nothing matches.
 */
export function categoryLabel(sourceId, category, storedLabel) {
  if (typeof storedLabel === 'string' && storedLabel !== '') return storedLabel
  const entry = sourceInfo(sourceId)?.categories.find((candidate) => candidate.id === category)
  return entry === undefined ? String(category) : (entry.zh ?? String(category))
}

/**
 * Fetch one source with that source's saved settings.
 * @param sourceId - `aibase` or `yicai`.
 * @param settings - that source's settings block.
 * @param known - `(source, externalId, now) => boolean` from the store: whether the
 *   body still needs a request, not whether one was made before.
 * @returns `{ records, pages, errors }`.
 */
export function fetchFrom(sourceId, settings, needsBody, since = null) {
  const adapter = ADAPTERS[sourceId]
  if (adapter === undefined) throw new Error(`no adapter for source ${JSON.stringify(sourceId)}`)
  return adapter.fetchNews({
    lang: settings.lang,
    categories: settings.categories,
    pageSize: settings.pageSize,
    maxPages: settings.maxPages,
    needsBody,
    since,
  })
}

/**
 * Pages worth reading to close a gap that started at `since`.
 *
 * A run normally reads one page: the feed's first page covers about 12 hours on
 * 第一财经 and 7 hours on AIbase, so an hourly schedule never needs a second one.
 * After downtime the gap is covered by asking for as many pages as it spans, with a
 * page of slack at the top. The cap comes from the source itself: 第一财经 stops
 * answering past page 50, AIbase is read to 20.
 * @param since - publish time of the newest stored item, or `null` for a cold start.
 * @param sourceId - `aibase` or `yicai`, whose hourly rate differs.
 * @param now - current epoch milliseconds.
 * @param saved - the source's configured `maxPages`, which opens the first fill.
 * @returns how many pages this run may read.
 */
export function pagesToCatchUp(since, sourceId, now = Date.now(), saved = 1) {
  // A feed with no paging answers one request with everything it has, so more pages
  // would be requests for the same ten items.
  if (sourceId === 'mit') return 1
  if (!Number.isFinite(since)) return Math.max(saved, 1)
  // 第一财经 publishes 4.6 items an hour, 20 to a page, so a page spans ~4.3 hours of
  // its output; AIbase's first section is about a fifth of that rate.
  const hoursPerPage = sourceId === 'yicai' ? 4.3 : 7.4
  const gapHours = Math.max(0, (now - since) / 3_600_000)
  const needed = Math.ceil(gapHours / hoursPerPage) + 1
  const cap = sourceId === 'yicai' ? 50 : 20
  return Math.min(Math.max(needed, 1), cap)
}

/**
 * Fetch one item's body on demand, for the backfill.
 *
 * The backfill works from rows already stored, so it cannot go through `fetchNews`:
 * those items have often rolled past the first pages of the feed. Each adapter
 * exposes its own detail reader; this maps both onto the shape the store's
 * `recordBody` writes.
 * @param sourceId - `aibase` or `yicai`.
 * @param item - `{ externalId, category }` from the store.
 * @returns `{ content, contentText, summary, author, tags, publishedAt }`, where an
 *   empty `contentText` means the source page really has no text.
 */
export async function fetchBody(sourceId, item) {
  if (sourceId === 'yicai') {
    return yicai.fetchDetail(item.externalId, item.category)
  }
  if (sourceId === 'aibase') {
    // AIbase answers with a raw row, not a record, so it goes through the adapter's
    // own normalizer: the body then takes the same HTML-to-text path as a list row.
    const row = await aibase.fetchDetail(item.externalId, 'zh')
    const record = aibase.toRecord(row, { lang: 'zh', category: item.category, now: Date.now() })
    if (record === null) throw new SourceError(`AIbase returned no article for id ${item.externalId}`)
    return {
      contentText: record.contentText,
      summary: record.summary,
      author: record.author,
      tags: record.tags,
      publishedAt: record.publishedAt,
    }
  }
  throw new SourceError(`no body reader for source ${JSON.stringify(sourceId)}`)
}

/**
 * Every enabled source, in display order.
 * @param settings - the complete settings object.
 * @returns the entries the run should fetch.
 */
export function enabledSources(settings) {
  return SOURCES
    .map((descriptor) => ({ descriptor, settings: settings.sources[descriptor.id] }))
    .filter((entry) => entry.settings !== undefined && entry.settings.enabled)
}
