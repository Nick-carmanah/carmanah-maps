// @vitest-environment jsdom
/**
 * When the fires refresh by themselves (src/hooks/useFeed.ts), with nobody
 * tapping ↻: at start, when signal comes back, when the app comes back to the
 * front, and on the hour while it stays open (every three hours with no
 * bucket); only while wanted; and a refresh that fails isn't retried in a
 * loop. The refresh itself is stood in for; the clock is faked.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RefreshResult } from '../src/lib/feeds/client'
import type { StoredCopy } from '../src/lib/feeds/store'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const fake = vi.hoisted(() => ({
  saved: null as StoredCopy | null,
  fail: false,
  calls: [] as number[],
  direct: [] as (boolean | undefined)[],
}))

vi.mock('../src/lib/feeds/client', async (original) => ({
  ...(await original<typeof import('../src/lib/feeds/client')>()),
  readFeed: async () => fake.saved,
  refreshFeed: async (_source: unknown, deps?: { direct?: boolean }): Promise<RefreshResult<unknown>> => {
    fake.calls.push(Date.now())
    fake.direct.push(deps?.direct)
    if (fake.fail) return { status: 'kept', copy: fake.saved, problem: new Error('offline'), earlierDays: Promise.resolve([]) }
    fake.saved = { feed: 'fires', day: '2026-12-26', fetchedAt: Date.now(), checkedAt: Date.now(), from: 'bucket', credit: '', data: {} }
    return { status: 'updated', copy: fake.saved, earlierDays: Promise.resolve([]) }
  },
}))

const { useFeed, START_STALE_MS } = await import('../src/hooks/useFeed')
const { firesSource } = await import('../src/lib/feeds/fires')

const HOUR = 3600_000
let root: Root
let online = true
let visibility: DocumentVisibilityState = 'visible'
const whys: string[] = []

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-26T16:00:00Z') })
  fake.saved = null
  fake.fail = false
  fake.calls = []
  fake.direct = []
  whys.length = 0
  online = true
  visibility = 'visible'
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
})
afterEach(async () => {
  await act(async () => root?.unmount())
  vi.useRealTimers()
})

/** The app, as far as the feed goes: wanted or not, with a bucket or without. */
async function mount(wanted: boolean, base = 'https://tiles.example.test/') {
  let wantedNow = wanted
  function Harness() {
    useFeed(firesSource, { wanted: wantedNow, deps: { base }, onResult: (_r, why) => void whys.push(why) })
    return null
  }
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Harness)))
  await act(async () => {})
  return {
    setWanted: async (w: boolean) => {
      wantedNow = w
      await act(async () => root.render(createElement(Harness)))
      await act(async () => {})
    },
  }
}

const advance = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))

describe('by itself, with nobody tapping refresh', () => {
  it('at start when there is no copy, then every hour while the app is open: 24 a day with the bucket', async () => {
    await mount(true)
    expect(fake.calls).toHaveLength(1)
    expect(whys).toEqual(['start'])
    await advance(24 * HOUR)
    expect(fake.calls).toHaveLength(25)
    expect(whys.slice(1).every((w) => w === 'auto')).toBe(true)
  })

  it('straight from BC Wildfire Service (no bucket): every three hours, 8 a day', async () => {
    await mount(true, '')
    await advance(24 * HOUR)
    expect(fake.calls).toHaveLength(9)
  })

  it('a copy 5 minutes old at start isn’t fetched again', async () => {
    fake.saved = { feed: 'fires', day: '2026-12-26', fetchedAt: Date.now() - 300_000, checkedAt: Date.now() - 300_000, from: 'bucket', credit: '', data: {} }
    await mount(true)
    expect(fake.calls).toHaveLength(0)
    await advance(56 * 60_000)
    expect(fake.calls).toHaveLength(1)
  })

  it('when signal comes back, or the app comes back to the front, if the copy is over 15 minutes old', async () => {
    await mount(true)
    online = false
    await advance(20 * 60_000)
    expect(fake.calls).toHaveLength(1)
    online = true
    await act(async () => void window.dispatchEvent(new Event('online')))
    expect(fake.calls).toHaveLength(2)
    // Back again a minute later: not fetched twice.
    await act(async () => void window.dispatchEvent(new Event('online')))
    expect(fake.calls).toHaveLength(2)
    visibility = 'hidden'
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    await advance(START_STALE_MS + 60_000)
    expect(fake.calls).toHaveLength(2) // not while away
    visibility = 'visible'
    await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
    expect(fake.calls).toHaveLength(3)
  })

  it('with no signal, nothing is tried; a refresh that fails waits for the next of those, not a loop', async () => {
    fake.fail = true
    await mount(true)
    expect(fake.calls).toHaveLength(1)
    await advance(30 * 60_000)
    expect(fake.calls).toHaveLength(1)
    await advance(31 * 60_000)
    expect(fake.calls).toHaveLength(2)
    online = false
    await advance(5 * HOUR)
    expect(fake.calls).toHaveLength(2)
  })

  it('a job-only source with no bucket: not set up, never refreshed, nothing to report', async () => {
    const jobOnly = { ...firesSource, id: 'test-job-only', phoneFetch: false as const }
    let state!: ReturnType<typeof useFeed>
    function Harness() {
      state = useFeed(jobOnly, { wanted: true, deps: { base: '' } })
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Harness)))
    await act(async () => void window.dispatchEvent(new Event('online')))
    await advance(24 * HOUR)
    expect(fake.calls).toHaveLength(0)
    expect(state.available).toBe(false)
    expect(state.problem).toBeNull()
  })

  it('Live fires off (kept for a saved fire map): by itself only from our copy; ↻ may ask BC Wildfire Service', async () => {
    let state!: ReturnType<typeof useFeed>
    let base = 'https://tiles.example.test/'
    function Harness() {
      state = useFeed(firesSource, { wanted: true, direct: false, deps: { base } })
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Harness)))
    await advance(2 * HOUR)
    expect(fake.direct.length).toBeGreaterThan(1)
    expect(fake.direct.every((d) => d === false)).toBe(true)
    await act(async () => void (await state.refresh('manual')))
    expect(fake.direct.at(-1)).toBe(true)
    // No copy of ours set up: nothing by itself at all.
    base = ''
    await act(async () => root.render(createElement(Harness)))
    const before = fake.calls.length
    await act(async () => void window.dispatchEvent(new Event('online')))
    await advance(6 * HOUR)
    expect(fake.calls.length).toBe(before)
    expect(state.available).toBe(false)
  })

  it('Live fires switched on with a saved fire map (already wanted): our copy couldn’t be reached, so BC Wildfire Service is asked at once', async () => {
    fake.fail = true
    let direct = false
    let state!: ReturnType<typeof useFeed>
    function Harness() {
      state = useFeed(firesSource, { wanted: true, direct, deps: { base: 'https://tiles.example.test/' } })
      return null
    }
    root = createRoot(document.createElement('div'))
    await act(async () => root.render(createElement(Harness)))
    expect(fake.direct).toEqual([false])
    // Layer off: nothing asks BC Wildfire Service by itself, whatever happens.
    await advance(20 * 60_000)
    expect(fake.direct.every((d) => d === false)).toBe(true)
    const before = fake.calls.length
    direct = true
    await act(async () => root.render(createElement(Harness)))
    await act(async () => {})
    expect(fake.calls.length).toBe(before + 1)
    expect(fake.direct.at(-1)).toBe(true)
    void state
  })

  it('a copy dated ahead of a slow phone clock doesn’t stop refreshes for a day', async () => {
    fake.saved = { feed: 'fires', day: '2026-12-27', fetchedAt: Date.now() + 20 * HOUR, checkedAt: Date.now() + 20 * HOUR, from: 'bucket', credit: '', data: {} }
    await mount(true)
    await advance(HOUR + 60_000)
    expect(fake.calls.length).toBeGreaterThan(0)
  })

  it('only while wanted (Live fires on, or a map saved from a fire): switched on, it refreshes', async () => {
    const h = await mount(false)
    await act(async () => void window.dispatchEvent(new Event('online')))
    await advance(5 * HOUR)
    expect(fake.calls).toHaveLength(0)
    await h.setWanted(true)
    expect(fake.calls).toHaveLength(1)
    expect(whys).toEqual(['start'])
  })
})
