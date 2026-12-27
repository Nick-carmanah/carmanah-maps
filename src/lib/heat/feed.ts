/**
 * Heat detections as a daily feed (docs/heat-detections.md, "The daily
 * feed"; the feed itself is src/lib/feeds/heat.ts, the feeds' rules
 * docs/daily-fire-data.md).
 *
 * The daily job keeps one file per feed day in the bucket (the date at
 * UTC−7: src/lib/feeds/format.ts), rewritten through the day as NASA's
 * files change, and a phone keeps one copy a day for the last 5 days.
 * Heat detections fit that like this:
 *
 *   - Each fetch keeps the detections from the start of the feed day before
 *     its own up to the fetch (feedWindowStart): a day's file overlaps the
 *     day before. NASA posts a detection about 3 hours after the pass, and
 *     sometimes much later. One seen in the afternoon of day N and posted
 *     after day N's last run is in day N+1's file. One posted after the end
 *     of day N+1 is in no file: the job writes only today's, and today's
 *     starts at the start of day N+1.
 *   - On the phone the kept days are put together, the same detection once,
 *     and cut to the last 5 days (mergeHeatDays, heatOnPhone).
 *
 * Like the feeds' code, this file is shared by the phone and the job: no
 * DOM, no Node, imports carry .ts.
 */
import { convertFiles, newestFirst, thin, type ConvertCounts } from './convert.ts'
import {
  decodeHeatFile,
  FUTURE_SLACK_MS,
  heatFileJson,
  MAX_AGE_HOURS,
  MAX_DETECTIONS,
  MAX_FILE_BYTES,
  type HeatCover,
  type HeatDetection,
  type HeatFileJson,
  type HeatSet,
  type Thinned,
} from './format.ts'
import { dayOf, FEED_DAY_UTC_OFFSET_H } from '../feeds/format.ts'

/** The feed's id: its folder in the bucket and its key on the phone. */
export const HEAT_FEED_ID = 'heat'

/**
 * NASA FIRMS's regional files the job reads (no key; no CORS, so not a
 * phone). The "Canada" region already reaches from about 40°N to past 61°N
 * and out to 141.7°W: BC and every border margin. Suomi NPP is left out:
 * its file has been empty since it stopped in November 2026.
 */
export const FIRMS_CANADA_7D: readonly FirmsFile[] = [
  { url: 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Canada_7d.csv', what: "NASA FIRMS's NOAA-20 file", sats: ['NOAA-20'] },
  { url: 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-21-viirs-c2/csv/J2_VIIRS_C2_Canada_7d.csv', what: "NASA FIRMS's NOAA-21 file", sats: ['NOAA-21'] },
  { url: 'https://firms.modaps.eosdis.nasa.gov/data/active_fire/modis-c6.1/csv/MODIS_C6_1_Canada_7d.csv', what: "NASA FIRMS's MODIS file", sats: ['Aqua', 'Terra'] },
]

/** One of NASA's files: where it is, its name in the job's log (never the address), and the satellites in it. */
export interface FirmsFile {
  url: string
  what: string
  sats: readonly string[]
}

/** The biggest of those files the job reads (a bad week's 7-day file is tens of MB): the feed's maxFetchBytes. */
export const FIRMS_FILE_MAX_BYTES = 128 * 1024 * 1024

/** The biggest day file the job writes or a phone takes: one day and the day before, at most MAX_DETECTIONS. The feed's maxBytes. */
export const HEAT_FEED_MAX_BYTES = MAX_FILE_BYTES

const H = 3_600_000

/** When a feed day starts, ms: 07:00 UTC on that date (midnight at UTC−7). */
export function feedDayStart(day: string): number {
  return Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))) - FEED_DAY_UTC_OFFSET_H * H
}

/** Where a fetch at `madeAt` starts keeping detections: the start of the feed day before its own. */
export function feedWindowStart(madeAt: number): number {
  return feedDayStart(dayOf(madeAt)) - 24 * H
}

/** One fetch's day file data from the source's CSV texts: the detections since the start of yesterday (feed days). */
export function heatFeedData(texts: string[], madeAt: number): { data: HeatFileJson; set: HeatSet; counts: ConvertCounts; perFile: ConvertCounts[] } {
  const { set, counts, perFile } = convertFiles(texts, { madeAt, from: feedWindowStart(madeAt) })
  return { data: heatFileJson(set), set, counts, perFile }
}

/**
 * Is one of NASA's files fit to use, on its own? null if it is, otherwise
 * why not, for the job's log (it names the file, never its address).
 *
 *  - No rows at all. NASA's Canada 7-day files are never empty while their
 *    satellite flies: on 26 December 2026, deep winter, NOAA-20's had 571
 *    rows, NOAA-21's 584, MODIS's 38 (gas flares and plants burn all year).
 *    The one that was empty, Suomi NPP's, was a satellite that had stopped.
 *    So an empty file is a gap at NASA, or a satellite that has stopped: the
 *    run fails (heat stays as it was) until NASA's file is back or the
 *    satellite is taken off FIRMS_CANADA_7D by a change to this file.
 *  - Mostly rows that can't be read: NASA has changed the file's layout.
 */
export function firmsFileProblem(file: Pick<FirmsFile, 'what'>, counts: ConvertCounts): string | null {
  if (counts.rows === 0) {
    return `${file.what} came back with no rows at all: a gap at NASA, or its satellite has stopped (then take it off FIRMS_CANADA_7D in src/lib/heat/feed.ts).`
  }
  if (counts.bad * 2 > counts.rows) {
    return `${file.what}: ${counts.bad} of its ${counts.rows} rows couldn't be read, so NASA may have changed its layout.`
  }
  return null
}

/**
 * A day file's data read without trusting it, and given back clean: what the
 * feed's parse does. Throws with the reason. Not checked against the clock:
 * a copy on a phone whose clock was later set back must still read (the job
 * refuses a copy from the future, heatImplausible; a phone doesn't show one
 * made more than a day after its clock, heatOnPhone).
 */
export function parseHeatFeedData(raw: unknown): HeatFileJson {
  return heatFileJson(decodeHeatFile(raw, Infinity).set)
}

/**
 * Is a fresh copy believable next to the one before it? null if it is,
 * otherwise why not, in plain words.
 */
export function heatImplausible(next: HeatSet, prev: { data: HeatSet; fetchedAt: number } | null, now: number): string | null {
  if (next.madeAt > now + H) return 'The heat detections say they were made in the future.'
  if (!prev) return null
  if (next.madeAt + 5 * 60_000 < prev.data.madeAt) return 'These heat detections are older than the ones already kept.'
  // NASA's 7-day files keep a detection for 7 days. Detections the last copy
  // had that are still inside this copy's window, and now gone, are a gap at
  // NASA, not "the fires went out", once there are enough of them: NASA
  // reprocesses a pass now and then and withdraws a detection or a few,
  // which must not turn every run red (and hold the other satellites' heat
  // back) until that detection's time leaves the window.
  const from = feedWindowStart(next.madeAt)
  const due = (sats?: readonly string[]) => prev.data.detections.filter((d) => d.t >= from && (!sats || (d.sat != null && sats.includes(d.sat)))).length
  // Nothing at all in BC where 20 or more are still due: whatever either copy was thinned to.
  const stillDue = due()
  if (next.detections.length === 0 && stillDue >= GAP_AT_NASA) {
    return `NASA's files came back with no heat detections in BC, though the last copy had ${stillDue} that should still be in them: most likely a gap at NASA.${ACCEPT}`
  }
  // File by file, so one satellite missing can't pass for less heat. Not when
  // either copy was thinned: thinning keeps the newest of a spot, whichever
  // satellite saw it.
  if (next.thinned !== 'none' || prev.data.thinned !== 'none') return null
  for (const file of FIRMS_CANADA_7D) {
    const had = due(file.sats)
    if (had >= GAP_AT_NASA && !next.detections.some((d) => d.sat != null && file.sats.includes(d.sat))) {
      return `${file.what} gave none of the ${had} detections the last copy had from it that should still be in it: most likely a gap at NASA.${ACCEPT}`
    }
  }
  return null
}

/**
 * How many of the last copy's detections, still due, must be gone before it
 * is a gap at NASA rather than detections NASA withdrew: 20, the rule the
 * first version had. A handful going missing is believable; in winter a
 * satellite has a handful in BC at most (MODIS: 38 rows in all of Canada's
 * 7-day file on 26 December 2026), so its file emptying is caught by the
 * "no rows at all" check instead (firmsFileProblem).
 */
export const GAP_AT_NASA = 20

/** Said with every refusal: how a person who has looked takes the copy anyway. */
const ACCEPT = " If NASA FIRMS's own map agrees, run the workflow by hand with accept_drop ticked to take it."

/**
 * The same data as before, apart from when it was fetched: then the job
 * leaves today's file as it is (FeedSource.sameData), and phones fetch
 * nothing new. A fetch's time and window length (`madeAt`, `hours`, and `t0`
 * when there are no rows) change every run; the detections don't, between
 * passes.
 */
export function sameHeatData(next: HeatFileJson, prev: HeatFileJson): boolean {
  const key = (d: HeatFileJson) => JSON.stringify({ ...d, madeAt: null, hours: null, t0: d.rows.length ? d.t0 : null })
  return key(next) === key(prev)
}

const sameKey = (d: HeatDetection) => `${d.sensor}|${d.sat ?? ''}|${d.t}|${d.lon.toFixed(4)}|${d.lat.toFixed(4)}`

const THINNED_ORDER: Thinned[] = ['none', 'repeats', 'oldest']

/** Where a copy's window starts: its `hours` back from when it was made. */
export const windowStartOf = (s: HeatSet) => s.madeAt - s.hours * H

/**
 * The time some copies cover together, from `cutoff` to the newest one:
 * where it starts, and the gaps between them (a job that was down for more
 * than a day, an earlier day the phone couldn't get). Null if none reach
 * past `cutoff`.
 */
export function coverOf(sets: HeatSet[], cutoff: number, startOf: (s: HeatSet) => number = windowStartOf): HeatCover | null {
  const spans = sets
    .map((s) => ({ from: Math.max(startOf(s), cutoff), to: s.madeAt }))
    .filter((r) => r.to > r.from)
    .sort((a, b) => a.from - b.from)
  if (!spans.length) return null
  const gaps: HeatCover['gaps'] = []
  let end = spans[0].to
  for (const r of spans.slice(1)) {
    if (r.from > end) gaps.push({ from: end, to: r.from })
    end = Math.max(end, r.to)
  }
  return { from: spans[0].from, gaps }
}

/**
 * The phone's kept days put together (the newest copy first, then the
 * earlier days in any order): each detection once, the last 5 days by the
 * newest copy's time, at most MAX_DETECTIONS (thinned as the converter
 * thins). Only copies from the newest one's source are used: the map credits
 * one source. What they cover together is `covers` (and `hours` from its
 * start): never more than the copies held. Null with nothing to put together.
 */
export function mergeHeatDays(copies: (HeatSet | null | undefined)[], max = MAX_DETECTIONS, startOf: (s: HeatSet) => number = windowStartOf): HeatSet | null {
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
  const covers = coverOf(
    sets.filter((s) => s.source === newest.source),
    from,
    startOf,
  ) ?? { from: newest.madeAt, gaps: [] }
  return {
    source: newest.source,
    madeAt: newest.madeAt,
    hours: (newest.madeAt - covers.from) / H,
    covers,
    bbox: newest.bbox,
    found: Math.max(all.length, ...sets.filter((s) => s.source === newest.source).map((s) => s.found)),
    thinned: worst,
    detections: cut.kept,
  }
}

/**
 * The copies on the phone read for the map: the newest first (with when it
 * was last checked), then the earlier days. One that doesn't read is left
 * out.
 */
export function decodeHeatCopies(latest: { data: unknown; checkedAt: number } | null, earlier: unknown[]): HeatSet[] {
  const read = (raw: unknown) => {
    try {
      return decodeHeatFile(raw, Infinity).set
    } catch {
      return null
    }
  }
  const out: HeatSet[] = []
  const newest = latest && read(latest.data)
  if (newest) out.push({ ...newest, checkedAt: latest.checkedAt })
  for (const raw of earlier) {
    const s = read(raw)
    if (s) out.push(s)
  }
  return out
}

/**
 * What the map shows of the copies on the phone at `now`: put together
 * (mergeHeatDays), and "updated" when the newest copy was last checked. A
 * copy made more than a day after the phone's clock is left out, as a file
 * from the future always was: its heat would all show as new. `clockBehind`
 * then says the phone's clock is behind. Nothing is deleted: set right, the
 * clock shows them all.
 */
export function heatOnPhone(copies: HeatSet[], now: number): { set: HeatSet | null; clockBehind: boolean } {
  const fine = copies.filter((s) => s.madeAt <= now + FUTURE_SLACK_MS)
  // A day file's window starts exactly at the start of the feed day before (its `hours` is rounded up).
  const set = mergeHeatDays(fine, MAX_DETECTIONS, (s) => Math.max(windowStartOf(s), feedWindowStart(s.madeAt)))
  const checked = fine.find((s) => s.checkedAt != null)
  return {
    set: set && checked && checked.madeAt === set.madeAt ? { ...set, checkedAt: Math.max(set.madeAt, checked.checkedAt!) } : set,
    clockBehind: fine.length < copies.length,
  }
}
