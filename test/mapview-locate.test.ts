// @vitest-environment jsdom
/**
 * MapView's own code around Locate, on a stand-in for MapLibre (as
 * mapview-wiring.test.ts) with locate.ts's stopFollowing, followAgain and
 * tapLocate watched (their behaviour on MapLibre's own map is in
 * locate-follow.test.ts): Go to's preview, closed without going, puts back
 * the view and zoom from before and follows again only if the preview
 * stopped it; Go to itself doesn't; a fit the app makes by itself at launch
 * leaves Locate alone; the Locate button goes through tapLocate.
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
  moves: [string, unknown][] = []
  jumpTo(o: unknown) {
    this.moves.push(['jumpTo', o])
  }
  easeTo(o: unknown) {
    this.moves.push(['easeTo', o])
  }
  fitBounds(_bounds: unknown, o: unknown, eventData?: unknown) {
    this.moves.push(['fitBounds', { ...(o as object), eventData }])
  }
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

const locate = vi.hoisted(() => ({ stopped: true }))
vi.mock('../src/map/locate', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/map/locate')>()
  return {
    ...real,
    stopFollowing: vi.fn(() => locate.stopped),
    followAgain: vi.fn(),
    tapLocate: vi.fn(),
    showBounds: vi.fn(real.showBounds),
  }
})
const { stopFollowing, followAgain, tapLocate, showBounds } = await import('../src/map/locate')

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
        ...extra,
      }),
    ),
  )
  return FakeMap.last
}

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  locate.stopped = true
  vi.mocked(stopFollowing).mockClear()
  vi.mocked(followAgain).mockClear()
  vi.mocked(tapLocate).mockClear()
  vi.mocked(showBounds).mockClear()
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

const sleep = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))))
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!

/** Go to's sheet open, a position typed: its preview. */
async function preview(map: FakeMap) {
  const input = host.querySelector<HTMLInputElement>('.coord-paste input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '53.9 -122.7')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  act(() => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  await sleep(400)
  expect(map.moves.some(([m]) => m === 'easeTo'), 'previewed').toBe(true)
}

describe('MapView: Go to’s preview and Locate', () => {
  it('closed without going: the view and zoom from before, and following again if the preview stopped it', async () => {
    const map = render({ openSearchNonce: 1 })
    await preview(map)
    expect(stopFollowing).toHaveBeenCalled()
    map.moves = []
    act(() => void button('Close').click())
    // Back to the view before the preview (the stand-in's: zoom 12), exactly; then following, from there.
    expect(map.moves).toEqual([['jumpTo', { center: { lng: -122, lat: 54.1 }, zoom: 12 }]])
    expect(followAgain).toHaveBeenCalledTimes(1)
  })

  it('not following when the preview began: closed, nothing follows', async () => {
    locate.stopped = false
    const map = render({ openSearchNonce: 1 })
    await preview(map)
    act(() => void button('Close').click())
    expect(map.moves.at(-1)).toEqual(['jumpTo', { center: { lng: -122, lat: 54.1 }, zoom: 12 }])
    expect(followAgain).not.toHaveBeenCalled()
  })

  it('Go to stops following and doesn’t follow again', async () => {
    const map = render({ openSearchNonce: 1 })
    await preview(map)
    act(() => void button('Go to').click())
    expect(followAgain).not.toHaveBeenCalled()
    expect(map.moves.at(-1)?.[0]).toBe('easeTo')
  })

  it('a fit the person asked for stops following; one the app makes by itself at launch is marked as Locate’s own kind of move', async () => {
    const bounds = [
      [-120.4, 50.6],
      [-120.3, 50.7],
    ]
    render({ focusRequest: { id: '', nonce: 1, bounds, maxZoom: 18, instant: true, keepFollowing: true } })
    expect(vi.mocked(showBounds).mock.calls.at(-1)?.[3]).toBe(false)
    const map = render({ focusRequest: { id: '', nonce: 2, bounds, maxZoom: 18, instant: true } })
    expect(vi.mocked(showBounds).mock.calls.at(-1)?.[3]).toBe(true)
    const fits = map.moves.filter(([m]) => m === 'fitBounds').map(([, o]) => (o as { eventData?: unknown }).eventData)
    expect(fits).toEqual([{ geolocateSource: true }, undefined])
  })

  it('a tap on Locate while the preview is up: Close neither moves the map nor follows again', async () => {
    const map = render({ openSearchNonce: 1 })
    await preview(map)
    act(() => void host.querySelector<HTMLButtonElement>('[data-ctl=locate]')!.click())
    expect(tapLocate).toHaveBeenCalledTimes(1)
    map.moves = []
    act(() => void button('Close').click())
    expect(map.moves).toEqual([])
    expect(followAgain).not.toHaveBeenCalled()
  })

  it('the Locate button goes through tapLocate', () => {
    const map = render()
    act(() => void host.querySelector<HTMLButtonElement>('[data-ctl=locate]')!.click())
    expect(tapLocate).toHaveBeenCalledWith(map)
  })
})
