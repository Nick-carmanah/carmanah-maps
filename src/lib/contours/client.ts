import type { RasterDEMSourceSpecification } from 'maplibre-gl'
import { MAP_STYLE } from '../../map/basemap'
import { fetchWithin } from '../net'
import { packTileForUrl } from '../packs/protocol'
import { ContourEngine, type FromEngine, type ToEngine } from './engine'
import { demTilesFor, tileKey, type TileId } from './grid'
import { contourSteps, type HeightUnit } from './steps'

/**
 * The page's side of contour lines: it gets the terrain tiles, hands them to
 * the worker that makes the lines, and keeps what comes back.
 *
 * Terrain comes from where the rest of the app gets it (src/lib/elevation.ts
 * does the same for heights): a saved area on the phone first, then the
 * network within the app's time limit, where on the website the service
 * worker answers with saved tiles when there is no signal. Nothing new is
 * hosted, downloaded or kept for contour lines: with terrain saved for a
 * place they draw with no signal, and without it there are none.
 *
 * Getting a tile's bytes is waiting, not work, so it stays on the page (a
 * worker can't read the crew app's files). Opening the PNG and tracing the
 * lines is work, and goes to the worker; where one can't start, the same code
 * runs here, one tile per turn.
 *
 * Bounded: the worker holds at most DEM_KEEP terrain tiles open (0.26 MB
 * each), the page keeps at most BUILT_KEEP made tiles (a few kB each), and a
 * terrain tile nobody is waiting for any more stops downloading.
 */

/** What became of a tile of lines the map asked for. */
export type ContourOutcome =
  /** Made from terrain. */
  | 'drawn'
  /** Made, but a neighbouring terrain tile was missing: lines right at its edge may sit a little off. */
  | 'edge'
  /** No terrain for it (no signal and none saved): nothing drawn. */
  | 'none'

/** Terrain tiles the worker holds open at once. */
export const DEM_KEEP = 20
/** Made tiles kept on the page (MapLibre asks for the same tile again at each closer zoom). */
export const BUILT_KEEP = 96
/** Outcomes remembered, for the Layers row and for trying again. */
const OUTCOMES_KEEP = 400

/** The worker, as far as this file uses it. */
export interface WorkerLike {
  postMessage(message: ToEngine, transfer: Transferable[]): void
  terminate(): void
  onmessage: ((e: { data: FromEngine }) => void) | null
  onerror: ((e: unknown) => void) | null
}

export interface ContourDeps {
  /** A terrain tile's PNG, or null when it can't be had. May reject for the same. */
  demBytes: (tile: TileId, signal: AbortSignal) => Promise<ArrayBuffer | null>
  /** Start the worker, or null where one can't start. */
  startWorker: () => WorkerLike | null
  now: () => number
}

const template = (MAP_STYLE.sources.terrain as RasterDEMSourceSpecification).tiles![0]

/** The terrain tile's address: the style's own (src/map/basemap.ts). */
export const demUrl = (t: TileId) => template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y))

async function demBytes(tile: TileId, signal: AbortSignal): Promise<ArrayBuffer | null> {
  const url = demUrl(tile)
  // A saved area first (the crew app has no service worker), then the network.
  const packed = await packTileForUrl(url).catch(() => null)
  if (packed) return packed
  const res = await fetchWithin(url, { signal })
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

const defaultDeps = (): ContourDeps => ({ demBytes, startWorker, now: () => Date.now() })

const cancelled = () => new DOMException('The request was cancelled', 'AbortError')
/** `work`'s answer, or a rejection the moment `signal` is cancelled, whichever comes first. */
function unlessCancelled<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(cancelled())
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(cancelled())
    signal.addEventListener('abort', onAbort, { once: true })
    const done = () => signal.removeEventListener('abort', onAbort)
    work.then(
      (value) => {
        done()
        resolve(value)
      },
      (why) => {
        done()
        reject(why)
      },
    )
  })
}

/** The worker stopped with tiles in hand: they are asked for again, from the page's own engine. */
const AGAIN = Symbol('again')

interface DemEntry {
  /** True once the worker has it; false if it couldn't be had. */
  ready: Promise<boolean>
  held: boolean
  /** Tiles of lines being made from it: not let go of meanwhile. */
  users: number
  /** Requests still waiting for it to download. */
  waiting: number
  abort: AbortController
}

interface Port {
  post(message: ToEngine, transfer: Transferable[]): void
  stop(): void
}

export interface ContourStats {
  /** Tiles of lines made, and the time the engine spent on them (opening terrain included). */
  made: number
  engineMs: number
  /** Terrain tiles handed to the engine. */
  dems: number
  /** Running in a worker (false: on the page). */
  worker: boolean
}

export class ContourClient {
  private deps: ContourDeps
  private port: Port | null = null
  private workerBroken = false
  private nextId = 1
  private pending = new Map<number, { resolve: (reply: FromEngine) => void; reject: (why: unknown) => void }>()
  private dems = new Map<string, DemEntry>()
  private built = new Map<string, ArrayBuffer>()
  private outcomes = new Map<string, { tile: TileId; outcome: ContourOutcome; at: number }>()
  private listeners = new Set<() => void>()
  readonly stats: ContourStats = { made: 0, engineMs: 0, dems: 0, worker: false }

  constructor(deps: Partial<ContourDeps> = {}) {
    this.deps = { ...defaultDeps(), ...deps }
  }

  /**
   * A tile of lines for the map: its bytes, empty when there is nothing to
   * draw (flat ground, zoomed out too far, or no terrain for it). Rejects
   * only when cancelled.
   */
  async tile(tile: TileId, unit: HeightUnit, signal: AbortSignal): Promise<ArrayBuffer> {
    const key = `${unit}/${tileKey(tile)}`
    const have = this.built.get(key)
    if (have) {
      this.built.delete(key)
      this.built.set(key, have) // newest last
      // A copy each time: MapLibre hands the bytes to its own worker and the original is emptied on the way.
      return have.slice(0)
    }
    if (!contourSteps(tile.z, unit)) return new ArrayBuffer(0)
    for (;;) {
      if (signal.aborted) throw cancelled()
      const { own, neighbours } = demTilesFor(tile)
      const entries = [own, ...neighbours.map((n) => n.tile)].map((t) => this.want(t, signal))
      try {
        // Cancelled means cancelled now, however long a download takes to notice.
        const got = await unlessCancelled(signal, Promise.all(entries.map((e) => e.ready)))
        if (!got[0]) {
          this.note(tile, 'none')
          return new ArrayBuffer(0)
        }
        let reply: FromEngine
        try {
          reply = await this.make(tile, unit, signal)
        } catch (why) {
          if (why === AGAIN) continue
          throw why
        }
        this.stats.made++
        this.stats.engineMs += reply.ms
        if (!reply.data) {
          this.note(tile, 'none')
          return new ArrayBuffer(0)
        }
        this.note(tile, reply.clamped ? 'edge' : 'drawn')
        this.built.set(key, reply.data)
        if (this.built.size > BUILT_KEEP) this.built.delete(this.built.keys().next().value!)
        return reply.data.slice(0)
      } finally {
        for (const e of entries) e.users--
        this.trimDems()
      }
    }
  }

  /** What became of a tile the map asked for, if it has been asked for lately. */
  outcome(tile: TileId): ContourOutcome | undefined {
    return this.outcomes.get(tileKey(tile))?.outcome
  }

  /**
   * Tiles that came out with terrain missing at least `olderThanMs` ago: worth
   * asking for again once there may be terrain for them (signal back, an area
   * saved). They are forgotten here, so the next ask starts from nothing.
   */
  takeMissing(olderThanMs = 0): TileId[] {
    const now = this.deps.now()
    const out: TileId[] = []
    for (const [key, o] of this.outcomes) {
      if (o.outcome === 'drawn' || Math.abs(now - o.at) < olderThanMs) continue
      out.push(o.tile)
      this.outcomes.delete(key)
      for (const unit of ['m', 'ft']) this.built.delete(`${unit}/${key}`)
    }
    if (out.length) this.tell()
    return out
  }

  /** Hear when a tile's outcome is known. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  /** Switched off: stop the worker and let go of everything. Tiles being made are cancelled. */
  stop(): void {
    this.port?.stop()
    this.port = null
    for (const { reject } of this.pending.values()) reject(cancelled())
    this.pending.clear()
    for (const entry of this.dems.values()) if (!entry.held) entry.abort.abort()
    this.dems.clear()
    this.built.clear()
    this.outcomes.clear()
    this.tell()
  }

  /** Is anything running or kept (tests: nothing is, while the switch is off)? */
  get idle(): boolean {
    return !this.port && !this.pending.size && !this.dems.size && !this.built.size
  }

  // ---- Terrain tiles ----

  /** A terrain tile, for one tile of lines: loading it if need be, and holding it until that tile is made. */
  private want(tile: TileId, signal: AbortSignal): DemEntry {
    const key = tileKey(tile)
    let entry = this.dems.get(key)
    if (entry) {
      this.dems.delete(key)
      this.dems.set(key, entry) // newest last
    } else {
      const abort = new AbortController()
      const made: DemEntry = { ready: Promise.resolve(false), held: false, users: 0, waiting: 0, abort }
      const gone = () => {
        if (this.dems.get(key) === made) this.dems.delete(key)
        return false
      }
      made.ready = Promise.resolve()
        .then(() => this.deps.demBytes(tile, abort.signal))
        .then((png) => {
          // Let go of while it loaded (switched off, or nobody waiting): not handed over.
          if (this.dems.get(key) !== made) return false
          if (!png || !png.byteLength) return gone() // a failure isn't remembered: it may be there next time
          this.send({ type: 'dem', key, png }, [png])
          this.stats.dems++
          made.held = true
          return true
        }, gone)
      this.dems.set(key, made)
      entry = made
    }
    entry.users++
    if (!entry.held) {
      // Still downloading: if everyone waiting for it gives up, so does the download.
      const loading = entry
      loading.waiting++
      const leave = () => {
        if (--loading.waiting > 0 || loading.held || this.dems.get(key) !== loading) return
        this.dems.delete(key)
        loading.abort.abort()
      }
      signal.addEventListener('abort', leave, { once: true })
      const done = () => signal.removeEventListener('abort', leave)
      void loading.ready.then(done, done)
    }
    return entry
  }

  /** Keep at most DEM_KEEP terrain tiles open in the engine: the longest unused go first, never one in use. */
  private trimDems(): void {
    let held = 0
    for (const e of this.dems.values()) if (e.held) held++
    if (held <= DEM_KEEP) return
    const drop: string[] = []
    for (const [key, e] of this.dems) {
      if (held - drop.length <= DEM_KEEP) break
      if (e.held && e.users <= 0) drop.push(key)
    }
    for (const key of drop) this.dems.delete(key)
    if (drop.length) this.send({ type: 'drop', keys: drop }, [])
  }

  // ---- The engine ----

  private make(tile: TileId, unit: HeightUnit, signal: AbortSignal): Promise<FromEngine> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++
      const onAbort = () => {
        if (!this.pending.delete(id)) return
        this.send({ type: 'cancel', id }, [])
        reject(cancelled())
      }
      const settle = <T,>(fn: (value: T) => void) => (value: T) => {
        signal.removeEventListener('abort', onAbort)
        fn(value)
      }
      this.pending.set(id, { resolve: settle(resolve), reject: settle(reject) })
      signal.addEventListener('abort', onAbort, { once: true })
      this.send({ type: 'tile', id, tile, unit }, [])
    })
  }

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
      return { post: (message) => engine.handle(message), stop: () => (stopped = true) }
    }
    const port: Port = { post: (message, transfer) => worker.postMessage(message, transfer), stop: () => worker.terminate() }
    worker.onmessage = (e) => this.heard(e.data)
    worker.onerror = () => {
      // It didn't start, or fell over. Carry on here on the page: what it held is gone with it.
      if (this.port !== port) return
      worker.terminate()
      this.workerBroken = true
      this.port = null
      for (const [key, entry] of this.dems) if (entry.held) this.dems.delete(key)
      const waiting = [...this.pending.values()]
      this.pending.clear()
      for (const { reject } of waiting) reject(AGAIN)
    }
    return port
  }

  private heard(reply: FromEngine): void {
    const waiting = this.pending.get(reply.id)
    if (!waiting) return // cancelled meanwhile
    this.pending.delete(reply.id)
    waiting.resolve(reply)
  }

  private note(tile: TileId, outcome: ContourOutcome): void {
    const key = tileKey(tile)
    this.outcomes.delete(key)
    this.outcomes.set(key, { tile, outcome, at: this.deps.now() })
    if (this.outcomes.size > OUTCOMES_KEEP) this.outcomes.delete(this.outcomes.keys().next().value!)
    this.tell()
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
