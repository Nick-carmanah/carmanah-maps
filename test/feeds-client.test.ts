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

/** A refresh, and the earlier days that follow it: what these tests look at afterwards. */
async function refreshAll<D>(...args: Parameters<typeof refreshFeed<D>>) {
  const r = await refreshFeed(...args)
  await r.earlierDays
  return r
}

describe('from the bucket first', () => {
  it('takes the newest day, checked against the index, and fills the days the phone missed', async () => {
    const b = await jobBucket([18, 19, 20, 21, 22], fakeFires(20, { perimeters: 5 }))
    const r = await refreshAll(firesSource, deps(b, noon(22) + 600_000))
    expect(r.status).toBe('updated')
    expect(r.copy).toMatchObject({ from: 'bucket', day: '2026-12-22', fetchedAt: noon(22) })
    expect((await r.earlierDays).sort()).toEqual(['2026-12-18', '2026-12-19', '2026-12-20', '2026-12-21'])
    const days = await readFeedDays(firesSource)
    expect(days.map((d) => d.day)).toEqual(['2026-12-22', '2026-12-21', '2026-12-20', '2026-12-19', '2026-12-18'])
    // Each day is that day's edge: the first fire's size, as it was then.
    expect(days.map((d) => d.data.features.find((f) => f.properties?.FIRE_NUMBER === 'K10000')?.properties?.FIRE_SIZE_HECTARES)).toEqual([122, 121, 120, 119, 118])
    expect(b.asked.some((u) => u.includes('arcgis'))).toBe(false)
  })

  it('an hour later with nothing new: one request for the index, nothing else', async () => {
    const b = await jobBucket([22], fakeFires(20, { perimeters: 5 }))
    await refreshAll(firesSource, deps(b, noon(22) + 600_000))
    b.asked.length = 0
    // The job checked again at 21:00 and found the same data.
    await buildFeed({ root: b.root, source: firesSource as FeedSource<unknown, unknown>, get: nodeGetJson({ fetchImpl: b.bcws.fetch as typeof fetch }), now: noon(22) + 3600_000 })
    const r = await refreshAll(firesSource, deps(b, noon(22) + 3600_000 + 120_000))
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
    const r = await refreshAll(firesSource, deps(b, noon(22) + 600_000))
    expect(r.copy?.from).toBe('direct')
    expect(JSON.stringify(r.copy)).not.toContain('Tampered')
  })
})

describe('straight from BC Wildfire Service', () => {
  it('with no bucket (the test website today)', async () => {
    const b = await jobBucket([], fakeFires(7, { perimeters: 2 }))
    const r = await refreshAll(firesSource, deps(b, noon(22), ''))
    expect(r).toMatchObject({ status: 'updated', copy: { from: 'direct', day: '2026-12-22', fetchedAt: noon(22), checkedAt: noon(22) } })
    expect(r.copy!.data.points.features).toHaveLength(7)
    expect((await readFeedDays(firesSource)).map((d) => d.day)).toEqual(['2026-12-22'])
  })

  it('when the bucket can’t be reached, or its last check is over 3 hours old (the job stopped)', async () => {
    const b = await jobBucket([22], fakeFires(7, { perimeters: 2 }))
    const stale = await refreshAll(firesSource, deps(b, noon(22) + 3.5 * 3600_000))
    expect(stale.copy?.from).toBe('direct')
    resetRefreshes()
    const fetch = async (url: string) => (url.startsWith(BASE) ? Promise.reject(netError('no-answer', 'x')) : b.fetch(url))
    const down = await refreshAll(firesSource, { base: BASE, fetch, now: () => noon(22) + 4 * 3600_000 })
    expect(down).toMatchObject({ status: 'updated', copy: { from: 'direct' } })
  })

  it('a copy that isn’t believable next to the phone’s isn’t taken; the phone’s stays, and the reason is plain', async () => {
    const fires = fakeFires(40, { perimeters: 8 })
    const b = await jobBucket([], fires)
    await refreshAll(firesSource, deps(b, noon(22), ''))
    b.bcws.state.trouble = 'gone'
    const r = await refreshAll(firesSource, deps(b, noon(22) + 3600_000, ''))
    expect(r.status).toBe('kept')
    expect(r.copy!.data.points.features).toHaveLength(40)
    expect(isRejected(r.problem) && r.problem.plain).toBe('BC Wildfire Service listed no fires, where it listed 40 1 h before')
    expect((await readFeed(firesSource))!.data.points.features).toHaveLength(40)
  })

  it('no signal at all: nothing changes, and the copy stays to be shown offline', async () => {
    const b = await jobBucket([22], fakeFires(7, { perimeters: 2 }))
    await refreshAll(firesSource, deps(b, noon(22) + 600_000))
    const before = await readFeed<FiresData>(firesSource)
    b.setDown(true)
    const r = await refreshAll(firesSource, deps(b, noon(23)))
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
    await refreshAll(firesSource, deps(b, noon(22) + 600_000))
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

/** A made-up source a phone can't fetch itself (its server sends no CORS headers): job only. */
const jobOnly: FeedSource<{ n: number }, { n: number }> = {
  id: 'test-job-only',
  name: 'test detections',
  publisher: 'Made-up Agency',
  credit: 'Made-up Agency',
  creditOf: (d) => `Made-up Agency (${d.n})`,
  phoneFetch: false,
  fetchDirect: async () => ({ n: 1 }),
  parse: (raw) => {
    const n = (raw as { n?: unknown })?.n
    if (typeof n !== 'number') throw new Error('no n')
    return { n }
  },
  implausible: () => null,
  history: (d) => d,
  parseHistory: (raw) => raw as { n: number },
  maxBytes: 10_000,
}

/** A bucket the job wrote for `src`, one run per entry: [day of the month, hour UTC, n]. */
async function bucketOf(src: FeedSource<{ n: number }, { n: number }>, runs: [number, number, number][]) {
  const root = mkdtempSync(join(tmpdir(), 'feeds-client-'))
  dirs.push(root)
  const asked: string[] = []
  const write = async (d: number, h: number, n: number) =>
    buildFeed({ root, source: { ...src, fetchDirect: async () => ({ n }) } as FeedSource<unknown, unknown>, get: nodeGetJson(), now: Date.parse(`2026-12-${d}T${String(h).padStart(2, '0')}:30:00Z`), force: true })
  for (const [d, h, n] of runs) await write(d, h, n)
  const fetch = async (url: string) => {
    asked.push(url)
    if (!url.startsWith(BASE)) throw new Error(`asked the publisher: ${url}`)
    try {
      return new Response(readFileSync(join(root, new URL(url).pathname)))
    } catch {
      return new Response('NoSuchKey', { status: 404 })
    }
  }
  return { asked, fetch, write }
}

describe('a source a phone can’t fetch itself (job only)', () => {
  it('with no bucket: not set up, nothing asked, no problem to report', async () => {
    let asked = 0
    const r = await refreshAll(jobOnly, { base: '', fetch: async () => (asked++, new Response('')), now: () => noon(22) })
    expect(r).toMatchObject({ status: 'not-set-up', copy: null })
    expect(await r.earlierDays).toEqual([])
    expect(asked).toBe(0)
  })

  it('with a bucket: from the bucket only, never from the publisher, even when the bucket is down', async () => {
    const b = await bucketOf(jobOnly, [[22, 19, 5]])
    const r = await refreshAll(jobOnly, { base: BASE, fetch: b.fetch, now: () => noon(22) })
    expect(r).toMatchObject({ status: 'updated', copy: { from: 'bucket', data: { n: 5 }, credit: 'Made-up Agency (5)' } })
    resetRefreshes()
    const down = await refreshAll(jobOnly, { base: BASE, fetch: async () => Promise.reject(netError('offline', 'x')), now: () => noon(22) + 600_000 })
    expect(down.status).toBe('kept')
    expect(down.copy?.data).toEqual({ n: 5 })
    expect(b.asked.every((u) => u.startsWith(BASE))).toBe(true)
  })

  it('a phone’s own way, from another publisher, is used instead of the job’s', async () => {
    const own = { ...jobOnly, phoneFetch: async () => ({ n: 42 }), fetchDirect: async () => Promise.reject(new Error('the job’s publisher')) }
    const r = await refreshAll(own, { base: '', fetch: async () => new Response(''), now: () => noon(22) })
    expect(r).toMatchObject({ status: 'updated', copy: { from: 'direct', data: { n: 42 }, credit: 'Made-up Agency (42)' } })
  })
})

describe('a kept day that changed in the bucket', () => {
  it('is fetched again by its sha256; days that didn’t change aren’t', async () => {
    // Dec 20 and 21 written; the phone refreshes at noon on the 21st.
    const b = await bucketOf(jobOnly, [[20, 22, 1], [21, 19, 2]])
    await refreshAll(jobOnly, { base: BASE, fetch: b.fetch, now: () => noon(21) })
    expect((await readFeedDays(jobOnly)).map((d) => [d.day, d.data.n])).toEqual([['2026-12-21', 2], ['2026-12-20', 1]])
    // The 21st's afternoon (n=3), then the 22nd.
    await b.write(21, 23, 3)
    await b.write(22, 19, 4)
    b.asked.length = 0
    resetRefreshes()
    const r = await refreshAll(jobOnly, { base: BASE, fetch: b.fetch, now: () => noon(22) })
    expect(await r.earlierDays).toEqual(['2026-12-21'])
    expect(b.asked.map((u) => new URL(u).pathname)).toEqual(['/feeds/test-job-only/index.json', '/feeds/test-job-only/2026-12-22.json', '/feeds/test-job-only/2026-12-21.json'])
    expect((await readFeedDays(jobOnly)).map((d) => [d.day, d.data.n])).toEqual([['2026-12-22', 4], ['2026-12-21', 3], ['2026-12-20', 1]])
    // Again, with nothing changed: only the index.
    b.asked.length = 0
    resetRefreshes()
    const again = await refreshAll(jobOnly, { base: BASE, fetch: b.fetch, now: () => noon(22) + 600_000 })
    expect(await again.earlierDays).toEqual([])
    expect(b.asked.map((u) => new URL(u).pathname)).toEqual(['/feeds/test-job-only/index.json'])
  })
})

describe('two size limits: an answer the job reads, and a day file', () => {
  /** A made-up source a phone may fetch itself: the job may read 50 kB from its publisher; a day file is at most 1 kB. */
  const big: FeedSource<{ n: number }, { n: number }> = { ...jobOnly, id: 'test-two-limits', phoneFetch: undefined, maxBytes: 1000, maxFetchBytes: 50_000, fetchDirect: async (get) => ({ n: (await get.text('https://publisher.example.test/big.csv', 'the file')).length }) }
  const publisher = (size: number) => async () => new Response('x'.repeat(size))

  it('a phone fetching the source itself reads at most the day-file limit, never the job’s', async () => {
    const ok = await refreshAll(big, { base: '', fetch: publisher(900), now: () => noon(22) })
    expect(ok).toMatchObject({ status: 'updated', copy: { data: { n: 900 } } })
    resetRefreshes()
    const tooBig = await refreshAll(big, { base: '', fetch: publisher(5000), now: () => noon(22) + 600_000 })
    expect(tooBig.status).toBe('kept')
    expect(isRejected(tooBig.problem) && tooBig.problem.message).toBe('the file is over the 1000 bytes this app takes')
  })

  it('the folder cap follows the day-file limit; a source with only maxBytes is as before', async () => {
    const { folderCap } = await import('../scripts/feeds/build')
    expect(folderCap(big as FeedSource<unknown, unknown>)).toBe(6000)
    expect(folderCap(firesSource as FeedSource<unknown, unknown>)).toBe(6 * firesSource.maxBytes)
    expect(firesSource.maxFetchBytes).toBeUndefined()
  })

  it('counted in bytes as they arrive, not characters: a mostly non-ASCII answer with no declared size', async () => {
    const res = () => new Response(new Blob(['é'.repeat(700)]).stream())
    expect(res().headers.get('content-length')).toBeNull()
    const r = await refreshAll(big, { base: '', fetch: async () => res(), now: () => noon(22) })
    // 700 characters, 1,400 bytes: over the 1,000.
    expect(isRejected(r.problem) && r.problem.message).toBe('the file is over the 1000 bytes this app takes')
  })
})

describe('today’s fires first; earlier days after, unable to hold them up', () => {
  it('the copy is back while earlier days are still on their way, even if they never come', async () => {
    const b = await jobBucket([18, 19, 20, 21, 22], fakeFires(20, { perimeters: 5 }))
    // Every earlier day's file hangs; the index and today's answer.
    const fetch = (url: string) => (/2026-12-(18|19|20|21)\.json/.test(url) ? new Promise<Response>(() => {}) : b.fetch(url))
    const r = await Promise.race([refreshFeed(firesSource, { base: BASE, fetch, now: () => noon(22) + 600_000 }), new Promise<'stuck'>((ok) => setTimeout(() => ok('stuck'), 500))])
    expect(r).not.toBe('stuck')
    expect((r as Awaited<ReturnType<typeof refreshFeed>>).status).toBe('updated')
    expect((await readFeed(firesSource))!.day).toBe('2026-12-22')
  })

  it('earlier days that fail don’t fail the refresh', async () => {
    const b = await jobBucket([20, 21, 22], fakeFires(20, { perimeters: 5 }))
    const fetch = (url: string) => (/2026-12-(20|21)\.json/.test(url) ? Promise.reject(netError('no-answer', 'x')) : b.fetch(url))
    const r = await refreshFeed(firesSource, { base: BASE, fetch, now: () => noon(22) + 600_000 })
    expect(r.status).toBe('updated')
    expect(await r.earlierDays).toEqual([])
  })
})

describe('a phone that won’t keep them (full, private browsing)', () => {
  const WRITES = ['put', 'add'] as const
  const originals = Object.fromEntries(WRITES.map((m) => [m, IDBObjectStore.prototype[m]]))
  const phoneFull = (full: boolean) => {
    for (const m of WRITES) {
      ;(IDBObjectStore.prototype as unknown as Record<string, unknown>)[m] = full
        ? () => {
            throw new DOMException('The current transaction exceeded its quota limitations.', 'QuotaExceededError')
          }
        : originals[m]
    }
  }
  afterEach(() => phoneFull(false))

  it('the fires just fetched are still shown, and the result says they weren’t saved', async () => {
    const b = await jobBucket([22], fakeFires(9, { perimeters: 2 }))
    phoneFull(true)
    const r = await refreshFeed(firesSource, deps(b, noon(22) + 600_000))
    expect(r.status).toBe('updated')
    expect(r.copy!.data.points.features).toHaveLength(9)
    expect((r.notSaved as DOMException).name).toBe('QuotaExceededError')
    phoneFull(false)
    expect(await readFeed(firesSource)).toBeNull()
  })

  it('the copy an older version kept is shown even when it can’t be moved, and stays where it was', async () => {
    const { legacyLiveFires } = await import('../src/lib/livefires')
    const { getSharedCache, setSharedCache } = await import('../src/lib/storage/shared-db')
    await setSharedCache('livefires', { fetchedAt: noon(20), points: { type: 'FeatureCollection', features: [] }, perimeters: { type: 'FeatureCollection', features: [] } })
    phoneFull(true)
    const copy = await legacyLiveFires()
    phoneFull(false)
    expect(copy).toMatchObject({ feed: 'fires', fetchedAt: noon(20) })
    expect(await getSharedCache('livefires')).toMatchObject({ fetchedAt: noon(20) })
  })
})

describe('with Live fires off: our copy only, never BC Wildfire Service by itself', () => {
  it('no copy set up: nothing fetched; our copy down: kept, and BC Wildfire Service not asked', async () => {
    const asked: string[] = []
    const r = await refreshFeed(firesSource, { base: '', direct: false, fetch: async (u) => (asked.push(u), new Response('')), now: () => noon(22) })
    expect(r.status).toBe('not-set-up')
    const down = await refreshFeed(firesSource, { base: BASE, direct: false, fetch: async (u) => (asked.push(u), Promise.reject(netError('offline', 'x'))), now: () => noon(22) })
    expect(down.status).toBe('kept')
    expect(asked).toEqual([`${BASE}feeds/fires/index.json`])
  })
})

describe('"Check now" during an automatic check', () => {
  it('runs after it, and may ask BC Wildfire Service, which the automatic one (layer off) may not', async () => {
    const asked: string[] = []
    let release!: () => void
    const held = new Promise<void>((ok) => (release = ok))
    const bcws = fakeBcws(fakeFires(4))
    const fetch = async (url: string) => {
      asked.push(url)
      if (url.startsWith(BASE)) {
        await held
        return Promise.reject(netError('no-answer', 'x'))
      }
      return bcws.fetch(url)
    }
    const auto = refreshFeed(firesSource, { base: BASE, direct: false, fetch, now: () => noon(22) })
    const check = refreshFeed(firesSource, { base: BASE, direct: true, fetch, now: () => noon(22) })
    release()
    expect((await auto).status).toBe('kept')
    const r = await check
    expect(r.status).toBe('updated')
    expect(r.copy!.from).toBe('direct')
    expect(asked.some((u) => u.includes('arcgis'))).toBe(true)
  })
})

describe('a copy is replaced only by one checked later', () => {
  const job = (b: Awaited<ReturnType<typeof jobBucket>>, at: number) =>
    buildFeed({ root: b.root, source: firesSource as FeedSource<unknown, unknown>, get: nodeGetJson({ fetchImpl: b.bcws.fetch as typeof fetch }), now: at })

  it('an index checked earlier than the phone’s copy (an old run again, a cache’s edge) never replaces it, whatever the copy came from', async () => {
    const fires = fakeFires(20, { perimeters: 5 })
    const b = await jobBucket([], fires)
    await job(b, noon(22))
    const files = ['feeds/fires/index.json', 'feeds/fires/2026-12-22.json']
    const before = files.map((f) => readFileSync(join(b.root, f)))
    // An hour on, the fire has grown; the phone takes that copy from the site.
    fires[0].ha = 555
    await job(b, noon(22) + 3600_000)
    const mine = await refreshAll(firesSource, deps(b, noon(22) + 3600_000 + 120_000))
    expect(mine.copy).toMatchObject({ from: 'bucket', checkedAt: noon(22) + 3600_000 })
    // Then the site serves the noon copy again.
    files.forEach((f, i) => writeFileSync(join(b.root, f), before[i]))
    resetRefreshes()
    b.asked.length = 0
    const r = await refreshAll(firesSource, deps(b, noon(22) + 3600_000 + 600_000))
    expect(r.status).toBe('current')
    expect(r.copy!.sha256).toBe(mine.copy!.sha256)
    expect((await readFeed(firesSource))!.sha256).toBe(mine.copy!.sha256)
    expect(b.asked).toEqual([`${BASE}feeds/fires/index.json`])
  })

  it('a copy stamped while the phone’s clock was a day fast doesn’t hold off newer copies once the clock is right', async () => {
    const fires = fakeFires(20, { perimeters: 5 })
    const b = await jobBucket([22], fires)
    // A day fast: our copy looks a day old, so the phone asks BC Wildfire Service itself and stamps the copy a day ahead.
    const fast = await refreshAll(firesSource, deps(b, noon(23) + 3600_000))
    expect(fast.copy).toMatchObject({ from: 'direct', checkedAt: noon(23) + 3600_000 })
    // The clock put right; the job has run again since, with the fire grown.
    fires[0].ha = 555
    await job(b, noon(22) + 3600_000)
    resetRefreshes()
    const r = await refreshAll(firesSource, deps(b, noon(22) + 3600_000 + 120_000))
    expect(r).toMatchObject({ status: 'updated', copy: { from: 'bucket', checkedAt: noon(22) + 3600_000 } })
    expect((await readFeed(firesSource))!.checkedAt).toBe(noon(22) + 3600_000)
  })
})
