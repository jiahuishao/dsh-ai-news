/**
 * AI news — text helpers shared by the source adapters.
 *
 * Both sources publish HTML bodies and zone-less Beijing timestamps, and the panel
 * wants plain text for search and for the agent, so the decoding lives here
 * instead of being copied into each adapter.
 */

/** Decode the handful of HTML entities the sources actually emit. */
function decodeEntities(text) {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (whole, code) => {
      const point = Number(code)
      return Number.isInteger(point) && point > 0 && point < 0x110000 ? String.fromCodePoint(point) : whole
    })
    // `&amp;` last, so an escaped `&lt;` above is not turned into a tag twice.
    .replace(/&amp;/gi, '&')
}

/**
 * Strip a body HTML fragment down to readable text.
 *
 * The body is used by the agent to judge an article and by the panel's search, so
 * block-level tags become newlines, list items are prefixed, and every remaining
 * tag is dropped. AIbase's `<link-block>`/`<response-element>` wrappers carry a
 * proper noun as text, so they are unwrapped rather than discarded.
 * @param html - the article body.
 * @returns plain text with collapsed whitespace.
 */
export function htmlToText(html) {
  if (typeof html !== 'string' || html === '') return ''
  const text = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|section|article|h[1-6]|blockquote|tr|figure)>/gi, '\n')
    .replace(/<li\b[^>]*>/gi, '\n• ')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t\u00a0]+/g, ' ')
  return decodeEntities(text)
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Parse a timestamp that carries no zone but is displayed as Beijing time.
 *
 * Both sources write `2026-12-04 16:32:20` (space) or `2026-12-06T09:28:27` (ISO
 * `T`, still no zone); the second is the trap, because `Date.parse` would read it
 * as local time of whatever machine runs the Host. An unparseable value becomes
 * `null` rather than `NaN` reaching the database.
 * @param value - raw timestamp from a source.
 * @returns epoch milliseconds, or null.
 */
export function parseBeijingTimestamp(value) {
  if (typeof value !== 'string' || value.trim() === '') return null
  const text = value.trim()
  const naive = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(text)
  if (naive !== null) {
    const epoch = Date.UTC(
      Number(naive[1]), Number(naive[2]) - 1, Number(naive[3]),
      Number(naive[4]) - 8, Number(naive[5]), Number(naive[6]),
    )
    return Number.isFinite(epoch) ? epoch : null
  }
  const epoch = Date.parse(text)
  return Number.isFinite(epoch) ? epoch : null
}

/**
 * Read a `var name = '…'` or `var name = ["…"]` assignment out of an inline script.
 * @param html - the page HTML.
 * @param name - the variable name.
 * @param kind - `string` for a quoted literal, `json` for an array/object literal.
 * @returns the decoded value, or null when the variable is absent or unreadable.
 */
export function readInlineVariable(html, name, kind) {
  if (typeof html !== 'string') return null
  if (kind === 'json') {
    const match = new RegExp(`var\\s+${name}\\s*=\\s*(\\[[\\s\\S]*?\\])\\s*;`).exec(html)
    if (match === null) return null
    try {
      return JSON.parse(match[1])
    } catch {
      return null
    }
  }
  const match = new RegExp(`var\\s+${name}\\s*=\\s*'([^']*)'`).exec(html)
  return match === null ? null : match[1]
}
