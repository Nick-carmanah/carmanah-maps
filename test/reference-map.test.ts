/**
 * Built-in layers on the map (src/map/reference-layers.ts, tap-target.ts):
 * where their layers go in the map's stack, whichever of the packs and the
 * map is ready first, and which of the things under a tap opens.
 *
 * What must hold: a built-in pin stays in view, and opens on a tap, when it
 * lies inside one of the person's areas, under one of their lines, on an
 * opened GeoPDF or inside a live fire perimeter; one of the person's own pins
 * on the same spot is on top and wins the tap.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Map as MlMap } from 'maplibre-gl'
import { describe, expect, it } from 'vitest'
import type { ReferenceFeature } from '../src/lib/reference-layers'
import {
  drawReference,
  drawReferenceWhenReady,
  REFERENCE_BEFORE,
  REFERENCE_LAYERS,
  REFERENCE_SOURCE,
  removeReference,
} from '../src/map/reference-layers'
import { opensFeature, pickTapTarget, tapRank } from '../src/map/tap-target'

/** MapView's own layers that matter here, bottom to top, as its `load` handler adds them. */
const RASTER = 'raster-opened-geopdf'
const GRID = ['grid-lines', 'grid-refs']
const LIVE = ['live-perim-fill', 'live-perim-line', 'live-pts', 'live-pts-label']
const MY_DATA = ['uf-fill', 'uf-line', 'uf-pts', 'uf-sym', 'uf-label']
const ON_TOP = ['fence-line', 'track-casing', 'track-tail-casing', 'track-line', 'track-tail-line', 'nav-line']
const MAPVIEW_LAYERS = [RASTER, ...GRID, ...LIVE, ...MY_DATA, ...ON_TOP]

type Listener = () => void

/** The parts of a MapLibre map these functions use: an ordered layer stack, sources, events. */
class FakeMap {
  /** Bottom to top. */
  layers: string[] = ['background', 'water', 'roads']
  sources = new Map<string, { data: unknown }>()
  listeners = new Map<string, Set<Listener>>()
  added: Array<{ id: string; before: string | undefined }> = []
  /** A map whose style isn't parsed yet refuses everything. */
  styleParsed = true

  getLayer(id: string) {
    return this.layers.includes(id) ? { id } : undefined
  }
  addLayer(layer: { id: string }, before?: string) {
    if (!this.styleParsed) throw new Error('Style is not done loading')
    if (this.layers.includes(layer.id)) throw new Error(`Layer "${layer.id}" already exists`)
    this.added.push({ id: layer.id, before })
    if (before === undefined) this.layers.push(layer.id)
    else {
      const at = this.layers.indexOf(before)
      if (at < 0) throw new Error(`Cannot add layer "${layer.id}" before non-existing layer "${before}"`)
      this.layers.splice(at, 0, layer.id)
    }
  }
  removeLayer(id: string) {
    this.layers = this.layers.filter((l) => l !== id)
  }
  getSource(id: string) {
    const source = this.sources.get(id)
    return source && { setData: (data: unknown) => void (source.data = data) }
  }
  addSource(id: string, spec: { data: unknown }) {
    if (!this.styleParsed) throw new Error('Style is not done loading')
    this.sources.set(id, { data: spec.data })
  }
  removeSource(id: string) {
    this.sources.delete(id)
  }
  on(type: string, fn: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
  }
  off(type: string, fn: Listener) {
    this.listeners.get(type)?.delete(fn)
  }
  fire(type: string) {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn()
  }
  waiting() {
    return [...this.listeners.values()].reduce((n, set) => n + set.size, 0)
  }
  /** MapView's `load` handler: its layers go on top of whatever is there. */
  mapViewLoads() {
    for (const id of MAPVIEW_LAYERS) this.layers.push(id)
    this.fire('styledata')
    this.fire('load')
  }
  pinCount() {
    return (this.sources.get(REFERENCE_SOURCE)?.data as { features: unknown[] } | undefined)?.features.length
  }
  /** As the real thing, for the functions under test. */
  get map() {
    return this as unknown as MlMap
  }
}

const pin = (n: number): ReferenceFeature =>
  ({
    id: `ref:sample-medical:${n}`,
    layerId: 'ref:sample-medical',
    packId: 'sample-medical',
    kind: 'pin',
    name: `Pin ${n}`,
    coordinates: [-125 + n / 10, 52],
    symbol: 'medical',
    color: '#d32f2f',
  }) as ReferenceFeature
const PINS = [pin(0), pin(1), pin(2)]

const index = (map: FakeMap, id: string) => map.layers.indexOf(id)

/** Built-in pins are above everything they could be lost under, and under the person's own pins. */
function expectRightPlace(map: FakeMap) {
  expect(map.layers.filter((l) => l.startsWith('ref-'))).toEqual([...REFERENCE_LAYERS])
  const lowest = index(map, 'ref-pts')
  for (const under of [RASTER, ...GRID, ...LIVE, 'uf-fill', 'uf-line']) expect(index(map, under), under).toBeLessThan(lowest)
  const highest = index(map, 'ref-label')
  for (const over of ['uf-pts', 'uf-sym', 'uf-label', ...ON_TOP]) expect(index(map, over), over).toBeGreaterThan(highest)
}

describe('where built-in layers go in the map’s stack', () => {
  it('goes just under the person’s own pins when the map already has its layers', () => {
    const map = new FakeMap()
    map.mapViewLoads()
    expect(drawReference(map.map, PINS)).toBe(true)
    expect(map.added.map((a) => a.before)).toEqual([REFERENCE_BEFORE, REFERENCE_BEFORE, REFERENCE_BEFORE])
    expect(map.pinCount()).toBe(3)
    expectRightPlace(map)
  })

  it('adds nothing while the layer it goes under is missing: the packs were ready before the map', () => {
    // The style is parsed, so the map would take a source and layers; MapView
    // hasn't added its own yet. Anything added now would end up under them.
    const map = new FakeMap()
    const before = [...map.layers]
    expect(drawReference(map.map, PINS)).toBe(false)
    expect(map.layers).toEqual(before)
    expect(map.sources.size).toBe(0)
    expect(map.added).toEqual([])
  })

  it('adds nothing while the style isn’t parsed either', () => {
    const map = new FakeMap()
    map.styleParsed = false
    expect(drawReference(map.map, PINS)).toBe(false)
    expect(map.sources.size).toBe(0)
  })

  it('has nothing to do, and says so, for no pins on a map that never had any', () => {
    const map = new FakeMap()
    expect(drawReference(map.map, [])).toBe(true)
    expect(map.sources.size).toBe(0)
  })

  it('changes the pins without adding layers twice, and clears them with an empty list', () => {
    const map = new FakeMap()
    map.mapViewLoads()
    drawReference(map.map, PINS)
    expect(drawReference(map.map, PINS.slice(0, 1))).toBe(true)
    expect(map.pinCount()).toBe(1)
    expect(drawReference(map.map, [])).toBe(true)
    expect(map.pinCount()).toBe(0)
    expect(map.added).toHaveLength(3)
    expectRightPlace(map)
  })

  it('ends up in the same place whichever is ready first: packs before the map’s `load`', () => {
    const map = new FakeMap()
    const stop = drawReferenceWhenReady(map.map, PINS)
    expect(map.sources.size).toBe(0)
    expect(map.waiting()).toBeGreaterThan(0)
    // Changes to the style before MapView's layers exist don't draw anything either.
    map.fire('styledata')
    expect(map.sources.size).toBe(0)
    map.mapViewLoads()
    expect(map.pinCount()).toBe(3)
    expectRightPlace(map)
    // Drawn once, and no longer listening.
    expect(map.added).toHaveLength(3)
    expect(map.waiting()).toBe(0)
    stop()
  })

  it('…and the map’s `load` before the packs', () => {
    const map = new FakeMap()
    map.mapViewLoads()
    drawReferenceWhenReady(map.map, PINS)
    expect(map.waiting()).toBe(0)
    expect(map.pinCount()).toBe(3)
    expectRightPlace(map)
  })

  it('stops waiting when told to (a newer list is on its way, or the map is going)', () => {
    const map = new FakeMap()
    const stop = drawReferenceWhenReady(map.map, PINS)
    stop()
    expect(map.waiting()).toBe(0)
    map.mapViewLoads()
    expect(map.sources.size).toBe(0)
    // The newer list then draws.
    drawReferenceWhenReady(map.map, PINS.slice(0, 2))
    expect(map.pinCount()).toBe(2)
  })

  it('takes its layers and source off again', () => {
    const map = new FakeMap()
    map.mapViewLoads()
    drawReference(map.map, PINS)
    removeReference(map.map)
    expect(map.layers.filter((l) => l.startsWith('ref-'))).toEqual([])
    expect(map.sources.size).toBe(0)
  })

  it('goes under a layer MapView really adds, after its areas and lines and before its pins’ symbols', () => {
    // If MapView renames or reorders these, built-in pins would never draw,
    // or draw in the wrong place: this is the check that says so.
    const source = readFileSync(join(import.meta.dirname, '../src/map/MapView.tsx'), 'utf8')
    const at = (id: string) => source.indexOf(`id: '${id}'`)
    expect(at(REFERENCE_BEFORE)).toBeGreaterThan(0)
    const order = ['live-perim-fill', 'live-perim-line', 'live-pts', 'uf-fill', 'uf-line', REFERENCE_BEFORE, 'uf-sym', 'uf-label']
    for (const id of order) expect(at(id), id).toBeGreaterThan(0)
    // Live fire layers are added by a function MapView calls before the one for My Data.
    expect(source.indexOf('addLiveFireLayers(map)\n')).toBeLessThan(source.indexOf('addUserFeatureLayers(map)\n'))
    for (const [a, b] of [
      ['uf-fill', 'uf-line'],
      ['uf-line', REFERENCE_BEFORE],
      [REFERENCE_BEFORE, 'uf-sym'],
      ['uf-sym', 'uf-label'],
    ]) {
      expect(at(a), `${a} before ${b}`).toBeLessThan(at(b))
    }
  })
})

describe('which of the things under a tap opens', () => {
  /** What the map reports at a point: top-most first. */
  const hits = (...layerIds: string[]) => layerIds.map((id, n) => ({ layer: { id }, properties: { id: `${id}#${n}` } }))
  const opened = (...layerIds: string[]) => pickTapTarget(hits(...layerIds))?.layer.id

  it('opens a built-in pin inside one of the person’s areas, though the area is what covers the spot', () => {
    expect(opened('ref-sym', 'uf-line', 'uf-fill')).toBe('ref-sym')
    // Even if the area were drawn above it.
    expect(opened('uf-fill', 'ref-sym')).toBe('ref-sym')
    expect(opened('uf-line', 'uf-fill', 'ref-pts')).toBe('ref-pts')
  })

  it('opens a built-in pin under one of the person’s lines', () => {
    expect(opened('uf-line', 'ref-sym')).toBe('ref-sym')
    expect(opened('ref-sym', 'uf-line')).toBe('ref-sym')
  })

  it('opens a built-in pin inside a live fire perimeter, or on a fire’s point', () => {
    expect(opened('ref-sym', 'live-perim-line', 'live-perim-fill')).toBe('ref-sym')
    expect(opened('live-perim-fill', 'ref-sym')).toBe('ref-sym')
    expect(opened('live-pts', 'ref-pts')).toBe('ref-pts')
  })

  it('opens a built-in pin on an opened GeoPDF, the grid or the base map: none of those take a tap', () => {
    expect(opened('ref-sym', 'grid-lines', RASTER, 'roads')).toBe('ref-sym')
    expect(opened('grid-lines', RASTER, 'roads')).toBeUndefined()
  })

  it('lets the person’s own pin on the same spot win, wherever it is in the list', () => {
    expect(opened('uf-sym', 'ref-sym', 'uf-fill')).toBe('uf-sym')
    expect(opened('ref-sym', 'uf-pts')).toBe('uf-pts')
    expect(opened('ref-pts', 'uf-fill', 'uf-sym')).toBe('uf-sym')
  })

  it('keeps My Data as it was: a pin, then a line, then an area, then a live fire perimeter', () => {
    expect(opened('uf-sym', 'uf-line', 'uf-fill', 'live-pts')).toBe('uf-sym')
    expect(opened('uf-line', 'uf-fill', 'live-perim-fill')).toBe('uf-line')
    expect(opened('live-pts', 'live-perim-fill')).toBe('live-pts')
  })

  it('opens a live fire’s point drawn inside one of the person’s areas, as it does a built-in pin', () => {
    // Since heat detections (test/heat-map.test.ts): crews draw areas around
    // fires, and the small marks inside them have to open. Before, the area won.
    expect(opened('uf-fill', 'live-pts')).toBe('live-pts')
    expect(opened('live-pts', 'uf-fill')).toBe('live-pts')
  })

  it('takes the top-most of two of the same kind', () => {
    const two = hits('uf-fill', 'ref-sym', 'ref-pts', 'uf-fill')
    expect(pickTapTarget(two)).toBe(two[1])
    const areas = hits('uf-fill', 'uf-fill')
    expect(pickTapTarget(areas)).toBe(areas[0])
  })

  it('never opens on a name: their hit boxes are large and invisible', () => {
    expect(opened('ref-label', 'uf-label', 'live-pts-label')).toBeUndefined()
    expect(opened('uf-label', 'ref-label', 'uf-fill')).toBe('uf-fill')
    expect(opened('ref-label', 'live-perim-fill')).toBe('live-perim-fill')
    expect(tapRank('ref-label')).toBeNull()
  })

  it('opens nothing where there is nothing to open', () => {
    expect(pickTapTarget([])).toBeUndefined()
    expect(opened('roads', 'water')).toBeUndefined()
  })

  it('opens a pin sheet for My Data and built-in pins, and a popup for live fire', () => {
    for (const id of ['uf-pts', 'uf-sym', 'uf-line', 'uf-fill', 'ref-pts', 'ref-sym']) expect(opensFeature(id), id).toBe(true)
    for (const id of ['live-pts', 'live-perim-fill', 'live-perim-line', 'grid-lines', 'ref-label']) {
      expect(opensFeature(id), id).toBe(false)
    }
  })

  it('ranks every layer a built-in pin is drawn on', () => {
    for (const id of REFERENCE_LAYERS) expect(tapRank(id), id).toBe(id.endsWith('-label') ? null : 2)
  })
})
