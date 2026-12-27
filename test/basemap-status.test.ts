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
import { fetchWithin, forgetServers, FROM_CACHE_HEADER } from '../src/lib/net'
import { forgetPrefetched, takePrefetched } from '../src/lib/tile-prefetch'
import { tileAt, viewTiles, type Tile } from '../src/lib/no-map'
import { TILEJSON_URL } from '../src/lib/packs/protocol'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

/** Just what the hook uses of MapLibre's map. */
class FakeMap implements StatusMap {
  private listeners = new Map<string, Set<(e: never) => void>>()
  center = { lng: -122, lat: 54.1 }
  zoom = 12
  sourceLoaded = false
  /** What MapLibre would say it is drawing (null: it can't say). */
  drawn: Tile[] | null = []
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
    for (const fn of this.listeners.get(type) ?? []) fn(e as never)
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
  isSourceLoaded() {
    return this.sourceLoaded
  }
  /** Tiles (`z/x/y`) whose bytes come but which MapLibre can't load: each reload fails. */
  reloadFails = new Set<string>()
  /** Tiles MapLibre is loading again, per source (state 'expired'). */
  expired: Record<string, Tile[]> = {}
  /** Tiles MapLibre is asking for, per source (state 'loading'; only where it can say what it holds). */
  loading: Record<string, Tile[]> = {}
  refreshTiles(source: string, tiles?: Tile[]) {
    this.refreshed.push([source, tiles ?? []])
    const failing = (tiles ?? []).filter((t) => this.reloadFails.has(`${t.z}/${t.x}/${t.y}`))
    const same = (a: Tile) => (b: Tile) => a.z === b.z && a.x === b.x && a.y === b.y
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
  held: Record<string, Tile[]> | null = null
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
    const drawn = this.drawn
    const held = this.held
    if (!drawn && !held) return undefined
    const manager = (source: string) => {
      const errored = held?.[source] ?? []
      const expired = held ? (this.expired[source] ?? []) : []
      const loading = held ? (this.loading[source] ?? []) : []
      const ids = [
        ...(source === 'openmaptiles' && drawn ? drawn : []).map((t) => `d:${t.z}/${t.x}/${t.y}`),
        ...errored.map((t) => `e:${t.z}/${t.x}/${t.y}`),
        ...expired.map((t) => `x:${t.z}/${t.x}/${t.y}`),
        ...loading.map((t) => `l:${t.z}/${t.x}/${t.y}`),
      ]
      return {
        getRenderableIds: () => ids.filter((i) => i.startsWith('d:')),
        getIds: held ? () => ids : undefined,
        getTileByID: (id: string) => {
          const [z, x, y] = id.slice(2).split('/').map(Number)
          const state = { e: 'errored', x: 'expired', l: 'loading', d: 'loaded' }[id[0]]
          return { state, tileID: { canonical: { z, x, y } } }
        },
      }
    }
    return { tileManagers: { openmaptiles: manager('openmaptiles'), terrain: manager('terrain'), satellite: manager('satellite') } }
  }
  /** The streets tiles in view. */
  view() {
    const b = this.getBounds()
    return viewTiles({ west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth(), center: [this.center.lng, this.center.lat] }, this.zoom)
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

function Probe({ m }: { m: FakeMap }) {
  status = useBasemapStatus()
  renders++
  useEffect(() => status.attach(m), [m])
  return null
}

const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const fire = (type: string, e: object = {}) => act(() => map.emit(type, e))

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
  act(() => root.render(createElement(Probe, { m: map })))
})
afterEach(async () => {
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
  it('nothing while tiles are on their way; then no map; then a tile that loads takes it back at once', async () => {
    const [a, b] = map.view().tiles
    await fire('error', tileEvent('openmaptiles', { z: 12, x: a[0], y: a[1] }, noAnswer))
    await wait(200)
    expect(status.cover).toBe('loading') // the others are still on their way
    map.sourceLoaded = true
    await fire('idle')
    expect(status.cover).toBe('blank')
    expect(status.why).toBe('no-answer')
    map.drawn = [{ z: 12, x: b[0], y: b[1] }]
    await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: b[0], y: b[1] }))
    await wait(200)
    expect(status.cover).toBe('drawn')
  })

  it('moving to a view still on its way takes the note back until its tiles answer', async () => {
    for (const [x, y] of map.view().tiles) await fire('error', tileEvent('openmaptiles', { z: 12, x, y }, noAnswer))
    map.sourceLoaded = true
    await fire('idle')
    expect(status.cover).toBe('blank')
    map.center = { lng: -120, lat: 54.1 }
    map.sourceLoaded = false
    await fire('moveend')
    expect(status.cover).toBe('loading')
  })

  /** The view's own tiles at zoom 12, all failed, as MapLibre holds them and as the hook heard. */
  async function failHere(): Promise<Tile[]> {
    const here = map.view().tiles.map(([x, y]) => ({ z: 12, x, y }))
    map.held = { openmaptiles: [...here] }
    for (const t of here) await fire('error', tileEvent('openmaptiles', t, noAnswer))
    map.sourceLoaded = true
    await fire('idle')
    expect(status.cover).toBe('blank')
    return here
  }

  it('a move that keeps to tiles that have all failed keeps the note, while MapLibre asks for coarser ones (Locate following moves the map at every fix)', async () => {
    const here = await failHere()
    // A fix 20 m on: the same tiles in view, and MapLibre asking for their zoom-11 stand-ins.
    map.center = { lng: map.center.lng + 0.0003, lat: map.center.lat }
    expect(map.view().tiles.map(([x, y]) => ({ z: 12, x, y }))).toEqual(here)
    map.loading = { openmaptiles: here.map((t) => ({ z: 11, x: t.x >> 1, y: t.y >> 1 })) }
    map.sourceLoaded = false
    await fire('moveend')
    expect(status.cover).toBe('blank')
    // The stand-ins fail too: still no map. One that loads is drawn (two zooms coarser at most).
    const parent = { z: 11, x: here[0].x >> 1, y: here[0].y >> 1 }
    map.loading = {}
    map.held!.openmaptiles.push(parent)
    await fire('error', tileEvent('openmaptiles', parent, noAnswer))
    await wait(200)
    expect(status.cover).toBe('blank')
    map.held!.openmaptiles = map.held!.openmaptiles.filter((t) => t !== parent)
    map.drawn = [parent]
    await fire('sourcedata', tileEvent('openmaptiles', parent))
    await wait(200)
    expect(status.cover).toBe('drawn')
  })

  /** Away to new ground (MapLibre lets go of the failed tiles), then back: it asks for them afresh. */
  async function awayAndBack(here: Tile[]) {
    const home = { ...map.center }
    map.center = { lng: -120, lat: 54.1 }
    map.held = { openmaptiles: [] }
    map.loading = { openmaptiles: map.view().tiles.map(([x, y]) => ({ z: 12, x, y })) }
    map.sourceLoaded = false
    await fire('moveend')
    expect(status.cover).toBe('loading')
    map.center = home
    map.loading = { openmaptiles: [...here] }
    await fire('moveend')
  }

  it('away and back after the tiles failed, signal back: no note while they are asked for again, then drawn', async () => {
    const here = await failHere()
    await awayAndBack(here)
    expect(status.cover).toBe('loading')
    await wait(1000)
    expect(status.cover).toBe('loading')
    const [first, ...rest] = here
    map.loading = { openmaptiles: rest }
    map.drawn = [first]
    await fire('sourcedata', tileEvent('openmaptiles', first))
    await wait(200)
    expect(status.cover).toBe('drawn')
  })

  it('away and back with still no signal: the note again once the tiles asked for again have failed (coarser ones still on their way)', async () => {
    const here = await failHere()
    await awayAndBack(here)
    expect(status.cover).toBe('loading')
    map.loading = { openmaptiles: here.map((t) => ({ z: 11, x: t.x >> 1, y: t.y >> 1 })) }
    for (const t of here) {
      map.held!.openmaptiles.push(t)
      await fire('error', tileEvent('openmaptiles', t, noAnswer))
    }
    await wait(200)
    expect(status.cover).toBe('blank')
  })

  it('a retry round doesn’t take the note down while a tile is loaded again from memory', async () => {
    const here = await failHere()
    // It comes from the server, but MapLibre can't load it: 'expired' for a moment, then failed again.
    const back = here[0]
    map.reloadFails.add(`${back.z}/${back.x}/${back.y}`)
    answering.add(urlOf(STREETS, back))
    map.sourceLoaded = false
    await act(() => status.retry())
    await wait(1)
    expect(map.expired.openmaptiles).toEqual([back])
    await fire('moveend') // Locate following
    expect(status.cover).toBe('blank')
    await wait(50)
    expect(status.cover).toBe('blank')
  })

  it('where MapLibre can’t say what it holds, its own word decides: what failed before doesn’t count after a move', async () => {
    for (const [x, y] of map.view().tiles) await fire('error', tileEvent('openmaptiles', { z: 12, x, y }, noAnswer))
    map.sourceLoaded = true
    await fire('idle')
    expect(status.cover).toBe('blank')
    map.center = { lng: map.center.lng + 0.0003, lat: map.center.lat }
    map.sourceLoaded = false
    await fire('moveend')
    expect(status.cover).toBe('loading')
  })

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
