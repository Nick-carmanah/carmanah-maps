/**
 * The terrain tiles the map loads, seen by contour lines as they pass
 * through the app's own tile protocols (src/lib/map-terrain.ts): from a
 * saved area first, the network only without one, a failure told as a
 * failure, nothing but terrain, and nothing at all copied or told while
 * nobody watches (the Contour lines switch off).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ContourClient, type WorkerLike } from '../src/lib/contours/client'
import { demPlan, tileKey } from '../src/lib/contours/grid'
import { contourSteps } from '../src/lib/contours/steps'
import { mapTerrainWatched, seeMapTerrain, watchMapTerrain, type MapTerrainWatcher } from '../src/lib/map-terrain'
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
afterEach(() => {
  unwatch()
  vi.restoreAllMocks()
})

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

describe('whatever goes wrong on the contour side, the map gets its tile', () => {
  const throwing = (when: 'asked' | 'got' | 'lost'): MapTerrainWatcher & { heard: string[] } => {
    const heard: string[] = []
    const say = (what: string) => () => {
      heard.push(what)
      if (what === when) throw new Error('out of memory, say')
    }
    return { heard, asked: say('asked'), got: say('got'), lost: say('lost') }
  }

  it('the watcher throws when told the map asked: the map’s tile comes, through both protocols', async () => {
    const w = throwing('asked')
    unwatch = watchMapTerrain(w)
    const order: string[] = []
    const fromNet = await handleNetRequest({ url: netUrl(TERRAIN) }, new AbortController(), { fetch: network(order) })
    expect(new Uint8Array(fromNet.data)).toEqual(new Uint8Array([1, 2, 3]))
    const registry = savedAreas({ 'terrain/12/646/1400': new Uint8Array([4, 4]).buffer }, order)
    const fromPack = await handlePackRequest({ url: packUrl(TERRAIN, registry) }, new AbortController(), { registry, fetch: network(order), getCache: async () => undefined, setCache: async () => {} })
    expect(new Uint8Array(fromPack.data as ArrayBuffer)).toEqual(new Uint8Array([4, 4]))
  })

  it('the watcher throws when given the tile: the map’s tile comes, and the watcher is told it was lost, so it isn’t waited for', async () => {
    const w = throwing('got')
    unwatch = watchMapTerrain(w)
    const { data } = await handleNetRequest({ url: netUrl(TERRAIN) }, new AbortController(), { fetch: network([]) })
    expect(new Uint8Array(data)).toEqual(new Uint8Array([1, 2, 3]))
    expect(w.heard).toEqual(['asked', 'got', 'lost'])
  })

  it('the copy can’t be made (no memory for it): the map’s tile comes, the watcher hears it lost', async () => {
    const w = watcher()
    unwatch = watchMapTerrain(w)
    // The protocols hand the hook what they loaded; this one can't be copied.
    const data = new Uint8Array([1, 2, 3]).buffer
    data.slice = () => {
      throw new RangeError('Array buffer allocation failed')
    }
    expect(await seeMapTerrain({ z: 12, x: 646, y: 1400 }, async () => data)).toBe(data)
    expect(w.heard).toEqual(['asked 12/646/1400', 'lost 12/646/1400'])
  })

  it('the map’s own failure is the map’s, as before, whatever the watcher does with it', async () => {
    const w = throwing('lost')
    unwatch = watchMapTerrain(w)
    const failing = network([], () => new Response('no', { status: 503 }))
    await expect(handleNetRequest({ url: netUrl(TERRAIN) }, new AbortController(), { fetch: failing })).rejects.toThrow(/503|s3\.amazonaws\.com/)
  })

  it('the real client, its worker refusing every message: the map’s tile comes, and the lines are made on the page', async () => {
    const { terrainPng, hills, bufferOf } = await import('./fixtures/terrain-png')
    const refusing: WorkerLike = {
      postMessage: () => {
        throw new DOMException('could not be cloned', 'DataCloneError')
      },
      terminate: () => {},
      onmessage: null,
      onerror: null,
    }
    const tile = { z: 12, x: 646, y: 1400 }
    const plan = demPlan(tile, 12)
    const keys = [...plan.cover, ...plan.margin].map(tileKey)
    const client = new ContourClient({ startWorker: () => refusing })
    client.attach({ terrainSettled: () => true, terrainInView: () => new Set(keys), refresh: () => {} })
    const answered = (url: string) => {
      const m = /terrarium\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(url)!
      const t = { z: +m[1], x: +m[2], y: +m[3] }
      return new Response(bufferOf(terrainPng((px, py) => hills(t, px, py))))
    }
    const fetchTerrain = (async (input: RequestInfo | URL) => answered(String(input))) as typeof fetch
    for (const key of keys) {
      const [z, x, y] = key.split('/')
      const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`
      const { data } = await handleNetRequest({ url: netUrl(url) }, new AbortController(), { fetch: fetchTerrain })
      expect(data.byteLength, key).toBeGreaterThan(1000)
    }
    const lines = await client.tile({ tile, unit: 'm', steps: contourSteps(12, 'm')! }, new AbortController().signal)
    expect(lines.byteLength).toBeGreaterThan(1000)
    expect(client.outcome({ tile, unit: 'm', steps: contourSteps(12, 'm')! })).toBe('drawn')
    expect(client.stats.worker).toBe(false)
    client.stop()
  })
})

describe('the map’s request is never where the lines are made', () => {
  it('a terrain tile that lets a waiting tile of lines go on: the map has its tile back before any line work starts', async () => {
    const { terrainPng, hills, bufferOf } = await import('./fixtures/terrain-png')
    const posted: string[] = []
    const worker: WorkerLike = { postMessage: (m) => void posted.push(m.type), terminate: () => {}, onmessage: null, onerror: null }
    const tile = { z: 12, x: 646, y: 1400 }
    const plan = demPlan(tile, 12)
    const keys = [...plan.cover, ...plan.margin].map(tileKey)
    const client = new ContourClient({ startWorker: () => worker })
    client.attach({ terrainSettled: () => false, terrainInView: () => new Set(keys), refresh: () => {} })
    void client.tile({ tile, unit: 'm', steps: contourSteps(12, 'm')! }, new AbortController().signal).catch(() => {})
    const fetchTerrain = (async (input: RequestInfo | URL) => {
      const m = /terrarium\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(String(input))!
      const t = { z: +m[1], x: +m[2], y: +m[3] }
      return new Response(bufferOf(terrainPng((px, py) => hills(t, px, py))))
    }) as typeof fetch
    for (const key of keys) {
      const [z, x, y] = key.split('/')
      await handleNetRequest({ url: netUrl(`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`) }, new AbortController(), { fetch: fetchTerrain })
    }
    // The last one let the tile go on: nothing was sent to the worker inside the map's own request.
    expect(posted).toEqual([])
    await new Promise((r) => setTimeout(r, 20))
    expect(posted).toContain('tile')
    client.stop()
  })
})

describe('switched off while a terrain tile loads', () => {
  it('the tile, when it comes, is not kept: nothing is held after the switch is off', async () => {
    const client = new ContourClient({ startWorker: () => null })
    client.attach({ terrainSettled: () => true, terrainInView: () => new Set(), refresh: () => {} })
    let answer: (r: Response) => void = () => {}
    const slow = (() => new Promise<Response>((resolve) => (answer = resolve))) as unknown as typeof fetch
    const loading = handleNetRequest({ url: netUrl(TERRAIN) }, new AbortController(), { fetch: slow })
    await new Promise((r) => setTimeout(r, 0))
    client.stop()
    answer(new Response(new Uint8Array([1, 2, 3])))
    expect(new Uint8Array((await loading).data)).toEqual(new Uint8Array([1, 2, 3]))
    expect(client.terrainHeld).toBe(0)
    expect(client.idle).toBe(true)
  })
})

describe('nobody watching', () => {
  it('nothing is copied or told, and the tile comes as before', async () => {
    expect(mapTerrainWatched()).toBe(false)
    const order: string[] = []
    const { data } = await handleNetRequest({ url: netUrl(TERRAIN) }, new AbortController(), { fetch: network(order) })
    expect(new Uint8Array(data)).toEqual(new Uint8Array([1, 2, 3]))
    // The very buffer the protocol loaded goes back, and no copy of it is made.
    const loaded = new Uint8Array([5, 6]).buffer
    const copies = vi.fn()
    loaded.slice = copies as unknown as ArrayBuffer['slice']
    expect(await seeMapTerrain({ z: 12, x: 646, y: 1400 }, async () => loaded)).toBe(loaded)
    expect(copies).not.toHaveBeenCalled()
    const w = watcher()
    unwatch = watchMapTerrain(w)
    expect(mapTerrainWatched()).toBe(true)
    unwatch()
    expect(mapTerrainWatched()).toBe(false)
    await handleNetRequest({ url: netUrl(TERRAIN) }, new AbortController(), { fetch: network(order) })
    expect(w.heard).toEqual([])
  })

  it('one watcher’s stopping never stops another’s', () => {
    const first = watchMapTerrain(watcher())
    const second = watchMapTerrain(watcher())
    first()
    expect(mapTerrainWatched()).toBe(true)
    second()
    expect(mapTerrainWatched()).toBe(false)
  })
})
