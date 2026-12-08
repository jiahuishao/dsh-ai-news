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
import { enabledSources, fetchBody, fetchFrom, pagesToCatchUp, SOURCES, SourceError, sourceInfo } from './sources.js'
import { newsTool } from './tool.js'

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

  // One model-facing surface over the same storage the panel reads. The definition
  // lives in `tool.js` so it can be tested; this half only supplies what the tool
  // cannot own: the store handle and the two jobs that touch the network.
  if (ctx.tools !== undefined) {
    ctx.effect(() => ctx.tools.register(newsTool({
      store: requireStore(),
      lastError: () => fetching.lastError,
      fetchMore: () => runFetch('tool'),
      backfill: (options) => backfillBodies(options),
    })), 'ai-news: agent tools')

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
        // Newest-first is the stored default; the panel offers oldest-first as a
        // reading order, so the page is ordered by SQLite rather than by the slice
        // the client happens to hold.
        const order = (query.get('order') ?? '').trim()
        if (order !== '' && order !== 'asc' && order !== 'desc') {
          throw new HttpError(400, `unknown order '${order}'`)
        }
        const page = open.list({ limit, offset, source, category, keyword, interest, order: order === 'asc' ? 'asc' : 'desc' })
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
