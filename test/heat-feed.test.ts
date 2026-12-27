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
  coverOf,
  decodeHeatCopies,
  feedDayStart,
  firmsFileProblem,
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
    detections: Array.from({ length: 300 }, (_, i) => ({ ...set.detections.find((d) => d.sat === 'NOAA-20')!, lon: -121 - i * 0.01, t: NOW - (i % 10) * H })),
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

  const ACCEPT = " If NASA FIRMS's own map agrees, run the workflow by hand with accept_drop ticked to take it."
  /** `n` detections from one satellite, all inside the window. */
  const from = (sat: string, n: number): HeatSet => ({
    ...set,
    detections: Array.from({ length: n }, (_, i) => ({ ...set.detections.find((d) => d.sat === 'NOAA-20')!, sat, lon: -121 - i * 0.01, t: NOW - (i % 10) * H })),
  })
  const both = (a: HeatSet, b: HeatSet): HeatSet => ({ ...a, detections: [...a.detections, ...b.detections] })

  it('no, if NASA’s files have nothing in BC where 20 or more are still due, and says how to take it anyway', () => {
    expect(heatImplausible(empty, { data: busy, fetchedAt: NOW }, NOW + H)).toBe(
      `NASA's files came back with no heat detections in BC, though the last copy had 300 that should still be in them: most likely a gap at NASA.${ACCEPT}`,
    )
    // However long since that copy was first fetched: NASA's 7-day files keep a detection 7 days.
    expect(heatImplausible({ ...empty, madeAt: NOW + 8 * H }, { data: busy, fetchedAt: NOW - 20 * H }, NOW + 8 * H)).toMatch(/no heat detections in BC/)
  })

  it('no, also when either copy was thinned (a busy week): nothing at all is never "less heat"', () => {
    expect(heatImplausible({ ...empty, thinned: 'repeats' }, { data: busy, fetchedAt: NOW }, NOW + H)).toMatch(/no heat detections in BC, though the last copy had 300/)
    expect(heatImplausible(empty, { data: { ...busy, thinned: 'oldest' }, fetchedAt: NOW }, NOW + H)).toMatch(/no heat detections in BC, though the last copy had 300/)
  })

  it('no, if one satellite gives none of 20 or more the last copy had from it, while the others are still there: named', () => {
    const next = { ...from('NOAA-21', 300), madeAt: NOW + H }
    expect(heatImplausible(next, { data: both(from('NOAA-20', 300), from('NOAA-21', 300)), fetchedAt: NOW }, NOW + H)).toBe(
      `NASA FIRMS's NOAA-20 file gave none of the 300 detections the last copy had from it that should still be in it: most likely a gap at NASA.${ACCEPT}`,
    )
    expect(heatImplausible(next, { data: both(from('NOAA-20', 20), from('NOAA-21', 5)), fetchedAt: NOW }, NOW + H)).toMatch(/NOAA-20 file gave none of the 20/)
  })

  it('yes, if NASA withdrew a few (a pass reprocessed): one, or 19, from a satellite gone is believable', () => {
    const next = { ...from('NOAA-21', 5), madeAt: NOW + H }
    expect(heatImplausible(next, { data: both(from('NOAA-20', 1), from('NOAA-21', 5)), fetchedAt: NOW }, NOW + H)).toBeNull()
    expect(heatImplausible(next, { data: both(from('NOAA-20', 19), from('NOAA-21', 5)), fetchedAt: NOW }, NOW + H)).toBeNull()
    // Everything gone, but fewer than 20 were due: a quiet season (an emptied file is caught by "no rows at all").
    expect(heatImplausible(empty, { data: from('NOAA-20', 19), fetchedAt: NOW }, NOW + H)).toBeNull()
    // The fixture's few MODIS detections gone, the rest still there.
    const withoutModis = { ...set, madeAt: NOW + H, detections: set.detections.filter((d) => d.sensor !== 'modis') }
    expect(heatImplausible(withoutModis, { data: set, fetchedAt: NOW }, NOW + H)).toBeNull()
  })

  it('yes, when the last copy’s detections are past this one’s window; one satellite gone after a thinned copy too', () => {
    expect(heatImplausible({ ...empty, madeAt: NOW + 3 * 24 * H }, { data: busy, fetchedAt: NOW }, NOW + 3 * 24 * H)).toBeNull()
    const next = { ...from('NOAA-21', 300), madeAt: NOW + H }
    expect(heatImplausible(next, { data: { ...both(from('NOAA-20', 300), from('NOAA-21', 300)), thinned: 'repeats' }, fetchedAt: NOW }, NOW + H)).toBeNull()
  })
})

describe('each of NASA’s files, on its own', () => {
  const file = FIRMS_CANADA_7D[1]
  const counts = (rows: number, bad: number) => ({ rows, bad, outside: 0, tooOld: 0, tooNew: 0, repeated: 0, otherSensor: 0 })

  it('no rows at all is a gap at NASA or a stopped satellite (in winter they have hundreds), and says to take a stopped one off the list', () => {
    expect(firmsFileProblem(file, counts(0, 0))).toBe(
      "NASA FIRMS's NOAA-21 file came back with no rows at all: a gap at NASA, or its satellite has stopped (then take it off FIRMS_CANADA_7D in src/lib/heat/feed.ts).",
    )
  })

  it('mostly rows that can’t be read is a layout NASA changed; a few bad rows are skipped', () => {
    expect(firmsFileProblem(file, counts(10, 6))).toBe("NASA FIRMS's NOAA-21 file: 6 of its 10 rows couldn't be read, so NASA may have changed its layout.")
    expect(firmsFileProblem(file, counts(10, 5))).toBeNull()
    expect(firmsFileProblem(file, counts(584, 0))).toBeNull()
  })

  it('counts each file’s rows on its own', () => {
    const { perFile, counts: all } = heatFeedData(TEXTS, NOW)
    expect(perFile).toHaveLength(2)
    expect(perFile[0].rows + perFile[1].rows).toBe(all.rows)
    expect(perFile.every((c) => c.rows > 0)).toBe(true)
  })

  it('names each file and the satellites in it', () => {
    expect(FIRMS_CANADA_7D.map((f) => f.sats)).toEqual([['NOAA-20'], ['NOAA-21'], ['Aqua', 'Terra']])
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

describe('what the kept days cover together: never more than they hold', () => {
  /** A day file's set: madeAt, and its window from the start of the feed day before. */
  const copy = (madeAt: number): HeatSet => ({
    source: 'nasa-firms',
    madeAt,
    hours: Math.ceil((madeAt - feedWindowStart(madeAt)) / H),
    bbox: [-141, 47.5, -112, 61.5],
    found: 0,
    thinned: 'none',
    detections: [],
  })
  const exact = (s: HeatSet) => feedWindowStart(s.madeAt)
  const day = (d: number, hour: number) => Date.UTC(2026, 6, d, hour + 7) // UTC−7

  it('one day file: from the start of the day before, not 5 days', () => {
    const merged = heatOnPhone([copy(day(20, 12))], day(20, 12)).set!
    expect(merged.covers).toEqual({ from: day(19, 0), gaps: [] })
    expect(merged.hours).toBe(36)
  })

  it('five days of files: all of the 5 days, no gap', () => {
    const merged = heatOnPhone([20, 19, 18, 17, 16].map((d) => copy(day(d, 23))), day(20, 23)).set!
    expect(merged.covers!.gaps).toEqual([])
    expect(merged.covers!.from).toBe(day(20, 23) - 120 * H)
  })

  it('the job down for more than a day: the hole between the files', () => {
    expect(coverOf([copy(day(22, 12)), copy(day(20, 10))], 0, exact)).toEqual({ from: day(19, 0), gaps: [{ from: day(20, 10), to: day(21, 0) }] })
    // Down less than a day: the next file's day before covers it.
    expect(coverOf([copy(day(21, 12)), copy(day(20, 10))], 0, exact)!.gaps).toEqual([])
  })
})

