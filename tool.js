/**
 * The model-facing `ai_news` tool, kept out of `index.js` so it can be tested.
 *
 * It lives in its own module for one reason: the tool is the only part of the
 * plugin an agent can drive, and while it was inlined in the Host half nothing
 * exercised it. A `params is not defined` reference in the `backfill` branch
 * survived two releases because of that — the action threw on every call and no
 * test noticed. Everything here is a pure function of the store plus the two
 * callbacks the Host owns, so plain `node --test` covers it.
 *
 * The tool reads and writes the same rows the panel does. It never talks to a
 * publisher itself: `fetchMore` and `backfill` are passed in, which keeps the
 * serial-fetch politeness rule and the run log in one place.
 */

import { categoryLabel, SOURCES } from './sources.js'

/** Ceiling on `limit`, so one call cannot pull the whole table into context. */
export const MAX_LIST = 100

/**
 * Build the tool descriptor.
 * @param options - `{ store, fetchMore, backfill, lastError }`, where `store` is the
 *   open news store, `fetchMore()` runs one fetch and resolves to its run record,
 *   `backfill(options)` resolves to a body-backfill result, and `lastError()` reads
 *   the current fetch error (or null).
 * @returns the object handed to `ctx.tools.register`.
 */
export function newsTool(options) {
  const { store, fetchMore, backfill, lastError } = options

  return {
    name: 'ai_news',
    description: 'Query the local news archive collected from AIbase (aibase.com), 第一财经 (yicai.com) and MIT Technology Review (technologyreview.com), and refresh it. '
      + 'The archive holds AI industry news, Chinese financial and tech coverage, and English long-form technology journalism, each with its article body. '
      + 'Actions: "list" pages through stored articles newest first, filtered by keyword/source/category/tag/recency; '
      + '"get" returns one article\'s full text and metadata by id; '
      + '"tags" lists the tags that actually occur, with counts, which is how to discover a tag before filtering on it; '
      + '"fetch" pulls the newest pages from every enabled source now; '
      + '"backfill" re-reads bodies that are still missing; '
      + '"mark" sets or clears the reader\'s "interesting" flag on one article; '
      + '"interests" reports what those marks say about the reader (by source, section, tag and month), which is the raw material for a preference analysis; '
      + '"status" reports stored totals, the last fetch run and the settings in force.',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'get', 'tags', 'fetch', 'backfill', 'mark', 'interests', 'status'],
          description: 'Operation: list stored articles, get one article, list known tags, fetch new pages, '
            + 'backfill missing article bodies, mark an article as interesting, report what the marks say, '
            + 'or report status.',
        },
        id: {
          type: 'integer',
          description: 'Stored article id, as shown by "list". Required for get and mark.',
        },
        marked: {
          type: 'boolean',
          description: 'With mark: true (default) marks the article, false clears the mark.',
        },
        interest: {
          type: 'string',
          enum: ['marked', 'plain'],
          description: 'With list: "marked" returns only marked articles, "plain" only unmarked ones.',
        },
        keyword: {
          type: 'string',
          description: 'Only articles whose title, summary or body contain this text. Used by list. Matches substrings, so "人工智能" finds "人工智能芯片".',
        },
        tag: {
          type: 'string',
          description: 'Only articles carrying exactly this tag, e.g. "大模型". Used by list; call "tags" first to see which tags exist.',
        },
        source: {
          type: 'string',
          enum: SOURCES.map((entry) => entry.id),
          description: 'Only articles from this publisher. Used by list and tags.',
        },
        category: {
          type: 'integer',
          description: 'Only articles from this category id. Used by list, and only meaningful together with source: '
            + SOURCES.map((entry) => `${entry.id}: ${entry.categories.map((c) => `${c.id}=${c.en}`).join(', ')}`).join('; ') + '.',
        },
        sinceHours: {
          type: 'number',
          description: 'Only articles published within this many hours. Used by list and tags.',
        },
        limit: {
          type: 'integer',
          description: `Maximum articles to return, 1 to ${MAX_LIST} (default 20). Used by list and tags.`,
        },
      },
      required: ['action'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        properties: {
          ok: { type: 'boolean' },
          text: { type: 'string' },
        },
        required: ['ok', 'text'],
        additionalProperties: false,
      },
      render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
    },

    async execute(args) {
      const input = typeof args === 'object' && args !== null ? args : {}
      const action = input.action

      if (action === 'status') {
        return { ok: true, text: statusText(store, lastError()) }
      }

      if (action === 'list') {
        const source = typeof input.source === 'string' && input.source !== '' ? input.source : ''
        if (source !== '' && !SOURCES.some((entry) => entry.id === source)) {
          throw new Error(`source must be one of ${SOURCES.map((entry) => entry.id).join(', ')}`)
        }
        const category = validCategory(input.category, source)
        if (store.stats().total === 0) {
          return { ok: true, text: 'No articles are stored yet. Run action "fetch" first.' }
        }
        const page = store.list({
          limit: clampLimit(input.limit),
          source,
          category,
          keyword: typeof input.keyword === 'string' ? input.keyword : '',
          tag: typeof input.tag === 'string' ? input.tag : '',
          since: sinceOf(input.sinceHours),
          interest: input.interest === 'marked' || input.interest === 'plain' ? input.interest : '',
        })
        if (page.items.length === 0) return { ok: true, text: 'No stored article matches those filters.' }
        const suffix = page.total > page.items.length ? `\n(${page.items.length} of ${page.total} matching articles)` : ''
        return { ok: true, text: page.items.map(itemLine).join('\n') + suffix }
      }

      if (action === 'tags') {
        const rows = store.tagStats({
          source: typeof input.source === 'string' ? input.source : '',
          since: sinceOf(input.sinceHours),
          limit: clampLimit(input.limit, 40),
        })
        if (rows.length === 0) return { ok: true, text: 'No tagged article matches those filters.' }
        return {
          ok: true,
          text: rows.map((row) => `${row.tag} (${row.total})`).join(', ')
            + '\n\nPass one of these as `tag` with action "list".',
        }
      }

      if (action === 'get') {
        const id = requireId(input.id, 'get')
        const item = store.get(id)
        if (item === undefined) throw new Error(`no stored article with id ${id}`)
        return { ok: true, text: itemDetails(item) }
      }

      if (action === 'mark') {
        const id = requireId(input.id, 'mark')
        const mark = store.setInterest(id, { marked: input.marked !== false })
        if (mark === undefined) throw new Error(`no stored article with id ${id}`)
        return {
          ok: true,
          text: mark.interestAt === null
            ? `Cleared the interest mark on #${id}.`
            : `Marked #${id} as interesting at ${new Date(mark.interestAt).toISOString()}.`,
        }
      }

      if (action === 'interests') {
        return { ok: true, text: interestText(store.interestStats()) }
      }

      if (action === 'fetch') {
        const run = await fetchMore()
        const parts = (run.sources ?? []).map((entry) => `${entry.source}: ${entry.ok ? 'ok' : 'failed'}`
          + ` ${entry.pages}p +${entry.inserted}/~${entry.updated}`)
        return {
          ok: true,
          text: run.ok
            ? `Fetched ${run.pages} page${run.pages === 1 ? '' : 's'}: ${run.inserted} new article${run.inserted === 1 ? '' : 's'}, ${run.updated} refreshed.`
              + (parts.length === 0 ? '' : `\n${parts.join('\n')}`)
              + (run.error === '' ? '' : `\nWarnings: ${run.error.split('\n')[0]}`)
            : `Fetch failed: ${run.error === '' ? 'the sources returned no usable page' : run.error}`,
        }
      }

      if (action === 'backfill') {
        // The source filter comes from the arguments, not from a variable in the
        // Host half: the previous version read an undefined `params` here and threw
        // on every call.
        const source = typeof input.source === 'string' ? input.source.trim() : ''
        if (source !== '' && !SOURCES.some((entry) => entry.id === source)) {
          throw new Error(`source must be one of ${SOURCES.map((entry) => entry.id).join(', ')}`)
        }
        const result = await backfill({ source: source === '' ? undefined : source })
        const parts = result.sources.map((entry) => `${entry.source}: ${entry.fetched}/${entry.tried}`)
        return {
          ok: true,
          text: `Backfilled ${result.fetched} of ${result.total} article bod${result.total === 1 ? 'y' : 'ies'}`
            + (parts.length === 0 ? '. Nothing was missing a body.' : ` (${parts.join(', ')}).`)
            + (result.errors.length === 0 ? '' : `\nErrors: ${result.errors[0]}`),
        }
      }

      throw new Error(`unknown action ${JSON.stringify(action)}; expected list, get, tags, fetch, backfill, mark, interests or status`)
    },
  }
}

/** `limit` clamped into range, with the default when absent. */
function clampLimit(raw, fallback = 20) {
  return Number.isInteger(raw) ? Math.min(Math.max(raw, 1), MAX_LIST) : fallback
}

/** A required positive article id, or a message naming the action that needed it. */
function requireId(raw, action) {
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) throw new Error(`id (the integer shown by list) is required for ${action}`)
  return id
}

/** Turn `sinceHours` into an absolute bound, or 0 for "no bound". */
function sinceOf(raw) {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0
  return Date.now() - raw * 3600 * 1000
}

/**
 * Validate a category id against its publisher.
 *
 * A category id alone is ambiguous: AIbase and 第一财经 both number their sections
 * from 1, so `category=1` means a different section depending on the source. When
 * no source is given the id is accepted if any publisher has it, which is enough
 * to catch a typo without rejecting a legitimate cross-source query.
 */
function validCategory(raw, source) {
  if (!Number.isInteger(raw) || raw <= 0) return 0
  const owners = source === '' ? SOURCES : SOURCES.filter((entry) => entry.id === source)
  if (!owners.some((entry) => entry.categories.some((c) => c.id === raw))) {
    throw new Error(`category ${raw} is not a section of ${source === '' ? 'any source' : source}`)
  }
  return raw
}

/** One line per article for `list`: what it is, who published it, when, where. */
function itemLine(item) {
  const tags = item.tags.length === 0 ? '' : ` [${item.tags.join(', ')}]`
  const summary = item.summary === '' ? '' : `\n  ${item.summary.slice(0, 240)}`
  const series = item.channel === '' ? '' : ` · ${item.channel}`
  const mark = item.interestAt === null ? '' : ' ★'
  return `#${item.id}${mark} ${formatInstant(item.publishedAt)} ${item.source}/${item.category}${series} ${item.title}${tags}\n  ${item.url}${summary}`
}

/** One epoch-millisecond stamp as ISO text, or a dash when it is absent. */
function formatInstant(value) {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : 'unknown'
}

/** Full article text for `get`. */
function itemDetails(item) {
  return [
    `#${item.id} ${item.title}`,
    `url: ${item.url}`,
    `source: ${item.sourceName} (${item.source})`,
    `category: ${item.category} ${categoryLabel(item.source, item.category, item.categoryLabel)}  lang: ${item.lang}`,
    ...(item.channel === '' ? [] : [`channel: ${item.channel}`]),
    `published: ${formatInstant(item.publishedAt)}`,
    `tags: ${item.tags.length === 0 ? '-' : item.tags.join(', ')}`,
    `marked interesting: ${item.interestAt === null ? 'no' : formatInstant(item.interestAt)}`,
    `summary: ${item.summary === '' ? '-' : item.summary}`,
    '',
    item.contentText === '' ? '(no body stored)' : item.contentText,
  ].join('\n')
}

/** Human-readable `interests` output. */
function interestText(stats) {
  if (stats.total === 0) return 'Nothing is marked as interesting yet.'
  const lines = [`${stats.total} marked article${stats.total === 1 ? '' : 's'}`]
  if (stats.bySource.length > 0) {
    lines.push('', 'By source:')
    for (const row of stats.bySource) lines.push(`  ${row.source}: ${row.total}`)
  }
  if (stats.byCategory.length > 0) {
    lines.push('', 'By section:')
    for (const row of stats.byCategory) lines.push(`  ${row.source}/${row.categoryLabel || row.category}: ${row.total}`)
  }
  if (stats.byTag.length > 0) {
    lines.push('', 'Top tags:')
    lines.push('  ' + stats.byTag.slice(0, 15).map((row) => `${row.tag} (${row.total})`).join(', '))
  }
  if (stats.byMonth.length > 0) {
    lines.push('', 'By month:')
    for (const row of stats.byMonth) lines.push(`  ${row.month}: ${row.total}`)
  }
  return lines.join('\n')
}

/** Human-readable `status` output. */
function statusText(store, lastError) {
  const stats = store.stats()
  const settings = store.settings()
  const lastRun = store.lastRun()
  const sourceLines = SOURCES.map((entry) => {
    const saved = settings.sources[entry.id]
    const stored = stats.bySource.find((row) => row.source === entry.id)?.total ?? 0
    if (saved === undefined) return `${entry.id}: not configured`
    return `${entry.id}: ${saved.enabled ? 'enabled' : 'paused'}, ${stored} stored`
      + ` (categories ${saved.categories.join(',')}${entry.lang ? `, lang ${saved.lang}` : ''}, ${saved.pageSize}/page × ${saved.maxPages})`
  })
  const lines = [
    `Stored articles: ${stats.total} (${stats.today} published today)`,
    `Latest published: ${formatInstant(stats.latestPublishedAt)}`,
    ...sourceLines,
    `By source: ${stats.bySource.length === 0 ? '-' : stats.bySource.map((row) => `${row.source}=${row.total}`).join(', ')}`,
    `Settings: autoFetch=${settings.autoFetch} interval=${settings.intervalMinutes}m`,
    `Last fetch: ${lastRun === null ? 'never' : `${lastRun.ok ? 'ok' : 'failed'} ${formatInstant(lastRun.startedAt)} (${lastRun.trigger}, ${lastRun.pages} pages, +${lastRun.inserted} new, ${lastRun.updated} refreshed)`}`,
    ...(lastRun !== null && lastRun.sources.length > 0
      ? [`Last fetch by source: ${lastRun.sources.map((entry) => `${entry.source}=${entry.ok ? 'ok' : 'failed'}+${entry.inserted}`).join(', ')}`]
      : []),
  ]
  if (lastRun !== null && lastRun.error !== '') lines.push(`Last error: ${lastRun.error.split('\n')[0]}`)
  if (lastError !== null && lastError !== undefined) lines.push(`Current error: ${lastError}`)
  return lines.join('\n')
}
