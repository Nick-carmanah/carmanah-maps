// @vitest-environment jsdom
/**
 * MapView and the crosshair in 3D. "Pin at the crosshair" (More > Pin at a
 * place on the map) saves where the crosshair is when it is tapped, not the
 * readout as last taken: in 3D the ground under the crosshair can change
 * between the two (the frame after a move puts the camera's height right;
 * terrain arrives) and, on a weak signal, nothing may tell the readout for a
 * while (src/map/ground-under-crosshair.ts, test/terrain-crosshair.test.ts).
 * The readout says so when the camera is too close to the ground to read a
 * position; and the place Go to sends the map to is watched, for the note
 * that says it is hidden (src/components/HiddenPlaceNote.tsx).
 * MapView on a stand-in for MapLibre, as test/mapview-locate.test.ts, with
 * the crosshair's ground and the watch on the place stood in for.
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
  layout: [string, string, unknown][] = []
  setLayoutProperty(id: string, key: string, value: unknown) {
    this.layout.push([id, key, value])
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

/** What the line of sight meets, as the readout is told it. */
type Sight = { ground: number[]; hidden: boolean; tooClose: boolean }
/** The ground under the crosshair, as crosshairGround finds it, and the readout MapView was last told. */
const crosshair = vi.hoisted(() => ({ ground: [0, 0] as number[] | null, tell: null as null | ((at: number[], sight: Sight) => void) }))
vi.mock('../src/map/ground-under-crosshair', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/map/ground-under-crosshair')>()),
  crosshairGround: vi.fn(() => crosshair.ground),
  crosshairSight: vi.fn(() => ({ ground: crosshair.ground, hidden: false, tooClose: false })),
  watchCrosshair: vi.fn((_map: unknown, onPlace: (at: number[], sight: Sight) => void) => {
    crosshair.tell = onPlace
    onPlace(crosshair.ground!, { ground: crosshair.ground!, hidden: false, tooClose: false })
    return () => {}
  }),
  keepCrosshairOnGround: vi.fn(() => () => {}),
}))
/** Each place the hidden-place note was asked to watch, and how to tell it how the last is seen. */
const watched = vi.hoisted(() => ({ places: [] as number[][], tell: null as null | ((seen: string) => void), stops: 0 }))
vi.mock('../src/map/hidden-place', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/map/hidden-place')>()),
  watchPlace: vi.fn((_map: unknown, place: number[], onSeen: (seen: string) => void) => {
    watched.places.push(place)
    watched.tell = onSeen
    return () => void watched.stops++
  }),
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
    const at = [-117.6, 51.29760280421969]
    act(() => crosshair.tell!(at, { ground: at, hidden: true, tooClose: false }))
    expect(host.querySelector('.coord-text')?.textContent).toMatch(/51°17\.856'N/)
  })
})

describe('Pin at the crosshair, nothing of the ground under the crosshair (3D, zoomed in close)', () => {
  it('saves no pin, and says why', () => {
    crosshair.ground = [-117.6, 51.3]
    const onDropPin = vi.fn()
    const onNotify = vi.fn()
    render({ pinMode: true, onDropPin, onNotify })
    crosshair.ground = null
    act(() => void button('Pin at the crosshair').click())
    expect(onDropPin).not.toHaveBeenCalled()
    expect(onNotify).toHaveBeenCalledWith('Too close to the ground to tell where the crosshair is: zoom out.', true)
  })
})

describe('the readout in 3D', () => {
  it('the camera too close to the ground to read a position: it says so, and not where; a position again once it can', () => {
    crosshair.ground = [-118.1781, 50.1103]
    render()
    const slope = [-118.1789, 50.1082]
    act(() => crosshair.tell!(slope, { ground: slope, hidden: true, tooClose: true }))
    const text = () => host.querySelector('.coord-text')?.textContent
    expect(text()).toBe('Too close: zoom out')
    act(() => crosshair.tell!(slope, { ground: slope, hidden: true, tooClose: false }))
    expect(text()).toMatch(/50°06\.492'N 118°10\.734'W/)
  })
})

describe('Go to’s place, hidden behind nearer ground', () => {
  /** Opens Go to's sheet, types a position, and presses one of its buttons. */
  async function goVia(action: 'Go to' | 'Drop pin' | 'Navigate', extra: Record<string, unknown> = {}) {
    const map = render({ openSearchNonce: 1, ...extra })
    act(() => map.emit('style.load'))
    const input = host.querySelector<HTMLInputElement>('.coord-paste input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '53.9 -122.7')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => void input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    await act(async () => new Promise((r) => setTimeout(r, 400)))
    act(() => void [...host.querySelectorAll<HTMLButtonElement>('.dock-actions .btn')].find((b) => b.textContent?.trim() === action)!.click())
    return map
  }

  it('Go to, Drop pin and Navigate from Go to’s sheet: the place gone to is watched', async () => {
    for (const action of ['Go to', 'Drop pin', 'Navigate'] as const) {
      watched.places = []
      await goVia(action)
      expect(watched.places.at(-1), action).toEqual([-122.7, 53.9])
      await act(async () => root.unmount())
      root = createRoot(host)
    }
  })

  it('its note with no room on the map: a dot on the coordinate bar, its words in the bar’s name and in Go to’s sheet', async () => {
    await goVia('Go to')
    const bar = () => host.querySelector<HTMLButtonElement>('.coord-main')!
    expect(bar().querySelector('.coord-mark')).toBeNull()
    // (No layout here: the note can't be seen to fit, so it waits.)
    act(() => watched.tell!('hidden'))
    expect(host.querySelector('.hidden-place-note')?.classList.contains('waits')).toBe(true)
    expect(bar().querySelector('.coord-mark')).not.toBeNull()
    // Said with the bar's name (its position), as a screen reader names it from its words.
    expect(bar().textContent).toMatch(/'W The place you went to is behind the slope in front: tilt less or turn the map\.$/)
    expect(bar().querySelector('.coord-mark')?.getAttribute('aria-hidden')).toBe('true')
    act(() => void bar().click())
    expect(host.querySelector('.coord-status')?.textContent).toContain('The place you went to is behind the slope in front: tilt less or turn the map.')
    // Seen again (in view): the dot goes.
    act(() => void button('Close').click())
    act(() => watched.tell!('in-view'))
    expect(bar().querySelector('.coord-mark')).toBeNull()
  })

  it('Go to’s sheet opened over it, a place looked at and the sheet closed: the place gone to watched again, from where the map comes back to', async () => {
    await goVia('Go to')
    const stops = watched.stops
    const watches = watched.places.length
    act(() => void host.querySelector<HTMLButtonElement>('.coord-main')!.click())
    // Not watched while the sheet is open (its previews move the map off the place)…
    expect(watched.stops).toBe(stops + 1)
    act(() => void button('Close').click())
    // …and watched again once it closes.
    expect(watched.places).toHaveLength(watches + 1)
    expect(watched.places.at(-1)).toEqual([-122.7, 53.9])
  })

  it('hidden: the note under the coordinate bar, and Go to’s ring not drawn; in view: no note, the ring drawn', async () => {
    const map = await goVia('Go to')
    act(() => watched.tell!('hidden'))
    expect(host.querySelector('.hidden-place-note')?.textContent).toContain('Behind the slope in front: tilt less or turn the map')
    expect(map.layout.at(-1)).toEqual(['coord-marker', 'visibility', 'none'])
    act(() => watched.tell!('in-view'))
    expect(host.querySelector('.hidden-place-note')).toBeNull()
    expect(map.layout.at(-1)).toEqual(['coord-marker', 'visibility', 'visible'])
  })
})
