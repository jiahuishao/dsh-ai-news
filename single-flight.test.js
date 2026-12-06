import test from 'node:test'
import assert from 'node:assert/strict'

import { singleFlight } from './single-flight.js'

test('single-flight', async (t) => {
  await t.test('clears the slot after a body that never awaits', async () => {
    const jobs = singleFlight()
    // The regression: an empty backfill queue finishes synchronously, its
    // `finally` ran before the slot was assigned, and the slot then held an
    // already-resolved promise forever.
    const result = await jobs.run(() => 7)
    assert.equal(result, 7)
    assert.equal(jobs.running, false, 'a finished job must not leave running true')
  })

  await t.test('is not running before the first job', () => {
    const jobs = singleFlight()
    assert.equal(jobs.running, false)
  })

  await t.test('reports running while the body is in flight', async () => {
    const jobs = singleFlight()
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const work = jobs.run(async () => { await gate; return 'done' })
    assert.equal(jobs.running, true)
    release()
    assert.equal(await work, 'done')
    assert.equal(jobs.running, false)
  })

  await t.test('a second caller joins the running job instead of starting another', async () => {
    const jobs = singleFlight()
    let calls = 0
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const first = jobs.run(async () => { calls += 1; await gate; return 'first' })
    const second = jobs.run(async () => { calls += 1; return 'second' })
    release()
    assert.equal(await first, 'first')
    assert.equal(await second, 'first', 'the second caller receives the first job')
    assert.equal(calls, 1, 'the second body must not run')
    assert.equal(jobs.running, false)
  })

  await t.test('a rejected job still clears the slot', async () => {
    const jobs = singleFlight()
    await assert.rejects(
      jobs.run(async () => { throw new Error('boom') }),
      /boom/,
    )
    assert.equal(jobs.running, false, 'a failed job must not wedge the slot')
    // And the next job can run, which is what the panel needs after an error.
    assert.equal(await jobs.run(async () => 'after'), 'after')
    assert.equal(jobs.running, false)
  })

  await t.test('the slot is filled before the body runs', async () => {
    const jobs = singleFlight()
    let seen = 'unset'
    await jobs.run(async () => { seen = jobs.running ? 'running' : 'idle' })
    // A body that finishes without awaiting is the dangerous case: if the slot
    // were assigned after the body ran, `running` would read false here.
    assert.equal(seen, 'running')
    assert.equal(jobs.running, false)
  })
})
