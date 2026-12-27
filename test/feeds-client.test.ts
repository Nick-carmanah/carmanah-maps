/**
 * The phone keeping a daily feed current (src/lib/feeds/client.ts): from the
 * bucket first, straight from BC Wildfire Service when there is no bucket,
 * it can't be reached, or the job has stopped; each day's file checked
 * against its sha256; days missed while out of signal filled in; days past
 * five dropped; and an unchanged hour costing one small request.
 *
 * The bucket is a folder the real job wrote (scripts/feeds/build.ts), read
 * through a stand-in fetch. BC Wildfire Service is test/helpers/fake-bcws.ts.
 */
import 'fake-indexeddb/auto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildFeed } from '../scripts/feeds/build'
import { nodeGetJson } from '../scripts/feeds/get'
import { isRejected, readFeed, readFeedDay, readFeedDays, refreshFeed, resetRefreshes, type RefreshDeps } from '../src/lib/feeds/client'
import { firesSource, type FiresData } from '../src/lib/feeds/fires'
import type { FeedSource } from '../src/lib/feeds/source'
import { FEEDS_DB, readDays, writeDay } from '../src/lib/feeds/store'
import { netError } from '../src/lib/net'
import { fakeBcws, fakeFires, type FakeFire } from './helpers/fake-bcws'

const BASE = 'https://tiles.example.test/'
const noon = (d: number) => Date.parse(`2026-12-${String(d).padStart(2, '0')}T20:00:00Z`)
const dirs: string[] = []

beforeEach(async () => {
  resetRefreshes()
  // The store lets go when asked (its `blocking`), so the next test opens a fresh one.
  await new Promise<void>((ok) => {
    const req = indexedDB.deleteDatabase(FEEDS_DB)
    req.onsuccess = req.onerror = req.onblocked = () => ok()
  })
})
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** The bucket: the job's folder, the days it ran, and what the phone asked of it. */
async function jobBucket(days: number[], fires: FakeFire[]) {
  const root = mkdtempSync(join(tmpdir(), 'feeds-client-'))
  dirs.push(root)
  const bcws = fakeBcws(fires)
  for (const d of days) {
    fires[0].ha = 100 + d // the first fire grows each day
    await buildFeed({ root, source: firesSource as FeedSource<unknown, unknown>, get: nodeGetJson({ fetchImpl: bcws.fetch as typeof fetch }), now: noon(d) })
  }
  const asked: string[] = []
  let down = false
  const bucketFetch = async (url: string) => {
    asked.push(url)
    if (down) throw netError('offline', 'offline')
    if (url.startsWith(BASE)) {
      try {
        return new Response(readFileSync(join(root, new URL(url).pathname)))
      } catch {
        return new Response('NoSuchKey', { status: 404 })
      }
    }
    return bcws.fetch(url)
  }
  return { root, bcws, asked, fetch: bucketFetch, setDown: (v: boolean) => (down = v) }
}

const deps = (b: { fetch: (u: string) => Promise<Response> }, now: number, base = BASE): RefreshDeps => ({ base, fetch: b.fetch, now: () => now })

describe('from the bucket first', () => {
  it('takes the newest day, checked against the index, and fills the days the phone missed', async () => {
    const b = await jobBucket([18, 19, 20, 21, 22], fakeFires(20, { perimeters: 5 }))
    const r = await refreshFeed(firesSource, deps(b, noon(22) + 600_000))
    expect(r.status).toBe('updated')
    expect(r.copy).toMatchObject({ from: 'bucket', day: '2026-12-22', fetchedAt: noon(22) })
    expect(r.filled.sort()).toEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'])
    const days = await readFeedDays(firesSource)
    expect(days.map((d) => d.day)).toEqual(['2026-12-22', '2026-12-21', '2026-12-20', '2026-12-19', '2026-12-18'])
    // Each day is that day's edge: the first fire's size, as it was then.
    expect(days.map((d) => d.data.features.find((f) => f.properties?.FIRE_NUMBER === 'K10000')?.properties?.FIRE_SIZE_HECTARES)).toEqual([122, 121, 120, 119, 118])
    expect(b.asked.some((u) => u.includes('arcgis'))).toBe(false)
  })

  it('an hour later with nothing new: one request for the index, nothing else', async () => {
    const b = await jobBucket([22], fakeFires(20, { perimeters: 5 }))
    await refreshFeed(firesSource, deps(b, noon(22) + 600_000))
    b.asked.length = 0
    // The job checked again at 21:00 and found the same data.
    await buildFeed({ root: b.root, source: firesSource as FeedSource<unknown, unknown>, get: nodeGetJson({ fetchImpl: b.bcws.fetch as typeof fetch }), now: noon(22) + 3600_000 })
    const r = await refreshFeed(firesSource, deps(b, noon(22) + 3600_000 + 120_000))
    expect(r.status).toBe('current')
    expect(b.asked).toEqual([`${BASE}feeds/fires/index.json`])
    // Its age is when the job last confirmed it, not when it was first fetched.
    expect(r.copy!.checkedAt).toBe(noon(22) + 3600_000)
    expect((await readFeed(firesSource))!.checkedAt).toBe(noon(22) + 3600_000)
  })

  it('a day file that doesn’t match its sha256 isn’t taken: BC Wildfire Service is asked instead', async () => {
    const b = await jobBucket([22], fakeFires(20, { perimeters: 5 }))
    const file = join(b.root, 'feeds/fires/2026-12-22.json')
    writeFileSync(file, readFileSync(file, 'utf8').replace('Madeup Creek 3', 'Tampered Name 3'))
    const r = await refreshFeed(firesSource, deps(b, noon(22) + 600_000))
    expect(r.copy?.from).toBe('direct')
    expect(JSON.stringify(r.copy)).not.toContain('Tampered')
  })
})

describe('straight from BC Wildfire Service', () => {
  it('with no bucket (the test website today)', async () => {
    const b = await jobBucket([], fakeFires(7, { perimeters: 2 }))
    const r = await refreshFeed(firesSource, deps(b, noon(22), ''))
    expect(r).toMatchObject({ status: 'updated', copy: { from: 'direct', day: '2026-12-22', fetchedAt: noon(22), checkedAt: noon(22) } })
    expect(r.copy!.data.points.features).toHaveLength(7)
    expect((await readFeedDays(firesSource)).map((d) => d.day)).toEqual(['2026-12-22'])
  })

  it('when the bucket can’t be reached, or its last check is over 3 hours old (the job stopped)', async () => {
    const b = await jobBucket([22], fakeFires(7, { perimeters: 2 }))
    const stale = await refreshFeed(firesSource, deps(b, noon(22) + 3.5 * 3600_000))
    expect(stale.copy?.from).toBe('direct')
    resetRefreshes()
    const fetch = async (url: string) => (url.startsWith(BASE) ? Promise.reject(netError('no-answer', 'x')) : b.fetch(url))
    const down = await refreshFeed(firesSource, { base: BASE, fetch, now: () => noon(22) + 4 * 3600_000 })
    expect(down).toMatchObject({ status: 'updated', copy: { from: 'direct' } })
  })

  it('a copy that isn’t believable next to the phone’s isn’t taken; the phone’s stays, and the reason is plain', async () => {
    const fires = fakeFires(40, { perimeters: 8 })
    const b = await jobBucket([], fires)
    await refreshFeed(firesSource, deps(b, noon(22), ''))
    b.bcws.state.trouble = 'gone'
    const r = await refreshFeed(firesSource, deps(b, noon(22) + 3600_000, ''))
    expect(r.status).toBe('kept')
    expect(r.copy!.data.points.features).toHaveLength(40)
    expect(isRejected(r.problem) && r.problem.plain).toBe('BC Wildfire Service listed no fires, where it listed 40 1 h before')
    expect((await readFeed(firesSource))!.data.points.features).toHaveLength(40)
  })

  it('no signal at all: nothing changes, and the copy stays to be shown offline', async () => {
    const b = await jobBucket([22], fakeFires(7, { perimeters: 2 }))
    await refreshFeed(firesSource, deps(b, noon(22) + 600_000))
    const before = await readFeed<FiresData>(firesSource)
    b.setDown(true)
    const r = await refreshFeed(firesSource, deps(b, noon(23)))
    expect(r.status).toBe('kept')
    expect((r.problem as { failure?: string }).failure).toBe('offline')
    expect(await readFeed(firesSource)).toEqual(before)
  })
})

describe('five days on the phone', () => {
  it('days past five go by themselves; another feed’s days, and everything outside this store, stay', async () => {
    const b = await jobBucket([22], fakeFires(7, { perimeters: 2 }))
    for (const day of ['2026-12-10', '2026-12-17', '2026-12-18', '2026-12-30']) await writeDay({ feed: 'fires', day, fetchedAt: 1, data: { type: 'FeatureCollection', features: [] } })
    await writeDay({ feed: 'heat', day: '2026-12-01', fetchedAt: 1, data: [] })
    await refreshFeed(firesSource, deps(b, noon(22) + 600_000))
    // Kept: 18–22 and the one dated after today (a phone whose clock was behind).
    expect((await readDays('fires')).map((d) => d.day)).toEqual(['2026-12-30', '2026-12-22', '2026-12-18'])
    expect((await readDays('heat')).map((d) => d.day)).toEqual(['2026-12-01'])
    expect(await readFeedDay(firesSource, '2026-12-10')).toBeNull()
  })

  it('a day the phone can’t read is left out, not shown wrongly', async () => {
    await writeDay({ feed: 'fires', day: '2026-12-21', fetchedAt: 1, data: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[200, 99], [1, 1], [2, 2], [200, 99]]] }, properties: { FIRE_NUMBER: 'K1' } }] } })
    await writeDay({ feed: 'fires', day: '2026-12-22', fetchedAt: 1, data: 'nonsense' })
    expect(await readFeedDays(firesSource)).toEqual([{ feed: 'fires', day: '2026-12-21', fetchedAt: 1, data: { type: 'FeatureCollection', features: [] } }])
  })
})
