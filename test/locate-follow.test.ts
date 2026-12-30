// @vitest-environment jsdom
/**
 * Locate following, on the installed MapLibre's own map, camera and location
 * control (src/map/locate.ts), with a clock the test moves: one fix a second,
 * 5, 30 and 300 m apart, at zoom 15 and at zooms of the person's own.
 *
 * The map's tiles are a streets-like vector source (to zoom 14, as the
 * streets map's are). MapLibre hands each tile to its worker to fetch, and
 * tells the worker when it no longer wants one; here the worker is a
 * stand-in that writes both down and never answers, so every tile stays on
 * its way. A follow that cancels one whose ground is still on screen, or
 * asks for one twice, shows up here. (Nothing is drawn: WebGL is a stand-in.)
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GeolocateControl, Map as MlMap } from 'maplibre-gl'
import type { Position } from 'geojson'
import type { LocateState } from '../src/map/locate'

/** Every tile MapLibre asked its workers for (by URL, as the server would see it), and every one it cancelled. */
let asked: string[] = []
let cancelled: { url: string; onScreen: boolean }[] = []
const loads = new Map<string, string>()
let current: MlMap | null = null

/** A tile's ground, from its z/x/y. */
function tileBox(z: number, x: number, y: number) {
  const n = 2 ** z
  const lat = (row: number) => (180 / Math.PI) * Math.atan(Math.sinh(Math.PI * (1 - (2 * row) / n)))
  return { west: (x / n) * 360 - 180, east: ((x + 1) / n) * 360 - 180, north: lat(y), south: lat(y + 1) }
}

/** MapLibre's worker, standing in: notes what it is asked to load and to cancel, and never answers. */
class StandInWorker {
  postMessage(m: { id: string; type: string; data?: { request?: { url?: string } } }) {
    const url = m.data?.request?.url
    if (m.type === 'LT' && url) {
      asked.push(url)
      loads.set(m.id, url)
    }
    if (m.type === '<cancel>' && loads.has(m.id)) {
      const url = loads.get(m.id)!
      const [z, x, y] = new URL(url).pathname.split('/').slice(1).map((v) => parseInt(v))
      const tile = tileBox(z, x, y)
      const b = current!.getBounds()
      const onScreen = tile.east > b.getWest() && tile.west < b.getEast() && tile.north > b.getSouth() && tile.south < b.getNorth()
      cancelled.push({ url, onScreen })
    }
  }
  addEventListener() {}
  removeEventListener() {}
  terminate() {}
}

// What jsdom lacks and MapLibre asks for.
vi.stubGlobal('ResizeObserverEntry', class {})
/** Every ResizeObserver made (MapLibre's own, map-size.ts's), in order: a test answers them by hand. */
let resizeObservers: { callback: ResizeObserverCallback; target?: Element; off: boolean }[] = []
vi.stubGlobal(
  'ResizeObserver',
  class {
    me: (typeof resizeObservers)[number]
    constructor(callback: ResizeObserverCallback) {
      this.me = { callback, off: false }
      resizeObservers.push(this.me)
    }
    observe(target: Element) {
      this.me.target = target
    }
    unobserve() {}
    disconnect() {
      this.me.off = true
    }
  },
)
vi.stubGlobal('Worker', StandInWorker)
vi.stubGlobal('ImageData', class { constructor(public data: unknown, public width = 0, public height = 0) {} })
const mediaQuery = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
/** The phone's Reduce Motion setting, as MapLibre reads it (it keeps the query it asked for): flights become jumps. */
const reducedMotion = mediaQuery()
vi.stubGlobal('matchMedia', (query: string) => (query.includes('reduced-motion') ? reducedMotion : mediaQuery()))
URL.createObjectURL ??= () => 'blob:'

/** A WebGL that does nothing and says yes to everything. */
function fakeGl(canvas: HTMLCanvasElement): unknown {
  const consts = new Map<string, number>()
  const known: Record<string, unknown> = {
    canvas,
    drawingBufferWidth: 390,
    drawingBufferHeight: 700,
    getExtension: () => null,
    getSupportedExtensions: () => [],
    getParameter: () => 4096,
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    isContextLost: () => false,
    getAttribLocation: () => 0,
    getContextAttributes: () => ({}),
  }
  return new Proxy(known, {
    get(t, p) {
      if (typeof p !== 'string') return undefined
      if (p in t) return t[p]
      if (/^[A-Z0-9_]+$/.test(p)) {
        if (!consts.has(p)) consts.set(p, consts.size + 1)
        return consts.get(p)
      }
      return () => ({})
    },
  })
}

type Fix = { lng: number; lat: number; accuracy?: number }
const START: Fix = { lng: -120.8, lat: 53.9 } // made up: nowhere in particular
const SECOND = 1000
/** Metres north and east, as degrees, near START. */
const north = (m: number) => m / 111_320
const east = (m: number) => m / (111_320 * Math.cos((START.lat * Math.PI) / 180))

let maplibregl: typeof import('maplibre-gl')
let watchLocate: typeof import('../src/map/locate').watchLocate
let keepMapFilled: typeof import('../src/map/map-size').keepMapFilled
let stopFollowing: typeof import('../src/map/locate').stopFollowing
let tapLocate: typeof import('../src/map/locate').tapLocate
let showBounds: typeof import('../src/map/locate').showBounds
let GoToView: typeof import('../src/map/go-to-view').GoToView
type GoToView = import('../src/map/go-to-view').GoToView
let markOffer: typeof import('../src/lib/mark').markOffer

beforeAll(async () => {
  // MapLibre reads the clock when it loads: the test's clock from the start.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] })
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
    return type.startsWith('webgl') ? fakeGl(this) : null
  } as never
  maplibregl = (await import('maplibre-gl')).default
  ;({ watchLocate, stopFollowing, tapLocate, showBounds } = await import('../src/map/locate'))
  ;({ GoToView } = await import('../src/map/go-to-view'))
  ;({ markOffer } = await import('../src/lib/mark'))
  ;({ keepMapFilled } = await import('../src/map/map-size'))
})

afterAll(() => {
  current?.remove()
  vi.useRealTimers()
})

beforeEach(() => {
  current?.remove()
  current = null
  document.body.innerHTML = ''
  asked = []
  cancelled = []
  loads.clear()
  resizeObservers = []
  reducedMotion.matches = false
})

/** A phone-sized map as MapView makes it, its Locate control as MapView makes it, and a GPS the test drives. */
async function setup() {
  let watch: PositionCallback | null = null
  let fail: PositionErrorCallback | null = null
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: {
      watchPosition: (ok: PositionCallback, err?: PositionErrorCallback) => ((watch = ok), (fail = err ?? null), 1),
      clearWatch: () => {},
    },
  })
  const container = document.createElement('div')
  const box = { width: 390, height: 700 }
  Object.defineProperty(container, 'clientWidth', { get: () => box.width })
  Object.defineProperty(container, 'clientHeight', { get: () => box.height })
  document.body.append(container)
  const map = new maplibregl.Map({
    container,
    style: {
      version: 8,
      sources: { streets: { type: 'vector', tiles: ['https://tiles.example.test/{z}/{x}/{y}.pbf'], maxzoom: 14 } },
      layers: [{ id: 'water', type: 'fill', source: 'streets', 'source-layer': 'water' }],
    },
    center: [-123.37, 48.43],
    zoom: 6,
    attributionControl: false,
  })
  current = map
  const control: GeolocateControl = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true, timeout: 20_000 },
    trackUserLocation: true,
  })
  const states: LocateState[] = []
  watchLocate(control, map, (s) => states.push(s), () => {})
  await vi.advanceTimersByTimeAsync(100)
  const t = {
    map,
    control,
    /** The map's box: change it, then answer the observers. */
    box,
    state: () => states.at(-1),
    /** A position from the phone. */
    fix: ({ lng, lat, accuracy = 5 }: Fix) =>
      watch!({ coords: { longitude: lng, latitude: lat, accuracy }, timestamp: Date.now() } as GeolocationPosition),
    /**
     * The GPS loses you (under trees, indoors). A phone says so as "position
     * unavailable" or by its timeout; MapLibre treats both alike, but it ignores
     * a timeout once it counts more than one watch, and its count (module-wide)
     * runs on from one test's map to the next here.
     */
    lose: () => fail!({ code: 2, message: 'Position unavailable', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError),
    /** Location refused (the phone's prompt, or its settings). */
    refuse: () => fail!({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError),
    wait: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    centre: () => map.getCenter(),
    /** Metres from the middle of the map to a place. */
    off: (to: Fix) => map.getCenter().distanceTo(new maplibregl.LngLat(to.lng, to.lat)),
    /** Tap Locate and let the map get to you. */
    async locate(at: Fix = START) {
      control.trigger()
      t.fix(at)
      await t.wait(6 * SECOND)
    },
    /** From now on: what is asked for and cancelled. */
    clearLog() {
      asked = []
      cancelled = []
    },
  }
  return t
}

/** Tiles asked for more than once. */
const askedAgain = () => [...new Set(asked.filter((u, i) => asked.indexOf(u) !== i))]

describe('Locate, first tap', () => {
  it('brings the map to you, at zoom 15', async () => {
    const t = await setup()
    await t.locate()
    expect(t.state()).toBe('following')
    expect(t.off(START)).toBeLessThan(0.5)
    expect(t.map.getZoom()).toBeCloseTo(15, 6)
    // MapLibre's dot and accuracy circle, on the map.
    const box = t.map.getContainer()
    expect(box.querySelector('.maplibregl-user-location-dot')).not.toBeNull()
    expect(box.querySelector('.maplibregl-user-location-accuracy-circle')).not.toBeNull()
  })

  it('a first fix from cell towers, then the GPS: the map comes in to 15', async () => {
    const t = await setup()
    t.control.trigger()
    t.fix({ ...START, accuracy: 1500 })
    await t.wait(6 * SECOND)
    const coarse = t.map.getZoom()
    expect(coarse).toBeLessThan(13.5)
    const next = { lng: START.lng, lat: START.lat + north(5) }
    t.fix(next)
    await t.wait(4 * SECOND)
    expect(t.map.getZoom()).toBeCloseTo(15, 6)
    expect(t.off(next)).toBeLessThan(0.5)
  })

  it('while the map flies a long way to you, the fixes that come meanwhile take it to the last one', async () => {
    const t = await setup()
    t.control.trigger()
    let at = START
    for (let i = 0; i < 4; i++) {
      at = { lng: START.lng, lat: START.lat + north(30 * i) }
      t.fix(at)
      await t.wait(SECOND)
    }
    await t.wait(6 * SECOND)
    t.fix(at)
    await t.wait(SECOND)
    expect(t.map.getZoom()).toBeCloseTo(15, 6)
    expect(t.off(at)).toBeLessThan(0.5)
  })
})

describe('Locate following, one fix a second', () => {
  for (const zoom of [15, 13.5, 16.2]) {
    for (const metres of [5, 30, 300]) {
      it(`${metres} m apart at zoom ${zoom}: the zoom stays, and no tile still on screen is cancelled or asked for twice`, async () => {
        const t = await setup()
        await t.locate()
        if (zoom !== 15) {
          // As a pinch or the zoom buttons do: MapLibre's control keeps following through a zoom.
          t.map.zoomTo(zoom, { duration: 0 })
          await t.wait(SECOND)
        }
        expect(t.state()).toBe('following')
        await t.wait(SECOND)
        t.clearLog()
        let at = START
        for (let i = 1; i <= 10; i++) {
          // Mostly north, a little east: a drive, a quad or a helicopter.
          at = { lng: START.lng + east(metres * i * 0.3), lat: START.lat + north(metres * i) }
          t.fix(at)
          await t.wait(SECOND)
          expect(t.map.getZoom()).toBeCloseTo(zoom, 6)
          expect(t.off(at)).toBeLessThan(0.5)
        }
        expect(t.state()).toBe('following')
        expect(cancelled.filter((c) => c.onScreen)).toEqual([])
        expect(askedAgain()).toEqual([])
      })
    }
  }

  it('a poorer fix (cell towers again) moves the map to it and leaves the zoom as it is', async () => {
    const t = await setup()
    await t.locate()
    const at = { lng: START.lng, lat: START.lat + north(30), accuracy: 1500 }
    t.fix(at)
    await t.wait(SECOND)
    expect(t.map.getZoom()).toBeCloseTo(15, 6)
    expect(t.off(at)).toBeLessThan(0.5)
  })

  it('the zoom buttons while following: the map zooms and keeps following at that zoom', async () => {
    const t = await setup()
    await t.locate()
    t.map.zoomIn()
    await t.wait(SECOND)
    expect(t.state()).toBe('following')
    expect(t.map.getZoom()).toBeCloseTo(16, 6)
    const at = { lng: START.lng, lat: START.lat + north(30) }
    t.fix(at)
    await t.wait(SECOND)
    expect(t.map.getZoom()).toBeCloseTo(16, 6)
    expect(t.off(at)).toBeLessThan(0.5)
  })

  it('course-up turning the map keeps following, and the turn stays', async () => {
    const t = await setup()
    await t.locate()
    t.clearLog()
    let at = START
    for (let i = 1; i <= 5; i++) {
      // As compass-control.ts turns it: marked as the location control's own move.
      t.map.jumpTo({ bearing: 20 * i }, { geolocateSource: true })
      at = { lng: START.lng, lat: START.lat + north(30 * i) }
      t.fix(at)
      await t.wait(SECOND)
      expect(t.map.getBearing()).toBeCloseTo(20 * i, 6)
    }
    expect(t.state()).toBe('following')
    expect(t.map.getZoom()).toBeCloseTo(15, 6)
    expect(t.off(at)).toBeLessThan(0.5)
    expect(cancelled.filter((c) => c.onScreen)).toEqual([])
    expect(askedAgain()).toEqual([])
  })
})

/** A drag with the mouse across the middle of the map. */
async function drag(map: MlMap, dx: number) {
  const canvas = map.getCanvas()
  const at = (type: string, x: number, target: EventTarget) =>
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'mouseup' ? 0 : 1, clientX: x, clientY: 300 }))
  at('mousedown', 200, canvas)
  for (let i = 1; i <= 5; i++) {
    at('mousemove', 200 + (dx * i) / 5, document)
    await vi.advanceTimersByTimeAsync(20)
  }
  at('mouseup', 200 + dx, document)
  await vi.advanceTimersByTimeAsync(SECOND)
}

describe('Locate, moved by hand', () => {
  it('a pan by hand stops the following; a tap brings the map back to you at 15', async () => {
    const t = await setup()
    await t.locate()
    await drag(t.map, 120)
    expect(t.state()).toBe('showing')
    const left = t.centre()
    expect(t.off(START)).toBeGreaterThan(50)
    const next = { lng: START.lng, lat: START.lat + north(30) }
    t.fix(next)
    await t.wait(SECOND)
    expect(t.centre()).toEqual(left)
    t.map.zoomTo(13, { duration: 0 })
    t.control.trigger()
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(next)).toBeLessThan(0.5)
    expect(t.map.getZoom()).toBeCloseTo(15, 6)
  })

  it('turned off and on again: the tap brings the map to you at 15 again', async () => {
    const t = await setup()
    await t.locate()
    t.map.zoomTo(12, { duration: 0 })
    await t.wait(SECOND)
    t.control.trigger() // off
    expect(t.state()).toBe('off')
    t.control.trigger() // on
    const next = { lng: START.lng, lat: START.lat + north(300) }
    t.fix(next)
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.map.getZoom()).toBeCloseTo(15, 6)
    expect(t.off(next)).toBeLessThan(0.5)
  })
})

/**
 * The app moving the map to show something the person asked for (an imported
 * file, Go to a position, Show on a saved offline area, a feature or a map
 * chosen from a list): MapView calls stopFollowing, then fits or eases. Seen
 * on an iPhone: with Locate following, an import moved the map to what came
 * in and the next fix pulled it straight back, the button still "following".
 */
describe('Showing something the person asked for', () => {
  const FAR: Fix = { lng: START.lng + east(20_000), lat: START.lat + north(15_000) }
  const farBox = (): [[number, number], [number, number]] => [
    [FAR.lng - 0.01, FAR.lat - 0.01],
    [FAR.lng + 0.01, FAR.lat + 0.01],
  ]
  const dotAt = (t: Awaited<ReturnType<typeof setup>>, to: Fix) =>
    t.control._userLocationDotMarker.getLngLat().distanceTo(new maplibregl.LngLat(to.lng, to.lat))

  it('MapLibre alone keeps following through a fit, so the next fix pulls the map back (why stopFollowing is needed)', async () => {
    const t = await setup()
    await t.locate()
    t.map.fitBounds(farBox(), { padding: 60, maxZoom: 14, duration: 800 })
    await t.wait(2 * SECOND)
    expect(t.state()).toBe('following')
    t.fix(START)
    await t.wait(SECOND)
    expect(t.off(START)).toBeLessThan(0.5)
  })

  it('stops following, as a drag does: the map stays on what was shown, the dot keeps moving, one tap follows again', async () => {
    const t = await setup()
    await t.locate()
    // As MapView's focus request does (an import, a feature or layer from a list).
    stopFollowing(t.map)
    t.map.fitBounds(farBox(), { padding: 60, maxZoom: 14, duration: 800 })
    await t.wait(2 * SECOND)
    expect(t.state()).toBe('showing')
    expect(t.control._watchState).toBe('BACKGROUND')
    expect(t.off(FAR)).toBeLessThan(50)
    const shown = t.centre()
    let at = START
    for (let i = 1; i <= 3; i++) {
      at = { lng: START.lng, lat: START.lat + north(10 * i) }
      t.fix(at)
      await t.wait(SECOND)
      expect(t.centre()).toEqual(shown)
      expect(dotAt(t, at)).toBeLessThan(0.5)
    }
    expect(t.state()).toBe('showing')
    // One tap on Locate: back to you, following again.
    t.control.trigger()
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(at)).toBeLessThan(0.5)
    const next = { lng: START.lng, lat: START.lat + north(60) }
    t.fix(next)
    await t.wait(SECOND)
    expect(t.off(next)).toBeLessThan(0.5)
  })

  /** Go to and its preview, as MapView makes them: to at least zoom 13, so from further out they zoom. */
  const goTo = (map: MlMap) =>
    map.easeTo({ center: [FAR.lng, FAR.lat], zoom: Math.max(map.getZoom(), 13), duration: 400 })
  const preview = (map: MlMap) =>
    map.easeTo({ center: [FAR.lng, FAR.lat], zoom: Math.max(map.getZoom(), 13), offset: [0, 200], duration: 300 })

  it('MapLibre alone keeps following through Go to from further out than 13 (a zooming move), so the next fix pulls the map back', async () => {
    const t = await setup()
    await t.locate()
    t.map.zoomTo(10, { duration: 0 }) // the zoom buttons: following goes on
    await t.wait(SECOND)
    goTo(t.map)
    await t.wait(SECOND)
    expect(t.map.getZoom()).toBeCloseTo(13, 6)
    expect(t.state()).toBe('following')
    t.fix(START)
    await t.wait(SECOND)
    expect(t.off(START)).toBeLessThan(0.5)
  })

  for (const [name, move, zoomedOut] of [
    ['Go to from zoom 10 (it zooms in to 13)', goTo, true],
    ['Go to at zoom 15 (no zoom)', goTo, false],
    ['the preview of a typed position from zoom 10', preview, true],
    ['a map opened at once (an instant fit)', (map: MlMap) => map.fitBounds(farBox(), { padding: 24, maxZoom: 18, duration: 0 }), false],
  ] as const) {
    it(`${name} stops it too`, async () => {
      const t = await setup()
      await t.locate()
      if (zoomedOut) {
        t.map.zoomTo(10, { duration: 0 })
        await t.wait(SECOND)
        expect(t.state()).toBe('following')
      }
      const zoomBefore = t.map.getZoom()
      stopFollowing(t.map)
      move(t.map)
      await t.wait(SECOND)
      if (zoomedOut) expect(t.map.getZoom()).not.toBeCloseTo(zoomBefore, 1)
      expect(t.state()).toBe('showing')
      const shown = t.centre()
      t.fix({ lng: START.lng, lat: START.lat + north(10) })
      await t.wait(SECOND)
      expect(t.centre()).toEqual(shown)
      expect(t.off(START)).toBeGreaterThan(10_000)
    })
  }

  it('the GPS lost while following: a show stops it, the next fix only moves the dot, one tap follows again', async () => {
    const t = await setup()
    await t.locate()
    t.lose()
    await t.wait(100)
    expect(t.state()).toBe('lost')
    expect(t.control._watchState).toBe('ACTIVE_ERROR')
    expect(stopFollowing(t.map)).toBe(true)
    t.map.fitBounds(farBox(), { padding: 60, maxZoom: 14, duration: 800 })
    await t.wait(2 * SECOND)
    // No fix, moved away: not "showing", which would claim one.
    expect(t.state()).toBe('lost-away')
    expect(t.control._watchState).toBe('BACKGROUND_ERROR')
    const shown = t.centre()
    const at = { lng: START.lng, lat: START.lat + north(20) }
    t.fix(at)
    await t.wait(SECOND)
    expect(t.centre()).toEqual(shown)
    expect(dotAt(t, at)).toBeLessThan(0.5)
    expect(t.state()).toBe('showing')
    t.control.trigger()
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(at)).toBeLessThan(0.5)
  })

  it('still finding you: a show stops it, the first fix shows the dot without moving the map, one tap follows', async () => {
    const t = await setup()
    t.control.trigger()
    await t.wait(100)
    expect(t.state()).toBe('waiting')
    expect(stopFollowing(t.map)).toBe(true)
    goTo(t.map)
    await t.wait(SECOND)
    // Still "Finding" (not "No fix"): the GPS hasn't failed, it hasn't answered yet.
    expect(t.state()).toBe('waiting-away')
    const shown = t.centre()
    t.fix(START)
    await t.wait(SECOND)
    expect(t.centre()).toEqual(shown)
    expect(dotAt(t, START)).toBeLessThan(0.5)
    expect(t.state()).toBe('showing')
    t.control.trigger()
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(START)).toBeLessThan(0.5)
    expect(t.map.getZoom()).toBeCloseTo(15, 6)
  })

  it('still finding you after a show: one tap (tapLocate) follows again, and the first fix brings the map to you', async () => {
    const t = await setup()
    t.control.trigger()
    await t.wait(100)
    stopFollowing(t.map)
    goTo(t.map)
    await t.wait(SECOND)
    expect(t.state()).toBe('waiting-away')
    tapLocate(t.map)
    expect(t.state()).toBe('waiting')
    expect(t.control._watchState).toBe('WAITING_ACTIVE')
    t.fix(START)
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(START)).toBeLessThan(0.5)
  })

  it('a tap anywhere else is MapLibre’s own: with the GPS lost after a show, it stops looking', async () => {
    const t = await setup()
    await t.locate()
    t.lose()
    await t.wait(100)
    stopFollowing(t.map)
    expect(t.state()).toBe('lost-away')
    tapLocate(t.map)
    expect(t.state()).toBe('off')
  })

  it('still finding you, then the wait runs out after the show: still no fix and away; a fix only moves the dot', async () => {
    const t = await setup()
    t.control.trigger()
    await t.wait(100)
    stopFollowing(t.map)
    goTo(t.map)
    await t.wait(SECOND)
    t.lose()
    await t.wait(100)
    expect(t.state()).toBe('lost-away')
    const shown = t.centre()
    t.fix(START)
    await t.wait(SECOND)
    expect(t.centre()).toEqual(shown)
    expect(t.state()).toBe('showing')
  })

  it('changes nothing when the map isn’t following: Locate off, or the map already moved away', async () => {
    const off = await setup()
    expect(stopFollowing(off.map)).toBe(false)
    expect(off.state()).toBeUndefined()
    expect(off.control._watchState).toBe('OFF')

    const away = await setup()
    await away.locate()
    stopFollowing(away.map)
    const states = away.state()
    expect(stopFollowing(away.map)).toBe(false) // a second show: already away
    expect(away.state()).toBe(states)
    expect(away.control._watchState).toBe('BACKGROUND')
  })

  it('the zoom buttons still keep following', async () => {
    const t = await setup()
    await t.locate()
    t.map.zoomIn()
    await t.wait(SECOND)
    expect(t.state()).toBe('following')
    const next = { lng: START.lng, lat: START.lat + north(30) }
    t.fix(next)
    await t.wait(SECOND)
    expect(t.off(next)).toBeLessThan(0.5)
  })
})

/**
 * Go to's sheet, through MapView's own steps (src/map/go-to-view.ts, which
 * MapView's previewPosition, goTo, closeSearch and onLocate call): a preview
 * stops following (or the next fix pulls it away); closing the sheet without
 * going puts the view back and follows again, if the first preview stopped
 * it and the person hasn't taken over since.
 */
describe('Go to’s sheet: a preview, then Close', () => {
  const FAR: Fix = { lng: START.lng + east(20_000), lat: START.lat + north(15_000) }
  const far: Position = [FAR.lng, FAR.lat]
  /** Preview, then close, as MapView does them. */
  async function previewAndClose(t: Awaited<ReturnType<typeof setup>>, meanwhile?: (view: GoToView) => void | Promise<void>) {
    const view = new GoToView()
    view.preview(t.map, far, 0)
    await t.wait(SECOND)
    await meanwhile?.(view)
    await t.wait(100)
    view.close(t.map)
    return view
  }

  it('following before: following again, and the next fix moves the map', async () => {
    const t = await setup()
    await t.locate()
    t.map.zoomTo(10, { duration: 0 })
    await t.wait(SECOND)
    await previewAndClose(t)
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    const next = { lng: START.lng, lat: START.lat + north(300) }
    t.fix(next)
    await t.wait(SECOND)
    expect(t.off(next)).toBeLessThan(0.5)
  })

  for (const zoom of [17, 10]) {
    it(`following at zoom ${zoom}: closed, the view and zoom as they were, no flight; the next fix moves the map, the zoom stays`, async () => {
      const t = await setup()
      await t.locate()
      t.map.zoomTo(zoom, { duration: 0 })
      await t.wait(SECOND)
      const before = t.centre()
      await previewAndClose(t)
      expect(t.state()).toBe('following')
      await t.wait(3 * SECOND)
      // Not MapLibre's flight to the last fix (at most 15): the map is where it was.
      expect(t.map.getZoom()).toBeCloseTo(zoom, 6)
      expect(t.centre().distanceTo(before)).toBeLessThan(0.5)
      const next = { lng: START.lng, lat: START.lat + north(40) }
      t.fix(next)
      await t.wait(SECOND)
      expect(t.off(next)).toBeLessThan(0.5)
      expect(t.map.getZoom()).toBeCloseTo(zoom, 6)
    })
  }

  /** What the Mark sheet offers for a pin marked at `at`, taking the crosshair as on the dot while following (useMark), against the truth. */
  const markOffers = (t: Awaited<ReturnType<typeof setup>>, at: Fix) => {
    const pin = { position: [at.lng, at.lat], at: 'gps' as const, reason: 'gps' as const, accuracyM: 5, ageMs: 0 }
    return [markOffer(pin, pin, t.state() === 'following' ? 0 : t.off(at)), markOffer(pin, pin, t.off(at))]
  }

  it('following, the person moves kilometres while the preview is up, then Close: the map is with them at once, at its zoom', async () => {
    const t = await setup()
    await t.locate()
    t.map.zoomTo(13, { duration: 0 })
    await t.wait(SECOND)
    let at = START
    await previewAndClose(t, async () => {
      for (let i = 1; i <= 5; i++) {
        at = { lng: START.lng, lat: START.lat + north(1000 * i) } // a vehicle, a helicopter
        t.fix(at)
        await t.wait(SECOND)
      }
      expect(t.state()).toBe('showing')
    })
    expect(t.state()).toBe('following')
    expect(t.off(at)).toBeLessThan(0.5) // no waiting for the next fix
    expect(t.map.getZoom()).toBeCloseTo(13, 6)
    const [claimed, truth] = markOffers(t, at)
    expect(claimed).toBe(truth)
  })

  it('a preview that cuts off Locate’s first flight, then Close: the map is with you', async () => {
    const t = await setup()
    t.control.trigger()
    const at = { lng: START.lng + east(3000), lat: START.lat }
    t.fix(at)
    await t.wait(200) // the flight to you has begun
    expect(t.state()).toBe('following')
    await previewAndClose(t)
    await t.wait(100)
    expect(t.state()).toBe('following')
    expect(t.off(at)).toBeLessThan(0.5)
    const [claimed, truth] = markOffers(t, at)
    expect(claimed).toBe(truth)
  })

  it('a tap on Locate while the preview is up, another position typed before the flight ends, then Close: the map is with you', async () => {
    const t = await setup()
    await t.locate()
    const at = { lng: START.lng, lat: START.lat + north(2000) }
    await previewAndClose(t, async (view) => {
      t.fix(at) // moved on while looking
      await t.wait(SECOND)
      view.tapLocate(t.map)
      await t.wait(200) // the tap's flight has begun
      view.preview(t.map, [FAR.lng + 0.01, FAR.lat], 0)
      await t.wait(SECOND)
    })
    expect(t.state()).toBe('following')
    expect(t.off(at)).toBeLessThan(0.5)
  })

  it('the GPS lost, a preview, a tap on Locate (which there stops looking), then Close: the view from before is back, Locate off', async () => {
    const t = await setup()
    await t.locate()
    const before = t.centre()
    t.lose()
    await t.wait(100)
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map)
      expect(t.state()).toBe('off')
    })
    expect(t.centre().distanceTo(before)).toBeLessThan(0.5)
    expect(t.state()).toBe('off')
  })

  it('Locate off, a preview, a tap on Locate that is refused, then Close: the view from before is back', async () => {
    const t = await setup()
    const before = t.centre()
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map)
      t.refuse()
      await t.wait(100)
      expect(t.state()).toBe('blocked')
    })
    expect(t.centre().distanceTo(before)).toBeLessThan(0.5)
  })

  it('the GPS lost, preview A, a tap on Locate (it stops looking), position B, Close: back to where the map was before Go to, not to A', async () => {
    const t = await setup()
    await t.locate()
    const before = t.centre()
    t.lose()
    await t.wait(100)
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map)
      expect(t.state()).toBe('off')
      view.preview(t.map, [FAR.lng + 0.05, FAR.lat], 0)
      await t.wait(SECOND)
    })
    expect(t.centre().distanceTo(before)).toBeLessThan(0.5)
  })

  it('Locate off, preview A, a tap refused, position B, Close: back to where the map was before Go to', async () => {
    const t = await setup()
    const before = t.centre()
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map)
      t.refuse()
      await t.wait(100)
      view.preview(t.map, [FAR.lng + 0.05, FAR.lat], 0)
      await t.wait(SECOND)
    })
    expect(t.centre().distanceTo(before)).toBeLessThan(0.5)
  })

  it('Locate off, preview A, a tap on Locate, position B while still finding you, Close: back to the view before Go to, still finding; the first fix brings the map to you', async () => {
    const t = await setup()
    const before = t.centre()
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map)
      expect(t.state()).toBe('waiting')
      view.preview(t.map, [FAR.lng + 0.05, FAR.lat], 0)
      await t.wait(SECOND)
      expect(t.state()).toBe('waiting-away')
    })
    expect(t.centre().distanceTo(before)).toBeLessThan(0.5)
    expect(t.state()).toBe('waiting')
    t.fix(START)
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(START)).toBeLessThan(0.5)
    expect(t.map.getZoom()).toBeCloseTo(15, 1)
  })

  it('following at zoom 17, preview A, a tap on Locate (to you, at 15), position B, Close: with you at the tap’s zoom, not 17', async () => {
    const t = await setup()
    await t.locate()
    t.map.zoomTo(17, { duration: 0 })
    await t.wait(SECOND)
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map)
      await t.wait(6 * SECOND)
      expect(t.map.getZoom()).toBeCloseTo(15, 1)
      view.preview(t.map, [FAR.lng + 0.05, FAR.lat], 0)
      await t.wait(SECOND)
    })
    expect(t.state()).toBe('following')
    expect(t.off(START)).toBeLessThan(0.5)
    expect(t.map.getZoom()).toBeCloseTo(15, 1)
  })

  it('Locate off, preview A, a tap (the map flies to you), the GPS lost, position B, Close: with you, not back before Go to', async () => {
    const t = await setup()
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map)
      t.fix(START)
      await t.wait(6 * SECOND)
      expect(t.off(START)).toBeLessThan(0.5)
      t.lose()
      await t.wait(100)
      view.preview(t.map, [FAR.lng + 0.05, FAR.lat], 0)
      await t.wait(SECOND)
    })
    expect(t.off(START)).toBeLessThan(0.5)
    expect(t.map.getZoom()).toBeCloseTo(15, 1)
    expect(t.state()).toBe('lost') // following again, waiting for the GPS
    const next = { lng: START.lng, lat: START.lat + north(40) }
    t.fix(next)
    await t.wait(SECOND)
    expect(t.off(next)).toBeLessThan(0.5)
  })

  it('Locate on and the map dragged away, preview A, a tap (to you), the GPS lost, position B, Close: with you', async () => {
    const t = await setup()
    await t.locate()
    await drag(t.map, 160)
    expect(t.state()).toBe('showing')
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map)
      await t.wait(6 * SECOND)
      expect(t.off(START)).toBeLessThan(0.5)
      t.lose()
      await t.wait(100)
      view.preview(t.map, [FAR.lng + 0.05, FAR.lat], 0)
      await t.wait(SECOND)
    })
    expect(t.off(START)).toBeLessThan(0.5)
  })

  for (const lost of [false, true]) {
    it(`a tap (to you), then a drag${lost ? ' and the GPS lost' : ''}, position B, Close: back to where the drag put the map, the view last chosen`, async () => {
      const t = await setup()
      let dragged: ReturnType<typeof t.centre> | undefined
      await previewAndClose(t, async (view) => {
        view.tapLocate(t.map)
        t.fix(START)
        await t.wait(6 * SECOND)
        await drag(t.map, 160)
        expect(t.state()).toBe('showing')
        if (lost) {
          t.lose()
          await t.wait(100)
          expect(t.state()).toBe('lost-away')
        }
        dragged = t.centre()
        view.preview(t.map, [FAR.lng + 0.05, FAR.lat], 0)
        await t.wait(SECOND)
      })
      expect(t.centre().distanceTo(dragged!)).toBeLessThan(0.5)
    })
  }

  it('two taps (the map to you, then Locate off), position B or not, Close: the map stays with you', async () => {
    for (const typedB of [false, true]) {
      const t = await setup()
      await previewAndClose(t, async (view) => {
        view.tapLocate(t.map)
        t.fix(START)
        await t.wait(6 * SECOND)
        view.tapLocate(t.map) // off
        expect(t.state()).toBe('off')
        if (typedB) {
          view.preview(t.map, [FAR.lng + 0.05, FAR.lat], 0)
          await t.wait(SECOND)
        }
      })
      expect(t.off(START), `B typed: ${typedB}`).toBeLessThan(0.5)
      expect(t.map.getZoom()).toBeCloseTo(15, 1)
    }
  })

  it('zoomed to 17, Locate tapped while still finding, a preview, the first fix, Close: the flight a tap makes, to 15', async () => {
    const t = await setup()
    t.map.jumpTo({ center: [START.lng + east(300), START.lat], zoom: 17 }) // near you, zoomed in (a short flight)
    await t.wait(SECOND)
    t.control.trigger()
    await t.wait(100)
    await previewAndClose(t, async () => {
      t.fix(START)
      await t.wait(SECOND)
      expect(t.state()).toBe('showing')
    })
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(START)).toBeLessThan(0.5)
    expect(t.map.getZoom()).toBeCloseTo(15, 1)
  })

  it('Locate off, preview A, a tap on Locate, Close while still finding you (no B): the view from before Go to, then the first fix brings the map to you at 15', async () => {
    for (const timedOut of [false, true]) {
      const t = await setup()
      const before = t.centre()
      const zoom = t.map.getZoom()
      await previewAndClose(t, async (view) => {
        view.tapLocate(t.map)
        expect(t.state()).toBe('waiting')
        if (timedOut) {
          t.lose() // the first wait runs out: "no fix", still no position ever
          await t.wait(100)
          expect(t.state()).toBe('lost')
        }
      })
      const label = timedOut ? 'after the first wait ran out' : 'still finding'
      expect(t.centre().distanceTo(before), label).toBeLessThan(0.5)
      expect(t.map.getZoom(), label).toBeCloseTo(zoom, 6)
      t.fix(START)
      await t.wait(6 * SECOND)
      expect(t.state(), label).toBe('following')
      expect(t.off(START), label).toBeLessThan(0.5)
      expect(t.map.getZoom(), label).toBeCloseTo(15, 1)
    }
  })

  it('Locate off before: still off', async () => {
    const t = await setup()
    await previewAndClose(t)
    expect(t.state()).toBeUndefined()
    expect(t.control._watchState).toBe('OFF')
  })

  it('moved away before: still away, and the next fix only moves the dot', async () => {
    const t = await setup()
    await t.locate()
    stopFollowing(t.map) // a show (or a drag) before the sheet opened
    await previewAndClose(t)
    expect(t.state()).toBe('showing')
    const there = t.centre()
    t.fix({ lng: START.lng, lat: START.lat + north(30) })
    await t.wait(SECOND)
    expect(t.centre()).toEqual(there)
  })

  it('still finding you before: finding again, and the first fix brings the map to you', async () => {
    const t = await setup()
    t.control.trigger()
    await t.wait(100)
    await previewAndClose(t)
    expect(t.state()).toBe('waiting')
    expect(t.control._watchState).toBe('WAITING_ACTIVE')
    t.fix(START)
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(START)).toBeLessThan(0.5)
  })

  it('still finding you, the first fix while the preview is up, then Close: the map goes to you, and Mark’s offer is the truth', async () => {
    const t = await setup()
    t.control.trigger()
    await t.wait(100)
    const at = { lng: START.lng, lat: START.lat + north(20) }
    await previewAndClose(t, async () => {
      t.fix(at)
      await t.wait(SECOND)
      expect(t.state()).toBe('showing')
    })
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(at)).toBeLessThan(0.5)
    // Following had not reached you: the flight a tap makes, to 15, not a jump at the old zoom.
    expect(t.map.getZoom()).toBeCloseTo(15, 1)
    // A pin marked at the fix: what the Mark sheet offers, with the crosshair
    // taken as on the dot while following (useMark's crosshairAwayM), is what
    // it would offer from where the crosshair really is.
    const pin = { position: [at.lng, at.lat], at: 'gps' as const, reason: 'gps' as const, accuracyM: 5, ageMs: 0 }
    const claimed = t.state() === 'following' ? 0 : t.off(at)
    expect(markOffer(pin, pin, claimed)).toBe(markOffer(pin, pin, t.off(at)))
    expect(markOffer(pin, pin, claimed)).toBeNull() // no "Move it to the crosshair": it is on you
  })

  it('the GPS lost before, or lost while the preview was open: following with no fix, and the next fix brings the map to you', async () => {
    for (const lostBefore of [true, false]) {
      const t = await setup()
      await t.locate()
      if (lostBefore) t.lose()
      await t.wait(100)
      await previewAndClose(t, lostBefore ? undefined : () => t.lose())
      expect(t.state()).toBe('lost')
      expect(t.control._watchState).toBe('ACTIVE_ERROR')
      const next = { lng: START.lng, lat: START.lat + north(300) }
      t.fix(next)
      await t.wait(6 * SECOND)
      expect(t.state()).toBe('following')
      expect(t.off(next)).toBeLessThan(0.5)
    }
  })

  it('following at zoom 17, the GPS lost, a preview closed: the next fix brings the map to you at 17', async () => {
    const t = await setup()
    await t.locate()
    t.map.zoomTo(17, { duration: 0 })
    await t.wait(SECOND)
    t.lose()
    await t.wait(100)
    await previewAndClose(t)
    expect(t.state()).toBe('lost')
    const next = { lng: START.lng, lat: START.lat + north(40) }
    t.fix(next)
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(next)).toBeLessThan(0.5)
    expect(t.map.getZoom()).toBeCloseTo(17, 6)
  })

  it('a tap on Locate while the preview is up, then Close: the map stays with you, following', async () => {
    const t = await setup()
    await t.locate()
    const at = { lng: START.lng, lat: START.lat + north(50) }
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map) // the Locate button: the map flies back to you
      await t.wait(6 * SECOND)
      t.fix(at)
      await t.wait(SECOND)
      expect(t.state()).toBe('following')
    })
    expect(t.state()).toBe('following')
    expect(t.control._watchState).toBe('ACTIVE_LOCK')
    expect(t.off(at)).toBeLessThan(0.5)
    const next = { lng: START.lng, lat: START.lat + north(80) }
    t.fix(next)
    await t.wait(SECOND)
    expect(t.off(next)).toBeLessThan(0.5)
  })

  it('still finding you, a tap on Locate while the preview is up, the first fix, then Close: the map stays with you, following', async () => {
    const t = await setup()
    t.control.trigger()
    await t.wait(100)
    await previewAndClose(t, async (view) => {
      expect(t.state()).toBe('waiting-away')
      view.tapLocate(t.map)
      expect(t.state()).toBe('waiting')
      t.fix(START)
      await t.wait(6 * SECOND)
    })
    expect(t.state()).toBe('following')
    expect(t.off(START)).toBeLessThan(0.5)
  })

  it('a drag while the preview is up (looking around), then Close: the view from before comes back, and the map doesn’t follow', async () => {
    const t = await setup()
    await t.locate()
    const before = t.centre()
    await previewAndClose(t, () => drag(t.map, 120))
    expect(t.centre().distanceTo(before)).toBeLessThan(0.5)
    expect(t.state()).toBe('showing')
    t.fix({ lng: START.lng, lat: START.lat + north(30) })
    await t.wait(SECOND)
    expect(t.centre().distanceTo(before)).toBeLessThan(0.5)
  })

  it('a tap on Locate, then a drag, while the preview is up: Close leaves the map where the drag left it', async () => {
    const t = await setup()
    await t.locate()
    let left: ReturnType<typeof t.centre> | undefined
    await previewAndClose(t, async (view) => {
      view.tapLocate(t.map)
      await t.wait(6 * SECOND)
      await drag(t.map, 120)
      left = t.centre()
    })
    expect(t.state()).toBe('showing')
    expect(t.centre()).toEqual(left)
  })
})

/**
 * MapView's fit for a focus request (showBounds): one the person asked for
 * stops following; the app's own (a map reopened at launch) leaves Locate
 * exactly as it was: left undone while the map follows you (or waits where
 * you were last seen), and shown while Locate is still finding you, the
 * first fix then bringing the map to you.
 */
describe('A fit the app makes by itself', () => {
  const FAR: Fix = { lng: START.lng + east(20_000), lat: START.lat + north(15_000) }
  const farBox = (): [[number, number], [number, number]] => [
    [FAR.lng - 0.2, FAR.lat - 0.1],
    [FAR.lng + 0.2, FAR.lat + 0.1],
  ]

  it('while following: left undone; the map stays with you, following, and Mark’s offer is the truth', async () => {
    for (const reduce of [false, true]) {
      const t = await setup()
      await t.locate()
      reducedMotion.matches = reduce
      showBounds(t.map, farBox(), { padding: 24, maxZoom: 18, duration: 0 }, false)
      await t.wait(100)
      expect(t.state(), `Reduce Motion ${reduce}`).toBe('following')
      expect(t.off(START)).toBeLessThan(0.5)
      const pin = { position: [START.lng, START.lat], at: 'gps' as const, reason: 'gps' as const, accuracyM: 5, ageMs: 0 }
      expect(markOffer(pin, pin, 0)).toBe(markOffer(pin, pin, t.off(START)))
      const next = { lng: START.lng, lat: START.lat + north(30) }
      t.fix(next)
      await t.wait(SECOND)
      expect(t.off(next)).toBeLessThan(0.5)
    }
  })

  it('with the GPS lost while following: left undone; the next fix brings the map to you', async () => {
    const t = await setup()
    await t.locate()
    t.lose()
    await t.wait(100)
    showBounds(t.map, farBox(), { padding: 24, maxZoom: 18, duration: 0 }, false)
    await t.wait(100)
    expect(t.off(START)).toBeLessThan(0.5)
    const next = { lng: START.lng, lat: START.lat + north(30) }
    t.fix(next)
    await t.wait(SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(next)).toBeLessThan(0.5)
  })

  it('cutting off Locate’s first flight: left undone; the map comes in to you at 15', async () => {
    const t = await setup()
    t.control.trigger()
    t.fix(START)
    await t.wait(200) // the flight to you has begun
    showBounds(t.map, farBox(), { padding: 24, maxZoom: 18, duration: 0 }, false)
    await t.wait(6 * SECOND)
    expect(t.state()).toBe('following')
    expect(t.off(START)).toBeLessThan(0.5)
    expect(t.map.getZoom()).toBeCloseTo(15, 1)
  })

  it('never found yet (the first wait ran out): it shows the map, Reduce Motion or not', async () => {
    for (const reduce of [false, true]) {
      const t = await setup()
      t.control.trigger()
      t.lose() // position unavailable before any fix: MapLibre's ACTIVE_ERROR, as for a GPS lost later
      await t.wait(100)
      expect(t.control._watchState).toBe('ACTIVE_ERROR')
      reducedMotion.matches = reduce
      showBounds(t.map, farBox(), { padding: 24, maxZoom: 18, duration: 0 }, false)
      await t.wait(100)
      expect(t.off(FAR), `Reduce Motion ${reduce}`).toBeLessThan(15_000)
      t.fix(START)
      await t.wait(6 * SECOND)
      expect(t.state()).toBe('following')
      expect(t.off(START)).toBeLessThan(0.5)
    }
  })

  it('found, Locate off, on again, and the first wait runs out: never found this time, so it shows the map', async () => {
    const t = await setup()
    await t.locate() // found
    t.control.trigger() // off
    expect(t.state()).toBe('off')
    t.control.trigger() // on again
    t.lose() // no fix this time
    await t.wait(100)
    expect(t.control._watchState).toBe('ACTIVE_ERROR')
    showBounds(t.map, farBox(), { padding: 24, maxZoom: 18, duration: 0 }, false)
    await t.wait(100)
    expect(t.off(FAR)).toBeLessThan(15_000)
  })

  it('still finding you: it shows the map; the first fix brings the map to you at 15 (Reduce Motion or not)', async () => {
    for (const reduce of [false, true]) {
      const t = await setup()
      t.control.trigger()
      await t.wait(100)
      reducedMotion.matches = reduce
      showBounds(t.map, farBox(), { padding: 24, maxZoom: 18, duration: 0 }, false)
      await t.wait(100)
      expect(t.off(FAR), `Reduce Motion ${reduce}`).toBeLessThan(15_000) // it went there
      expect(t.state()).toBe('waiting')
      t.fix(START)
      await t.wait(6 * SECOND)
      expect(t.state()).toBe('following')
      expect(t.off(START)).toBeLessThan(0.5)
      expect(t.map.getZoom()).toBeCloseTo(15, 1)
    }
  })

  it('a fit the person asked for stops following', async () => {
    const t = await setup()
    await t.locate()
    showBounds(t.map, farBox(), { padding: 60, maxZoom: 14, duration: 800 })
    await t.wait(2 * SECOND)
    expect(t.state()).toBe('showing')
  })
})

/**
 * The map fills its box (src/map/map-size.ts), on the installed MapLibre's
 * own map. Seen in the app added to an Android home screen: the box grew
 * (Chrome's address bar gone) after the map was made and before MapLibre's
 * observer first answered, MapLibre throws that answer away, and the canvas
 * stayed 665 px tall in a 721 px box: the crosshair 28 px from the map's
 * own middle, where Mark puts a pin.
 */
describe('The map fills its box', () => {
  /** The observers on the map's box answer, in the order they were made, with one entry each. */
  const answer = (map: MlMap) => {
    const entries = [new (globalThis as unknown as { ResizeObserverEntry: new () => ResizeObserverEntry }).ResizeObserverEntry()]
    for (const o of resizeObservers) if (!o.off && o.target === map.getContainer()) o.callback(entries, {} as ResizeObserver)
  }
  const canvasHeight = (map: MlMap) => parseFloat(map.getCanvas().style.height)

  it('MapLibre alone: a box that grows before its observer first answers is never caught up', async () => {
    const t = await setup()
    t.box.height = 756
    answer(t.map)
    await t.wait(SECOND)
    expect(canvasHeight(t.map)).toBe(700)
    expect(t.map.transform.height).toBe(700)
  })

  it('with keepMapFilled: the canvas and the map’s middle follow the box at once', async () => {
    const t = await setup()
    keepMapFilled(t.map)
    t.box.height = 756
    answer(t.map)
    expect(canvasHeight(t.map)).toBe(756)
    expect(t.map.transform.height).toBe(756)
    // The middle of the box is the map's middle: where the crosshair is is where the readout and Mark are.
    const middle = t.map.unproject([t.box.width / 2, t.box.height / 2])
    expect(middle.distanceTo(t.map.getCenter())).toBeLessThan(0.01)
  })

  it('later changes: MapLibre resizes, keepMapFilled finds nothing left to do (one resize, not two)', async () => {
    const t = await setup()
    keepMapFilled(t.map)
    answer(t.map) // the first answers: MapLibre's thrown away, ours finds the sizes equal
    const resize = vi.spyOn(t.map, 'resize')
    t.box.height = 640
    answer(t.map)
    expect(resize).toHaveBeenCalledTimes(1)
    expect(canvasHeight(t.map)).toBe(640)
  })

  it('Locate keeps following through a resize at the first frame or at load (not a move by hand)', async () => {
    for (const when of ['frame', 'load'] as const) {
      const t = await setup()
      await t.locate()
      keepMapFilled(t.map)
      answer(t.map) // the first answers: nothing to do yet
      t.box.height = 756
      if (when === 'load') t.map.fire('load')
      else await t.wait(50)
      expect(canvasHeight(t.map), when).toBe(756)
      expect(t.state(), when).toBe('following')
      const next = { lng: START.lng, lat: START.lat + north(30) }
      t.fix(next)
      await t.wait(SECOND)
      expect(t.off(next), when).toBeLessThan(0.5)
    }
  })

  it('Locate keeps following through the resize', async () => {
    const t = await setup()
    keepMapFilled(t.map)
    await t.locate()
    expect(t.state()).toBe('following')
    t.box.height = 756
    answer(t.map)
    expect(canvasHeight(t.map)).toBe(756)
    expect(t.state()).toBe('following')
    const next = { lng: START.lng, lat: START.lat + north(30) }
    t.fix(next)
    await t.wait(SECOND)
    expect(t.off(next)).toBeLessThan(0.5)
  })
})

/** The Locate button's words with no fix: "yet" before any position this visit, "now" after one, in both "no fix" states. */
describe('The Locate button with no fix', () => {
  async function title(t: Awaited<ReturnType<typeof setup>>) {
    const React = await import('react')
    const { createRoot } = await import('react-dom/client')
    const { default: MapButtons } = await import('../src/components/MapButtons')
    ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
    const host = document.body.appendChild(document.createElement('div'))
    const root = createRoot(host)
    React.act(() =>
      root.render(
        React.createElement(MapButtons, {
          map: t.map,
          locate: t.state()!,
          onLocate: () => {},
          onLayers: () => {},
          compassSlot: { current: null },
          footSlot: { current: null },
        }),
      ),
    )
    const text = host.querySelector<HTMLButtonElement>('[data-ctl=locate]')!.title
    React.act(() => root.unmount())
    host.remove()
    return text
  }

  it('moved away and lost with no position ever: "yet"; after one: "now"', async () => {
    const finding = await setup()
    finding.control.trigger()
    await finding.wait(100)
    stopFollowing(finding.map) // a preview while still finding
    finding.lose()
    await finding.wait(100)
    expect(finding.state()).toBe('lost-away')
    expect(await title(finding)).toBe('No GPS position yet. Tap to stop looking')

    const found = await setup()
    await found.locate()
    stopFollowing(found.map)
    found.lose()
    await found.wait(100)
    expect(found.state()).toBe('lost-away')
    expect(await title(found)).toBe('No GPS position now. Tap to stop looking')
  })

  it('lost before any position: "yet"; after one: "now"', async () => {
    const never = await setup()
    never.control.trigger()
    never.lose()
    await never.wait(100)
    expect(never.state()).toBe('lost')
    expect(await title(never)).toBe('No GPS position yet. Tap to stop looking')

    const was = await setup()
    await was.locate()
    was.lose()
    await was.wait(100)
    expect(was.state()).toBe('lost')
    expect(await title(was)).toBe('No GPS position now. Tap to stop looking')
  })
})
