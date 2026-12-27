// @vitest-environment jsdom
/**
 * Newer fires on the map are never swapped for an older saved copy in the
 * same session (src/hooks/useFeed.ts, src/lib/feeds/client.ts): a save the
 * phone refused leaves the fires just fetched on screen; a refresh that then
 * fails for lack of signal keeps them, with their own age. And the copy on
 * screen is the one checked last: a refresh that answers shows what it
 * answered, with its own check time, even when the data in it was first
 * fetched earlier than the copy it replaces. The real refresh and store,
 * IndexedDB in memory; the bucket is a folder the real job wrote
 * (scripts/feeds/build.ts); BC Wildfire Service is
 * test/helpers/fake-bcws.ts. Made-up fires.
 */
import 'fake-indexeddb/auto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { buildFeed } from '../scripts/feeds/build'
import { nodeGetJson } from '../scripts/feeds/get'
import { fakeBcws, fakeFires } from './helpers/fake-bcws'
import type { FeedState } from '../src/hooks/useFeed'
import type { FiresData } from '../src/lib/feeds/fires'
import type { FeedSource } from '../src/lib/feeds/source'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const WRITES = ['put', 'add'] as const
const originals = Object.fromEntries(WRITES.map((m) => [m, IDBObjectStore.prototype[m]]))
function phoneFull(full: boolean) {
  for (const m of WRITES) {
    ;(IDBObjectStore.prototype as unknown as Record<string, unknown>)[m] = full
      ? () => {
          throw new DOMException('The current transaction exceeded its quota limitations.', 'QuotaExceededError')
        }
      : originals[m]
  }
}
const dirs: string[] = []
beforeEach(async () => {
  const { resetRefreshes } = await import('../src/lib/feeds/client')
  const { FEEDS_DB } = await import('../src/lib/feeds/store')
  resetRefreshes()
  await new Promise<void>((ok) => {
    const req = indexedDB.deleteDatabase(FEEDS_DB)
    req.onsuccess = req.onerror = req.onblocked = () => ok()
  })
})
afterEach(() => {
  phoneFull(false)
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('the newer fires stay on the map', () => {
  it('saved 3 fires; then 5 fetched but not saved; then no signal: the 5 stay, with their age', async () => {
    const { useFeed } = await import('../src/hooks/useFeed')
    const { firesSource } = await import('../src/lib/feeds/fires')
    const { netError } = await import('../src/lib/net')
    const fires = fakeFires(3)
    const bcws = fakeBcws(fires)
    let offline = false
    const fetch = async (url: string) => (offline ? Promise.reject(netError('offline', 'offline')) : bcws.fetch(url))
    let state!: FeedState<FiresData>
    function Harness() {
      state = useFeed(firesSource, { wanted: false, deps: { base: '', fetch } })
      return null
    }
    const root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Harness)))
    await act(async () => void (await state.refresh('manual')))
    expect(state.copy!.data.points.features).toHaveLength(3)

    bcws.state.fires = fakeFires(5)
    phoneFull(true)
    await act(async () => void (await state.refresh('manual')))
    phoneFull(false)
    expect(state.notSaved).toBe(true)
    const newer = state.copy!
    expect(newer.data.points.features).toHaveLength(5)

    offline = true
    await act(async () => void (await state.refresh('manual')))
    expect(state.problem).toBeTruthy()
    expect(state.copy!.data.points.features).toHaveLength(5)
    expect(state.copy!.fetchedAt).toBe(newer.fetchedAt)
    await act(async () => root.unmount())
  })
})

describe('the copy on screen is the one checked last', () => {
  const BASE = 'https://tiles.example.test/'
  const NOON = Date.parse('2026-12-22T20:00:00Z')
  const H = 3600_000

  it('fetched straight while our copy lagged; the job back with the same fires: our copy is shown, with its check time', async () => {
    const { useFeed } = await import('../src/hooks/useFeed')
    const { firesSource } = await import('../src/lib/feeds/fires')
    const root = mkdtempSync(join(tmpdir(), 'feeds-newer-'))
    dirs.push(root)
    const bcws = fakeBcws(fakeFires(7, { perimeters: 2 }))
    const job = (at: number) =>
      buildFeed({ root, source: firesSource as FeedSource<unknown, unknown>, get: nodeGetJson({ fetchImpl: bcws.fetch as typeof fetch }), now: at })
    const asked: string[] = []
    const answer = async (url: string) => {
      asked.push(url)
      if (!url.startsWith(BASE)) return bcws.fetch(url)
      try {
        return new Response(readFileSync(join(root, new URL(url).pathname)))
      } catch {
        return new Response('NoSuchKey', { status: 404 })
      }
    }
    let clock = NOON
    let state!: FeedState<FiresData>
    function Harness() {
      state = useFeed(firesSource, { wanted: false, deps: { base: BASE, fetch: answer, now: () => clock } })
      return null
    }
    const el = createRoot(document.createElement('div'))
    await act(async () => el.render(createElement(Harness)))

    // The job ran at noon, then stopped. At 15:30 our copy is too old: the phone asks BC Wildfire Service itself.
    await job(NOON)
    clock = NOON + 3.5 * H
    await act(async () => void (await state.refresh('manual')))
    expect(state.copy).toMatchObject({ from: 'direct', fetchedAt: NOON + 3.5 * H, checkedAt: NOON + 3.5 * H })

    // The job is back at 16:00 and finds the same fires: its file stays as fetched at noon, checked at 16:00.
    await job(NOON + 4 * H)
    clock = NOON + 4 * H + 120_000
    await act(async () => void (await state.refresh('manual')))
    expect(state.problem).toBeNull()
    expect(state.copy).toMatchObject({ from: 'bucket', fetchedAt: NOON, checkedAt: NOON + 4 * H })

    // An hour on, nothing new: one request for the index; the copy on screen as it was, checked by the job's last run.
    await job(NOON + 5 * H)
    asked.length = 0
    clock = NOON + 5 * H + 120_000
    await act(async () => void (await state.refresh('manual')))
    expect(asked).toEqual([`${BASE}feeds/fires/index.json`])
    expect(state.copy).toMatchObject({ from: 'bucket', fetchedAt: NOON, checkedAt: NOON + 5 * H })
    await act(async () => el.unmount())
  })

  it('a refresh that fails shows the one with the later check of the two, data fetched at the same time', async () => {
    const { newerCopy } = await import('../src/lib/feeds/client')
    const a = { feed: 'fires', from: 'bucket' as const, day: '2026-12-22', fetchedAt: NOON, checkedAt: NOON + H, credit: '', data: 1 }
    const b = { ...a, checkedAt: NOON + 2 * H }
    expect(newerCopy(a, b)).toBe(b)
    expect(newerCopy(b, a)).toBe(b)
    // Data fetched later still wins, whatever the check times.
    const c = { ...a, fetchedAt: NOON + 30 * 60_000, checkedAt: NOON + 30 * 60_000 }
    expect(newerCopy(b, c)).toBe(c)
  })
})
