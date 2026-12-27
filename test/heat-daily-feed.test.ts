/**
 * Heat detections through the daily feeds, end to end: the real job
 * (scripts/feeds/) reading a made-up NASA FIRMS into a folder laid out like
 * the bucket, and a phone (src/lib/feeds/client.ts, in fake IndexedDB)
 * reading that folder and putting its days together as the layer does
 * (src/lib/heat/feed.ts, heatOnPhone). Made-up detections only.
 *
 * Times are BC's clock in fire season, UTC−7: `bc(20, 15)` is 15:00 on
 * 20 July 2026, in feed day 2026-07-20.
 */
import 'fake-indexeddb/auto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runFeeds } from '../scripts/feeds/daily'
import { feedAvailable, feedDayList, isRejected, readFeed, readFeedDay, refreshFeed, resetRefreshes, type RefreshDeps } from '../src/lib/feeds/client'
import { parseFeedDoc, parseFeedIndex } from '../src/lib/feeds/format'
import { HEAT_FEED_CREDIT, heatFeedSource, heatSource } from '../src/lib/feeds/heat'
import type { FeedSource } from '../src/lib/feeds/source'
import { FEED_SOURCES } from '../src/lib/feeds/sources'
import { FEEDS_DB } from '../src/lib/feeds/store'
import { whenLabel } from '../src/lib/feeds/age'
import { decodeHeatCopies, FIRMS_CANADA_7D, FIRMS_FILE_MAX_BYTES, heatOnPhone } from '../src/lib/heat/feed'
import { heatPrintCredit, heatStatus } from '../src/lib/heat/layer'
import { decodeHeatFile, MAX_FILE_BYTES, type HeatFileJson, type HeatSet } from '../src/lib/heat/format'

const H = 3_600_000
const BASE = 'https://tiles.example.test/'
/** A time on BC's clock in July 2026 (UTC−7). */
const bc = (day: number, hour: number, min = 0) => Date.UTC(2026, 6, day, hour + 7, min)
const source = FEED_SOURCES.heat
const dirs: string[] = []

beforeEach(async () => {
  resetRefreshes()
  await new Promise<void>((ok) => {
    const req = indexedDB.deleteDatabase(FEEDS_DB)
    req.onsuccess = req.onerror = req.onblocked = () => ok()
  })
})
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** A detection: where, when the satellite saw it, and when NASA posted it in its files. */
interface Seen {
  lon: number
  lat: number
  seen: number
  posted: number
  sat?: 'N20' | 'N21' | 'A'
}

const VIIRS_HEAD = 'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight'
const MODIS_HEAD = 'latitude,longitude,brightness,scan,track,acq_date,acq_time,satellite,confidence,version,bright_t31,frp,daynight'

/**
 * NASA FIRMS's three Canada 7-day files as they are at `state.now`: what was
 * posted by then, seen in the last 7 days. Like the real ones, never empty:
 * each also has a gas flare in Saskatchewan, outside BC and its margin.
 * Each file can misbehave on its own (by its place in FIRMS_CANADA_7D).
 */
function fakeNasa(seen: Seen[]) {
  const state = {
    now: 0,
    /** Answers 503. */
    down: -1,
    /** Answers 503 once, then as usual. */
    failOnce: new Set<number>(),
    /** A header and no rows. */
    headerOnly: new Set<number>(),
    /** Its BC rows gone, the rest as usual. */
    lostBc: new Set<number>(),
    /** Every row's date written another way. */
    badDates: new Set<number>(),
    /** A web page in its place. */
    html: new Set<number>(),
    asked: [] as string[],
  }
  const row = (lat: number, lon: number, seenAt: number, sat: string, i: number) => {
    const iso = new Date(seenAt).toISOString()
    const date = state.badDates.has(i) ? iso.slice(0, 10).split('-').reverse().join('/') : iso.slice(0, 10)
    return [lat.toFixed(5), lon.toFixed(5), '340.0', '0.40', '0.40', date, iso.slice(11, 16).replace(':', ''), sat, i === 2 ? '80' : 'nominal', i === 2 ? '6.1NRT' : '2.0NRT', '290.0', '12.5', 'D'].join(',')
  }
  const fetch = async (url: string) => {
    state.asked.push(url)
    const i = FIRMS_CANADA_7D.findIndex((f) => f.url === url)
    if (i < 0) return new Response('not found', { status: 404 })
    if (state.down === i) return new Response('busy', { status: 503 })
    if (state.failOnce.delete(i)) return new Response('busy', { status: 503 })
    if (state.html.has(i)) return new Response('<!DOCTYPE html><html><body>Earthdata Login</body></html>')
    const head = i === 2 ? MODIS_HEAD : VIIRS_HEAD
    if (state.headerOnly.has(i)) return new Response(`${head}\n`)
    const sat = ['N20', 'N21', 'A'][i]
    const flare = row(55.5, -105.5, state.now - 6 * H, sat, i)
    const bc = state.lostBc.has(i)
      ? []
      : seen.filter((s) => (s.sat ?? 'N20') === sat && s.posted <= state.now && s.seen >= state.now - 7 * 24 * H).map((s) => row(s.lat, s.lon, s.seen, sat, i))
    return new Response(`${[head, flare, ...bc].join('\n')}\n`)
  }
  return { state, fetch }
}

/** The bucket: a folder the job writes, and what a phone asked of it. */
function bucket() {
  const root = mkdtempSync(join(tmpdir(), 'heat-feed-'))
  dirs.push(root)
  const asked: string[] = []
  const fetch = async (url: string) => {
    asked.push(url)
    try {
      return new Response(readFileSync(join(root, new URL(url).pathname)))
    } catch {
      return new Response('NoSuchKey', { status: 404 })
    }
  }
  return { root, asked, fetch }
}

/** The feed as the job runs it, without the 20 s wait before asking NASA again. */
const jobSource = heatFeedSource(Date.now, 0) as FeedSource<unknown, unknown>

/** One run of the daily job for the heat feed, as the workflows run it. */
async function job(root: string, nasa: ReturnType<typeof fakeNasa>, now: number, acceptDrop = false) {
  nasa.state.now = now
  const [r] = await runFeeds({ root, sources: [jobSource], now, acceptDrop, fetchImpl: nasa.fetch as typeof fetch, log: () => {} })
  return r
}

/** The job hourly at :17, from one time to another. */
async function hourly(root: string, nasa: ReturnType<typeof fakeNasa>, from: number, to: number) {
  for (let t = from; t <= to; t += H) {
    const r = await job(root, nasa, t)
    expect(r.status, new Date(t).toISOString()).not.toBe('failed')
  }
}

const deps = (b: { fetch: (u: string) => Promise<Response> }, now: number): RefreshDeps => ({ base: BASE, fetch: b.fetch, now: () => now })

async function refresh(b: { fetch: (u: string) => Promise<Response> }, now: number) {
  const r = await refreshFeed(source, deps(b, now))
  await r.earlierDays
  return r
}

/** What the layer shows on the phone at `now`: the newest copy and the earlier days, put together (useHeatDetections). */
async function onPhone(now: number) {
  const latest = await readFeed(heatSource)
  const earlier: HeatFileJson[] = []
  for (const day of await feedDayList(heatSource)) {
    if (day === latest?.day) continue
    const d = await readFeedDay(heatSource, day)
    if (d) earlier.push(d.data)
  }
  return heatOnPhone(decodeHeatCopies(latest && { data: latest.data, checkedAt: latest.checkedAt }, earlier), now)
}

/** The detections in one of the job's day files. */
function dayFile(root: string, day: string): HeatSet {
  const doc = parseFeedDoc(JSON.parse(readFileSync(join(root, 'feeds/heat', `${day}.json`), 'utf8')), 'heat')
  return decodeHeatFile(doc.data, Infinity).set
}

const has = (set: HeatSet | null | undefined, s: Seen) => !!set?.detections.some((d) => d.t === s.seen && Math.abs(d.lon - s.lon) < 1e-6 && Math.abs(d.lat - s.lat) < 1e-6)

describe('a detection NASA posts late', () => {
  it('seen at 15:00 on day N, posted at 01:00 on day N+1 (10 hours late): in day N+1’s file, and on the phone', async () => {
    const onTime: Seen = { lon: -122, lat: 51, seen: bc(20, 13), posted: bc(20, 16) }
    const late: Seen = { lon: -121, lat: 50.5, seen: bc(20, 15), posted: bc(21, 1) }
    const nasa = fakeNasa([onTime, late])
    const b = bucket()
    await hourly(b.root, nasa, bc(20, 12, 17), bc(20, 23, 17))
    // The phone checks late in the evening: day N's last copy, without the detection not posted yet.
    await refresh(b, bc(20, 23, 30))
    expect(has((await onPhone(bc(20, 23, 30))).set, onTime)).toBe(true)
    expect(has((await onPhone(bc(20, 23, 30))).set, late)).toBe(false)

    await hourly(b.root, nasa, bc(21, 0, 17), bc(21, 2, 17))
    // Day N's file was finished before NASA posted it; day N+1's file reaches back to the start of day N.
    expect(has(dayFile(b.root, '2026-07-20'), late)).toBe(false)
    expect(has(dayFile(b.root, '2026-07-21'), late)).toBe(true)
    // The phone checks again in the night: it has it, with day N's copy kept beside it.
    const r = await refresh(b, bc(21, 2, 30))
    expect(r).toMatchObject({ status: 'updated', copy: { day: '2026-07-21' } })
    expect(await feedDayList(heatSource)).toEqual(['2026-07-21', '2026-07-20'])
    const { set } = await onPhone(bc(21, 2, 30))
    expect(has(set, late)).toBe(true)
    expect(has(set, onTime)).toBe(true)
    expect(set!.detections.filter((d) => d.t === late.seen)).toHaveLength(1)
  })

  it('posted after day N+1 has ended: in no file. The limit: the job writes only today’s file, and today’s starts at the start of yesterday', async () => {
    // Late, but before day N+1 ends: still in day N+1's file.
    const lateButIn: Seen = { lon: -121, lat: 50.5, seen: bc(20, 15), posted: bc(21, 23) }
    // Posted at 01:00 on day N+2, 34 hours after the pass (NASA's usual is about 3).
    const tooLate: Seen = { lon: -120.5, lat: 50.2, seen: bc(20, 16), posted: bc(22, 1) }
    const nasa = fakeNasa([lateButIn, tooLate])
    const b = bucket()
    await hourly(b.root, nasa, bc(20, 12, 17), bc(22, 2, 17))
    expect(has(dayFile(b.root, '2026-07-21'), lateButIn)).toBe(true)
    for (const day of ['2026-07-20', '2026-07-21', '2026-07-22']) expect(has(dayFile(b.root, day), tooLate), day).toBe(false)
    await refresh(b, bc(22, 2, 30))
    const { set } = await onPhone(bc(22, 2, 30))
    expect(has(set, lateButIn)).toBe(true)
    expect(has(set, tooLate)).toBe(false)
  })
})

describe('the job and NASA’s files', () => {
  const quiet: Seen[] = [
    { lon: -122, lat: 51, seen: bc(20, 3), posted: bc(20, 6) },
    { lon: -121.9, lat: 51.1, seen: bc(20, 4), posted: bc(20, 7), sat: 'N21' },
  ]

  it('the same detections an hour later: today’s file stays as it was, only the index says it was checked; a phone asks for the index alone and says "updated" as of that check', async () => {
    const nasa = fakeNasa(quiet)
    const b = bucket()
    expect((await job(b.root, nasa, bc(20, 12, 17))).status).toBe('written')
    const file = join(b.root, 'feeds/heat/2026-07-20.json')
    const before = readFileSync(file, 'utf8')
    await refresh(b, bc(20, 12, 30))
    b.asked.length = 0
    expect((await job(b.root, nasa, bc(20, 13, 17))).status).toBe('unchanged')
    expect(readFileSync(file, 'utf8')).toBe(before)
    const index = parseFeedIndex(JSON.parse(readFileSync(join(b.root, 'feeds/heat/index.json'), 'utf8')), 'heat')
    expect(Date.parse(index.checkedAt)).toBe(bc(20, 13, 17))
    const r = await refresh(b, bc(20, 13, 30))
    expect(r.status).toBe('current')
    expect(b.asked).toEqual([`${BASE}feeds/heat/index.json`])
    const { set } = await onPhone(bc(20, 13, 30))
    expect(set!.madeAt).toBe(bc(20, 12, 17))
    expect(set!.checkedAt).toBe(bc(20, 13, 17))
    // A new detection: a new file.
    quiet.push({ lon: -121.8, lat: 51.2, seen: bc(20, 13), posted: bc(20, 14) })
    expect((await job(b.root, nasa, bc(20, 14, 17))).status).toBe('written')
    quiet.pop()
  })

  it('reads all three of NASA’s files, or changes nothing: one that fails twice is named in the log, never by its address', async () => {
    const nasa = fakeNasa(quiet)
    const b = bucket()
    await job(b.root, nasa, bc(20, 12, 17))
    const before = readdirSync(join(b.root, 'feeds/heat')).map((f) => [f, readFileSync(join(b.root, 'feeds/heat', f), 'utf8')])
    nasa.state.down = 1
    nasa.state.asked.length = 0
    const r = await job(b.root, nasa, bc(20, 13, 17))
    expect(r.status).toBe('failed')
    expect(r.reason).toBe("couldn't fetch from NASA FIRMS: NASA FIRMS's NOAA-21 file: the server answered 503")
    expect(r.reason).not.toMatch(/https?:/)
    expect(readdirSync(join(b.root, 'feeds/heat')).map((f) => [f, readFileSync(join(b.root, 'feeds/heat', f), 'utf8')])).toEqual(before)
    // Asked once more before failing.
    expect(nasa.state.asked).toEqual([FIRMS_CANADA_7D[0].url, FIRMS_CANADA_7D[1].url, FIRMS_CANADA_7D[1].url])
  })

  it('a file that fails once is asked for again, and the run goes through: a passing fault doesn’t turn it red', async () => {
    const nasa = fakeNasa(quiet)
    const b = bucket()
    nasa.state.failOnce.add(1)
    const r = await job(b.root, nasa, bc(20, 12, 17))
    expect(r.status).toBe('written')
    expect(nasa.state.asked.filter((u) => u === FIRMS_CANADA_7D[1].url)).toHaveLength(2)
    expect(dayFile(b.root, '2026-07-20').detections).toHaveLength(2)
  })

  it('each copy carries NASA’s credit; NASA’s answers are capped at 128 MB, a day file at 16 MiB; hourly', async () => {
    const nasa = fakeNasa(quiet)
    const b = bucket()
    await job(b.root, nasa, bc(20, 12, 17))
    const doc = parseFeedDoc(JSON.parse(readFileSync(join(b.root, 'feeds/heat/2026-07-20.json'), 'utf8')), 'heat')
    expect(doc.credit).toBe(HEAT_FEED_CREDIT['nasa-firms'])
    expect(doc.credit).toContain('NASA FIRMS')
    expect(source.maxFetchBytes).toBe(FIRMS_FILE_MAX_BYTES)
    expect(FIRMS_FILE_MAX_BYTES).toBe(128 * 1024 * 1024)
    expect(source.maxBytes).toBe(MAX_FILE_BYTES)
    expect(source.jobEveryMinutes).toBe(60)
    // An answer that says it is bigger than 128 MB isn't read.
    const big = async (url: string) => {
      const res = await nasa.fetch(url)
      return new Response(res.body, { headers: { 'content-length': String(FIRMS_FILE_MAX_BYTES + 1) } })
    }
    const [r] = await runFeeds({ root: b.root, sources: [jobSource], now: bc(20, 14, 17), fetchImpl: big as typeof fetch, log: () => {} })
    expect(r.reason).toBe(`couldn't fetch from NASA FIRMS: NASA FIRMS's NOAA-20 file: the answer is ${FIRMS_FILE_MAX_BYTES + 1} bytes, over the ${FIRMS_FILE_MAX_BYTES} this job reads`)
    // A CWFIS copy (the fallback) would carry NRCan's credit.
    expect(heatSource.creditOf!({ ...(doc.data as HeatFileJson), source: 'nrcan-cwfis' })).toContain('Open Government Licence – Canada')
  })
})

describe('each of NASA’s files judged on its own: a satellite missing never passes for less heat', () => {
  /** Two NOAA-20 detections, one NOAA-21, one MODIS (Aqua) in BC, all inside the window. */
  const seen: Seen[] = [
    { lon: -122, lat: 51, seen: bc(20, 3), posted: bc(20, 6) },
    { lon: -121.9, lat: 51.1, seen: bc(20, 4), posted: bc(20, 7) },
    { lon: -121.8, lat: 51.2, seen: bc(20, 5), posted: bc(20, 8), sat: 'N21' },
    { lon: -121.7, lat: 51.3, seen: bc(20, 9), posted: bc(20, 10), sat: 'A' },
  ]
  /** The job's first run, then the files on the second as `change` leaves them. */
  async function secondRun(change: (n: ReturnType<typeof fakeNasa>) => void) {
    const nasa = fakeNasa(seen)
    const b = bucket()
    expect((await job(b.root, nasa, bc(20, 12, 17))).status).toBe('written')
    const before = readFileSync(join(b.root, 'feeds/heat/2026-07-20.json'), 'utf8')
    change(nasa)
    const r = await job(b.root, nasa, bc(20, 13, 17))
    // Fails closed: today's file as it was.
    expect(readFileSync(join(b.root, 'feeds/heat/2026-07-20.json'), 'utf8')).toBe(before)
    return r
  }

  it('one file with no rows at all while the other two are fine: the run fails and names it; heat stays as it was', async () => {
    const r = await secondRun((n) => n.state.headerOnly.add(1))
    expect(r.status).toBe('failed')
    expect(r.reason).toBe(
      "couldn't fetch from NASA FIRMS: NASA FIRMS's NOAA-21 file came back with no rows at all: a gap at NASA, or its satellite has stopped (then take it off FIRMS_CANADA_7D in src/lib/heat/feed.ts).",
    )
  })

  it('all three with no rows, in a quiet season (4 detections): not published as no heat', async () => {
    const r = await secondRun((n) => [0, 1, 2].forEach((i) => n.state.headerOnly.add(i)))
    expect(r.status).toBe('failed')
    expect(r.reason).toMatch(/NOAA-20 file came back with no rows at all/)
  })

  it('a satellite that has stopped: every run stays red, saying to take it off the list, until the code does', async () => {
    const nasa = fakeNasa(seen)
    const b = bucket()
    await job(b.root, nasa, bc(20, 12, 17))
    nasa.state.headerOnly.add(2)
    // Two days on, its old detections long out of the window: still red, by design.
    for (const t of [bc(20, 13, 17), bc(21, 13, 17), bc(22, 13, 17)]) {
      const r = await job(b.root, nasa, t)
      expect(r.status).toBe('failed')
      expect(r.reason).toContain("NASA FIRMS's MODIS file came back with no rows at all")
      expect(r.reason).toContain('take it off FIRMS_CANADA_7D')
    }
  })

  it('a file whose rows can’t be read (NASA wrote its dates another way): the run fails and names it', async () => {
    const r = await secondRun((n) => n.state.badDates.add(0))
    expect(r.status).toBe('failed')
    expect(r.reason).toBe("couldn't fetch from NASA FIRMS: NASA FIRMS's NOAA-20 file: 3 of its 3 rows couldn't be read, so NASA may have changed its layout.")
  })

  it('NASA withdrew one detection (a pass reprocessed): written, the run green, the other satellites’ heat goes out', async () => {
    const nasa = fakeNasa(seen)
    const b = bucket()
    await job(b.root, nasa, bc(20, 12, 17))
    nasa.state.lostBc.add(1)
    const r = await job(b.root, nasa, bc(20, 13, 17))
    expect(r.status).toBe('written')
    expect(dayFile(b.root, '2026-07-20').detections.map((d) => d.sat).sort()).toEqual(['Aqua', 'NOAA-20', 'NOAA-20'])
    // And green the hour after.
    expect((await job(b.root, nasa, bc(20, 14, 17))).status).toBe('unchanged')
  })

  /** 300 detections from NOAA-21 in BC, and NOAA-20's two. */
  const busy: Seen[] = [...seen.filter((s) => s.sat !== 'N21' && s.sat !== 'A'), ...Array.from({ length: 300 }, (_, i): Seen => ({ lon: -120 - i * 0.002, lat: 52, seen: bc(20, 4), posted: bc(20, 7), sat: 'N21' }))]

  it('300 from one satellite gone while the others stay: not believable, named, and the log says how to take it anyway', async () => {
    const nasa = fakeNasa(busy)
    const b = bucket()
    await job(b.root, nasa, bc(20, 12, 17))
    const before = readFileSync(join(b.root, 'feeds/heat/2026-07-20.json'), 'utf8')
    nasa.state.lostBc.add(1)
    const r = await job(b.root, nasa, bc(20, 13, 17))
    expect(r.status).toBe('failed')
    expect(r.reason).toBe(
      "not believable, so nothing was changed: NASA FIRMS's NOAA-21 file gave none of the 300 detections the last copy had from it that should still be in it: most likely a gap at NASA. If NASA FIRMS's own map agrees, run the workflow by hand with accept_drop ticked to take it.",
    )
    expect(readFileSync(join(b.root, 'feeds/heat/2026-07-20.json'), 'utf8')).toBe(before)
  })

  it('accept_drop takes the refused copy, and the next run is green', async () => {
    const nasa = fakeNasa(busy)
    const b = bucket()
    await job(b.root, nasa, bc(20, 12, 17))
    nasa.state.lostBc.add(1)
    const refused = await job(b.root, nasa, bc(20, 13, 17))
    expect(refused.status).toBe('failed')
    expect(refused.reason).toContain('run the workflow by hand with accept_drop ticked to take it')
    // A person looked at NASA FIRMS's map, and ran it by hand with accept_drop.
    expect((await job(b.root, nasa, bc(20, 13, 30), true)).status).toBe('written')
    expect(dayFile(b.root, '2026-07-20').detections.every((d) => d.sat === 'NOAA-20')).toBe(true)
    // The next hourly run (an hour after the one by hand): green.
    expect((await job(b.root, nasa, bc(20, 15, 17))).status).toBe('unchanged')
  })

  it('a web page in place of a file: names which of the three', async () => {
    const r = await secondRun((n) => n.state.html.add(2))
    expect(r.status).toBe('failed')
    expect(r.reason).toBe("couldn't fetch from NASA FIRMS: NASA FIRMS's MODIS file isn't one of NASA's hotspot files (a web page in its place?)")
  })

  it('a satellite with nothing in BC, before or now (winter), is fine', async () => {
    const nasa = fakeNasa(seen.filter((s) => s.sat !== 'A'))
    const b = bucket()
    await job(b.root, nasa, bc(20, 12, 17))
    expect((await job(b.root, nasa, bc(20, 13, 17))).status).toBe('unchanged')
    // Its old detections past the window: not expected any more.
    nasa.state.lostBc.add(1)
    expect((await job(b.root, nasa, bc(22, 13, 17))).status).toBe('written')
  })
})

describe('what a phone says it holds: never the 5 days unless it has them', () => {
  const at = (h: number) => bc(20, 12, 17) + h * H

  it('the first day after the feed starts: since when, on the row and a printed map, not "the last 5 days"', async () => {
    const nasa = fakeNasa([])
    const b = bucket()
    await job(b.root, nasa, bc(20, 12, 17))
    await refresh(b, bc(20, 12, 30))
    const { set } = await onPhone(bc(20, 12, 30))
    const since = whenLabel(bc(19, 0))
    expect(heatStatus(set, bc(20, 12, 30)).line).toBe(`Updated 13 min ago · no heat seen since ${since}`)
    expect(heatPrintCredit(set!, {}, bc(20, 12, 30))).toContain('as of 2026-07-20 19:17 UTC (data from 07-19 07:00)')
    // With heat: how many, and since when.
    const nasa2 = fakeNasa([{ lon: -122, lat: 51, seen: at(-3), posted: at(-1) }])
    const b2 = bucket()
    resetRefreshes()
    await job(b2.root, nasa2, at(1))
    await refresh(b2, at(1.2))
    expect(heatStatus((await onPhone(at(1.2))).set, at(1.2)).line).toBe(`Updated 12 min ago · 1 shown, data from ${since}`)
  })

  it('the job down for more than a day: the gap is said, in the warning colour', async () => {
    const nasa = fakeNasa([{ lon: -122, lat: 51, seen: bc(20, 3), posted: bc(20, 6) }])
    const b = bucket()
    await job(b.root, nasa, bc(20, 10, 17))
    // Nothing on the 21st; back on the 22nd, its file reaching back only to the 21st's start.
    await job(b.root, nasa, bc(22, 12, 17))
    await refresh(b, bc(22, 12, 30))
    const status = heatStatus((await onPhone(bc(22, 12, 30))).set, bc(22, 12, 30))
    expect(status.line).toContain(` · no data ${whenLabel(bc(20, 10, 17))} to ${whenLabel(bc(21, 0))}`)
    expect(status.warn).toBe(true)
  })

  it('earlier days that didn’t come (one bar): since when the copy it has reaches', async () => {
    const nasa = fakeNasa([{ lon: -122, lat: 51, seen: bc(18, 3), posted: bc(18, 6) }])
    const b = bucket()
    for (const d of [17, 18, 19, 20]) await job(b.root, nasa, bc(d, 12, 17))
    const weak = async (url: string) => (url.endsWith('/2026-07-20.json') || url.endsWith('index.json') || url.includes('2026-07-20.json?') ? b.fetch(url) : new Response('busy', { status: 503 }))
    const r = await refreshFeed(source, { base: BASE, fetch: weak, now: () => bc(20, 12, 30) })
    expect(await r.earlierDays).toEqual([])
    const status = heatStatus((await onPhone(bc(20, 12, 30))).set, bc(20, 12, 30))
    expect(status.line).toBe(`Updated 13 min ago · no heat seen since ${whenLabel(bc(19, 0))}`)
  })

  it('switched off part way through an update: no earlier day starts downloading', async () => {
    const nasa = fakeNasa([])
    const b = bucket()
    for (const d of [18, 19, 20]) await job(b.root, nasa, bc(d, 12, 17))
    b.asked.length = 0
    const r = await refreshFeed(source, { base: BASE, fetch: b.fetch, now: () => bc(20, 12, 30), fillEarlierDays: () => false })
    expect(r.status).toBe('updated')
    expect(await r.earlierDays).toEqual([])
    expect(b.asked.filter((u) => /2026-07-1[89]\.json/.test(u))).toEqual([])
  })
})

describe('on the phone: NASA can’t be asked directly', () => {
  it('with no bucket, nothing to fetch from: the layer isn’t offered (not set up), and NASA is never asked', async () => {
    const asked: string[] = []
    const r = await refreshFeed(source, { base: '', fetch: async (u) => (asked.push(u), new Response('')), now: () => bc(20, 12) })
    expect(r).toMatchObject({ status: 'not-set-up', copy: null })
    expect(asked).toEqual([])
    expect(feedAvailable(source, '')).toBe(false)
    expect(feedAvailable(source, BASE)).toBe(true)
  })

  it('our copy is taken however old: the job stopped 5 hours ago, the phone had yesterday’s; it shows that age', async () => {
    const nasa = fakeNasa([{ lon: -122, lat: 51, seen: bc(19, 10), posted: bc(19, 13) }, { lon: -121, lat: 50, seen: bc(20, 9), posted: bc(20, 11) }])
    const b = bucket()
    await job(b.root, nasa, bc(19, 14, 17))
    await refresh(b, bc(19, 14, 30))
    await job(b.root, nasa, bc(20, 12, 17))
    // The job then stops. Five hours on, the phone still takes its last copy: newer than the one it has.
    const r = await refresh(b, bc(20, 17, 30))
    expect(r).toMatchObject({ status: 'updated', copy: { day: '2026-07-20', checkedAt: bc(20, 12, 17) } })
    expect(b.asked.every((u) => u.startsWith(BASE))).toBe(true)
    const { set } = await onPhone(bc(20, 17, 30))
    expect(set!.checkedAt).toBe(bc(20, 12, 17))
    expect(set!.detections).toHaveLength(2)
  })

  it('a day file over the 16 MiB a phone takes is refused, counted as it arrives whatever the index says; the copy on the phone stays', async () => {
    const nasa = fakeNasa([{ lon: -122, lat: 51, seen: bc(20, 9), posted: bc(20, 11) }])
    const b = bucket()
    await job(b.root, nasa, bc(20, 12, 17))
    await refresh(b, bc(20, 12, 30))
    await job(b.root, nasa, bc(21, 12, 17))
    // A day file grown past the cap, its index saying it is small (a cache gone wrong, or worse).
    const file = join(b.root, 'feeds/heat/2026-07-21.json')
    writeFileSync(file, readFileSync(file, 'utf8').replace('"rows":[', `"pad":"${'x'.repeat(MAX_FILE_BYTES)}","rows":[`))
    expect(statSync(file).size).toBeGreaterThan(MAX_FILE_BYTES)
    const r = await refreshFeed(source, deps(b, bc(21, 12, 30)))
    expect(r.status).toBe('kept')
    expect(isRejected(r.problem) && r.problem.message).toBe(`the 2026-07-21 file is over the ${MAX_FILE_BYTES} bytes this app takes`)
    expect(r.copy!.day).toBe('2026-07-20')
  })
})

describe('in the job’s list of sources', () => {
  it('is the heat feed, job only, dated by the run', () => {
    expect(source).toBe(heatSource as FeedSource<unknown, unknown>)
    expect(source.id).toBe('heat')
    expect(source.phoneFetch).toBe(false)
    expect(source.keyEnv).toBeUndefined()
  })
})
