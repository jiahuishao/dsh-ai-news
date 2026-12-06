import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { pagesToCatchUp } from './sources.js'

describe('catch-up depth', () => {
  const now = Date.parse('2026-12-06T12:00:00+08:00')

  it('reads one page when the store is current', () => {
    assert.equal(pagesToCatchUp(now - 60 * 60 * 1000, 'yicai', now), 2)
  })

  it('grows with the gap', () => {
    const oneDay = pagesToCatchUp(now - 24 * 3600 * 1000, 'yicai', now)
    const oneWeek = pagesToCatchUp(now - 7 * 24 * 3600 * 1000, 'yicai', now)
    assert.ok(oneWeek > oneDay)
    assert.ok(oneDay >= 2)
  })

  it('stops at the depth the source still answers', () => {
    const month = 30 * 24 * 3600 * 1000
    assert.equal(pagesToCatchUp(now - month, 'yicai', now), 50)
    assert.equal(pagesToCatchUp(now - month, 'aibase', now), 20)
  })

  it('uses the configured depth on a cold start', () => {
    assert.equal(pagesToCatchUp(null, 'yicai', now, 2), 2)
    assert.equal(pagesToCatchUp(null, 'aibase', now, 3), 3)
  })

  it('never returns less than one page', () => {
    assert.equal(pagesToCatchUp(now + 10 * 3600 * 1000, 'yicai', now), 1)
  })
})
