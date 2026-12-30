/**
 * The page's side of contour lines (src/lib/contours/client.ts) and the
 * engine behind it (engine.ts): where there is terrain a tile of lines is
 * made and kept; where there is none the answer is an empty tile and "none",
 * never an error and never invented lines; what is held is bounded; a tile
 * nobody waits for stops; and a worker that can't start or falls over is
 * stood in for by the page. Terrain files are written by the test.
 */
import { describe, expect, it, vi } from 'vitest'
import { BUILT_KEEP, ContourClient, DEM_KEEP, demUrl, type ContourDeps, type WorkerLike } from '../src/lib/contours/client'
import { ContourEngine, type FromEngine, type ToEngine } from '../src/lib/contours/engine'
import { tileKey, type TileId } from '../src/lib/contours/grid'
import { terrariumHeights } from '../src/lib/contours/png'
import { buildContourTile } from '../src/lib/contours/tile'
import { MAP_STYLE } from '../src/map/basemap'
import { bufferOf, hills, pngOf, terrainPng } from './fixtures/terrain-png'

// ---- Made-up terrain files, one per terrain tile, written once ----

const files = new Map<string, Uint8Array>()
function terrainFile(tile: TileId): Uint8Array {
  const key = tileKey(tile)
  let file = files.get(key)
  if (!file) files.set(key, (file = terrainPng((px, py) => hills(tile, px, py))))
  return file
}
const flatFile = terrainPng(() => 437)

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

interface Setup {
  client: ContourClient
  /** Terrain tiles asked for, in order. */
  asked: string[]
  signals: Map<string, AbortSignal>
  workers: FakeWorker[]
  starts: () => number
  clock: { now: number }
  /** Let held downloads finish. */
  release: () => void
}

function setup(options: { missing?: string[]; failing?: string[]; worker?: 'fake' | 'none' | 'dead'; hold?: boolean; flat?: boolean } = {}): Setup {
  const asked: string[] = []
  const signals = new Map<string, AbortSignal>()
  const workers: FakeWorker[] = []
  const clock = { now: 1_000_000 }
  let started = 0
  let release = () => {}
  const held = options.hold ? new Promise<void>((resolve) => (release = resolve)) : null
  const deps: ContourDeps = {
    demBytes: async (tile, signal) => {
      const key = tileKey(tile)
      asked.push(key)
      signals.set(key, signal)
      if (held) await held
      if (signal.aborted) throw new DOMException('cancelled', 'AbortError')
      if (options.failing?.includes(key)) throw new Error('no answer')
      if (options.missing?.includes(key)) return null
      return bufferOf(options.flat ? flatFile : terrainFile(tile))
    },
    startWorker: () => {
      started++
      if (options.worker === 'none') return null
      const worker = new FakeWorker()
      worker.dead = options.worker === 'dead'
      workers.push(worker)
      return worker
    },
    now: () => clock.now,
  }
  return { client: new ContourClient(deps), asked, signals, workers, starts: () => started, clock, release }
}

const never = () => new AbortController().signal
const until = async (what: () => boolean) => {
  for (let i = 0; i < 400 && !what(); i++) await new Promise((r) => setTimeout(r, 1))
  expect(what()).toBe(true)
}

// Zoom 13 tile 1292/2800: the north-west quarter of terrain tile 12/646/1400. It reads that tile and its
// west, north and north-west neighbours.
const TILE: TileId = { z: 13, x: 1292, y: 2800 }
/** Zoom 14 tiles in the middle of a terrain tile read it alone. */
const middle = (demX: number, demY: number, i = 1, j = 1): TileId => ({ z: 14, x: 4 * demX + i, y: 4 * demY + j })

describe('a tile of lines', () => {
  for (const worker of ['fake', 'none'] as const) {
    it(`is made from terrain, ${worker === 'fake' ? 'in the worker' : 'on the page where no worker can start'}: the same bytes as making it directly`, async () => {
      const s = setup({ worker })
      const data = await s.client.tile(TILE, 'm', never())
      const direct = buildContourTile(TILE, 'm', (t) => terrariumHeights(terrainFile(t)))
      expect(data.byteLength).toBeGreaterThan(500)
      expect(new Uint8Array(data)).toEqual(direct.data)
      expect(s.client.outcome(TILE)).toBe('drawn')
      expect(new Set(s.asked)).toEqual(new Set(['12/646/1400', '12/645/1400', '12/646/1399', '12/645/1399']))
      expect(s.client.stats).toMatchObject({ made: 1, dems: 4, worker: worker === 'fake' })
      expect(s.starts()).toBe(1)
    })
  }

  it('in feet is a different tile from the same terrain', async () => {
    const s = setup()
    const metres = await s.client.tile(TILE, 'm', never())
    const feet = await s.client.tile(TILE, 'ft', never())
    expect(new Uint8Array(feet)).toEqual(buildContourTile(TILE, 'ft', (t) => terrariumHeights(terrainFile(t))).data)
    expect(new Uint8Array(feet)).not.toEqual(new Uint8Array(metres))
    // The terrain was downloaded once for both.
    expect(s.asked).toHaveLength(4)
  })

  it('reads the terrain from the address the map itself uses', () => {
    const template = (MAP_STYLE.sources.terrain as { tiles: string[] }).tiles[0]
    expect(demUrl({ z: 12, x: 646, y: 1400 })).toBe(template.replace('{z}', '12').replace('{x}', '646').replace('{y}', '1400'))
    expect(demUrl({ z: 12, x: 646, y: 1400 })).toMatch(/\/12\/646\/1400\.png$/)
  })
})

describe('no terrain', () => {
  it('an empty tile and "none": no lines, no error, and the worker is never started', async () => {
    const s = setup({ missing: ['12/646/1400', '12/645/1400', '12/646/1399', '12/645/1399'] })
    const data = await s.client.tile(TILE, 'm', never())
    expect(data.byteLength).toBe(0)
    expect(s.client.outcome(TILE)).toBe('none')
    expect(s.starts()).toBe(0)
    expect(s.client.stats.made).toBe(0)
  })

  it('a download that fails is no terrain, the same', async () => {
    const s = setup({ failing: ['12/646/1400'] })
    expect((await s.client.tile(TILE, 'm', never())).byteLength).toBe(0)
    expect(s.client.outcome(TILE)).toBe('none')
  })

  it('the tile’s own terrain missing with its neighbours there: still nothing, the neighbours are not drawn from', async () => {
    const s = setup({ missing: ['12/646/1400'] })
    expect((await s.client.tile(TILE, 'm', never())).byteLength).toBe(0)
    expect(s.client.outcome(TILE)).toBe('none')
    expect(s.workers.flatMap((w) => w.posted).filter((m) => m.type === 'tile')).toEqual([])
  })

  it('a file that is not a terrain tile (a sign-in page, a spoiled download): nothing', async () => {
    const page = new TextEncoder().encode('<!doctype html><title>Sign in</title>')
    const client = new ContourClient({ demBytes: async () => bufferOf(page), startWorker: () => null, now: () => 0 })
    expect((await client.tile(TILE, 'm', never())).byteLength).toBe(0)
    expect(client.outcome(TILE)).toBe('none')
    const small = pngOf({ width: 8, height: 8, colourType: 2, pixels: new Uint8Array(8 * 8 * 3) })
    const other = new ContourClient({ demBytes: async () => bufferOf(small), startWorker: () => null, now: () => 0 })
    expect((await other.tile(TILE, 'm', never())).byteLength).toBe(0)
    expect(other.outcome(TILE)).toBe('none')
  })

  it('a neighbour missing: the tile is drawn from its own terrain and marked "edge"', async () => {
    const s = setup({ missing: ['12/645/1400'] })
    expect((await s.client.tile(TILE, 'm', never())).byteLength).toBeGreaterThan(500)
    expect(s.client.outcome(TILE)).toBe('edge')
  })

  it('a failure is not remembered: asked again, the terrain is downloaded again', async () => {
    const s = setup({ missing: ['12/646/1400'] })
    await s.client.tile(TILE, 'm', never())
    const before = s.asked.filter((k) => k === '12/646/1400').length
    await s.client.tile(TILE, 'm', never())
    expect(s.asked.filter((k) => k === '12/646/1400').length).toBe(before + 1)
  })

  it('zoomed out past zoom 10: an empty tile, and no terrain is asked for', async () => {
    const s = setup()
    expect((await s.client.tile({ z: 9, x: 80, y: 175 }, 'm', never())).byteLength).toBe(0)
    expect(s.asked).toEqual([])
    expect(s.starts()).toBe(0)
    expect(s.client.idle).toBe(true)
  })
})

describe('what is kept', () => {
  it('a made tile is handed out again without downloading or making anything, a copy of its own each time', async () => {
    const s = setup()
    const first = await s.client.tile(TILE, 'm', never())
    const asked = s.asked.length
    const second = await s.client.tile(TILE, 'm', never())
    expect(s.asked.length).toBe(asked)
    expect(s.client.stats.made).toBe(1)
    expect(second).not.toBe(first)
    expect(new Uint8Array(second)).toEqual(new Uint8Array(first))
    // MapLibre empties what it is given on the way to its own worker: the kept one must not be that one.
    structuredClone(second, { transfer: [second] })
    expect(second.byteLength).toBe(0)
    expect((await s.client.tile(TILE, 'm', never())).byteLength).toBe(first.byteLength)
  })

  it('tiles of lines that share a terrain tile download it once', async () => {
    const s = setup()
    await Promise.all([middle(646, 1400, 1, 1), middle(646, 1400, 2, 1), middle(646, 1400, 1, 2), middle(646, 1400, 2, 2)].map((t) => s.client.tile(t, 'm', never())))
    expect(s.asked).toEqual(['12/646/1400'])
    expect(s.client.stats).toMatchObject({ made: 4, dems: 1 })
  })

  it(`the engine holds at most ${DEM_KEEP} terrain tiles open: the longest unused are let go`, async () => {
    const s = setup({ flat: true })
    for (let i = 0; i < DEM_KEEP + 8; i++) await s.client.tile(middle(600 + i, 1400), 'm', never())
    const worker = s.workers[0]
    expect(s.client.stats.dems).toBe(DEM_KEEP + 8)
    expect(worker.engine.held).toBe(DEM_KEEP)
    const dropped = worker.posted.flatMap((m) => (m.type === 'drop' ? m.keys : []))
    expect(dropped).toEqual(Array.from({ length: 8 }, (_, i) => `12/${600 + i}/1400`))
    // One let go of is downloaded again when it is next needed; one still held is not.
    const asked = s.asked.length
    await s.client.tile(middle(600 + DEM_KEEP + 7, 1400, 2, 2), 'm', never())
    expect(s.asked.length).toBe(asked)
    await s.client.tile(middle(600, 1400, 2, 2), 'm', never())
    expect(s.asked.length).toBe(asked + 1)
  })

  it(`the page keeps at most ${BUILT_KEEP} made tiles: the longest unused is made again when asked for`, async () => {
    const s = setup({ flat: true, worker: 'none' })
    // Zoom 15: the 36 tiles in the middle of a terrain tile read it alone. Three terrain tiles' worth.
    const tiles: TileId[] = []
    for (let d = 0; d < 3; d++) for (let j = 1; j <= 6; j++) for (let i = 1; i <= 6; i++) tiles.push({ z: 15, x: 8 * (700 + d) + i, y: 8 * 1400 + j })
    for (const tile of tiles.slice(0, BUILT_KEEP + 1)) await s.client.tile(tile, 'm', never())
    expect(s.client.stats.made).toBe(BUILT_KEEP + 1)
    await s.client.tile(tiles[BUILT_KEEP], 'm', never()) // the newest: kept
    expect(s.client.stats.made).toBe(BUILT_KEEP + 1)
    await s.client.tile(tiles[0], 'm', never()) // the oldest: let go, made again
    expect(s.client.stats.made).toBe(BUILT_KEEP + 2)
  })
})

describe('a tile nobody waits for', () => {
  it('cancelled while its terrain downloads: the download stops, and nothing is kept', async () => {
    const s = setup({ hold: true })
    const abort = new AbortController()
    const asking = s.client.tile(TILE, 'm', abort.signal)
    await until(() => s.asked.length === 4)
    abort.abort()
    await expect(asking).rejects.toMatchObject({ name: 'AbortError' })
    for (const signal of s.signals.values()) expect(signal.aborted).toBe(true)
    s.release()
    await new Promise((r) => setTimeout(r, 5))
    expect(s.starts()).toBe(0)
    expect(s.client.idle).toBe(true)
    expect(s.client.outcome(TILE)).toBeUndefined()
  })

  it('but a terrain tile another tile still waits for keeps downloading', async () => {
    const s = setup({ hold: true })
    const abort = new AbortController()
    const gone = s.client.tile(middle(646, 1400, 1, 1), 'm', abort.signal)
    const stays = s.client.tile(middle(646, 1400, 2, 2), 'm', never())
    await until(() => s.asked.length === 1)
    abort.abort()
    await expect(gone).rejects.toMatchObject({ name: 'AbortError' })
    expect(s.signals.get('12/646/1400')!.aborted).toBe(false)
    s.release()
    expect((await stays).byteLength).toBeGreaterThan(0)
    expect(s.asked).toEqual(['12/646/1400'])
  })

  it('cancelled while it is being made: the engine is told, and makes the next one instead', async () => {
    const s = setup({ worker: 'dead' })
    const abort = new AbortController()
    const asking = s.client.tile(TILE, 'm', abort.signal)
    await until(() => !!s.workers[0]?.posted.some((m) => m.type === 'tile'))
    const job = s.workers[0].posted.find((m) => m.type === 'tile') as Extract<ToEngine, { type: 'tile' }>
    abort.abort()
    await expect(asking).rejects.toMatchObject({ name: 'AbortError' })
    expect(s.workers[0].posted).toContainEqual({ type: 'cancel', id: job.id })
  })

  it('already cancelled when asked: nothing starts', async () => {
    const s = setup()
    const abort = new AbortController()
    abort.abort()
    await expect(s.client.tile(TILE, 'm', abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(s.asked).toEqual([])
  })
})

describe('the worker', () => {
  it('falls over with a tile in hand: the page makes it instead, and no worker is tried again', async () => {
    const s = setup({ worker: 'dead' })
    const asking = s.client.tile(TILE, 'm', never())
    await until(() => !!s.workers[0]?.posted.some((m) => m.type === 'tile'))
    s.workers[0].onerror!(new Error('the script did not load'))
    const data = await asking
    expect(new Uint8Array(data)).toEqual(buildContourTile(TILE, 'm', (t) => terrariumHeights(terrainFile(t))).data)
    expect(s.client.outcome(TILE)).toBe('drawn')
    expect(s.workers[0].terminated).toBe(true)
    expect(s.client.stats.worker).toBe(false)
    // The terrain it held went with it: downloaded again for the page's engine.
    expect(s.asked.filter((k) => k === '12/646/1400')).toHaveLength(2)
    await s.client.tile(middle(700, 1400), 'm', never())
    expect(s.starts()).toBe(1)
  })

  it('is stopped with the switch: waiting tiles are cancelled and nothing is kept', async () => {
    const s = setup({ worker: 'dead' })
    const asking = s.client.tile(TILE, 'm', never())
    await until(() => !!s.workers[0]?.posted.some((m) => m.type === 'tile'))
    expect(s.client.idle).toBe(false)
    s.client.stop()
    await expect(asking).rejects.toMatchObject({ name: 'AbortError' })
    expect(s.workers[0].terminated).toBe(true)
    expect(s.client.idle).toBe(true)
  })

  it('after a stop, the next tile starts a new one from nothing', async () => {
    const s = setup()
    await s.client.tile(TILE, 'm', never())
    s.client.stop()
    expect(s.client.idle).toBe(true)
    expect(s.client.outcome(TILE)).toBeUndefined()
    expect((await s.client.tile(TILE, 'm', never())).byteLength).toBeGreaterThan(500)
    expect(s.starts()).toBe(2)
    expect(s.workers[0].terminated).toBe(true)
    expect(s.workers[1].terminated).toBe(false)
  })

  it('a new client is idle: nothing runs or is kept until a tile is asked for', () => {
    const s = setup()
    expect(s.client.idle).toBe(true)
    expect(s.starts()).toBe(0)
  })
})

describe('trying again', () => {
  it('takeMissing hands back the tiles that came out without terrain, and forgets them', async () => {
    const s = setup({ missing: ['12/700/1400', '12/645/1400'] })
    const none = middle(700, 1400)
    const drawn = middle(646, 1400)
    await s.client.tile(none, 'm', never())
    await s.client.tile(TILE, 'm', never()) // its west neighbour 12/645/1400 is missing: "edge"
    await s.client.tile(drawn, 'm', never())
    expect([s.client.outcome(none), s.client.outcome(TILE), s.client.outcome(drawn)]).toEqual(['none', 'edge', 'drawn'])

    const heard = vi.fn()
    s.client.subscribe(heard)
    expect(s.client.takeMissing().map(tileKey).sort()).toEqual([tileKey(TILE), tileKey(none)].sort())
    expect(heard).toHaveBeenCalledTimes(1)
    expect([s.client.outcome(none), s.client.outcome(TILE), s.client.outcome(drawn)]).toEqual([undefined, undefined, 'drawn'])
    expect(s.client.takeMissing()).toEqual([])
    // The "edge" tile's kept bytes went too: asked for again, it is made again.
    const made = s.client.stats.made
    await s.client.tile(TILE, 'm', never())
    expect(s.client.stats.made).toBe(made + 1)
  })

  it('only those old enough, when asked that way', async () => {
    const s = setup({ missing: ['12/700/1400'] })
    await s.client.tile(middle(700, 1400), 'm', never())
    s.clock.now += 5_000
    expect(s.client.takeMissing(15_000)).toEqual([])
    s.clock.now += 10_000
    expect(s.client.takeMissing(15_000)).toHaveLength(1)
  })

  it('tells whoever listens as each outcome is known, until they stop listening', async () => {
    const s = setup()
    const heard = vi.fn()
    const stop = s.client.subscribe(heard)
    await s.client.tile(middle(646, 1400), 'm', never())
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
    await s.client.tile(middle(646, 1400, 2, 2), 'm', never())
    expect(heard).toHaveBeenCalledTimes(1)
  })
})

describe('the engine', () => {
  const dem = (tile: TileId, file = terrainFile(tile)): ToEngine => ({ type: 'dem', key: tileKey(tile), png: bufferOf(file) })
  const OWN = { z: 12, x: 646, y: 1400 }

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
    e.engine.handle(dem(OWN))
    for (let id = 1; id <= 3; id++) e.engine.handle({ type: 'tile', id, tile: middle(646, 1400, id === 3 ? 2 : 1, id), unit: 'm' })
    expect(e.replies).toEqual([])
    expect(e.turns).toHaveLength(1)
    e.run(1)
    expect(e.replies.map((r) => r.id)).toEqual([1])
    expect(e.turns).toHaveLength(1)
    e.run()
    expect(e.replies.map((r) => r.id)).toEqual([1, 2, 3])
    expect(e.turns).toHaveLength(0)
  })

  it('hears a cancel between tiles: that tile is never made', () => {
    const e = engine()
    e.engine.handle(dem(OWN))
    for (let id = 1; id <= 3; id++) e.engine.handle({ type: 'tile', id, tile: middle(646, 1400, 1, id), unit: 'm' })
    e.run(1)
    e.engine.handle({ type: 'cancel', id: 2 })
    e.run()
    expect(e.replies.map((r) => r.id)).toEqual([1, 3])
  })

  it('answers with a buffer of exactly the tile’s size, its line and point counts, and the time it took', () => {
    const e = engine()
    e.engine.handle(dem(OWN))
    e.engine.handle({ type: 'tile', id: 7, tile: middle(646, 1400), unit: 'm' })
    e.run()
    const direct = buildContourTile(middle(646, 1400), 'm', (t) => (tileKey(t) === '12/646/1400' ? terrariumHeights(terrainFile(t)) : null))
    expect(e.replies).toHaveLength(1)
    expect(e.replies[0]).toMatchObject({ type: 'tile', id: 7, clamped: false, lines: direct.lines, points: direct.points })
    expect(new Uint8Array(e.replies[0].data!)).toEqual(direct.data)
    expect(e.replies[0].data!.byteLength).toBe(direct.data!.length)
    expect(e.replies[0].ms).toBeGreaterThanOrEqual(0)
  })

  it('has no tile without the terrain, with terrain it cannot read, or after being told to let it go', () => {
    const e = engine()
    e.engine.handle({ type: 'tile', id: 1, tile: middle(646, 1400), unit: 'm' })
    e.run()
    e.engine.handle({ type: 'dem', key: '12/646/1400', png: bufferOf(new TextEncoder().encode('not a picture at all, whatever it says')) })
    e.engine.handle({ type: 'tile', id: 2, tile: middle(646, 1400), unit: 'm' })
    e.run()
    e.engine.handle(dem(OWN))
    expect(e.engine.held).toBe(1)
    e.engine.handle({ type: 'drop', keys: ['12/646/1400'] })
    expect(e.engine.held).toBe(0)
    e.engine.handle({ type: 'tile', id: 3, tile: middle(646, 1400), unit: 'm' })
    e.run()
    expect(e.replies.map((r) => [r.id, r.data])).toEqual([[1, null], [2, null], [3, null]])
  })
})
