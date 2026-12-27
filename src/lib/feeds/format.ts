// Daily data feeds (docs/daily-fire-data.md): the files the daily job writes
// into the bucket, and strict reading of them on the phone.
//
//   feeds/<feed>/index.json         the "latest": which days exist, each one's
//                                   size and sha256, and when the job last
//                                   checked the source (tiny; read on every
//                                   refresh, so an unchanged day costs ~1 kB)
//   feeds/<feed>/<YYYY-MM-DD>.json  that day's newest copy (a FeedDoc)
//
// A day is a "feed day": the date at UTC−7 (FEED_DAY_UTC_OFFSET_H). That is
// BC's clock all through fire season, under the old rule (daylight time in
// summer) and the new one (daylight time all year) alike, and it is worked out
// the same on the job's machine and on every phone, whatever time-zone data
// each has. The job keeps the last KEEP_DAYS of them, today included, and the
// phone keeps one copy a day for the same days. Times shown to people stay in
// the phone's own time zone.
//
// Shared by the app and the job (scripts/feeds/): no DOM, no Node, imports
// carry their .ts extension so Node runs this file as it is.

import { sha256Hex } from '../sha256.ts'

export const FEED_FORMAT = 'carmanah-feed'
export const FEED_INDEX_FORMAT = 'carmanah-feed-index'
export const FEED_VERSION = 1

/** Days kept, today included: today and the four before it. */
export const KEEP_DAYS = 5
/**
 * A feed day starts at 07:00 UTC: midnight at UTC−7. A fixed offset, not a
 * time zone: Node 22's data had BC at UTC−8 in winter while newer browsers
 * have it on UTC−7 all year, and a job and a phone mustn't disagree about
 * which day a copy belongs to.
 */
export const FEED_DAY_UTC_OFFSET_H = -7

/** A feed's id: also its folder in the bucket and its key on the phone. */
export const FEED_ID_RE = /^[a-z][a-z0-9-]{0,31}$/
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const SHA256_RE = /^[0-9a-f]{64}$/

export const isFeedId = (v: unknown): v is string => typeof v === 'string' && FEED_ID_RE.test(v)

/** A real calendar date written YYYY-MM-DD. */
export function isDay(v: unknown): v is string {
  if (typeof v !== 'string') return false
  const m = DAY_RE.exec(v)
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.toISOString().slice(0, 10) === v
}

/** The feed day at a moment: `2026-12-26` from 2026-12-26T07:00Z to 2026-12-27T06:59:59.999Z. */
export function dayOf(at: number | Date): string {
  const t = typeof at === 'number' ? at : at.getTime()
  return new Date(t + FEED_DAY_UTC_OFFSET_H * 3600_000).toISOString().slice(0, 10)
}

/** Whole days from `a` to `b` (both YYYY-MM-DD): positive when b is later. */
export function daysBetween(a: string, b: string): number {
  const t = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
  return Math.round((t(b) - t(a)) / 86_400_000)
}

/** Is `day` one of the KEEP_DAYS ending `today`? A day after today isn't (a phone with its date wrong). */
export function isKept(day: string, today: string): boolean {
  const age = daysBetween(day, today)
  return age >= 0 && age < KEEP_DAYS
}

/** The days kept on `today`, newest first. */
export function keptDays(today: string): string[] {
  const t = Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 1, Number(today.slice(8, 10)))
  return Array.from({ length: KEEP_DAYS }, (_, i) => new Date(t - i * 86_400_000).toISOString().slice(0, 10))
}

/** Bucket keys, from the bucket's root. */
export const feedIndexKey = (feed: string) => `feeds/${feed}/index.json`
export const feedDayKey = (feed: string, day: string) => `feeds/${feed}/${day}.json`
/** Exactly the keys the job may delete: a feed's dated files, nothing else. */
export const FEED_DAY_KEY_RE = /^feeds\/[a-z][a-z0-9-]{0,31}\/\d{4}-\d{2}-\d{2}\.json$/

/** One feed day's copy of a feed: what `feeds/<feed>/<day>.json` holds. */
export interface FeedDoc<D = unknown> {
  format: typeof FEED_FORMAT
  version: typeof FEED_VERSION
  feed: string
  /** Feed day of the copy. */
  day: string
  /** When it was fetched from the publisher (ISO, UTC). */
  fetchedAt: string
  /** The credit this copy's publisher asks for (plain text): it travels with the data. */
  credit: string
  data: D
}

export interface FeedDayEntry {
  day: string
  bytes: number
  sha256: string
  fetchedAt: string
}

/** `feeds/<feed>/index.json`. */
export interface FeedIndex {
  format: typeof FEED_INDEX_FORMAT
  version: typeof FEED_VERSION
  feed: string
  /** The last time the job fetched the source and found it sound (ISO). The newest day is current as of then. */
  checkedAt: string
  /** Newest first, at most KEEP_DAYS. */
  days: FeedDayEntry[]
}

class BadFeed extends Error {
  constructor(what: string, why: string) {
    super(`${what}: ${why}`)
  }
}

function isoTime(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.length > 40 || Number.isNaN(Date.parse(v))) throw new BadFeed(what, 'not a time')
  return v
}

/** Check a day file's envelope (its `data` is the source's to check). Throws with the reason. */
export function parseFeedDoc(raw: unknown, feed: string): FeedDoc<unknown> {
  const d = raw as Record<string, unknown>
  if (!d || typeof d !== 'object') throw new BadFeed('feed file', 'not an object')
  if (d.format !== FEED_FORMAT) throw new BadFeed('feed file', 'not a Carmanah feed file')
  if (d.version !== FEED_VERSION) throw new BadFeed('feed file', `version ${String(d.version)} isn't supported`)
  if (d.feed !== feed) throw new BadFeed('feed file', `it is for "${String(d.feed)}", not "${feed}"`)
  if (!isDay(d.day)) throw new BadFeed('feed file', 'bad day')
  if (!('data' in d)) throw new BadFeed('feed file', 'no data')
  return {
    format: FEED_FORMAT,
    version: FEED_VERSION,
    feed,
    day: d.day,
    fetchedAt: isoTime(d.fetchedAt, 'feed file fetchedAt'),
    credit: typeof d.credit === 'string' ? d.credit.slice(0, 500) : '',
    data: d.data,
  }
}

/** Check an index.json. Throws with the reason. Days come back newest first, at most KEEP_DAYS, no repeats. */
export function parseFeedIndex(raw: unknown, feed: string): FeedIndex {
  const x = raw as Record<string, unknown>
  if (!x || typeof x !== 'object') throw new BadFeed('feed index', 'not an object')
  if (x.format !== FEED_INDEX_FORMAT) throw new BadFeed('feed index', 'not a Carmanah feed index')
  if (x.version !== FEED_VERSION) throw new BadFeed('feed index', `version ${String(x.version)} isn't supported`)
  if (x.feed !== feed) throw new BadFeed('feed index', `it is for "${String(x.feed)}", not "${feed}"`)
  if (!Array.isArray(x.days) || x.days.length > 64) throw new BadFeed('feed index', 'bad list of days')
  const seen = new Set<string>()
  const days: FeedDayEntry[] = []
  for (const [i, e] of (x.days as Record<string, unknown>[]).entries()) {
    const what = `feed index days[${i}]`
    if (!e || typeof e !== 'object' || !isDay(e.day) || seen.has(e.day)) throw new BadFeed(what, 'bad day')
    if (typeof e.bytes !== 'number' || !Number.isInteger(e.bytes) || e.bytes < 1) throw new BadFeed(what, 'bad size')
    if (typeof e.sha256 !== 'string' || !SHA256_RE.test(e.sha256)) throw new BadFeed(what, 'bad sha256')
    seen.add(e.day)
    days.push({ day: e.day, bytes: e.bytes, sha256: e.sha256, fetchedAt: isoTime(e.fetchedAt, `${what} fetchedAt`) })
  }
  days.sort((a, b) => b.day.localeCompare(a.day))
  return {
    format: FEED_INDEX_FORMAT,
    version: FEED_VERSION,
    feed,
    checkedAt: isoTime(x.checkedAt, 'feed index checkedAt'),
    days: days.slice(0, KEEP_DAYS),
  }
}

/** A day file's text: compact, one line. What the job writes and the sha256 is taken of. */
export function feedDocText(doc: FeedDoc<unknown>): string {
  return `${JSON.stringify(doc)}\n`
}

export function feedIndexText(index: FeedIndex): string {
  return `${JSON.stringify(index, null, 1)}\n`
}

export const sha256OfText = (text: string) => sha256Hex(new TextEncoder().encode(text))

/** ISO time to the second, as the files write it. */
export const isoSecond = (at: number) => new Date(at).toISOString().replace(/\.\d+Z$/, 'Z')
