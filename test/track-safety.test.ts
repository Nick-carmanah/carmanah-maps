// @vitest-environment jsdom
/**
 * A recorded track can't be lost quietly (the whole app, in jsdom; only the
 * map is stood in for, and the GPS and the phone's screen lock are fed by
 * hand). It is stored as it records and offered back after a reload, a trip
 * Home or a forced close, to the person who recorded it. A save the phone
 * refuses keeps the track (or the typed change) on screen and says so.
 * Discard takes two taps. The screen is kept on after every unlock. All
 * positions and names are invented.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Position } from 'geojson'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// Each test's start is a new "page load" in the same window. The earlier
// pages' open databases are asked to let go when the next test clears them,
// and reload as they would in a browser, which jsdom can't do: they don't.
beforeAll(() => {
  const real = window.location
  const stand = { reload: () => {}, toString: () => real.href }
  for (const key of ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const) {
    Object.defineProperty(stand, key, { get: () => real[key] })
  }
  vi.stubGlobal('location', stand)
})

/** What the app last handed the map, and the GPS's listener: shared with the stand-ins below. */
const shared = vi.hoisted(() => ({
  map: null as null | Record<string, unknown>,
  fixes: [] as ((pos: GeolocationPosition) => void)[],
}))

vi.mock('../src/map/MapView', () => ({
  default: (props: Record<string, unknown>) => {
    shared.map = props
    return null
  },
}))

const at = (east: number, north: number): Position => [-120.25 + east / 71_000, 50.5 + north / 111_195]

// ---- The phone: GPS, screen lock, the hand-off, storage that can be full ----

const geo = {
  watchPosition: vi.fn((ok: PositionCallback) => {
    shared.fixes.push(ok)
    return shared.fixes.length
  }),
  clearWatch: vi.fn(),
  getCurrentPosition: vi.fn(),
}
const wakeLock = { request: vi.fn(async () => ({ release: vi.fn(async () => {}) })) }
let visibility: DocumentVisibilityState = 'visible'

/** Every write to the database refused, as on a full phone. */
const WRITES = ['put', 'add', 'delete', 'clear'] as const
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

beforeEach(async () => {
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: geo })
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: wakeLock })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  visibility = 'visible'
  shared.fixes.length = 0
  wakeLock.request.mockClear()
  phoneFull(false)
  localStorage.clear()
  for (const d of await indexedDB.databases()) if (d.name) indexedDB.deleteDatabase(d.name)
})

const pages: { unmount: () => Promise<void> }[] = []
afterEach(async () => {
  phoneFull(false)
  for (const p of pages.splice(0)) await p.unmount().catch(() => {})
  vi.useRealTimers()
  clock.restore()
})

/** The phone's clock, moved on by hand (the GPS stamps fixes by it too). */
const clock = {
  ahead: 0,
  spy: null as null | { mockRestore: () => void },
  /** Move the phone's clock on by `ms`. */
  pass(ms: number) {
    if (!this.spy) {
      const real = Date.now.bind(Date)
      this.spy = vi.spyOn(Date, 'now').mockImplementation(() => real() + this.ahead)
    }
    this.ahead += ms
  },
  restore() {
    this.spy?.mockRestore()
    this.spy = null
    this.ahead = 0
  },
}

/** A fix from the GPS, `north` metres up the hill, stamped `timestamp` (now). Resolves the position sent. */
function fix(east: number, north: number, accuracy = 5, timestamp = Date.now()) {
  const [lng, lat] = at(east, north)
  const pos = {
    coords: { longitude: lng, latitude: lat, accuracy, altitude: 300, altitudeAccuracy: 5, speed: null, heading: null },
    timestamp,
  } as unknown as GeolocationPosition
  for (const ok of shared.fixes) ok(pos)
  return pos
}

/** One start of the app (a page load), as whoever the crew app's hand-off names. */
async function startApp(ownerId: string | null = 'u-crew-1') {
  if (ownerId) localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId }))
  else localStorage.removeItem('carmanah.mapsContext.v1')
  vi.resetModules()
  shared.fixes.length = 0
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { default: App } = await import('../src/App')
  const store = await import('../src/lib/store')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const act = React.act
  await act(async () => root.render(React.createElement(App)))
  const page = {
    host,
    store,
    act,
    /** Let storage and React catch up. */
    settle: () => act(async () => void (await new Promise((r) => setTimeout(r, 40)))),
    run: (fn: () => void) => act(async () => void fn()),
    button: (text: string) =>
      [...host.querySelectorAll('button')].find((b) => b.textContent?.trim().includes(text)) as HTMLButtonElement | undefined,
    bar: (id: string) => host.querySelector<HTMLButtonElement>(`[data-ctl=bar-${id}]`)!,
    banner: () => host.querySelector('.track-chip'),
    toast: () => host.querySelector('.toast')?.textContent ?? '',
    click: async (el: HTMLElement | undefined | null) => {
      expect(el, 'button on screen').toBeTruthy()
      await act(async () => el!.click())
      await page.settle()
    },
    unmount: async () => {
      await act(async () => root.unmount())
      host.remove()
    },
  }
  pages.push(page)
  await page.settle()
  await page.settle()
  return page
}
type Page = Awaited<ReturnType<typeof startApp>>

/** Record `n` fixes, 10 m apart, from `from` metres north. */
async function record(page: Page, n: number, from = 0) {
  for (let i = 0; i < n; i++) await page.run(() => fix(0, from + i * 10))
  await page.settle()
}

async function startTrack(page: Page) {
  await page.click(page.bar('track'))
  expect(page.banner()?.textContent).toContain('Recording pauses while the phone is locked or Maps is in the background.')
}

/** The stored copy of the track being recorded: how many points, and in what state. */
/** The points of tracks kept in the settings as Maps was about to stop. */
const tails = () => Object.keys(localStorage).filter((k) => k.startsWith('carmanah-maps.u-crew-1.track-tail.'))

/** The stored copies of tracks being recorded (lib/track-journal.ts): one header each. */
async function recordings(page: Page) {
  const { items } = await page.store.getKvGroup('recording')
  return items.filter((i) => (i as { v?: number }).v === 1) as { id: string; writer: string; count: number; phase: string; savedAt: number }[]
}

/** The stored copy of the track: the one with points (or, with none, the only one). */
async function stored(page: Page) {
  const all = await recordings(page)
  return all.find((r) => r.count > 0) ?? all[0]
}

async function screenGoes(page: Page, state: DocumentVisibilityState) {
  visibility = state
  await page.run(() => document.dispatchEvent(new Event('visibilitychange')))
  await page.settle()
}

describe('stored as it records, offered back at the next start', () => {
  it('points are stored while recording, every few seconds', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const page = await startApp()
    await startTrack(page)
    await record(page, 12)
    await page.run(() => vi.advanceTimersByTime(5000))
    await page.settle()
    expect(await stored(page)).toMatchObject({ count: 12, phase: 'recording' })
    await record(page, 5, 200)
    await page.run(() => vi.advanceTimersByTime(5000))
    await page.settle()
    expect((await stored(page))?.count).toBe(17)
  })

  it('the page closing stores the latest fixes at once (no unmount, no waiting)', async () => {
    const page = await startApp()
    await startTrack(page)
    await record(page, 6)
    expect(await stored(page)).toMatchObject({ count: 0 })
    await page.run(() => window.dispatchEvent(new Event('pagehide')))
    await page.settle()
    expect(await stored(page)).toMatchObject({ count: 6 })
  })

  it('after a reload: offered back paused, carry on starts a new segment', async () => {
    let page = await startApp()
    await startTrack(page)
    await record(page, 10)
    // A reload: the page goes away (and says so on its way out), a new one starts.
    await page.run(() => window.dispatchEvent(new Event('pagehide')))
    await page.unmount()
    await new Promise((r) => setTimeout(r, 40))

    page = await startApp()
    const banner = page.banner()?.textContent ?? ''
    expect(banner).toContain("This track wasn't finished when Maps closed")
    expect(banner).toContain('90 m')
    expect(page.toast()).toContain("A track you were recording wasn't finished")
    expect(page.button('Carry on')).toBeTruthy()
    expect(page.button('Save track')).toBeTruthy()
    expect(page.button('Discard')).toBeTruthy()
    expect((shared.map!.trackPoints as unknown[]).length).toBe(10)
    // The bar shows it too, and a tap there doesn't start another over it.
    expect(page.bar('track').dataset.state).toBe('paused')

    await page.click(page.button('Carry on'))
    expect(page.banner()?.textContent).toContain('Recording pauses while the phone is locked')
    await record(page, 3, 500)
    // Nothing joins where it was closed to where it carried on.
    expect(shared.map!.trackBreaks).toEqual([10])
    expect((shared.map!.trackPoints as unknown[]).length).toBe(13)
  })

  it('after going Home: stored at once, without waiting for the next write', async () => {
    let page = await startApp()
    await startTrack(page)
    await record(page, 6)
    expect(await stored(page)).toMatchObject({ count: 0 })
    await screenGoes(page, 'hidden')
    expect(await stored(page)).toMatchObject({ count: 6 })
    // The crew app's Home leaves the page; later the map is opened again.
    page = await startApp()
    expect(page.banner()?.textContent).toContain("This track wasn't finished when Maps closed")
  })

  it('leaving the page: the last fixes come back even if the database write does not finish', async () => {
    const left = await startApp()
    await startTrack(left)
    await record(left, 6)
    await screenGoes(left, 'hidden')
    await screenGoes(left, 'visible')
    expect(await stored(left)).toMatchObject({ count: 6 })
    await record(left, 4, 300)
    // The page goes: the write it starts never lands (as seen in Chrome).
    phoneFull(true)
    await left.run(() => window.dispatchEvent(new Event('pagehide')))
    const page = await startApp()
    expect(page.banner()?.textContent).toContain("This track wasn't finished when Maps closed")
    expect((shared.map!.trackPoints as unknown[]).length).toBe(10)
    expect(shared.map!.trackBreaks).toEqual([])
    // Once the database has them all, the copy kept in the settings goes.
    expect(tails()).toHaveLength(1)
    phoneFull(false)
    await screenGoes(page, 'hidden')
    expect(await stored(page)).toMatchObject({ count: 10 })
    expect(tails()).toEqual([])
  })

  it('after a forced close: what was last written comes back', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const killed = await startApp()
    await startTrack(killed)
    await record(killed, 8)
    await killed.run(() => vi.advanceTimersByTime(5000))
    await killed.settle()
    await record(killed, 2, 300) // in the last seconds before the close: may be lost
    // Killed: no events, no clean-up. A new start reads what is stored.
    const page = await startApp()
    expect(page.banner()?.textContent).toContain("This track wasn't finished when Maps closed")
    expect((shared.map!.trackPoints as unknown[]).length).toBeGreaterThanOrEqual(8)
  })

  it('on a shared phone, only to the person who recorded it', async () => {
    const alice = await startApp('u-alice')
    await startTrack(alice)
    await record(alice, 5)
    await screenGoes(alice, 'hidden')
    await alice.unmount()
    visibility = 'visible'

    const bob = await startApp('u-bob')
    expect(bob.banner()).toBeNull()
    expect(bob.toast()).not.toContain("wasn't finished")
    await bob.unmount()

    const again = await startApp('u-alice')
    expect(again.banner()?.textContent).toContain("This track wasn't finished when Maps closed")
  })

  it('a stopped track that was not saved comes back stopped, to save or discard', async () => {
    let page = await startApp()
    await startTrack(page)
    await record(page, 5)
    await page.click(page.button('Stop'))
    await page.unmount()
    await new Promise((r) => setTimeout(r, 40))
    page = await startApp()
    expect(page.banner()?.textContent).toContain("This track wasn't saved when Maps closed")
    expect(page.button('Save as area')).toBeTruthy()
    await page.click(page.button('Save track'))
    expect(page.banner()).toBeNull()
    const saved = (await page.store.listFeatures()).filter((f) => f.kind === 'line')
    expect(saved).toHaveLength(1)
    expect(saved[0].coordinates).toHaveLength(5)
    // Saved: it is not offered again.
    expect(await stored(page)).toBeUndefined()
    page = await startApp()
    expect(page.banner()).toBeNull()
  })
})

describe('nothing is lost at Stop, or to a stale fix', () => {
  it('ten looks at the phone between locks, one fix each: Stop offers a track of ten points, and it saves', async () => {
    const page = await startApp()
    await startTrack(page)
    for (let i = 0; i < 10; i++) {
      if (i) clock.pass(5 * 60_000)
      await page.run(() => fix(i * 400, 0))
      await page.run(() => fix(i * 400, 1)) // jitter
    }
    await page.settle()
    expect((shared.map!.trackPoints as unknown[]).length).toBe(10)
    await page.click(page.button('Stop'))
    expect(page.banner()?.textContent).toContain('Save track')
    expect((shared.map!.trackPoints as unknown[]).length).toBe(10)
    expect(shared.map!.trackBreaks).toEqual([])
    await page.click(page.button('Save track'))
    const lines = (await page.store.listFeatures()).filter((f) => f.kind === 'line')
    expect(lines.map((f) => f.coordinates.length)).toEqual([10])
  })

  /** A track over one page long, with a fix kept alone between two Pauses; stopped. */
  async function stoppedWithLoneFix(page: Page) {
    await startTrack(page)
    await record(page, 3)
    await page.click(page.button('Pause'))
    await page.click(page.button('Resume'))
    await page.run(() => fix(0, 500)) // stood still: one fix
    await page.click(page.button('Pause'))
    await page.click(page.button('Resume'))
    await page.run(() => {
      for (let i = 0; i < 520; i++) fix(0, 1000 + i * 10)
    })
    await page.settle()
    await page.click(page.button('Stop'))
    return {
      points: (shared.map!.trackPoints as unknown[]).length,
      breaks: shared.map!.trackBreaks,
      readout: page.host.querySelector('.track-chip .readout')?.textContent,
    }
  }

  it('stopped with a lone fix between pauses, then killed: it comes back exactly as Stop showed it, and saves', async () => {
    const page = await startApp()
    const shown = await stoppedWithLoneFix(page)
    expect(shown).toMatchObject({ points: 524, breaks: [3, 4] })
    await page.settle()
    const again = await startApp()
    expect(again.banner()?.textContent).toContain("This track wasn't saved when Maps closed")
    expect({ points: (shared.map!.trackPoints as unknown[]).length, breaks: shared.map!.trackBreaks }).toEqual({
      points: shown.points,
      breaks: shown.breaks,
    })
    expect(again.host.querySelector('.track-chip .readout')?.textContent).toBe(shown.readout)
    // Saved: the lone fix is a part of no length; nothing drawn or counted across the pauses.
    await again.click(again.button('Save track'))
    const line = (await again.store.listFeatures()).find((f) => f.kind === 'line')!
    expect(line.coordinates).toHaveLength(525)
    expect(line.segmentStarts).toEqual([3, 5])
  })

  it('stopped with a lone fix between pauses, and killed before Stop was stored: it comes back as Stop showed it', async () => {
    const page = await startApp()
    await startTrack(page)
    await page.run(() => window.dispatchEvent(new Event('pagehide')))
    phoneFull(true)
    const shown = await stoppedWithLoneFix(page)
    // Going: the database write doesn't land; the last fixes are kept in the settings.
    await page.run(() => window.dispatchEvent(new Event('pagehide')))
    phoneFull(false)
    await startApp()
    expect({ points: (shared.map!.trackPoints as unknown[]).length, breaks: shared.map!.trackBreaks }).toEqual({
      points: shown.points,
      breaks: shown.breaks,
    })
  })

  it('after Resume, a position the phone had kept is not taken as new', async () => {
    const page = await startApp()
    await startTrack(page)
    let last: GeolocationPosition | undefined
    for (let i = 0; i < 5; i++) await page.run(() => void (last = fix(0, i * 10)))
    await page.settle()
    expect(page.banner()?.textContent).toContain('40 m')
    await page.click(page.button('Pause'))
    clock.pass(5 * 60_000)
    await page.click(page.button('Resume'))
    // The phone hands over where it was when paused, as it was then...
    await page.run(() => {
      for (const ok of shared.fixes) ok(last!)
    })
    // ...and two seconds later where it is now, 500 m on.
    clock.pass(2000)
    await page.run(() => fix(500, 40))
    await page.settle()
    // A new part starts at the real fix: no 500 m leg in two seconds.
    expect(page.banner()?.textContent).toContain('40 m')
    expect((shared.map!.trackPoints as unknown[]).length).toBe(6)
    expect(shared.map!.trackBreaks).toEqual([5])
  })
})

describe('nothing stored stops the next track from being kept', () => {
  it('Track tapped and Maps closed before any fix; then a track recorded and Maps closed: that track is offered back', async () => {
    const first = await startApp()
    await startTrack(first)
    // Closed before the GPS found anything.
    await first.run(() => window.dispatchEvent(new Event('pagehide')))
    await first.unmount()
    const second = await startApp()
    expect(second.banner()).toBeNull()
    await startTrack(second)
    await record(second, 5)
    await second.run(() => window.dispatchEvent(new Event('pagehide')))
    await second.unmount()
    const third = await startApp()
    expect(third.banner()?.textContent).toContain("This track wasn't finished when Maps closed")
    expect(third.banner()?.textContent).toContain('40 m')
  })
})

describe('two pages, one track', () => {
  /** Fixes to one page only (each page's GPS listener, captured when it started). */
  const fixTo = (listeners: ((p: GeolocationPosition) => void)[], east: number, north: number) => {
    const [lng, lat] = at(east, north)
    const pos = { coords: { longitude: lng, latitude: lat, accuracy: 5, altitude: 300, altitudeAccuracy: 5, speed: null, heading: null }, timestamp: Date.now() } as unknown as GeolocationPosition
    for (const ok of listeners) ok(pos)
  }

  it('saved from a stale offer in a second window: nothing is lost, it is brought up to date and saved whole', async () => {
    const first = await startApp()
    await startTrack(first)
    await record(first, 5)
    await screenGoes(first, 'hidden')
    await screenGoes(first, 'visible')
    const firstGps = [...shared.fixes]
    // A second window, opened now: it is offered the first 40 m.
    const second = await startApp()
    expect(second.banner()?.textContent).toContain('40 m')
    // The first records on, and stores it.
    for (let i = 5; i < 10; i++) await first.run(() => fixTo(firstGps, 0, i * 10))
    await screenGoes(first, 'hidden')
    await screenGoes(first, 'visible')
    expect(await stored(first)).toMatchObject({ count: 10 })
    // Save in the second window: it doesn't save its 40 m over the 90 m; it shows the 90 m and asks again.
    await second.click(second.button('Save track'))
    expect(second.toast()).toContain('This track was still being recorded in another window')
    expect(second.banner()?.textContent).toContain('90 m')
    expect((await second.store.listFeatures()).filter((f) => f.kind === 'line')).toEqual([])
    await second.click(second.button('Save track'))
    expect(second.banner()).toBeNull()
    expect((await second.store.listFeatures()).filter((f) => f.kind === 'line').map((f) => f.coordinates.length)).toEqual([10])
  })

  it('back from the back/forward cache after its track was dealt with elsewhere: it stops, and writes nothing back', async () => {
    const first = await startApp()
    await startTrack(first)
    await record(first, 5)
    await screenGoes(first, 'hidden')
    await screenGoes(first, 'visible')
    const second = await startApp()
    await second.click(second.button('Discard'))
    await second.click(second.button('Tap again to discard'))
    // The first page comes back from the cache (no visibility change on the way).
    await first.run(() => {
      const shown = new Event('pageshow')
      Object.defineProperty(shown, 'persisted', { value: true })
      window.dispatchEvent(shown)
    })
    await first.settle()
    expect(first.banner()).toBeNull()
    expect(first.toast()).toContain('This track was saved, discarded or carried on in another Maps window')
    expect(await recordings(first)).toEqual([])
  })

  it('discarded in a second window: the first stops, says so, and writes nothing back', async () => {
    const first = await startApp()
    await startTrack(first)
    await record(first, 5)
    await screenGoes(first, 'hidden')
    await screenGoes(first, 'visible')
    // A second window, opened while the first records: it is offered the track.
    const second = await startApp()
    expect(second.banner()?.textContent).toContain("This track wasn't finished when Maps closed")
    await second.click(second.button('Discard'))
    await second.click(second.button('Tap again to discard'))
    expect(await stored(second)).toBeUndefined()
    // The first finds out at its next write.
    await screenGoes(first, 'hidden')
    await screenGoes(first, 'visible')
    expect(first.banner()).toBeNull()
    expect(first.toast()).toContain('This track was saved, discarded or carried on in another Maps window')
    expect(await stored(first)).toBeUndefined()
    expect(tails()).toEqual([])
  })

  it('carried on in a second window: that one records it, the first stops', async () => {
    const first = await startApp()
    await startTrack(first)
    await record(first, 5)
    await screenGoes(first, 'hidden')
    await screenGoes(first, 'visible')
    const second = await startApp()
    await second.click(second.button('Carry on'))
    await record(second, 3, 300)
    await screenGoes(second, 'hidden')
    await screenGoes(second, 'visible')
    expect(first.banner()).toBeNull()
    expect(second.banner()?.textContent).toContain('Recording pauses')
    expect(await stored(second)).toMatchObject({ count: 8, phase: 'recording' })
  })
})

describe('a full phone', () => {
  it('a projected point that fails to save keeps its sheet, and two taps on Save make one pin', async () => {
    const page = await startApp()
    await page.click(page.bar('goto'))
    await page.click([...page.host.querySelectorAll<HTMLButtonElement>('.tool-row')].find((b) => b.textContent?.includes('Project a point')))
    await page.run(() => fix(0, 0))
    await page.settle()
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    const [bearing, distance] = [...page.host.querySelectorAll<HTMLInputElement>('.project-sheet .nav-input')]
    await page.run(() => {
      setter.call(bearing, '45')
      bearing.dispatchEvent(new Event('input', { bubbles: true }))
      setter.call(distance, '250')
      distance.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await page.settle()
    phoneFull(true)
    await page.click(page.button('Save placemark'))
    expect(page.toast()).toContain("Couldn't save the pin")
    expect(page.host.querySelector('.project-sheet')).not.toBeNull()
    phoneFull(false)
    await page.run(() => {
      page.button('Save placemark')!.click()
      page.button('Save placemark')!.click()
    })
    await page.settle()
    expect((await page.store.listFeatures()).filter((f) => f.kind === 'pin')).toHaveLength(1)
    expect(page.host.querySelector('.project-sheet')).toBeNull()
  })

  it('a track that fails to save stays on screen with a message, and saves once there is room', async () => {
    const page = await startApp()
    await startTrack(page)
    await record(page, 8)
    await page.click(page.button('Stop'))
    phoneFull(true)
    await page.click(page.button('Save track'))
    expect(page.toast()).toContain("Couldn't save the track. It's still here")
    expect(page.toast()).not.toMatch(/quota|transaction|exception|error/i)
    expect(page.banner()?.textContent).toContain('70 m')
    expect(page.button('Save track')?.disabled).toBe(false)
    expect((shared.map!.trackPoints as unknown[]).length).toBe(8)
    expect(await page.store.listFeatures()).toEqual([])

    phoneFull(false)
    await page.click(page.button('Save track'))
    expect(page.banner()).toBeNull()
    const lines = (await page.store.listFeatures()).filter((f) => f.kind === 'line')
    expect(lines).toHaveLength(1)
    expect(lines[0].coordinates).toHaveLength(8)
  })

  it('a track offered back, saved on a full phone: the message is about the save, and it is still stored as it was', async () => {
    const before = await startApp()
    await startTrack(before)
    await record(before, 5)
    await before.run(() => window.dispatchEvent(new Event('pagehide')))
    await before.unmount()
    const page = await startApp()
    phoneFull(true)
    // One tap stops it and saves it: the save is refused.
    await page.click(page.button('Save track'))
    expect(page.toast()).toContain("Couldn't save the track. It's still here")
    expect(page.banner()?.textContent).not.toContain('Not stored on the phone just now')
    expect(page.button('Save track')).toBeTruthy()
    phoneFull(false)
    expect(await stored(page)).toMatchObject({ count: 5 })
    await page.click(page.button('Save track'))
    expect(page.banner()).toBeNull()
    expect((await page.store.listFeatures()).filter((f) => f.kind === 'line')).toHaveLength(1)
    expect(await stored(page)).toBeUndefined()
  })

  it('its own recording, stopped on a full phone: the banner says it is not stored, until there is room', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const page = await startApp()
    await startTrack(page)
    await record(page, 5)
    phoneFull(true)
    await page.click(page.button('Stop'))
    await page.click(page.button('Save track'))
    expect(page.toast()).toContain("Couldn't save the track. It's still here")
    expect(page.banner()?.textContent).toContain('Not stored on the phone just now: closing Maps may lose some of this track.')
    // Room again: within a few seconds it is stored, and the warning goes.
    phoneFull(false)
    await page.run(() => vi.advanceTimersByTime(5000))
    await page.settle()
    expect(page.banner()?.textContent).not.toContain('Not stored on the phone just now')
    expect(await stored(page)).toMatchObject({ phase: 'review', count: 5 })
  })

  it('while recording, the banner says the track is not being kept, and recording goes on', async () => {
    const page = await startApp()
    await startTrack(page)
    phoneFull(true)
    await record(page, 4)
    await screenGoes(page, 'hidden')
    await screenGoes(page, 'visible')
    expect(page.toast()).toContain("Couldn't store the track on the phone as it records")
    expect(page.banner()?.textContent).toContain('Not stored on the phone just now')
    await record(page, 2, 100)
    expect((shared.map!.trackPoints as unknown[]).length).toBe(6)
    // Room again: the next write catches up, and the warning goes.
    phoneFull(false)
    await screenGoes(page, 'hidden')
    expect(await stored(page)).toMatchObject({ count: 6 })
    expect(page.banner()?.textContent).not.toContain('Not stored on the phone just now')
  })

  it('an edit to a pin that fails to save says so, keeps what was typed, and saves on Try again', async () => {
    let page = await startApp()
    // Drop a pin: it opens in its form.
    await page.run(() => (shared.map!.onDropPin as (p: Position) => void)(at(0, 0)))
    await page.settle()
    const name = () => page.host.querySelector<HTMLInputElement>('.feature-edit .name-input')
    expect(name()?.value).toBe('Pin 1')

    phoneFull(true)
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await page.run(() => {
      setter.call(name(), 'Spot fire near the creek')
      name()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await page.settle()
    expect(page.toast()).toContain('Couldn\'t save the change to “Spot fire near the creek”')
    expect(page.host.querySelector('.sheet-unsaved')?.textContent).toContain("Not saved: the phone didn't take this change")
    // Done tries again, and stays in the form with what was typed while it can't.
    await page.click(page.button('Done'))
    expect(name()?.value).toBe('Spot fire near the creek')

    phoneFull(false)
    await page.click(page.button('Try again'))
    expect(page.host.querySelector('.sheet-unsaved')).toBeNull()
    await page.click(page.button('Done'))
    expect(name()).toBeNull()
    // It is really stored: still there after a restart.
    page = await startApp()
    expect((await page.store.listFeatures()).map((f) => f.name)).toEqual(['Spot fire near the creek'])
  })

  it('a new pin that fails to save says so and is not shown as if it were saved', async () => {
    const page = await startApp()
    phoneFull(true)
    await page.run(() => (shared.map!.onDropPin as (p: Position) => void)(at(0, 0)))
    await page.settle()
    expect(page.toast()).toContain("Couldn't save the pin")
    expect(page.host.querySelector('.feature-edit')).toBeNull()
    expect((shared.map!.userFeatures as unknown[]).length).toBe(0)
  })

  it('a measured line that fails to save stays on the map', async () => {
    const page = await startApp()
    await page.click(page.bar('measure'))
    expect(shared.map!.measureMode).toBe(true)
    phoneFull(true)
    await page.run(() => (shared.map!.onSaveMeasure as (k: string, p: Position[]) => void)('line', [at(0, 0), at(0, 100)]))
    await page.settle()
    expect(page.toast()).toContain("Couldn't save the line. It's still on the map.")
    expect(shared.map!.measureMode).toBe(true)
    phoneFull(false)
    await page.run(() => (shared.map!.onSaveMeasure as (k: string, p: Position[]) => void)('line', [at(0, 0), at(0, 100)]))
    await page.settle()
    expect(shared.map!.measureMode).toBe(false)
  })
})

describe('removal and reading that fail', () => {
  it('a discard whose removal fails is not offered again at the next start', async () => {
    let page = await startApp()
    await startTrack(page)
    await record(page, 5)
    await page.click(page.button('Stop'))
    const del = IDBObjectStore.prototype.delete
    IDBObjectStore.prototype.delete = () => {
      throw new DOMException('refused', 'UnknownError')
    }
    try {
      await page.click(page.button('Discard'))
      await page.click(page.button('Tap again to discard'))
    } finally {
      IDBObjectStore.prototype.delete = del
    }
    expect(page.banner()).toBeNull()
    expect(await stored(page)).toMatchObject({ count: 5 })
    page = await startApp()
    expect(page.banner()).toBeNull()
    await page.settle()
    expect(await stored(page)).toBeUndefined()
  })

  it('if the look at start fails, a tap on Track looks again and offers the track instead of starting over it', async () => {
    const before = await startApp()
    await startTrack(before)
    await record(before, 5)
    await before.run(() => window.dispatchEvent(new Event('pagehide')))
    await before.unmount()
    await before.settle()
    const kept = (await stored(before)) as unknown as { id: string; writer: string; count: number }
    // Reading lists refused (the journal's pages, and My Data, which says so itself).
    const reads = { getAll: IDBObjectStore.prototype.getAll }
    IDBObjectStore.prototype.getAll = () => {
      throw new DOMException('refused', 'UnknownError')
    }
    let page: Page
    try {
      page = await startApp()
      expect(page.banner()).toBeNull()
    } finally {
      Object.assign(IDBObjectStore.prototype, reads)
    }
    await page.click(page.bar('track'))
    expect(page.banner()?.textContent).toContain("This track wasn't finished when Maps closed")
    // The same recording, by the same page, with the same points: not started over.
    expect(await stored(page)).toMatchObject({ id: kept.id, writer: kept.writer, count: 5 })
  })

  it('removing the person while their map page records: nothing of theirs comes back', async () => {
    const page = await startApp()
    await startTrack(page)
    await record(page, 5)
    await screenGoes(page, 'hidden')
    await screenGoes(page, 'visible')
    // The crew app removes them (another page, its own copy of the code).
    vi.resetModules()
    const { deleteOwnerData } = await import('../src/lib/storage/delete-owner')
    await deleteOwnerData('u-crew-1')
    // The map page, closing: its last fixes, the page going, the next write.
    await record(page, 3, 300)
    await page.run(() => window.dispatchEvent(new Event('pagehide')))
    await screenGoes(page, 'hidden')
    await page.settle()
    const keys = Object.keys(localStorage).filter((k) => k.startsWith('carmanah-maps.u-crew-1.'))
    expect(keys).toEqual([])
    expect((await indexedDB.databases()).map((d) => d.name)).not.toContain('carmanah-maps.u-crew-1')
  })
})

describe('Discard', () => {
  it('takes a second tap on the banner, and the first one wears off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    const page = await startApp()
    await startTrack(page)
    await record(page, 5)
    await page.click(page.button('Stop'))
    await page.click(page.button('Discard'))
    expect(page.banner()).not.toBeNull()
    expect(page.button('Tap again to discard')).toBeTruthy()
    await page.run(() => vi.advanceTimersByTime(4100))
    expect(page.button('Tap again to discard')).toBeUndefined()
    await page.click(page.button('Discard'))
    await page.click(page.button('Tap again to discard'))
    expect(page.banner()).toBeNull()
    expect(await stored(page)).toBeUndefined()
  })

  it('takes a second tap in the Track sheet too', async () => {
    const page = await startApp()
    await startTrack(page)
    await record(page, 5)
    await page.click(page.button('Stop'))
    await page.click(page.bar('track'))
    const row = () => [...page.host.querySelectorAll<HTMLButtonElement>('.tool-row')].find((b) => /discard/i.test(b.textContent ?? ''))
    await page.click(row())
    // Still open, asking.
    expect(row()?.textContent).toContain('Tap again to discard')
    expect(page.banner()).not.toBeNull()
    await page.click(row())
    expect(page.banner()).toBeNull()
  })
})

describe('the screen and the lock', () => {
  it('asks to keep the screen on again after every lock and unlock', async () => {
    const page = await startApp()
    await startTrack(page)
    expect(wakeLock.request).toHaveBeenCalledTimes(1)
    for (let i = 2; i <= 3; i++) {
      await screenGoes(page, 'hidden')
      await screenGoes(page, 'visible')
      expect(wakeLock.request).toHaveBeenCalledTimes(i)
    }
    await page.click(page.button('Pause'))
    await screenGoes(page, 'hidden')
    await screenGoes(page, 'visible')
    expect(wakeLock.request).toHaveBeenCalledTimes(3)
  })

  it('back after a while with nothing recorded: says so, and the clock left that time out', async () => {
    const page = await startApp()
    await startTrack(page)
    await record(page, 3)
    const realNow = Date.now
    const away = 12 * 60_000
    await screenGoes(page, 'hidden')
    vi.spyOn(Date, 'now').mockImplementation(() => realNow() + away)
    await screenGoes(page, 'visible')
    expect(page.toast()).toContain('Nothing was recorded for 12 min while Maps was off the screen. Recording again now.')
    // The bar's clock: seconds, not twelve minutes.
    expect(page.bar('track').textContent).toMatch(/^⏺?\s*0:0\d/)
    vi.mocked(Date.now).mockRestore()
  })
})

