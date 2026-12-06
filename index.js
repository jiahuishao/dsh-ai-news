/**
 * AI news — Host half.
 *
 * Two responsibilities, both registered inside `apply` so the plugin loader can
 * dispose them:
 *
 * 1. Own durable storage: one SQLite file in `$DSH_HOME/storages/`, opened through
 *    `store.js`, filled by the adapters named in `sources.js` (AIbase and 第一财经).
 * 2. Answer the browser half: a same-origin JSON API on `ctx.webServer` under
 *    `/dsh-news/api`. The Client half ships in `client.js` and calls these routes
 *    with `fetch`, which rides the page origin (and its authentication cookie)
 *    with no extra transport.
 *
 * It also registers one model-facing tool, `ai_news`, so the agent can read the
 * feed and trigger a fetch with the same code the panel uses. Item 2 of the
 * plugin's stated purpose — judging articles against a natural-language rule —
 * is not implemented here; the tool exposes the material that judgement needs.
 *
 * The package intentionally imports NOTHING from `@deepseek-ai/*`: an installed
 * bundle resolves bare specifiers from the profile, which holds no DSH packages.
 * The SQLite driver is a Node built-in, so the storage layer has no install step
 * and keeps working across DSH upgrades.
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { openNewsStore } from './store.js'
import { singleFlight } from './single-flight.js'
import { categoryLabel, enabledSources, fetchBody, fetchFrom, pagesToCatchUp, SOURCES, SourceError, sourceInfo } from './sources.js'

/** Storage domain identity; kept for the data file name and log messages. */
const DOMAIN_NAME = 'ai_news'

/** API prefix owned by this plugin; the Client half hard-codes the same value. */
const API_PATH = '/dsh-news/api'
/** Upper bound for one request body: settings are tiny, a megabyte is a mistake. */
const MAX_BODY_BYTES = 256 * 1024

/** A request the Client half got wrong; `status` becomes the HTTP status code. */
class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/**
 * Optional services: the tools registry and a web server to answer on.
 *
 * The object form maps each service to its requirement; `{ optional: [...] }` would
 * instead be read as a requirement on a service literally named "optional", which
 * never resolves and leaves the plugin pending forever.
 */
export const inject = {
  tools: { required: false },
  webServer: { required: false },
}

/**
 * Absolute path of the news database.
 *
 * `$DSH_HOME` is set by the launcher for every DSH process and points at the
 * per-user state directory; `~/.dsh` is the documented fallback for a Host that
 * runs without it.
 * @returns the database path.
 */
function databasePath() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  return join(home, 'storages', `${DOMAIN_NAME}.db`)
}

export function apply(ctx) {
  let store
  let failure

  // Opening is synchronous: the driver is synchronous and the schema check is a
  // few DDL statements, so the store is ready before the first request. A failure
  // is kept and reported per request instead of thrown here, so one unreadable
  // database does not take the whole Host down with it.
  try {
    store = openNewsStore(databasePath())
  } catch (error) {
    failure = error
    ctx.logger?.error?.(`ai-news: opening '${databasePath()}' failed: ${String(error?.message ?? error)}`)
  }

  // The plugin owns the handle; close it when the plugin unloads so a reload
  // reopens the file instead of leaking a connection with a WAL lock.
  ctx.effect(() => () => {
    store?.close()
    store = undefined
  }, 'ai-news: sqlite store')

  /** The open store, or a 503 when the database could not be opened. */
  function requireStore() {
    if (store === undefined) throw new HttpError(503, 'news storage is unavailable')
    return store
  }

  /** Live fetch state shared by the API, the tool and the timer. */
  // `inFlight` used to be a raw promise slot assigned after the async body ran; a
  // body with nothing to await finished first and left the slot holding a resolved
  // promise that never cleared, so the panel showed "fetching" indefinitely.
  const jobs = singleFlight()
  const fetching = { lastError: null }

  /**
   * Fetch every enabled source with its saved settings and record one run.
   *
   * One fetch at a time: a second caller receives the in-flight promise instead of
   * a second crawl of the same pages. Sources are read one after another rather
   * than together, so a slow or failing publisher does not delay the other's rows
   * reaching the store. `trigger` is only a label on the run row, so the panel can
   * show whether the update was automatic.
   * @param trigger - `startup`, `auto`, `panel` or `tool`.
   * @returns the finished run record.
   */
  function runFetch(trigger) {
    return jobs.run(async () => {
      const open = requireStore()
      const settings = open.settings()
      // Opened inside the lock, not before it: a second caller that joins the
      // running job must not leave a run row that never gets a finish time.
      const run = open.startRun(trigger)
      const errors = []
      const sources = []
      let pages = 0
      let inserted = 0
      let updated = 0
      try {
        const wanted = enabledSources(settings)
        if (wanted.length === 0) throw new Error('no source is enabled')
        for (const entry of wanted) {
          const id = entry.descriptor.id
          try {
            // Read down to what is already stored rather than a fixed page count:
            // that is what makes a missed run self-healing. The depth only grows
            // when the store is behind, which is exactly the catch-up case.
            const since = open.newestPublished(id)
            const maxPages = pagesToCatchUp(since, id, Date.now(), entry.settings.maxPages)
            const result = await fetchFrom(
              id,
              { ...entry.settings, maxPages },
              (sourceId, externalId, at) => open.needsBody(sourceId, externalId, at),
              since,
            )
            const counts = open.upsertMany(result.records)
            pages += result.pages
            inserted += counts.inserted
            updated += counts.updated
            for (const message of result.errors) errors.push(`${id}: ${message}`)
            sources.push({
              source: id,
              ok: result.errors.length === 0,
              pages: result.pages,
              inserted: counts.inserted,
              updated: counts.updated,
              error: result.errors.slice(0, 3).join('; '),
            })
          } catch (error) {
            // One publisher being down must not discard the other's rows, which are
            // already in the store by the time this catch runs.
            const message = String(error?.message ?? error)
            errors.push(`${id}: ${message}`)
            sources.push({ source: id, ok: false, pages: 0, inserted: 0, updated: 0, error: message })
            ctx.logger?.error?.(`ai-news: fetch ${trigger} ${id} failed: ${message}`)
          }
        }
        const anyOk = sources.some((entry) => entry.ok)
        const finished = open.finishRun(run.id, {
          ok: anyOk,
          pages,
          inserted,
          updated,
          error: errors.join('\n').slice(0, 2000),
          sources,
        })
        open.pruneRuns()
        // Retention is cheap (two indexed UPDATEs) and only rewrites rows past the
        // threshold, so it rides along with the run instead of needing its own timer.
        try {
          open.pruneStorage()
        } catch (error) {
          ctx.logger?.warn?.(`ai-news: prune failed: ${String(error?.message ?? error)}`)
        }
        fetching.lastError = errors.length === 0 ? null : (errors[0] ?? null)
        if (errors.length > 0) {
          ctx.logger?.warn?.(`ai-news: fetch ${trigger} finished with errors: ${errors.join('; ')}`)
        }
        return finished
      } catch (error) {
        const message = String(error?.message ?? error)
        fetching.lastError = message
        const finished = open.finishRun(run.id, {
          ok: false,
          pages,
          inserted,
          updated,
          error: message.slice(0, 2000),
          sources,
        })
        open.pruneRuns()
        ctx.logger?.error?.(`ai-news: fetch ${trigger} failed: ${message}`)
        return finished
      }
    })
  }

  /**
   * Read the bodies that earlier runs could not get.
   *
   * Two kinds of row need this and neither can be reached by a normal run: an item
   * whose body request failed has rolled past the first pages of the feed by the
   * time the retry is due, and an item stored by an older version before the
   * retry columns existed has no body at all. Both are already rows, so this walks
   * the store instead of the feed. One item's failure is logged and does not stop
   * the others, and an item that still yields nothing spends one of its three
   * attempts, so a page that genuinely has no text settles instead of being asked
   * again on every backfill.
   * @param options - `{ source, limit }`, both optional.
   * @returns `{ total, fetched, stillMissing, sources }`.
   */
  function backfillBodies(options = {}) {
    const open = requireStore()
    return jobs.run(async () => {
      const wanted = open.missingBodies({ source: options.source, limit: options.limit })
      const perSource = new Map()
      let fetched = 0
      const errors = []
      // One item at a time: a backfill is usually a few dozen pages, it is not on
      // the critical path, and serial requests are the politest thing to do to a
      // publisher that just failed to answer.
      for (const item of wanted) {
        try {
          const detail = await fetchBody(item.source, item)
          const result = open.recordBody(item.source, item.externalId, detail, Date.now())
          if (result.updated) fetched += 1
          const entry = perSource.get(item.source) ?? { source: item.source, tried: 0, fetched: 0 }
          entry.tried += 1
          if (result.updated) entry.fetched += 1
          perSource.set(item.source, entry)
        } catch (error) {
          const message = String(error?.message ?? error)
          errors.push(`${item.source}/${item.externalId}: ${message}`)
          ctx.logger?.warn?.(`ai-news: backfill ${item.source}/${item.externalId} failed: ${message}`)
        }
      }
      return {
        total: wanted.length,
        fetched,
        stillMissing: wanted.length - fetched,
        sources: [...perSource.values()],
        errors: errors.slice(0, 20),
        bodyStats: open.bodyStats(),
      }
    })
  }

  // Automatic fetching: one timer drives both the startup catch-up and the
  // interval. Timers are effects, so disabling the plugin stops them; the timer is
  // re-armed after every read of the settings, so a change in the panel takes
  // effect without a plugin reload.
  let timer
  function schedule() {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (store === undefined) return
    const settings = store.settings()
    if (!settings.autoFetch || settings.intervalMinutes === 0) return
    const delay = settings.intervalMinutes * 60 * 1000
    timer = setTimeout(() => {
      timer = undefined
      if (!jobs.running) void runFetch('auto').finally(() => schedule())
      else schedule()
    }, delay)
    // Do not keep a headless Host alive just to poll a news site.
    timer.unref?.()
  }

  ctx.effect(() => () => {
    if (timer !== undefined) clearTimeout(timer)
    timer = undefined
  }, 'ai-news: fetch timer')

  // Startup catch-up, once the Host is up: a user who closed the app overnight
  // expects this morning's items without pressing anything, but the first paint
  // should not wait for the network. A successful run within the interval means
  // there is nothing to catch up on.
  if (store !== undefined) {
    const settings = store.settings()
    const lastOk = store.lastSuccessfulRun()
    const due = settings.autoFetch
      && lastOk !== null
      && Date.now() - (lastOk.finishedAt ?? lastOk.startedAt) > settings.intervalMinutes * 60 * 1000
    if (settings.autoFetch && (lastOk === null || due)) {
      const kick = setTimeout(() => {
        if (!jobs.running) void runFetch('startup').finally(() => schedule())
        else schedule()
      }, 3000)
      kick.unref?.()
      ctx.effect(() => () => clearTimeout(kick), 'ai-news: startup fetch')
    } else {
      schedule()
    }
  }

  // One model-facing surface over the same storage the panel reads. Parameters are
  // hand-validated because plugins cannot import `defineTool`.
  if (ctx.tools !== undefined) {
    ctx.effect(() => ctx.tools.register({
      name: 'ai_news',
      description: 'Read the news feed collected from AIbase (aibase.com), 第一财经 (yicai.com) and MIT Technology Review (technologyreview.com), and refresh it. '
        + 'Actions: "list" returns stored articles newest first (optional keyword, source, category, limit, since hours); '
        + '"get" returns one article\'s full body and metadata by id; "fetch" pulls the newest pages from every enabled source now and returns how many items were added; '
        + '"backfill" re-reads the bodies of stored articles whose text is still missing, newest first; '
        + '"mark" sets or clears the reader\'s "interesting" flag on one article (id, optional marked:false); '
        + '"interests" reports what the marks say about the reader (counts by source, section, tag and month), which is the data a preference analysis starts from; '
        + '"status" reports stored totals, the last fetch run and the settings in force.',
      parameters: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'get', 'fetch', 'backfill', 'mark', 'interests', 'status'],
            description: 'Operation: list stored articles, get one article, fetch new pages from the sources, '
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
            description: 'Only articles whose title, summary or body contain this text. Used by list.',
          },
          source: {
            type: 'string',
            enum: SOURCES.map((entry) => entry.id),
            description: 'Only articles from this publisher. Used by list.',
          },
          category: {
            type: 'integer',
            description: 'Only articles from this category id. Used by list, with source: '
              + SOURCES.map((entry) => `${entry.id}: ${entry.categories.map((c) => `${c.id}=${c.en}`).join(', ')}`).join('; ') + '.',
          },
          sinceHours: {
            type: 'number',
            description: 'Only articles published within this many hours. Used by list.',
          },
          limit: {
            type: 'integer',
            description: 'Maximum articles to return, 1 to 100 (default 20). Used by list.',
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
        if (failure !== undefined) throw new Error('news storage is unavailable')
        const open = requireStore()
        const input = typeof args === 'object' && args !== null ? args : {}
        const action = input.action

        if (action === 'status') {
          return { ok: true, text: statusText(open, fetching.lastError) }
        }

        if (action === 'list') {
          const limit = Number.isInteger(input.limit) ? Math.min(Math.max(input.limit, 1), 100) : 20
          const source = typeof input.source === 'string' && input.source !== '' ? input.source : ''
          if (source !== '' && sourceInfo(source) === undefined) {
            throw new Error(`source must be one of ${SOURCES.map((entry) => entry.id).join(', ')}`)
          }
          const category = Number.isInteger(input.category) ? input.category : 0
          if (category !== 0) {
            // A category id is only meaningful against one publisher, since both
            // sources number their sections from scratch.
            const owner = source === '' ? SOURCES.find((entry) => entry.categories.some((c) => c.id === category)) : sourceInfo(source)
            if (owner === undefined || !owner.categories.some((c) => c.id === category)) {
              throw new Error(`category ${category} is not a section of ${source === '' ? 'any source' : source}`)
            }
          }
          if (open.stats().total === 0) {
            return { ok: true, text: 'No articles are stored yet. Run action "fetch" first.' }
          }
          const since = typeof input.sinceHours === 'number' && Number.isFinite(input.sinceHours) && input.sinceHours > 0
            ? Date.now() - input.sinceHours * 3600 * 1000
            : undefined
          const interest = input.interest === 'marked' || input.interest === 'plain' ? input.interest : ''
          const page = open.list({
            limit,
            source,
            category,
            keyword: typeof input.keyword === 'string' ? input.keyword : '',
            since,
            interest,
          })
          if (page.items.length === 0) return { ok: true, text: 'No stored article matches those filters.' }
          const lines = page.items.map(itemLine)
          const suffix = page.total > page.items.length ? `\n(${page.items.length} of ${page.total} matching articles)` : ''
          return { ok: true, text: lines.join('\n') + suffix }
        }

        if (action === 'get') {
          const id = Number(input.id)
          if (!Number.isInteger(id) || id <= 0) throw new Error('id (the integer shown by list) is required for get')
          const item = open.get(id)
          if (item === undefined) throw new Error(`no stored article with id ${id}`)
          return { ok: true, text: itemDetails(item) }
        }

        if (action === 'mark') {
          const id = Number(input.id)
          if (!Number.isInteger(id) || id <= 0) throw new Error('id (the integer shown by list) is required for mark')
          const marked = input.marked !== false
          const mark = open.setInterest(id, { marked })
          if (mark === undefined) throw new Error(`no stored article with id ${id}`)
          return {
            ok: true,
            text: mark.interestAt === null
              ? `Cleared the interest mark on #${id}.`
              : `Marked #${id} as interesting at ${new Date(mark.interestAt).toISOString()}.`,
          }
        }

        if (action === 'interests') {
          const stats = open.interestStats()
          if (stats.total === 0) return { ok: true, text: 'Nothing is marked as interesting yet.' }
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
          return { ok: true, text: lines.join('\n') }
        }

        if (action === 'fetch') {
          const run = await runFetch('tool')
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
          const result = await backfillBodies({ source: (params.source ?? '').trim() || undefined })
          const parts = result.sources.map((entry) => `${entry.source}: ${entry.fetched}/${entry.tried}`)
          return {
            ok: true,
            text: `Backfilled ${result.fetched} of ${result.total} article bod${result.total === 1 ? 'y' : 'ies'}`
              + (parts.length === 0 ? '. Nothing was missing a body.' : ` (${parts.join(', ')}).`)
              + (result.errors.length === 0 ? '' : `\nErrors: ${result.errors[0]}`),
          }
        }

        throw new Error(`unknown action ${JSON.stringify(action)}; expected list, get, fetch, backfill or status`)
      },
    }), 'ai-news: agent tools')

    // The plugin's second function — judging each article against a natural-language
    // rule and pushing what matches — hangs off this same store: a `rules` table and a
    // per-item verdict column, with `runFetch` reporting only what cleared the rule.
    // Nothing is scored or pushed until that part is designed with the user.
  }

  /**
   * Answer one request on the news API.
   * @param req - the incoming request.
   * @param res - the response to own to completion.
   */
  const handler = async (req, res) => {
    // The page is served from this same origin and carries its own auth cookie;
    // this guard keeps other local pages from driving the API through a browser.
    if (!isSameOrigin(req)) return json(res, 403, { ok: false, error: 'cross-origin request refused' })

    const url = new URL(req.url ?? '/', 'http://dsh.invalid')
    const route = url.pathname.slice(API_PATH.length).replace(/\/+$/, '')

    try {
      if (failure !== undefined) throw new HttpError(503, 'news storage is unavailable')
      const open = requireStore()

      if (route === '' || route === '/state') {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'use GET')
        const query = url.searchParams
        const limit = integerParam(query.get('limit'), 50, 1, 200)
        const offset = integerParam(query.get('offset'), 0, 0, 1_000_000)
        const category = integerParam(query.get('category'), 0, 0, 99)
        const source = (query.get('source') ?? '').trim()
        if (source !== '' && sourceInfo(source) === undefined) throw new HttpError(400, `unknown source '${source}'`)
        const keyword = (query.get('keyword') ?? '').trim()
        const interest = (query.get('interest') ?? '').trim()
        if (interest !== '' && interest !== 'marked' && interest !== 'plain') {
          throw new HttpError(400, `unknown interest filter '${interest}'`)
        }
        const page = open.list({ limit, offset, source, category, keyword, interest })
        return json(res, 200, {
          ok: true,
          items: page.items,
          total: page.total,
          stats: open.stats(),
          interest: open.interestStats(),
          settings: open.settings(),
          sources: SOURCES.map((entry) => ({
            id: entry.id,
            name: entry.name,
            en: entry.en,
            home: entry.home,
            categories: entry.categories,
            lang: entry.lang,
          })),
          fetch: {
            running: jobs.running,
            lastError: fetching.lastError,
            lastRun: open.lastRun(),
          },
        }, req.method === 'HEAD')
      }

      if (route === '/items') {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'use GET')
        const id = integerParam(url.searchParams.get('id'), 0, 0, Number.MAX_SAFE_INTEGER)
        const item = open.get(id)
        if (item === undefined) throw new HttpError(404, 'no such article')
        return json(res, 200, { ok: true, item }, req.method === 'HEAD')
      }

      if (route === '/fetch') {
        if (req.method !== 'POST') throw new HttpError(405, 'use POST')
        const run = await runFetch('panel')
        schedule()
        return json(res, 200, { ok: true, run, stats: open.stats() })
      }

      if (route === '/backfill') {
        if (req.method !== 'POST') throw new HttpError(405, 'use POST')
        const body = await readJson(req).catch(() => ({}))
        const source = typeof body.source === 'string' ? body.source.trim() : ''
        if (source !== '' && sourceInfo(source) === undefined) throw new HttpError(400, `unknown source '${source}'`)
        const result = await backfillBodies({ source, limit: Number.isInteger(body.limit) ? body.limit : undefined })
        return json(res, 200, { ok: true, ...result, stats: open.stats() })
      }

      if (route === '/interest') {
        if (req.method !== 'POST') throw new HttpError(405, 'use POST')
        const body = await readJson(req)
        const id = Number(body.id)
        if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'id must be a positive integer')
        const marked = body.marked !== false
        const mark = open.setInterest(id, { marked })
        if (mark === undefined) throw new HttpError(404, 'no such article')
        return json(res, 200, { ok: true, ...mark, interest: open.interestStats() })
      }

      if (route === '/interest-stats') {
        if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'use GET')
        return json(res, 200, { ok: true, interest: open.interestStats() }, req.method === 'HEAD')
      }

      if (route === '/settings') {
        if (req.method === 'POST') {
          const body = await readJson(req)
          return json(res, 200, { ok: true, settings: saveSettings(open, body) })
        }
        if (req.method === 'GET' || req.method === 'HEAD') {
          return json(res, 200, { ok: true, settings: open.settings() }, req.method === 'HEAD')
        }
        throw new HttpError(405, 'use GET or POST')
      }

      throw new HttpError(404, 'no such route')
    } catch (error) {
      if (error instanceof HttpError) return json(res, error.status, { ok: false, error: error.message })
      if (error instanceof TypeError) return json(res, 400, { ok: false, error: error.message })
      if (error instanceof SourceError) return json(res, 502, { ok: false, error: error.message })
      ctx.logger?.error?.(`ai-news: ${req.method} ${url.pathname} failed: ${String(error?.stack ?? error)}`)
      return json(res, 500, { ok: false, error: String(error?.message ?? error) })
    }
  }

  // A headless profile has no browser carrier: the data still opens, the API simply
  // has no listener. Bind through `ctx.inject` rather than a one-time `ctx.get`: the
  // Web app may replace its `webServer` service (a new port/token after a restart),
  // and a captured instance would keep answering on the dead server.
  ctx.inject(['webServer'], (webCtx) => {
    const webServer = webCtx.webServer
    webCtx.effect(() => webServer.register({ kind: 'prefix', path: API_PATH, handler }),
      'ai-news: news api')
  })

  /** Save a settings patch and re-arm the timer so a change takes effect now. */
  function saveSettings(open, body) {
    const next = open.saveSettings(body)
    schedule()
    return next
  }
}

/**
 * One line per article for the tool's `list` result.
 * The line carries the fields a value judgement needs: what it is about, who
 * published it, when, and where to read it.
 */
function itemLine(item) {
  const when = formatInstant(item.publishedAt)
  const tags = item.tags.length === 0 ? '' : ` [${item.tags.join(', ')}]`
  const summary = item.summary === '' ? '' : `\n  ${item.summary.slice(0, 240)}`
  const series = item.channel === '' ? '' : ` · ${item.channel}`
  return `#${item.id} ${when} ${item.source}/${item.category}${series} ${item.title}${tags}\n  ${item.url}${summary}`
}

/** One epoch-millisecond stamp as ISO text, or a dash when it is absent. */
function formatInstant(value) {
  return typeof value === 'number' && Number.isFinite(value) ? new Date(value).toISOString() : 'unknown'
}

/** Full article text for the tool's `get` result. */
function itemDetails(item) {
  const lines = [
    `#${item.id} ${item.title}`,
    `url: ${item.url}`,
    `source: ${item.sourceName} (${item.source})`,
    `category: ${item.category} ${categoryLabel(item.source, item.category, item.categoryLabel)}  lang: ${item.lang}`,
    ...(item.channel === '' ? [] : [`channel: ${item.channel}`]),
    `published: ${formatInstant(item.publishedAt)}`,
    `tags: ${item.tags.length === 0 ? '-' : item.tags.join(', ')}`,
    `summary: ${item.summary === '' ? '-' : item.summary}`,
    '',
    item.contentText === '' ? '(no body stored)' : item.contentText,
  ]
  return lines.join('\n')
}

/** Human-readable status for the tool's `status` result. */
function statusText(open, lastError) {
  const stats = open.stats()
  const settings = open.settings()
  const lastRun = open.lastRun()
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
  if (lastError !== null) lines.push(`Current error: ${lastError}`)
  return lines.join('\n')
}

/** Parse an integer query parameter, clamped, with a fallback for absent or junk values. */
function integerParam(raw, fallback, min, max) {
  if (raw === null || raw === undefined || raw.trim() === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value)) return fallback
  return Math.min(Math.max(value, min), max)
}

/** True when the request comes from the page's own origin. */
function isSameOrigin(req) {
  const origin = req.headers.origin
  if (origin === undefined) return true
  const host = req.headers.host
  if (host === undefined) return false
  try {
    return new URL(origin).host === host
  } catch {
    return false
  }
}

/** Decode one JSON request body, refusing an oversized one. */
function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'request body is too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (size === 0) {
        resolve({})
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(new HttpError(400, 'request body must be JSON'))
      }
    })
    req.on('error', reject)
  })
}

/** Write one JSON response. */
function json(res, status, body, headOnly = false) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(payload)),
  })
  res.end(headOnly ? undefined : payload)
}
