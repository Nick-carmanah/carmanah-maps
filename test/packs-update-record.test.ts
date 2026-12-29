// @vitest-environment jsdom
/**
 * The small file that says how an update of a fire's map ended
 * (`replaced.json` in the new map's folder: the old map "removed", or
 * "kept" beside it; docs/daily-fire-data.md §4). A map kept beside its
 * update must not become an ordinary map for good because that file was
 * cut short or can't be read: one half-written is not taken for finished
 * and is written again at the next start, and one that can't be read is
 * "not known", not "not kept". In the website's own file storage (OPFS, in
 * memory: test/helpers/memory-opfs.ts), where a file being written exists,
 * empty, from the moment it is created.
 */
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LonLat } from '../src/lib/packs/area'
import type { KeepTiles } from '../src/lib/packs/download'
import type { FileStore } from '../src/lib/storage/files'
import { memoryOpfs } from './helpers/memory-opfs'
import { squareRing } from './helpers/fake-bcws'

const SMALL = {
  tileJsonUrl: 'https://tiles.openfreemap.org/planet',
  terrainUrl: (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
}
const network = async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url === SMALL.tileJsonUrl) return Response.json({ tiles: ['https://tiles.openfreemap.org/planet/b1/{z}/{x}/{y}.pbf'] })
  return new Response(new Uint8Array(url.includes('openfreemap') ? [0x1a, 0x02, 0x78, 0x01] : [0x89, 0x50, 0x4e, 0x47]))
}
const deps = { fetch: network as unknown as typeof fetch, wait: async () => {} }
const EDGE: LonLat[] = squareRing(-121.5, 50.5, 2).slice(0, -1)
/** New ground alone: an update cut around it can't hold the old map. */
const EAST: LonLat[] = squareRing(-121.44, 50.5, 2).slice(0, -1)
const DONE = 'maps/_packs/k10000-b/replaced.json'

afterEach(() => vi.unstubAllGlobals())

/** The website, its file storage in memory: a map of the fire (a), and its update (b), which can't hold all of it. */
async function browser() {
  vi.resetModules()
  const opfs = memoryOpfs()
  opfs.install()
  const { openSharedPackFiles } = await import('../src/lib/storage/files')
  const { downloadSmallArea } = await import('../src/lib/packs/download')
  const follow = await import('../src/lib/packs/follow')
  const store = (await openSharedPackFiles())!
  const get = (id: string, rings: LonLat[], replaces?: string, keep?: KeepTiles) =>
    downloadSmallArea(
      { id, name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [rings], bufferM: 1000 }, ...(replaces ? { replaces } : {}), ...(keep ? { keep } : {}) },
      { store, signal: new AbortController().signal, deps, ...SMALL },
    )
  await get('k10000-a', EDGE)
  const b = await get('k10000-b', EAST, 'k10000-a')
  return { opfs, store, follow, b, get }
}

class Killed extends Error {}
/** The store, stopping (as the app would) at its `at`-th write, remove or rename; and how many it made. */
function killedAt(store: FileStore, at: number): { store: FileStore; writes: () => number } {
  let n = 0
  let dead = false
  const WRITES = new Set(['write', 'append', 'rename', 'remove', 'removeDir'])
  const proxy = new Proxy(store, {
    get(target, prop) {
      const v = (target as unknown as Record<string | symbol, unknown>)[prop]
      if (typeof v !== 'function') return v
      return async (...args: unknown[]) => {
        if (dead) throw new Killed('the app is stopped')
        if (WRITES.has(String(prop)) && ++n === at) {
          dead = true
          throw new Killed('the app stopped here')
        }
        return (v as (...a: unknown[]) => unknown).apply(target, args)
      }
    },
  })
  return { store: proxy, writes: () => n }
}

/** The next start: a page's own registry and watch, the fire grown past both maps. Where map a stands. */
async function nextStart() {
  vi.resetModules()
  const { PackRegistry } = await import('../src/lib/packs/registry')
  const { FireAreaWatch } = await import('../src/lib/packs/fire-watch')
  const { openSharedPackFiles } = await import('../src/lib/storage/files')
  const registry = new PackRegistry(openSharedPackFiles)
  await registry.load()
  const watch = new FireAreaWatch(registry)
  watch.setFires({
    points: { type: 'FeatureCollection', features: [] },
    perimeters: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [squareRing(-121.5, 50.5, 14)] }, properties: { FIRE_NUMBER: 'K10000' } }] },
    checkedAt: Date.now() - 600_000,
  })
  await new Promise((ok) => setTimeout(ok, 30))
  return { ids: registry.packs.map((m) => m.id).sort(), a: watch.states.get('k10000-a')?.kind, b: watch.states.get('k10000-b')?.kind }
}

describe('replaced.json cut short or unreadable never makes a kept map an ordinary one', () => {
  it('the app stopped while writing it (left empty): not taken for finished, written again at the next start; the map stays kept', async () => {
    const t = await browser()
    t.opfs.failWrites((path) => path.startsWith(DONE))
    await t.follow.removeReplaced(t.store, t.b).catch(() => {})
    t.opfs.failWrites(null)
    expect(await nextStart()).toEqual({ ids: ['k10000-a', 'k10000-b'], a: 'kept', b: 'grown' })
    expect(JSON.parse(t.opfs.text(DONE)!)).toMatchObject({ replaces: 'k10000-a', outcome: 'kept' })
  })

  it('left empty by an earlier version of the app: the map stays kept, and the file is written again', async () => {
    const t = await browser()
    expect(await t.follow.removeReplaced(t.store, t.b)).toBe(false)
    t.opfs.put(DONE, '')
    expect(await nextStart()).toEqual({ ids: ['k10000-a', 'k10000-b'], a: 'kept', b: 'grown' })
    expect(JSON.parse(t.opfs.text(DONE)!)).toMatchObject({ replaces: 'k10000-a', outcome: 'kept' })
  })

  it('half of it there (cut mid-write): the same', async () => {
    const t = await browser()
    expect(await t.follow.removeReplaced(t.store, t.b)).toBe(false)
    t.opfs.put(DONE, '{"replaces":"k10000-a","outco')
    expect(await nextStart()).toEqual({ ids: ['k10000-a', 'k10000-b'], a: 'kept', b: 'grown' })
  })

  it('kept beside b, then b updated by c, which holds all of b: stopped at any write while c replaces b, a is still kept after the next start', async () => {
    /** a kept beside b; c (all of b, and more) downloaded; c's replacing of b stopped at its `at`-th write. */
    const run = async (at: number) => {
      const t = await browser()
      expect(await t.follow.removeReplaced(t.store, t.b)).toBe(false)
      const c = await t.get('k10000-c', EAST, 'k10000-b', await t.follow.keepTilesOf(t.store, t.b))
      const killed = killedAt(t.store, at)
      await t.follow.removeReplaced(killed.store, c).catch((err) => {
        if (!(err instanceof Killed)) throw err
      })
      return killed.writes()
    }
    const total = await run(Infinity)
    expect(await nextStart()).toMatchObject({ ids: ['k10000-a', 'k10000-c'], a: 'kept' })
    for (let at = 1; at <= total; at++) {
      await run(at)
      const seen = await nextStart()
      expect([at, seen.ids, seen.a], `stopped at write ${at}`).toEqual([at, ['k10000-a', 'k10000-c'], 'kept'])
    }
  })

  it('can’t be read at all: how the update ended is not known, so the map is not compared as an ordinary one, and nothing is removed', async () => {
    const t = await browser()
    expect(await t.follow.removeReplaced(t.store, t.b)).toBe(false)
    t.opfs.failReads((path) => path === DONE)
    expect(await nextStart()).toEqual({ ids: ['k10000-a', 'k10000-b'], a: 'kept', b: 'grown' })
    expect(await t.follow.replacedOutcome(t.store, 'k10000-b')).toBe('unknown')
    t.opfs.failReads(null)
    expect(await t.follow.replacedOutcome(t.store, 'k10000-b')).toBe('kept')
  })
})
