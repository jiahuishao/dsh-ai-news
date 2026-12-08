/**
 * AI news — text helpers shared by the source adapters.
 *
 * Both sources publish HTML bodies and zone-less Beijing timestamps, and the panel
 * wants plain text for search and for the agent, so the decoding lives here
 * instead of being copied into each adapter.
 */

/**
 * Named references the sources emit, plus the typographic punctuation Yicai's
 * editor puts inside its HTML. Values are the decoded characters; unknown names
 * are left untouched rather than guessed at.
 */
const NAMED_ENTITIES = Object.freeze({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0',
  AMP: '&', LT: '<', GT: '>', QUOT: '"', COPY: '\u00a9', REG: '\u00ae',
  ensp: '\u2002', emsp: '\u2003', thinsp: '\u2009', zwnj: '\u200c', zwj: '\u200d',
  ldquo: '\u201c', rdquo: '\u201d', lsquo: '\u2018', rsquo: '\u2019',
  sbquo: '\u201a', bdquo: '\u201e', laquo: '\u00ab', raquo: '\u00bb',
  lsaquo: '\u2039', rsaquo: '\u203a',
  mdash: '\u2014', ndash: '\u2013', hellip: '\u2026', middot: '\u00b7', bull: '\u2022',
  prime: '\u2032', Prime: '\u2033', dagger: '\u2020', Dagger: '\u2021', permil: '\u2030',
  sect: '\u00a7', para: '\u00b6', copy: '\u00a9', reg: '\u00ae', trade: '\u2122',
  deg: '\u00b0', plusmn: '\u00b1', times: '\u00d7', divide: '\u00f7',
  frac12: '\u00bd', frac14: '\u00bc', frac34: '\u00be',
  sup1: '\u00b9', sup2: '\u00b2', sup3: '\u00b3', micro: '\u00b5',
  pound: '\u00a3', yen: '\u00a5', euro: '\u20ac', cent: '\u00a2', curren: '\u00a4',
  iexcl: '\u00a1', iquest: '\u00bf', szlig: '\u00df', ordf: '\u00aa', ordm: '\u00ba',
  not: '\u00ac', macr: '\u00af', acute: '\u00b4', cedil: '\u00b8', uml: '\u00a8',
  larr: '\u2190', uarr: '\u2191', rarr: '\u2192', darr: '\u2193', harr: '\u2194',
  lArr: '\u21d0', uArr: '\u21d1', rArr: '\u21d2', dArr: '\u21d3', hArr: '\u21d4',
  forall: '\u2200', part: '\u2202', exist: '\u2203', empty: '\u2205', nabla: '\u2207',
  isin: '\u2208', notin: '\u2209', ni: '\u220b', prod: '\u220f', sum: '\u2211',
  minus: '\u2212', lowast: '\u2217', radic: '\u221a', prop: '\u221d', infin: '\u221e',
  ang: '\u2220', and: '\u2227', or: '\u2228', cap: '\u2229', cup: '\u222a',
  int: '\u222b', there4: '\u2234', sim: '\u223c', cong: '\u2245', asymp: '\u2248',
  ne: '\u2260', equiv: '\u2261', le: '\u2264', ge: '\u2265', sub: '\u2282', sup: '\u2283',
  nsub: '\u2284', sube: '\u2286', supe: '\u2287', oplus: '\u2295', otimes: '\u2297',
  perp: '\u22a5', sdot: '\u22c5', lceil: '\u2308', rceil: '\u2309',
  lfloor: '\u230a', rfloor: '\u230b',
  loz: '\u25ca', spades: '\u2660', clubs: '\u2663', hearts: '\u2665', diams: '\u2666',
})

/** Decode one pass of numeric and named references. */
function decodeOnce(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (whole, code) => {
      const point = Number.parseInt(code, 16)
      return Number.isInteger(point) && point > 0 && point < 0x110000 ? String.fromCodePoint(point) : whole
    })
    .replace(/&#(\d+);/g, (whole, code) => {
      const point = Number(code)
      return Number.isInteger(point) && point > 0 && point < 0x110000 ? String.fromCodePoint(point) : whole
    })
    .replace(/&([a-zA-Z][a-zA-Z0-9]+);/g, (whole, name) => NAMED_ENTITIES[name] ?? whole)
}

/**
 * Decode HTML character references in a plain-text field.
 *
 * The source pages sometimes escape an entity twice (`&amp;ldquo;`), so decoding
 * runs until the text stops changing; three passes cover that without risking an
 * unbounded loop. Unknown names stay intact so a typo cannot silently delete text.
 * @param text - text containing HTML entities.
 * @returns the decoded text.
 */
export function decodeEntities(text) {
  if (typeof text !== 'string' || text === '') return ''
  let decoded = text
  for (let pass = 0; pass < 3; pass += 1) {
    const next = decodeOnce(decoded)
    if (next === decoded) break
    decoded = next
  }
  return decoded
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
    .replace(/[ \t\u00a0]+/g, ' ')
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
