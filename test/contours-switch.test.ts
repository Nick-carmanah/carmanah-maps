// @vitest-environment jsdom
/**
 * The Contour lines switch, end to end on stand-ins (no WebGL here): off
 * until someone turns it on and remembered after; while it is off the map
 * has no contour source or layers, no protocol, no client and no worker; on,
 * the lines sit right above the hill shading in the Altitude setting's unit
 * and the base map's colours; and the row in Layers says what is drawn in
 * the view, or why nothing is. All terrain is made up.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Map as MlMap } from 'maplibre-gl'
import type { ContourClient } from '../src/lib/contours/client'
import type { TileId } from '../src/lib/contours/grid'
import { bufferOf, hills, terrainPng } from './fixtures/terrain-png'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
URL.createObjectURL ??= () => 'blob:'

const seen = vi.hoisted(() => ({
  /** Every protocol MapView or the contour layers registered with MapLibre. */
  protocols: [] as [name: string, load: (params: { url: string }, abort: AbortController) => Promise<{ data: ArrayBuffer }>][],
  workers: 0,
}))

type Listener = (e?: unknown) => void

/** Anything MapView reaches for that the stand-in doesn't model: callable, with any property, all doing nothing. */
const nothing: unknown = new Proxy(function () {}, { get: () => nothing, apply: () => undefined })

/** The base map's layers, as far as this test cares: the hill shading and what is under and over it. */
const STYLE = ['background', 'satellite', 'landcover', 'hillshade', 'waterway_tunnel', 'road', 'place-label']

/** A stand-in for MapLibre's map that keeps sources and the order of layers. */
class FakeMap {
  static last: FakeMap
  listeners = new Map<string, Listener[]>()
  order = [...STYLE]
  specs = new Map<string, Record<string, unknown>>()
  sources = new Map<string, Record<string, unknown>>()
  added: string[] = []
  /** Each refresh asked of the map: the source, and the tiles named (none: the whole source). */
  refreshed: [string, TileId[] | undefined][] = []
  zoom = 12
  canvas = document.createElement('canvas')
  constructor() {
    FakeMap.last = this
    return new Proxy(this, {
      get: (target, key: string) => (key in target ? (target as unknown as Record<string, unknown>)[key] : nothing),
    })
  }
  on(type: string, fn: Listener) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
    return this
  }
  once(type: string, fn?: Listener) {
    if (!fn) return new Promise(() => {})
    const wrapped: Listener = (e) => {
      this.off(type, wrapped)
      fn(e)
    }
    return this.on(type, wrapped)
  }
  off(type: string, fn: Listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter((f) => f !== fn))
    return this
  }
  emit(type: string, e: object = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn(e)
  }
  addSource(id: string, spec: Record<string, unknown> = {}) {
    if (id === 'contours' && this.sources.has(id)) throw new Error('the contour source is already on the map')
    this.sources.set(id, { ...spec, setData: () => {}, setUrl: vi.fn() })
    this.added.push(id)
  }
  getSource(id: string) {
    if (id === 'openmaptiles' && !this.sources.has(id)) this.addSource(id)
    return this.sources.get(id)
  }
  removeSource(id: string) {
    if (id === 'contours' && [...this.specs.values()].some((s) => s.source === id)) throw new Error('the contour source still has layers')
    this.sources.delete(id)
  }
  addLayer(layer: Record<string, unknown> & { id: string }, before?: string) {
    if (this.order.includes(layer.id)) {
      if (layer.id.startsWith('contour-')) throw new Error(`layer ${layer.id} is already on the map`)
      return
    }
    this.specs.set(layer.id, { ...layer, paint: { ...(layer.paint as object) }, layout: { ...(layer.layout as object) } })
    const at = before ? this.order.indexOf(before) : -1
    if (at < 0) this.order.push(layer.id)
    else this.order.splice(at, 0, layer.id)
  }
  getLayer(id: string) {
    return this.order.includes(id) ? { id } : undefined
  }
  removeLayer(id: string) {
    this.order = this.order.filter((l) => l !== id)
    this.specs.delete(id)
  }
  getLayersOrder() {
    return [...this.order]
  }
  setPaintProperty(id: string, name: string, value: unknown) {
    const spec = this.specs.get(id)
    if (spec) (spec.paint as Record<string, unknown>)[name] = value
  }
  setLayoutProperty(id: string, name: string, value: unknown) {
    const spec = this.specs.get(id)
    if (spec) (spec.layout as Record<string, unknown>)[name] = value
  }
  refreshTiles(source: string, tiles?: TileId[]) {
    this.refreshed.push([source, tiles])
  }
  getStyle() {
    return { layers: this.order.map((id) => ({ id })) }
  }
  getCanvas() {
    return this.canvas
  }
  getCanvasContainer() {
    return document.createElement('div')
  }
  getContainer() {
    return document.createElement('div')
  }
  getCenter() {
    return { lng: -122, lat: 54.1, wrap: () => ({ lng: -122, lat: 54.1 }) }
  }
  getZoom() {
    return this.zoom
  }
  getBearing() {
    return 0
  }
  getPitch() {
    return 0
  }
  getMaxZoom() {
    return 22
  }
  getMinZoom() {
    return 0
  }
  getBounds() {
    return { getWest: () => -122.05, getEast: () => -121.95, getSouth: () => 54.07, getNorth: () => 54.13 }
  }
  isSourceLoaded() {
    return false
  }
  triggerRepaint() {}
  getTerrain() {
    return null
  }
  hasImage() {
    return false
  }
  project() {
    return { x: 0, y: 0 }
  }
  unproject([x]: [number, number]) {
    return { toArray: () => [-122 + x * 0.0001, 54.1] }
  }
  /** The contour layers, in the order they are drawn. */
  contourLayers() {
    return this.order.filter((id) => id.startsWith('contour-'))
  }
}

class FakeControl {
  on() {
    return this
  }
  off() {
    return this
  }
  onAdd() {
    return document.createElement('div')
  }
  onRemove() {}
  trigger() {
    return false
  }
}

vi.mock('maplibre-gl', () => {
  const lib = {
    Map: FakeMap,
    Popup: class {
      setLngLat() {
        return this
      }
      setHTML() {
        return this
      }
      addTo() {
        return this
      }
    },
    GeolocateControl: FakeControl,
    AttributionControl: FakeControl,
    addProtocol: (name: string, load: (typeof seen.protocols)[number][1]) => void seen.protocols.push([name, load]),
    importScriptInWorkers: async () => {},
  }
  return { default: lib, ...lib }
})

const { default: MapView } = await import('../src/map/MapView')
const { default: ContourLayerRow } = await import('../src/components/ContourLayerRow')
const layers = await import('../src/map/contour-layers')
const status = await import('../src/lib/contours/status')
const { contourClientMade } = await import('../src/lib/contours/client')
const { setUnitSettings } = await import('../src/lib/units')
const { packRegistry } = await import('../src/lib/packs/registry')
const { TERRAIN_CREDIT } = await import('../src/map/basemap')
const realFetch = globalThis.fetch

const { CONTOUR_COLOURS_DEFAULT, contourLayerSpecs, contourTileOf, contourTileUrl, handleContourRequest, resetContourProtocol, stopContours, syncContours } = layers
const { CONTOUR_KEY, contourStatus, readContoursOn, viewTiles, writeContoursOn } = status

let root: Root
let host: HTMLElement

function renderMap(extra: Record<string, unknown> = {}) {
  const noop = () => {}
  act(() =>
    root.render(
      createElement(MapView, {
        mapLayers: [],
        focusRequest: null,
        measureMode: false,
        onExitMeasure: noop,
        onSaveMeasure: noop,
        liveFires: null,
        showLivePerimeters: true,
        userFeatures: [],
        hiddenLayerIds: new Set<string>(),
        showGrid: false,
        trackPoints: [],
        navLine: null,
        pinMode: false,
        onDropPin: noop,
        onEditFeature: noop,
        onNotify: noop,
        basemap: 'streets',
        openSearchNonce: 0,
        onLayers: noop,
        onCancelPin: noop,
        onNavigateTo: noop,
        onUnsavedMark: noop,
        ...extra,
      }),
    ),
  )
  return FakeMap.last
}

function renderRow(props: { enabled: boolean; map?: FakeMap | null; basemap?: 'streets' | 'satellite' | 'none'; onToggle?: () => void }) {
  act(() =>
    root.render(
      createElement(ContourLayerRow, {
        enabled: props.enabled,
        onToggle: props.onToggle ?? (() => {}),
        map: (props.map ?? null) as unknown as MlMap | null,
        basemap: props.basemap ?? 'streets',
      }),
    ),
  )
  return { box: host.querySelector('input[type=checkbox]') as HTMLInputElement, says: () => host.querySelector('.meta')!.textContent, warns: () => host.querySelector('.meta')!.classList.contains('contour-warn') }
}

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  localStorage.clear()
  seen.workers = 0
  vi.stubGlobal(
    'Worker',
    class {
      constructor() {
        seen.workers++
      }
      postMessage() {}
      terminate() {}
    },
  )
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  act(() => setUnitSettings({ altitude: 'm' }))
  vi.restoreAllMocks()
  vi.stubGlobal('fetch', realFetch)
})

// ---------- Off: nothing at all. These run first, before anything has ever switched contours on. ----------

describe('while the switch is off', () => {
  it('MapView puts nothing of contour lines on the map and starts nothing', () => {
    const map = renderMap()
    act(() => map.emit('style.load'))
    // Its own layers went on: this is a map that works.
    expect(map.order).toContain('uf-fill')
    expect(map.sources.has('contours')).toBe(false)
    expect(map.contourLayers()).toEqual([])
    expect(map.added).not.toContain('contours')
    // No protocol for contour tiles, no client to make them, no worker.
    expect(seen.protocols.map(([name]) => name)).not.toContain('carmanah-contour')
    expect(contourClientMade()).toBe(false)
    expect(seen.workers).toBe(0)
    // Moving the map, changing the base map or the unit: still nothing.
    act(() => map.emit('moveend'))
    renderMap({ basemap: 'satellite' })
    act(() => setUnitSettings({ altitude: 'ft' }))
    renderMap({ basemap: 'none' })
    expect(map.sources.has('contours')).toBe(false)
    expect(contourClientMade()).toBe(false)
    expect(seen.workers).toBe(0)
  })

  it('the row in Layers is an unticked box that says what the lines are, in the unit chosen, and asks nothing of the map', () => {
    const map = new FakeMap()
    const onToggle = vi.fn()
    const row = renderRow({ enabled: false, map, onToggle })
    expect(row.box.checked).toBe(false)
    expect(row.box.getAttribute('aria-label')).toBe('Contour lines')
    expect(host.querySelector('.name')!.textContent).toContain('Contour lines')
    expect(row.says()).toBe('Lines of equal height, in metres')
    expect(row.warns()).toBe(false)
    act(() => setUnitSettings({ altitude: 'ft' }))
    expect(row.says()).toBe('Lines of equal height, in feet')
    // It listens to nothing while off.
    expect(map.listeners.get('moveend') ?? []).toEqual([])
    expect(contourClientMade()).toBe(false)
    act(() => row.box.click())
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('syncContours adds nothing, registers nothing, and never asks for the client', () => {
    resetContourProtocol()
    const map = new FakeMap()
    const deps = { addProtocol: vi.fn(), client: vi.fn(), colours: () => CONTOUR_COLOURS_DEFAULT }
    for (const basemap of ['streets', 'satellite', 'none'] as const) syncContours(map as unknown as MlMap, { on: false, unit: 'm', basemap }, deps)
    expect(map.order).toEqual(STYLE)
    expect(map.sources.size).toBe(0)
    expect(map.listeners.size).toBe(0)
    expect(deps.addProtocol).not.toHaveBeenCalled()
    expect(deps.client).not.toHaveBeenCalled()
    stopContours(map as unknown as MlMap)
    expect(contourClientMade()).toBe(false)
  })
})

// ---------- The switch, remembered ----------

describe('the switch is remembered on the phone', () => {
  it('off until someone turns it on', () => {
    expect(CONTOUR_KEY).toBe('carmanah-contours')
    expect(readContoursOn()).toBe(false)
  })

  it('on after it is turned on, off after it is turned off, like the other layer switches', () => {
    writeContoursOn(true)
    expect(localStorage.getItem('carmanah-contours')).toBe('1')
    expect(readContoursOn()).toBe(true)
    writeContoursOn(false)
    expect(localStorage.getItem('carmanah-contours')).toBe('0')
    expect(readContoursOn()).toBe(false)
  })

  it('anything else kept under its name is off', () => {
    for (const value of ['', 'true', 'on', '2', 'null']) {
      localStorage.setItem('carmanah-contours', value)
      expect(readContoursOn(), JSON.stringify(value)).toBe(false)
    }
  })

  it('storage that is blocked or full: off, and turning it on still works for the visit', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('full')
      },
    }
    expect(readContoursOn(blocked)).toBe(false)
    expect(() => writeContoursOn(true, blocked)).not.toThrow()
    expect(readContoursOn(undefined)).toBe(false)
  })

  it('App starts from what is remembered, writes each change, and hands the switch to the map and the row', () => {
    const app = readFileSync(join(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8')
    expect(app).toContain('const [contoursOn, setContoursOn] = useState(readContoursOn)')
    expect(app).toMatch(/setContoursOn\(\(prev\) => \{\s*writeContoursOn\(!prev\)\s*return !prev\s*\}\)/)
    expect(app).toContain('showContours={contoursOn}')
    expect(app).toMatch(/<ContourLayerRow\s+enabled=\{contoursOn\}\s+onToggle=\{handleToggleContours\}/)
    // With a custom map open on its own, the row is told there is no base map.
    expect(app).toContain("basemap={viewer.basemapShown ? shownBasemap : 'none'}")
  })
})

// ---------- On the map ----------

describe('syncContours, switched on', () => {
  const tile: TileId = { z: 13, x: 1292, y: 2800 }

  function start() {
    resetContourProtocol()
    const map = new FakeMap()
    const client = { stop: vi.fn(), takeMissing: vi.fn((): TileId[] => []), tile: vi.fn(async () => new ArrayBuffer(0)) }
    const deps = { addProtocol: vi.fn(), client: vi.fn(() => client as unknown as ContourClient), colours: () => CONTOUR_COLOURS_DEFAULT }
    const sync = (view: Partial<Parameters<typeof syncContours>[1]> = {}) => syncContours(map as unknown as MlMap, { on: true, unit: 'm', basemap: 'streets', ...view }, deps)
    return { map, client, deps, sync }
  }
  const paint = (map: FakeMap, id: string) => map.specs.get(id)!.paint as Record<string, unknown>
  const layout = (map: FakeMap, id: string) => map.specs.get(id)!.layout as Record<string, unknown>

  it('adds one source of made tiles: zoom 10 to 15, in metres, with the terrain’s credit', () => {
    const { map, sync } = start()
    sync()
    const { setData: _d, setUrl: _u, ...source } = map.sources.get('contours')!
    expect(source).toEqual({ type: 'vector', tiles: ['carmanah-contour://tile/m/{z}/{x}/{y}'], minzoom: 10, maxzoom: 15, attribution: TERRAIN_CREDIT })
  })

  it('puts the lines right above the hill shading: under the streets map’s water, roads and names', () => {
    const { map, sync } = start()
    sync()
    expect(map.order).toEqual(['background', 'satellite', 'landcover', 'hillshade', 'contour-casing', 'contour-line', 'contour-label', 'waterway_tunnel', 'road', 'place-label'])
    for (const id of map.contourLayers()) expect(map.specs.get(id)).toMatchObject({ source: 'contours', 'source-layer': 'contours', minzoom: 10 })
  })

  it('registers the protocol once, and makes no client until a tile is asked for', () => {
    const { map, deps, sync } = start()
    sync()
    sync({ basemap: 'satellite' })
    sync({ unit: 'ft' })
    syncContours(new FakeMap() as unknown as MlMap, { on: true, unit: 'm', basemap: 'streets' }, deps)
    expect(deps.addProtocol).toHaveBeenCalledTimes(1)
    expect(deps.addProtocol.mock.calls[0][0]).toBe('carmanah-contour')
    expect(deps.client).not.toHaveBeenCalled()
    expect(map.sources.has('contours')).toBe(true)
  })

  it('asked again with nothing changed, changes nothing', () => {
    const { map, sync } = start()
    sync()
    sync()
    sync()
    expect(map.added).toEqual(['contours'])
    expect(map.contourLayers()).toEqual(['contour-casing', 'contour-line', 'contour-label'])
  })

  it('on the streets map: brown lines with no casing, heights in brown on a pale halo', () => {
    const { map, sync } = start()
    sync()
    expect(layout(map, 'contour-casing').visibility).toBe('none')
    expect(paint(map, 'contour-line')['line-color']).toBe('#7a4a21')
    expect(paint(map, 'contour-label')).toMatchObject({ 'text-color': '#5b3413', 'text-halo-color': '#fffaf0' })
  })

  it('on satellite: the same lines turn light on a dark casing, without being made again', () => {
    const { map, sync } = start()
    sync()
    sync({ basemap: 'satellite' })
    expect(map.added).toEqual(['contours'])
    expect(layout(map, 'contour-casing').visibility).toBe('visible')
    expect(paint(map, 'contour-casing')['line-color']).toBe('#1a1206')
    expect(paint(map, 'contour-line')['line-color']).toBe('#fff3c4')
    expect(paint(map, 'contour-label')).toMatchObject({ 'text-color': '#fffbe6', 'text-halo-color': '#1a1206' })
    // And back.
    sync({ basemap: 'streets' })
    expect(layout(map, 'contour-casing').visibility).toBe('none')
    expect(paint(map, 'contour-line')['line-color']).toBe('#7a4a21')
  })

  it('the Altitude setting changed to feet: the lines are made again in feet, in the same place, and say "ft"', () => {
    const { map, sync } = start()
    sync()
    expect(layout(map, 'contour-label')['text-field']).toEqual(['concat', ['to-string', ['get', 'ele']], ' m'])
    sync({ unit: 'ft' })
    expect(map.added).toEqual(['contours', 'contours'])
    expect(map.sources.get('contours')!.tiles).toEqual(['carmanah-contour://tile/ft/{z}/{x}/{y}'])
    expect(layout(map, 'contour-label')['text-field']).toEqual(['concat', ['to-string', ['get', 'ele']], ' ft'])
    expect(map.order.slice(3, 8)).toEqual(['hillshade', 'contour-casing', 'contour-line', 'contour-label', 'waterway_tunnel'])
  })

  it('a custom map open on its own: the lines go, with the hill shading, and the worker is stopped', () => {
    const { map, client, sync } = start()
    sync()
    sync({ basemap: 'none' })
    expect(map.order).toEqual(STYLE)
    expect(map.sources.has('contours')).toBe(false)
    expect(client.stop).toHaveBeenCalledTimes(1)
    expect(map.listeners.get('moveend') ?? []).toEqual([])
    // The base map back: the lines too.
    sync({ basemap: 'satellite' })
    expect(map.contourLayers()).toEqual(['contour-casing', 'contour-line', 'contour-label'])
    expect(layout(map, 'contour-casing').visibility).toBe('visible')
  })

  it('switched off: source and layers gone, the worker stopped, nothing left listening', () => {
    const { map, client, sync } = start()
    sync()
    expect(map.listeners.get('moveend')).toHaveLength(1)
    sync({ on: false })
    expect(map.order).toEqual(STYLE)
    expect(map.sources.size).toBe(0)
    expect(client.stop).toHaveBeenCalledTimes(1)
    expect(map.listeners.get('moveend')).toEqual([])
    client.takeMissing.mockClear()
    window.dispatchEvent(new Event('online'))
    packRegistry.notify()
    expect(client.takeMissing).not.toHaveBeenCalled()
    // Off again when already off: nothing more is stopped.
    sync({ on: false })
    expect(client.stop).toHaveBeenCalledTimes(1)
  })

  it('the style read again (the map started over): the lines go back on', () => {
    const { map, sync } = start()
    sync()
    map.order = [...STYLE]
    map.specs.clear()
    map.sources.clear()
    sync()
    expect(map.contourLayers()).toEqual(['contour-casing', 'contour-line', 'contour-label'])
    expect(map.listeners.get('moveend')).toHaveLength(1)
  })

  it('tiles that came out with no terrain are asked for again when signal comes back or an area is saved', () => {
    const { map, client, sync } = start()
    sync()
    client.takeMissing.mockReturnValue([tile])
    window.dispatchEvent(new Event('online'))
    expect(client.takeMissing).toHaveBeenLastCalledWith(0)
    // The whole source, so that an empty tile MapLibre kept from a place no longer in view goes too.
    expect(map.refreshed).toEqual([['contours', undefined]])
    packRegistry.notify()
    expect(map.refreshed).toHaveLength(2)
    // Nothing missing: nothing asked of the map.
    client.takeMissing.mockReturnValue([])
    window.dispatchEvent(new Event('online'))
    expect(map.refreshed).toHaveLength(2)
    sync({ on: false })
  })

  it('and when the map is moved a while later with signal, but not while the phone says it has none', () => {
    const { map, client, sync } = start()
    sync()
    client.takeMissing.mockReturnValue([tile])
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    map.emit('moveend')
    expect(client.takeMissing).toHaveBeenLastCalledWith(layers.RETRY_AFTER_MS)
    expect(layers.RETRY_AFTER_MS).toBe(15_000)
    expect(map.refreshed).toEqual([['contours', undefined]])
    online.mockReturnValue(false)
    client.takeMissing.mockClear()
    map.emit('moveend')
    expect(client.takeMissing).not.toHaveBeenCalled()
    sync({ on: false })
  })
})

describe('the protocol', () => {
  it('names a unit and a tile, zoom 10 to 15 only', () => {
    expect(contourTileUrl('m')).toBe('carmanah-contour://tile/m/{z}/{x}/{y}')
    expect(contourTileOf('carmanah-contour://tile/m/13/1292/2800')).toEqual({ unit: 'm', tile: { z: 13, x: 1292, y: 2800 } })
    expect(contourTileOf('carmanah-contour://tile/ft/10/0/1023')).toEqual({ unit: 'ft', tile: { z: 10, x: 0, y: 1023 } })
    for (const bad of [
      'carmanah-contour://tile/m/9/80/175', // zoomed out too far
      'carmanah-contour://tile/m/16/1/1', // closer than tiles are made for
      'carmanah-contour://tile/m/13/8192/0', // off the east of the world
      'carmanah-contour://tile/m/13/0/8192',
      'carmanah-contour://tile/yd/13/1/1',
      'carmanah-contour://tile/m/13/1/1?x=1',
      'carmanah-contour://tile/m/13/-1/1',
      'https://example.com/13/1/1',
    ]) {
      expect(contourTileOf(bad), bad).toBeNull()
    }
  })

  it('hands the tile to the client with the request’s own cancel signal, and its bytes back to the map', async () => {
    const bytes = new ArrayBuffer(12)
    const tile = vi.fn(async () => bytes)
    const abort = new AbortController()
    const answer = await handleContourRequest({ url: 'carmanah-contour://tile/ft/14/2585/5601' }, abort, { tile } as unknown as ContourClient)
    expect(answer).toEqual({ data: bytes })
    expect(tile).toHaveBeenCalledWith({ z: 14, x: 2585, y: 5601 }, 'ft', abort.signal)
  })

  it('refuses an address that names no tile, without asking the client', async () => {
    const tile = vi.fn()
    await expect(handleContourRequest({ url: 'carmanah-contour://tile/m/9/80/175' }, new AbortController(), { tile } as unknown as ContourClient)).rejects.toThrow(/bad contour tile/)
    expect(tile).not.toHaveBeenCalled()
  })
})

// ---------- Colours ----------

describe('colours', () => {
  const theme = readFileSync(join(import.meta.dirname, '..', 'src', 'theme.css'), 'utf8')
  const inTheme = (name: string) => new RegExp(`${name}:\\s*(#[0-9a-f]{3,8});`).exec(theme)?.[1]

  /** WCAG 2 contrast between two colours, the first drawn over the second at an opacity. */
  function contrast(top: string, under: string, opacity = 1): number {
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
    const mix = rgb(top).map((v, i) => v * opacity + rgb(under)[i] * (1 - opacity))
    const lum = (c: number[]) => {
      const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const [a, b] = [lum(mix), lum(rgb(under))].sort((x, y) => y - x)
    return (a + 0.05) / (b + 0.05)
  }

  it('are src/theme.css’s: the values used where there is no page are the same ones', () => {
    expect(CONTOUR_COLOURS_DEFAULT).toEqual({
      line: inTheme('--contour-line'),
      text: inTheme('--contour-text'),
      halo: inTheme('--contour-halo'),
      satLine: inTheme('--contour-sat-line'),
      satCasing: inTheme('--contour-sat-casing'),
      satText: inTheme('--contour-sat-text'),
      satHalo: inTheme('--contour-sat-halo'),
    })
    expect(Object.values(CONTOUR_COLOURS_DEFAULT).every((v) => /^#[0-9a-f]{6}$/.test(v))).toBe(true)
  })

  it('are read from the page when there is one', () => {
    document.documentElement.style.setProperty('--contour-line', '#123456')
    document.documentElement.style.setProperty('--contour-sat-halo', ' #abcdef ')
    try {
      expect(layers.contourColours()).toEqual({ ...CONTOUR_COLOURS_DEFAULT, line: '#123456', satHalo: '#abcdef' })
    } finally {
      document.documentElement.style.removeProperty('--contour-line')
      document.documentElement.style.removeProperty('--contour-sat-halo')
    }
  })

  it('no colour is written in the layer code itself, except the copy of theme.css’s for tests', () => {
    const source = readFileSync(join(import.meta.dirname, '..', 'src', 'map', 'contour-layers.ts'), 'utf8')
    const outside = source.replace(/export const CONTOUR_COLOURS_DEFAULT[\s\S]*?\n}\n/, '')
    expect(outside).not.toBe(source)
    expect(outside.match(/#[0-9a-fA-F]{3,8}\b|rgba?\(/g)).toBeNull()
  })

  it('the brown line stands out from the streets map’s ground: heavier lines 3:1 or more, and the thin ones too', () => {
    const ground = '#f2efe9' // the streets map's land (test/theme.test.ts: MAPS)
    const [, line] = contourLayerSpecs('m', false, CONTOUR_COLOURS_DEFAULT)
    const opacity = (line.paint as { 'line-opacity': [string, unknown, number, number] })['line-opacity']
    const [heavy, thin] = [opacity[2], opacity[3]]
    expect(contrast(CONTOUR_COLOURS_DEFAULT.line, ground, heavy)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(CONTOUR_COLOURS_DEFAULT.line, ground, thin)).toBeGreaterThanOrEqual(3)
  })

  it('heights read on their halo at 7:1 or more, on either base map', () => {
    expect(contrast(CONTOUR_COLOURS_DEFAULT.text, CONTOUR_COLOURS_DEFAULT.halo)).toBeGreaterThanOrEqual(7)
    expect(contrast(CONTOUR_COLOURS_DEFAULT.satText, CONTOUR_COLOURS_DEFAULT.satHalo)).toBeGreaterThanOrEqual(7)
  })

  it('over satellite, the light line or its dark casing stands out 3:1 from forest, snow, rock and water alike', () => {
    for (const under of ['#000000', '#ffffff', '#3f5b2e', '#8a8a86', '#1d3b53', '#d9d3c7']) {
      const best = Math.max(contrast(CONTOUR_COLOURS_DEFAULT.satLine, under), contrast(CONTOUR_COLOURS_DEFAULT.satCasing, under))
      expect(best, under).toBeGreaterThanOrEqual(3)
    }
  })

  it('heavier lines are wider than thin ones at every zoom, and only they carry a height', () => {
    const [casing, line, label] = contourLayerSpecs('m', true, CONTOUR_COLOURS_DEFAULT)
    const width = (line.paint as { 'line-width': unknown[] })['line-width'] as [string, unknown, unknown, number, [string, unknown, number, number], number, [string, unknown, number, number]]
    expect(width.slice(0, 3)).toEqual(['interpolate', ['linear'], ['zoom']])
    for (const stop of [width[4], width[6]]) {
      expect(stop[1]).toEqual(['==', ['get', 'heavy'], 1])
      expect(stop[2]).toBeGreaterThan(stop[3] * 1.5)
      expect(stop[3]).toBeGreaterThanOrEqual(0.5)
      expect(stop[2]).toBeLessThanOrEqual(2)
    }
    expect((label as { filter: unknown }).filter).toEqual(['==', ['get', 'heavy'], 1])
    expect((label.layout as Record<string, unknown>)['symbol-placement']).toBe('line')
    // The casing is the same line, wider.
    const casingWidth = (casing.paint as { 'line-width': unknown[] })['line-width'] as typeof width
    expect(casingWidth[4][3]).toBeGreaterThan(width[4][3])
  })
})

// ---------- What the row says ----------

describe('contourStatus', () => {
  const view = (zoom: number) => ({ zoom, box: [-122.05, 54.07, -121.95, 54.13] as [number, number, number, number] })
  const all = (outcome: 'drawn' | 'edge' | 'none' | undefined) => () => outcome
  const base = { on: true, basemap: 'streets' as const, unit: 'm' as const, online: true }

  it('off: what the lines are, in the unit chosen, and no warning', () => {
    expect(contourStatus({ ...base, on: false, view: view(13), outcome: all('none') })).toEqual({ line: 'Lines of equal height, in metres', warn: false })
    expect(contourStatus({ ...base, on: false, unit: 'ft', view: null, outcome: all(undefined) })).toEqual({ line: 'Lines of equal height, in feet', warn: false })
  })

  it('on, lines made for the view: the step at this zoom, in the unit', () => {
    expect(contourStatus({ ...base, view: view(13.2), outcome: all('drawn') })).toEqual({ line: 'A line every 50 m, a heavier one every 250 m.', warn: false })
    expect(contourStatus({ ...base, view: view(14.5), unit: 'ft', outcome: all('drawn') })).toEqual({ line: 'A line every 100 ft, a heavier one every 500 ft.', warn: false })
    expect(contourStatus({ ...base, view: view(10), unit: 'ft', outcome: all('edge') })).toEqual({ line: 'A line every 2,000 ft, a heavier one every 10,000 ft.', warn: false })
    // Zoomed in past the closest tiles: still the finest step.
    expect(contourStatus({ ...base, view: view(18), outcome: all('drawn') }).line).toBe('A line every 20 m, a heavier one every 100 m.')
  })

  it('on, tiles still being made: the step, without claiming or denying anything yet', () => {
    expect(contourStatus({ ...base, view: view(12), outcome: all(undefined) })).toEqual({ line: 'A line every 100 m, a heavier one every 500 m.', warn: false })
  })

  it('zoomed out past zoom 10: says to zoom in, whatever the tiles say', () => {
    expect(contourStatus({ ...base, view: view(9.9), outcome: all('none') })).toEqual({ line: 'Zoom in to see them: none are drawn this far out.', warn: false })
  })

  it('no terrain for the view, with signal: says there are no lines yet, as a warning', () => {
    expect(contourStatus({ ...base, view: view(13), outcome: all('none') })).toEqual({ line: 'No lines here yet: the terrain for this view hasn’t loaded.', warn: true })
  })

  it('no terrain for the view and no signal: says why, and where they do draw', () => {
    expect(contourStatus({ ...base, online: false, view: view(13), outcome: all('none') })).toEqual({
      line: 'No lines here: no terrain is saved for this view, and there is no signal. They draw wherever an offline area is saved.',
      warn: true,
    })
  })

  it('terrain for part of the view: the step, and that part has none', () => {
    let n = 0
    const some = () => (n++ % 2 ? ('none' as const) : ('drawn' as const))
    expect(contourStatus({ ...base, online: false, view: view(13), outcome: some })).toEqual({
      line: 'A line every 50 m, a heavier one every 250 m. No terrain for part of this view: no lines there.',
      warn: true,
    })
  })

  it('a custom map open on its own: says the lines are not drawn, and why', () => {
    expect(contourStatus({ ...base, basemap: 'none', view: view(13), outcome: all('drawn') })).toEqual({
      line: 'Not drawn while a map is open on its own: they belong to the base map.',
      warn: false,
    })
  })

  it('never says a step is on the map when every tile in view came out empty-handed', () => {
    for (const zoom of [10, 11.5, 13, 15, 17]) {
      for (const online of [true, false]) {
        const said = contourStatus({ ...base, online, view: view(zoom), outcome: all('none') })
        expect(said.line).not.toMatch(/A line every/)
        expect(said.warn).toBe(true)
      }
    }
  })
})

describe('viewTiles', () => {
  // The usual tile sums, written out again here.
  const tx = (lng: number, z: number) => Math.floor(((lng + 180) / 360) * 2 ** z)
  const ty = (lat: number, z: number) => Math.floor(((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z)

  it('are the tiles the map draws the view from: at the zoom’s whole number, 15 at most', () => {
    const box: [number, number, number, number] = [-122.02, 54.09, -121.98, 54.11]
    for (const [zoom, z] of [[13.4, 13], [10, 10], [15.9, 15], [18.2, 15]] as const) {
      const tiles = viewTiles(box, zoom)
      const want: string[] = []
      for (let y = ty(54.11, z); y <= ty(54.09, z); y++) for (let x = tx(-122.02, z); x <= tx(-121.98, z); x++) want.push(`${z}/${x}/${y}`)
      expect(tiles.map((t) => `${t.z}/${t.x}/${t.y}`)).toEqual(want)
      expect(tiles.length).toBeGreaterThan(0)
    }
  })

  it('never more than 64, however much a tilted view takes in: the middle ones', () => {
    const tiles = viewTiles([-124, 52, -120, 56], 13)
    expect(tiles).toHaveLength(64)
    const xs = tiles.map((t) => t.x)
    const mid = tx(-122, 13)
    expect(Math.min(...xs)).toBeLessThanOrEqual(mid)
    expect(Math.max(...xs)).toBeGreaterThanOrEqual(mid)
  })

  it('wrap round the world and stop at its top', () => {
    const tiles = viewTiles([-180.01, 84.9, -179.99, 85.2], 10)
    expect(tiles.every((t) => t.x >= 0 && t.x < 1024 && t.y >= 0 && t.y < 1024)).toBe(true)
    expect(new Set(tiles.map((t) => t.x))).toEqual(new Set([1023, 0]))
  })
})

// ---------- On: MapView and the row, through the real protocol and client ----------

describe('switched on, in MapView', () => {
  const protocol = () => seen.protocols.find(([name]) => name === 'carmanah-contour')?.[1]
  /** The tiles of the stand-in map's view at its zoom (12): what MapLibre would ask for. */
  const inView = () => viewTiles([-122.05, 54.07, -121.95, 54.13], 12)

  it('the lines go on as soon as the style is read, in the Altitude setting’s unit, and come off with the switch', () => {
    resetContourProtocol()
    const map = renderMap({ showContours: true })
    expect(map.sources.has('contours')).toBe(false)
    act(() => map.emit('style.load'))
    expect(map.sources.get('contours')!.tiles).toEqual(['carmanah-contour://tile/m/{z}/{x}/{y}'])
    expect(map.order.slice(map.order.indexOf('hillshade'), map.order.indexOf('hillshade') + 5)).toEqual(['hillshade', 'contour-casing', 'contour-line', 'contour-label', 'waterway_tunnel'])
    expect(protocol()).toBeTypeOf('function')
    // Adding the layers makes no tile: no client, no worker, until the map asks for one.
    expect(seen.workers).toBe(0)

    act(() => setUnitSettings({ altitude: 'ft' }))
    expect(map.sources.get('contours')!.tiles).toEqual(['carmanah-contour://tile/ft/{z}/{x}/{y}'])

    renderMap({ showContours: true, basemap: 'satellite' })
    expect((map.specs.get('contour-casing')!.layout as Record<string, unknown>).visibility).toBe('visible')

    renderMap({ showContours: true, basemap: 'none' })
    expect(map.sources.has('contours')).toBe(false)
    expect(map.contourLayers()).toEqual([])

    renderMap({ showContours: true, basemap: 'streets' })
    expect(map.contourLayers()).toHaveLength(3)

    renderMap({ showContours: false })
    expect(map.sources.has('contours')).toBe(false)
    expect(map.contourLayers()).toEqual([])
    expect(seen.workers).toBe(0)
  })

  it('no signal and nothing saved: every tile is empty, nothing is invented, and the row says there are no lines and why', async () => {
    vi.stubGlobal('Worker', undefined)
    const fetched: string[] = []
    vi.stubGlobal('fetch', (url: string) => {
      fetched.push(String(url))
      return Promise.reject(new TypeError('Failed to fetch'))
    })
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    resetContourProtocol()
    const map = renderMap({ showContours: true })
    act(() => map.emit('style.load'))
    for (const t of inView()) {
      const answer = await protocol()!({ url: `carmanah-contour://tile/m/${t.z}/${t.x}/${t.y}` }, new AbortController())
      expect(answer.data.byteLength).toBe(0)
    }
    // It did try for the terrain, at the address the map uses, and nowhere else.
    expect(fetched.length).toBeGreaterThan(0)
    expect(fetched.every((u) => /^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\/11\/\d+\/\d+\.png$/.test(u))).toBe(true)

    const { contourClient } = await import('../src/lib/contours/client')
    for (const t of inView()) expect(contourClient().outcome(t)).toBe('none')
    // Nothing was made, so no worker was needed.
    expect(contourClient().stats.made).toBe(0)

    // The map goes: whatever was started for it is stopped.
    await act(async () => root.unmount())
    root = createRoot(host)
    expect(contourClient().idle).toBe(true)
  })

  it('with the row up while tiles come out empty: "No lines here", in the warning colour; with terrain: the step', async () => {
    vi.stubGlobal('Worker', undefined) // no worker in this test: the page makes the tiles
    let terrain = false
    vi.stubGlobal('fetch', (url: string) => {
      const m = /terrarium\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(String(url))!
      if (!terrain) return Promise.reject(new TypeError('Failed to fetch'))
      const tile = { z: +m[1], x: +m[2], y: +m[3] }
      return Promise.resolve(new Response(bufferOf(terrainPng((px, py) => hills(tile, px, py)))))
    })
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    resetContourProtocol()
    const map = new FakeMap()
    syncContours(map as unknown as MlMap, { on: true, unit: 'm', basemap: 'streets' }, layers.contourMapDeps({ addProtocol: (name, load) => void seen.protocols.push([name, load as never]) }))
    const load = seen.protocols[seen.protocols.length - 1][1]
    const row = renderRow({ enabled: true, map })
    expect(row.says()).toBe('A line every 100 m, a heavier one every 500 m.')

    const ask = async () => {
      const sizes: number[] = []
      for (const t of inView()) sizes.push((await load({ url: `carmanah-contour://tile/m/${t.z}/${t.x}/${t.y}` }, new AbortController())).data.byteLength)
      return sizes
    }
    // No signal, nothing saved.
    await act(async () => void expect((await ask()).every((n) => n === 0)).toBe(true))
    expect(row.says()).toBe('No lines here: no terrain is saved for this view, and there is no signal. They draw wherever an offline area is saved.')
    expect(row.warns()).toBe(true)

    // Signal back: the map is told to ask for those tiles again, and this time there is terrain.
    terrain = true
    online.mockReturnValue(true)
    await act(async () => void window.dispatchEvent(new Event('online')))
    expect(map.refreshed).toEqual([['contours', undefined]])
    await act(async () => void expect((await ask()).every((n) => n > 200)).toBe(true))
    expect(row.says()).toBe('A line every 100 m, a heavier one every 500 m.')
    expect(row.warns()).toBe(false)

    // Switched off: everything stops, and the row goes back to saying what the lines are.
    syncContours(map as unknown as MlMap, { on: false, unit: 'm', basemap: 'streets' }, layers.contourMapDeps({ addProtocol: () => {} }))
    renderRow({ enabled: false, map })
    expect(row.says()).toBe('Lines of equal height, in metres')
    const { contourClient } = await import('../src/lib/contours/client')
    expect(contourClient().idle).toBe(true)
  })

  it('the row says so when a custom map is open on its own', () => {
    const row = renderRow({ enabled: true, map: new FakeMap(), basemap: 'none' })
    expect(row.says()).toBe('Not drawn while a map is open on its own: they belong to the base map.')
    expect(row.box.checked).toBe(true)
  })

  it('the row follows the map’s zoom', () => {
    const map = new FakeMap()
    const row = renderRow({ enabled: true, map })
    expect(row.says()).toBe('A line every 100 m, a heavier one every 500 m.')
    map.zoom = 14.6
    act(() => map.emit('moveend'))
    expect(row.says()).toBe('A line every 20 m, a heavier one every 100 m.')
    map.zoom = 8
    act(() => map.emit('moveend'))
    expect(row.says()).toBe('Zoom in to see them: none are drawn this far out.')
    act(() => setUnitSettings({ altitude: 'ft' }))
    map.zoom = 13
    act(() => map.emit('moveend'))
    expect(row.says()).toBe('A line every 200 ft, a heavier one every 1,000 ft.')
  })
})
