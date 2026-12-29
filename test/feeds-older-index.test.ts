/**
 * An index older than the copy on the phone changes nothing on the phone
 * (src/lib/feeds/client.ts; docs/daily-fire-data.md §1): not the copy
 * shown, and not the earlier days. Such an index comes from a cache's edge
 * or a site serving an older run again, with the day files of its time.
 * And which index is older is told by the job's own clock where it can be:
 * a phone whose clock is slow stamps the copies it fetches itself too
 * early, so its own time can't say. The bucket is a folder the real job
 * wrote (scripts/feeds/build.ts); BC Wildfire Service is
 * test/helpers/fake-bcws.ts. Made-up fires.
 */
import 'fake-indexeddb/auto'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildFeed } from '../scripts/feeds/build'
import { nodeGetJson } from '../scripts/feeds/get'
import { readFeed, readFeedDay, refreshFeed, resetRefreshes } from '../src/lib/feeds/client'
import { firesSource } from '../src/lib/feeds/fires'
import type { FeedSource } from '../src/lib/feeds/source'
import { FEEDS_DB } from '../src/lib/feeds/store'
import { netError } from '../src/lib/net'
import { fakeBcws, fakeFires } from './helpers/fake-bcws'

const BASE = 'https://tiles.example.test/'
const at = (iso: string) => Date.parse(iso)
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

/** The bucket as the job leaves it, and what a cache in front of it serves: `serving` is the folder read from ('down': no answer). */
function bucket() {
  const root = mkdtempSync(join(tmpdir(), 'feeds-older-'))
  dirs.push(root)
  const fires = fakeFires(20, { perimeters: 5 })
  const bcws = fakeBcws(fires)
  const job = (now: number, ha: number) => {
    fires[0].ha = ha
    return buildFeed({ root, source: firesSource as FeedSource<unknown, unknown>, get: nodeGetJson({ fetchImpl: bcws.fetch as typeof fetch }), now })
  }
  /** The folder as it is now, kept: what a cache's edge goes on serving. */
  const snapshot = () => {
    const copy = mkdtempSync(join(tmpdir(), 'feeds-older-copy-'))
    dirs.push(copy)
    cpSync(root, copy, { recursive: true })
    return copy
  }
  const net: { serving: string | 'down' } = { serving: root }
  const bucketFetch = async (url: string) => {
    if (!url.startsWith(BASE)) return bcws.fetch(url)
    if (net.serving === 'down') throw netError('offline', 'offline')
    try {
      return new Response(readFileSync(join(net.serving, new URL(url).pathname)))
    } catch {
      return new Response('NoSuchKey', { status: 404 })
    }
  }
  return { root, fires, job, snapshot, net, fetch: bucketFetch }
}

type Features = { features: { properties?: Record<string, unknown> | null }[] }
/** The first fire's size on its perimeter: in an earlier day (its perimeters), or in the copy shown. */
const firstFireHa = (data: Features | { perimeters: Features }) =>
  ('perimeters' in data ? data.perimeters : data).features.find((f) => f.properties?.FIRE_NUMBER === 'K10000')?.properties?.FIRE_SIZE_HECTARES

describe('an index older than the phone’s copy changes nothing on the phone', () => {
  it('a cache serving an earlier run again: the earlier day the phone has, as the day ended, isn’t put back as it was an hour before', async () => {
    const b = bucket()
    // Late on Dec 21 (its feed day runs to 07:00 UTC on the 22nd): the fire at 140 ha.
    await b.job(at('2026-12-22T05:17:00Z'), 140)
    const earlier = b.snapshot()
    // Dec 21's last hour: 150 ha. Then Dec 22's first run.
    await b.job(at('2026-12-22T06:17:00Z'), 150)
    await b.job(at('2026-12-22T07:17:00Z'), 160)
    const r = await refreshFeed(firesSource, { base: BASE, fetch: b.fetch, now: () => at('2026-12-22T07:20:00Z') })
    await r.earlierDays
    expect(firstFireHa((await readFeedDay(firesSource, '2026-12-21'))!.data)).toBe(150)
    // A cache's edge serves the 05:17 run (under three hours old): its index, and its Dec 21 file.
    b.net.serving = earlier
    resetRefreshes()
    const again = await refreshFeed(firesSource, { base: BASE, fetch: b.fetch, now: () => at('2026-12-22T07:30:00Z') })
    expect(again.status).toBe('current')
    expect(await again.earlierDays).toEqual([])
    expect(firstFireHa((await readFeedDay(firesSource, '2026-12-21'))!.data)).toBe(150)
    expect(firstFireHa((await readFeed(firesSource))!.data)).toBe(160)
  })

  it('a phone whose clock is 5 hours slow keeps the copy it fetched itself when an index it had already read is served again', async () => {
    const b = bucket()
    const SLOW = 5 * 3600_000
    await b.job(at('2026-12-22T20:00:00Z'), 121)
    const run = b.snapshot()
    // Read from the bucket ten minutes after the job's run, by the phone's slow clock.
    await (await refreshFeed(firesSource, { base: BASE, fetch: b.fetch, now: () => at('2026-12-22T20:10:00Z') - SLOW })).earlierDays
    // The fire grows; the bucket can't be reached; the phone asks BC Wildfire Service itself.
    b.fires[0].ha = 180
    b.net.serving = 'down'
    resetRefreshes()
    const direct = await refreshFeed(firesSource, { base: BASE, fetch: b.fetch, now: () => at('2026-12-22T21:00:00Z') - SLOW })
    await direct.earlierDays
    expect(direct.copy).toMatchObject({ from: 'direct' })
    // Back, from a cache still serving the run the phone read before it asked BC Wildfire Service.
    b.net.serving = run
    resetRefreshes()
    const again = await refreshFeed(firesSource, { base: BASE, fetch: b.fetch, now: () => at('2026-12-22T21:10:00Z') - SLOW })
    await again.earlierDays
    expect(again.status).toBe('current')
    expect(firstFireHa((await readFeed(firesSource))!.data)).toBe(180)
    expect(firstFireHa((await readFeedDay(firesSource, '2026-12-22'))!.data)).toBe(180)
  })
})

describe('an older index still gives what the phone hasn’t got', () => {
  it('a phone that fetched its fires itself, then reads an index checked a little before: the earlier day it doesn’t hold at all is taken', async () => {
    const b = bucket()
    await b.job(at('2026-12-21T20:00:00Z'), 121)
    await b.job(at('2026-12-22T20:00:00Z'), 160)
    // The bucket can't be reached: the phone asks BC Wildfire Service itself, and has today's fires only.
    b.net.serving = 'down'
    const direct = await refreshFeed(firesSource, { base: BASE, fetch: b.fetch, now: () => at('2026-12-22T20:30:00Z') })
    await direct.earlierDays
    expect(direct.copy?.from).toBe('direct')
    expect(await readFeedDay(firesSource, '2026-12-21')).toBeNull()
    // Back: the job's last index, checked before the phone's own copy.
    b.net.serving = b.root
    resetRefreshes()
    const again = await refreshFeed(firesSource, { base: BASE, fetch: b.fetch, now: () => at('2026-12-22T20:40:00Z') })
    expect(again.status).toBe('current')
    expect(await again.earlierDays).toEqual(['2026-12-21'])
    expect(firstFireHa((await readFeedDay(firesSource, '2026-12-21'))!.data)).toBe(121)
    expect((await readFeed(firesSource))!.from).toBe('direct')
  })
})

describe('a job clock far ahead doesn’t hold phones off', () => {
  it('an index stamped three days ahead (a wrong clock on the job’s machine) isn’t kept as the newest seen: the next run’s copy is taken', async () => {
    const b = bucket()
    await b.job(at('2026-12-22T20:00:00Z'), 121)
    const indexPath = join(b.root, 'feeds/fires/index.json')
    writeFileSync(indexPath, readFileSync(indexPath, 'utf8').replace(/"checkedAt": "[^"]+"/, '"checkedAt": "2026-12-25T20:00:00Z"'))
    await (await refreshFeed(firesSource, { base: BASE, fetch: b.fetch, now: () => at('2026-12-22T20:10:00Z') })).earlierDays
    expect(firstFireHa((await readFeed(firesSource))!.data)).toBe(121)
    // The clock right again: the next run, the fire grown.
    await b.job(at('2026-12-22T21:00:00Z'), 180)
    resetRefreshes()
    const next = await refreshFeed(firesSource, { base: BASE, fetch: b.fetch, now: () => at('2026-12-22T21:10:00Z') })
    await next.earlierDays
    expect(next.status).toBe('updated')
    expect(firstFireHa((await readFeed(firesSource))!.data)).toBe(180)
  })
})
