// @vitest-environment jsdom
/**
 * MapView itself, on a stand-in for MapLibre (no WebGL here): its own layers
 * (pins, tracks, live fires) go on as soon as the style is read, not at
 * MapLibre's 'load', which waits for every outside tile in view to answer;
 * a failed tile asks the map to draw again; and the base map's failures reach
 * "No map saved here" on screen, with Try again starting a map that never
 * started.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
URL.createObjectURL ??= () => 'blob:'

type Listener = (e?: unknown) => void

/** Anything MapView reaches for that the stand-in doesn't model: callable, with any property, all doing nothing. */
const nothing: unknown = new Proxy(function () {}, { get: () => nothing, apply: () => undefined })

/** Records what MapView asks of the map; anything it doesn't model is a no-op. */
class FakeMap {
  static last: FakeMap
  listeners = new Map<string, Listener[]>()
  layers = new Set<string>()
  sources = new Map<string, { setData: () => void; setUrl: ReturnType<typeof vi.fn> }>()
  repaints = 0
  sourceLoaded = false
  canvas = document.createElement('canvas')
  constructor() {
    FakeMap.last = this
    return new Proxy(this, {
      get: (target, key: string) => {
        if (key in target) return (target as unknown as Record<string, unknown>)[key]
        return nothing
      },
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
  addSource(id: string) {
    this.sources.set(id, { setData: () => {}, setUrl: vi.fn() })
  }
  getSource(id: string) {
    if (id === 'openmaptiles' && !this.sources.has(id)) this.addSource(id)
    return this.sources.get(id)
  }
  addLayer(layer: { id: string }) {
    this.layers.add(layer.id)
  }
  getLayer(id: string) {
    return this.layers.has(id) ? { id } : undefined
  }
  getStyle() {
    return { layers: [...this.layers].map((id) => ({ id })) }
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
    return { lng: -122, lat: 54.1 }
  }
  getZoom() {
    return 12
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
    return this.sourceLoaded
  }
  triggerRepaint() {
    this.repaints++
  }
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
    addProtocol: () => {},
    importScriptInWorkers: async () => {},
  }
  return { default: lib, ...lib }
})

const { default: MapView } = await import('../src/map/MapView')

let root: Root
let host: HTMLElement

function render(extra: Record<string, unknown> = {}) {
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

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('MapView', () => {
  it('puts its own layers on as soon as the style is read, without waiting for MapLibre’s load', () => {
    const map = render()
    expect(map.layers.has('uf-fill')).toBe(false)
    act(() => map.emit('style.load'))
    for (const id of ['uf-fill', 'track-line', 'live-pts']) expect(map.layers.has(id), id).toBe(true)
    // 'load' (every outside tile answered) adds nothing more, nothing twice.
    const count = map.layers.size
    act(() => map.emit('load'))
    expect(map.layers.size).toBe(count)
  })

  it('asks the map to draw again after a tile fails', () => {
    const map = render()
    act(() => map.emit('error', { sourceId: 'terrain', tile: { tileID: { canonical: { z: 12, x: 1, y: 2 } } }, error: { message: 'x', failure: 'no-answer' } }))
    expect(map.repaints).toBe(1)
  })

  it('a base map that never started: "No map saved here", and Try again starts it again', async () => {
    vi.useFakeTimers()
    const map = render()
    act(() => map.emit('style.load'))
    act(() => map.emit('error', { sourceId: 'openmaptiles', error: { message: 'The basemap needs signal', failure: 'no-answer' } }))
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))
    const note = host.querySelector('.map-notice')!
    expect(note.textContent).toContain('No map saved here. The signal is too weak to load the map.')
    const again = [...note.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!
    act(() => void again.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(map.sources.get('openmaptiles')!.setUrl).toHaveBeenCalledWith('https://tiles.openfreemap.org/planet')
    expect(note.textContent).toContain('Trying again…')
  })

  it('App says so whenever a track is recording, paused, offered back or waiting to be saved', async () => {
    const { readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const app = readFileSync(join(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8')
    expect(app).toContain("bannerUp={track.phase !== 'idle'}")
    expect(app).toMatch(/\{track\.phase !== 'idle' &&[\s\S]{0,600}className="track-chip"/)
  })

  it('keeps the note to one line while the track banner is up (#38’s banner sits over the top of the map)', async () => {
    vi.useFakeTimers()
    const map = render({ bannerUp: true })
    act(() => map.emit('style.load'))
    act(() => map.emit('error', { sourceId: 'openmaptiles', error: { message: 'x', failure: 'offline' } }))
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))
    const note = host.querySelector('.map-notice')!
    expect(note.classList.contains('short')).toBe(true)
    expect(note.textContent).toMatch(/^No map here\./)
  })

  it('with the track banner up, the note steps aside while the map’s credits are open in full, and comes back when they fold', async () => {
    vi.useFakeTimers()
    const map = render({ bannerUp: true })
    act(() => map.emit('style.load'))
    act(() => map.emit('error', { sourceId: 'openmaptiles', error: { message: 'x', failure: 'offline' } }))
    await act(async () => void (await vi.advanceTimersByTimeAsync(300)))
    expect(host.querySelector('.map-notice')).not.toBeNull()
    // The credits sit in the map's foot (MapLibre's control, its "i" opens them in full).
    const credits = [...host.querySelectorAll('.map-foot > div, .map-foot div')].at(-1) as HTMLElement
    expect(credits).toBeTruthy()
    await act(async () => {
      credits.classList.add('maplibregl-compact-show')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(host.querySelector('.map-notice')).toBeNull()
    await act(async () => {
      credits.classList.remove('maplibregl-compact-show')
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(host.querySelector('.map-notice')).not.toBeNull()
  })
})
