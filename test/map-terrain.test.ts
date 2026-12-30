/**
 * The terrain tiles the map loads, seen by contour lines as they pass
 * through the app's own tile protocols (src/lib/map-terrain.ts): from a
 * saved area first, the network only without one, a failure told as a
 * failure, nothing but terrain, and nothing at all copied or told while
 * nobody watches (the Contour lines switch off).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { mapTerrainWatched, watchMapTerrain, type MapTerrainWatcher } from '../src/lib/map-terrain'
import { handleNetRequest, netTransformRequest } from '../src/lib/outside-tiles'
import { handlePackRequest, packTransformRequest } from '../src/lib/packs/protocol'
import type { PackRegistry } from '../src/lib/packs/registry'

const TERRAIN = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/12/646/1400.png'
const STREETS = 'https://tiles.openfreemap.org/planet/14/2584/5600.pbf'

/** A list of saved areas holding exactly the tiles given ("terrain/12/646/1400"). */
function savedAreas(tiles: Record<string, ArrayBuffer>, order: string[]): PackRegistry {
  return {
    ready: true,
    load: async () => {},
    candidates: () => [{}],
    tile: async (source: string, z: number, x: number, y: number) => {
      order.push(`saved ${source}/${z}/${x}/${y}`)
      return tiles[`${source}/${z}/${x}/${y}`] ?? null
    },
  } as unknown as PackRegistry
}

function network(order: string[], answer: () => Response = () => new Response(new Uint8Array([1, 2, 3]))): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    order.push(`network ${String(input)}`)
    return answer()
  }) as typeof fetch
}

function watcher(): MapTerrainWatcher & { heard: string[]; bytes: ArrayBuffer[] } {
  const heard: string[] = []
  const bytes: ArrayBuffer[] = []
  return {
    heard,
    bytes,
    asked: (t) => void heard.push(`asked ${t.z}/${t.x}/${t.y}`),
    got: (t, png) => {
      heard.push(`got ${t.z}/${t.x}/${t.y}`)
      bytes.push(png)
    },
    lost: (t) => void heard.push(`lost ${t.z}/${t.x}/${t.y}`),
  }
}

const packUrl = (url: string, registry: PackRegistry) => packTransformRequest(url, undefined, registry)!.url
const netUrl = (url: string) => netTransformRequest(url)!.url

let unwatch = () => {}
afterEach(() => unwatch())

describe('the map’s terrain, through the saved-area protocol', () => {
  it('from a saved area: the saved tile is what contour lines are given, and the network is never asked', async () => {
    const order: string[] = []
    const saved = new Uint8Array([9, 9, 9, 9]).buffer
    const registry = savedAreas({ 'terrain/12/646/1400': saved }, order)
    const w = watcher()
    unwatch = watchMapTerrain(w)
    const { data } = await handlePackRequest({ url: packUrl(TERRAIN, registry) }, new AbortController(), {
      registry,
      fetch: network(order),
      getCache: async () => undefined,
      setCache: async () => {},
    })
    expect(data).toBe(saved)
    expect(order).toEqual(['saved terrain/12/646/1400'])
    expect(w.heard).toEqual(['asked 12/646/1400', 'got 12/646/1400'])
    // A copy of its own: MapLibre may empty the original on its way to its worker.
    expect(w.bytes[0]).not.toBe(saved)
    expect(new Uint8Array(w.bytes[0])).toEqual(new Uint8Array(saved))
  })

  it('not in a saved area: the network, after the saved areas were looked in', async () => {
    const order: string[] = []
    const registry = savedAreas({}, order)
    const w = watcher()
    unwatch = watchMapTerrain(w)
    await handlePackRequest({ url: packUrl(TERRAIN, registry) }, new AbortController(), { registry, fetch: network(order), getCache: async () => undefined, setCache: async () => {} })
    expect(order).toEqual(['saved terrain/12/646/1400', `network ${TERRAIN}`])
    expect(w.heard).toEqual(['asked 12/646/1400', 'got 12/646/1400'])
    expect(new Uint8Array(w.bytes[0])).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('neither: told as lost, and the map hears the failure as before', async () => {
    const order: string[] = []
    const registry = savedAreas({}, order)
    const w = watcher()
    unwatch = watchMapTerrain(w)
    const failing = network(order, () => new Response('no', { status: 503 }))
    await expect(handlePackRequest({ url: packUrl(TERRAIN, registry) }, new AbortController(), { registry, fetch: failing, getCache: async () => undefined, setCache: async () => {} })).rejects.toThrow()
    expect(w.heard).toEqual(['asked 12/646/1400', 'lost 12/646/1400'])
  })

  it('a streets tile from a saved area is not terrain: not told', async () => {
    const order: string[] = []
    const registry = savedAreas({ 'basemap/14/2584/5600': new ArrayBuffer(8) }, order)
    const w = watcher()
    unwatch = watchMapTerrain(w)
    await handlePackRequest({ url: packUrl(STREETS, registry) }, new AbortController(), { registry, fetch: network(order), getCache: async () => undefined, setCache: async () => {} })
    expect(w.heard).toEqual([])
  })
})

describe('the map’s terrain, through the outside-tile protocol', () => {
  it('terrain is told; streets are not', async () => {
    const order: string[] = []
    const w = watcher()
    unwatch = watchMapTerrain(w)
    await handleNetRequest({ url: netUrl(TERRAIN) }, new AbortController(), { fetch: network(order) })
    await handleNetRequest({ url: netUrl(STREETS) }, new AbortController(), { fetch: network(order) })
    expect(order).toEqual([`network ${TERRAIN}`, `network ${STREETS}`])
    expect(w.heard).toEqual(['asked 12/646/1400', 'got 12/646/1400'])
  })
})

describe('nobody watching', () => {
  it('nothing is copied or told, and the tile comes as before', async () => {
    expect(mapTerrainWatched()).toBe(false)
    const order: string[] = []
    const { data } = await handleNetRequest({ url: netUrl(TERRAIN) }, new AbortController(), { fetch: network(order) })
    expect(new Uint8Array(data)).toEqual(new Uint8Array([1, 2, 3]))
    const w = watcher()
    unwatch = watchMapTerrain(w)
    expect(mapTerrainWatched()).toBe(true)
    unwatch()
    expect(mapTerrainWatched()).toBe(false)
    await handleNetRequest({ url: netUrl(TERRAIN) }, new AbortController(), { fetch: network(order) })
    expect(w.heard).toEqual([])
  })
})
