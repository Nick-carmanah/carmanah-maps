// @vitest-environment jsdom
/**
 * src/map/locate.ts with the installed MapLibre's own location control: what
 * it asks the phone for, and that our button says what the map is doing. A
 * MapLibre update that changes either shows up here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Map as MlMap } from 'maplibre-gl'
import type { LocateState } from '../src/map/locate'

vi.stubGlobal('ResizeObserverEntry', class {})
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
URL.createObjectURL ??= () => 'blob:'

const GPS = { enableHighAccuracy: true, timeout: 20_000 }
interface Watch {
  ok: PositionCallback
  fail: PositionErrorCallback
  options: PositionOptions
}

/** The parts of a map the control uses. */
class FakeMap {
  handlers = new Map<string, Set<(e: unknown) => void>>()
  recentred = 0
  on(type: string, fn: (e: unknown) => void) {
    this.handlers.set(type, (this.handlers.get(type) ?? new Set()).add(fn))
  }
  off(type: string, fn: (e: unknown) => void) {
    this.handlers.get(type)?.delete(fn)
  }
  _getUIString = (s: string) => s
  isZooming = () => false
  isMoving = () => false
  getBearing = () => 0
  getZoom = () => 15
  getMaxBounds = () => null
  cameraForBounds = () => ({ zoom: 15 })
  /** MapLibre's fly to you (the tap), or the follow's move of the middle (each fix after). */
  fitBounds() {
    this.recentred++
  }
  jumpTo() {
    this.recentred++
  }
  /** Someone drags the map. */
  drag() {
    for (const fn of this.handlers.get('movestart') ?? []) fn({})
  }
}

async function setup() {
  const watches = new Map<number, Watch>()
  const asked: PositionOptions[] = []
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      watchPosition(ok: PositionCallback, fail: PositionErrorCallback, options: PositionOptions) {
        asked.push(options)
        watches.set(asked.length, { ok, fail, options })
        return asked.length
      },
      clearWatch: (id: number) => watches.delete(id),
    },
  })
  const { default: maplibregl } = await import('maplibre-gl')
  const { watchLocate } = await import('../src/map/locate')
  const map = new FakeMap()
  const control = new maplibregl.GeolocateControl({
    positionOptions: GPS,
    trackUserLocation: true,
    showUserLocation: false, // its dot needs a real map
  })
  const states: LocateState[] = []
  const errors: number[] = []
  watchLocate(control, map as unknown as MlMap, (s) => states.push(s), (c) => errors.push(c))
  const ready = () => new Promise((r) => setTimeout(r, 0))
  await ready()
  const last = () => [...watches.values()].at(-1)!
  return {
    map, control, states, errors, asked, watches, ready,
    state: () => states.at(-1),
    fix: () => last().ok({ coords: { longitude: -123, latitude: 48, accuracy: 5 }, timestamp: 0 } as GeolocationPosition),
    fail: (code: number) => last().fail({ code } as GeolocationPositionError),
  }
}

beforeEach(() => void vi.resetModules())

describe('Locate', () => {
  it('asks for GPS accuracy again after location was refused and then allowed', async () => {
    const t = await setup()
    t.control.trigger()
    t.fail(1)
    expect(t.state()).toBe('blocked')
    expect(t.errors).toEqual([1])
    await t.ready()
    t.control.trigger() // Try again
    expect(t.asked).toHaveLength(2)
    expect(t.asked[1]).toMatchObject(GPS)
    expect(t.asked[1].maximumAge ?? 0).toBe(0)
    expect(t.watches.size).toBe(1)
    t.fail(3) // and a timeout is heard
    expect(t.state()).toBe('lost')
    t.fix()
    expect(t.state()).toBe('following')
    expect(t.map.recentred).toBe(1)
  })

  it('refused twice is no different', async () => {
    const t = await setup()
    // MapLibre's own, and Locate's watch for a move by hand (locate.ts).
    const listening = t.map.handlers.get('movestart')!.size
    for (let i = 0; i < 2; i++) {
      t.control.trigger()
      t.fail(1)
      await t.ready()
    }
    t.control.trigger()
    expect(t.asked).toHaveLength(3)
    expect(t.asked[2]).toMatchObject(GPS)
    expect(t.map.handlers.get('movestart')!.size).toBe(listening) // listening once, not three times
  })

  it('moved away, signal lost and found: the dot shows, the map does not follow', async () => {
    const t = await setup()
    t.control.trigger()
    t.fix()
    expect([t.state(), t.map.recentred]).toEqual(['following', 1])
    t.map.drag()
    expect(t.state()).toBe('showing')
    t.fail(2)
    expect(t.state()).toBe('lost-away')
    t.fail(2)
    t.fix()
    expect([t.state(), t.map.recentred]).toEqual(['showing', 1]) // MapLibre left the map alone
    t.control.trigger()
    expect([t.state(), t.map.recentred]).toEqual(['following', 2])
  })

  it('signal lost while following, map moved, signal back: MapLibre does go back to you', async () => {
    const t = await setup()
    t.control.trigger()
    t.fix()
    t.fail(2)
    t.map.drag()
    t.fix()
    expect([t.state(), t.map.recentred]).toEqual(['following', 2])
  })
})
