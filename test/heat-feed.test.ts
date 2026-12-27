/**
 * Heat detections as a daily feed (src/lib/heat/feed.ts): a file per feed day
 * (the date at UTC−7) that overlaps the day before, put together on the
 * phone. Made-up data. The job and the phone end to end:
 * test/heat-daily-feed.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { convertFiles } from '../src/lib/heat/convert'
import { dayOf } from '../src/lib/feeds/format'
import {
  decodeHeatCopies,
  feedDayStart,
  feedWindowStart,
  FIRMS_CANADA_7D,
  HEAT_FEED_ID,
  heatFeedData,
  heatImplausible,
  heatOnPhone,
  mergeHeatDays,
  parseHeatFeedData,
  sameHeatData,
} from '../src/lib/heat/feed'
import { decodeHeatFile, encodeHeatFile, heatFileJson, HeatFileError, MAX_AGE_HOURS, type HeatDetection, type HeatSet } from '../src/lib/heat/format'

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures/heat', name), 'utf8')
const NOW = Date.UTC(2026, 6, 20, 12, 0)
const H = 3_600_000
const TEXTS = [fixture('firms-viirs.csv'), fixture('firms-modis.csv')]

describe('feed days (the feeds’ own: the date at UTC−7)', () => {
  it('starts each day at 07:00 UTC, summer and winter alike, as the job and every phone count it', () => {
    for (const day of ['2026-07-20', '2026-12-26', '2026-03-08', '2026-11-01', '2027-01-01']) {
      const start = feedDayStart(day)
      expect(dayOf(start), day).toBe(day)
      expect(dayOf(start - 1), day).not.toBe(day)
      expect(new Date(start).toISOString(), day).toBe(`${day}T07:00:00.000Z`)
    }
  })

  it('keeps, for a fetch, from the start of the feed day before it', () => {
    const from = feedWindowStart(NOW)
    expect(dayOf(from)).toBe('2026-07-19')
    expect(dayOf(from - 1)).toBe('2026-07-18')
    // Just after a day starts, the window still reaches back a full day.
    const justAfter = feedDayStart('2026-07-21') + 60_000
    expect(dayOf(feedWindowStart(justAfter))).toBe('2026-07-20')
    expect(justAfter - feedWindowStart(justAfter)).toBe(24 * H + 60_000)
    // Just before the day ends: nearly two days.
    expect(feedDayStart('2026-07-22') - 1 - feedWindowStart(feedDayStart('2026-07-22') - 1)).toBe(48 * H - 1)
  })
})

describe('one fetch’s day file', () => {
  it('keeps the detections since the start of yesterday (feed days)', () => {
    const { set, data } = heatFeedData(TEXTS, NOW)
    // From 2026-07-19 07:00 UTC: the six seen on the 19th and 20th, not the 18th's or the 16th's.
    expect(set.detections).toHaveLength(6)
    expect(set.detections.every((d) => dayOf(d.t) >= '2026-07-19')).toBe(true)
    expect(data.hours).toBe(Math.ceil((NOW - feedWindowStart(NOW)) / H))
    expect(decodeHeatFile(data).set.detections).toHaveLength(6)
  })

  it('is read back without being trusted, and given back clean', () => {
    const { data } = heatFeedData(TEXTS, NOW)
    const raw = JSON.parse(JSON.stringify({ ...data, extra: '<script>', rows: [...data.rows, ['bad']] }))
    const clean = parseHeatFeedData(raw)
    expect(clean).toEqual(data)
    expect('extra' in clean).toBe(false)
    expect(() => parseHeatFeedData({ format: 'something else' })).toThrow(HeatFileError)
    // Read twice, the same: the feeds' rule for a source's parse.
    expect(parseHeatFeedData(parseHeatFeedData(raw))).toEqual(clean)
  })

  it('reads a copy dated after the phone’s clock (set back since it came): the phone decides what to show, heatOnPhone', () => {
    const { data } = heatFeedData(TEXTS, NOW)
    const ahead = heatFileJson({ ...decodeHeatFile(data).set, madeAt: Date.now() + 30 * H, detections: [] })
    expect(() => decodeHeatFile(ahead)).toThrow(/dated in the future/)
    expect(parseHeatFeedData(ahead).madeAt).toBe(ahead.madeAt)
  })

  it('counts a fetch with the same detections as the same data, whenever it was fetched', () => {
    const a = heatFeedData(TEXTS, NOW).data
    const b = heatFeedData(TEXTS, NOW + H).data
    expect(b.madeAt).not.toBe(a.madeAt)
    expect(sameHeatData(b, a)).toBe(true)
    // A new detection, or one fewer: not the same.
    const fewer = heatFeedData([TEXTS[0]], NOW + H).data
    expect(sameHeatData(fewer, a)).toBe(false)
    // Two empty fetches an hour apart: the same.
    const none = (at: number) => heatFeedData([TEXTS[0].split('\n')[0]], at).data
    expect(none(NOW).t0).not.toBe(none(NOW + H).t0)
    expect(sameHeatData(none(NOW + H), none(NOW))).toBe(true)
  })

  it('names the feed and the files the job reads', () => {
    expect(HEAT_FEED_ID).toMatch(/^[a-z][a-z0-9-]{0,31}$/)
    expect(FIRMS_CANADA_7D).toHaveLength(3)
    for (const f of FIRMS_CANADA_7D) {
      expect(f.url).toMatch(/^https:\/\/firms\.modaps\.eosdis\.nasa\.gov\/data\/active_fire\/.*_Canada_7d\.csv$/)
      // What a failure names in the job's log: never the address.
      expect(f.what).toMatch(/^NASA FIRMS's .* file$/)
    }
  })
})

describe('putting the kept days together on the phone', () => {
  /** A detection every hour, at its own place, from `from` to `to`. */
  const hourly = (from: number, to: number): HeatDetection[] => {
    const out: HeatDetection[] = []
    for (let t = from; t <= to; t += H) {
      const i = (t - from) / H
      out.push({ lon: -121 - i * 0.01, lat: 50, t, sensor: 'viirs', sat: 'NOAA-20', conf: 'nominal', frp: 1, scanKm: 0.4, trackKm: 0.4 })
    }
    return out
  }
  /** What a fetch at `at` keeps, of everything there was by then. */
  const fetchAt = (truth: HeatDetection[], at: number): HeatSet => ({
    source: 'nasa-firms',
    madeAt: at,
    hours: 48,
    bbox: [-141, 47.5, -112, 61.5],
    found: 0,
    thinned: 'none',
    detections: truth.filter((d) => d.t >= feedWindowStart(at) && d.t <= at).reverse(),
  })

  it('loses nothing of a day fetched at noon: the rest of it is in the next day’s file', () => {
    const start = feedDayStart('2026-07-15')
    const truth = hourly(start, start + 6 * 24 * H)
    const noonOn17 = feedDayStart('2026-07-17') + 12 * H
    const now = feedDayStart('2026-07-19') + 9 * H
    // The phone fetched on the 17th at noon, missed the 18th, and fetched again on the 19th.
    // It keeps the 17th as it was at noon, fills in the 18th's last copy, and has the 19th's newest.
    const lastOf18 = feedDayStart('2026-07-19') - 10 * 60_000
    const merged = mergeHeatDays([fetchAt(truth, now), fetchAt(truth, noonOn17), fetchAt(truth, lastOf18)])!
    const expected = truth.filter((d) => d.t >= feedDayStart('2026-07-16') && d.t <= now)
    expect(merged.detections.map((d) => d.t)).toEqual(expected.map((d) => d.t).reverse())
    // Only the newest copy and the day it missed, without the noon one: the same.
    expect(mergeHeatDays([fetchAt(truth, now), fetchAt(truth, lastOf18)])!.detections.length).toBeGreaterThanOrEqual(
      truth.filter((d) => d.t >= feedDayStart('2026-07-17') && d.t <= now).length,
    )
  })

  it('takes each detection once, newest first, and only the last 5 days', () => {
    const start = feedDayStart('2026-07-10')
    const truth = hourly(start, start + 9 * 24 * H)
    const copies = [0, 1, 2, 3, 4].map((k) => fetchAt(truth, start + (9 - k) * 24 * H))
    const merged = mergeHeatDays(copies)!
    const times = merged.detections.map((d) => d.t)
    expect(new Set(times).size).toBe(times.length)
    expect(times).toEqual([...times].sort((a, b) => b - a))
    expect(merged.madeAt).toBe(start + 9 * 24 * H)
    expect(Math.min(...times)).toBeGreaterThanOrEqual(merged.madeAt - MAX_AGE_HOURS * H)
    expect(merged.hours).toBe(MAX_AGE_HOURS)
  })

  it('caps what it puts together and says so, as the converter does', () => {
    const start = feedDayStart('2026-07-15')
    const truth = hourly(start, start + 3 * 24 * H)
    const merged = mergeHeatDays([fetchAt(truth, start + 3 * 24 * H)], 10)!
    expect(merged.detections).toHaveLength(10)
    expect(merged.thinned).toBe('oldest')
    expect(merged.detections[0].t).toBe(start + 3 * 24 * H)
  })

  it('uses only copies from the newest one’s source: the map credits one', () => {
    const { set: firms } = convertFiles(TEXTS, { madeAt: NOW })
    const { set: cwfis } = convertFiles([fixture('cwfis-daily.csv')], { madeAt: NOW - H })
    const merged = mergeHeatDays([firms, cwfis])!
    expect(merged.source).toBe('nasa-firms')
    expect(merged.detections).toHaveLength(firms.detections.length)
  })

  it('gives nothing with nothing kept', () => {
    expect(mergeHeatDays([])).toBeNull()
    expect(mergeHeatDays([null, undefined])).toBeNull()
  })
})

describe('is a fresh copy believable?', () => {
  const { set } = convertFiles(TEXTS, { madeAt: NOW })
  const busy: HeatSet = {
    ...set,
    detections: Array.from({ length: 300 }, (_, i) => ({ ...set.detections[0], lon: -121 - i * 0.01, t: NOW - (i % 10) * H })),
  }
  const empty: HeatSet = { ...set, madeAt: NOW + H, detections: [] }

  it('yes, the first time, and when it is newer and sound', () => {
    expect(heatImplausible(set, null, NOW)).toBeNull()
    expect(heatImplausible({ ...set, madeAt: NOW + H }, { data: set, fetchedAt: NOW }, NOW + H)).toBeNull()
  })

  it('no, if it is older than the copy kept, or made in the future', () => {
    expect(heatImplausible(set, { data: { ...set, madeAt: NOW + 2 * H }, fetchedAt: NOW + 2 * H }, NOW + 3 * H)).toMatch(/older than the ones already kept/)
    expect(heatImplausible({ ...set, madeAt: NOW + 5 * H }, null, NOW)).toMatch(/in the future/)
  })

  it('no, if NASA’s files come back empty while the last copy had heat that should still be in them: an outage, not the fires going out', () => {
    expect(heatImplausible(empty, { data: busy, fetchedAt: NOW }, NOW + H)).toBe(
      "NASA's files came back with no heat detections, though the last copy had 300 that should still be in them: most likely a gap at NASA.",
    )
    // However long since that copy was first fetched: NASA's 7-day files keep a detection 7 days.
    expect(heatImplausible({ ...empty, madeAt: NOW + 8 * H }, { data: busy, fetchedAt: NOW - 20 * H }, NOW + 8 * H)).toMatch(/gap at NASA/)
    // Empty after a quiet copy is believable (winter), and so is empty once the last copy's heat is past this one's window.
    expect(heatImplausible(empty, { data: set, fetchedAt: NOW }, NOW + H)).toBeNull()
    expect(heatImplausible({ ...empty, madeAt: NOW + 3 * 24 * H }, { data: busy, fetchedAt: NOW }, NOW + 3 * 24 * H)).toBeNull()
  })
})

describe('what a phone shows of the days it keeps', () => {
  const at = (madeAt: number): HeatSet => {
    const { set } = convertFiles(TEXTS, { madeAt: NOW })
    const shift = madeAt - NOW
    return { ...set, madeAt, detections: set.detections.map((d) => ({ ...d, t: d.t + shift })) }
  }

  it('puts the newest copy and the earlier days together, "updated" as of the newest copy’s last check', () => {
    const today = at(NOW)
    const yesterday = at(NOW - 24 * H)
    const copies = decodeHeatCopies({ data: heatFileJson(today), checkedAt: NOW + 50 * 60_000 }, [heatFileJson(yesterday), { format: 'broken' }])
    expect(copies).toHaveLength(2)
    const { set, clockBehind } = heatOnPhone(copies, NOW + H)
    expect(clockBehind).toBe(false)
    expect(set!.madeAt).toBe(NOW)
    expect(set!.checkedAt).toBe(NOW + 50 * 60_000)
    expect(set!.detections.length).toBeGreaterThan(today.detections.length)
  })

  it('leaves out a copy made more than a day after the phone’s clock, and says the clock is behind; the rest still shows', () => {
    const phone = NOW - 3 * 24 * H // the phone's clock set back three days
    const copies = decodeHeatCopies({ data: heatFileJson(at(NOW)), checkedAt: NOW }, [heatFileJson(at(phone - 24 * H))])
    const { set, clockBehind } = heatOnPhone(copies, phone)
    expect(clockBehind).toBe(true)
    expect(set!.madeAt).toBe(phone - 24 * H)
    expect(set!.checkedAt).toBeUndefined()
    // Set right, everything shows again: nothing was deleted.
    expect(heatOnPhone(copies, NOW + H).clockBehind).toBe(false)
    expect(heatOnPhone(copies, NOW + H).set!.checkedAt).toBe(NOW)
    // Behind by less than a day: shown, as a slow clock always was.
    expect(heatOnPhone(copies, NOW - 20 * H).clockBehind).toBe(false)
  })

  it('shows nothing with nothing kept', () => {
    expect(heatOnPhone(decodeHeatCopies(null, []), NOW)).toEqual({ set: null, clockBehind: false })
    expect(decodeHeatCopies({ data: encodeHeatFile(at(NOW)), checkedAt: NOW }, [])).toHaveLength(1)
  })
})

