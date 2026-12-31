/**
 * The page's side of contour lines (src/lib/contours/client.ts) and the
 * engine behind it (engine.ts). Lines are made from the terrain the map
 * itself loads, at the zoom the map chose for the place: they wait while it
 * is on its way, ask for no terrain of their own (only the map's own tiles
 * for its view, read again, when they were loaded before the switch was on),
 * and come out empty and "none" where the map has none, never invented. When
 * terrain arrives later the map is asked for those tiles again. What is held
 * is bounded, a tile nobody waits for stops, and a worker that can't start or
 * falls over is stood in for by the page with nothing lost. Terrain files are
 * written by the test.
 */
import { describe, expect, it, vi } from 'vitest'
import {
  BUILT_KEEP,
  ContourClient,
  DEM_KEEP,
  demUrl,
  readTerrainAgain,
  TERRAIN_KEEP,
  TERRAIN_KEEP_BYTES,
  WAIT_MAX_MS,
  type ContourDeps,
  type ContourMapLink,
  type ContourRequest,
  type WorkerLike,
} from '../src/lib/contours/client'
import { ContourEngine, type FromEngine, type ToEngine } from '../src/lib/contours/engine'
import { demPlan, tileKey, type TileId } from '../src/lib/contours/grid'
import { terrariumHeights } from '../src/lib/contours/png'
import { contourSteps } from '../src/lib/contours/steps'
import { buildContourTile } from '../src/lib/contours/tile'
import type { MapTerrainWatcher } from '../src/lib/map-terrain'
import { MAP_STYLE } from '../src/map/basemap'
import { bufferOf, hills, terrainPng } from './fixtures/terrain-png'

// ---- Made-up terrain files, one per terrain tile, written once ----

const files = new Map<string, Uint8Array>()
function terrainFile(key: string): Uint8Array {
  let file = files.get(key)
  if (!file) {
    const [z, x, y] = key.split('/').map(Number)
    files.set(key, (file = terrainPng((px, py) => hills({ z, x, y }, px, py))))
  }
  return file
}

/** A worker stood in for: the real engine behind messages, answering in a turn of its own. */
class FakeWorker implements WorkerLike {
  onmessage: ((e: { data: FromEngine }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  terminated = false
  posted: ToEngine[] = []
  /** Swallows everything, like a worker whose script never loaded. */
  dead = false
  engine = new ContourEngine(
    (reply) => {
      if (!this.terminated) this.onmessage?.({ data: reply })
    },
    (run) => setTimeout(run, 0),
  )
  postMessage(message: ToEngine): void {
    this.posted.push(message)
    if (!this.dead && !this.terminated) this.engine.handle(message)
  }
  terminate(): void {
    this.terminated = true
  }
}

/** The map, as far as the client sees it: the terrain it loads, and its view. */
class FakeMap implements ContourMapLink {
  watcher: MapTerrainWatcher | null = null
  settled = true
  inView = new Set<string>()
  refreshed: TileId[][] = []
  terrainSettled = () => this.settled
  terrainInView = () => this.inView
  refresh = (tiles: TileId[]) => void this.refreshed.push(tiles)
  /** The map asks for terrain tiles. */
  ask(...keys: string[]) {
    for (const key of keys) this.watcher?.asked(this.id(key))
  }
  /** They come (from a saved area, the network or the service worker: the client can't tell). */
  give(...keys: string[]) {
    for (const key of keys) {
      this.watcher?.asked(this.id(key))
      this.watcher?.got(this.id(key), bufferOf(terrainFile(key)))
    }
  }
  /** They come, all the same file (for counting, not for lines). */
  giveSame(png: Uint8Array, ...keys: string[]) {
    for (const key of keys) {
      this.watcher?.asked(this.id(key))
      this.watcher?.got(this.id(key), bufferOf(png))
    }
  }
  /** They were asked for, and come now. */
  arrive(...keys: string[]) {
    for (const key of keys) this.watcher?.got(this.id(key), bufferOf(terrainFile(key)))
  }
  /** They don't come (no signal and not saved). */
  fail(...keys: string[]) {
    for (const key of keys) {
      this.watcher?.asked(this.id(key))
      this.watcher?.lost(this.id(key))
    }
  }
  /** Looking at these terrain tiles. */
  view(...keys: string[]) {
    this.inView = new Set(keys)
  }
  private id(key: string) {
    const [z, x, y] = key.split('/').map(Number)
    return { z, x, y }
  }
}

interface Setup {
  client: ContourClient
  map: FakeMap
  /** Terrain tiles the client read again itself. */
  reads: string[]
  workers: FakeWorker[]
  clock: { now: number }
}

function setup(options: { worker?: 'fake' | 'none' | 'dead'; readable?: (key: string) => boolean; attach?: boolean; readMs?: number } = {}): Setup {
  const reads: string[] = []
  const workers: FakeWorker[] = []
  const clock = { now: 1_000_000 }
  const map = new FakeMap()
  const deps: ContourDeps = {
    readTerrain: async (tile) => {
      const key = tileKey(tile)
      reads.push(key)
      if (options.readMs) await new Promise((r) => setTimeout(r, options.readMs))
      return options.readable && !options.readable(key) ? null : bufferOf(terrainFile(key))
    },
    startWorker: () => {
      if (options.worker === 'none') return null
      const worker = new FakeWorker()
      worker.dead = options.worker === 'dead'
      workers.push(worker)
      return worker
    },
    watchTerrain: (w) => {
      map.watcher = w
      return () => {
        if (map.watcher === w) map.watcher = null
      }
    },
    later: (run) => {
      const id = setTimeout(run, 1)
      return () => clearTimeout(id)
    },
    now: () => clock.now,
  }
  const client = new ContourClient(deps)
  if (options.attach !== false) client.attach(map)
  return { client, map, reads, workers, clock }
}

const never = () => new AbortController().signal
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms))
const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await tick(1)
  expect(what()).toBe(true)
}

/** A tile of lines asked for at the steps of its own zoom (flat, a tile's zoom is the map's). */
const req = (tile: TileId, unit: 'm' | 'ft' = 'm'): ContourRequest => ({ tile, unit, steps: contourSteps(tile.z, unit)! })
/** The terrain tiles a tile reads at a zoom: those under it, then its neighbours. */
const plan = (tile: TileId, zoom: number) => {
  const p = demPlan(tile, zoom)
  return { cover: p.cover.map(tileKey), margin: p.margin.map(tileKey), all: [...p.cover, ...p.margin].map(tileKey) }
}
/** The tile made directly from the files, from terrain at `zoom`, with only the terrain tiles named. */
const direct = (r: ContourRequest, zoom: number, have: string[]) =>
  buildContourTile(r.tile, zoom, r.steps, r.unit, (t) => (have.includes(tileKey(t)) ? terrariumHeights(terrainFile(tileKey(t))) : null))

// A zoom 12 tile near Whistler: at its own zoom it reads terrain tile 12/646/1400 and the eight round it.
const TILE: TileId = { z: 12, x: 646, y: 1400 }

describe('a tile of lines', () => {
  for (const worker of ['fake', 'none'] as const) {
    it(`is made from the map’s own terrain, ${worker === 'fake' ? 'in the worker' : 'on the page where no worker can start'}: the same bytes as making it directly`, async () => {
      const { client, map, reads } = setup({ worker })
      const { all } = plan(TILE, 12)
      map.view(...all)
      map.give(...all)
      const bytes = await client.tile(req(TILE), never())
      expect(new Uint8Array(bytes)).toEqual(direct(req(TILE), 12, all).data)
      expect(bytes.byteLength).toBeGreaterThan(1000)
      expect(client.outcome(req(TILE))).toBe('drawn')
      expect(reads).toEqual([]) // nothing asked for of its own
      expect(client.stats.worker).toBe(worker === 'fake')
    })
  }

  it('waits for the terrain the map is loading, and is made the moment it has come', async () => {
    const { client, map, reads } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.settled = false
    map.ask(...all)
    let done = false
    const made = client.tile(req(TILE), never()).then((b) => ((done = true), b))
    await tick(30)
    expect(done).toBe(false)
    map.arrive(...all.slice(0, 5))
    await tick(10)
    expect(done).toBe(false) // a neighbour still on its way: waited for, so lines join
    map.arrive(...all.slice(5))
    expect(new Uint8Array(await made)).toEqual(direct(req(TILE), 12, all).data)
    expect(reads).toEqual([])
  })

  it('is made from the zoom the map uses for the place: flat below zoom 12, its terrain one or two deeper', async () => {
    for (const [tile, zoom] of [
      [{ z: 10, x: 161, y: 350 }, 11], // a map at zoom 10.3: terrain at 11
      [{ z: 10, x: 161, y: 350 }, 12], // at 10.7: terrain at 12
      [{ z: 11, x: 323, y: 700 }, 12],
    ] as [TileId, number][]) {
      const { client, map, reads } = setup()
      const { all } = plan(tile, zoom)
      map.view(...all)
      map.give(...all)
      const bytes = await client.tile(req(tile), never())
      expect(new Uint8Array(bytes), `${tileKey(tile)} from ${zoom}`).toEqual(direct(req(tile), zoom, all).data)
      expect(client.outcome(req(tile))).toBe('drawn')
      expect(reads).toEqual([])
    }
  })

  it('in 3D from the shallower terrain MapLibre loads there, and from the map’s current zoom, not an older one it still holds', async () => {
    const tile = { z: 13, x: 1292, y: 2800 }
    const { client, map } = setup()
    // Terrain at 12 from earlier, still held; the map now uses 11 for this place.
    map.give(...plan(tile, 12).all)
    map.view(...plan(tile, 11).all)
    map.give(...plan(tile, 11).all)
    const bytes = await client.tile(req(tile), never())
    expect(new Uint8Array(bytes)).toEqual(direct(req(tile), 11, plan(tile, 11).all).data)
  })

  it('where the map holds the place’s terrain at two zooms (3D loads coarser ones as well), from the finer', async () => {
    const tile = { z: 13, x: 1292, y: 2800 }
    const { client, map } = setup()
    map.view(...plan(tile, 12).all, ...plan(tile, 11).all)
    map.give(...plan(tile, 12).all, ...plan(tile, 11).all)
    const bytes = await client.tile(req(tile), never())
    expect(new Uint8Array(bytes)).toEqual(direct(req(tile), 12, plan(tile, 12).all).data)
  })

  it('in feet is a different tile from the same terrain, made with feet’s steps', async () => {
    const { client, map } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.give(...all)
    const m = new Uint8Array(await client.tile(req(TILE, 'm'), never()))
    const ft = new Uint8Array(await client.tile(req(TILE, 'ft'), never()))
    expect(ft).not.toEqual(m)
    expect(ft).toEqual(direct(req(TILE, 'ft'), 12, all).data)
  })
})

describe('never given up on while the map holds its terrain', () => {
  it('the map unsettled for longer than WAIT_MAX_MS (a slow connection, a long flight), its terrain held but never seen here, and no new tile asked for: read, and drawn', async () => {
    const { client, map, clock, reads } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all) // the map holds it (loaded before the switch was on): it asks for none of it
    map.settled = false
    let done = false
    void client.tile(req(TILE), never()).then(() => (done = true))
    await tick(30)
    expect(done).toBe(false)
    expect(reads).toEqual([]) // nothing read while the map may be loading it
    clock.now += WAIT_MAX_MS
    await until(() => done)
    expect([...reads].sort()).toEqual([...all].sort())
    expect(client.outcome(req(TILE))).toBe('drawn')
  })

  it('reads that take a while are waited for: the tile is not given up on meanwhile', async () => {
    const { client, map, clock } = setup({ readMs: 60 })
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.settled = false
    void client.tile(req(TILE), never())
    clock.now += WAIT_MAX_MS
    await tick(20) // reads under way; the map is looked at again and again meanwhile
    expect(client.outcome(req(TILE))).toBeUndefined()
    await until(() => client.outcome(req(TILE)) !== undefined)
    expect(client.outcome(req(TILE))).toBe('drawn')
  })

  it('after the wait, terrain the map is still asking for is read too, rather than given up on', async () => {
    const { client, map, clock, reads } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.settled = false
    map.ask(...all) // asked, and hanging
    let done = false
    void client.tile(req(TILE), never()).then(() => (done = true))
    await tick(20)
    clock.now += WAIT_MAX_MS
    await until(() => done)
    expect(reads.length).toBe(all.length)
    expect(client.outcome(req(TILE))).toBe('drawn')
  })

  it('terrain let go of here (more than TERRAIN_KEEP since) but still the map’s: read again, and drawn', async () => {
    const { client, map, reads } = setup()
    const { all } = plan(TILE, 12)
    map.give(...all)
    const filler = terrainPng(() => 300)
    for (let i = 0; i < TERRAIN_KEEP + 10; i++) map.giveSame(filler, `12/${3000 + i}/1400`)
    await tick(10)
    expect(all.some((k) => reads.includes(k))).toBe(false)
    map.view(...all)
    await client.tile(req(TILE), never())
    expect(client.outcome(req(TILE))).toBe('drawn')
    expect(reads.length).toBeGreaterThan(0)
  })

  it('a tile that came out "none" (its read failed) comes back by itself when the map is next at rest and the read works', async () => {
    let works = false
    const { client, map, clock } = setup({ readable: () => works })
    const { all } = plan(TILE, 12)
    map.view(...all)
    await client.tile(req(TILE), never())
    expect(client.outcome(req(TILE))).toBe('none')
    works = true
    client.lookAgain() // too soon after the failed read: not tried again yet
    await tick(10)
    expect(map.refreshed).toEqual([])
    clock.now += 20_000
    client.lookAgain()
    await until(() => map.refreshed.length > 0)
    expect(map.refreshed.flat()).toEqual([TILE])
    expect((await client.tile(req(TILE), never())).byteLength).toBeGreaterThan(1000)
    expect(client.outcome(req(TILE))).toBe('drawn')
  })

  /** A finished tile lacking one neighbour (its read failed), and the clock past the time a failed read waits. */
  async function lackingOne() {
    const env = setup({ readable: (key) => key !== plan(TILE, 12).margin[0] })
    const { all, margin } = plan(TILE, 12)
    env.map.view(...all)
    env.map.give(...all.filter((k) => k !== margin[0]))
    await env.client.tile(req(TILE), never())
    expect(env.client.outcome(req(TILE))).toBe('edge')
    env.clock.now += 20_000
    env.reads.length = 0
    return { ...env, lacking: margin[0] }
  }

  it('at rest, terrain the map is asking for (new ground at the screen’s edge) is the map’s to load: the lines read none of it', async () => {
    const { client, map, reads, lacking } = await lackingOne()
    map.ask(lacking) // the map loads it as it comes to rest
    client.lookAgain()
    await tick(30)
    expect(reads).toEqual([])
    map.arrive(lacking) // and when it comes, the tile is made again with it
    await until(() => map.refreshed.length > 0)
    expect(map.refreshed.flat()).toEqual([TILE])
    expect(reads).toEqual([])
  })

  it('at rest, with the map about to ask (still loading terrain): nothing read until it has stopped, and then not what it brought', async () => {
    const { client, map, reads, lacking } = await lackingOne()
    map.settled = false
    client.lookAgain()
    await tick(30)
    expect(reads).toEqual([])
    map.give(lacking) // the map's own load brings it
    map.settled = true
    await tick(30)
    expect(reads).toEqual([])
  })

  it('at rest, with the map not asking: the tile’s missing terrain is read (once), a moment later', async () => {
    const { client, reads, lacking } = await lackingOne()
    client.lookAgain()
    client.lookAgain() // a second rest at once replaces the first look
    expect(reads).toEqual([])
    await until(() => reads.length > 0)
    await tick(10)
    expect(reads).toEqual([lacking])
  })

  it('after a stop, a look still waiting reads nothing', async () => {
    const { client, reads } = await lackingOne()
    client.lookAgain()
    client.stop()
    await tick(30)
    expect(reads).toEqual([])
  })

  it('terrain the map failed to get, then got: kept as the map’s again, so once let go of here it is read', async () => {
    const { client, map, reads } = setup()
    const { all } = plan(TILE, 12)
    map.fail(all[0])
    map.give(...all) // the map got it after all
    const filler = terrainPng(() => 300)
    for (let i = 0; i < TERRAIN_KEEP + 10; i++) map.giveSame(filler, `12/${4000 + i}/1400`) // let go of here
    await tick(10)
    map.view(...all)
    await client.tile(req(TILE), never())
    expect(reads).toContain(all[0])
    expect(client.outcome(req(TILE))).toBe('drawn')
  })

  it('a stop forgets which terrain the map failed to get: switched on again where the map now holds it, it is read', async () => {
    const { client, map, reads } = setup()
    const { all } = plan(TILE, 12)
    map.fail(...all)
    client.stop()
    client.attach(map)
    map.view(...all)
    await client.tile(req(TILE), never())
    expect([...reads].sort()).toEqual([...all].sort())
    expect(client.outcome(req(TILE))).toBe('drawn')
  })

  it('terrain the map failed to get is never read here, at rest either; the tile comes back when the map gets it', async () => {
    const { client, map, clock, reads } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.fail(...all)
    await client.tile(req(TILE), never())
    clock.now += 60_000
    client.lookAgain()
    await tick(10)
    expect(reads).toEqual([])
    map.give(...all)
    await until(() => map.refreshed.length > 0)
    expect(map.refreshed.flat()).toEqual([TILE])
  })
})

describe('terrain the map holds already', () => {
  it('is read again (saved area, then its own address) once the map has stopped loading: only the map’s own tiles for its view', async () => {
    const { client, map, reads } = setup()
    // The switch turned on with the view already on screen: the map has its terrain and asks for none.
    const { all, cover, margin } = plan(TILE, 12)
    const inView = [...cover, ...margin.slice(0, 3)]
    map.view(...inView)
    const bytes = await client.tile(req(TILE), never())
    expect([...reads].sort()).toEqual([...inView].sort())
    expect(reads.length).toBeLessThan(all.length)
    expect(new Uint8Array(bytes)).toEqual(direct(req(TILE), 12, inView).data)
    // Read once: the next tile that needs them finds them here.
    await client.tile(req(TILE, 'ft'), never())
    expect(reads.length).toBe(inView.length)
  })

  it('is not read while the map is still loading terrain: the map’s own request may be on its way', async () => {
    const { client, map, reads } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.settled = false
    void client.tile(req(TILE), never())
    await tick(30)
    expect(reads).toEqual([])
    map.give(...all)
    await until(() => client.outcome(req(TILE)) === 'drawn')
    expect(reads).toEqual([])
  })

  it('a reading of the saved area comes first, and the network only without one', async () => {
    const url = demUrl(TILE)
    expect(url).toBe((MAP_STYLE.sources.terrain as { tiles: string[] }).tiles[0].replace('{z}', '12').replace('{x}', '646').replace('{y}', '1400'))
    const asked: string[] = []
    const fetch = (async (input: RequestInfo | URL) => {
      asked.push(String(input))
      return new Response(new Uint8Array([7, 8, 9]))
    }) as typeof globalThis.fetch
    const saved = new ArrayBuffer(4)
    expect(await readTerrainAgain(TILE, never(), { saved: async () => saved, fetch })).toBe(saved)
    expect(asked).toEqual([])
    const fromNet = await readTerrainAgain(TILE, never(), { saved: async () => null, fetch })
    expect(new Uint8Array(fromNet!)).toEqual(new Uint8Array([7, 8, 9]))
    expect(asked).toEqual([url])
  })
})

describe('no terrain', () => {
  it('no signal and nothing saved: the map’s terrain doesn’t come, so an empty tile and "none"; nothing read again of its own', async () => {
    const { client, map, reads, workers } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.fail(...all)
    const bytes = await client.tile(req(TILE), never())
    expect(bytes.byteLength).toBe(0)
    expect(client.outcome(req(TILE))).toBe('none')
    expect(reads).toEqual([])
    expect(workers).toHaveLength(0) // nothing to make: the worker is never started
  })

  it('part of the tile’s own terrain in view missing: lines on the rest, and "part"', async () => {
    const tile = { z: 10, x: 161, y: 350 }
    const { client, map } = setup()
    const { cover, margin } = plan(tile, 11)
    map.view(...cover, ...margin)
    map.give(...cover.slice(0, 3), ...margin)
    map.fail(cover[3])
    const bytes = await client.tile(req(tile), never())
    expect(new Uint8Array(bytes)).toEqual(direct(req(tile), 11, [...cover.slice(0, 3), ...margin]).data)
    expect(client.outcome(req(tile))).toBe('part')
  })

  it('part of the tile outside the map’s view (no terrain loaded there): the lines in view are whole, and nothing is missing from the view', async () => {
    const tile = { z: 10, x: 161, y: 350 }
    const { client, map, reads } = setup()
    const { cover } = plan(tile, 11)
    map.view(cover[0], cover[1])
    map.give(cover[0], cover[1])
    await client.tile(req(tile), never())
    expect(client.outcome(req(tile))).not.toBe('part')
    expect(client.outcome(req(tile))).not.toBe('none')
    expect(reads).toEqual([])
  })

  it('a neighbour missing: made from its own terrain, marked "edge"', async () => {
    const { client, map } = setup()
    const { cover, margin } = plan(TILE, 12)
    map.view(...cover, ...margin)
    map.give(...cover, ...margin.slice(1))
    map.fail(margin[0])
    const bytes = await client.tile(req(TILE), never())
    expect(bytes.byteLength).toBeGreaterThan(1000)
    expect(client.outcome(req(TILE))).toBe('edge')
  })

  it('waits no longer than WAIT_MAX_MS for terrain that never comes: then it reads it, and without it if the read fails too', async () => {
    const { client, map, clock } = setup({ readable: (key) => key !== plan(TILE, 12).all[8] })
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.settled = false
    map.give(...all.slice(0, 8))
    map.ask(all[8])
    let done = false
    void client.tile(req(TILE), never()).then(() => (done = true))
    await tick(20)
    expect(done).toBe(false)
    clock.now += WAIT_MAX_MS
    await until(() => done)
    expect(client.outcome(req(TILE))).toBe('edge')
  })
})

describe('terrain that comes later', () => {
  it('signal back (the base map’s own retry, or a move): the map is asked again for the tiles of lines that lacked it', async () => {
    const { client, map } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.fail(...all)
    await client.tile(req(TILE), never())
    expect(client.outcome(req(TILE))).toBe('none')
    expect(map.refreshed).toEqual([])
    map.give(...all)
    await until(() => map.refreshed.length > 0)
    expect(map.refreshed.flat()).toEqual([TILE])
    // Asked for again, it is made.
    expect((await client.tile(req(TILE), never())).byteLength).toBeGreaterThan(1000)
    expect(client.outcome(req(TILE))).toBe('drawn')
  })

  it('a neighbour that comes later: the tile is made again with it, so its edge joins', async () => {
    const { client, map } = setup()
    const { cover, margin } = plan(TILE, 12)
    map.view(...cover, ...margin)
    map.give(...cover, ...margin.slice(1))
    map.fail(margin[0])
    await client.tile(req(TILE), never())
    expect(client.outcome(req(TILE))).toBe('edge')
    map.give(margin[0])
    await until(() => map.refreshed.length > 0)
    expect(new Uint8Array(await client.tile(req(TILE), never()))).toEqual(direct(req(TILE), 12, [...cover, ...margin]).data)
    expect(client.outcome(req(TILE))).toBe('drawn')
  })
})

describe('what is kept', () => {
  it('a made tile is handed out again without making anything, a copy of its own each time', async () => {
    const { client, map } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.give(...all)
    const first = await client.tile(req(TILE), never())
    const made = client.stats.made
    const again = await client.tile(req(TILE), never())
    expect(client.stats.made).toBe(made)
    expect(again).not.toBe(first)
    expect(new Uint8Array(again)).toEqual(new Uint8Array(first))
  })

  it('a made tile is kept under its steps: asked for at another step, it is made again with that one, never handed back', async () => {
    const { client, map } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.give(...all)
    const at100 = await client.tile(req(TILE), never())
    const at50: ContourRequest = { tile: TILE, unit: 'm', steps: contourSteps(13, 'm')! }
    const made = client.stats.made
    const bytes = new Uint8Array(await client.tile(at50, never()))
    expect(client.stats.made).toBe(made + 1)
    expect(bytes).toEqual(direct(at50, 12, all).data)
    expect(bytes).not.toEqual(new Uint8Array(at100))
  })

  it('kept under its heavier step too: the same lines, other heavier ones, are another tile', async () => {
    const { client, map } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.give(...all)
    const r1: ContourRequest = { tile: TILE, unit: 'ft', steps: { every: 500, heavy: 1000 } }
    const r2: ContourRequest = { tile: TILE, unit: 'ft', steps: { every: 500, heavy: 2500 } }
    const a = new Uint8Array(await client.tile(r1, never()))
    const b = new Uint8Array(await client.tile(r2, never()))
    expect(b).toEqual(direct(r2, 12, all).data)
    expect(b).not.toEqual(a)
  })

  it('what it hands out is a copy: the map emptying it (MapLibre sends it to its worker) leaves the kept tile whole', async () => {
    const { client, map } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.give(...all)
    const first = await client.tile(req(TILE), never())
    const size = first.byteLength
    for (let i = 0; i < 2; i++) {
      const handed = await client.tile(req(TILE), never())
      structuredClone(handed, { transfer: [handed] }) // emptied on its way, as MapLibre's worker does
      expect(handed.byteLength).toBe(0)
    }
    expect((await client.tile(req(TILE), never())).byteLength).toBe(size)
  })

  it(`the engine holds at most ${DEM_KEEP} terrain tiles open, and the page at most ${TERRAIN_KEEP} of the map’s`, async () => {
    const { client, map, workers } = setup()
    const one = terrainPng((px, py) => 300 + px + py)
    // Six tiles apart from each other: 54 terrain tiles in all, more than the engine keeps.
    for (let i = 0; i < 6; i++) {
      const tile = { z: 12, x: 600 + 3 * i, y: 1400 }
      const { all } = plan(tile, 12)
      map.view(...all)
      map.giveSame(one, ...all)
      await client.tile(req(tile), never())
      expect(workers[0].engine.held).toBeLessThanOrEqual(DEM_KEEP)
    }
    expect(workers[0].posted.filter((m) => m.type === 'dem')).toHaveLength(54)
    for (let i = 0; i < TERRAIN_KEEP + 40; i++) map.giveSame(one, `12/${1000 + i}/1400`)
    expect(client.terrainHeld).toBeLessThanOrEqual(TERRAIN_KEEP)
    // And by bytes: twenty 1 MB tiles keep no more than TERRAIN_KEEP_BYTES.
    const big = new Uint8Array(1 << 20)
    for (let i = 0; i < 20; i++) map.giveSame(big, `12/${2000 + i}/1400`)
    expect(client.terrainBytesHeld).toBeLessThanOrEqual(TERRAIN_KEEP_BYTES)
    expect(client.terrainBytesHeld).toBeGreaterThan(TERRAIN_KEEP_BYTES - 2 * (1 << 20))
    expect(BUILT_KEEP).toBeGreaterThan(64)
  })
})

describe('failed terrain remembered', () => {
  it('no more than a few hundred: what failed long ago is forgotten', () => {
    const { client, map, clock } = setup()
    for (let i = 0; i < 600; i++) map.fail(`12/${i}/1400`)
    expect(client.failedHeld).toBeLessThanOrEqual(600)
    clock.now += 60_000
    map.fail('12/9999/1400')
    expect(client.failedHeld).toBeLessThanOrEqual(1)
  })
})

describe('a tile nobody waits for', () => {
  it('cancelled while it waits for terrain: nothing is made, nothing kept', async () => {
    const { client, map } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.ask(...all)
    const abort = new AbortController()
    const asked = client.tile(req(TILE), abort.signal)
    abort.abort()
    await expect(asked).rejects.toThrow(/cancelled/)
    map.arrive(...all)
    await tick(20)
    expect(client.stats.made).toBe(0)
    expect(client.outcome(req(TILE))).toBeUndefined()
  })

  it('cancelled while it is being made: the engine is told, and makes the next one instead', async () => {
    const { client, map, workers } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.give(...all)
    const abort = new AbortController()
    const asked = client.tile(req(TILE), abort.signal)
    await until(() => workers.length === 1 && workers[0].posted.some((m) => m.type === 'tile'))
    abort.abort()
    await expect(asked).rejects.toThrow(/cancelled/)
    expect(workers[0].posted.some((m) => m.type === 'cancel')).toBe(true)
  })

  it('already cancelled when asked: nothing starts', async () => {
    const { client, workers } = setup()
    const abort = new AbortController()
    abort.abort()
    await expect(client.tile(req(TILE), abort.signal)).rejects.toThrow(/cancelled/)
    expect(workers).toHaveLength(0)
  })
})

describe('the worker', () => {
  it('can’t start (its file missing): every tile is made on the page, the terrain it was handed included, and none comes out without lines', async () => {
    // The reviewer's case: a worker that swallows what it is sent, then fails; tiles sharing terrain.
    const { client, map, workers } = setup({ worker: 'dead' })
    const a = TILE
    const b = { ...TILE, x: TILE.x + 1 }
    const all = [...new Set([...plan(a, 12).all, ...plan(b, 12).all])]
    map.view(...all)
    map.give(...plan(a, 12).all)
    const first = client.tile(req(a), never())
    await until(() => workers.length === 1 && workers[0].posted.some((m) => m.type === 'tile'))
    // B's last neighbours are still on their way when the worker fails.
    const second = client.tile(req(b), never())
    workers[0].onerror?.(new Event('error'))
    map.give(...plan(b, 12).all.filter((k) => !plan(a, 12).all.includes(k)))
    expect(new Uint8Array(await first)).toEqual(direct(req(a), 12, plan(a, 12).all).data)
    expect(new Uint8Array(await second)).toEqual(direct(req(b), 12, plan(b, 12).all).data)
    expect(client.outcome(req(a))).toBe('drawn')
    expect(client.outcome(req(b))).toBe('drawn')
    expect(client.stats.worker).toBe(false)
    expect(workers[0].terminated).toBe(true)
    expect(workers).toHaveLength(1) // not tried again
  })

  it('the page’s own engine can’t take the work either: that tile is left without lines, and says it failed', async () => {
    const { client, map } = setup({ worker: 'none' })
    const handle = vi.spyOn(ContourEngine.prototype, 'handle').mockImplementation(() => {
      throw new RangeError('out of memory')
    })
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.give(...all)
    const bytes = await client.tile(req(TILE), never())
    handle.mockRestore()
    expect(bytes.byteLength).toBe(0)
    expect(client.outcome(req(TILE))).toBe('failed')
  })

  it('is stopped with the switch: waiting tiles are cancelled, the map’s terrain no longer heard, and nothing kept', async () => {
    const { client, map, workers } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.give(...all)
    await client.tile(req(TILE), never())
    map.view(...plan({ ...TILE, x: 700 }, 12).all)
    map.ask(...plan({ ...TILE, x: 700 }, 12).all)
    const waiting = client.tile(req({ ...TILE, x: 700 }), never())
    client.stop()
    await expect(waiting).rejects.toThrow(/cancelled/)
    expect(workers[0].terminated).toBe(true)
    expect(map.watcher).toBeNull()
    expect(client.idle).toBe(true)
  })

  it('a watcher from before a stop changes nothing for the next one: its asked, got and lost are not heard', async () => {
    const { client, map, reads } = setup()
    const old = map.watcher!
    client.stop()
    client.attach(map)
    const { all } = plan(TILE, 12)
    map.view(...all)
    old.asked({ z: 12, x: 646, y: 1400 }) // would hold the tile back as "coming"
    old.lost({ z: 12, x: 647, y: 1400 }) // would stop it being read
    old.got({ z: 12, x: 645, y: 1400 }, bufferOf(terrainFile('12/645/1400')))
    await client.tile(req(TILE), never())
    expect(client.outcome(req(TILE))).toBe('drawn')
    expect([...reads].sort()).toEqual([...all].sort())
  })

  it('stopped with work waiting for its "moment later": none of it runs after the stop', async () => {
    const { client, map, workers } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.ask(...all)
    void client.tile(req(TILE), never()).catch(() => {})
    map.arrive(...all) // planned a moment later…
    client.stop() // …but switched off first
    await tick(20)
    expect(workers).toHaveLength(0)
    expect(client.idle).toBe(true)
  })

  it('a cancel the worker won’t take is no error: the tile is still cancelled', async () => {
    const { client, map, workers } = setup()
    const { all } = plan(TILE, 12)
    map.view(...all)
    map.give(...all)
    const abort = new AbortController()
    const asked = client.tile(req(TILE), abort.signal)
    await until(() => workers.length === 1 && workers[0].posted.some((m) => m.type === 'tile'))
    workers[0].postMessage = () => {
      throw new DOMException('closed', 'InvalidStateError')
    }
    expect(() => abort.abort()).not.toThrow()
    await expect(asked).rejects.toThrow(/cancelled/)
  })

  it('a new client is idle and hears nothing until it is given a map', () => {
    const { client, map } = setup({ attach: false })
    expect(client.idle).toBe(true)
    expect(map.watcher).toBeNull()
    client.attach(map)
    expect(map.watcher).not.toBeNull()
    expect(client.idle).toBe(false)
  })
})

describe('the engine', () => {
  const OWN = TILE
  const dem = (key: string): ToEngine => ({ type: 'dem', key, png: bufferOf(terrainFile(key)) })
  const job = (id: number, tile: TileId): ToEngine => ({ type: 'tile', id, tile, zoom: 12, steps: contourSteps(tile.z, 'm')!, unit: 'm' })
  /** Zoom 14 tiles in the middle of a terrain tile read it alone. */
  const middle = (i = 1, j = 1): TileId => ({ z: 14, x: 4 * OWN.x + i, y: 4 * OWN.y + j })

  function engine() {
    const replies: FromEngine[] = []
    const turns: (() => void)[] = []
    const made = new ContourEngine((reply) => void replies.push(reply), (run) => void turns.push(run))
    /** Run turns until none wait. */
    const run = (most = Infinity) => {
      for (let n = 0; turns.length && n < most; n++) turns.shift()!()
    }
    return { engine: made, replies, turns, run }
  }

  it('makes one tile a turn, in the order asked, and never two turns at once', () => {
    const e = engine()
    e.engine.handle(dem(tileKey(OWN)))
    for (let id = 1; id <= 3; id++) e.engine.handle(job(id, middle(id === 3 ? 2 : 1, id)))
    expect(e.replies).toEqual([])
    expect(e.turns).toHaveLength(1)
    e.run(1)
    expect(e.replies.map((r) => r.id)).toEqual([1])
    e.run()
    expect(e.replies.map((r) => r.id)).toEqual([1, 2, 3])
    expect(e.turns).toHaveLength(0)
  })

  it('hears a cancel between tiles: that tile is never made', () => {
    const e = engine()
    e.engine.handle(dem(tileKey(OWN)))
    for (let id = 1; id <= 3; id++) e.engine.handle(job(id, middle(1, id)))
    e.run(1)
    e.engine.handle({ type: 'cancel', id: 2 })
    e.run()
    expect(e.replies.map((r) => r.id)).toEqual([1, 3])
  })

  it('answers with a buffer of exactly the tile’s size, its line and point counts, and the time it took', () => {
    const e = engine()
    e.engine.handle(dem(tileKey(OWN)))
    e.engine.handle(job(7, middle()))
    e.run()
    const made = direct(req(middle()), 12, [tileKey(OWN)])
    expect(e.replies[0]).toMatchObject({ type: 'tile', id: 7, part: false, edge: false, lines: made.lines, points: made.points })
    expect(new Uint8Array(e.replies[0].data!)).toEqual(made.data)
    expect(e.replies[0].data!.byteLength).toBe(made.data!.length)
    expect(e.replies[0].ms).toBeGreaterThanOrEqual(0)
  })

  it('has no tile without the terrain, with terrain it cannot read, or after being told to let it go', () => {
    const e = engine()
    e.engine.handle(job(1, middle()))
    e.run()
    e.engine.handle({ type: 'dem', key: tileKey(OWN), png: bufferOf(new TextEncoder().encode('not a picture at all, whatever it says')) })
    e.engine.handle(job(2, middle()))
    e.run()
    e.engine.handle(dem(tileKey(OWN)))
    expect(e.engine.held).toBe(1)
    e.engine.handle({ type: 'drop', keys: [tileKey(OWN)] })
    expect(e.engine.held).toBe(0)
    e.engine.handle(job(3, middle()))
    e.run()
    expect(e.replies.map((r) => [r.id, r.data])).toEqual([[1, null], [2, null], [3, null]])
  })
})
