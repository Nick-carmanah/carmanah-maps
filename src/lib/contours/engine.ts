import { tileKey, type TileId } from './grid'
import { terrariumHeights } from './png'
import type { ContourSteps, HeightUnit } from './steps'
import { buildContourTile } from './tile'

/**
 * What makes the tiles of contour lines, behind messages: the terrain tiles
 * it has been handed, and a queue of tiles to make from them. It runs in the
 * worker (contour-worker.ts) so that opening terrain PNGs and tracing lines never
 * holds up the map; and on the page itself, a tile per turn, where a worker
 * can't start (client.ts).
 *
 * One tile is made per turn, so a message that takes a tile back ("cancel":
 * the map moved on) or hands over terrain is heard between tiles. A terrain
 * tile is opened the first time a tile of lines needs it, and kept open
 * until the page says to let it go. The page keeps its own copy of every
 * terrain tile it hands over, so it can hand them to another engine if this
 * one stops.
 */

/** Page → engine. */
export type ToEngine =
  /** A terrain tile's PNG, as it came. */
  | { type: 'dem'; key: string; png: ArrayBuffer }
  /** Terrain tiles to let go of. */
  | { type: 'drop'; keys: string[] }
  /** Make this tile of lines, from the terrain at `zoom` (grid.ts), with these steps. */
  | { type: 'tile'; id: number; tile: TileId; zoom: number; steps: ContourSteps; unit: HeightUnit }
  /** That tile isn't wanted any more. */
  | { type: 'cancel'; id: number }

/** Engine → page: a tile, made. `data` null: none of its own terrain was there, or none could be read. */
export interface FromEngine {
  type: 'tile'
  id: number
  data: ArrayBuffer | null
  /** Some of its own terrain was missing, or couldn't be read. */
  part: boolean
  /** A neighbouring terrain tile was missing. */
  edge: boolean
  /** Making it went wrong (out of memory, say): no tile, though its terrain was there. */
  failed?: boolean
  lines: number
  points: number
  /** How long opening the terrain and making the tile took here. */
  ms: number
}

type TileJob = Extract<ToEngine, { type: 'tile' }>

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

export class ContourEngine {
  /** Each terrain tile: its PNG until first used, then its heights (null if it couldn't be read). */
  private dems = new Map<string, Uint8Array | Float32Array | null>()
  private queue: TileJob[] = []
  private turning = false
  private reply: (message: FromEngine, transfer: ArrayBuffer[]) => void
  private defer: (run: () => void) => void

  /**
   * `reply` sends a made tile back; `defer` runs something in a turn of its
   * own, after any messages already waiting.
   */
  constructor(reply: (message: FromEngine, transfer: ArrayBuffer[]) => void, defer: (run: () => void) => void) {
    this.reply = reply
    this.defer = defer
  }

  handle(message: ToEngine): void {
    if (message.type === 'dem') this.dems.set(message.key, new Uint8Array(message.png))
    else if (message.type === 'drop') for (const key of message.keys) this.dems.delete(key)
    else if (message.type === 'cancel') this.queue = this.queue.filter((job) => job.id !== message.id)
    else {
      this.queue.push(message)
      this.turn()
    }
  }

  /** How many terrain tiles are held (tests). */
  get held(): number {
    return this.dems.size
  }

  private turn(): void {
    if (this.turning || !this.queue.length) return
    this.turning = true
    this.defer(() => {
      this.turning = false
      const job = this.queue.shift()
      if (job) this.make(job)
      this.turn()
    })
  }

  private heights = (tile: TileId): Float32Array | null => {
    const key = tileKey(tile)
    const held = this.dems.get(key)
    if (!held || held instanceof Float32Array) return held ?? null
    const heights = terrariumHeights(held)
    this.dems.set(key, heights)
    return heights
  }

  private make(job: TileJob): void {
    const start = now()
    let made: ReturnType<typeof buildContourTile>
    let failed = false
    try {
      made = buildContourTile(job.tile, job.zoom, job.steps, job.unit, this.heights)
    } catch {
      // Never leave the page waiting for a tile: no lines, said as a failure, not as missing terrain.
      made = { data: null, part: true, edge: false, lines: 0, points: 0 }
      failed = true
    }
    // A buffer of its own, exactly the tile's size, to hand over whole.
    const data = made.data ? (made.data.buffer.slice(made.data.byteOffset, made.data.byteOffset + made.data.byteLength) as ArrayBuffer) : null
    this.reply({ type: 'tile', id: job.id, data, part: made.part, edge: made.edge, failed, lines: made.lines, points: made.points, ms: now() - start }, data ? [data] : [])
  }
}
