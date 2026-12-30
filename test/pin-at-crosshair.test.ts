// @vitest-environment jsdom
/**
 * MapView's "Pin at the crosshair" (More > Pin at a place on the map) saves
 * where the crosshair is when it is tapped, not the readout as last taken:
 * in 3D the ground under the crosshair can change between the two (the frame
 * after a move puts the camera's height right; terrain arrives) and, on a
 * weak signal, nothing may tell the readout for a while
 * (src/map/ground-under-crosshair.ts, test/terrain-crosshair.test.ts).
 * MapView on a stand-in for MapLibre, as test/mapview-locate.test.ts, with
 * the crosshair's ground stood in for.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Position } from 'geojson'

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
  sources = new Map<string, { setData: ReturnType<typeof vi.fn>; setUrl: ReturnType<typeof vi.fn> }>()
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
    this.sources.set(id, { setData: vi.fn(), setUrl: vi.fn() })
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
  static all: FakeControl[] = []
  listeners = new Map<string, ((e: unknown) => void)[]>()
  constructor() {
    FakeControl.all.push(this)
  }
  on(type: string, fn: (e: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn])
    return this
  }
  fire(type: string, e: unknown) {
    for (const fn of this.listeners.get(type) ?? []) fn(e)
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

/** The ground under the crosshair, as crosshairGround finds it, and the readout MapView was last told. */
const crosshair = vi.hoisted(() => ({ ground: [0, 0] as number[], tell: null as null | ((at: number[]) => void) }))
vi.mock('../src/map/ground-under-crosshair', () => ({
  crosshairGround: vi.fn(() => crosshair.ground),
  watchCrosshair: vi.fn((_map: unknown, onPlace: (at: number[]) => void) => {
    crosshair.tell = onPlace
    onPlace(crosshair.ground)
    return () => {}
  }),
  keepCrosshairOnGround: vi.fn(() => () => {}),
}))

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
})

const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)!

describe('Pin at the crosshair', () => {
  it('saves the ground under the crosshair when it is tapped, though the readout was taken before it changed', () => {
    const readout: Position = [-117.6, 51.3]
    const after: Position = [-117.6, 51.29760280421969]
    crosshair.ground = readout
    const onDropPin = vi.fn()
    render({ pinMode: true, onDropPin })
    // The readout shows where the crosshair was when it was last told…
    expect(host.querySelector('.coord-text')?.textContent).toMatch(/51°18\.000'N/)
    // …then the ground under the crosshair changes, and nothing has told the readout yet.
    crosshair.ground = after
    act(() => void button('Pin at the crosshair').click())
    expect(onDropPin).toHaveBeenCalledTimes(1)
    expect(onDropPin.mock.calls[0][0]).toEqual(after)
  })

  it('the readout follows what it is told', () => {
    crosshair.ground = [-117.6, 51.3]
    render({ pinMode: true })
    act(() => crosshair.tell!([-117.6, 51.29760280421969]))
    expect(host.querySelector('.coord-text')?.textContent).toMatch(/51°17\.856'N/)
  })
})
