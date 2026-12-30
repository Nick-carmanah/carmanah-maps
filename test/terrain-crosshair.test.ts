// @vitest-environment jsdom
/**
 * 3D: the readout and what is done at the crosshair are the ground drawn
 * under it, and a place the map is sent to ends up under it once its terrain
 * has come (src/map/ground-under-crosshair.ts), on the installed MapLibre's
 * own map, camera, location control and 3D step, with a clock the test moves.
 *
 * The terrain is a stand-in: MapLibre's own Terrain, set by the 3D button's
 * step, with its height lookups answered from a made-up height map, nothing
 * until the test says the place's tiles have come (and then as MapLibre is
 * told when a tile comes). Nothing is drawn (WebGL is a stand-in), so "the
 * ground drawn under the crosshair" is found here from MapLibre's camera
 * alone: where the line of sight through the middle of the screen first
 * meets the height map, followed metre by metre.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { GeolocateControl, LngLat, Map as MlMap } from 'maplibre-gl'
import type { Position } from 'geojson'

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

/** Ground heights in metres, before 3D's stretch. */
type HeightMap = (lng: number, lat: number) => number
/** A broad hill around HIGH, 1,500 m at the top, gentle everywhere (nothing hides anything): 0 far away. */
const hill: HeightMap = (lng, lat) => 1500 * Math.exp(-((apart([lng, lat], HIGH) / 12_000) ** 2))
/**
 * A valley with a ridge on its south side: HIGH at 600 m on the valley floor,
 * the crest 1,800 m up, 700 m south of it, slopes of about 45°. From the south
 * at the 3D tilt the ridge hides the valley floor.
 */
const RIDGE_SOUTH_M = 700
const ridge: HeightMap = (_lng, lat) => {
  const north = (lat - HIGH[1]) * M_PER_DEG_LAT
  const fromCrest = Math.abs(north + RIDGE_SOUTH_M)
  return Math.max(600, 1800 - fromCrest)
}

let maplibregl: typeof import('maplibre-gl')
let keepCrosshairOnGround: typeof import('../src/map/ground-under-crosshair').keepCrosshairOnGround
let crosshairGround: typeof import('../src/map/ground-under-crosshair').crosshairGround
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
  ;({ keepCrosshairOnGround, crosshairGround } = await import('../src/map/ground-under-crosshair'))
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

/** A phone-sized map as MapView makes it (keepCrosshairOnGround included), its Locate control, and a GPS the test drives. */
async function setup(at: Position = SEA) {
  let watch: PositionCallback | null = null
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { watchPosition: (ok: PositionCallback) => ((watch = ok), 1), clearWatch: () => {} },
  })
  const container = document.createElement('div')
  Object.defineProperty(container, 'clientWidth', { get: () => 390 })
  Object.defineProperty(container, 'clientHeight', { get: () => 700 })
  document.body.append(container)
  const map = new maplibregl.Map({
    container,
    style: {
      version: 8,
      sources: {
        streets: { type: 'vector', tiles: ['https://tiles.example.test/{z}/{x}/{y}.pbf'], maxzoom: 14 },
        // Its tiles never come by themselves: the test says when they have (terrainComes).
        terrain: { type: 'raster-dem', tiles: ['standin-dem://{z}/{x}/{y}'], tileSize: 256, maxzoom: 15, encoding: 'terrarium' },
      },
      layers: [{ id: 'water', type: 'fill', source: 'streets', 'source-layer': 'water' }],
    },
    center: at as [number, number],
    zoom: 13,
    maxPitch: 70,
    attributionControl: false,
  })
  current = map
  keepCrosshairOnGround(map)
  const control: GeolocateControl = new maplibregl.GeolocateControl({
    positionOptions: { enableHighAccuracy: true, timeout: 20_000 },
    trackUserLocation: true,
  })
  watchLocate(control, map, () => {}, () => {})
  await vi.advanceTimersByTimeAsync(200)
  const ground = { map: hill, come: false }
  const t = {
    map,
    control,
    ground,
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
    /** The place's terrain tiles come: MapLibre hears of a terrain tile, as it does when one loads. */
    async terrainComes() {
      ground.come = true
      const tile = map.terrain.tileManager.getRenderableTiles().find(Boolean)
      expect(tile, 'a terrain tile on screen to stand for the one that came').toBeTruthy()
      map.style.fire(new maplibregl.Event('data', { dataType: 'source', sourceId: 'terrain', tile: { tileID: tile!.tileID } }))
      map.triggerRepaint()
      await t.wait(500)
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
    /** What the readout shows (MapView: crosshairGround, then formatCoord). */
    readout: () => crosshairGround(map),
    /** Metres on the ground to a pixel at the middle, at this zoom (MapLibre's 512 px world). */
    metresPerPx: () => (40_075_016.686 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom()),
    /** The ground drawn under the crosshair, found from MapLibre's camera and the height map alone. */
    drawnGround: () => groundUnderCrosshair(map, ground),
  }
  return t
}

/**
 * MapLibre's Terrain, its heights answered from the height map (stretched, as
 * MapLibre's own are): nothing until the place's tiles have come.
 */
function standInTerrain(map: MlMap, ground: { map: HeightMap; come: boolean }) {
  const terrain = map.terrain
  const up = (lng: number, lat: number) => (ground.come ? ground.map(lng, lat) * terrain.exaggeration : 0)
  terrain.getElevationForLngLatZoom = (ll: LngLat) => up(ll.lng, ll.lat)
  terrain.getElevation = (tileID, x, y, extent = 8192) => {
    const n = 2 ** tileID.canonical.z
    const mx = (tileID.canonical.x + x / extent) / n + tileID.wrap
    const my = (tileID.canonical.y + y / extent) / n
    const lat = (360 / Math.PI) * Math.atan(Math.exp(((180 - my * 360) * Math.PI) / 180)) - 90
    return up(mx * 360 - 180, lat)
  }
  terrain.getMinTileElevationForLngLatZoom = () => 0
  terrain.getMinMaxElevation = () => ({ minElevation: 0, maxElevation: ground.come ? 1800 * terrain.exaggeration : 0 })
}

/**
 * Where the line of sight through the crosshair first meets the ground: from
 * MapLibre's camera (its place and height) through the middle of the map at
 * the middle's height, metre by metre along the ground, over the height map
 * (stretched). Independent of crosshairGround's own way of finding it.
 */
function groundUnderCrosshair(map: MlMap, ground: { map: HeightMap; come: boolean }): Position {
  const tr = map.transform
  const cam = tr.getCameraLngLat()
  const camUp = tr.getCameraAltitude()
  const mid = map.getCenter()
  const from: Position = [cam.lng, cam.lat]
  const to: Position = [mid.lng, mid.lat]
  const run = apart(from, to)
  const fall = (camUp - tr.elevation) / run
  const height = (p: Position) => (ground.come ? ground.map(p[0], p[1]) * 1.3 : 0)
  for (let d = 0; d < 3 * run; d += 1) {
    const f = d / run
    const p: Position = [from[0] + f * (to[0] - from[0]), from[1] + f * (to[1] - from[1])]
    if (camUp - fall * d <= height(p)) return p
  }
  throw new Error('the line of sight never met the ground')
}

/** A pin dropped at the crosshair now, as Mark places it with location off (useMark.tsx: placeNow). */
const pinAtCrosshair = (map: MlMap) =>
  placeMark({ crosshair: crosshairGround(map), fix: null, ageMs: null, location: 'off' }).position

describe('3D, after a Go to a place 1,500 m up whose terrain had not come', () => {
  it('once it comes, the place is under the crosshair, the readout is it and the ground drawn there, and a pin dropped there lands on it', async () => {
    const t = await setup()
    await t.threeD()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    // Not come yet: drawn flat, and the readout is what the crosshair is over.
    expect(apart(t.readout(), HIGH)).toBeLessThan(0.5)
    expect(t.drawnFromCrosshairPx(t.readout())).toBeLessThan(1)

    await t.terrainComes()
    const tol = 2 * t.metresPerPx()
    // The asked position is drawn under the crosshair…
    expect(t.drawnFromCrosshairPx(HIGH)).toBeLessThan(2)
    // …the readout gives it, and it is the ground the crosshair is drawn over.
    expect(apart(t.readout(), HIGH)).toBeLessThan(0.5)
    expect(t.drawnFromCrosshairPx(t.readout())).toBeLessThan(2)
    expect(apart(t.readout(), t.drawnGround())).toBeLessThan(tol)
    // A pin dropped at the crosshair lands on the ground drawn there.
    const pin = pinAtCrosshair(t.map)
    expect(apart(pin, t.drawnGround())).toBeLessThan(tol)
    expect(t.drawnFromCrosshairPx(pin)).toBeLessThan(2)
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
      expect(apart(t.readout(), t.drawnGround()), comes).toBeLessThan(2 * t.metresPerPx())
      expect(apart(pinAtCrosshair(t.map), t.drawnGround()), comes).toBeLessThan(2 * t.metresPerPx())
    }
  })

  it('where the terrain has already come, the camera rises with the ground on the way, and the place is under the crosshair when the move ends', async () => {
    const t = await setup()
    await t.threeD()
    t.ground.come = true // been there before: its tiles are held
    const heights: number[] = []
    t.map.on('move', () => heights.push(t.map.transform.elevation))
    let atEnd = Infinity
    t.map.once('moveend', () => (atEnd = t.drawnFromCrosshairPx(HIGH)))
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    const top = hill(HIGH[0], HIGH[1]) * 1.3
    // Up on the way, not in one step after the move.
    expect(heights.some((h) => h > 0.2 * top && h < 0.8 * top)).toBe(true)
    expect(atEnd).toBeLessThan(2)
    expect(t.map.transform.elevation).toBeCloseTo(top, 0)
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
    expect(apart(t.readout(), t.drawnGround())).toBeLessThan(2 * t.metresPerPx())
    for (const north of [200, 400]) {
      const next = offset(here, north)
      t.fix(next)
      await t.wait(1000)
      expect(t.drawnFromCrosshairPx(next), `${north} m on`).toBeLessThan(2)
      expect(apart(t.readout(), t.drawnGround()), `${north} m on`).toBeLessThan(2 * t.metresPerPx())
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
    expect(apart([t.map.getCenter().lng, t.map.getCenter().lat], HIGH)).toBeLessThan(0.5)
    // …but the ridge stands in front: the crosshair is drawn on its slope, hundreds of metres short.
    const drawn = t.drawnGround()
    expect(apart(drawn, HIGH)).toBeGreaterThan(300)
    expect(drawn[1]).toBeLessThan(HIGH[1])
    const tol = 2 * t.metresPerPx()
    expect(apart(t.readout(), drawn)).toBeLessThan(tol)
    expect(t.drawnFromCrosshairPx(t.readout())).toBeLessThan(2)
    expect(apart(pinAtCrosshair(t.map), drawn)).toBeLessThan(tol)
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
    t.readout()
    expect(lookups).toBeGreaterThan(5)
    expect(lookups).toBeLessThan(200)
  })
})

describe('the flat map', () => {
  it('is as it was: the readout is the middle of the map, exactly, after a Go to and a zoom', async () => {
    const t = await setup()
    new GoToView().goTo(t.map, HIGH)
    await t.wait(1000)
    t.map.zoomOut()
    await t.wait(1000)
    const c = t.map.getCenter()
    expect(t.readout()).toEqual([c.lng, c.lat])
    expect(apart(t.readout(), HIGH)).toBeLessThan(0.5)
    expect(t.map.transform.elevation).toBe(0)
    expect(t.drawnFromCrosshairPx(HIGH)).toBeLessThan(0.5)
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
    expect(t.readout()).toEqual([t.map.getCenter().lng, t.map.getCenter().lat])
    expect(t.drawnFromCrosshairPx(HIGH)).toBeLessThan(0.5)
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

  it('MapView keeps the crosshair on the ground, and its readout (and Pin at the crosshair) reads it, again when the map settles', () => {
    const view = src('src/map/MapView.tsx')
    expect(view).toContain('const stopGround = keepCrosshairOnGround(map)')
    expect(view).toContain('stopGround()')
    expect(view).toMatch(/const updateCenter = \(\) => \{\n\s*const c = crosshairGround\(map\)\n\s*setCenter\(/)
    expect(view).toContain("map.on('idle', updateCenter)")
    expect(view).toContain('onClick={() => onDropPin(center)}')
  })

  it('Mark, Go to and route points at the crosshair, Project a point, and the crosshair in Google Maps', () => {
    expect(src('src/hooks/useMark.tsx')).toMatch(/function crosshairNow\(map: MlMap \| null\): Position \| null \{\n\s*return map \? crosshairGround\(map\) : null/)
    expect(src('src/hooks/useNavTools.tsx')).toMatch(/const crosshair = useCallback\(\(\): Position \| null => \{\n\s*const map = depsRef\.current\.map\n\s*return map \? crosshairGround\(map\) : null/)
    expect(src('src/hooks/useGpsTools.tsx')).toContain('const at: Position = crosshairGround(deps.map)')
    expect(src('src/components/ProjectSheet.tsx')).toContain('const crosshair = (): Position | null => (map ? crosshairGround(map) : null)')
    // Nothing else in the hooks reads the middle of the map as the crosshair.
    for (const f of ['src/hooks/useMark.tsx', 'src/hooks/useNavTools.tsx', 'src/hooks/useGpsTools.tsx', 'src/components/ProjectSheet.tsx']) {
      expect(src(f), f).not.toMatch(/getCenter\(\)/)
    }
  })
})
