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
import { fetchWithin, forgetServers } from '../src/lib/net'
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
  getBounds() {
    const half = 360 / 2 ** this.zoom / 2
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
  refreshTiles(source: string, tiles?: Tile[]) {
    this.refreshed.push([source, tiles ?? []])
  }
  triggerRepaint() {
    this.repaints++
  }
  getSource(id: string) {
    return id === 'openmaptiles' ? { setUrl: this.setUrl } : undefined
  }
  get style() {
    const drawn = this.drawn
    if (!drawn) return undefined
    return {
      tileManagers: {
        openmaptiles: {
          getRenderableIds: () => drawn.map((t) => `${t.z}/${t.x}/${t.y}`),
          getTileByID: (id: string) => {
            const [z, x, y] = id.split('/').map(Number)
            return { tileID: { canonical: { z, x, y } } }
          },
        },
      },
    }
  }
  /** The streets tiles in view. */
  view() {
    const b = this.getBounds()
    return viewTiles({ west: b.getWest(), east: b.getEast(), south: b.getSouth(), north: b.getNorth(), center: [this.center.lng, this.center.lat] }, this.zoom)
  }
}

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
  forgetServers()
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
  it('asks only for the tiles that failed, never one that is drawn', async () => {
    const [drawnTile, failedTile] = map.view().tiles
    map.drawn = [{ z: 12, x: drawnTile[0], y: drawnTile[1] }]
    await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: drawnTile[0], y: drawnTile[1] }))
    await fire('error', tileEvent('openmaptiles', { z: 12, x: failedTile[0], y: failedTile[1] }, noAnswer))
    await act(() => status.retry())
    expect(map.refreshed).toEqual([['openmaptiles', [{ z: 12, x: failedTile[0], y: failedTile[1] }]]])
    expect(status.retrying).toBe(true)
    // Signal coming back does the same.
    map.refreshed = []
    await act(() => void window.dispatchEvent(new Event('online')))
    expect(map.refreshed).toEqual([['openmaptiles', [{ z: 12, x: failedTile[0], y: failedTile[1] }]]])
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

  it('a try counts as under way for a while at most', async () => {
    await act(() => status.retry())
    expect(status.retrying).toBe(true)
    await wait(12_100)
    expect(status.retrying).toBe(false)
  })
})

describe('tiles that failed while their server was slow', () => {
  const hear = (host: string) => fetchWithin(`https://${host}/x`, {}, { fetch: (async () => new Response('x')) as unknown as typeof fetch })

  it('are asked for again once that server answers', async () => {
    const [a, b] = map.view().tiles
    await fire('error', tileEvent('openmaptiles', { z: 12, x: b[0], y: b[1] }, noAnswer))
    await act(async () => void (await hear('tiles.openfreemap.org')))
    await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: a[0], y: a[1] }))
    await wait(1600)
    expect(map.refreshed).toEqual([['openmaptiles', [{ z: 12, x: b[0], y: b[1] }]]])
  })

  it('terrain too', async () => {
    const [x, y] = tileAt(map.center.lng, map.center.lat, 12)
    await fire('error', tileEvent('terrain', { z: 12, x, y }, noAnswer))
    await act(async () => void (await hear('s3.amazonaws.com')))
    await fire('sourcedata', tileEvent('terrain', { z: 12, x: x + 1, y }))
    await wait(1600)
    expect(map.refreshed).toEqual([['terrain', [{ z: 12, x, y }]]])
  })

  it('not because of a tile from a saved area: that says nothing about the server', async () => {
    const [a, b] = map.view().tiles
    await fire('error', tileEvent('openmaptiles', { z: 12, x: b[0], y: b[1] }, noAnswer))
    await fire('sourcedata', tileEvent('openmaptiles', { z: 12, x: a[0], y: a[1] }))
    await wait(1600)
    expect(map.refreshed).toEqual([])
  })
})

describe('where the map is looking', () => {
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
