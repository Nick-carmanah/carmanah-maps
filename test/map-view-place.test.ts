// @vitest-environment jsdom
/**
 * The map reopens where this person had it (src/lib/map-view.ts, used by
 * MapView for its first view). Seen on an iPhone: after a reload (iOS
 * discards a page in the background often) the base map opened on Victoria,
 * not near Kamloops where it had been.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const CONTEXT_KEY = 'carmanah.mapsContext.v1'

/** One page load as whoever the hand-off names (the owner is fixed per page). */
async function pageLoad(ownerId: string | null = null) {
  if (ownerId === null) localStorage.removeItem(CONTEXT_KEY)
  else localStorage.setItem(CONTEXT_KEY, JSON.stringify({ ownerId }))
  vi.resetModules()
  return {
    ...(await import('../src/lib/map-view')),
    prefs: await import('../src/lib/storage/prefs'),
  }
}

/** Enough of a MapLibre map for keepMapPlace. */
function fakeMap(at: { lng: number; lat: number; zoom: number }) {
  const listeners = new Set<() => void>()
  return {
    at,
    getCenter: () => ({ wrap: () => ({ lng: at.lng, lat: at.lat }) }),
    getZoom: () => at.zoom,
    on: (_: 'moveend', l: () => void) => listeners.add(l),
    off: (_: 'moveend', l: () => void) => listeners.delete(l),
    moveTo(lng: number, lat: number, zoom = at.zoom) {
      Object.assign(at, { lng, lat, zoom })
      for (const l of listeners) l()
    },
    listening: () => listeners.size,
  }
}

const KAMLOOPS = { lng: -120.33, lat: 50.67, zoom: 12 }

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('where the map opens', () => {
  it('the very first time: the default view (Victoria)', async () => {
    const { readMapPlace, FIRST_VIEW } = await pageLoad()
    expect(readMapPlace()).toEqual(FIRST_VIEW)
    expect(FIRST_VIEW).toEqual({ center: [-123.37, 48.43], zoom: 6 })
  })

  it('after a reload: where it was, as this person’s own setting', async () => {
    vi.useFakeTimers()
    const first = await pageLoad()
    const map = fakeMap({ lng: -123.37, lat: 48.43, zoom: 6 })
    first.keepMapPlace(map)
    map.moveTo(KAMLOOPS.lng, KAMLOOPS.lat, KAMLOOPS.zoom)
    vi.advanceTimersByTime(1000)
    expect(localStorage.getItem('carmanah-maps.guest.mapView')).not.toBeNull()

    const again = await pageLoad()
    expect(again.readMapPlace()).toEqual({ center: [KAMLOOPS.lng, KAMLOOPS.lat], zoom: KAMLOOPS.zoom })
  })

  it('is each person’s own, and goes with their data', async () => {
    vi.useFakeTimers()
    const alice = await pageLoad('alice')
    alice.saveMapPlace({ center: [KAMLOOPS.lng, KAMLOOPS.lat], zoom: 12 })
    expect(localStorage.getItem('carmanah-maps.alice.mapView')).not.toBeNull()

    const bob = await pageLoad('bob')
    expect(bob.readMapPlace()).toEqual(bob.FIRST_VIEW)

    const aliceAgain = await pageLoad('alice')
    expect(aliceAgain.readMapPlace().center).toEqual([KAMLOOPS.lng, KAMLOOPS.lat])
    aliceAgain.prefs.removeOwnerPrefs('alice')
    expect(aliceAgain.readMapPlace()).toEqual(aliceAgain.FIRST_VIEW)
  })

  it('a bad or missing stored value opens on the default view, without an error', async () => {
    const { parseMapPlace, readMapPlace, FIRST_VIEW } = await pageLoad()
    for (const raw of [
      null,
      '',
      'not json',
      'null',
      '[]',
      '{}',
      '{"center":[-120.3],"zoom":12}',
      '{"center":["-120.3","50.6"],"zoom":12}',
      '{"center":[-120.3,50.6]}',
      '{"center":[-120.3,50.6],"zoom":"12"}',
      '{"center":[-120.3,50.6],"zoom":null}',
      '{"center":[200,50.6],"zoom":12}',
      '{"center":[-120.3,95],"zoom":12}',
      '{"center":[-120.3,50.6],"zoom":40}',
      '{"center":[-120.3,50.6],"zoom":-1}',
    ]) {
      expect(parseMapPlace(raw), String(raw)).toBeNull()
      if (raw === null) localStorage.removeItem('carmanah-maps.guest.mapView')
      else localStorage.setItem('carmanah-maps.guest.mapView', raw)
      expect(readMapPlace(), String(raw)).toEqual(FIRST_VIEW)
    }
    expect(parseMapPlace('{"center":[-120.33,50.67],"zoom":12.5}')).toEqual({ center: [-120.33, 50.67], zoom: 12.5 })
  })
})

describe('keeping the view', () => {
  it('writes once the map has stayed put a second, not on every move or every fix while following', async () => {
    vi.useFakeTimers()
    const { keepMapPlace, prefs } = await pageLoad()
    const writes = vi.spyOn(prefs, 'writeOwnerPref')
    const map = fakeMap({ ...KAMLOOPS })
    keepMapPlace(map)
    // Following: a fix (and so a move) every 0.8 s.
    for (let i = 0; i < 20; i++) {
      map.moveTo(KAMLOOPS.lng + i * 0.0001, KAMLOOPS.lat)
      vi.advanceTimersByTime(800)
    }
    expect(writes).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(writes).toHaveBeenCalledTimes(1)
    // Nothing moved since: nothing more is written.
    vi.advanceTimersByTime(10_000)
    expect(writes).toHaveBeenCalledTimes(1)
  })

  it('while moves keep coming (following, a fix every 0.9 s), writes at least every 30 s', async () => {
    vi.useFakeTimers()
    const { keepMapPlace, readMapPlace, prefs } = await pageLoad()
    const writes = vi.spyOn(prefs, 'writeOwnerPref')
    const map = fakeMap({ ...KAMLOOPS })
    keepMapPlace(map)
    let lng = KAMLOOPS.lng
    const fixes = (n: number) => {
      for (let i = 0; i < n; i++) {
        lng += 0.0001
        map.moveTo(lng, KAMLOOPS.lat)
        vi.advanceTimersByTime(900) // the next fix comes before a second's quiet
      }
    }
    fixes(33) // 29.7 s
    expect(writes).not.toHaveBeenCalled()
    fixes(1) // the 30 s are up
    expect(writes).toHaveBeenCalledTimes(1)
    expect(readMapPlace().center[0]).toBeCloseTo(lng, 3)
    fixes(34)
    expect(writes).toHaveBeenCalledTimes(2)
  })

  it('writes at once when the page is hidden (when iOS may discard it), only if the map moved', async () => {
    vi.useFakeTimers()
    const { keepMapPlace, readMapPlace, prefs } = await pageLoad()
    const writes = vi.spyOn(prefs, 'writeOwnerPref')
    const map = fakeMap({ ...KAMLOOPS })
    keepMapPlace(map)
    const hide = () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }
    hide()
    expect(writes).not.toHaveBeenCalled()
    map.moveTo(-119.5, 49.9, 13)
    hide()
    expect(writes).toHaveBeenCalledTimes(1)
    expect(readMapPlace()).toEqual({ center: [-119.5, 49.9], zoom: 13 })
    map.moveTo(-119.6, 49.9, 13)
    window.dispatchEvent(new Event('pagehide'))
    expect(writes).toHaveBeenCalledTimes(2)
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
  })

  it('keeps nothing for a person whose data is being removed', async () => {
    vi.useFakeTimers()
    const { keepMapPlace, readMapPlace, FIRST_VIEW } = await pageLoad('alice')
    const { releaseOwner } = await import('../src/lib/storage/owner')
    const map = fakeMap({ ...KAMLOOPS })
    keepMapPlace(map)
    releaseOwner('alice')
    map.moveTo(KAMLOOPS.lng, KAMLOOPS.lat)
    vi.advanceTimersByTime(1000)
    expect(readMapPlace()).toEqual(FIRST_VIEW)
  })

  it('stops listening, keeping a last move first', async () => {
    vi.useFakeTimers()
    const { keepMapPlace, readMapPlace } = await pageLoad()
    const map = fakeMap({ ...KAMLOOPS })
    const stop = keepMapPlace(map)
    map.moveTo(-121, 51, 11)
    stop()
    expect(map.listening()).toBe(0)
    expect(readMapPlace()).toEqual({ center: [-121, 51], zoom: 11 })
  })
})
