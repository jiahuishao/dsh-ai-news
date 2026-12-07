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

/**
 * Clean a source's keyword list.
 *
 * 第一财经 derives its keywords with its own extractor, and that extractor splits
 * on HTML: two live articles came back with `["\"><br", "<br", "欧元区", ...]`,
 * which is markup, not a word. A legitimate keyword never contains `<`, `>` or a
 * quote, so those entries are dropped rather than stored and later offered to a
 * agent as a filter that matches nothing. Empty strings and duplicates go too.
 * @param list - the raw array from the page, or anything else.
 * @returns a clean array of at most 20 unique tags.
 */
export function cleanTags(list) {
  if (!Array.isArray(list)) return []
  const seen = new Set()
  for (const entry of list) {
    if (typeof entry !== 'string') continue
    const tag = entry.trim()
    if (tag === '' || /[<>"]/.test(tag)) continue
    seen.add(tag)
  }
  return [...seen].slice(0, 20)
}

/**
 * Read one tag's text out of an RSS item, unwrapping CDATA when present.
 *
 * RSS is not XML-with-a-DTD here: the sources in use write `content:encoded` as a
 * CDATA block, and a naive `<tag>(.*?)</tag>` would leave the wrapper in the text.
 * @param item - the inner XML of one `<item>`.
 * @param tag - the tag name, including any `dc:` or `content:` prefix.
 * @returns the text, or `''` when the tag is absent.
 */
export function readRssTag(item, tag) {
  const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = new RegExp(`<${escaped}[^>]*>([\\s\\S]*?)</${escaped}>`).exec(item)
  if (match === null) return ''
  const raw = match[1].trim()
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(raw)
  return (cdata === null ? raw : cdata[1]).trim()
}

/**
 * Split an RSS or Atom document into its raw item blocks.
 * @param xml - the feed document.
 * @returns the inner XML of every `<item>`, in document order.
 */
export function rssItems(xml) {
  return [...xml.matchAll(/<item[^>]*>([\s\S]*?)<\/item>/g)].map((match) => match[1])
}

/**
 * Parse one RFC-822 date from an RSS `pubDate`.
 *
 * `Date.parse` already understands `Fri, 04 Dec 2026 13:10:00 +0000`, so this only
 * needs to reject the empty string: a feed that omits a date must not be read as
 * "published at the epoch".
 * @param value - the raw `pubDate` text.
 * @returns epoch milliseconds, or `null`.
 */
export function parseRssTimestamp(value) {
  if (typeof value !== 'string' || value.trim() === '') return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}
