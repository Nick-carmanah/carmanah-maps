/**
 * Reading what the crew app's script hands us (docs/crew-app-handoff.md §16).
 *
 * Everything from the bridge is untrusted data, however it got there: the
 * crew app's server, another phone, someone's name. So nothing it gives is
 * used as it came. Words are made into plain, short text (shown as text,
 * never as markup); values are read one field at a time from the object's
 * own properties (never from its prototype, so `__proto__` and friends are
 * just names), and a getter that throws, a Proxy that lies or a list a
 * billion long costs the page nothing but that one answer.
 *
 * Pure: no DOM, no storage.
 */

/** Ignored characters: controls, and the marks that turn text round or hide it. */
const INVISIBLE = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/g
/** Characters that break a line, or space it: one plain space each. */
const SPACING = /[\s\u2028\u2029]+/g

/**
 * Text to show as it is, as text: at most `max` characters (whole
 * characters, never half of one), one line, nothing invisible, nothing that
 * reverses what follows it. Undefined for anything that isn't text or is
 * empty once cleaned.
 */
export function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined
  // A very long string is cut before it is cleaned, so cleaning is cheap.
  const text = value.slice(0, max * 4 + 16).replace(INVISIBLE, '').replace(SPACING, ' ').trim()
  if (!text) return undefined
  const chars = Array.from(text)
  return chars.length > max ? `${chars.slice(0, max - 1).join('').trimEnd()}…` : text
}

/**
 * Text of several lines (a crew-mate's notes) to show as it is, as text: like
 * cleanText, but each line break kept (three or more in a row as two), at
 * most `maxLines` lines and `max` characters. Undefined for anything that
 * isn't text or is empty once cleaned.
 */
export function cleanLines(value: unknown, max: number, maxLines: number): string | undefined {
  if (typeof value !== 'string') return undefined
  const lines = value
    .slice(0, max * 4 + 16)
    .split(/\r\n?|[\n\u2028\u2029]/)
    .map((line) => line.replace(INVISIBLE, '').replace(SPACING, ' ').trim())
  const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!text) return undefined
  let kept = text.split('\n')
  let cut = false
  if (kept.length > maxLines) {
    kept = kept.slice(0, maxLines)
    cut = true
  }
  let chars = Array.from(kept.join('\n'))
  if (chars.length > max) {
    chars = chars.slice(0, max - 1)
    cut = true
  }
  const out = chars.join('').trimEnd()
  return cut ? `${out}…` : out
}

/** An opaque value we only compare (crewKey, by.key): text, at most `max` characters, as it is. */
export function opaqueKey(value: unknown, max = 256): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= max ? value : undefined
}

/** An id from the crew app: visible ASCII, no spaces, 1 to 128 characters. */
const ID_RE = /^[\x21-\x7e]{1,128}$/
export function cleanId(value: unknown): string | undefined {
  return typeof value === 'string' && ID_RE.test(value) ? value : undefined
}

/** A plain object (not an array, not null)? Its own properties only are ever read. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** `obj[key]` if it is the object's own property, else undefined. Never throws. */
export function field(obj: unknown, key: string): unknown {
  try {
    if (!isRecord(obj) || !Object.prototype.hasOwnProperty.call(obj, key)) return undefined
    return obj[key]
  } catch {
    return undefined
  }
}

/** The list as an array of at most `max` entries, or undefined if it isn't a list. */
export function listOf(value: unknown, max: number): { items: unknown[]; more: number } | undefined {
  try {
    if (!Array.isArray(value)) return undefined
    const length = value.length
    if (!Number.isSafeInteger(length) || length < 0) return undefined
    const items: unknown[] = []
    for (let i = 0; i < Math.min(length, max); i++) items.push(value[i])
    return { items, more: Math.max(0, length - max) }
  } catch {
    return undefined
  }
}

/** Earliest and latest times we believe: 2000, and a day from now (a phone clock may be a little ahead). */
const EARLIEST = Date.UTC(2000, 0, 1)
const AHEAD_MS = 24 * 3600_000

/** An ISO time (e.g. 2026-12-26T17:00:00Z) as ms, or null when it isn't one we believe. */
export function isoTime(value: unknown, now = Date.now()): number | null {
  if (typeof value !== 'string' || value.length > 40) return null
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(value)) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) && ms >= EARLIEST && ms <= now + AHEAD_MS ? ms : null
}

/** A whole number from 0 to max, or the fallback. */
export function count(value: unknown, max: number, fallback = 0): number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? Math.min(value, max) : fallback
}
