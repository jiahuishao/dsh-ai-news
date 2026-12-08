/**
 * AI news — SQLite store.
 *
 * The durable half of the plugin: news items, the fetch-run log and the user's
 * fetching preferences live in `$DSH_HOME/storages/ai_news.db`, owned by the
 * Node built-in `node:sqlite` driver. Nothing here imports from `@deepseek-ai/*`
 * or any other package: an installed bundle resolves bare specifiers from the
 * profile, which holds no DSH packages, so a built-in module is the only storage
 * dependency that can work.
 *
 * Why real tables instead of a JSON blob: deduplication is a UNIQUE constraint on
 * (source, external_id), the feed is an indexed ORDER BY on publish time, and a
 * keyword filter is a LIKE scan over three text columns. Those are the queries the
 * panel and the agent run, and they stay as fast as the number of rows stored.
 *
 * Two sources share one table. `source` names the publisher (`aibase`, `yicai`)
 * and `category` is that publisher's own section id — the numbers collide between
 * sites, which is why every category filter is scoped by source as well.
 *
 * The driver is synchronous, so `openNewsStore` returns a ready handle instead of
 * a promise. A personal news cache is tens of thousands of rows at most, and every
 * statement below is a single indexed query, far below one animation frame.
 */

import { chmodSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { cleanTags, decodeEntities } from './text.js'

/** Current on-disk schema version, stamped into `PRAGMA user_version`. */
const SCHEMA_VERSION = 8

/**
 * How many times a body may be requested before an item is called bodyless.
 *
 * A body request costs one HTTP round trip per item on 第一财经, so the retry has to
 * stop: a page that genuinely has no text (an article whose whole body is a poster
 * image) would otherwise be re-requested on every run, forever. Three tries spread
 * over three runs is enough to ride out a timeout or a transient 5xx.
 */
export const BODY_MAX_ATTEMPTS = 3

/** Minimum gap between two body attempts for the same item, so one run cannot burn all three. */
export const BODY_RETRY_AFTER_MS = 30 * 60 * 1000

/**
 * Age at which everything but the headline is dropped from an item.
 *
 * A year-old story is still listed, and still a link worth keeping, but its body is
 * what makes the table grow without bound.
 */
export const TRIM_AFTER_MS = 365 * 24 * 60 * 60 * 1000

/**
 * Category ids each source publishes **and this plugin collects**.
 *
 * Only written articles are collected: 第一财经's feed is mixed and its `NewsType`
 * 12, 22, 11, 19 and 14 are video, picture story, live stream and topic pages with
 * no body, which is useless once a rule has to judge the text. AIbase's own video
 * section (4) is the same dead end. The catalog therefore lists what an item can
 * be, not everything the source can emit, and a fetch asking for anything else is
 * rejected at the settings boundary.
 *
 * Mirrored from the adapters' own `CATEGORIES` lists; the store needs them to
 * reject a setting the source could never honour, and importing the adapters here
 * would drag `fetch` handlers into every unit test that only wants a database.
 */
export const SOURCE_CATALOG = Object.freeze({
  aibase: Object.freeze([1, 2, 3, 5, 6]),
  yicai: Object.freeze([10]),
  mit: Object.freeze([1]),
})

/** Every source the plugin can fetch from, in display order. */
export const SOURCE_IDS = Object.freeze(['aibase', 'yicai', 'mit'])

/**
 * Default fetching preferences.
 *
 * AIbase's model/tool/API archives stopped growing in 2024–2025, so only its two
 * live categories are on; the settings panel turns the rest on when wanted.
 * 第一财经 publishes articles, videos, picture stories and topics from one mixed
 * feed, and only plain articles (10) carry a body.
 *
 * Per-source page sizes differ because the sources page differently: AIbase caps
 * `pagesize` at 50 and its pages are dense, 第一财经 accepts 200 but spends one
 * extra request per item to read the body.
 */
export const DEFAULT_SETTINGS = Object.freeze({
  intervalMinutes: 60,
  autoFetch: true,
  sources: Object.freeze({
    aibase: Object.freeze({ enabled: true, lang: 'zh', categories: Object.freeze([1, 6]), pageSize: 20, maxPages: 3 }),
    yicai: Object.freeze({ enabled: true, categories: Object.freeze([10]), pageSize: 20, maxPages: 2 }),
    // MIT Technology Review ships ten items per feed response, so one page is the
    // whole feed and there is nothing deeper to ask for.
    mit: Object.freeze({ enabled: true, categories: Object.freeze([1]), pageSize: 10, maxPages: 1 }),
  }),
})

/** Storage shape of one item, as the API layer and the panel expect it. */
const NEWS_COLUMNS = `
  id, source, external_id, lang, category, category_label, channel, title, subtitle, summary,
  content_text, url, thumb, tags, author, source_name,
  published_at, fetched_at, updated_at, body_attempts, body_state, body_at, interest_at
`

/**
 * Create the tables and indexes when they do not exist yet, then apply upgrades.
 *
 * `STRICT` makes SQLite reject a value whose storage class does not match the
 * declared column type, so a malformed insert fails at the boundary instead of
 * surfacing later as a string number in the UI. Timestamps are epoch
 * milliseconds; `published_at` is nullable because a source occasionally omits
 * a date and a row without one is still worth keeping.
 * @param db - an open database handle.
 */
function migrate(db) {
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
  if (version < 1) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS news (
        id           INTEGER PRIMARY KEY AUTOINCREMENT,
        source       TEXT    NOT NULL,
        external_id  TEXT    NOT NULL,
        lang         TEXT    NOT NULL,
        category     INTEGER NOT NULL,
        title        TEXT    NOT NULL,
        subtitle     TEXT    NOT NULL DEFAULT '',
        summary      TEXT    NOT NULL DEFAULT '',
        content_text TEXT    NOT NULL DEFAULT '',
        url          TEXT    NOT NULL,
        thumb        TEXT    NOT NULL DEFAULT '',
        tags         TEXT    NOT NULL DEFAULT '[]',
        author       TEXT    NOT NULL DEFAULT '',
        source_name  TEXT    NOT NULL DEFAULT '',
        published_at INTEGER,
        fetched_at   INTEGER NOT NULL,
        updated_at   INTEGER NOT NULL,
        UNIQUE (source, external_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS news_published ON news (published_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS news_category  ON news (category, published_at DESC, id DESC);

      CREATE TABLE IF NOT EXISTS settings (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      ) STRICT;

      CREATE TABLE IF NOT EXISTS fetch_runs (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        started_at  INTEGER NOT NULL,
        finished_at INTEGER,
        trigger     TEXT    NOT NULL,
        ok          INTEGER NOT NULL,
        pages       INTEGER NOT NULL DEFAULT 0,
        inserted    INTEGER NOT NULL DEFAULT 0,
        updated     INTEGER NOT NULL DEFAULT 0,
        error       TEXT    NOT NULL DEFAULT ''
      ) STRICT;
    `)
  }
  if (version < 2) {
    // A source's own section name ("资讯", "A股") is what a reader recognises; the
    // numeric category is only a filter key. Both are stored so the panel never has
    // to re-derive one from the other.
    addColumn(db, 'news', 'category_label', "TEXT NOT NULL DEFAULT ''")
    addColumn(db, 'news', 'channel', "TEXT NOT NULL DEFAULT ''")
    addColumn(db, 'fetch_runs', 'detail', "TEXT NOT NULL DEFAULT ''")
    db.exec('CREATE INDEX IF NOT EXISTS news_source ON news (source, published_at DESC, id DESC)')
    migrateSettingsToSources(db)
  }
  if (version < 3) {
    // Everything collected before this version included the shapes the plugin now
    // refuses (第一财经 video/picture/live/topic rows, AIbase's video section): they
    // were stored without a body and can never be judged by a rule, so they are
    // pruned rather than left to clutter the feed. A saved category list that mixes
    // them in is rewritten to the stored articles, so the next run does not ask for
    // rows that would be dropped again.
    dropUnsupported(db)
    pruneSourceSettings(db)
  }
  if (version < 4) {
    // A body is paid for with one request on 第一财经, so "we have not got it yet"
    // and "the source does not have one" must be told apart, or every run would
    // re-request a page that will never yield text. `body_attempts` counts the
    // requests already spent, `body_state` says whether the source was seen to have
    // no text at all; `body_at` dates the last attempt for the retry gap.
    addColumn(db, 'news', 'body_attempts', 'INTEGER NOT NULL DEFAULT 0')
    addColumn(db, 'news', 'body_state', "TEXT NOT NULL DEFAULT ''")
    addColumn(db, 'news', 'body_at', 'INTEGER NOT NULL DEFAULT 0')
    // Every stored body came from one successful request, so the counter starts at
    // the truth for rows that already have text; rows without one have never been
    // retried and start at zero, which makes the next run pick them up.
    db.exec(`
      UPDATE news SET body_attempts = 1, body_at = updated_at WHERE content_text <> '';
      CREATE INDEX IF NOT EXISTS news_body ON news (source, body_state, body_attempts, body_at);
    `)
  }
  if (version < 5) {
    // The raw HTML was written once and never read: the panel renders `content_text`,
    // search matches `content_text`, and a rule will judge the text. Keeping it
    // doubled the file for nothing, and it was the largest thing retention had to
    // clean up later.
    dropBodyHtml(db)
  }
  if (version < 6) {
    // "Interested" is a yes/no judgement plus the moment it was made. One column on
    // the row is enough: it keeps the list query a single read with no join, and the
    // mark disappears with the row instead of being left behind by a prune.
    addColumn(db, 'news', 'interest_at', 'INTEGER NOT NULL DEFAULT 0')
    db.exec('CREATE INDEX IF NOT EXISTS news_interest ON news (interest_at DESC, id DESC)')
  }
  if (version < 7) {
    // 第一财经's own keyword extractor sometimes emits markup: rows were stored with
    // tags like `<br` and `"><br`. Cleaning on write (see `cleanTags`) only helps
    // new rows, so the existing arrays are rewritten once here. Decoding and
    // re-encoding in JS is safe because the column is small and the rewrite is
    // idempotent — a second run finds nothing to drop.
    const rewrite = db.prepare('UPDATE news SET tags = ? WHERE id = ?')
    const rows = db.prepare('SELECT id, tags FROM news').all()
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of rows) {
        const tags = decodeTags(row.tags)
        const clean = cleanTags(tags)
        if (clean.length !== tags.length) rewrite.run(JSON.stringify(clean), row.id)
      }
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  if (version < 8) {
    // 第一财经's HTML escapes typographic punctuation (`&ldquo;`, `&rdquo;`,
    // `&mdash;`), and older rows were stored before those named references were
    // decoded. Rewriting the text columns once keeps search, the panel and the
    // agent from seeing literal entity names inside an otherwise plain body.
    repairStoredEntities(db)
  }
  if (version !== SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`)
}

/**
 * Decode HTML entities in text columns written by an older adapter.
 *
 * Only rows that still contain an ampersand are touched, so a healthy archive is
 * one indexed scan of ids and the rewrite is idempotent. Titles and summaries are
 * included because an entity there would leak into the list as well.
 * @param db - an open database handle.
 */
function repairStoredEntities(db) {
  const rows = db.prepare(`
    SELECT id, title, subtitle, summary, content_text
    FROM news
    WHERE instr(title, '&') > 0
       OR instr(subtitle, '&') > 0
       OR instr(summary, '&') > 0
       OR instr(content_text, '&') > 0
  `).all()
  if (rows.length === 0) return
  const rewrite = db.prepare(`
    UPDATE news SET title = ?, subtitle = ?, summary = ?, content_text = ?
    WHERE id = ?
  `)
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const row of rows) {
      const title = decodeEntities(row.title)
      const subtitle = decodeEntities(row.subtitle)
      const summary = decodeEntities(row.summary)
      const contentText = decodeEntities(row.content_text)
      if (title !== row.title || subtitle !== row.subtitle || summary !== row.summary || contentText !== row.content_text) {
        rewrite.run(title, subtitle, summary, contentText, row.id)
      }
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/**
 * Delete items whose category the plugin no longer collects.
 *
 * Done with one statement per source instead of a rewritten catalog table: the
 * supported set is small and known here, and a row that survives must match one of
 * its ids exactly.
 * @param db - an open database handle, already migrated to v2 columns.
 */
function dropUnsupported(db) {
  for (const [sourceId, catalog] of Object.entries(SOURCE_CATALOG)) {
    const placeholders = catalog.map(() => '?').join(', ')
    db.prepare(`DELETE FROM news WHERE source = ? AND category NOT IN (${placeholders})`).run(sourceId, ...catalog)
  }
}

/**
 * Remove the raw-HTML column, if this file still has it.
 *
 * `ALTER TABLE ... DROP COLUMN` is supported from SQLite 3.35, which Node 22 ships;
 * the guard keeps a hand-built file with a different shape from failing the whole
 * migration. Dropping the column rewrites the table once, which is also what
 * compacts the space the HTML was using.
 * @param db - an open database handle.
 */
function dropBodyHtml(db) {
  const columns = db.prepare('PRAGMA table_info(news)').all()
  if (!columns.some((entry) => entry.name === 'content')) return
  try {
    db.exec('ALTER TABLE news DROP COLUMN content')
  } catch (error) {
    // An older SQLite cannot drop a column; blanking it keeps the file usable and
    // costs only the space until the next rebuild.
    db.exec("UPDATE news SET content = ''")
  }
}

/**
 * Rewrite saved per-source categories to the ones the plugin still collects.
 *
 * A source whose whole selection is gone falls back to its default, which is the
 * only choice that leaves the source fetchable; reusing a deleted category would
 * make every run fetch and immediately discard.
 * @param db - an open database handle.
 */
function pruneSourceSettings(db) {
  const read = db.prepare('SELECT key, value FROM settings WHERE key LIKE ?')
  const write = db.prepare('UPDATE settings SET value = ? WHERE key = ?')
  for (const row of read.all('sources.%')) {
    const sourceId = row.key.slice('sources.'.length)
    const catalog = SOURCE_CATALOG[sourceId]
    if (catalog === undefined) continue
    let value
    try {
      value = JSON.parse(row.value)
    } catch {
      continue
    }
    if (value === null || typeof value !== 'object' || !Array.isArray(value.categories)) continue
    const kept = [...new Set(value.categories.filter((id) => catalog.includes(Number(id))))].sort((a, b) => a - b)
    if (kept.length === value.categories.length) continue
    const fallback = [...DEFAULT_SETTINGS.sources[sourceId].categories]
    write.run(JSON.stringify({ ...value, categories: kept.length === 0 ? fallback : kept }), row.key)
  }
}

/** Add one column when an older file does not have it yet. */
function addColumn(db, table, column, declaration) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all()
  if (columns.some((entry) => entry.name === column)) return
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${declaration}`)
}

/**
 * Move the flat v1 settings (`lang`, `categories`, `pageSize`, `maxPages`) under
 * `sources.aibase`, which is where they now belong.
 *
 * A file written by v1 is a user's live configuration, so the old values are
 * carried over rather than reset to defaults. Rows that cannot be decoded are
 * simply left for `decodeSetting` to drop.
 * @param db - an open database handle.
 */
function migrateSettingsToSources(db) {
  const rows = db.prepare('SELECT key, value FROM settings').all()
  if (rows.length === 0) return
  const legacy = {}
  let touched = false
  for (const row of rows) {
    if (['lang', 'categories', 'pageSize', 'maxPages'].includes(row.key)) {
      try {
        legacy[row.key] = JSON.parse(row.value)
      } catch {
        legacy[row.key] = undefined
      }
      touched = true
    }
  }
  const hasSources = rows.some((row) => row.key === 'sources')
  if (!touched || hasSources) return

  const aibase = { ...DEFAULT_SETTINGS.sources.aibase }
  if (legacy.lang === 'zh' || legacy.lang === 'en') aibase.lang = legacy.lang
  if (Array.isArray(legacy.categories)) {
    const ids = [...new Set(legacy.categories.filter((id) => SOURCE_CATALOG.aibase.includes(id)))].sort((a, b) => a - b)
    if (ids.length > 0) aibase.categories = ids
  }
  if (Number.isInteger(legacy.pageSize) && legacy.pageSize >= 1 && legacy.pageSize <= 50) aibase.pageSize = legacy.pageSize
  if (Number.isInteger(legacy.maxPages) && legacy.maxPages >= 1 && legacy.maxPages <= 10) aibase.maxPages = legacy.maxPages

  const settings = {
    ...DEFAULT_SETTINGS,
    sources: { ...DEFAULT_SETTINGS.sources, aibase: { ...aibase, categories: [...aibase.categories] } },
  }
  const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
  write.run('sources', JSON.stringify(flattenSources(settings.sources)))
  db.exec("DELETE FROM settings WHERE key IN ('lang', 'categories', 'pageSize', 'maxPages')")
}

/** True when a path exists as a regular file. */
function fileExists(path) {
  try {
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/** A decoded `tags` column, tolerating a row written by an older build. */
function decodeTags(raw) {
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) return parsed.filter((tag) => typeof tag === 'string' && tag !== '')
  } catch {
    // Fall through to the empty list.
  }
  return []
}

/**
 * Translate a stored row into the record shape the API and the panel use.
 *
 * `SELECT *` returns a null-prototype object; this function pins the shape so a
 * later column addition does not leak into JSON responses the panel does not
 * expect, and decodes the tags column back into an array.
 * @param row - one row from `news`, or undefined.
 * @returns the item record, or undefined for a missing row.
 */
function toItem(row) {
  if (row === null || row === undefined) return undefined
  return {
    id: row.id,
    source: row.source,
    externalId: row.external_id,
    lang: row.lang,
    category: row.category,
    categoryLabel: row.category_label,
    channel: row.channel,
    title: row.title,
    subtitle: row.subtitle,
    summary: row.summary,
    contentText: row.content_text,
    url: row.url,
    thumb: row.thumb,
    tags: decodeTags(row.tags),
    author: row.author,
    sourceName: row.source_name,
    publishedAt: row.published_at ?? null,
    fetchedAt: row.fetched_at,
    updatedAt: row.updated_at,
    bodyState: row.body_state,
    bodyAttempts: row.body_attempts,
    // Null rather than false, so the panel can tell "never marked" from "marked":
    // the timestamp is also what the preference analysis buckets by.
    interestAt: row.interest_at > 0 ? row.interest_at : null,
  }
}

/** The lighter row the list view reads: no full HTML body and no plain-text body. */
function toListItem(row) {
  if (row === null || row === undefined) return undefined
  return {
    id: row.id,
    source: row.source,
    externalId: row.external_id,
    lang: row.lang,
    category: row.category,
    categoryLabel: row.category_label,
    channel: row.channel,
    title: row.title,
    subtitle: row.subtitle,
    summary: row.summary,
    url: row.url,
    thumb: row.thumb,
    tags: decodeTags(row.tags),
    sourceName: row.source_name,
    publishedAt: row.published_at ?? null,
    fetchedAt: row.fetched_at,
    interestAt: row.interest_at > 0 ? row.interest_at : null,
  }
}

/**
 * Reject a record whose fields have the wrong JavaScript type.
 *
 * `STRICT` stops SQLite from storing the wrong type, but SQLite will losslessly
 * convert one for you (binding `42` to TEXT succeeds as `"42.0"`), which is never
 * what a caller wants. The store checks first and lets the database enforce the
 * rest.
 * @param record - the item about to be written.
 */
function assertRecord(record) {
  if (typeof record.source !== 'string' || record.source === '') {
    throw new TypeError('an item needs a non-empty string source')
  }
  if (typeof record.externalId !== 'string' || record.externalId === '') {
    throw new TypeError('an item needs a non-empty string externalId')
  }
  if (typeof record.url !== 'string' || record.url === '') {
    throw new TypeError('an item needs a non-empty string url')
  }
  const fields = [
    'lang', 'title', 'subtitle', 'summary', 'contentText', 'thumb', 'author', 'sourceName',
    'categoryLabel', 'channel',
  ]
  for (const field of fields) {
    if (typeof record[field] !== 'string') throw new TypeError(`field '${field}' must be a string`)
  }
  if (!Number.isInteger(record.category) || record.category <= 0) {
    throw new TypeError("field 'category' must be a positive integer")
  }
  if (!Array.isArray(record.tags) || record.tags.some((tag) => typeof tag !== 'string')) {
    throw new TypeError("field 'tags' must be an array of strings")
  }
  if (record.bodyAttempted !== undefined && typeof record.bodyAttempted !== 'boolean') {
    throw new TypeError("field 'bodyAttempted' must be a boolean when present")
  }
  for (const field of ['fetchedAt', 'updatedAt']) {
    if (typeof record[field] !== 'number' || !Number.isFinite(record[field])) {
      throw new TypeError(`field '${field}' must be a finite number`)
    }
  }
  if (record.publishedAt !== null && (typeof record.publishedAt !== 'number' || !Number.isFinite(record.publishedAt))) {
    throw new TypeError("field 'publishedAt' must be a finite number or null")
  }
}

/**
 * Work out what one write does to an item's body state.
 *
 * Three cases, and the difference between them is the whole point of the columns:
 * a record with text is a successful read; a record whose adapter reports it spent
 * an attempt keeps the count so a bodyless article stops being retried; a record
 * that says nothing about the body (the adapter skipped the request because the
 * body was already stored) leaves the counters untouched.
 * @param record - the item about to be written.
 * @param existing - the current row, or undefined for a new item.
 * @returns `{ attempts, state, at }` for the body columns.
 */
function bodyOutcome(record, existing) {
  if (record.contentText !== '') {
    return { attempts: Math.max(Number(existing?.body_attempts ?? 0), 1), state: 'ok', at: record.updatedAt }
  }
  if (record.bodyAttempted === true) {
    const attempts = Number(existing?.body_attempts ?? 0) + 1
    // A request that came back without text is ambiguous: a timed-out page will
    // yield text next time, a body that is only a poster image never will. The
    // budget is what separates the two without asking the same page forever.
    const state = attempts >= BODY_MAX_ATTEMPTS ? 'none' : 'pending'
    return { attempts, state, at: record.updatedAt }
  }
  return {
    attempts: Number(existing?.body_attempts ?? 0),
    state: existing?.body_state ?? '',
    at: Number(existing?.body_at ?? 0),
  }
}

/**
 * Deep-copy the per-source settings so a frozen default cannot be mutated through
 * a reference held by the caller.
 * @param sources - the sources block to copy.
 * @returns a mutable copy, one level deeper than `{...}`.
 */
function cloneSources(sources) {
  const copy = {}
  for (const [id, entry] of Object.entries(sources ?? {})) {
    copy[id] = { ...entry, categories: Array.isArray(entry.categories) ? [...entry.categories] : [] }
  }
  return copy
}

/** The API-shaped copy of a settings object: frozen defaults become plain data. */
function materialize(settings) {
  return {
    intervalMinutes: settings.intervalMinutes,
    autoFetch: settings.autoFetch,
    sources: cloneSources(settings.sources),
  }
}

/**
 * Serialize the sources block as it is stored.
 *
 * The store keeps one settings row per source (`sources.aibase`, `sources.yicai`)
 * rather than one blob, so a corrupt row costs one source its configuration
 * instead of all of them.
 * @param sources - the sources block.
 * @returns `{ key, value }` pairs ready for the settings table.
 */
function flattenSources(sources) {
  const out = {}
  for (const [id, entry] of Object.entries(sources)) out[id] = { ...entry, categories: [...entry.categories] }
  return out
}

/** Coerce one stored per-source settings value back to type, tolerating corrupt rows. */
function decodeSourceSetting(sourceId, raw) {
  const catalog = SOURCE_CATALOG[sourceId]
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined
  const out = {}
  if (typeof value.enabled === 'boolean') out.enabled = value.enabled
  if (sourceId === 'aibase' && (value.lang === 'zh' || value.lang === 'en')) out.lang = value.lang
  if (Array.isArray(value.categories)) {
    const ids = [...new Set(value.categories.filter((id) => catalog.includes(id)))].sort((a, b) => a - b)
    if (ids.length > 0) out.categories = ids
  }
  if (Number.isInteger(value.pageSize) && value.pageSize >= 1 && value.pageSize <= 50) out.pageSize = value.pageSize
  if (Number.isInteger(value.maxPages) && value.maxPages >= 1 && value.maxPages <= 10) out.maxPages = value.maxPages
  return out
}

/** Coerce one stored top-level settings value back to type, tolerating corrupt rows. */
function decodeSetting(key, raw) {
  let value
  try {
    value = JSON.parse(raw)
  } catch {
    return undefined
  }
  if (key === 'intervalMinutes') {
    return Number.isInteger(value) && value >= 0 && value <= 24 * 60 ? value : undefined
  }
  if (key === 'autoFetch') return typeof value === 'boolean' ? value : undefined
  return undefined
}

/**
 * Validate one source's settings patch.
 *
 * A wrong value throws instead of being silently dropped: the panel sends what the
 * user chose, so a rejected value is a bug worth reporting rather than a reason to
 * pretend the save worked.
 * @param sourceId - `aibase` or `yicai`.
 * @param patch - partial per-source settings.
 * @param current - that source's settings in force.
 * @returns the complete, normalized per-source settings.
 */
function normalizeSourceSettings(sourceId, patch, current) {
  const catalog = SOURCE_CATALOG[sourceId]
  if (!catalog) throw new TypeError(`unknown source '${sourceId}'`)
  const input = typeof patch === 'object' && patch !== null && !Array.isArray(patch) ? patch : {}
  const next = { ...current, categories: [...current.categories] }

  for (const key of Object.keys(input)) {
    if (!['enabled', 'lang', 'categories', 'pageSize', 'maxPages'].includes(key)) {
      throw new TypeError(`unknown ${sourceId} setting '${key}'`)
    }
  }
  if ('enabled' in input) {
    if (typeof input.enabled !== 'boolean') throw new TypeError(`${sourceId}.enabled must be a boolean`)
    next.enabled = input.enabled
  }
  if ('lang' in input) {
    if (sourceId !== 'aibase') throw new TypeError(`${sourceId} has no language option`)
    if (input.lang !== 'zh' && input.lang !== 'en') throw new TypeError(`${sourceId}.lang must be 'zh' or 'en'`)
    next.lang = input.lang
  }
  if ('categories' in input) {
    if (!Array.isArray(input.categories)) {
      throw new TypeError(`${sourceId}.categories must be an array of category ids`)
    }
    const ids = [...new Set(input.categories.map((id) => Number(id)))]
    if (ids.length === 0) throw new TypeError(`${sourceId}.categories needs at least one category`)
    if (ids.some((id) => !catalog.includes(id))) {
      throw new TypeError(`${sourceId}.categories must be among ${catalog.join(', ')}`)
    }
    next.categories = ids.sort((a, b) => a - b)
  }
  if ('pageSize' in input) {
    const size = Number(input.pageSize)
    if (!Number.isInteger(size) || size < 1 || size > 50) {
      throw new TypeError(`${sourceId}.pageSize must be an integer from 1 to 50`)
    }
    next.pageSize = size
  }
  if ('maxPages' in input) {
    const pages = Number(input.maxPages)
    if (!Number.isInteger(pages) || pages < 1 || pages > 10) {
      throw new TypeError(`${sourceId}.maxPages must be an integer from 1 to 10`)
    }
    next.maxPages = pages
  }
  return next
}

/**
 * Validate and normalize a settings patch.
 * @param patch - partial settings from a request body.
 * @param current - the settings in force, used as the base.
 * @returns the complete, normalized settings.
 */
export function normalizeSettings(patch, current) {
  const input = typeof patch === 'object' && patch !== null && !Array.isArray(patch) ? patch : {}
  const next = materialize(current)

  for (const key of Object.keys(input)) {
    if (!['intervalMinutes', 'autoFetch', 'sources'].includes(key)) {
      throw new TypeError(`unknown setting '${key}'`)
    }
  }
  if ('intervalMinutes' in input) {
    const minutes = Number(input.intervalMinutes)
    if (!Number.isInteger(minutes) || minutes < 0 || minutes > 24 * 60) {
      throw new TypeError('intervalMinutes must be an integer from 0 to 1440')
    }
    next.intervalMinutes = minutes
  }
  if ('autoFetch' in input) {
    if (typeof input.autoFetch !== 'boolean') throw new TypeError('autoFetch must be a boolean')
    next.autoFetch = input.autoFetch
  }
  if ('sources' in input) {
    if (typeof input.sources !== 'object' || input.sources === null || Array.isArray(input.sources)) {
      throw new TypeError('sources must be an object keyed by source id')
    }
    for (const [sourceId, sourcePatch] of Object.entries(input.sources)) {
      next.sources[sourceId] = normalizeSourceSettings(sourceId, sourcePatch, next.sources[sourceId])
    }
  }
  if (!SOURCE_IDS.some((id) => next.sources[id].enabled)) {
    throw new TypeError('at least one source must stay enabled')
  }
  return next
}

/**
 * Open the news database, creating it on first use.
 *
 * The file is created owner-only inside a `0700` directory, matching the other
 * DSH storage files.
 * @param path - absolute path of the database file.
 * @returns a ready store handle.
 */
export function openNewsStore(path) {
  const { DatabaseSync } = requireSqlite()
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const fresh = !fileExists(path)

  const db = new DatabaseSync(path)
  if (fresh) {
    try {
      chmodSync(path, 0o600)
    } catch {
      // A read-only or exotic filesystem keeps its own permissions; not fatal.
    }
  }
  try {
    // WAL lets the panel read while a fetch is writing; busy_timeout turns a brief
    // overlap into a wait instead of an error.
    db.exec('PRAGMA journal_mode = WAL')
    db.exec('PRAGMA synchronous = NORMAL')
    db.exec('PRAGMA busy_timeout = 5000')
    migrate(db)
  } catch (error) {
    db.close()
    throw error
  }

  // `tag` is a membership test inside the `tags` JSON array. `json_valid` guards
  // rows an older build wrote, since `json_each` raises on malformed JSON instead
  // of skipping the row. The `since` bound keeps the "published in the last N
  // hours" request in SQL; rows with no publish time are dropped only when a
  // bound is actually given, which is why the flag is compared before the date.
  const listWhere = `
    WHERE (? = '' OR source = ?)
      AND (? = 0 OR category = ?)
      AND (? = '' OR title LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR content_text LIKE ? ESCAPE '\\')
      AND (? = 0 OR published_at IS NULL OR published_at >= ?)
      AND (? = 0 OR (? = 1 AND interest_at > 0) OR (? = -1 AND interest_at = 0))
      AND (? = '' OR (json_valid(tags) AND EXISTS (SELECT 1 FROM json_each(news.tags) WHERE json_each.value = ?)))`
  const selectList = db.prepare(`
    SELECT id, source, external_id, lang, category, category_label, channel,
           title, subtitle, summary, url, thumb, tags, source_name, published_at,
           fetched_at, interest_at
    FROM news
    ${listWhere}
    ORDER BY published_at IS NULL, published_at DESC, id DESC
    LIMIT ? OFFSET ?
  `)
  // The same page read from the other end of the archive. Undated rows stay last
  // in both directions: they are not "older than everything", they are unknown,
  // and putting them first would make the oldest-first view start with noise.
  const selectListAsc = db.prepare(`
    SELECT id, source, external_id, lang, category, category_label, channel,
           title, subtitle, summary, url, thumb, tags, source_name, published_at,
           fetched_at, interest_at
    FROM news
    ${listWhere}
    ORDER BY published_at IS NULL, published_at ASC, id ASC
    LIMIT ? OFFSET ?
  `)
  const countList = db.prepare(`
    SELECT COUNT(*) AS total
    FROM news
    ${listWhere}
  `)
  const selectBodyStats = db.prepare(`
    SELECT source,
           SUM(content_text <> '') AS ok,
           SUM(content_text = '' AND body_state NOT IN ('none', '')) AS pending,
           SUM(content_text = '' AND body_state = 'none') AS none,
           SUM(content_text = '' AND body_state = '') AS unknown
    FROM news GROUP BY source
  `)
  // The retry query and `needsBody` must agree, or the backfill would offer rows
  // the adapter then refuses: same three conditions, in the same order.
  const selectMissingBodies = db.prepare(`
    SELECT source, external_id, category, title
    FROM news
    WHERE (? = '' OR source = ?)
      AND content_text = ''
      AND body_state <> 'none'
      AND body_attempts < ?
      AND body_at <= ?
    ORDER BY published_at DESC, id DESC
    LIMIT ?
  `)
  const writeBody = db.prepare(`
    UPDATE news SET
      content_text = ?,
      summary = COALESCE(NULLIF(?, ''), summary),
      author = COALESCE(NULLIF(?, ''), author),
      tags = CASE WHEN ? = '[]' THEN tags ELSE ? END,
      published_at = COALESCE(?, published_at),
      body_attempts = body_attempts + 1, body_state = 'ok', body_at = ?
    WHERE id = ?
  `)
  const writeBodyAttempt = db.prepare(
    "UPDATE news SET body_attempts = ?, body_state = ?, body_at = ? WHERE id = ?",
  )
  const selectItem = db.prepare(`SELECT ${NEWS_COLUMNS} FROM news WHERE id = ?`)
  const selectByKey = db.prepare(
    'SELECT id, content_text, body_attempts, body_state, body_at FROM news WHERE source = ? AND external_id = ?',
  )
  const insertRow = db.prepare(`
    INSERT INTO news (source, external_id, lang, category, category_label, channel,
                      title, subtitle, summary, content_text, url, thumb, tags,
                      author, source_name, published_at, fetched_at, updated_at,
                      body_attempts, body_state, body_at, interest_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
  // A body is paid for once and never re-requested, so a later run that skips the
  // detail call sends an empty body for an item that already has one. Writing that
  // empty string would erase the stored article on the second sighting, which is
  // exactly what a `COALESCE(NULLIF(?, ''), <column>)` guards against: an empty
  // incoming value keeps what is on disk, a non-empty one replaces it. `published_at`
  // gets the same treatment because a detail call that failed leaves it null.
  const updateRow = db.prepare(`
    UPDATE news SET
      lang = ?, category = ?, category_label = ?, channel = ?, title = ?, subtitle = ?,
      summary = COALESCE(NULLIF(?, ''), summary),
      content_text = COALESCE(NULLIF(?, ''), content_text),
      url = ?, thumb = ?, tags = ?,
      author = COALESCE(NULLIF(?, ''), author),
      source_name = COALESCE(NULLIF(?, ''), source_name),
      published_at = COALESCE(?, published_at), updated_at = ?,
      body_attempts = ?, body_state = ?, body_at = ?
    WHERE id = ?
  `)
  const countAll = db.prepare('SELECT COUNT(*) AS total FROM news')
  const countSince = db.prepare('SELECT COUNT(*) AS total FROM news WHERE published_at >= ?')
  const countByCategory = db.prepare(`
    SELECT source, category, COUNT(*) AS total FROM news GROUP BY source, category ORDER BY source, category
  `)
  const countBySource = db.prepare('SELECT source, COUNT(*) AS total FROM news GROUP BY source ORDER BY source')
  const latestPublished = db.prepare('SELECT MAX(published_at) AS value FROM news')
  const selectSetting = db.prepare('SELECT key, value FROM settings')
  const upsertSetting = db.prepare(`
    INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value
  `)
  const deleteSetting = db.prepare('DELETE FROM settings WHERE key = ?')
  const insertRun = db.prepare(`
    INSERT INTO fetch_runs (started_at, finished_at, trigger, ok, pages, inserted, updated, error, detail)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    RETURNING *
  `)
  const finishRun = db.prepare(`
    UPDATE fetch_runs SET finished_at = ?, ok = ?, pages = ?, inserted = ?, updated = ?, error = ?, detail = ?
    WHERE id = ?
    RETURNING *
  `)
  const selectLastRun = db.prepare('SELECT * FROM fetch_runs ORDER BY id DESC LIMIT 1')
  const selectLastOkRun = db.prepare('SELECT * FROM fetch_runs WHERE ok = 1 ORDER BY id DESC LIMIT 1')
  // An old story is only still useful as a link, so the yearly step drops the body
  // text too and keeps the headline, url and publish date.
  const trimBodies = db.prepare(`
    UPDATE news SET
      content_text = '', summary = '',
      body_state = CASE WHEN body_state = 'ok' THEN 'trimmed' ELSE body_state END
    WHERE content_text <> '' AND updated_at < ?
  `)
  const selectNewestPublished = db.prepare(
    'SELECT MAX(published_at) AS newest FROM news WHERE (? = \'\' OR source = ?)',
  )
  const writeInterest = db.prepare('UPDATE news SET interest_at = ? WHERE id = ? AND interest_at = 0')
  const clearInterest = db.prepare('UPDATE news SET interest_at = 0 WHERE id = ?')
  const countMarked = db.prepare('SELECT COUNT(*) AS total FROM news WHERE interest_at > 0')
  const markedBySource = db.prepare(`
    SELECT source, COUNT(*) AS total FROM news WHERE interest_at > 0
    GROUP BY source ORDER BY source
  `)
  const markedByCategory = db.prepare(`
    SELECT source, category, category_label, COUNT(*) AS total
    FROM news WHERE interest_at > 0
    GROUP BY source, category ORDER BY total DESC
  `)
  const markedByChannel = db.prepare(`
    SELECT channel, COUNT(*) AS total FROM news WHERE interest_at > 0 AND channel <> ''
    GROUP BY channel ORDER BY total DESC
  `)
  const markedTags = db.prepare('SELECT tags FROM news WHERE interest_at > 0')
  // Tag inventory for the tool's `tags` action. The same three filters as `list`
  // (source, recency) minus the tag filter itself, since this is what tells a
  // caller which tags exist. Counting happens in JS off the raw column because the
  // array is stored as JSON and the number of distinct tags is small.
  const selectTags = db.prepare(`
    SELECT tags FROM news
    WHERE (? = '' OR source = ?)
      AND (? = 0 OR published_at IS NULL OR published_at >= ?)
  `)
  const markedByMonth = db.prepare(`
    SELECT strftime('%Y-%m', interest_at / 1000, 'unixepoch', '+8 hours') AS bucket,
           COUNT(*) AS total
    FROM news WHERE interest_at > 0 GROUP BY bucket ORDER BY bucket
  `)
  const pruneRuns = db.prepare(`
    DELETE FROM fetch_runs WHERE id NOT IN (SELECT id FROM fetch_runs ORDER BY id DESC LIMIT 20)
  `)

  /**
   * Run `work` inside one write transaction, rolling back if it throws.
   *
   * `BEGIN IMMEDIATE` takes the write lock up front, so a read followed by a write
   * cannot interleave with another DSH window doing the same thing.
   * @param work - the statements to run.
   * @returns whatever `work` returns.
   */
  function transact(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      try {
        db.exec('ROLLBACK')
      } catch {
        // A failed rollback means SQLite already ended the transaction.
      }
      throw error
    }
  }

  /** Escape a LIKE pattern so a literal `%` or `_` in a search does not widen it. */
  function likePattern(text) {
    return `%${text.replace(/[\\%_]/g, (match) => `\\${match}`)}%`
  }

  function readSettings() {
    const stored = {}
    const sources = cloneSources(DEFAULT_SETTINGS.sources)
    for (const row of selectSetting.all()) {
      if (row.key.startsWith('sources.')) {
        const sourceId = row.key.slice('sources.'.length)
        if (!SOURCE_CATALOG[sourceId]) continue
        const decoded = decodeSourceSetting(sourceId, row.value)
        if (decoded !== undefined) sources[sourceId] = { ...sources[sourceId], ...decoded }
        continue
      }
      const decoded = decodeSetting(row.key, row.value)
      if (decoded !== undefined) stored[row.key] = decoded
    }
    return { ...DEFAULT_SETTINGS, ...stored, sources }
  }

  return {
    /**
     * One page of the feed.
     * @param options - `{ limit, offset, source, category, keyword, tag, since, interest, order }`.
     *   `tag` matches one entry of the article's tag array exactly; `interest` is
     *   `'marked'`, `'plain'` or absent (no filter); `order` is `'desc'` (newest
     *   first, the default) or `'asc'` (oldest first).
     * @returns `{ items, total }` where total counts every matching row.
     */
    list(options = {}) {
      const limit = Number.isInteger(options.limit) ? Math.min(Math.max(options.limit, 1), 200) : 50
      const offset = Number.isInteger(options.offset) ? Math.max(options.offset, 0) : 0
      const source = typeof options.source === 'string' && options.source !== '' ? options.source : ''
      const category = Number.isInteger(options.category) ? options.category : 0
      const keyword = typeof options.keyword === 'string' ? options.keyword.trim().slice(0, 120) : ''
      const since = Number.isFinite(options.since) && options.since > 0 ? options.since : 0
      // Three states, not a flag: "only marked", "only unmarked" and "do not filter"
      // are all different requests, and a boolean could only express two of them.
      const marked = options.interest === 'marked' ? 1 : options.interest === 'plain' ? -1 : 0
      const tag = typeof options.tag === 'string' ? options.tag.trim().slice(0, 64) : ''
      const pattern = keyword === '' ? '' : likePattern(keyword)
      // Same argument list for both statements, in the order `listWhere` reads them.
      const where = [source, source, category, category, keyword, pattern, pattern, pattern, since, since, marked, marked, marked, tag, tag]
      const statement = options.order === 'asc' ? selectListAsc : selectList
      const items = statement.all(...where, limit, offset).map(toListItem)
      const total = Number(countList.get(...where)?.total ?? 0)
      return { items, total }
    },

    /** One full item by row id, or undefined. */
    get(id) {
      return toItem(selectItem.get(id))
    },

    /** One full item by source identity, or undefined. */
    byExternal(source, externalId) {
      const row = selectByKey.get(source, externalId)
      return row === undefined ? undefined : toItem(selectItem.get(row.id))
    },

    /**
     * True when a source item is already stored with a non-empty body.
     *
     * An adapter uses this to skip a per-article request on every run: the first
     * sighting pays for the body, later runs only refresh the list row.
     * @param source - the source id.
     * @param externalId - that source's article id.
     * @returns whether a usable body is already on disk.
     */
    hasBody(source, externalId) {
      const row = selectByKey.get(source, externalId)
      return row !== undefined && String(row.content_text ?? '') !== ''
    },

    /**
     * Whether the body of a source item is still worth a request.
     *
     * This is the question an adapter asks before spending a round trip per item,
     * and it is not the same as `hasBody`: a row whose body request failed is still
     * missing its text and should be retried, while a row the source publishes
     * without any text (a poster image, a video still) must never be asked for
     * again. The counter and the gap keep a single run from spending the whole
     * budget on one page.
     * @param source - the source id.
     * @param externalId - that source's article id.
     * @param now - current epoch milliseconds, for the retry gap.
     * @returns whether to request the body this run.
     */
    needsBody(source, externalId, now = Date.now()) {
      const row = selectByKey.get(source, externalId)
      if (row === undefined) return true
      if (String(row.content_text ?? '') !== '') return false
      if (row.body_state === 'none') return false
      if (Number(row.body_attempts ?? 0) >= BODY_MAX_ATTEMPTS) return false
      return Number(row.body_at ?? 0) <= now - BODY_RETRY_AFTER_MS
    },

    /**
     * Items whose text is missing and still worth retrying, newest first.
     *
     * The manual backfill reads this instead of re-crawling the feed: the items
     * that need a body have often rolled past the feed's first pages, so they can
     * only be reached from the rows already stored.
     * @param options - `{ source, limit }`.
     * @returns the rows, with the fields a detail call needs.
     */
    missingBodies(options = {}) {
      const source = typeof options.source === 'string' && options.source !== '' ? options.source : ''
      const limit = Number.isInteger(options.limit) ? Math.min(Math.max(options.limit, 1), 500) : 100
      const now = Number.isFinite(options.now) ? options.now : Date.now()
      return selectMissingBodies
        .all(source, source, BODY_MAX_ATTEMPTS, now - BODY_RETRY_AFTER_MS, limit)
        .map((row) => ({ source: row.source, externalId: row.external_id, category: row.category, title: row.title }))
    },

    /**
     * Write a body fetched outside a run back onto its row.
     *
     * `recordBody` is the only writer besides `upsertMany`, and it only ever adds
     * text: a detail call that yields nothing marks the attempt so the retry budget
     * advances, which is what turns a permanently bodyless article into a settled
     * `none` instead of a row the next run asks about again.
     * @param source - the source id.
     * @param externalId - that source's article id.
     * @param detail - `{ contentText, summary, author, tags, publishedAt }`.
     * @param now - epoch milliseconds of the attempt.
     * @returns `{ updated, state }`.
     */
    recordBody(source, externalId, detail, now = Date.now()) {
      const row = selectByKey.get(source, externalId)
      if (row === undefined) return { updated: false, state: 'missing' }
      const text = typeof detail?.contentText === 'string' ? detail.contentText : ''
      if (text === '') {
        const attempts = Number(row.body_attempts ?? 0) + 1
        const state = attempts >= BODY_MAX_ATTEMPTS ? 'none' : 'pending'
        writeBodyAttempt.run(attempts, state, now, row.id)
        return { updated: false, state }
      }
      const tags = JSON.stringify(Array.isArray(detail.tags) ? detail.tags : [])
      writeBody.run(
        text,
        typeof detail.summary === 'string' ? detail.summary : '',
        typeof detail.author === 'string' ? detail.author : '',
        tags,
        tags,
        Number.isFinite(detail.publishedAt) ? detail.publishedAt : null,
        now,
        row.id,
      )
      return { updated: true, state: 'ok' }
    },

    /** Counts of items by body state, for the panel and the tool's status. */
    bodyStats() {
      return selectBodyStats.all().map((row) => ({
        source: row.source,
        ok: Number(row.ok),
        pending: Number(row.pending),
        none: Number(row.none),
        unknown: Number(row.unknown),
      }))
    },

    /**
     * Insert new items and refresh the changed fields of known ones.
     *
     * The source edits its archive in place (a title or summary is reworded after
     * publication), so a known item is updated rather than skipped — that keeps the
     * durable copy equal to what the source now says. `fetched_at` records first
     * sighting and is never moved; `updated_at` records the last write.
     * @param records - items produced by the source adapter.
     * @returns `{ inserted, updated }`.
     */
    upsertMany(records) {
      if (!Array.isArray(records) || records.length === 0) return { inserted: 0, updated: 0 }
      for (const record of records) assertRecord(record)
      return transact(() => {
        let inserted = 0
        let updated = 0
        for (const record of records) {
          const tags = JSON.stringify(record.tags)
          const existing = selectByKey.get(record.source, record.externalId)
          // What this write means for the body: a record carrying text is one
          // successful request; one without text either reports an attempt (the
          // adapter tried and got nothing) or says nothing about the body at all
          // (the adapter was told not to try), which must not count as a try.
          const next = bodyOutcome(record, existing)
          if (existing === undefined) {
            insertRow.run(
              record.source,
              record.externalId,
              record.lang,
              record.category,
              record.categoryLabel,
              record.channel,
              record.title,
              record.subtitle,
              record.summary,
              record.contentText,
              record.url,
              record.thumb,
              tags,
              record.author,
              record.sourceName,
              record.publishedAt,
              record.fetchedAt,
              record.updatedAt,
              next.attempts,
              next.state,
              next.at,
              0,
            )
            inserted += 1
          } else {
            updateRow.run(
              record.lang,
              record.category,
              record.categoryLabel,
              record.channel,
              record.title,
              record.subtitle,
              record.summary,
              record.contentText,
              record.url,
              record.thumb,
              tags,
              record.author,
              record.sourceName,
              record.publishedAt,
              record.updatedAt,
              next.attempts,
              next.state,
              next.at,
              existing.id,
            )
            updated += 1
          }
        }
        return { inserted, updated }
      })
    },

    /** Aggregate counts for the panel header. */
    stats() {
      const now = new Date()
      const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate())
      // Source and category ids are both in the key: category 1 of AIbase and
      // category 1 of 第一财经 are different sections that happen to share a number.
      const byCategory = countByCategory.all().map((row) => ({
        source: row.source,
        category: row.category,
        total: Number(row.total),
      }))
      return {
        total: Number(countAll.get()?.total ?? 0),
        today: Number(countSince.get(startOfToday.getTime())?.total ?? 0),
        latestPublishedAt: latestPublished.get()?.value ?? null,
        byCategory,
        bySource: countBySource.all().map((row) => ({ source: row.source, total: Number(row.total) })),
      }
    },

    /**
     * Mark a story as interesting. Idempotent: re-marking keeps the first time.
     *
     * The timestamp answers "when did this catch your eye", so a second click must
     * not move it — that would corrupt the by-month breakdown later. Passing
     * `marked: false` removes the mark instead.
     * @param newsId - the `news.id` to mark.
     * @param options - `{ marked, now }`.
     * @returns `{ newsId, interestAt }`, or undefined when the row does not exist.
     */
    setInterest(newsId, options = {}) {
      const id = Number(newsId)
      if (!Number.isInteger(id) || id <= 0) throw new TypeError('newsId must be a positive integer')
      const marked = options.marked !== false
      const now = Number.isFinite(options.now) ? Number(options.now) : Date.now()
      if (selectItem.get(id) === undefined) return undefined
      if (marked) {
        // The statement's `AND interest_at = 0` keeps the first timestamp intact.
        writeInterest.run(now, id)
      } else {
        clearInterest.run(id)
      }
      const row = selectItem.get(id)
      return { newsId: id, interestAt: row.interest_at > 0 ? row.interest_at : null }
    },

    /**
     * What the marks say about the reader, as raw counts.
     *
     * Descriptive, not scored: the panel shows numbers and a later analysis decides
     * what they mean. Marked rows only, so a category with no marks is absent rather
     * than zero.
     * @returns `{ total, bySource, byCategory, byChannel, byTag, byMonth }`.
     */
    /**
     * The tags that actually occur, most common first.
     * @param options - `{ source, since, limit }`, all optional.
     * @returns `Array<{ tag, total }>`, at most `limit` entries.
     */
    tagStats(options = {}) {
      const source = typeof options.source === 'string' && options.source !== '' ? options.source : ''
      const since = Number.isFinite(options.since) && options.since > 0 ? options.since : 0
      const limit = Number.isInteger(options.limit) ? Math.min(Math.max(options.limit, 1), 200) : 40
      const counts = new Map()
      for (const row of selectTags.all(source, source, since, since)) {
        for (const tag of decodeTags(row.tags)) counts.set(tag, (counts.get(tag) ?? 0) + 1)
      }
      return [...counts.entries()]
        .map(([tag, total]) => ({ tag, total }))
        .sort((left, right) => right.total - left.total || left.tag.localeCompare(right.tag))
        .slice(0, limit)
    },

    interestStats() {
      const tags = new Map()
      for (const row of markedTags.all()) {
        for (const tag of decodeTags(row.tags)) tags.set(tag, (tags.get(tag) ?? 0) + 1)
      }
      return {
        total: Number(countMarked.get()?.total ?? 0),
        bySource: markedBySource.all().map((row) => ({ source: row.source, total: Number(row.total) })),
        byCategory: markedByCategory.all().map((row) => ({
          source: row.source,
          category: row.category,
          categoryLabel: row.category_label,
          total: Number(row.total),
        })),
        byChannel: markedByChannel.all().map((row) => ({ channel: row.channel, total: Number(row.total) })),
        byTag: [...tags.entries()]
          .map(([tag, total]) => ({ tag, total }))
          .sort((left, right) => right.total - left.total || left.tag.localeCompare(right.tag))
          .slice(0, 40),
        byMonth: markedByMonth.all().map((row) => ({ month: row.bucket, total: Number(row.total) })),
      }
    },

    /** The fetching preferences in force, defaults filled in. */
    settings() {
      return materialize(readSettings())
    },

    /**
     * Merge and persist a settings patch.
     * @param patch - partial settings.
     * @returns the complete settings now stored.
     */
    saveSettings(patch) {
      const current = readSettings()
      const next = normalizeSettings(patch, current)
      transact(() => {
        upsertSetting.run('intervalMinutes', JSON.stringify(next.intervalMinutes))
        upsertSetting.run('autoFetch', JSON.stringify(next.autoFetch))
        for (const [sourceId, entry] of Object.entries(next.sources)) {
          upsertSetting.run(`sources.${sourceId}`, JSON.stringify(entry))
        }
        // A source removed from the catalog keeps no stale row behind.
        for (const sourceId of Object.keys(SOURCE_CATALOG)) {
          if (!(sourceId in next.sources)) deleteSetting.run(`sources.${sourceId}`)
        }
      })
      return materialize(next)
    },

    /**
     * Start a fetch-run record, so a crash mid-fetch is visible later.
     * @param trigger - what asked for the fetch (`startup`, `auto`, `panel`, `tool`).
     * @returns the run row.
     */
    startRun(trigger) {
      return fromRunRow(insertRun.get(Date.now(), null, trigger, 0, 0, 0, 0, '', ''))
    },

    /**
     * Finish a run record with its outcome.
     * @param id - the run row id from `startRun`.
     * @param outcome - `{ ok, pages, inserted, updated, error, sources }`; `sources`
     *   is the per-source breakdown the panel shows under the status line.
     */
    finishRun(id, outcome) {
      return fromRunRow(finishRun.get(
        Date.now(),
        outcome.ok ? 1 : 0,
        Number(outcome.pages) || 0,
        Number(outcome.inserted) || 0,
        Number(outcome.updated) || 0,
        String(outcome.error ?? ''),
        JSON.stringify(Array.isArray(outcome.sources) ? outcome.sources : []),
        id,
      ))
    },

    /**
     * Publish time of the newest stored item, the watermark a run reads down to.
     *
     * The run stops once a page is entirely older than this, so it is the point the
     * source has already been read past. `null` means the store has nothing for this
     * source and the run must read its configured depth instead.
     * @param source - optional source id; omitted, the newest item across all sources.
     * @returns epoch milliseconds, or `null`.
     */
    newestPublished(source = '') {
      const row = selectNewestPublished.get(source, source)
      const value = row?.newest
      return Number.isFinite(value) ? Number(value) : null
    },

    /** The latest run record, successful or not. */
    lastRun() {
      return fromRunRow(selectLastRun.get())
    },

    /** The latest successful run, used to decide whether a startup fetch is due. */
    lastSuccessfulRun() {
      return fromRunRow(selectLastOkRun.get())
    },

    /**
     * Drop the bulk of old items, keeping the headline and the link.
     *
     * Two thresholds: the raw HTML goes at ninety days (nothing reads it), and at a
     * year the body text and summary go too, because an old story is only still
     * useful as a link. A `trimmed` item still has its title, url and publish date,
     * so the list and its filters keep working.
     * @param now - current epoch milliseconds.
     * @returns `{ archived, trimmed }` row counts.
     */
    pruneStorage(now = Date.now()) {
      const trimmed = Number(trimBodies.run(now - TRIM_AFTER_MS).changes ?? 0)
      return { trimmed }
    },

    /** Keep only the newest run records. */
    pruneRuns() {
      pruneRuns.run()
    },

    /** Close the handle; a closed store throws on further use. */
    close() {
      db.close()
    },
  }
}

/** Translate a `fetch_runs` row into the shape the API returns. */
function fromRunRow(row) {
  if (row === null || row === undefined) return null
  let sources = []
  try {
    const parsed = JSON.parse(row.detail ?? '[]')
    if (Array.isArray(parsed)) sources = parsed
  } catch {
    sources = []
  }
  return {
    id: row.id,
    startedAt: row.started_at,
    finishedAt: row.finished_at ?? null,
    trigger: row.trigger,
    ok: row.ok === 1,
    pages: row.pages,
    inserted: row.inserted,
    updated: row.updated,
    error: row.error,
    sources,
  }
}

/**
 * Load the SQLite driver.
 *
 * `node:sqlite` is loaded through `getBuiltinModule` rather than a static import so
 * an older runtime without it fails at `openNewsStore` with a clear message
 * instead of at module-link time — the plugin then still reports "storage
 * unavailable" on its API rather than breaking the whole Host.
 * @returns the module's named exports.
 */
function requireSqlite() {
  const mod = globalThis.process.getBuiltinModule?.('node:sqlite')
  if (mod === undefined || typeof mod.DatabaseSync !== 'function') {
    throw new Error('this runtime has no node:sqlite (DSH needs Node 22.5 or newer)')
  }
  return mod
}
