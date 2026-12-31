/**
 * A tile the engine can't make (a phone short of memory while tracing) is
 * reported as having failed, not as missing terrain: the row then says the
 * lines couldn't be made, never that there is no terrain (src/lib/contours/
 * engine.ts, client.ts). The tracing is made to throw here.
 */
import { describe, expect, it, vi } from 'vitest'

const trouble = vi.hoisted(() => ({ on: false }))
vi.mock('../src/lib/contours/tile', async (original) => {
  const real = await original<typeof import('../src/lib/contours/tile')>()
  return {
    ...real,
    buildContourTile: (...args: Parameters<typeof real.buildContourTile>) => {
      if (trouble.on) throw new RangeError('Array buffer allocation failed')
      return real.buildContourTile(...args)
    },
  }
})

const { ContourEngine } = await import('../src/lib/contours/engine')
const { ContourClient } = await import('../src/lib/contours/client')
const { demPlan, tileKey } = await import('../src/lib/contours/grid')
const { contourSteps } = await import('../src/lib/contours/steps')
const { bufferOf, hills, terrainPng } = await import('./fixtures/terrain-png')
type Watcher = import('../src/lib/map-terrain').MapTerrainWatcher

const TILE = { z: 12, x: 646, y: 1400 }
const file = (key: string) => {
  const [z, x, y] = key.split('/').map(Number)
  return terrainPng((px, py) => hills({ z, x, y }, px, py))
}

describe('running out of memory while tracing', () => {
  it('the engine answers "failed", not "no terrain"', () => {
    trouble.on = true
    const replies: { data: ArrayBuffer | null; failed?: boolean }[] = []
    const engine = new ContourEngine((r) => void replies.push(r), (run) => run())
    engine.handle({ type: 'dem', key: tileKey(TILE), png: bufferOf(file(tileKey(TILE))) })
    engine.handle({ type: 'tile', id: 1, tile: TILE, zoom: 12, steps: contourSteps(12, 'm')!, unit: 'm' })
    trouble.on = false
    expect(replies).toHaveLength(1)
    expect(replies[0].data).toBeNull()
    expect(replies[0].failed).toBe(true)
  })

  it('the client calls the tile "failed", so the row says the lines couldn’t be made', async () => {
    const plan = demPlan(TILE, 12)
    const keys = [...plan.cover, ...plan.margin].map(tileKey)
    let watcher: Watcher | null = null
    const client = new ContourClient({
      startWorker: () => null,
      watchTerrain: (w) => ((watcher = w), () => (watcher = null)),
    })
    client.attach({ terrainSettled: () => true, terrainInView: () => new Set(keys), refresh: () => {} })
    for (const key of keys) {
      const [z, x, y] = key.split('/').map(Number)
      watcher!.asked({ z, x, y })
      watcher!.got({ z, x, y }, bufferOf(file(key)))
    }
    trouble.on = true
    const req = { tile: TILE, unit: 'm' as const, steps: contourSteps(12, 'm')! }
    const bytes = await client.tile(req, new AbortController().signal)
    trouble.on = false
    expect(bytes.byteLength).toBe(0)
    expect(client.outcome(req)).toBe('failed')
    client.stop()
  })
})
