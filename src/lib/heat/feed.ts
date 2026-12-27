/**
 * Heat detections as a daily feed (docs/heat-detections.md, "The daily feed").
 *
 * The daily feeds (the Daily fire updates work, src/lib/feeds/ once it is on
 * main) keep one file per British Columbia day in the bucket, the newest copy
 * fetched that day, and a phone keeps one copy a day for the last 5 days.
 * Heat detections fit that like this:
 *
 *   - Each fetch keeps the detections from the start of the BC day before
 *     the fetch up to the fetch (feedWindowStart): a day's file overlaps the
 *     day before it. So whatever a phone missed of a day it fetched at noon
 *     (that afternoon's passes, NASA's late postings) is in the next day's
 *     file, which it gets as the newest, or as a day it missed. Nothing is
 *     lost whether or not a phone fetches a kept day again when it changes.
 *   - On the phone the kept days are put together, the same detection once,
 *     and cut to the last 5 days (mergeHeatDays).
 *   - The rolling 5-day set (convertFiles' default window) stays the
 *     fallback: one file with everything, if a feed can only hold "the latest".
 *
 * The feed source file itself (src/lib/feeds/heat.ts) is to be a thin layer
 * over this, added once the feeds are on main. Like that code, this file is
 * shared by the phone and the job: no DOM, no Node, imports carry .ts.
 */
import { convertFiles, newestFirst, thin, type ConvertCounts } from './convert.ts'
import {
  decodeHeatFile,
  heatFileJson,
  MAX_AGE_HOURS,
  MAX_DETECTIONS,
  MAX_FILE_BYTES,
  type HeatDetection,
  type HeatFileJson,
  type HeatSet,
  type Thinned,
} from './format.ts'

/** The feed's id: its folder in the bucket and its key on the phone. */
export const HEAT_FEED_ID = 'heat'

/**
 * NASA FIRMS's regional files the job reads (no key; no CORS, so not a
 * phone). The "Canada" region already reaches from about 40°N to past 61°N
 * and out to 141.7°W: BC and every border margin. Suomi NPP is left out:
 * its file has been empty since it stopped in November 2026.
 */
export const FIRMS_CANADA_7D = [
  'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Canada_7d.csv',
  'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-21-viirs-c2/csv/J2_VIIRS_C2_Canada_7d.csv',
  'https://firms.modaps.eosdis.nasa.gov/data/active_fire/modis-c6.1/csv/MODIS_C6_1_Canada_7d.csv',
] as const

/** The biggest of those files read (a bad week's 7-day file is tens of MB). */
export const FIRMS_FILE_MAX_BYTES = 128 * 1024 * 1024

/** The biggest day file a feed writes or a phone accepts: one day and the day before, at most MAX_DETECTIONS. */
export const HEAT_FEED_MAX_BYTES = MAX_FILE_BYTES

const BC_TIME_ZONE = 'America/Vancouver'
const bcParts = new Intl.DateTimeFormat('en-CA', {
  timeZone: BC_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** The BC date and time at a moment, as numbers. */
function bcClock(at: number): { y: number; m: number; d: number; h: number; min: number } {
  const parts = bcParts.formatToParts(new Date(at))
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value)
  return { y: get('year'), m: get('month'), d: get('day'), h: get('hour'), min: get('minute') }
}

/** The BC date at a moment: "2026-12-26" (the feeds' own days). */
export function bcDay(at: number): string {
  const { y, m, d } = bcClock(at)
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
}

/** When a BC date starts (midnight in BC), ms. Follows whatever the phone's time zone rules say BC's offset is. */
export function bcDayStart(day: string): number {
  const [y, m, d] = day.split('-').map(Number)
  // Midnight UTC that date, moved by BC's offset then; once more in case the offset changed in between.
  let at = Date.UTC(y, m - 1, d)
  for (let i = 0; i < 2; i++) {
    const c = bcClock(at)
    const shownAsUtc = Date.UTC(c.y, c.m - 1, c.d, c.h, c.min)
    at -= shownAsUtc - Date.UTC(y, m - 1, d)
  }
  return at
}

/** Where a fetch at `madeAt` starts keeping detections: midnight in BC on the day before. */
export function feedWindowStart(madeAt: number): number {
  return bcDayStart(bcDay(bcDayStart(bcDay(madeAt)) - 12 * 3_600_000))
}

/** One fetch's day file data from the source's CSV texts: the detections since the start of yesterday in BC. */
export function heatFeedData(texts: string[], madeAt: number): { data: HeatFileJson; set: HeatSet; counts: ConvertCounts } {
  const { set, counts } = convertFiles(texts, { madeAt, from: feedWindowStart(madeAt) })
  return { data: heatFileJson(set), set, counts }
}

/** A day file's data read without trusting it, and given back clean: what the feed's parse does. Throws with the reason. */
export function parseHeatFeedData(raw: unknown): HeatFileJson {
  return heatFileJson(decodeHeatFile(raw).set)
}

/**
 * Is a fresh copy believable next to the one before it? null if it is,
 * otherwise why not, in plain words.
 */
export function heatImplausible(next: HeatSet, prev: { data: HeatSet; fetchedAt: number } | null, now: number): string | null {
  if (next.madeAt > now + 3_600_000) return 'The heat detections say they were made in the future.'
  if (!prev) return null
  if (next.madeAt + 5 * 60_000 < prev.data.madeAt) return 'These heat detections are older than the ones already kept.'
  // An outage at NASA gives empty files, not "the fires went out": a busy
  // copy from a few hours ago and now nothing at all in the same window.
  const recent = (s: HeatSet) => s.detections.filter((d) => d.t >= prev.data.madeAt - 12 * 3_600_000).length
  if (next.detections.length === 0 && now - prev.fetchedAt < 6 * 3_600_000 && recent(prev.data) >= 200) {
    return `NASA's files came back with no heat detections, a few hours after ${recent(prev.data)} in 12 hours: most likely a gap at NASA.`
  }
  return null
}

const sameKey = (d: HeatDetection) => `${d.sensor}|${d.sat ?? ''}|${d.t}|${d.lon.toFixed(4)}|${d.lat.toFixed(4)}`

const THINNED_ORDER: Thinned[] = ['none', 'repeats', 'oldest']

/**
 * The phone's kept days put together (the newest copy first, then the
 * earlier days in any order): each detection once, the last 5 days by the
 * newest copy's time, at most MAX_DETECTIONS (thinned as the converter
 * thins). Only copies from the newest one's source are used: the map credits
 * one source. Null with nothing to put together.
 */
export function mergeHeatDays(copies: (HeatSet | null | undefined)[], max = MAX_DETECTIONS): HeatSet | null {
  const sets = copies.filter((s): s is HeatSet => !!s)
  if (!sets.length) return null
  const newest = sets.reduce((a, b) => (b.madeAt > a.madeAt ? b : a))
  const from = newest.madeAt - MAX_AGE_HOURS * 3_600_000
  const seen = new Set<string>()
  const all: HeatDetection[] = []
  let thinned: Thinned = 'none'
  for (const s of sets) {
    if (s.source !== newest.source) continue
    if (THINNED_ORDER.indexOf(s.thinned) > THINNED_ORDER.indexOf(thinned)) thinned = s.thinned
    for (const d of s.detections) {
      if (d.t < from) continue
      const key = sameKey(d)
      if (seen.has(key)) continue
      seen.add(key)
      all.push(d)
    }
  }
  all.sort(newestFirst)
  const cut = thin(all, max)
  const worst = THINNED_ORDER.indexOf(cut.thinned) > THINNED_ORDER.indexOf(thinned) ? cut.thinned : thinned
  return {
    source: newest.source,
    madeAt: newest.madeAt,
    hours: MAX_AGE_HOURS,
    bbox: newest.bbox,
    found: Math.max(all.length, ...sets.filter((s) => s.source === newest.source).map((s) => s.found)),
    thinned: worst,
    detections: cut.kept,
  }
}
