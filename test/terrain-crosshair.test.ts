// @vitest-environment jsdom
/**
 * 3D: the readout and what is done at the crosshair are the ground drawn
 * under it, and a place the map is sent to ends up under it once its terrain
 * has come (src/map/ground-under-crosshair.ts), on the installed MapLibre's
 * own map, camera, gestures, location control and 3D step, with a clock the
 * test moves, the map set up as MapView sets it (keepCrosshairOnGround, and
 * the readout from watchCrosshair).
 *
 * The streets' tiles never answer (as on a weak signal): MapLibre's `idle`,
 * which waits for every tile in view, never comes, and the readout must not
 * wait for it. The terrain is a stand-in: MapLibre's own Terrain, set by the
 * 3D button's step, with its heights answered from a made-up height map,
 * nothing until the test says the place's tiles have come (and then as
 * MapLibre is told when a tile comes). Nothing is drawn (WebGL is a stand-in),
 * so "the ground drawn under the crosshair" is found here from MapLibre's
 * camera alone: where the line of sight through the middle of the screen
 * first meets the height map as drawn, followed metre by metre.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GeolocateControl, LngLat, Map as MlMap } from 'maplibre-gl'
import type { Position } from 'geojson'
import type { CrosshairSight } from '../src/map/ground-under-crosshair'

// What jsdom lacks and MapLibre asks for (as test/locate-follow.test.ts).
class StandInWorker {
  postMessage() {}
  addEventListener() {}
  removeEventListener() {}
  terminate() {}
}
vi.stubGlobal('ResizeObserverEntry', class {})
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe() {}
    unobserve() {}
    disconnect() {}
  },
)
vi.stubGlobal('Worker', StandInWorker)
vi.stubGlobal('ImageData', class { constructor(public data: unknown, public width = 0, public height = 0) {} })
const mediaQuery = () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} })
vi.stubGlobal('matchMedia', () => mediaQuery())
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
  const gl: Record<string, unknown> = new Proxy(known, {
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
  // 3D's own framebuffers (MapLibre's location dot asks the terrain what is under it).
  known.checkFramebufferStatus = () => gl.FRAMEBUFFER_COMPLETE
  return gl
}

/** Made up: a place at sea level, and one in the mountains (the master's typed position). */
const SEA: Position = [-123.37, 48.43]
const HIGH: Position = [-114.9412, 49.6832]
/** What the 3D button sets (MapButtons.tsx, checked below). */
const TERRAIN = { source: 'terrain', exaggeration: 1.3 }
const PITCH = 55
const M_PER_DEG_LAT = 111_320
const mPerDegLng = (lat: number) => M_PER_DEG_LAT * Math.cos((lat * Math.PI) / 180)
/** Metres north and east of a place, as a position. */
const offset = ([lng, lat]: Position, northM: number, eastM = 0): Position => [lng + eastM / mPerDegLng(lat), lat + northM / M_PER_DEG_LAT]
/** Metres between two nearby positions. */
const apart = (a: Position, b: Position) => Math.hypot((a[0] - b[0]) * mPerDegLng(a[1]), (a[1] - b[1]) * M_PER_DEG_LAT)
/** Metres south of HIGH. */
const southOf = (lat: number) => (HIGH[1] - lat) * M_PER_DEG_LAT

/** Ground heights in metres, before 3D's stretch. */
type HeightMap = (lng: number, lat: number) => number
/** A broad hill around HIGH, 1,500 m at the top, gentle everywhere (nothing hides anything): 0 far away. */
const hill: HeightMap = (lng, lat) => 1500 * Math.exp(-((apart([lng, lat], HIGH) / 12_000) ** 2))
/**
 * A valley with a ridge on its south side: HIGH at 600 m on the valley floor,
 * the crest 1,800 m up, 700 m south of it, slopes of 45°. From the south at
 * the 3D tilt the ridge hides the valley floor.
 */
const ridge: HeightMap = (_lng, lat) => Math.max(600, 1800 - Math.abs(southOf(lat) - 700))
/** HIGH at 600 m, and a bank 100 m high starting 40 m south of it (45°): it hides HIGH by some tens of metres. */
const bank: HeightMap = (_lng, lat) => 600 + Math.min(100, Math.max(0, southOf(lat) - 40))
/**
 * HIGH at 600 m in a valley, and 1.5 km south of it a fin 1,000 m high with
 * 73° sides, flat valley floor either side: the line of sight passes it only
 * about 125 m wide, the steps along it must be short enough not to skip it.
 */
const fin: HeightMap = (_lng, lat) => 600 + Math.max(0, 1000 - Math.abs(southOf(lat) - 1500) * Math.tan((73 * Math.PI) / 180))
/** Ground rising northwards, 300 m a kilometre (17°), 1,000 m at HIGH. */
const slope: HeightMap = (_lng, lat) => Math.max(0, 1000 - 0.3 * southOf(lat))
/**
 * HIGH at 600 m, and a bank 300 m high from 40 m south of it, at 60°, flat
 * on top: from the south at the 3D tilt it hides HIGH; zoomed in close the
 * camera, 330 m back, would be inside it.
 */
const steepBank: HeightMap = (_lng, lat) => 600 + Math.min(300, Math.max(0, southOf(lat) - 40) * Math.tan((60 * Math.PI) / 180))
/**
 * HIGH at 600 m at the foot of a valley side that steepens as it climbs
 * south (to 1,600 m 1.3 km south of HIGH, flat above): from the south the
 * place is in plain view, and zoomed in close the camera, a kilometre back,
 * would be inside the slope.
 */
/**
 * HIGH at 600 m, and a narrow ridge `peak` metres south of it, its sides at
 * 70° and `half` metres each way: the line of sight to HIGH meets its side
 * towards the camera (H + 2.75 peak) / 3.29 metres short of HIGH.
 */
const ridgeAt = (peak: number, half: number): HeightMap => (_lng, lat) =>
  600 + Math.max(0, (half - Math.abs(southOf(lat) - peak)) * Math.tan((70 * Math.PI) / 180))
const valleySide: HeightMap = (_lng, lat) => 600 + Math.min(1000, 0.0006 * Math.max(0, southOf(lat)) ** 2)

let maplibregl: typeof import('maplibre-gl')
let mod: typeof import('../src/map/ground-under-crosshair')
let hp: typeof import('../src/map/hidden-place')
let watchLocate: typeof import('../src/map/locate').watchLocate
let GoToView: typeof import('../src/map/go-to-view').GoToView
let placeMark: typeof import('../src/lib/mark').placeMark
let current: MlMap | null = null

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] })
  HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string) {
    return type.startsWith('webgl') ? fakeGl(this) : null
  } as never
  maplibregl = (await import('maplibre-gl')).default
  mod = await import('../src/map/ground-under-crosshair')
  hp = await import('../src/map/hidden-place')
  ;({ watchLocate } = await import('../src/map/locate'))
  ;({ GoToView } = await import('../src/map/go-to-view'))
  ;({ placeMark } = await import('../src/lib/mark'))
  maplibregl.addProtocol('standin-dem', () => new Promise(() => {}))
})

afterAll(() => {
  current?.remove()
  maplibregl.removeProtocol('standin-dem')
  vi.useRealTimers()
})

beforeEach(() => {
  current?.remove()
  current = null
  document.body.innerHTML = ''
})

/**
 * The stand-in terrain: its heights, whether they have come, how much higher
 * the tiles on screen are drawn, and what MapLibre's pick of the crosshair's
 * pixel finds: 'drawn' (what the height map draws there, MapLibre's way:
 * nothing nearer than its near plane, no slope's underside), 'none' (no
 * ground drawn there at all), or a place (as a wall at a tile's edge would
 * give). How many times it was asked.
 */
type Ground = { map: HeightMap; come: boolean; extra: number; pick: 'drawn' | 'none' | 'throws' | 'nan' | Position; picks: number }

/**
 * A phone-sized map as MapView makes it (keepCrosshairOnGround, and the
 * readout from watchCrosshair), its Locate control, and a GPS the test drives.
 * `before` runs on the map before the app's own steps (a stand-in MapLibre).
 */
async function setup(opts: { before?: (map: MlMap) => void } = {}) {
  let watch: PositionCallback | null = null
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { watchPosition: (ok: PositionCallback) => ((watch = ok), 1), clearWatch: () => {} },
  })
  const container = document.createElement('div')
  Object.defineProperty(container, 'clientWidth', { get: () => 390 })
  Object.defineProperty(container, 'clientHeight', { get: () => 700 })
  // Its place on the page (Go to's preview measures how much of it the sheet covers).
  container.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 390, bottom: 700, width: 390, height: 700, toJSON() {} })
  document.body.append(container)
  const map = new maplibregl.Map({
    container,
    style: {
      version: 8,
      sources: {
        // Its tiles never answer (the stand-in worker): the map never goes idle.
        streets: { type: 'vector', tiles: ['https://tiles.example.test/{z}/{x}/{y}.pbf'], maxzoom: 14 },
        // Its tiles never come by themselves: the test says when they have (terrainComes).
        terrain: { type: 'raster-dem', tiles: ['standin-dem://{z}/{x}/{y}'], tileSize: 256, maxzoom: 15, encoding: 'terrarium' },
      },
      layers: [{ id: 'water', type: 'fill', source: 'streets', 'source-layer': 'water' }],
    },
    center: SEA as [number, number],
    zoom: 13,
    maxPitch: 70,
    attributionControl: false,
  })
  current = map
  opts.before?.(map)
  // In MapView's order: the readout first, then the camera.
  const readouts: Position[] = []
  const sights: CrosshairSight[] = []
  mod.watchCrosshair(map, (at, sight) => {
    readouts.push(at)
    sights.push(sight)
  })
  const undo = mod.keepCrosshairOnGround(map)
  let idles = 0
  map.on('idle', () => idles++)
  const control: GeolocateControl = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true, timeout: 20_000 },
    trackUserLocation: true,
  })
  watchLocate(control, map, () => {}, () => {})
  await vi.advanceTimersByTimeAsync(200)
  const ground: Ground = { map: hill, come: false, extra: 0, pick: 'drawn', picks: 0 }
  const t = {
    map,
    control,
    ground,
    undo,
    idles: () => idles,
    wait: (ms: number) => vi.advanceTimersByTimeAsync(ms),
    /** Until the map stops moving. */
    async settle() {
      for (let i = 0; i < 60 && (i === 0 || map.isMoving()); i++) await t.wait(500)
      expect(map.isMoving()).toBe(false)
    },
    /** The 3D button: hills raised, the map tilted (MapButtons.tsx, toggleTerrain). */
    async threeD() {
      map.setTerrain(TERRAIN)
      standInTerrain(map, ground)
      map.easeTo({ pitch: PITCH, duration: 500 })
      await t.wait(1000)
    },
    /** The place's terrain tiles come: MapLibre hears of a terrain tile, as it does when one loads, and nothing else. */
    async terrainComes() {
      ground.come = true
      const tile = map.terrain.tileManager.getRenderableTiles().find(Boolean)
      expect(tile, 'a terrain tile on screen to stand for the one that came').toBeTruthy()
      map.style.fire(new maplibregl.Event('data', { dataType: 'source', sourceId: 'terrain', tile: { tileID: tile!.tileID } }))
      await t.wait(100)
    },
    /** A double tap (a double click) at a point of the map: MapLibre's own zoom about it. */
    doubleTap(x: number, y: number) {
      map.getCanvas().dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: x, clientY: y }))
    },
    /** A position from the phone. */
    fix: ([lng, lat]: Position) => watch!({ coords: { longitude: lng, latitude: lat, accuracy: 5 }, timestamp: Date.now() } as GeolocationPosition),
    /** Where the crosshair is: the middle of the map's box. */
    crosshair: () => map.transform.centerPoint,
    /** How far from the crosshair a place is drawn, in px (on the ground, its height stretched as 3D draws it). */
    drawnFromCrosshairPx(p: Position) {
      const q = map.project(p as [number, number])
      const c = t.crosshair()
      return Math.hypot(q.x - c.x, q.y - c.y)
    },
    /** The middle of the map. */
    middle: (): Position => [map.getCenter().lng, map.getCenter().lat],
    /** What the readout shows now (MapView: watchCrosshair, then formatCoord). */
    readout: () => readouts.at(-1)!,
    /** What the line of sight meets, as the readout was last told. */
    sight: () => sights.at(-1)!,
    /** How many times the readout has been told. */
    told: () => readouts.length,
    /** A pin dropped at the crosshair now: Mark, and Pin at the crosshair, with location off (useMark.tsx placeNow; MapView). */
    pin: (): Position | null => {
      const crosshair = mod.crosshairGround(map)
      return crosshair && placeMark({ crosshair, fix: null, ageMs: null, location: 'off' }).position
    },
    /** Metres on the ground to a pixel at the middle, at this zoom (MapLibre's 512 px world). */
    metresPerPx: () => (40_075_016.686 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom()),
    /** The ground drawn under the crosshair, found from MapLibre's camera and the height map alone. */
    drawnGround: () => groundUnderCrosshair(map, ground)!,
    /**
     * The readout and a pin dropped now are the ground drawn under the crosshair,
     * within 2 px; and, where MapLibre's own heights are the ones drawn, the
     * readout is drawn at the crosshair (map.project, by MapLibre's heights).
     */
    onGround(why = '') {
      const g = t.drawnGround()!
      expect(g, `ground drawn ${why}`).toBeTruthy()
      const tol = 2 * t.metresPerPx()
      expect(apart(t.readout(), g), `readout ${why}`).toBeLessThan(tol)
      expect(apart(t.pin()!, g), `pin ${why}`).toBeLessThan(tol)
      if (!ground.extra) expect(t.drawnFromCrosshairPx(t.readout()), `readout drawn ${why}`).toBeLessThan(2)
    },
  }
  return t
}

/**
 * MapLibre's Terrain, its heights answered from the height map (stretched, as
 * MapLibre's own are): nothing until the place's tiles have come. The tiles on
 * screen are drawn `extra` metres higher than MapLibre's lookup for a place's
 * own height gives (as tiles of another zoom can be).
 */
function standInTerrain(map: MlMap, ground: Ground) {
  const terrain = map.terrain
  const up = (lng: number, lat: number, extra = 0) => (ground.come ? (ground.map(lng, lat) + extra) * terrain.exaggeration : 0)
  terrain.getElevationForLngLatZoom = (ll: LngLat) => up(ll.lng, ll.lat)
  terrain.getElevation = (tileID, x, y, extent = 8192) => {
    const n = 2 ** tileID.canonical.z
    const mx = (tileID.canonical.x + x / extent) / n + tileID.wrap
    const my = (tileID.canonical.y + y / extent) / n
    const lat = (360 / Math.PI) * Math.atan(Math.exp(((180 - my * 360) * Math.PI) / 180)) - 90
    return up(mx * 360 - 180, lat, ground.extra)
  }
  // The lowest ground of a place's tile: below the place (used for how near the camera may draw).
  terrain.getMinTileElevationForLngLatZoom = (ll: LngLat) => 0.8 * up(ll.lng, ll.lat)
  terrain.getMinMaxElevation = () => ({ minElevation: 0, maxElevation: ground.come ? 2000 * terrain.exaggeration : 0 })
  // MapLibre's own pick of a pixel (WebGL is a stand-in here): the crosshair's as `ground.pick` says; any other
  // pixel (MapLibre's own asks: a double tap's point, the location dot) as the stand-in WebGL leaves it.
  const own = terrain.pointCoordinate.bind(terrain)
  terrain.pointCoordinate = ((p: Parameters<typeof own>[0]) => {
    const c = map.transform.centerPoint
    if (Math.hypot(p.x - c.x, p.y - c.y) > 0.5) return own(p)
    ground.picks++
    // As 5.24 does: nothing read back unless the terrain's depth was marked to be drawn again first.
    const facilitator = (map as unknown as { painter: { terrainFacilitator: { depthDirty: boolean } } }).painter.terrainFacilitator
    const fresh = facilitator.depthDirty
    facilitator.depthDirty = false
    if (!fresh) return null
    if (ground.pick === 'throws') throw new Error('context lost')
    if (ground.pick === 'nan') return { x: Number.NaN, y: Number.NaN, z: 0 }
    const at = ground.pick === 'drawn' ? groundUnderCrosshair(map, ground) : ground.pick === 'none' ? null : ground.pick
    return at && maplibregl.MercatorCoordinate.fromLngLat(at as [number, number])
  }) as never
}

/**
 * The ground drawn under the crosshair: where the line of sight through it,
 * from MapLibre's camera (its place and height) through the middle of the map
 * at the middle's height, first meets the height map (stretched) from
 * outside, metre by metre along the ground, as MapLibre draws: from its near
 * plane on (a fiftieth of the screen's height from the camera), and the
 * ground only from above (a stretch of the line inside the ground, from the
 * near plane, draws nothing). Null where it never does. Independent of
 * crosshairGround's own way of finding it.
 */
function groundUnderCrosshair(map: MlMap, ground: Ground): Position | null {
  const tr = map.transform
  const cam = tr.getCameraLngLat()
  const camUp = tr.getCameraAltitude()
  const mid = map.getCenter()
  const from: Position = [cam.lng, cam.lat]
  const to: Position = [mid.lng, mid.lat]
  const run = apart(from, to)
  const fall = (camUp - tr.elevation) / run
  const height = (p: Position) => (ground.come ? (ground.map(p[0], p[1]) + ground.extra) * 1.3 : 0)
  // The near plane, along the ground: 1/50 of the screen's height, over the camera's distance to the middle in px.
  const nearM = ((700 / 50) / tr.cameraToCenterDistance) * run
  let inside = true
  for (let d = Math.ceil(nearM); d < 3 * run; d += 1) {
    const f = d / run
    const p: Position = [from[0] + f * (to[0] - from[0]), from[1] + f * (to[1] - from[1])]
    const under = camUp - fall * d <= height(p)
    if (under && !inside) return p
    inside = under && inside
  }
  return null
}

describe('3D, after a Go to a place 1,500 m up whose terrain had not come', () => {
  it('once it comes, the place is under the crosshair, the readout is it exactly and the ground drawn there, and a pin dropped there lands on it', async () => {
    const t = await setup()
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    // Not come yet: drawn flat, and the readout is what the crosshair is over.
    expect(t.readout()).toEqual(t.middle())
    expect(apart(t.readout(), HIGH)).toBeLessThan(0.5)
    t.onGround('before')

    await t.terrainComes()
    // The asked position is drawn under the crosshair, the readout gives it exactly, as typed…
    expect(t.drawnFromCrosshairPx(HIGH)).toBeLessThan(2)
    expect(t.readout()).toEqual(t.middle())
    expect(apart(t.readout(), HIGH)).toBeLessThan(0.5)
    // …and it is the ground the crosshair is drawn over; so is a pin dropped there.
    t.onGround('after')
    expect(t.idles()).toBe(0)
  })

  it('a tap on Zoom out after it keeps the crosshair on the ground, the terrain come before the zoom or during it', async () => {
    for (const comes of ['before', 'during'] as const) {
      const t = await setup()
      await t.threeD()
      new GoToView().goTo(t.map, HIGH)
      await t.wait(1000)
      if (comes === 'before') await t.terrainComes()
      t.map.zoomOut()
      if (comes === 'during') {
        await t.wait(200)
        await t.terrainComes()
      }
      await t.wait(1500)
      expect(t.map.getZoom(), comes).toBeCloseTo(12, 6)
      expect(t.drawnFromCrosshairPx(HIGH), comes).toBeLessThan(2)
      expect(apart(t.readout(), HIGH), comes).toBeLessThan(0.5)
      t.onGround(comes)
    }
  })

  it('where the terrain has already come, the camera rises with the ground on the way, and the place is under the crosshair when the move ends', async () => {
    const t = await setup()
    await t.threeD()
    t.ground.come = true // been there before: its tiles are held
    const frames: { up: number; least: number }[] = []
    t.map.on('move', () => frames.push({ up: t.map.transform.elevation, least: t.map.transform.minElevationForCurrentTile }))
    let atEnd = Infinity
    t.map.once('moveend', () => (atEnd = t.drawnFromCrosshairPx(HIGH)))
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    const top = hill(HIGH[0], HIGH[1]) * 1.3
    // Up on the way, not in one step after the move…
    expect(frames.some((f) => f.up > 0.2 * top && f.up < 0.8 * top)).toBe(true)
    expect(atEnd).toBeLessThan(2)
    expect(t.map.transform.elevation).toBeCloseTo(top, 0)
    // …and how low the ground can be (for how near the camera draws) with it, the ground eased to.
    expect(frames.at(-1)!.least).toBeCloseTo(0.8 * top, 0)
  })
})

describe('the readout, with the streets never answering (no idle)', () => {
  it('follows the terrain arriving at rest: a hidden place’s readout becomes the slope in front, with no move and no idle', async () => {
    const t = await setup()
    t.ground.map = ridge
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    expect(t.readout()).toEqual(t.middle())
    await t.terrainComes()
    // The ridge now stands in front of the place: the readout is its slope, at once.
    expect(apart(t.drawnGround(), HIGH)).toBeGreaterThan(300)
    t.onGround()
    expect(t.idles()).toBe(0)
  })

  it('a double tap off the middle zooms in about the finger: the camera eases to the ground where the middle ends, no step after, and the readout and a pin are that ground', async () => {
    for (const [name, ground] of [['slope', slope], ['ridge', ridge], ['hill', hill]] as const) {
      const t = await setup()
      t.ground.map = ground
      await t.threeD()
      new GoToView().goTo(t.map, HIGH)
      await t.wait(1000)
      await t.terrainComes()
      const before = t.middle()
      let atEnd: { up: number; middle: Position } | null = null
      t.map.once('moveend', () => (atEnd = { up: t.map.transform.elevation, middle: t.middle() }))
      t.doubleTap(120, 260)
      await t.wait(50)
      expect(t.map.isMoving(), name).toBe(true)
      await t.wait(600)
      expect(atEnd, name).not.toBeNull()
      const end = atEnd!
      expect(t.map.getZoom(), name).toBeCloseTo(14, 6)
      expect(apart(end.middle, before), name).toBeGreaterThan(50)
      // Settled: the height is what it was when the move ended (MapLibre's own, for the middle), within a metre.
      expect(Math.abs(t.map.transform.elevation - end.up), name).toBeLessThan(1)
      t.onGround(name)
      expect(t.idles()).toBe(0)
    }
  })

  it('Go to’s preview (the place shown below its sheet) ends where it is drawn: no step after', async () => {
    const t = await setup()
    t.ground.map = slope
    await t.threeD()
    new GoToView().goTo(t.map, offset(HIGH, -3000))
    await t.wait(1000)
    await t.terrainComes()
    let up = NaN
    t.map.once('moveend', () => (up = t.map.transform.elevation))
    new GoToView().preview(t.map, HIGH, 400)
    await t.wait(1000)
    // The place is shown below the sheet (200 px under the middle), the middle on higher ground beyond it.
    expect(t.map.project(HIGH as [number, number]).y - t.crosshair().y).toBeGreaterThan(150)
    expect(Math.abs(t.map.transform.elevation - up)).toBeLessThan(1)
    t.onGround()
  })
})

describe('3D, Locate following you to a place 1,500 m up', () => {
  it('once the terrain comes the dot is under the crosshair, and stays there fix after fix', async () => {
    const t = await setup()
    await t.threeD()
    const here = offset(HIGH, -300, 200)
    t.control.trigger()
    t.fix(here)
    // MapLibre's flight to you, from the coast to the mountains: some seconds.
    await t.settle()
    expect(t.control._watchState).toBe('ACTIVE_LOCK')
    await t.terrainComes()
    // The dot is MapLibre's marker at the fix, drawn on the ground (map.project, as its marker is placed).
    expect(t.drawnFromCrosshairPx(here)).toBeLessThan(2)
    expect(apart(t.readout(), here)).toBeLessThan(0.5)
    t.onGround()
    for (const north of [200, 400]) {
      const next = offset(here, north)
      t.fix(next)
      await t.wait(1000)
      expect(t.drawnFromCrosshairPx(next), `${north} m on`).toBeLessThan(2)
      t.onGround(`${north} m on`)
    }
  })
})

describe('3D, a place hidden behind nearer ground', () => {
  it('after a Go to there, the readout and a pin at the crosshair are the slope the crosshair is drawn on, not the hidden place', async () => {
    const t = await setup()
    t.ground.map = ridge
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    await t.terrainComes()
    // The camera looks at the place asked for (the middle of the map is it)…
    expect(apart(t.middle(), HIGH)).toBeLessThan(0.5)
    // …but the ridge stands in front: the crosshair is drawn on its slope, hundreds of metres short.
    const drawn = t.drawnGround()
    expect(apart(drawn, HIGH)).toBeGreaterThan(300)
    expect(drawn[1]).toBeLessThan(HIGH[1])
    t.onGround()
  })

  it('hidden by only some tens of metres (a bank just in front): still the bank, not the place', async () => {
    const t = await setup()
    t.ground.map = bank
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    await t.terrainComes()
    const px = apart(t.drawnGround(), HIGH) / t.metresPerPx()
    expect(px).toBeGreaterThan(4)
    expect(px).toBeLessThan(40)
    t.onGround()
  })

  it('a narrow fin between the camera and the place: met, not stepped over', async () => {
    const t = await setup()
    t.ground.map = fin
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    await t.terrainComes()
    expect(southOf(t.drawnGround()[1])).toBeGreaterThan(1000)
    t.onGround()
  })

  it('the tiles on screen drawn higher than MapLibre’s own height for the middle: the ground as drawn', async () => {
    const t = await setup()
    t.ground.extra = 40
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    await t.terrainComes()
    expect(apart(t.drawnGround(), HIGH)).toBeGreaterThan(3 * t.metresPerPx())
    t.onGround()
  })

  it('the tiles on screen a metre or two higher than MapLibre’s height for the middle: the place still reads back exactly as typed', async () => {
    const t = await setup()
    t.ground.extra = 3
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    await t.terrainComes()
    const off = apart(t.drawnGround(), HIGH)
    expect(off).toBeGreaterThan(1)
    expect(off).toBeLessThan(t.metresPerPx())
    expect(t.readout()).toEqual(t.middle())
    expect(t.pin()).toEqual(t.middle())
    t.onGround()
  })

  it('finds it in a few dozen height lookups', async () => {
    const t = await setup()
    t.ground.map = ridge
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    await t.terrainComes()
    let lookups = 0
    const terrain = t.map.terrain
    for (const name of ['getElevation', 'getElevationForLngLatZoom'] as const) {
      const was = terrain[name] as (...a: unknown[]) => number
      terrain[name] = ((...a: unknown[]) => (lookups++, was(...a))) as never
    }
    mod.crosshairGround(t.map)
    expect(lookups).toBeGreaterThan(5)
    expect(lookups).toBeLessThan(200)
  })
})

describe('the flat map', () => {
  it('is as it was: the readout is the middle of the map, exactly, after a Go to and a zoom; nothing is worked out at rest', async () => {
    const t = await setup()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    t.map.zoomOut()
    await t.wait(1000)
    expect(t.readout()).toEqual(t.middle())
    expect(apart(t.readout(), HIGH)).toBeLessThan(0.5)
    expect(t.map.transform.elevation).toBe(0)
    expect(t.drawnFromCrosshairPx(HIGH)).toBeLessThan(0.5)
    const getCenter = vi.spyOn(t.map, 'getCenter')
    t.map.triggerRepaint()
    await t.wait(200)
    expect(getCenter).not.toHaveBeenCalled()
  })

  it('3D off again: back to the flat map, the place under the crosshair', async () => {
    const t = await setup()
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    await t.terrainComes()
    t.map.setTerrain(null)
    t.map.easeTo({ pitch: 0, duration: 500 })
    await t.wait(1000)
    expect(t.map.transform.elevation).toBe(0)
    expect(t.readout()).toEqual(t.middle())
    expect(t.drawnFromCrosshairPx(HIGH)).toBeLessThan(0.5)
  })
})

describe('3D, zoomed in close: the camera stood on a slope', () => {
  /** 3D on, Go to HIGH over this ground (come), then + until MapLibre stands the camera on the slope (it tilts it less). */
  async function standOnSlope(map: HeightMap, taps: number) {
    const t = await setup()
    t.ground.map = map
    await t.threeD()
    t.ground.come = true
    new GoToView().goTo(t.map, HIGH)
    await t.settle()
    for (let i = 0; i < taps; i++) {
      t.map.zoomIn()
      await t.settle()
    }
    const tr = t.map.transform
    const cam = tr.getCameraLngLat()
    expect(t.map.getPitch(), 'tilted less by MapLibre').toBeLessThan(PITCH)
    expect(Math.abs(tr.getCameraAltitude() - map(cam.lng, cam.lat) * 1.3), 'the camera on the slope').toBeLessThan(2)
    return t
  }

  it('the place in plain view below it: the readout and a pin are the place, exactly (MapLibre draws it; not the camera’s own spot)', async () => {
    const t = await standOnSlope(valleySide, 2)
    expect(apart(t.readout(), HIGH)).toBeLessThan(0.5)
    expect(apart(t.pin()!, HIGH)).toBeLessThan(0.5)
    // (The line of sight meets the slope at the camera: MapLibre's pick was asked.)
    expect(t.ground.picks).toBeGreaterThan(0)
    expect(t.sight()).toMatchObject({ hidden: false, tooClose: false })
    t.onGround()
    expect(hp.placeSeen(t.map, HIGH)).toBe('in-view')
  })

  it('a hidden place seen from inside the bank in front (its underside not drawn): the readout and a pin are the ground drawn there', async () => {
    const t = await standOnSlope(steepBank, 4)
    t.onGround()
    expect(t.sight().tooClose).toBe(false)
  })

  it('what MapLibre draws there is the wall at a tile’s edge: the readout and a pin are where it stands', async () => {
    const t = await standOnSlope(steepBank, 4)
    const wall = offset(HIGH, -250)
    t.ground.pick = wall
    t.map.triggerRepaint()
    await t.wait(100)
    expect(apart(t.readout(), wall)).toBeLessThan(0.5)
    expect(apart(t.pin()!, wall)).toBeLessThan(0.5)
    expect(t.sight()).toMatchObject({ hidden: true, tooClose: false })
  })

  it('MapLibre’s pick throws, or gives no number: too close, no position to save', async () => {
    for (const pick of ['throws', 'nan'] as const) {
      const t = await standOnSlope(steepBank, 4)
      t.ground.pick = pick
      t.map.triggerRepaint()
      await t.wait(100)
      expect(t.sight().tooClose, pick).toBe(true)
      expect(mod.crosshairGround(t.map), pick).toBeNull()
      expect(t.pin(), pick).toBeNull()
    }
  })

  it('nothing of the ground drawn under the crosshair: too close; no position to save; zoomed out, the ground again', async () => {
    const t = await standOnSlope(steepBank, 4)
    t.ground.pick = 'none'
    t.map.triggerRepaint()
    await t.wait(100)
    expect(t.sight()).toMatchObject({ tooClose: true })
    expect(mod.crosshairGround(t.map)).toBeNull()
    expect(t.pin()).toBeNull()
    expect(hp.placeSeen(t.map, HIGH)).toBe('too-close')
    // Told, though its ground (the middle) is the one it was told before: drawn there, and now not.
    t.ground.pick = 'drawn'
    t.map.triggerRepaint()
    await t.wait(100)
    expect(t.sight().tooClose).toBe(false)
    t.ground.pick = 'none'
    t.map.zoomOut()
    await t.settle()
    expect(t.sight().tooClose).toBe(false)
    t.onGround('zoomed out')
  })
})

describe('MapLibre’s pick is asked only nearer than it draws', () => {
  /** Where its near plane is, as a part of the way from the camera to the middle (the screen's height / 50, in fact). */
  const nearAt = (map: MlMap, part: number) => Object.defineProperty(map.transform, 'nearZ', { configurable: true, get: () => part * map.transform.cameraToCenterDistance })

  it('in plain views it is never asked (each ask draws the terrain once more)', async () => {
    for (const map of [hill, ridge, bank, fin, slope]) {
      const t = await setup()
      t.ground.map = map
      await t.threeD()
      t.ground.come = true
      new GoToView().goTo(t.map, HIGH)
      await t.settle()
      t.map.zoomOut()
      await t.settle()
      expect(t.ground.picks).toBe(0)
    }
  })

  it('the line of sight meets the ground short of the near plane: what the pick finds; past it, the line of sight’s ground, the pick not asked', async () => {
    const t = await setup()
    t.ground.map = ridge
    await t.threeD()
    t.ground.come = true
    new GoToView().goTo(t.map, HIGH)
    await t.settle()
    const met = t.readout()
    // The ridge is met some way along: put the near plane a little past it (as at 4 times nearer… or further), then short of it.
    const tr = t.map.transform
    const cam = tr.getCameraLngLat()
    const part = apart([cam.lng, cam.lat], met) / apart([cam.lng, cam.lat], t.middle())
    const elsewhere = offset(HIGH, -900)
    t.ground.pick = elsewhere
    nearAt(t.map, Math.min(0.99, part * 1.15))
    t.map.triggerRepaint()
    await t.wait(100)
    expect(apart(t.readout(), elsewhere)).toBeLessThan(0.5)
    const asked = t.ground.picks
    expect(asked).toBeGreaterThan(0)
    nearAt(t.map, part / 1.15)
    t.map.triggerRepaint()
    await t.wait(100)
    expect(apart(t.readout(), met)).toBeLessThan(0.5)
    expect(t.ground.picks).toBe(asked)
  })
})

describe('as a move ends', () => {
  it('in 3D the readout is the frame then drawn: the height set at once, though the place’s terrain came after the move’s last height', async () => {
    const t = await setup()
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    // The terrain comes as the move's last frame is set (the middle at the place): after the move has worked out
    // its last height, with none of its frames left to ease to it.
    const comes = () => {
      if (apart(t.middle(), HIGH) > 0.01) return
      t.ground.come = true
      t.map.off('move', comes)
    }
    t.map.on('move', comes)
    let atEnd: Position | null = null
    let upAtEnd = NaN
    t.map.once('moveend', () => {
      atEnd = t.readout()
      upAtEnd = t.map.transform.elevation
    })
    await t.settle()
    expect(upAtEnd).toBeCloseTo(hill(HIGH[0], HIGH[1]) * 1.3, 0)
    expect(atEnd).toEqual(t.readout())
    t.onGround()
  })

  it('on the flat map the readout is exact once the move ends, the last frame within 150 ms of the frame read before it', async () => {
    const t = await setup()
    t.map.easeTo({ center: offset(SEA, 2000) as [number, number], duration: 400 })
    await t.settle()
    const end = t.middle()
    expect(t.readout()).toEqual(end)
    // (What was read while moving was not where it ended.)
    expect(apart(t.readout(), offset(SEA, 2000))).toBeLessThan(0.01)
  })
})

describe('while the map moves', () => {
  it('the readout is worked out at most every 150 ms, in 3D as on the flat map (not at each frame drawn)', async () => {
    for (const threeD of [false, true]) {
      const t = await setup()
      if (threeD) {
        await t.threeD()
        t.ground.come = true
        await t.wait(300)
      }
      const before = t.told()
      t.map.easeTo({ center: offset(SEA, 5000, 3000) as [number, number], duration: 1500 })
      await t.wait(1400)
      expect(t.map.isMoving(), String(threeD)).toBe(true)
      const during = t.told() - before
      expect(during, `3D ${threeD}`).toBeGreaterThan(4)
      expect(during, `3D ${threeD}`).toBeLessThanOrEqual(Math.ceil(1400 / 150) + 1)
    }
  })

  it('an easeTo that turns, tilts or pads the map as it zooms about a point eases the camera to the ground where its middle ends', async () => {
    const changes = [{ pitch: 30 }, { bearing: 60 }, { padding: { top: 250, bottom: 0, left: 0, right: 0 } }]
    for (const change of changes) {
      const t = await setup()
      t.ground.map = slope
      await t.threeD()
      t.ground.come = true
      new GoToView().goTo(t.map, HIGH)
      await t.settle()
      let last = NaN
      const onMove = () => (last = t.map.transform.elevation)
      t.map.on('move', onMove)
      t.map.easeTo({ zoom: t.map.getZoom() + 1, around: t.map.unproject([120, 260]), duration: 400, ...change })
      await t.settle()
      t.map.off('move', onMove)
      // The move's last frame is drawn at the height of the ground at the middle where it ended: nothing steps after.
      const c = t.map.getCenter()
      expect(Math.abs(last - slope(c.lng, c.lat) * 1.3), JSON.stringify(change)).toBeLessThan(1)
    }
  })
})

describe('the readout stopped (MapView gone)', () => {
  it('tells nothing more: no move, no frame drawn, no terrain arriving', async () => {
    const t = await setup()
    t.ground.map = ridge
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.settle()
    const told: Position[] = []
    const stop = mod.watchCrosshair(t.map, (at) => told.push(at))
    expect(told).toHaveLength(1)
    stop()
    await t.terrainComes()
    t.map.triggerRepaint()
    await t.wait(200)
    t.map.easeTo({ center: offset(HIGH, 500) as [number, number], duration: 300 })
    await t.settle()
    expect(told).toHaveLength(1)
  })
})

describe('a place Go to sent the map to, in 3D (hidden-place.ts)', () => {
  /** Go to, and how the place is seen from then on (as MapView watches it). */
  const goToAndWatch = (t: Awaited<ReturnType<typeof setup>>, place: Position) => {
    new GoToView().goTo(t.map, place)
    const seen: string[] = []
    const stop = hp.watchPlace(t.map, place, (s) => seen.push(s))
    return { seen, stop }
  }

  it('behind a ridge: hidden; tilted less, in view; tilted again, hidden; turned to look from beyond it, in view; moved off it, and nothing more', async () => {
    const t = await setup()
    t.ground.map = ridge
    await t.threeD()
    t.ground.come = true
    const { seen } = goToAndWatch(t, HIGH)
    // Nothing while it is on its way.
    await t.wait(200)
    expect(seen).toEqual([])
    await t.settle()
    expect(seen).toEqual(['hidden'])
    // The crosshair is on the ridge: the readout is the ridge, not the place.
    expect(apart(t.readout(), HIGH)).toBeGreaterThan(100)
    t.map.easeTo({ pitch: 20, duration: 300 })
    await t.settle()
    expect(seen.at(-1)).toBe('in-view')
    t.map.easeTo({ pitch: PITCH, duration: 300 })
    await t.settle()
    expect(seen.at(-1)).toBe('hidden')
    t.map.easeTo({ bearing: 180, duration: 300 })
    await t.settle()
    expect(seen.at(-1)).toBe('in-view')
    t.map.easeTo({ bearing: 0, duration: 300 })
    await t.settle()
    expect(seen.at(-1)).toBe('hidden')
    t.map.panBy([0, -150], { duration: 300 })
    await t.settle()
    expect(seen.at(-1)).toBe('moved-on')
    // Moved on: nothing more is said of it, though the map comes back to it exactly.
    const after = seen.length
    t.map.jumpTo({ center: HIGH as [number, number] })
    await t.wait(200)
    t.map.easeTo({ pitch: 20, duration: 300 })
    await t.settle()
    expect(seen).toHaveLength(after)
  })

  it('a small pan off it, the place still behind the bank though the middle shows: still hidden (the place itself is looked at)', async () => {
    for (const dy of [-12, -16]) {
      const t = await setup()
      t.ground.map = bank
      await t.threeD()
      t.ground.come = true
      const { seen } = goToAndWatch(t, HIGH)
      await t.settle()
      t.map.panBy([0, dy], { duration: 200 })
      await t.settle()
      // The place a little off the crosshair, the middle now in view past the bank's shadow…
      expect(t.drawnFromCrosshairPx(HIGH), `${dy}`).toBeGreaterThan(10)
      expect(t.drawnFromCrosshairPx(HIGH), `${dy}`).toBeLessThan(22)
      expect(t.sight().hidden, `${dy}`).toBe(false)
      // …and the place itself still behind the bank: still hidden.
      expect(seen, `${dy}`).toEqual(['hidden'])
    }
  })

  it('the ground just beyond it under the crosshair (the tile drawn there lower than the height MapLibre aims at): in view, not hidden', async () => {
    const t = await setup()
    await t.threeD()
    t.ground.extra = -15
    t.ground.come = true
    const { seen } = goToAndWatch(t, HIGH)
    await t.settle()
    // The line of sight passes over the place and meets the ground a little beyond it: the readout is that ground…
    expect(apart(t.readout(), HIGH)).toBeGreaterThan(5)
    expect(t.sight().hidden).toBe(false)
    // …and the place is not behind anything: no line.
    expect(seen).toEqual(['in-view'])
  })

  it('on a MapLibre other than 5.24 (the camera not kept on the ground): the place drawn away from the crosshair is moved on, not hidden', async () => {
    const t = await setup({ before: (map) => void Object.defineProperty(map, 'version', { value: '5.25.0' }) })
    t.ground.map = ridge
    await t.threeD()
    const { seen } = goToAndWatch(t, HIGH)
    await t.settle()
    await t.terrainComes()
    // The camera still looks at the place as drawn flat: the place, risen with its terrain, is far from the crosshair.
    expect(t.drawnFromCrosshairPx(HIGH)).toBeGreaterThan(22)
    expect(seen).not.toContain('hidden')
  })

  it('hidden only where nearer ground stands more than 2 px short of it on its line of sight', async () => {
    // At zoom 13 here 2 px is some 12 m on the ground: a ridge met 6 m short, in view; one met 22 m short, hidden.
    for (const [peak, half, metShortM, seen] of [[4, 3, 5.85, 'in-view'], [20, 6, 21.7, 'hidden']] as const) {
      const t = await setup()
      t.ground.map = ridgeAt(peak, half)
      await t.threeD()
      t.ground.come = true
      new GoToView().goTo(t.map, HIGH)
      await t.settle()
      expect(apart(t.drawnGround(), HIGH), 'where the line of sight meets it').toBeCloseTo(metShortM, -0.5)
      expect(hp.placeSeen(t.map, HIGH), `a ridge met ${metShortM} m short, 2 px being ${(2 * t.metresPerPx()).toFixed(1)} m`).toBe(seen)
    }
  })

  it('on a hill, nothing in front of it: in view, never hidden', async () => {
    const t = await setup()
    await t.threeD()
    t.ground.come = true
    const { seen } = goToAndWatch(t, HIGH)
    await t.settle()
    t.map.zoomOut()
    await t.settle()
    expect(seen).toEqual(['in-view'])
  })

  it('its terrain arriving at rest hides it: in view while drawn flat, then hidden, with no move', async () => {
    const t = await setup()
    t.ground.map = ridge
    await t.threeD()
    const { seen } = goToAndWatch(t, HIGH)
    await t.settle()
    expect(seen).toEqual(['in-view'])
    await t.terrainComes()
    expect(seen).toEqual(['in-view', 'hidden'])
    expect(t.map.isMoving()).toBe(false)
  })

  it('the flat map: in view, never hidden, the ridge there or not', async () => {
    const t = await setup()
    t.ground.map = ridge
    t.ground.come = true
    const { seen } = goToAndWatch(t, HIGH)
    await t.settle()
    t.map.zoomIn()
    await t.settle()
    expect(seen).toEqual(['in-view'])
    expect(hp.placeSeen(t.map, HIGH)).toBe('in-view')
  })

  it('3D turned off while it is hidden: in view', async () => {
    const t = await setup()
    t.ground.map = ridge
    await t.threeD()
    t.ground.come = true
    const { seen } = goToAndWatch(t, HIGH)
    await t.settle()
    t.map.setTerrain(null)
    t.map.easeTo({ pitch: 0, duration: 500 })
    await t.settle()
    expect(seen).toEqual(['hidden', 'in-view'])
  })
})

describe('keepCrosshairOnGround can’t break a move', () => {
  type Internals = { _updateElevation: (...a: unknown[]) => void; _requestedCameraState?: unknown; _elevationFreeze?: boolean; cameraHelper: object }
  const inside = (map: MlMap) => map as unknown as Internals
  const own = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key)

  it('hands MapLibre’s per-frame height every argument it is given (a fixed MapLibre takes the transform too)', async () => {
    const seen: unknown[][] = []
    const theirs = (...a: unknown[]) => void seen.push(a)
    const t = await setup({ before: (map) => void (inside(map)._updateElevation = theirs) })
    const tr = {}
    inside(t.map)._updateElevation(0.5, tr)
    expect(seen).toEqual([[0.5, tr]])
    t.undo()
    expect(inside(t.map)._updateElevation).toBe(theirs)
  })

  it('a camera state without the height’s setters, or one that throws: no throw in the frame, and left as MapLibre has it from then', async () => {
    const renamed = () => {
      throw new Error('renamed')
    }
    for (const asked of [{}, { setElevation: renamed, setMinElevationForCurrentTile: () => {} }]) {
      const t = await setup()
      await t.threeD()
      t.ground.come = true
      inside(t.map)._requestedCameraState = asked
      expect(() => inside(t.map)._updateElevation(0.5)).not.toThrow()
      delete inside(t.map)._requestedCameraState
      // A whole move after it runs, as MapLibre runs it.
      new GoToView().goTo(t.map, HIGH)
      await t.wait(1000)
      expect(t.map.isMoving()).toBe(false)
      expect(apart(t.middle(), HIGH)).toBeLessThan(0.5)
    }
  })

  it('on a MapLibre other than 5.24 it does nothing, a 5.x after it included: the camera is MapLibre’s own', async () => {
    for (const version of ['5.25.0', '6.12.0', undefined]) {
      const t = await setup({ before: (map) => void Object.defineProperty(map, 'version', { value: version }) })
      expect(own(t.map, '_updateElevation'), version).toBe(false)
      expect(own(inside(t.map).cameraHelper, 'handleEaseTo'), version).toBe(false)
      await t.threeD()
      expect(inside(t.map)._elevationFreeze, version).toBe(true) // 5.24's own, left as it is
    }
  })

  it('a camera helper for another projection (the globe) is not taken in: the end of a move is worked out on the flat world’s only', async () => {
    const t = await setup()
    t.map.setProjection({ type: 'globe' })
    await t.wait(200)
    expect(own(inside(t.map).cameraHelper, 'handleEaseTo')).toBe(false)
    t.map.setProjection({ type: 'mercator' })
    await t.wait(200)
    expect(own(inside(t.map).cameraHelper, 'handleEaseTo')).toBe(true)
  })

  it('the same helper heard of twice is taken in once: undone, it is MapLibre’s own again', async () => {
    const t = await setup()
    for (let i = 0; i < 2; i++) t.map.fire(new maplibregl.Event('projectiontransition', { newProjection: 'mercator' }))
    expect(own(inside(t.map).cameraHelper, 'handleEaseTo')).toBe(true)
    t.undo()
    expect(own(inside(t.map).cameraHelper, 'handleEaseTo')).toBe(false)
  })

  it('takes in the camera helper MapLibre makes when the style loads, and its undo leaves the map as MapLibre made it', async () => {
    const t = await setup()
    expect(own(t.map, '_updateElevation')).toBe(true)
    expect(own(inside(t.map).cameraHelper, 'handleEaseTo')).toBe(true)
    t.undo()
    expect(own(t.map, '_updateElevation')).toBe(false)
    expect(own(inside(t.map).cameraHelper, 'handleEaseTo')).toBe(false)
    await t.threeD()
    expect(inside(t.map)._elevationFreeze).toBe(true) // no longer let go at rest
  })
})

describe('the app asks crosshairGround for the crosshair', () => {
  const src = (f: string) => readFileSync(join(import.meta.dirname, '..', f), 'utf8')

  it('the 3D button is the step the tests take: terrain at 1.3, tilted to 55° over half a second', () => {
    const buttons = src('src/components/MapButtons.tsx')
    expect(buttons).toContain("const TERRAIN = { source: 'terrain', exaggeration: 1.3 }")
    expect(buttons).toContain('const TERRAIN_PITCH = 55')
    expect(buttons).toContain('map.setTerrain(on ? TERRAIN : null)')
    expect(buttons).toContain('map.easeTo({ pitch: on ? TERRAIN_PITCH : 0, duration: 500 })')
  })

  it('MapView sets the map up as these tests do, in this order', () => {
    const view = src('src/map/MapView.tsx')
    expect(view.indexOf('const stopReadout = watchCrosshair(')).toBeLessThan(view.indexOf('const stopGround = keepCrosshairOnGround(map)'))
    expect(view).toMatch(/const stopReadout = watchCrosshair\(map, \(at, sight\) => \{\n\s*setCenter\(at\)\n\s*setTooClose\(sight\.tooClose\)/)
    expect(view).toContain('const stopGround = keepCrosshairOnGround(map)')
  })

  it('Mark, Go to and route points at the crosshair, Project a point, and the crosshair in Google Maps', () => {
    expect(src('src/hooks/useMark.tsx')).toMatch(/function crosshairNow\(map: MlMap \| null\): Position \| null \{\n\s*return map \? crosshairGround\(map\) : null/)
    expect(src('src/hooks/useNavTools.tsx')).toMatch(/const crosshair = useCallback\(\(\): Position \| null => \{\n\s*const map = depsRef\.current\.map\n\s*return map \? crosshairGround\(map\) : null/)
    expect(src('src/hooks/useGpsTools.tsx')).toContain('const at: Position | null = crosshairGround(deps.map)')
    expect(src('src/components/ProjectSheet.tsx')).toContain('const crosshair = (): Position | null => (map ? crosshairGround(map) : null)')
    // Nothing else in them reads the middle of the map as the crosshair.
    for (const f of ['src/hooks/useMark.tsx', 'src/hooks/useNavTools.tsx', 'src/hooks/useGpsTools.tsx', 'src/components/ProjectSheet.tsx']) {
      expect(src(f), f).not.toMatch(/getCenter\(\)/)
    }
  })
})
