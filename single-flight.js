/**
 * One job at a time, with a "running" flag the panel can read.
 *
 * The bug this exists to prevent: an `inFlight` slot assigned *after* the async
 * body was called. A body that finishes without ever awaiting — a backfill whose
 * queue turned out to be empty — ran its `finally` first (clearing the slot to
 * null) and was then written into the slot as an already-resolved promise. From
 * then on the slot was never null again, the panel showed "fetching" forever, and
 * every later call returned a promise for a job that had finished minutes ago.
 *
 * Deferring the body by one microtask is what fixes the ordering: the slot is
 * filled before the body can run, so the body's `finally` always sees its own
 * promise in the slot and can clear it.
 */

/**
 * Create a lock that runs at most one job at a time.
 *
 * A second caller does not queue: it receives the in-flight promise. That is the
 * contract the news plugin wants (a second crawl of the same pages is waste, and
 * the caller wanted "a fetch", not "my own fetch").
 * @returns `{ running, run }` — `running` is a boolean getter, `run(fn)` starts or joins.
 */
export function singleFlight() {
  let current = null
  return {
    /** Whether a job is in progress right now. */
    get running() {
      return current !== null
    },

    /**
     * Start `task`, or return the promise of the job already running.
     * @param task - a function returning a promise; called at most once per slot.
     * @returns the job's promise.
     */
    run(task) {
      if (current !== null) return current
      // `Promise.resolve().then(task)` runs `task` in a microtask, which is late
      // enough for `current` to be assigned below and early enough that callers
      // still see the job as asynchronous.
      const work = Promise.resolve().then(task).finally(() => {
        // Only clear our own slot: a job that somehow outlived a reset must not
        // null out a newer job's flag.
        if (current === work) current = null
      })
      current = work
      return work
    },
  }
}
