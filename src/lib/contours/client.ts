import type { RasterDEMSourceSpecification } from 'maplibre-gl'
import { MAP_STYLE } from '../../map/basemap'
import { watchMapTerrain, type MapTerrainWatcher } from '../map-terrain'
import { fetchWithin } from '../net'
import { packTileForUrl } from '../packs/protocol'
import { ContourEngine, type FromEngine, type ToEngine } from './engine'
import { demPlan, demZooms, tileKey, type DemPlan, type TileId } from './grid'
import type { ContourSteps, HeightUnit } from './steps'

/**
 * The page's side of contour lines: it takes the terrain tiles the map
 * itself loads, hands them to the worker that makes the lines, and keeps
 * what comes back.
 *
 * The terrain is the map's own (src/lib/map-terrain.ts): every terrain tile
 * MapLibre loads for hill shading or 3D passes through the app's protocols,
 * from a saved area, the network, or (on the website, with no signal) the
 * service worker's copy, and a copy is kept here while the switch is on. A
 * tile of lines waits for the terrain the map is loading for its place and is
 * made from the zoom the map chose (grid.ts lists the ones it can use). So
 * the lines draw wherever the map has terrain, with signal or without, and
 * the layer adds no terrain tile to what the map asks for. The one read of its
 * own: terrain the map already held when the switch was turned on (or that
 * was let go of here) is read again from where the map got it, and only for
 * the tiles the map is using for its view.
 *
 * Where the map has no terrain for a place, its tile of lines is empty and
 * says so (the Layers row). When terrain for it arrives later (signal back,
 * the base map's own retry), the map is asked for that tile of lines again.
 *
 * Opening the PNG and tracing the lines is work, and goes to the worker;
 * where one can't start, or falls over, the same code runs here, one tile per
 * turn. The page keeps its own copy of every terrain tile it hands over, so
 * a worker that falls over takes nothing with it.
 *
 * Bounded: TERRAIN_KEEP terrain PNGs kept here (and no more than
 * TERRAIN_KEEP_BYTES), DEM_KEEP opened in the engine (0.26 MB each),
 * BUILT_KEEP made tiles (a few kB each).
 */

/** What became of a tile of lines the map asked for. */
export type ContourOutcome =
  /** Made from terrain. */
  | 'drawn'
  /** Made, but a neighbouring terrain tile was missing: lines right at its edge may sit a little off. */
  | 'edge'
  /** Made, but the map has no terrain for part of it in view: no lines there. */
  | 'part'
  /** No terrain for it (no signal and none saved): nothing drawn. */
  | 'none'
  /** The terrain was there but the tile couldn't be made (a phone short of memory, say): nothing drawn. */
  | 'failed'

/** A tile of lines, as the map asks for it. */
export interface ContourRequest {
  tile: TileId
  unit: HeightUnit
  steps: ContourSteps
}

export const requestKey = (r: ContourRequest) => `${r.unit}/${r.steps.every}/${r.steps.heavy}/${tileKey(r.tile)}`

/** Terrain tiles opened in the engine at once (a tile of lines reads at most 36, with its neighbours). */
export const DEM_KEEP = 40
/** Made tiles kept on the page. */
export const BUILT_KEEP = 192
/** The map's terrain PNGs kept on the page: more than MapLibre itself keeps for a phone's screen. */
export const TERRAIN_KEEP = 128
export const TERRAIN_KEEP_BYTES = 16 * 1024 * 1024
/** Outcomes remembered, for the Layers row and for trying again. */
const OUTCOMES_KEEP = 800
/** A tile of lines waits no longer than this for the map's terrain (the app's own limit for a tile is 8 s). */
export const WAIT_MAX_MS = 12_000
/** While a tile waits, the map is looked at this often to see whether it has stopped loading terrain. */
export const LOOK_EVERY_MS = 200
/** Terrain that couldn't be read again isn't tried again for this long. */
const READ_AGAIN_AFTER_MS = 15_000

/** The worker, as far as this file uses it. */
export interface WorkerLike {
  postMessage(message: ToEngine, transfer: Transferable[]): void
  terminate(): void
  onmessage: ((e: { data: FromEngine }) => void) | null
  onerror: ((e: unknown) => void) | null
}

/** What the client needs of the map it draws on (src/map/contour-layers.ts). */
export interface ContourMapLink {
  /** Has the map stopped loading terrain for its view? */
  terrainSettled(): boolean
  /** The terrain tiles ("z/x/y") the map uses for its view. */
  terrainInView(): Set<string>
  /** Ask the map for these tiles of lines again. */
  refresh(tiles: TileId[]): void
}

export interface ContourDeps {
  /** Read again a terrain tile the map holds: a saved area first, then the address the map fetched it from. */
  readTerrain: (tile: TileId, signal: AbortSignal) => Promise<ArrayBuffer | null>
  /** Start the worker, or null where one can't start. */
  startWorker: () => WorkerLike | null
  /** Hear the terrain the map loads (src/lib/map-terrain.ts). */
  watchTerrain: (watcher: MapTerrainWatcher) => () => void
  /** Run something later; the function returned stops it. */
  later: (run: () => void, ms: number) => () => void
  now: () => number
}

const template = (MAP_STYLE.sources.terrain as RasterDEMSourceSpecification).tiles![0]

/** The terrain tile's address: the style's own (src/map/basemap.ts). */
export const demUrl = (t: TileId) => template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y))

/**
 * A terrain tile the map holds, read again from where the map got it: a saved
 * area first (the crew app has no service worker), then its own address,
 * where the website's service worker, or the browser's cache, answers with
 * the copy it kept. `from` is for the tests.
 */
export async function readTerrainAgain(
  tile: TileId,
  signal: AbortSignal,
  from: { saved?: (url: string) => Promise<ArrayBuffer | null>; fetch?: typeof fetch } = {},
): Promise<ArrayBuffer | null> {
  const url = demUrl(tile)
  const packed = await (from.saved ?? packTileForUrl)(url).catch(() => null)
  if (packed) return packed
  const res = await fetchWithin(url, { signal }, from.fetch ? { fetch: from.fetch } : undefined)
  return res.ok ? res.arrayBuffer() : null
}

function startWorker(): WorkerLike | null {
  if (typeof Worker === 'undefined') return null
  try {
    return new Worker(new URL('./contour-worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike
  } catch {
    return null
  }
}

const defaultDeps = (): ContourDeps => ({
  readTerrain: (tile, signal) => readTerrainAgain(tile, signal),
  startWorker,
  watchTerrain: watchMapTerrain,
  later: (run, ms) => {
    const id = setTimeout(run, ms)
    return () => clearTimeout(id)
  },
  now: () => Date.now(),
})

const cancelled = () => new DOMException('The request was cancelled', 'AbortError')

interface Job {
  req: ContourRequest
  key: string
  since: number
  stage: 'waiting' | 'making'
  plan: DemPlan | null
  /** Terrain kept for this job until it is made. */
  pinned: string[]
  id: number
  resolve: (data: ArrayBuffer) => void
  reject: (why: unknown) => void
}

interface Port {
  post(message: ToEngine, transfer: Transferable[]): void
  stop(): void
  /** A worker (false: the page's own engine). */
  worker: boolean
}

interface Outcome {
  tile: TileId
  outcome: ContourOutcome
  /** Terrain tiles it lacked: when one arrives, the map is asked for this tile again. */
  missing: Set<string>
}

export interface ContourStats {
  /** Tiles of lines made, and the time the engine spent on them (opening terrain included). */
  made: number
  engineMs: number
  /** Terrain tiles handed to the engine. */
  dems: number
  /** Terrain tiles read again (held by the map before the switch was on, or let go of here). */
  reads: number
  /** Running in a worker (false: on the page). */
  worker: boolean
}

export class ContourClient {
  private deps: ContourDeps
  private link: ContourMapLink | null = null
  private unwatch: (() => void) | null = null
  /** The watcher the map's terrain is heard through: one from before a stop is no longer listened to. */
  private watcher: MapTerrainWatcher | null = null
  /** Terrain that came, to be dealt with a moment later, outside the map's own tile request. */
  private cameSoon = new Set<string>()
  private stopSoon: (() => void) | null = null
  private port: Port | null = null
  private workerBroken = false
  private nextId = 1
  /** The map's terrain PNGs, oldest first. */
  private terrain = new Map<string, ArrayBuffer>()
  private terrainBytes = 0
  private pins = new Map<string, number>()
  /** The map's terrain requests under way. */
  private asking = new Map<string, number>()
  private reading = new Map<string, AbortController>()
  private readFailed = new Map<string, number>()
  /** Terrain whose last request by the map failed (or was let go of): the map doesn't hold it, so it is never read here. */
  private mapLost = new Map<string, number>()
  /** Terrain tiles the engine holds, oldest first. */
  private engineHeld = new Map<string, true>()
  private jobs = new Set<Job>()
  private making = new Map<number, Job>()
  private built = new Map<string, ArrayBuffer>()
  private outcomes = new Map<string, Outcome>()
  private listeners = new Set<() => void>()
  private stopLooking: (() => void) | null = null
  private toRefresh = new Map<string, TileId>()
  private stopRefresh: (() => void) | null = null
  private stopLookAgain: (() => void) | null = null
  readonly stats: ContourStats = { made: 0, engineMs: 0, dems: 0, reads: 0, worker: false }

  constructor(deps: Partial<ContourDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps }
  }

  /**
   * Draw on this map: from now on, hear the terrain it loads. What is heard
   * is only noted in the map's own tile request; tiles are planned and made a
   * moment later, so nothing done here for the lines can hold up or fail the
   * map's tile (src/lib/map-terrain.ts catches what is thrown all the same).
   */
  attach(link: ContourMapLink): void {
    this.link = link
    if (this.unwatch) return
    const watcher: MapTerrainWatcher = {
      asked: (t) => {
        if (this.watcher === watcher) this.asking.set(tileKey(t), (this.asking.get(tileKey(t)) ?? 0) + 1)
      },
      got: (t, png) => {
        if (this.watcher !== watcher) return // switched off while it loaded: not kept
        const key = tileKey(t)
        this.settle(key)
        this.mapLost.delete(key)
        this.hold(key, png)
        this.soon(key)
      },
      lost: (t) => {
        if (this.watcher !== watcher) return
        // The map doesn't hold it: never read here (that would be a request the map didn't make).
        const key = tileKey(t)
        this.settle(key)
        this.mapLost.set(key, this.deps.now())
        if (this.mapLost.size > 1024) this.mapLost.delete(this.mapLost.keys().next().value!)
        this.soon(null)
      },
    }
    this.watcher = watcher
    const off = this.deps.watchTerrain(watcher)
    this.unwatch = () => {
      off()
      if (this.watcher === watcher) this.watcher = null
    }
  }

  /** Terrain came (or didn't): go on with the tiles a moment later, all together. */
  private soon(key: string | null): void {
    if (key) this.cameSoon.add(key)
    if (this.stopSoon) return
    this.stopSoon = this.deps.later(() => {
      this.stopSoon = null
      const came = [...this.cameSoon]
      this.cameSoon.clear()
      for (const k of came) this.retryFor(k)
      this.reconsider()
    }, 0)
  }

  /**
   * A tile of lines for the map: its bytes, empty when there is nothing to
   * draw (flat ground, or no terrain for it). Rejects only when cancelled.
   */
  tile(req: ContourRequest, signal: AbortSignal): Promise<ArrayBuffer> {
    const key = requestKey(req)
    const have = this.built.get(key)
    if (have) {
      this.built.delete(key)
      this.built.set(key, have) // newest last
      // A copy each time: MapLibre hands the bytes to its own worker and the original is emptied on the way.
      return Promise.resolve(have.slice(0))
    }
    if (signal.aborted) return Promise.reject(cancelled())
    return new Promise((resolve, reject) => {
      const onAbort = () => this.drop(job, cancelled())
      const job: Job = {
        req,
        key,
        since: this.deps.now(),
        stage: 'waiting',
        plan: null,
        pinned: [],
        id: 0,
        resolve: (data) => {
          signal.removeEventListener('abort', onAbort)
          resolve(data)
        },
        reject: (why) => {
          signal.removeEventListener('abort', onAbort)
          reject(why)
        },
      }
      signal.addEventListener('abort', onAbort, { once: true })
      this.jobs.add(job)
      this.consider(job)
      this.look()
    })
  }

  /** What became of a tile the map asked for, if it has been asked for lately. */
  outcome(req: ContourRequest): ContourOutcome | undefined {
    return this.outcomes.get(requestKey(req))?.outcome
  }

  /** Hear when a tile's outcome is known. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** Switched off: stop hearing the map's terrain, stop the worker, and let go of everything. Tiles waiting are cancelled. */
  stop(): void {
    this.unwatch?.()
    this.unwatch = null
    this.watcher = null
    this.stopSoon?.()
    this.stopSoon = null
    this.cameSoon.clear()
    this.link = null
    this.port?.stop()
    this.port = null
    for (const job of [...this.jobs]) this.drop(job, cancelled())
    for (const read of this.reading.values()) read.abort()
    this.reading.clear()
    this.stopLooking?.()
    this.stopLooking = null
    this.stopRefresh?.()
    this.stopRefresh = null
    this.stopLookAgain?.()
    this.stopLookAgain = null
    this.toRefresh.clear()
    this.terrain.clear()
    this.terrainBytes = 0
    this.pins.clear()
    this.asking.clear()
    this.readFailed.clear()
    this.mapLost.clear()
    this.engineHeld.clear()
    this.built.clear()
    this.outcomes.clear()
    this.tell()
  }

  /** Is anything running, kept or listened to (tests: nothing is, while the switch is off)? */
  get idle(): boolean {
    return !this.port && !this.unwatch && !this.jobs.size && !this.terrain.size && !this.built.size && !this.reading.size
  }

  /** How many terrain tiles are kept here, and their bytes (tests). */
  get terrainHeld(): number {
    return this.terrain.size
  }

  get terrainBytesHeld(): number {
    return this.terrainBytes
  }

  /** How many failed terrain reads are remembered (tests). */
  get failedHeld(): number {
    return this.readFailed.size
  }

  // ---- Choosing the terrain ----

  private state(key: string): 'held' | 'coming' | 'none' {
    if (this.terrain.has(key)) return 'held'
    return (this.asking.get(key) ?? 0) > 0 || this.reading.has(key) ? 'coming' : 'none'
  }

  /**
   * Make the tile now, wait, or read again what the map holds.
   *
   * The terrain the map uses for its view decides: the deepest zoom of it
   * under this tile (grid.ts demZooms lists the zooms a tile can be read
   * from). The tile is made as soon as every one of those terrain tiles in
   * view is here, its neighbours in view included, so lines join; it waits
   * while any is on its way, or while the map is still loading terrain, but
   * no longer than WAIT_MAX_MS. Then, or once the map has stopped, what the
   * map holds for its view and isn't kept here is read again, and the tile
   * waits for those reads before it is made from what there is: it is never
   * given up on while the map holds terrain for it that hasn't been read. A
   * tile with none of the map's terrain in view (a tilted view's edge) is
   * made from any terrain here for it. With none at all, it is empty, and
   * says so; lookAgain() and terrain arriving bring it back.
   */
  private consider(job: Job, view = this.mapNow()): void {
    if (job.stage !== 'waiting' || !this.jobs.has(job)) return
    const tile = job.req.tile
    const plans = demZooms(tile).map((zoom) => demPlan(tile, zoom))
    const { inView, settled } = view
    const waited = this.deps.now() - job.since >= WAIT_MAX_MS
    const held = (key: string) => this.terrain.has(key)
    const current = plans.filter((p) => p.cover.some((t) => inView.has(tileKey(t)))).sort((a, b) => b.zoom - a.zoom)[0]
    if (current) {
      const wanted = [...current.cover, ...current.margin].map(tileKey).filter((k) => inView.has(k))
      if (wanted.every(held)) return this.make(job, current)
      const mapComing = (k: string) => (this.asking.get(k) ?? 0) > 0
      if (!waited && (!settled || wanted.some(mapComing))) return
      // The map has stopped loading terrain, or the tile has waited long enough: what the map holds for its
      // view and isn't here is read again (after the wait, even what the map is still asking for: before
      // it, a tile still asked for has returned above), and waited for. Those reads end within the app's
      // time limit for a tile.
      const toRead = wanted.filter((k) => this.readable(k))
      if (toRead.length) {
        for (const key of toRead) this.read(key)
        return
      }
      if (wanted.some((k) => this.reading.has(k))) return
      if (current.cover.some((t) => held(tileKey(t)))) return this.make(job, current)
    } else if (!waited && (!settled || plans.some((p) => p.cover.some((t) => this.state(tileKey(t)) === 'coming')))) return
    // None of the map's terrain for its view here: any terrain kept for this place, whole first.
    const whole = plans.find((p) => p.cover.every((t) => held(tileKey(t))))
    const some = whole ?? plans.find((p) => p.cover.some((t) => held(tileKey(t))))
    if (some) return this.make(job, some)
    this.finish(job, null, 'none', new Set(plans.flatMap((p) => p.cover.map(tileKey))))
  }

  /** The map's terrain for its view, and whether it has stopped loading: asked once for all the tiles looked at together. */
  private mapNow(): { inView: Set<string>; settled: boolean } {
    return { inView: this.link?.terrainInView() ?? new Set<string>(), settled: this.link?.terrainSettled() ?? true }
  }

  /** Terrain to read here: not kept, not being read, not one the map failed to get, and not a read that failed lately. */
  private readable(key: string): boolean {
    return !this.terrain.has(key) && !this.reading.has(key) && !this.mapLost.has(key) && !this.failedLately(key)
  }

  /**
   * The map has come to rest: tiles of lines made without some terrain the
   * map holds for its view (it was let go of here, or a read of it failed a
   * while ago) have it read; when it comes, the map is asked for those tiles
   * again. So a tile finished as "none" or "part" comes back on its own,
   * without the switch being turned off and on.
   *
   * Never a request the map is making, or about to make: the look is made a
   * moment later (LOOK_EVERY_MS, replacing one already waiting), once the
   * map has stopped loading terrain (WAIT_MAX_MS at most), and passes over
   * terrain the map is asking for. New ground at the screen's edge, which
   * the map loads as it comes to rest, is the map's to load, not the lines'.
   */
  lookAgain(): void {
    this.stopLookAgain?.()
    const since = this.deps.now()
    const look = () => {
      this.stopLookAgain = null
      if (!this.link) return
      if (!this.link.terrainSettled() && this.deps.now() - since < WAIT_MAX_MS) {
        this.stopLookAgain = this.deps.later(look, LOOK_EVERY_MS)
        return
      }
      const inView = this.link.terrainInView()
      const toRead = new Set<string>()
      for (const o of this.outcomes.values()) {
        for (const k of o.missing) if (inView.has(k) && this.readable(k) && !(this.asking.get(k) ?? 0)) toRead.add(k)
      }
      for (const key of toRead) this.read(key)
    }
    this.stopLookAgain = this.deps.later(look, LOOK_EVERY_MS)
  }

  private reconsider(): void {
    const waiting = [...this.jobs].filter((j) => j.stage === 'waiting')
    if (!waiting.length) return
    const view = this.mapNow()
    for (const job of waiting) this.consider(job, view)
  }

  /** While tiles wait, look at the map now and then: it may have stopped loading terrain. */
  private look(): void {
    if (this.stopLooking || ![...this.jobs].some((j) => j.stage === 'waiting')) return
    this.stopLooking = this.deps.later(() => {
      this.stopLooking = null
      this.reconsider()
      this.look()
    }, LOOK_EVERY_MS)
  }

  // ---- The map's terrain ----

  private settle(key: string): void {
    const n = (this.asking.get(key) ?? 0) - 1
    if (n > 0) this.asking.set(key, n)
    else this.asking.delete(key)
  }

  private hold(key: string, png: ArrayBuffer): void {
    const had = this.terrain.get(key)
    if (had) {
      this.terrain.delete(key)
      this.terrainBytes -= had.byteLength
    }
    this.terrain.set(key, png)
    this.terrainBytes += png.byteLength
    for (const [k, bytes] of this.terrain) {
      if (this.terrain.size <= TERRAIN_KEEP && this.terrainBytes <= TERRAIN_KEEP_BYTES) break
      if (this.pins.has(k) || k === key) continue
      this.terrain.delete(k)
      this.terrainBytes -= bytes.byteLength
    }
  }

  /** Not read again for a while; what failed long ago is forgotten, so the list stays short. */
  private noteFailed(key: string): void {
    const now = this.deps.now()
    this.readFailed.set(key, now)
    if (this.readFailed.size <= 512) return
    for (const [k, at] of this.readFailed) if (Math.abs(now - at) >= READ_AGAIN_AFTER_MS) this.readFailed.delete(k)
  }

  private failedLately(key: string): boolean {
    const at = this.readFailed.get(key)
    return at !== undefined && Math.abs(this.deps.now() - at) < READ_AGAIN_AFTER_MS
  }

  private read(key: string): void {
    if (this.reading.has(key)) return
    const [z, x, y] = key.split('/').map(Number)
    const abort = new AbortController()
    this.reading.set(key, abort)
    this.stats.reads++
    const done = (png: ArrayBuffer | null) => {
      if (this.reading.get(key) !== abort) return // switched off meanwhile
      this.reading.delete(key)
      if (png && png.byteLength) {
        this.readFailed.delete(key)
        this.hold(key, png)
        this.soon(key)
      } else {
        this.noteFailed(key)
        this.soon(null)
      }
    }
    void Promise.resolve()
      .then(() => this.deps.readTerrain({ z, x, y }, abort.signal))
      .then(done, () => done(null))
  }

  /** Terrain came: tiles made without it are asked for again. */
  private retryFor(key: string): void {
    for (const [k, o] of this.outcomes) {
      if (!o.missing.has(key)) continue
      this.outcomes.delete(k)
      this.built.delete(k)
      this.toRefresh.set(tileKey(o.tile), o.tile)
    }
    if (this.toRefresh.size && !this.stopRefresh) {
      // Together, a moment later: terrain comes in bursts.
      this.stopRefresh = this.deps.later(() => {
        this.stopRefresh = null
        const tiles = [...this.toRefresh.values()]
        this.toRefresh.clear()
        this.link?.refresh(tiles)
      }, 50)
    }
  }

  // ---- Making ----

  private make(job: Job, plan: DemPlan): void {
    job.stage = 'making'
    job.plan = plan
    const keys = [...plan.cover, ...plan.margin].map(tileKey).filter((k) => this.terrain.has(k))
    for (const k of keys) this.pins.set(k, (this.pins.get(k) ?? 0) + 1)
    job.pinned = keys
    job.id = this.nextId++
    this.making.set(job.id, job)
    try {
      for (const k of keys) this.toEngine(k)
      this.send({ type: 'tile', id: job.id, tile: job.req.tile, zoom: plan.zoom, steps: job.req.steps, unit: job.req.unit }, [])
      this.trimEngine()
    } catch {
      // A message that couldn't be sent: a worker that won't take it is stood in for by the page; if the
      // page's own engine can't either, this tile is left without lines, and says so.
      this.engineFailed(job)
    }
  }

  /** The engine couldn't be given work. A worker: carry on on the page. The page itself: this tile fails. */
  private engineFailed(job: Job): void {
    if (this.port?.worker) {
      this.workerFailed(this.port)
      return
    }
    this.making.delete(job.id)
    this.unpin(job)
    const plan = job.plan!
    this.finish(job, null, 'failed', new Set(plan.cover.map(tileKey)))
  }

  /** The worker didn't start, fell over, or won't take a message: every tile it had is made by the page's own engine. */
  private workerFailed(port: Port): void {
    if (this.port !== port) return
    port.stop()
    this.workerBroken = true
    this.port = null
    this.engineHeld.clear()
    const again = [...this.making.values()]
    this.making.clear()
    for (const job of again) {
      this.unpin(job)
      job.stage = 'waiting'
      job.plan = null
    }
    // The terrain is still kept here: planned and made again a moment later, on the page.
    this.soon(null)
  }

  private toEngine(key: string): void {
    if (this.engineHeld.has(key)) {
      this.engineHeld.delete(key)
      this.engineHeld.set(key, true) // newest last
      return
    }
    // Copied, not handed over: the page keeps its own, for another engine if this one stops.
    this.send({ type: 'dem', key, png: this.terrain.get(key)! }, [])
    this.engineHeld.set(key, true)
    this.stats.dems++
  }

  /** Keep at most DEM_KEEP terrain tiles open in the engine: the longest unused go first, never one in use. */
  private trimEngine(): void {
    if (this.engineHeld.size <= DEM_KEEP) return
    const inUse = new Set([...this.making.values()].flatMap((j) => j.pinned))
    const drop: string[] = []
    for (const key of this.engineHeld.keys()) {
      if (this.engineHeld.size - drop.length <= DEM_KEEP) break
      if (!inUse.has(key)) drop.push(key)
    }
    for (const key of drop) this.engineHeld.delete(key)
    if (drop.length) this.quietly({ type: 'drop', keys: drop })
  }

  /** A message the engine can do without (a cancel, terrain to let go of): not sent if it can't be. */
  private quietly(message: ToEngine): void {
    try {
      this.port?.post(message, [])
    } catch {
      // A worker that won't take messages is stood in for when it is next given a tile.
    }
  }

  private unpin(job: Job): void {
    for (const k of job.pinned) {
      const n = (this.pins.get(k) ?? 0) - 1
      if (n > 0) this.pins.set(k, n)
      else this.pins.delete(k)
    }
    job.pinned = []
  }

  private heard(reply: FromEngine): void {
    const job = this.making.get(reply.id)
    if (!job) return // cancelled meanwhile
    this.making.delete(reply.id)
    this.stats.made++
    this.stats.engineMs += reply.ms
    const plan = job.plan!
    const missingCover = plan.cover.map(tileKey).filter((k) => !job.pinned.includes(k))
    const missingMargin = plan.margin.map(tileKey).filter((k) => !job.pinned.includes(k))
    this.unpin(job)
    this.trimEngine()
    // Something went wrong making it (a phone short of memory, say): its terrain was there, so not "none".
    if (reply.failed) return this.finish(job, null, 'failed', new Set(plan.cover.map(tileKey)))
    if (!reply.data) return this.finish(job, null, 'none', new Set(plan.cover.map(tileKey)))
    // Part of the tile with no terrain counts against the view only where the map wanted terrain for it.
    const inView = this.link?.terrainInView() ?? new Set<string>()
    const outcome: ContourOutcome = reply.part && (missingCover.some((k) => inView.has(k)) || !missingCover.length) ? 'part' : reply.edge ? 'edge' : 'drawn'
    this.finish(job, reply.data, outcome, new Set([...missingCover, ...missingMargin]))
  }

  private finish(job: Job, data: ArrayBuffer | null, outcome: ContourOutcome, missing: Set<string>): void {
    this.jobs.delete(job)
    const { key } = job
    this.outcomes.delete(key)
    this.outcomes.set(key, { tile: job.req.tile, outcome, missing })
    if (this.outcomes.size > OUTCOMES_KEEP) this.outcomes.delete(this.outcomes.keys().next().value!)
    if (data) {
      this.built.set(key, data)
      if (this.built.size > BUILT_KEEP) this.built.delete(this.built.keys().next().value!)
    }
    job.resolve(data ? data.slice(0) : new ArrayBuffer(0))
    this.tell()
  }

  private drop(job: Job, why: unknown): void {
    if (!this.jobs.delete(job)) return
    if (job.stage === 'making' && this.making.delete(job.id)) this.quietly({ type: 'cancel', id: job.id })
    this.unpin(job)
    job.reject(why)
  }

  // ---- The engine ----

  private send(message: ToEngine, transfer: Transferable[]): void {
    if (!this.port) this.port = this.open()
    this.port.post(message, transfer)
  }

  private open(): Port {
    const worker = this.workerBroken ? null : this.deps.startWorker()
    this.stats.worker = !!worker
    if (!worker) {
      // On the page: the same engine, a tile per turn of the page.
      let stopped = false
      const engine = new ContourEngine(
        (reply) => {
          if (!stopped) this.heard(reply)
        },
        (run) => setTimeout(run, 0),
      )
      return { post: (message) => engine.handle(message), stop: () => (stopped = true), worker: false }
    }
    const port: Port = { post: (message, transfer) => worker.postMessage(message, transfer), stop: () => worker.terminate(), worker: true }
    worker.onmessage = (e) => this.heard(e.data)
    // It didn't start, or fell over: carry on here on the page.
    worker.onerror = () => this.workerFailed(port)
    return port
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener()
  }
}

let shared: ContourClient | null = null

/** The page's one client. Made when first asked for: nothing exists until the switch is on. */
export function contourClient(): ContourClient {
  shared ??= new ContourClient()
  return shared
}

/** Has anything asked for the client yet (tests)? */
export const contourClientMade = () => shared !== null
