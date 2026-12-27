// @vitest-environment jsdom
/**
 * The Heat detections switch (src/hooks/useHeatDetections.ts on useFeed):
 * with the layer off, the copy on the phone (up to a few MB) isn't read and
 * nothing is fetched; switched on, it is read once and refreshed if it is
 * old; ↻ works either way; a refresh that fails says so when asked for, and
 * quietly otherwise. The feed's store and refresh are stood in for; the
 * clock is faked. The real store and job: test/heat-daily-feed.test.ts.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RefreshResult } from '../src/lib/feeds/client'
import type { StoredCopy } from '../src/lib/feeds/store'
import type { HeatFileJson } from '../src/lib/heat/format'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const fake = vi.hoisted(() => ({
  saved: null as StoredCopy | null,
  fail: null as unknown,
  reads: 0,
  dayReads: 0,
  refreshes: [] as (boolean | undefined)[],
}))

vi.mock('../src/lib/feeds/client', async (original) => ({
  ...(await original<typeof import('../src/lib/feeds/client')>()),
  // A bucket is set up (the test site's own copy, say): without one the layer isn't offered.
  FEEDS_URL: 'https://tiles.example.test/',
  feedAvailable: () => true,
  readFeed: async () => {
    fake.reads++
    return fake.saved
  },
  feedDayList: async () => (fake.saved ? [fake.saved.day, '2026-07-19'] : []),
  readFeedDay: async () => {
    fake.dayReads++
    return null
  },
  refreshFeed: async (_source: unknown, deps?: { direct?: boolean }): Promise<RefreshResult<unknown>> => {
    fake.refreshes.push(deps?.direct)
    if (fake.fail) return { status: 'kept', copy: fake.saved, problem: fake.fail, earlierDays: Promise.resolve([]) }
    fake.saved = { ...fake.saved!, checkedAt: Date.now() }
    return { status: 'current', copy: fake.saved, earlierDays: Promise.resolve([]) }
  },
}))

const { useHeatDetections } = await import('../src/hooks/useHeatDetections')
const { heatFeedData } = await import('../src/lib/heat/feed')
const { netError } = await import('../src/lib/net')

const H = 3600_000
const NOW = Date.parse('2026-07-20T19:00:00Z')
const CSV = [
  'latitude,longitude,bright_ti4,scan,track,acq_date,acq_time,satellite,confidence,version,bright_ti5,frp,daynight',
  '50.50001,-121.50001,340.1,0.41,0.45,2026-07-20,1648,N20,high,2.0NRT,290.2,57.6,D',
].join('\n')
const copy = (checkedAt: number): StoredCopy<HeatFileJson> => {
  const { data } = heatFeedData([CSV], checkedAt)
  return { feed: 'heat', day: '2026-07-20', fetchedAt: checkedAt, checkedAt, from: 'bucket', sha256: 'a'.repeat(64), credit: '', data }
}

let root: Root
let online = true
let state!: ReturnType<typeof useHeatDetections>
const said: { message: string; error?: boolean }[] = []

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  fake.saved = copy(NOW - 2 * H)
  fake.fail = null
  fake.reads = 0
  fake.dayReads = 0
  fake.refreshes = []
  said.length = 0
  online = true
  localStorage.clear()
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
})
afterEach(async () => {
  await act(async () => root?.unmount())
  vi.useRealTimers()
})

async function mount() {
  function Harness() {
    state = useHeatDetections((message, error) => void said.push({ message, error }))
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Harness)))
  await act(async () => {})
}
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))

describe('the Heat detections switch', () => {
  it('off: the copy on the phone isn’t read and nothing is fetched, all day', async () => {
    await mount()
    await act(async () => void window.dispatchEvent(new Event('online')))
    await act(async () => void (await vi.advanceTimersByTimeAsync(24 * H)))
    expect(fake.reads).toBe(0)
    expect(fake.refreshes).toHaveLength(0)
    expect(state.set).toBeNull()
    expect(state.shown).toBeNull()
  })

  it('switched on: read once, and refreshed because it is 2 hours old; off and on again, not read again', async () => {
    await mount()
    await act(async () => state.toggle())
    await settle()
    expect(fake.reads).toBe(1)
    expect(fake.refreshes).toHaveLength(1)
    expect(state.shown!.detections).toHaveLength(1)
    // "Updated" as of the refresh's check.
    expect(state.set!.checkedAt).toBe(NOW)
    await act(async () => state.toggle())
    expect(state.shown).toBeNull()
    await act(async () => state.toggle())
    await settle()
    expect(fake.reads).toBe(1)
    expect(state.shown!.detections).toHaveLength(1)
    expect(localStorage.getItem('carmanah-heat-enabled')).toBe('1')
  })

  it('on at start (left on last time): read and, if old, refreshed; a fresh copy isn’t fetched again', async () => {
    localStorage.setItem('carmanah-heat-enabled', '1')
    fake.saved = copy(NOW - 5 * 60_000)
    await mount()
    await settle()
    expect(fake.reads).toBe(1)
    expect(fake.refreshes).toHaveLength(0)
    expect(state.shown!.detections).toHaveLength(1)
    // On the hour while open.
    await act(async () => void (await vi.advanceTimersByTimeAsync(H)))
    expect(fake.refreshes).toHaveLength(1)
  })

  it('an hourly check that finds nothing new: "updated" moves, but the map keeps the same set (no redraw, an open detection stays open) and the days aren’t read again', async () => {
    localStorage.setItem('carmanah-heat-enabled', '1')
    fake.saved = copy(NOW - 5 * 60_000)
    await mount()
    await settle()
    const shown = state.shown
    const dayReads = fake.dayReads
    expect(dayReads).toBe(1)
    await act(async () => void (await vi.advanceTimersByTimeAsync(3 * H)))
    expect(fake.refreshes).toHaveLength(3)
    expect(state.shown).toBe(shown)
    expect(state.set!.checkedAt).toBe(fake.saved!.checkedAt)
    expect(state.set!.checkedAt).toBeGreaterThan(NOW + 2 * H)
    expect(fake.dayReads).toBe(dayReads)
  })

  it('↻ with the layer off still fetches, and says when it can’t; the hourly checks don’t say', async () => {
    await mount()
    fake.fail = netError('no-answer', 'x')
    await act(async () => state.refresh())
    expect(fake.refreshes).toHaveLength(1)
    expect(said).toEqual([{ message: expect.stringMatching(/^Couldn't update heat detections: the signal is too weak/), error: true }])
    said.length = 0
    // Switched on at once, it doesn't ask again (it just did); 20 minutes later it does, and says so.
    await act(async () => void (await vi.advanceTimersByTimeAsync(20 * 60_000)))
    await act(async () => state.toggle())
    await settle()
    expect(fake.refreshes).toHaveLength(2)
    expect(said).toHaveLength(1)
    said.length = 0
    await act(async () => void (await vi.advanceTimersByTimeAsync(3 * H)))
    expect(fake.refreshes.length).toBeGreaterThan(2)
    expect(said).toEqual([])
  })

  it('switched on with no signal and nothing on the phone: says so', async () => {
    fake.saved = null
    online = false
    await mount()
    await act(async () => state.toggle())
    await settle()
    expect(fake.refreshes).toHaveLength(0)
    expect(said).toEqual([{ message: expect.stringMatching(/^Couldn't load heat detections: there is no signal\. None are saved on this phone yet/), error: true }])
  })
})
