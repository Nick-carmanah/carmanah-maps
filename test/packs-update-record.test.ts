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

/** The website, its file storage in memory: a map of the fire (a), and (unless `withB` is false) its update (b), which can't hold all of it. */
async function browser(withB = true) {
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
  const a = await get('k10000-a', EDGE)
  const b = withB ? await get('k10000-b', EAST, 'k10000-a') : a
  /** An update of `of` (its own outline and every tile it has), complete, not yet recorded: it holds all of `of`. */
  const holding = async (id: string, of: typeof a) => get(id, of.perimeter!.coordinates[0][0].slice(0, -1) as LonLat[], of.id, await follow.keepTilesOf(store, of))
  return { opfs, store, follow, a, b, get, holding }
}
/** Every file under a map's folder, with its text. */
const filesOf = (opfs: ReturnType<typeof memoryOpfs>, id: string) => opfs.paths().filter((p) => p.startsWith(`maps/_packs/${id}/`))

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

  it('left empty by an earlier version of the app (no second copy): the map stays kept, and nothing is written over it', async () => {
    const t = await browser()
    expect(await t.follow.removeReplaced(t.store, t.b)).toBe(false)
    await t.store.remove('k10000-b/replaced.json.first')
    t.opfs.put(DONE, '')
    expect(await nextStart()).toEqual({ ids: ['k10000-a', 'k10000-b'], a: 'kept', b: 'grown' })
    expect(t.opfs.text(DONE)).toBe('')
    expect(t.opfs.text(`${DONE}.first`)).toBeUndefined()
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

  it('replaced.json can’t be read: its second copy answers', async () => {
    const t = await browser()
    expect(await t.follow.removeReplaced(t.store, t.b)).toBe(false)
    t.opfs.failReads((path) => path === DONE)
    expect(await nextStart()).toEqual({ ids: ['k10000-a', 'k10000-b'], a: 'kept', b: 'grown' })
    expect(await t.follow.replacedOutcome(t.store, 'k10000-b')).toBe('kept')
  })

  it('neither copy can be read: how the update ended is not known, so the map is not compared as an ordinary one; nothing is written or removed', async () => {
    const t = await browser()
    expect(await t.follow.removeReplaced(t.store, t.b)).toBe(false)
    const before = t.opfs.paths().map((p) => [p, t.opfs.text(p)])
    t.opfs.failReads((path) => path.startsWith(DONE))
    expect(await nextStart()).toEqual({ ids: ['k10000-a', 'k10000-b'], a: 'kept', b: 'grown' })
    expect(await t.follow.replacedOutcome(t.store, 'k10000-b')).toBe('unknown')
    t.opfs.failReads(null)
    expect(t.opfs.paths().map((p) => [p, t.opfs.text(p)])).toEqual(before)
    expect(await t.follow.replacedOutcome(t.store, 'k10000-b')).toBe('kept')
  })
})

describe('the list of maps kept beside an update is never lost to a read that fails', () => {
  /** a kept beside b; c holds all of b, so b is removed and c's record lists a. */
  async function line() {
    const t = await browser()
    expect(await t.follow.removeReplaced(t.store, t.b)).toBe(false)
    const c = await t.holding('k10000-c', t.b)
    expect(await t.follow.removeReplaced(t.store, c)).toBe(true)
    expect(await nextStart()).toMatchObject({ ids: ['k10000-a', 'k10000-c'], a: 'kept' })
    return t
  }
  const C_DONE = 'maps/_packs/k10000-c/replaced.json'

  it('reading c’s record fails at one start: nothing is written over it, and at the next a is kept as before', async () => {
    const t = await line()
    const before = filesOf(t.opfs, 'k10000-c').map((p) => [p, t.opfs.text(p)])
    t.opfs.failReads((path) => path.startsWith(C_DONE))
    expect((await nextStart()).ids).toEqual(['k10000-a', 'k10000-c'])
    t.opfs.failReads(null)
    expect(filesOf(t.opfs, 'k10000-c').map((p) => [p, t.opfs.text(p)])).toEqual(before)
    expect(await nextStart()).toMatchObject({ ids: ['k10000-a', 'k10000-c'], a: 'kept' })
  })

  it('c’s replaced.json damaged later: read from its second copy, a still kept, and the damaged file not written over', async () => {
    const t = await line()
    t.opfs.put(C_DONE, '{"replaces":"k10000-b","outco')
    expect(await nextStart()).toMatchObject({ ids: ['k10000-a', 'k10000-c'], a: 'kept' })
    expect(t.opfs.text(C_DONE)).toBe('{"replaces":"k10000-b","outco')
  })

  it('damaged with no second copy (an earlier version’s record): left as it is, not known; nothing written over it or removed', async () => {
    const t = await line()
    await t.store.remove('k10000-c/replaced.json.first')
    t.opfs.put(C_DONE, '{"replaces":"k10000-b","outco')
    const before = t.opfs.paths().map((p) => [p, t.opfs.text(p)])
    expect((await nextStart()).ids).toEqual(['k10000-a', 'k10000-c'])
    expect(t.opfs.paths().map((p) => [p, t.opfs.text(p)])).toEqual(before)
  })
})

describe('a phone too full to record an update still gets the old map’s space back', () => {
  const recordsOf = (id: string) => (path: string) => path.startsWith(`maps/_packs/${id}/replaced.json`)

  it('removed, nothing kept: the old map’s folder goes all the same, and the next start records the update', async () => {
    const t = await browser(false)
    const c = await t.holding('k10000-c', t.a)
    t.opfs.failWrites(recordsOf('k10000-c'))
    await expect(t.follow.removeReplaced(t.store, c)).rejects.toThrow()
    expect(filesOf(t.opfs, 'k10000-a')).toEqual([])
    t.opfs.failWrites(null)
    expect((await nextStart()).ids).toEqual(['k10000-c'])
    expect(JSON.parse(t.opfs.text('maps/_packs/k10000-c/replaced.json')!)).toEqual({ replaces: 'k10000-a', outcome: 'removed', beside: [] })
    expect(filesOf(t.opfs, 'k10000-a')).toEqual([])
  })

  it('b removed with a kept beside its line: b’s map files go, its small record stays, and the next start records c with a beside it', async () => {
    const t = await browser()
    expect(await t.follow.removeReplaced(t.store, t.b)).toBe(false)
    const c = await t.holding('k10000-c', t.b)
    t.opfs.failWrites(recordsOf('k10000-c'))
    await expect(t.follow.removeReplaced(t.store, c)).rejects.toThrow()
    expect(filesOf(t.opfs, 'k10000-b')).toEqual(['maps/_packs/k10000-b/replaced.json', 'maps/_packs/k10000-b/replaced.json.first'])
    t.opfs.failWrites(null)
    expect(await nextStart()).toMatchObject({ ids: ['k10000-a', 'k10000-c'], a: 'kept' })
    expect(filesOf(t.opfs, 'k10000-b')).toEqual([])
    expect(JSON.parse(t.opfs.text('maps/_packs/k10000-c/replaced.json')!)).toEqual({ replaces: 'k10000-b', outcome: 'removed', beside: [{ id: 'k10000-a', created: t.a.created }] })
  })
})
