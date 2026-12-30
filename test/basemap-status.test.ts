// @vitest-environment jsdom
/**
 * What MapView knows about its base map (hooks/useBasemapStatus.ts), driven
 * with a stand-in for MapLibre's map: the repaint after a tile fails, "no map"
 * said only once every tile in view has answered and taken back on a move,
 * Try again asking only for what failed (or starting a map that never
 * started), tiles asked for again once their server answers, and where the
 * map is looking changing only with a real move.
 */
import { act, createElement, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useBasemapStatus, useShownAfter, type BasemapStatus, type StatusMap } from '../src/hooks/useBasemapStatus'
import { fetchWithin, forgetServers, FROM_CACHE_HEADER, noteResumed } from '../src/lib/net'
import { forgetPrefetched, takePrefetched } from '../src/lib/tile-prefetch'
import { mapNotice, tileAt, viewTiles, type MapCover, type StillOpening, type Tile } from '../src/lib/no-map'
import { handlePackRequest, savedReads, TILEJSON_URL } from '../src/lib/packs/protocol'
import { PackRegistry } from '../src/lib/packs/registry'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

/** A tile in the stand-in's lists; `oz`: the zoom MapLibre draws it for (its `overscaledZ`), past zoom 14. */
type Held = Tile & { oz?: number }
const keyOf = (t: Held) => `${t.z}/${t.x}/${t.y}/${t.oz ?? ''}`
const same = (a: Held) => (b: Held) => keyOf(a) === keyOf(b)

/**
 * Just what the hook uses of MapLibre's map, behaving as MapLibre does on the
 * two points that decide the note: once a streets tile fails, it says every
 * tile has answered until it next asks for a tile; and it takes up a view's
 * tiles as it next draws, after `moveend` for a move without animation.
 */
class FakeMap implements StatusMap {
  private listeners = new Map<string, Set<(e: never) => void>>()
  center = { lng: -122, lat: 54.1 }
  zoom = 12
  /** Where the stand-in keeps no list of what it holds (`held` null): MapLibre's word that every tile it holds has answered, set by hand. */
  sourceLoaded = false
  /**
   * As MapLibre's tile manager (`_sourceErrored`, node_modules/maplibre-gl/src/tile/tile_manager.ts):
   * once a streets tile fails, it says every tile has answered, others still
   * on their way or not, until it next asks for a tile ('dataloading').
   */
  sourceErrored = false
  /** What MapLibre would say it is drawing (null: it can't say). */
  drawn: Held[] | null = []
  refreshed: [string, Tile[]][] = []
  repaints = 0
  setUrl = vi.fn()
  on(type: string, fn: (e: never) => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set())
    this.listeners.get(type)!.add(fn)
  }
  off(type: string, fn: (e: never) => void) {
    this.listeners.get(type)?.delete(fn)
  }
  emit(type: string, e: object = {}) {
    // MapLibre's tile manager hears its source's tile errors before the map passes them on.
    const ev = e as { sourceId?: string; tile?: unknown }
    // Its `_sourceErrored = this._source.loaded()`: true after any failure, the description's included (the
    // source then pretends to have loaded, "so the source will be ignored"); false only for a tile failing
    // while a description is being loaded again.
    if (type === 'error' && ev.sourceId === 'openmaptiles') {
      if (!ev.tile) this.sourceReady = true
      this.sourceErrored = this.sourceReady
    }
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(e as never)
  }
  /** How many tiles wide the view is, at its own zoom. */
  span = 1
  getBounds() {
    const half = (this.span * 360) / 2 ** this.zoom / 2
    const { lng, lat } = this.center
    return { getWest: () => lng - half, getEast: () => lng + half, getSouth: () => lat - half / 2, getNorth: () => lat + half / 2 }
  }
  getCenter() {
    return { ...this.center }
  }
  getZoom() {
    return this.zoom
  }
  /** The streets map's description (TileJSON) is loaded, or has failed: MapLibre's `_source.loaded()` (false while it loads). */
  sourceReady = true
  isSourceLoaded() {
    if (this.sourceErrored) return true
    if (!this.sourceReady) return false
    if (!this.held) return this.sourceLoaded
    return !this.loading.openmaptiles?.length && !this.expired.openmaptiles?.length
  }
  /** Tiles (`z/x/y`) whose bytes come but which MapLibre can't load: each reload fails. */
  reloadFails = new Set<string>()
  /** Tiles MapLibre is loading again, per source (state 'expired'). */
  expired: Record<string, Held[]> = {}
  /** Tiles MapLibre is asking for, per source (state 'loading'; only where it can say what it holds). */
  loading: Record<string, Held[]> = {}
  /** Streets tiles in some other state, by its name (one MapLibre may add or rename later, say). */
  other: { tile: Held; state: string }[] = []
  refreshTiles(source: string, tiles?: Tile[]) {
    this.refreshed.push([source, tiles ?? []])
    const failing = (tiles ?? []).filter((t) => this.reloadFails.has(`${t.z}/${t.x}/${t.y}`))
    // As MapLibre does: a failed tile asked for again is 'expired' at once, then 'errored' again when it can't load.
    for (const t of failing) {
      if (this.held) this.held[source] = (this.held[source] ?? []).filter((h) => !same(t)(h))
      ;(this.expired[source] ??= []).push(t)
      setTimeout(() => {
        this.expired[source] = this.expired[source].filter((h) => !same(t)(h))
        if (this.held) (this.held[source] ??= []).push(t)
        this.emit('error', { sourceId: source, tile: { tileID: { canonical: t } }, error: { message: 'Unimplemented type: 3' } })
      }, 10)
    }
    // Otherwise the tile is taken from memory (fetched first) and loads.
    queueMicrotask(() => {
      for (const t of tiles ?? []) if (!failing.some(same(t))) this.emit('sourcedata', { sourceId: source, tile: { tileID: { canonical: t } } })
    })
  }
  /** Failed tiles MapLibre would hold, per source (null: it can't say, the app falls back on its own record). */
  held: Record<string, Held[]> | null = null
  /** Reading MapLibre's lists throws, looking them up on the map included. */
  styleThrows = false
  triggerRepaint() {
    this.repaints++
  }
  getSource(id: string) {
    if (id === 'openmaptiles') return { setUrl: this.setUrl, tiles: [STREETS] }
    if (id === 'terrain') return { tiles: [TERRAIN] }
    if (id === 'satellite') return { tiles: [SATELLITE] }
    return undefined
  }
  satellite = 'none'
  getLayoutProperty(layer: string) {
    return layer === 'satellite' ? this.satellite : undefined
  }
  get style() {
    if (this.styleThrows) throw new Error('The map is gone')
    const drawn = this.drawn
    const held = this.held
    if (!drawn && !held) return undefined
    const manager = (source: string) => {
      const errored = held?.[source] ?? []
      const expired = held ? (this.expired[source] ?? []) : []
      const loading = held ? (this.loading[source] ?? []) : []
      const entries = new Map<string, Held>()
      const id = (state: string) => (t: Held) => {
        const i = `${state}|${keyOf(t)}`
        entries.set(i, t)
        return i
      }
      const ids = [
        ...(source === 'openmaptiles' && drawn ? drawn : []).map(id('loaded')),
        ...errored.map(id('errored')),
        ...expired.map(id('expired')),
        ...loading.map(id('loading')),
        ...(source === 'openmaptiles' && held ? this.other : []).map((o) => id(o.state)(o.tile)),
      ]
      return {
        // As MapLibre: a tile being loaded again ('expired', 'reloading') counts as having data, even one that failed and has none.
        getRenderableIds: () => ids.filter((i) => /^(loaded|expired|reloading)\|/.test(i)),
        getIds: held ? () => ids : undefined,
        getTileByID: (i: string) => {
          const entry = entries.get(i)
          return entry ? this.tileFor(entry, i.split('|')[0]) : undefined
        },
      }
    }
    return { tileManagers: { openmaptiles: manager('openmaptiles'), terrain: manager('terrain'), satellite: manager('satellite') } }
  }
  /**
   * MapLibre's tile object for an entry in these lists: the same one for as
   * long as the entry is held, whatever its state (a tile asked for afresh is
   * a new entry, and a new object). Its `sourcedata` event carries it.
   */
  private tiles = new WeakMap<Held, { state: string; tileID: { canonical: Tile; overscaledZ?: number } }>()
  tileFor(t: Held, state = 'loaded') {
    let tile = this.tiles.get(t)
    if (!tile) {
      tile = { state, tileID: { canonical: { z: t.z, x: t.x, y: t.y }, ...(t.oz ? { overscaledZ: t.oz } : {}) } }
      this.tiles.set(t, tile)
    }
    tile.state = state
    return tile
  }
  /** The streets tiles in view. */
  view() {
    const b = this.getBounds()
    return viewTiles({ west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth(), center: [this.center.lng, this.center.lat] }, this.zoom)
  }
  /** The streets tiles in view, as tiles. */
  own(): Held[] {
    const v = this.view()
    return v.tiles.map(([x, y]) => ({ z: v.z, x, y }))
  }

  /** What MapLibre takes up when it next draws, after a move (it lets go of tiles and asks for others as it draws). */
  next: (() => void) | null = null
  /** MapLibre draws a frame: it takes up the tiles of the view it is at (asking for one it didn't hold ends `sourceErrored`), then fires `render`. */
  draw() {
    const asked = new Set((this.loading.openmaptiles ?? []).map(keyOf))
    const next = this.next
    this.next = null
    next?.()
    if ((this.loading.openmaptiles ?? []).some((t) => !asked.has(keyOf(t)))) this.sourceErrored = false
    this.emit('render')
  }
  /** `jumpTo`: there at once, and `moveend` there and then; the tiles of where it is (`next`) are taken up when it next draws. */
  jumpTo(to: { center?: { lng: number; lat: number }; zoom?: number }, next?: () => void) {
    this.center = to.center ?? this.center
    this.zoom = to.zoom ?? this.zoom
    this.next = next ?? null
    this.emit('move')
    this.emit('moveend')
  }
  /** `easeTo`: drawn frame by frame on the way, so the tiles of where it ends are taken up before its last frame, at whose start `moveend` fires. */
  easeTo(to: { center?: { lng: number; lat: number }; zoom?: number }, next?: () => void) {
    this.center = to.center ?? this.center
    this.zoom = to.zoom ?? this.zoom
    this.next = next ?? null
    this.emit('move')
    this.draw()
    this.emit('move')
    this.emit('moveend')
    this.draw()
  }
  /** The style changes (a layer shown or hidden): MapLibre says so as it draws, then takes up the tiles it now needs. */
  restyle(next?: () => void) {
    this.next = next ?? null
    this.emit('styledata')
    this.draw()
  }
  /** A streets tile MapLibre is asking for fails: held as failed, then the error. */
  fail(t: Held) {
    this.loading.openmaptiles = (this.loading.openmaptiles ?? []).filter((l) => !same(t)(l))
    if (this.held) (this.held.openmaptiles ??= []).push(t)
    this.emit('error', tileEvent('openmaptiles', t, noAnswer))
  }
  /** A streets tile MapLibre is asking for loads, and is drawn. */
  load(t: Held) {
    this.loading.openmaptiles = (this.loading.openmaptiles ?? []).filter((l) => !same(t)(l))
    if (this.held) this.held.openmaptiles = (this.held.openmaptiles ?? []).filter((h) => !same(t)(h))
    this.drawn = [...(this.drawn ?? []), t]
    this.emit('sourcedata', { sourceId: 'openmaptiles', tile: this.tileFor(t, 'loaded') })
  }
}

const STREETS = 'https://tiles.openfreemap.org/planet/b/{z}/{x}/{y}.pbf'
const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
const SATELLITE = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'
const urlOf = (template: string, t: Tile) => template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y))

/** The network, for the tiles the hook fetches itself: these URLs answer, the rest never do. */
const answering = new Set<string>()
const usualNetwork = (input: unknown) =>
  answering.has(String(input)) ? Promise.resolve(new Response(new Uint8Array(8))) : new Promise<Response>(() => {})
const network = vi.fn(usualNetwork)

const tileEvent = (sourceId: string, t: Tile, error?: object) => ({ sourceId, tile: { tileID: { canonical: t } }, ...(error ? { error } : {}) })
const noAnswer = { message: 'No answer', failure: 'no-answer' }

let root: Root
let host: HTMLElement
let status: BasemapStatus
let renders = 0
let map: FakeMap
/** Every cover the hook has said, render by render. */
let covers: MapCover[] = []
/** Every "still opening" the hook has said, render by render. */
let openings: StillOpening[] = []
/** What the note said, render by render ('no-map', 'opening', or null for none), with no saved areas listed. */
let notes: (string | null)[] = []
/** Saved-area reads the test started, to end them all afterwards. */
let readsStarted: (() => void)[] = []

function Probe({ m }: { m: FakeMap }) {
  status = useBasemapStatus()
  renders++
  covers.push(status.cover)
  openings.push(status.opening)
  notes.push(
    mapNotice({ basemap: 'streets', cover: status.cover, center: [m.center.lng, m.center.lat], zoom: m.zoom, importedCovers: false, saved: [], why: 'offline', opening: status.opening })?.kind ?? null,
  )
  useEffect(() => status.attach(m), [m])
  return null
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const fire = (type: string, e: object = {}) => act(() => map.emit(type, e))
type To = Parameters<FakeMap['jumpTo']>[0]
/** The map moves at once (`jumpTo`); `next`: the tiles MapLibre takes up when it next draws. */
const jump = (to: To, next?: () => void) => act(() => map.jumpTo(to, next))
/** The map moves with animation (`easeTo`). */
const ease = (to: To, next?: () => void) => act(() => map.easeTo(to, next))
/** MapLibre draws the next frame. */
const draw = () => act(() => map.draw())
/** The covers said from now on. */
const coversFrom = () => {
  const from = covers.length
  return () => covers.slice(from)
}

beforeEach(() => {
  vi.useFakeTimers()
  answering.clear()
  network.mockReset()
  network.mockImplementation(usualNetwork)
  vi.stubGlobal('fetch', network)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  map = new FakeMap()
  renders = 0
  covers = []
  openings = []
  notes = []
  readsStarted = []
  act(() => root.render(createElement(Probe, { m: map })))
})
afterEach(async () => {
  for (const ended of readsStarted) ended()
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  forgetServers()
  forgetPrefetched()
})

describe('after a tile fails', () => {
  it('asks the map to draw again (MapLibre fires load and idle only when it draws)', async () => {
    const [x, y] = map.view().tiles[0]
    await fire('error', tileEvent('terrain', { z: 13, x, y }, noAnswer))
    await fire('error', tileEvent('openmaptiles', { z: 12, x, y }, noAnswer))
    expect(map.repaints).toBe(2)
  })
})

describe('"no map" is said only once every streets tile in view has answered', () => {
  it('one tile failed and the others still on their way: no note, though MapLibre says every tile has answered; the note once the last fails, at the app’s own limit; a tile that loads takes it back at once', async () => {
    const here = map.own()
    expect(here.length).toBeGreaterThan(1)
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [...here] }
    const [first, ...rest] = here
    await act(() => map.fail(first)) // no connection to its server: at once
    expect(map.isSourceLoaded()).toBe(true)
    await wait(200)
    expect(status.cover).toBe('loading')
    // The others never answer: they fail at the app's own 8 s limit (src/lib/net.ts), and then the note shows.
    await wait(7600)
    expect(status.cover).toBe('loading')
    for (const t of rest) await act(() => map.fail(t))
    await wait(200)
    expect(status.cover).toBe('blank')
    expect(status.why).toBe('no-answer')
    await act(() => map.load(rest[0]))
    await wait(200)
    expect(status.cover).toBe('drawn')
  })

  it('slow is not missing: one tile failed at once and the others arriving 5 s later never bring the note, and the map is drawn', async () => {
    const here = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [...here] }
    const [first, ...rest] = here
    await act(() => map.fail(first))
    await wait(5000)
    expect(status.cover).toBe('loading')
    for (const t of rest) await act(() => map.load(t))
    await wait(200)
    expect(status.cover).toBe('drawn')
    expect(covers).not.toContain('blank')
  })

  it('kept: moving to a view still on its way takes the note back, once MapLibre draws there, until its tiles answer', async () => {
    await failHere()
    // A new place: MapLibre lets go of the failed tiles and asks for those of where it is, as it next draws.
    await jump({ center: { lng: -120, lat: 54.1 } }, () => {
      map.held!.openmaptiles = []
      map.loading.openmaptiles = map.own()
    })
    await draw()
    expect(status.cover).toBe('loading')
  })

  /** The view's own tiles at zoom 12, all failed, as MapLibre holds them and as the hook heard. */
  async function failHere(): Promise<Tile[]> {
    const here = map.own()
    map.held = { openmaptiles: [...here] }
    for (const t of here) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    await wait(200)
    expect(status.cover).toBe('blank')
    return here
  }

  it('kept: Locate following with no signal keeps the note at every fix, while MapLibre asks for coarser tiles, and for new ground at the edge', async () => {
    const here = await failHere()
    const said = coversFrom()
    // A fix 20 m on: the same tiles in view, and MapLibre asking for their zoom-11 stand-ins as it draws.
    await jump({ center: { lng: map.center.lng + 0.0003, lat: map.center.lat } }, () => {
      map.loading.openmaptiles = here.map((t) => ({ z: 11, x: t.x >> 1, y: t.y >> 1 }))
    })
    expect(map.own()).toEqual(here)
    expect(status.cover).toBe('blank')
    await draw()
    expect(status.cover).toBe('blank')
    // The stand-ins fail too, and the next fix brings new ground in at the edge, on its way: the note stays, as the ground at the centre has failed.
    const [parent, ...others] = map.loading.openmaptiles
    for (const t of others) await act(() => map.fail(t))
    const edge = { z: 12, x: Math.max(...here.map((t) => t.x)) + 1, y: here[0].y }
    await jump({ center: { lng: map.center.lng + 0.0003, lat: map.center.lat } }, () => map.loading.openmaptiles.push(edge))
    await draw()
    await act(() => map.fail(parent))
    await wait(200)
    expect(status.cover).toBe('blank')
    await act(() => map.fail(edge))
    await wait(200)
    expect(status.cover).toBe('blank')
    expect(said()).not.toContain('loading')
    // One that loads is drawn (two zooms coarser at most).
    map.held!.openmaptiles = map.held!.openmaptiles.filter((t) => t !== parent)
    map.drawn = [parent]
    await fire('sourcedata', tileEvent('openmaptiles', parent))
    await wait(200)
    expect(status.cover).toBe('drawn')
  })

  it('kept: turned, the box around the view takes in corner tiles MapLibre never asks for: the note once those it holds have failed, here and after a move, and following keeps it', async () => {
    map.span = 2
    /** The view's tiles MapLibre asks for: not the first (a corner). */
    const asked = () => map.own().slice(1)
    expect(asked().length).toBeGreaterThan(1)
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: asked() }
    for (const t of asked()) await act(() => map.fail(t))
    await wait(200)
    expect(status.cover).toBe('blank')
    // Following: a fix a few metres on, the same tiles in view.
    const said = coversFrom()
    const before = map.own()
    await jump({ center: { lng: map.center.lng + 0.00002, lat: map.center.lat } }, () => {})
    expect(map.own()).toEqual(before)
    await draw()
    await wait(200)
    expect(said()).not.toContain('loading')
    // A new place: no note while its tiles are on their way; the note once they have failed.
    await jump({ center: { lng: -120, lat: 54.1 } }, () => {
      map.held!.openmaptiles = []
      map.loading.openmaptiles = asked()
    })
    await draw()
    expect(status.cover).toBe('loading')
    for (const t of asked()) await act(() => map.fail(t))
    await wait(200)
    expect(status.cover).toBe('blank')
  })

  it('past zoom 14 (Locate goes to 15), the coarser tile MapLibre asks for in place of a failed one can be the same server tile drawn for a zoom less: on its way, it doesn’t take the note down', async () => {
    map.zoom = 15.2
    const own = map.own().map((t) => ({ ...t, oz: 15 }))
    expect(own[0].z).toBe(14)
    map.held = { openmaptiles: [...own] }
    for (const t of own) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    await wait(200)
    expect(status.cover).toBe('blank')
    const said = coversFrom()
    // A fix: MapLibre asks for the same server tiles, drawn for zoom 14, to draw in their place.
    await jump({ center: { lng: map.center.lng + 0.00002, lat: map.center.lat } }, () => {
      map.loading.openmaptiles = own.map((t) => ({ ...t, oz: 14 }))
    })
    await draw()
    await wait(200)
    expect(said()).not.toContain('loading')
    // A step closer, at once: MapLibre asks for those server tiles again, drawn for zoom 16. No note while they are on their way.
    await jump({ zoom: 16.2 }, () => {
      map.loading.openmaptiles = [...map.loading.openmaptiles, ...map.own().map((t) => ({ ...t, oz: 16 }))]
    })
    await draw()
    expect(status.cover).toBe('loading')
  })

  /**
   * Tiles fail at A, the map goes on to B, whose tiles fail too, then back to
   * A by `move`, with the signal back but slow: MapLibre lets go of B's
   * failed tiles and asks for A's afresh, as it draws.
   */
  async function awayAndBack(move: typeof jump): Promise<Tile[]> {
    const here = await failHere()
    const home = { ...map.center }
    await jump({ center: { lng: -120, lat: 54.1 } }, () => {
      map.held!.openmaptiles = []
      map.loading.openmaptiles = map.own()
    })
    await draw()
    expect(status.cover).toBe('loading')
    for (const t of [...map.loading.openmaptiles]) await act(() => map.fail(t))
    await wait(200)
    expect(status.cover).toBe('blank')
    // As at A: MapLibre now says every tile has answered.
    expect(map.isSourceLoaded()).toBe(true)
    await move({ center: home }, () => {
      map.held!.openmaptiles = []
      map.loading.openmaptiles = [...here]
    })
    return here
  }

  it('back at once (closing Go to after a preview; Reduce Motion) to where tiles failed, signal back but slow: no note from MapLibre’s first frame there, while they are asked for again; then drawn', async () => {
    const said = coversFrom()
    const here = await awayAndBack(jump)
    expect(status.cover).toBe('blank') // not drawn yet: the screen still shows B
    await draw()
    const back = coversFrom()
    expect(status.cover).toBe('loading')
    await wait(2500)
    expect(status.cover).toBe('loading')
    expect(back()).not.toContain('blank')
    await act(() => map.load(here[0]))
    await wait(200)
    expect(status.cover).toBe('drawn')
    expect(said()).toContain('blank') // the note at A, and at B
  })

  it('kept: back with animation, the same', async () => {
    const here = await awayAndBack(ease)
    const back = coversFrom()
    expect(status.cover).toBe('loading')
    await wait(2500)
    expect(back()).not.toContain('blank')
    await act(() => map.load(here[0]))
    await wait(200)
    expect(status.cover).toBe('drawn')
  })

  it('back with still no signal: the note again once every tile asked for again has failed, not before (coarser ones still on their way)', async () => {
    const here = await awayAndBack(jump)
    await draw()
    const [first, ...rest] = here
    await act(() => map.fail(first))
    await wait(200)
    expect(status.cover).toBe('loading')
    for (const t of rest) await act(() => map.fail(t))
    map.loading.openmaptiles = here.map((t) => ({ z: 11, x: t.x >> 1, y: t.y >> 1 }))
    await wait(200)
    expect(status.cover).toBe('blank')
  })

  it('back from the background: a move made while the page wasn’t drawing says nothing new until MapLibre draws again; then no note while that view’s tiles load', async () => {
    await awayAndBack(jump)
    await wait(60_000) // no frame drawn meanwhile
    expect(status.cover).toBe('blank') // the screen, when it shows again, still shows B
    await draw()
    expect(status.cover).toBe('loading')
  })

  it('kept: Try again over several rounds, Locate following meanwhile: the note neither goes nor comes back while a tile is loaded again from memory', async () => {
    const here = await failHere()
    // It comes from the server, but MapLibre can't load it: 'expired' for a moment, then failed again.
    const back = here[0]
    map.reloadFails.add(`${back.z}/${back.x}/${back.y}`)
    answering.add(urlOf(STREETS, back))
    // The others fail at once (no connection to them), so each round ends quickly.
    network.mockImplementation((input: unknown) =>
      answering.has(String(input)) ? Promise.resolve(new Response(new Uint8Array(8))) : Promise.reject(new TypeError('Failed to fetch')),
    )
    const said = coversFrom()
    for (let round = 0; round < 3; round++) {
      await act(() => status.retry())
      await wait(1)
      expect(map.expired.openmaptiles).toEqual([back])
      await jump({ center: { lng: map.center.lng + 0.00002, lat: map.center.lat } }, () => {}) // a fix
      expect(status.cover).toBe('blank')
      await draw()
      expect(status.cover).toBe('blank')
      await wait(1000)
      expect(map.expired.openmaptiles).toEqual([])
      expect(status.retrying).toBe(false)
    }
    expect(network).toHaveBeenCalledTimes(3 * here.length)
    expect(said()).not.toContain('loading')
  })

  it('a tile that never answers (a saved area’s read waiting on the phone’s storage) holds the note back 20 s at most once the others have failed, Locate following or not', async () => {
    const here = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [...here] }
    const [stuck, ...rest] = here
    for (const t of rest) await act(() => map.fail(t))
    await wait(10_000)
    expect(status.cover).toBe('loading')
    // A fix meanwhile doesn't start the 20 s again.
    await jump({ center: { lng: map.center.lng + 0.00002, lat: map.center.lat } }, () => {})
    await draw()
    await wait(9_500)
    expect(status.cover).toBe('loading')
    await wait(800) // 20 s from when it was first seen on its way, at the first look after the first failure
    expect(status.cover).toBe('blank')
    // If it comes after all, the map is drawn.
    await act(() => map.load(stuck))
    await wait(200)
    expect(status.cover).toBe('drawn')
  })

  it('started after failing to (no signal at first), its tiles on their way: no note until they answer; then Try again asks for the tiles, not the map', async () => {
    map.held = { openmaptiles: [] }
    await fire('error', { sourceId: 'openmaptiles', error: noAnswer })
    await wait(200)
    expect(status.down).toBe(true)
    expect(status.cover).toBe('blank')
    await act(() => status.retry())
    expect(map.setUrl).toHaveBeenCalledTimes(1)
    // Its description comes (slowly); MapLibre asks for the view's tiles as it next draws.
    map.next = () => {
      map.loading.openmaptiles = map.own()
    }
    await fire('sourcedata', { sourceId: 'openmaptiles', sourceDataType: 'metadata' })
    expect(status.down).toBe(false)
    expect(status.retrying).toBe(false)
    await draw()
    expect(status.cover).toBe('loading')
    await wait(5000)
    expect(status.cover).toBe('loading')
    for (const t of [...map.loading.openmaptiles]) await act(() => map.fail(t))
    await wait(200)
    expect(status.cover).toBe('blank')
    await act(() => status.retry())
    await wait(10)
    expect(map.setUrl).toHaveBeenCalledTimes(1)
    expect(network.mock.calls.map((c) => String(c[0]))).toContain(urlOf(STREETS, map.own()[0]))
  })

  it('a hidden map: streets hidden for satellite, or the map’s box hidden, and shown again: no note while MapLibre asks for their tiles again', async () => {
    const here = await failHere()
    // Satellite: the streets layers are hidden, and MapLibre lets go of their tiles.
    await act(() => map.restyle(() => (map.held!.openmaptiles = [])))
    // Streets again: it asks for them afresh.
    await act(() => map.restyle(() => (map.loading.openmaptiles = [...here])))
    expect(status.cover).toBe('loading')
    for (const t of here) await act(() => map.fail(t))
    await wait(200)
    expect(status.cover).toBe('blank')
    // The map's box hidden (another part of the app in front): a resize, and nothing in view to ask for.
    await jump({}, () => (map.held!.openmaptiles = []))
    await draw()
    // Shown again: a resize, and its tiles asked for afresh.
    await jump({}, () => (map.loading.openmaptiles = [...here]))
    await draw()
    expect(status.cover).toBe('loading')
  })

  it('kept: a tile in a state MapLibre may add or rename later counts as answered, so the note still shows once nothing is drawn (the first version of this change held it back)', async () => {
    const [odd, ...rest] = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [...rest] }
    map.other = [{ tile: odd, state: 'queued' }]
    for (const t of rest) await act(() => map.fail(t))
    await wait(200)
    expect(status.cover).toBe('blank')
  })

  it('a tile asked for again after the map went away and came back starts its 20 s afresh: no note while it and others are still coming', async () => {
    // A place whose map is drawn.
    const home = { ...map.center }
    map.held = { openmaptiles: [] }
    map.drawn = map.own()
    await fire('idle')
    expect(status.cover).toBe('drawn')
    // Off to A on a weak signal: its tiles on their way.
    const away = { lng: -120, lat: 54.1 }
    await jump({ center: away }, () => {
      map.drawn = []
      map.loading.openmaptiles = map.own()
    })
    await draw()
    expect(status.cover).toBe('loading')
    await wait(2000)
    // Given up on: back home, drawn again from what MapLibre kept.
    await jump({ center: home }, () => {
      map.loading.openmaptiles = []
      map.drawn = map.own()
    })
    await draw()
    expect(status.cover).toBe('drawn')
    await wait(30_000)
    // A again: the same tiles asked for afresh; one fails at once, the others are still coming.
    await jump({ center: away }, () => {
      map.drawn = []
      map.loading.openmaptiles = map.own()
    })
    await draw()
    const said = coversFrom()
    const [first] = map.loading.openmaptiles
    await act(() => map.fail(first))
    await wait(6000)
    expect(status.cover).toBe('loading')
    expect(said()).not.toContain('blank')
  })

  it('past zoom 14, the tile drawn for zoom 14 stays a map when the same server tile, asked for zoom 15, fails', async () => {
    map.zoom = 14.3
    const own = map.own().map((t) => ({ ...t, oz: 14 }))
    expect(own[0].z).toBe(14)
    map.held = { openmaptiles: [] }
    map.drawn = [...own]
    await fire('idle')
    expect(status.cover).toBe('drawn')
    // Signal lost; zoomed in a step: MapLibre asks for those server tiles drawn for 15, and keeps those for 14 on screen meanwhile.
    await jump({ zoom: 15.3 }, () => (map.loading.openmaptiles = map.own().map((t) => ({ ...t, oz: 15 }))))
    await draw()
    for (const t of [...map.loading.openmaptiles]) await act(() => map.fail(t))
    await wait(200)
    expect(status.cover).toBe('drawn')
  })

  /**
   * Drawn from zoom-14 tiles at 14.3; signal lost, a step closer: those server
   * tiles asked for zoom 15 fail, and the ones for 14 stay on screen. Then
   * every copy is loaded again ('expired', as Try again's refresh does; the
   * app's protocols give MapLibre no cache time, so nothing else does).
   */
  async function drawn14Failed15Reloading() {
    map.zoom = 14.3
    map.held = { openmaptiles: [] }
    const z14 = map.own().map((t) => ({ ...t, oz: 14 }))
    for (const t of z14) await act(() => map.load(t))
    await wait(200)
    expect(status.cover).toBe('drawn')
    await jump({ zoom: 15.3 }, () => (map.loading.openmaptiles = map.own().map((t) => ({ ...t, oz: 15 }))))
    await draw()
    const z15 = [...map.loading.openmaptiles]
    for (const t of z15) await act(() => map.fail(t))
    await wait(200)
    expect(status.cover).toBe('drawn')
    map.expired.openmaptiles = [...z14, ...z15]
    map.drawn = []
    map.held!.openmaptiles = []
    return { z14, z15 }
  }
  /** One copy loaded again answers: it loads, or fails. */
  const answers = async (t: Held, loads: boolean) => {
    map.expired.openmaptiles = map.expired.openmaptiles.filter((e) => e !== t)
    await act(() => (loads ? map.load(t) : map.fail(t)))
  }

  it('a drawn tile that has loaded stays a map while MapLibre loads it again, where the same server tile failed for another zoom, until MapLibre next updates its tiles', async () => {
    const { z14, z15 } = await drawn14Failed15Reloading()
    const said = coversFrom()
    // One copy for 15 fails again at 0.8 s; the rest answer at 4 s.
    await wait(800)
    await answers(z15[0], false)
    await wait(200)
    expect(status.cover).toBe('drawn')
    await wait(3000)
    for (const t of z14) await answers(t, true)
    for (const t of z15.slice(1)) await answers(t, true)
    await wait(200)
    expect(status.cover).toBe('drawn')
    expect(said()).not.toContain('blank')
  })

  it('a move while they load again: MapLibre lets go of the copies for 14 (those for 15, `expired`, count as holding data), the screen is blank, and the note says so', async () => {
    await drawn14Failed15Reloading()
    await jump({ center: { lng: map.center.lng + 0.00002, lat: map.center.lat } }, () => {
      map.expired.openmaptiles = map.expired.openmaptiles.filter((t) => t.oz !== 14)
    })
    await draw()
    expect(status.cover).toBe('blank')
  })

  it('an empty copy being loaded again is no map, even once another copy of its server tile has loaded: no note while it is on its way, and the note if it fails', async () => {
    const { z14, z15 } = await drawn14Failed15Reloading()
    // The copies for 14 answer first (which says the server tiles load)...
    for (const t of z14) await answers(t, true)
    await wait(200)
    expect(status.cover).toBe('drawn')
    // ...then a move: MapLibre lets go of them, as those for 15 count as holding data. Only the empty ones for 15 are drawn.
    await jump({ center: { lng: map.center.lng + 0.00002, lat: map.center.lat } }, () => (map.drawn = []))
    await draw()
    expect(status.cover).toBe('loading')
    for (const t of z15) await answers(t, false)
    await wait(200)
    expect(status.cover).toBe('blank')
  })

  it('a failed tile MapLibre loads again with nothing in it (`reloading`, as its reload of the source does) is no map', async () => {
    const here = await failHere()
    // A retry made them 'expired'; then the source is loaded again, which makes every tile that hasn't failed 'reloading'.
    map.held!.openmaptiles = []
    map.other = here.map((tile) => ({ tile, state: 'reloading' }))
    await jump({ center: { lng: map.center.lng + 0.00002, lat: map.center.lat } }, () => {})
    await draw()
    await wait(200)
    expect(status.cover).toBe('blank')
  })

  it('a tile MapLibre lets go of and asks for again within one gesture, with nothing heard between, starts its 20 s afresh', async () => {
    const here = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [...here] }
    const [slow, ...rest] = here
    for (const t of rest) await act(() => map.fail(t))
    await wait(15_000)
    // Mid-gesture, MapLibre lets go of it and asks for it again: a new tile to it.
    map.loading.openmaptiles = [{ ...slow }]
    await wait(6_000) // 21 s after the first was seen: its 20 s are up, the new one's aren't
    expect(status.cover).toBe('loading')
    await wait(20_000)
    expect(status.cover).toBe('blank')
  })

  it('right after a move, what MapLibre holds is of the view before: from a drawn place back to where tiles failed, no note until it has drawn there, then none while they load', async () => {
    const here = await failHere()
    const home = { ...map.center }
    // Off to B, whose map is drawn.
    await jump({ center: { lng: -120, lat: 54.1 } }, () => {
      map.held!.openmaptiles = []
      map.drawn = map.own()
    })
    await draw()
    expect(status.cover).toBe('drawn')
    // Back to A at once: until MapLibre draws, it still holds B's tiles, all answered.
    const said = coversFrom()
    await jump({ center: home }, () => {
      map.drawn = []
      map.loading.openmaptiles = [...here]
    })
    await draw()
    expect(status.cover).toBe('loading')
    expect(said()).not.toContain('blank')
  })

  it('holding no streets tiles, MapLibre’s own word decides: no note while it says tiles are still to come (its description being loaded again)', async () => {
    await failHere()
    // Its description is loaded again ('dataloading', which ends sourceErrored), and it lets go of its tiles.
    map.sourceReady = false
    map.sourceErrored = false
    await jump({ center: { lng: map.center.lng + 0.00002, lat: map.center.lat } }, () => (map.held!.openmaptiles = []))
    await draw()
    expect(map.isSourceLoaded()).toBe(false)
    expect(status.cover).toBe('loading')
  })

  // A guard only. In the app the map never holds tiles when its description comes after going down
  // (setUrl is called only when it never started), and MapLibre reloading failed tiles it holds makes
  // them 'expired', not 'loading': the note then stays until they answer, as it does through Try again.
  it('guard: when the description comes after going down, the hook looks again once MapLibre has drawn: a stand-in there asking for failed tiles afresh shows no note while they load', async () => {
    const here = await failHere()
    // Its description fails (no tile): down.
    await fire('error', { sourceId: 'openmaptiles', error: noAnswer })
    await wait(200)
    expect(status.down).toBe(true)
    expect(map.isSourceLoaded()).toBe(true) // as MapLibre: a failed description sets _sourceErrored too
    await act(() => status.retry())
    expect(map.setUrl).toHaveBeenCalledTimes(1)
    // Its description comes; the stand-in asks for the view's tiles afresh as it next draws.
    map.next = () => {
      map.held!.openmaptiles = []
      map.loading.openmaptiles = [...here]
    }
    await fire('sourcedata', { sourceId: 'openmaptiles', sourceDataType: 'metadata' })
    await draw()
    expect(status.cover).toBe('loading')
  })

  describe('in 3D (terrain, or tilted past 60°), the view’s own tiles are at several zooms', () => {
    /**
     * The view's own tiles as MapLibre picks them by distance: the ground at
     * the centre at zoom 11, two nearer at 12, and far ground at 10 (none
     * overlapping).
     */
    const tiles3D = () => {
      map.zoom = 12.4
      const [cx, cy] = tileAt(map.center.lng, map.center.lat, 11)
      const centre = { z: 11, x: cx, y: cy }
      const near = [0, 1].map((i) => ({ z: 12, x: 2 * cx + i, y: 2 * cy + 2 }))
      const far = { z: 10, x: cx >> 1, y: (cy >> 1) - 1 }
      return { centre, near, far, all: [centre, ...near, far] }
    }

    it('all failed but the far ground, at another zoom, still on its way: no note until it has answered', async () => {
      const { centre, near, far, all } = tiles3D()
      map.held = { openmaptiles: [] }
      map.loading = { openmaptiles: [...all] }
      for (const t of [centre, ...near]) await act(() => map.fail(t))
      await wait(200)
      expect(status.cover).toBe('loading')
      await act(() => map.fail(far))
      await wait(200)
      expect(status.cover).toBe('blank')
    })

    it('none at the view’s own zoom (the centre drawn a zoom out): the note once they have all failed', async () => {
      const { centre, far } = tiles3D()
      const all = [centre, far]
      map.held = { openmaptiles: [] }
      map.loading = { openmaptiles: [...all] }
      for (const t of all) await act(() => map.fail(t))
      await wait(200)
      expect(status.cover).toBe('blank')
    })

    it('Locate following with no signal keeps the note at every fix, while MapLibre asks for coarser tiles and for far ground at another zoom (the first version of this change lost it)', async () => {
      const { all, far } = tiles3D()
      map.held = { openmaptiles: [...all] }
      for (const t of all) await fire('error', tileEvent('openmaptiles', t, noAnswer))
      await wait(200)
      expect(status.cover).toBe('blank')
      const said = coversFrom()
      const farther = { z: 9, x: far.x >> 1, y: (far.y >> 1) - 1 }
      for (let fix = 0; fix < 4; fix++) {
        await jump({ center: { lng: map.center.lng + 0.00002, lat: map.center.lat } }, () => {
          // Stand-ins for what failed, and (at one fix) far ground handed to another zoom.
          map.loading.openmaptiles = [{ z: 8, x: far.x >> 2, y: far.y >> 2 }, ...(fix === 2 ? [farther] : [])]
        })
        await draw()
        await wait(1000)
      }
      expect(status.cover).toBe('blank')
      expect(said()).not.toContain('loading')
    })
  })

  for (const why of ['can’t be read', 'throws when read, looking it up on the map included'] as const) {
    it(`${why === 'can’t be read' ? 'kept: ' : ''}where MapLibre’s list ${why}, its own word decides, as before: a move takes the note back while it asks for tiles`, async () => {
      if (why === 'can’t be read') expect(map.held).toBeNull()
      else map.styleThrows = true
      for (const [x, y] of map.view().tiles) await fire('error', tileEvent('openmaptiles', { z: 12, x, y }, noAnswer))
      await wait(200)
      expect(status.cover).toBe('blank')
      await ease({ center: { lng: map.center.lng + 0.0003, lat: map.center.lat } }, () => {
        map.loading.openmaptiles = map.own().map((t) => ({ z: 11, x: t.x >> 1, y: t.y >> 1 }))
      })
      expect(status.cover).toBe('loading')
    })
  }

  it('a zoom-6 tile is all that is drawn at zoom 11: no map', async () => {
    map.zoom = 11
    const [x, y] = tileAt(map.center.lng, map.center.lat, 6)
    map.drawn = [{ z: 6, x, y }]
    for (const [tx, ty] of map.view().tiles) await fire('error', tileEvent('openmaptiles', { z: 11, x: tx, y: ty }, noAnswer))
    map.sourceLoaded = true
    await fire('idle')
    expect(status.cover).toBe('blank')
  })
})

describe('Try again', () => {
  it('fetches each failed tile first, and hands the map only those that came: never a drawn one, and a retry that fails takes nothing off the screen', async () => {
    const [drawnTile, comes, never] = map.view().tiles
    const t = (p: [number, number]) => ({ z: 12, x: p[0], y: p[1] })
    map.drawn = [t(drawnTile)]
    await fire('sourcedata', tileEvent('openmaptiles', t(drawnTile)))
    await fire('error', tileEvent('openmaptiles', t(comes), noAnswer))
    await fire('error', tileEvent('openmaptiles', t(never), noAnswer))
    answering.add(urlOf(STREETS, t(comes)))
    await act(() => status.retry())
    // The one that came is handed over at once; the one still on its way, and the drawn one, are not.
    await wait(100)
    expect(map.refreshed).toEqual([['openmaptiles', [t(comes)]]])
    expect(network.mock.calls.map((c) => String(c[0])).sort()).toEqual([urlOf(STREETS, t(comes)), urlOf(STREETS, t(never))].sort())
    // The one that never answers gives up at 8 s, and is never handed to the map.
    await wait(8100)
    expect(map.refreshed).toEqual([['openmaptiles', [t(comes)]]])
    expect(status.retrying).toBe(false)
    // The map gets it from memory, at once (src/lib/tile-prefetch.ts).
    expect(takePrefetched(urlOf(STREETS, t(comes)))).not.toBeNull()
  })

  it('when nothing comes, the map isn’t touched', async () => {
    const [x, y] = map.view().tiles[0]
    await fire('error', tileEvent('openmaptiles', { z: 12, x, y }, noAnswer))
    await act(() => status.retry())
    await wait(8100)
    expect(map.refreshed).toEqual([])
  })

  it('starts the streets map again when it never started (no TileJSON on a weak first start)', async () => {
    await fire('error', { sourceId: 'openmaptiles', error: noAnswer })
    await wait(200)
    expect(status.down).toBe(true)
    expect(status.cover).toBe('blank')
    await act(() => status.retry())
    expect(map.setUrl).toHaveBeenCalledWith(TILEJSON_URL)
    expect(status.retrying).toBe(true)
    // The map starts: its first tile loads.
    const [x, y] = map.view().tiles[0]
    map.drawn = [{ z: 12, x, y }]
    await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x, y }))
    await wait(200)
    expect(status.retrying).toBe(false)
    expect(status.down).toBe(false)
    expect(status.cover).toBe('drawn')
  })

  it('the phone coming back online does the same: starts a map that never started, or asks for failed tiles', async () => {
    await fire('error', { sourceId: 'openmaptiles', error: noAnswer })
    await act(() => void window.dispatchEvent(new Event('online')))
    expect(map.setUrl).toHaveBeenCalledWith(TILEJSON_URL)
  })

  it('a try counts as under way until its tiles have answered, 12 s at most', async () => {
    await act(() => status.retry())
    await wait(10)
    expect(status.retrying).toBe(false) // nothing to ask for
    await fire('error', { sourceId: 'openmaptiles', error: noAnswer })
    await act(() => status.retry())
    expect(status.retrying).toBe(true)
    await wait(12_100)
    expect(status.retrying).toBe(false)
  })
})

describe('tiles that failed while their server was slow', () => {
  const hear = (host: string) => fetchWithin(`https://${host}/x`, {}, { fetch: (async () => new Response('x')) as unknown as typeof fetch })

  it('are asked for again once that server answers, fetched first', async () => {
    const [a, b] = map.view().tiles
    await fire('error', tileEvent('openmaptiles', { z: 12, x: b[0], y: b[1] }, noAnswer))
    answering.add(urlOf(STREETS, { z: 12, x: b[0], y: b[1] }))
    await act(async () => void (await hear('tiles.openfreemap.org')))
    await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: a[0], y: a[1] }))
    await wait(1600)
    expect(map.refreshed).toEqual([['openmaptiles', [{ z: 12, x: b[0], y: b[1] }]]])
  })

  it('terrain too', async () => {
    const [x, y] = tileAt(map.center.lng, map.center.lat, 12)
    await fire('error', tileEvent('terrain', { z: 12, x, y }, noAnswer))
    answering.add(urlOf(TERRAIN, { z: 12, x, y }))
    await act(async () => void (await hear('s3.amazonaws.com')))
    await fire('sourcedata', tileEvent('terrain', { z: 12, x: x + 1, y }))
    await wait(1600)
    expect(map.refreshed).toEqual([['terrain', [{ z: 12, x, y }]]])
  })

  it('at most once every 10 s, however many tiles arrive', async () => {
    const [a, b] = map.view().tiles
    await fire('error', tileEvent('openmaptiles', { z: 12, x: b[0], y: b[1] }, noAnswer))
    for (let i = 0; i < 5; i++) {
      await act(async () => void (await hear('tiles.openfreemap.org')))
      await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: a[0], y: a[1] }))
      await wait(1000)
    }
    await wait(8100)
    expect(network).toHaveBeenCalledTimes(1)
    await act(async () => void (await hear('tiles.openfreemap.org')))
    await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: a[0], y: a[1] }))
    await wait(1600)
    expect(network).toHaveBeenCalledTimes(2)
  })

  it('not because of a tile from a saved area, or the service worker’s cache: that says nothing about the server', async () => {
    const [a, b] = map.view().tiles
    await fire('error', tileEvent('openmaptiles', { z: 12, x: b[0], y: b[1] }, noAnswer))
    // From the website's cache: marked by its service worker.
    await act(async () =>
      void (await fetchWithin('https://tiles.openfreemap.org/c', {}, {
        fetch: (async () => new Response('x', { headers: { [FROM_CACHE_HEADER]: '1' } })) as unknown as typeof fetch,
      })),
    )
    await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: a[0], y: a[1] }))
    await wait(1600)
    expect(network).not.toHaveBeenCalled()
    expect(map.refreshed).toEqual([])
  })
})

describe('asking again on one bar', () => {
  /** A wide view at zoom 13 whose streets tiles all failed: many to ask for. */
  async function failMany() {
    map.zoom = 13
    map.span = 5
    const tiles = map.view().tiles.map(([x, y]) => ({ z: 13, x, y }))
    for (const t of tiles) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    return tiles
  }

  it('fetches a few at a time, at most 12', async () => {
    const failed = await failMany()
    expect(failed.length).toBeGreaterThan(4)
    await act(() => status.retry())
    await wait(50)
    expect(network).toHaveBeenCalledTimes(4)
    await wait(8100)
    expect(network.mock.calls.length).toBeLessThanOrEqual(12)
    expect(network.mock.calls.length).toBeGreaterThan(4)
  })

  it('Locate following (the map moving a little at every fix) doesn’t stop failed tiles in view being asked for and drawn', async () => {
    const failed = await failMany()
    for (const t of failed) answering.add(urlOf(STREETS, t))
    await act(() => status.retry())
    // A GPS fix a second, each moving the map a few metres, as Locate does while following.
    for (let i = 0; i < 6; i++) {
      map.center = { lng: map.center.lng + 0.00002, lat: map.center.lat }
      await fire('movestart')
      await fire('moveend')
      await wait(1000)
    }
    const asked = map.refreshed.flatMap(([, t]) => t).map((t) => `${t.x}/${t.y}`)
    expect(new Set(asked).size).toBe(Math.min(failed.length, 12))
    // The rest, past the first 12, in the next rounds, 10 s apart, while the map keeps moving.
    for (let i = 0; i < Math.ceil(failed.length / 12) * 11; i++) {
      map.center = { lng: map.center.lng + 0.00002, lat: map.center.lat }
      await fire('movestart')
      await fire('moveend')
      await wait(1000)
    }
    expect(new Set(map.refreshed.flatMap(([, t]) => t).map((t) => `${t.x}/${t.y}`)).size).toBe(failed.length)
  })

  it('after zooming out, asks for the tiles of the zoom the map needs now, not old ones from closer in', async () => {
    map.zoom = 14
    for (const [x, y] of map.view().tiles) await fire('error', tileEvent('openmaptiles', { z: 14, x, y }, noAnswer))
    map.zoom = 12
    const now = map.view().tiles.map(([x, y]) => ({ z: 12, x, y }))
    for (const t of now) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    await act(() => status.retry())
    await wait(50)
    expect(network.mock.calls.map((c) => String(c[0])).sort()).toEqual(now.map((t) => urlOf(STREETS, t)).sort())
  })

  it('a tile MapLibre has let go of (the map moved on) is skipped, not fetched', async () => {
    const failed = await failMany()
    map.held = { openmaptiles: failed.slice(0, 2) } // MapLibre holds only these now
    await act(() => status.retry())
    await wait(50)
    expect(network.mock.calls.map((c) => String(c[0])).sort()).toEqual(failed.slice(0, 2).map((t) => urlOf(STREETS, t)).sort())
  })

  it('a batch that brings some tiles but not all is followed by another, 10 s later', async () => {
    map.span = 2
    const failed = map.view().tiles.map(([x, y]) => ({ z: 12, x, y }))
    for (const t of failed) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    answering.add(urlOf(STREETS, failed[0]))
    await act(() => status.retry())
    await wait(100)
    // Handed to the map as soon as it came, not when the batch ends.
    expect(map.refreshed).toEqual([['openmaptiles', [failed[0]]]])
    await wait(9000) // the first ones give up
    answering.add(urlOf(STREETS, failed[1]))
    // The batch (two waves of 4 at 8 s each) ends, then 10 s, then the next round.
    await wait(20_000)
    expect(map.refreshed).toContainEqual(['openmaptiles', [failed[1]]])
  })

  it('on its own, each tile is tried 5 times at most, and a tile a retry brought doesn’t start more', async () => {
    map.span = 2
    const failed = map.view().tiles.map(([x, y]) => ({ z: 12, x, y }))
    for (const t of failed) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    answering.add(urlOf(STREETS, failed[0]))
    // The others fail at once (no connection to them), so batches are quick and only the budget stops them.
    network.mockImplementation((input: unknown) =>
      answering.has(String(input)) ? Promise.resolve(new Response(new Uint8Array(8))) : Promise.reject(new TypeError('Failed to fetch')),
    )
    const hear = () => fetchWithin('https://tiles.openfreemap.org/x', {}, { fetch: (async () => new Response('x')) as unknown as typeof fetch })
    // The server answers again and again (a tile arrives every 2 s) for five minutes.
    const others = failed.slice(1).map((t) => urlOf(STREETS, t))
    for (let i = 0; i < 150; i++) {
      await act(async () => void (await hear()))
      await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: 0, y: 0 }))
      await wait(2000)
    }
    const asked = (url: string) => network.mock.calls.filter((c) => String(c[0]) === url).length
    for (const url of others) expect(asked(url)).toBe(5)
    // Try again still asks.
    await act(() => status.retry())
    await wait(100)
    expect(asked(others[0])).toBe(6)
  })

  /** Tiles at zoom 12 near the view's middle (what the fake map holds as failed is set by hand). */
  const near = (n: number) => {
    const [x, y] = tileAt(map.center.lng, map.center.lat, 12)
    return Array.from({ length: n }, (_, i) => ({ z: 12, x: x + i, y }))
  }
  const askedFor = (t: Tile) => network.mock.calls.filter((c) => String(c[0]) === urlOf(STREETS, t)).length
  /** The streets server answers something every 2 s for this long: the app asks again on its own (at most every 10 s). */
  async function serverAnswers(seconds: number) {
    const hear = () => fetchWithin('https://tiles.openfreemap.org/x', {}, { fetch: (async () => new Response('x')) as unknown as typeof fetch })
    for (let i = 0; i < seconds / 2; i++) {
      await act(async () => void (await hear()))
      await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: 0, y: 0 }))
      await wait(2000)
    }
  }
  /** These fail at once (no connection to them): rounds are quick, and only the budget stops them. */
  const failAtOnce = () =>
    network.mockImplementation((input: unknown) =>
      answering.has(String(input)) ? Promise.resolve(new Response(new Uint8Array(8))) : Promise.reject(new TypeError('Failed to fetch')),
    )

  it('the view’s own tiles first: the coarser failed tiles MapLibre also holds (listed first) wait their turn', async () => {
    const coarse = Array.from({ length: 12 }, (_, i) => ({ z: 6 + (i % 6), x: i, y: i }))
    const own = near(4)
    for (const t of [...coarse, ...own]) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    map.held = { openmaptiles: [...coarse, ...own] } // as MapLibre lists them: coarsest first
    await act(() => status.retry())
    await wait(50)
    // The first four fetched (one bar carries four at once) are the view's own.
    expect(network.mock.calls.map((c) => String(c[0])).sort()).toEqual(own.map((t) => urlOf(STREETS, t)).sort())
  })

  it('Try again while a round runs: a round of its own when that one ends, for the view then, worn-out tiles included; “Trying again…” throughout', async () => {
    failAtOnce()
    const [worn, current] = near(2)
    for (const t of [worn, current]) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    map.held = { openmaptiles: [worn] }
    await serverAnswers(60) // the app's own five, used up
    expect(askedFor(worn)).toBe(5)
    // The map moves on: a new failed tile, whose server never answers. A round of the app's own starts for it.
    map.held = { openmaptiles: [worn, current] }
    network.mockImplementation((input: unknown) => (String(input) === urlOf(STREETS, current) ? new Promise<Response>(() => {}) : Promise.reject(new TypeError('Failed to fetch'))))
    await wait(10_000)
    await serverAnswers(2)
    expect(askedFor(current)).toBe(1)
    expect(askedFor(worn)).toBe(5) // worn out: not in the app's own rounds
    // Try again, while that round waits on its tile.
    await act(() => status.retry())
    await wait(2000)
    expect(askedFor(worn)).toBe(5) // nothing yet: one round at a time
    expect(status.retrying).toBe(true)
    await wait(6000) // the running round gives up on its tile: the asked-for round runs
    expect(askedFor(worn)).toBe(6)
    expect(askedFor(current)).toBe(2)
    expect(status.retrying).toBe(true) // still waiting on the current tile
    await wait(8100)
    expect(status.retrying).toBe(false)
  })

  it('Try again doesn’t use up the app’s own five', async () => {
    failAtOnce()
    const [t] = near(1)
    await fire('error', tileEvent('openmaptiles', t, noAnswer))
    map.held = { openmaptiles: [t] }
    for (let i = 0; i < 3; i++) {
      await act(() => status.retry())
      await wait(100)
    }
    expect(askedFor(t)).toBe(3)
    await serverAnswers(80)
    expect(askedFor(t)).toBe(3 + 5)
  })

  it('tiles that come but can’t be drawn (each reload fails): each asked for five times at most on the app’s own, then the rounds stop', async () => {
    const [a, b] = near(2)
    for (const t of [a, b]) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    map.held = { openmaptiles: [a, b] }
    for (const t of [a, b]) map.reloadFails.add(`${t.z}/${t.x}/${t.y}`)
    // Both come with a 200; b a little later, so a is failed again before the round ends (some came, some left).
    network.mockImplementation((input: unknown) => {
      const url = String(input)
      if (url === urlOf(STREETS, a)) return Promise.resolve(new Response(new Uint8Array(8)))
      if (url === urlOf(STREETS, b)) return new Promise<Response>((r) => setTimeout(() => r(new Response(new Uint8Array(8))), 50))
      return Promise.reject(new TypeError('Failed to fetch'))
    })
    // A tile arrives from the server now and then, as on one bar.
    await serverAnswers(4)
    await wait(200_000)
    const settled = network.mock.calls.length
    expect(askedFor(a)).toBeLessThanOrEqual(5)
    expect(askedFor(b)).toBeLessThanOrEqual(5)
    expect(askedFor(a) + askedFor(b)).toBeGreaterThanOrEqual(6) // asked again, and again, until the five ran out
    await serverAnswers(60)
    await wait(100_000)
    expect(network.mock.calls.length).toBe(settled) // the rounds have stopped
  })

  it('a tile MapLibre let go of and holds as failed again gets a fresh five (and its count isn’t kept meanwhile)', async () => {
    failAtOnce()
    const [t, other] = near(2)
    for (const x of [t, other]) await fire('error', tileEvent('openmaptiles', x, noAnswer))
    map.held = { openmaptiles: [t] }
    await serverAnswers(60)
    expect(askedFor(t)).toBe(5)
    // Out of the view: MapLibre lets it go (another failed tile keeps the rounds going).
    map.held = { openmaptiles: [other] }
    await serverAnswers(12)
    // Back in view, and failed again.
    map.held = { openmaptiles: [t, other] }
    await serverAnswers(60)
    expect(askedFor(t)).toBe(10)
  })

  it('satellite tiles that failed in view are asked for again too, while satellite is showing', async () => {
    map.satellite = 'visible'
    const [x, y] = tileAt(map.center.lng, map.center.lat, 13)
    await fire('error', tileEvent('satellite', { z: 13, x, y }, noAnswer))
    answering.add(urlOf(SATELLITE, { z: 13, x, y }))
    await act(() => status.retry())
    await wait(100)
    expect(map.refreshed).toEqual([['satellite', [{ z: 13, x, y }]]])
    map.satellite = 'none'
    map.refreshed = []
    await fire('error', tileEvent('satellite', { z: 13, x: x + 1, y }, noAnswer))
    await act(() => status.retry())
    await wait(100)
    expect(map.refreshed).toEqual([])
  })
})

describe('the saved map still opening (a read from the phone that takes long)', () => {
  /** A streets tile asked for from a saved area: its read is under way until `ended`. `list`: it waits for the list of saved areas first. */
  const readStarts = (list?: Promise<unknown>) => {
    const ended = savedReads.start(list)
    readsStarted.push(ended)
    return ended
  }
  /** What the note would say now. */
  const said = () =>
    mapNotice({ basemap: 'streets', cover: status.cover, center: [map.center.lng, map.center.lat], zoom: map.zoom, importedCovers: false, saved: [], why: 'offline', opening: status.opening })
  /** The notes said from now on. */
  const notesFrom = () => {
    const from = notes.length
    return () => notes.slice(from)
  }
  /** Whether the page is put away (hidden), as the browser says; it can keep running then. */
  let visibility: DocumentVisibilityState = 'visible'
  const putAway = () =>
    act(() => {
      visibility = 'hidden'
      document.dispatchEvent(new Event('visibilitychange'))
    })
  const comeBack = () =>
    act(() => {
      visibility = 'visible'
      document.dispatchEvent(new Event('visibilitychange'))
    })
  beforeEach(() => {
    visibility = 'visible'
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  })
  afterEach(() => {
    delete (document as { visibilityState?: unknown }).visibilityState
  })

  it('with no signal, standing still: nothing for 10 s, then "still opening" (never "No map saved here"); a read that ends at 12 s is drawn, and the note goes', async () => {
    const here = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [...here] }
    let ended!: () => void
    await act(() => void (ended = readStarts()))
    await wait(9_900)
    expect(status.opening).toBeNull()
    expect(said()).toBeNull()
    await wait(200)
    expect(status.opening).toBe('map')
    expect(said()?.kind).toBe('opening')
    expect(said()?.title).toBe('The saved map is still opening')
    expect(said()?.text).not.toMatch(/No map|[Ss]ave an area/)
    await wait(1_900)
    const after = notesFrom()
    await act(() => ended())
    // MapLibre reads the tile it was handed, then has it.
    await wait(300)
    for (const t of here) await act(() => map.load(t))
    await wait(200)
    expect(status.cover).toBe('drawn')
    expect(status.opening).toBeNull()
    expect(said()).toBeNull()
    expect(after()).not.toContain('no-map')
  })

  it('while one tile of the view is still being read and the others have failed (not saved), "still opening" is said, not "No map saved here", even past the 20 s', async () => {
    const [saved, ...rest] = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [saved, ...rest] }
    await act(() => void readStarts())
    for (const t of rest) await act(() => map.fail(t))
    await wait(25_000)
    expect(status.cover).toBe('blank') // past its 20 s the read no longer holds "no map" back
    expect(said()?.kind).toBe('opening')
  })

  it('half the view saved: when its read ends, "still opening" stays until the map has the tile it brought, so "No map saved here" never shows for the moment between', async () => {
    const [saved, ...rest] = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [saved, ...rest] }
    let ended!: () => void
    await act(() => void (ended = readStarts()))
    for (const t of rest) await act(() => map.fail(t))
    await wait(25_000)
    expect(status.cover).toBe('blank')
    expect(said()?.kind).toBe('opening')
    const after = notesFrom()
    await act(() => ended())
    // MapLibre reads the tile it was handed (0.1–0.3 s in a browser), then has it.
    await wait(300)
    expect(said()?.kind).toBe('opening')
    await act(() => map.load(saved))
    await wait(200)
    expect(status.cover).toBe('drawn')
    expect(status.opening).toBeNull()
    expect(said()).toBeNull()
    expect(after()).not.toContain('no-map')
  })

  it('a look at the view for another reason in the moment between (another tile’s 20 s running out) doesn’t take the note away early', async () => {
    const [saved, other, ...rest] = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [saved, ...rest] }
    let ended!: () => void
    await act(() => void (ended = readStarts()))
    for (const t of rest) await act(() => map.fail(t))
    await wait(6_000)
    // Another tile on its way from 6 s (the map asks for it as it looks again where it is).
    map.loading.openmaptiles.push(other)
    await fire('moveend')
    await draw()
    await wait(19_900)
    expect(said()?.kind).toBe('opening')
    expect(status.cover).toBe('loading')
    const after = notesFrom()
    await act(() => ended())
    // The other tile's 20 s run out while MapLibre is still reading the one the read brought.
    await wait(300)
    expect(status.cover).toBe('blank')
    expect(said()?.kind).toBe('opening')
    await act(() => map.load(saved))
    await wait(200)
    expect(status.cover).toBe('drawn')
    expect(status.opening).toBeNull()
    expect(after()).not.toContain('no-map')
  })

  it('a read that ends with nothing (the place isn’t saved after all): "No map saved here" follows as soon as the map has had its answer, not held', async () => {
    const [saved, ...rest] = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [saved, ...rest] }
    let ended!: () => void
    await act(() => void (ended = readStarts()))
    for (const t of rest) await act(() => map.fail(t))
    await wait(25_000)
    await act(() => ended())
    // With no signal, its fallback to the network fails at once.
    await wait(10)
    await act(() => map.fail(saved))
    await wait(200)
    expect(status.opening).toBeNull()
    expect(said()?.kind).toBe('no-map')
  })

  it('a read that ends with nothing more heard from the map: the note goes within 2 s all the same', async () => {
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: map.own() }
    let ended!: () => void
    await act(() => void (ended = readStarts()))
    await wait(12_000)
    await act(() => ended())
    await wait(1_900)
    expect(status.opening).toBe('map')
    await wait(200)
    expect(status.opening).toBeNull()
  })

  it('a read that never ends: "still opening" from 10 s for as long as it lasts, and the map whenever it ends', async () => {
    const here = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [...here] }
    let ended!: () => void
    await act(() => void (ended = readStarts()))
    await wait(120_000)
    expect(status.opening).toBe('map')
    await act(() => ended())
    for (const t of here) await act(() => map.load(t))
    await wait(200)
    expect(status.opening).toBeNull()
    expect(status.cover).toBe('drawn')
  })

  it('many tiles read at once: one note, gone once the last read has ended and the map has looked again', async () => {
    const ends: (() => void)[] = []
    await act(() => {
      for (let i = 0; i < 12; i++) ends.push(readStarts())
    })
    await wait(10_100)
    expect(status.opening).toBe('map')
    await act(() => ends.slice(0, 11).forEach((e) => e()))
    await wait(2_100)
    expect(status.opening).toBe('map')
    await act(() => ends[11]())
    await act(() => map.emit('idle'))
    await wait(10)
    expect(status.opening).toBeNull()
  })

  it('a read that has ended counts as ended, however late the look at the clock: never "still opening" for it', async () => {
    let ended!: () => void
    // Its end comes first in line at 10 s, ahead of the hook's own look.
    setTimeout(() => ended(), 10_000)
    await act(() => void (ended = readStarts()))
    await wait(20_000)
    expect(openings.filter(Boolean)).toEqual([])
  })

  it('time the app spends put away doesn’t count: coming back to the front starts the 10 s again', async () => {
    await act(() => void readStarts())
    await wait(9_000)
    noteResumed()
    await wait(9_000)
    expect(status.opening).toBeNull()
    await wait(1_100)
    expect(status.opening).toBe('map')
  })

  it('nor does time hidden while the page keeps running: never put up while hidden, and 10 s from coming back', async () => {
    await act(() => void readStarts())
    await wait(5_000)
    await putAway()
    await wait(25_000)
    expect(openings.filter(Boolean)).toEqual([])
    await comeBack()
    await wait(9_900)
    expect(status.opening).toBeNull()
    await wait(200)
    expect(status.opening).toBe('map')
  })

  it('a note already up stays up through time put away, while its read lasts (never a blank map with no word on coming back)', async () => {
    await act(() => void readStarts())
    await wait(10_100)
    expect(status.opening).toBe('map')
    const after = notesFrom()
    await wait(2_000)
    await putAway()
    await wait(18_000)
    await comeBack()
    await wait(5_000)
    expect(status.opening).toBe('map')
    expect(after().filter((n) => n !== 'opening')).toEqual([])
  })

  it('while the list of saved areas is still being read, its own words ("still looking through the saved maps"); once it is read and a saved map is being read, "the saved map is still opening"', async () => {
    let listed!: () => void
    const list = new Promise<void>((r) => (listed = r))
    await act(() => void readStarts(list))
    await wait(10_100)
    expect(status.opening).toBe('list')
    expect(said()?.title).toBe('Still looking through the saved maps')
    await act(async () => listed())
    await wait(10)
    expect(status.opening).toBe('map')
    expect(said()?.title).toBe('The saved map is still opening')
  })

  it('nothing saved here, the list read late: its read ends with nothing as the list comes, and the note never promises the map on the way to "No map saved here"', async () => {
    const [here, ...rest] = map.own()
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: [here, ...rest] }
    let listed!: () => void
    const list = new Promise<void>((r) => (listed = r))
    let ended!: () => void
    await act(() => void (ended = readStarts(list)))
    for (const t of rest) await act(() => map.fail(t))
    await wait(15_000)
    expect(said()?.title).toBe('Still looking through the saved maps')
    // As the protocol has it: the list comes (heard first), the read finds no saved area for the tile and ends, all at once.
    await act(async () => {
      listed()
      await Promise.resolve()
      await Promise.resolve()
      ended()
    })
    // Its fallback to the network fails at once with no signal.
    await wait(10)
    await act(() => map.fail(here))
    await wait(200)
    expect(said()?.kind).toBe('no-map')
    expect(openings).not.toContain('map')
  })

  it('the map’s own reads reach the note: the protocol counts its streets tiles in the reads this listens to', async () => {
    const offline = async () => {
      throw new TypeError('Failed to fetch')
    }
    const deps = (registry: PackRegistry) => ({ registry, fetch: offline as unknown as typeof fetch, getCache: async () => undefined, setCache: async () => {} })
    const url = (x: number) => `carmanah-pack://tile/basemap/12/${x}/1350?u=${encodeURIComponent(`https://tiles.openfreemap.org/planet/b20261115/12/${x}/1350.pbf`)}`
    // A saved area whose map takes 30 s to read.
    let open!: () => void
    const slow = new Promise<void>((r) => (open = r))
    const area = { ready: true, tile: async () => (await slow, new Uint8Array([1]).buffer) } as unknown as PackRegistry
    const abort = new AbortController()
    readsStarted.push(() => abort.abort())
    let got!: Promise<{ data: unknown }>
    await act(() => void (got = handlePackRequest({ url: url(650) }, abort, deps(area))))
    await wait(10_100)
    expect(status.opening).toBe('map')
    await act(async () => open())
    expect(((await got).data as ArrayBuffer).byteLength).toBe(1)
    await act(() => map.emit('idle'))
    await wait(10)
    expect(status.opening).toBeNull()
    // The phone's storage slow to open (15 s): the list of saved areas isn't read yet.
    const registry = new PackRegistry(() => new Promise((r) => setTimeout(() => r(null), 15_000)))
    const late = handlePackRequest({ url: url(651) }, new AbortController(), deps(registry)).catch((e: unknown) => e)
    await wait(10_100)
    expect(status.opening).toBe('list')
    await wait(5_000)
    await late
  })
})

describe('what the hook says reaches the screen in the map’s own frame', () => {
  it('a change made in one of the map’s events is shown before the next task, so a busy phone doesn’t keep the note over a map that has moved on', async () => {
    const here = map.own()
    map.held = { openmaptiles: [...here] }
    for (const t of here) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    await wait(200)
    expect(status.cover).toBe('blank')
    // As in the page: the map's events come from outside React (a frame, a GPS fix), not inside act().
    const env = globalThis as Record<string, unknown>
    env.IS_REACT_ACT_ENVIRONMENT = false
    try {
      map.jumpTo({ center: { lng: -120, lat: 54.1 } }, () => {
        map.held!.openmaptiles = []
        map.loading.openmaptiles = map.own()
      })
      map.draw()
      await Promise.resolve() // a microtask: before the browser paints the frame
      expect(status.cover).toBe('loading')
    } finally {
      env.IS_REACT_ACT_ENVIRONMENT = true
    }
  })
})

describe('what is drawn comes from MapLibre', () => {
  it('a tile seen once but no longer drawn is no map', async () => {
    const [a, b] = map.view().tiles
    await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: a[0], y: a[1] }))
    await fire('error', tileEvent('openmaptiles', { z: 12, x: b[0], y: b[1] }, noAnswer))
    map.sourceLoaded = true
    map.drawn = [] // MapLibre has let it go
    await fire('idle')
    expect(status.cover).toBe('blank')
    map.drawn = null // MapLibre can't say: the watcher's own record
    await fire('idle')
    expect(status.cover).toBe('drawn')
  })
})

describe('where the map is looking', () => {
  it('moves with the map when it settles, not only when everything is in (stalled terrain holds back idle)', async () => {
    for (const [x, y] of map.view().tiles) await fire('error', tileEvent('openmaptiles', { z: 12, x, y }, noAnswer))
    map.sourceLoaded = true
    await fire('idle')
    const first = status.look
    map.center = { lng: -120.5, lat: 54.3 }
    for (const [x, y] of map.view().tiles) await fire('error', tileEvent('openmaptiles', { z: 12, x, y }, noAnswer))
    await fire('moveend')
    await wait(200)
    expect(status.look).not.toBe(first)
    expect(status.look.center).toEqual([-120.5, 54.3])
    expect(status.cover).toBe('blank')
  })

  it('stays the same through redraws in place (a track point, the blue dot), without a render for each', async () => {
    map.sourceLoaded = true
    map.drawn = null
    await fire('idle')
    const look = status.look
    const before = renders
    for (let i = 0; i < 20; i++) await fire('idle')
    expect(status.look).toBe(look)
    // React may render once more to find nothing changed; not once per redraw.
    expect(renders - before).toBeLessThanOrEqual(1)
    map.center = { lng: -121.9, lat: 54.1 }
    await fire('idle')
    expect(status.look).not.toBe(look)
  })
})

describe('the "not saved" line', () => {
  let shown = false
  function Hint({ wanted }: { wanted: boolean }) {
    status = useBasemapStatus()
    useEffect(() => status.attach(map), [])
    shown = useShownAfter(wanted, status.look, 4000)
    return null
  }

  it('shows after 4 s on one place, even while the map redraws every second (recording a track)', async () => {
    act(() => root.render(createElement(Hint, { wanted: true })))
    map.sourceLoaded = true
    for (let i = 0; i < 5; i++) {
      await fire('idle')
      await wait(1000)
    }
    expect(shown).toBe(true)
  })

  it('waits again after a real move, and goes when it no longer applies', async () => {
    act(() => root.render(createElement(Hint, { wanted: true })))
    map.sourceLoaded = true
    await fire('idle')
    await wait(3000)
    map.center = { lng: -121.5, lat: 54.1 }
    await fire('idle')
    await wait(3000)
    expect(shown).toBe(false)
    await wait(1100)
    expect(shown).toBe(true)
    act(() => root.render(createElement(Hint, { wanted: false })))
    expect(shown).toBe(false)
  })
})
