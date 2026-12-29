/**
 * Nothing a person made is removed or moved by the daily fire data
 * (docs/daily-fire-data.md §5): their pins, tracks, drawn lines and areas,
 * photos, imported maps and layers, and settings.
 *
 * Two people's data is seeded on one phone (the crew app's native file store,
 * in memory: test/helpers/mock-capacitor.ts; IndexedDB and localStorage in
 * memory), including a line drawn along a fire's edge as it was on Dec 20.
 * Then, one after another: fire data refreshed from the bucket and from BC
 * Wildfire Service, five days passing so old days are dropped, an offline
 * map of the fire updated after it grew, and that update killed between any
 * two of its writes and the app started again. After each, every byte of
 * both people's data is compared with what was seeded. Made-up people,
 * fires and places.
 */
import 'fake-indexeddb/auto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Position } from 'geojson'
import { buildFeed } from '../scripts/feeds/build'
import { nodeGetJson } from '../scripts/feeds/get'
import type { FeedSource } from '../src/lib/feeds/source'
import type { UserFeature } from '../src/lib/features'
import type { Layer } from '../src/lib/layers'
import type { FileStore } from '../src/lib/storage/files'
import type { LonLat } from '../src/lib/packs/area'
import { fakeBcws, fakeFires, squareRing, type FakeFire } from './helpers/fake-bcws'
import { memoryStorage, mockCapacitor } from './helpers/mock-capacitor'

const NOW = Date.parse('2026-12-20T20:00:00Z')
const DAY = 86_400_000
const req = <T,>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

/** The fire: K10000, a 2 km square that grows 3 km east by Dec 23. */
const EDGE_DEC_20: LonLat[] = squareRing(-121.5, 50.5, 2)
const grown = (km: number): LonLat[] => EDGE_DEC_20.map(([x, y]) => [x > -121.5 ? x + km / 71 : x, y] as LonLat)

// ---------- The phone, and two people on it ----------

async function freshPhone() {
  vi.resetModules()
  for (const d of await indexedDB.databases()) if (d.name) await req(indexedDB.deleteDatabase(d.name) as unknown as IDBRequest<unknown>).catch(() => {})
  const storage = memoryStorage()
  vi.stubGlobal('localStorage', storage)
  const cap = mockCapacitor()
  cap.install()
  return { storage, cap }
}

const layer = (id: string, name: string): Layer =>
  ({ id, name, order: 0, visible: true, createdAt: NOW, style: { color: '#e11d1d' } }) as unknown as Layer
const feature = (id: string, kind: UserFeature['kind'], coordinates: Position | Position[], layerId: string): UserFeature =>
  ({ id, kind, name: `Madeup ${id}`, notes: 'made up', color: '#e11d1d', coordinates, layerId, createdAt: NOW, updatedAt: NOW }) as UserFeature

/** One person's data, put there the way the map page puts it. */
async function seedPerson(phone: { storage: Storage }, who: string) {
  phone.storage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: who }))
  vi.resetModules()
  const store = await import('../src/lib/store')
  const files = await import('../src/lib/storage/files')
  await store.saveLayer(layer(`l-${who}`, `Layer of ${who}`))
  // A pin, a track, an area, and a guard line drawn along the fire's edge as it was on Dec 20.
  await store.saveFeature(feature(`pin-${who}`, 'pin', [-121.49, 50.49], `l-${who}`))
  await store.saveFeature(feature(`track-${who}`, 'line', [[-121.6, 50.4], [-121.58, 50.41], [-121.55, 50.43]], `l-${who}`))
  await store.saveFeature(feature(`area-${who}`, 'area', [[-121.7, 50.3], [-121.68, 50.3], [-121.68, 50.32]], `l-${who}`))
  await store.saveFeature(feature(`guard-${who}`, 'line', EDGE_DEC_20.map(([x, y]) => [x, y]), `l-${who}`))
  await store.savePhoto({ id: `photo-${who}`, featureId: `pin-${who}`, blob: new Blob([new Uint8Array([0xff, 0xd8, 1, 2, 3])], { type: 'image/jpeg' }), createdAt: NOW })
  await store.setCached(`recording/r-${who}`, { id: `r-${who}`, startedAt: NOW })
  // An imported map and its original.
  const own = await files.openFileStore(who)
  await own.write('library/originals/madeup.pdf', [new Uint8Array([0x25, 0x50, 0x44, 0x46, 7, 7])])
  await own.write('library/maps/madeup.pmtiles', [new Uint8Array(64).fill(3)])
  phone.storage.setItem(`carmanah-maps.${who}.units`, '{"area":"ha"}')
  phone.storage.setItem(`carmanah-maps.${who}.theme`, 'sunlight')
}

/** Blobs as bytes, so a snapshot can be compared. */
async function plain(v: unknown): Promise<unknown> {
  if (v instanceof Blob) return { blob: v.type, bytes: [...new Uint8Array(await v.arrayBuffer())] }
  if (Array.isArray(v)) return Promise.all(v.map(plain))
  if (v && typeof v === 'object') return Object.fromEntries(await Promise.all(Object.entries(v).map(async ([k, x]) => [k, await plain(x)])))
  return v
}

/**
 * Everything a person has on the phone: each person's database (every store,
 * keys and values), their files (`maps/<person>/`), and all settings. Not
 * the fire data's own store, and not the shared offline maps.
 */
async function personData(phone: { storage: Storage; cap: ReturnType<typeof mockCapacitor> }) {
  const dbs: Record<string, unknown> = {}
  for (const { name } of await indexedDB.databases()) {
    if (!name?.startsWith('carmanah-maps.')) continue
    const db = await req(indexedDB.open(name))
    for (const storeName of [...db.objectStoreNames]) {
      const tx = db.transaction(storeName)
      const keys = await req(tx.objectStore(storeName).getAllKeys())
      const values = await req(tx.objectStore(storeName).getAll())
      dbs[`${name}/${storeName}`] = await plain(keys.map((k, i) => [k, values[i]]))
    }
    db.close()
  }
  const files = Object.fromEntries(
    [...phone.cap.files].filter(([k]) => /\/maps\/(?!_packs\/)/.test(k)).map(([k, v]) => [k, [...v]]),
  )
  const settings = Object.fromEntries(Array.from({ length: phone.storage.length }, (_, i) => phone.storage.key(i)!).map((k) => [k, phone.storage.getItem(k)]))
  return { dbs, files, settings }
}

async function setup() {
  const phone = await freshPhone()
  await seedPerson(phone, 'crew-7')
  await seedPerson(phone, 'crew-8')
  phone.storage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: 'crew-7' }))
  vi.resetModules()
  const before = await personData(phone)
  expect(Object.keys(before.dbs).length).toBeGreaterThan(4)
  expect(Object.keys(before.files)).toHaveLength(4)
  return { phone, before }
}

// ---------- Fire data and offline maps ----------

const source = async () => (await import('../src/lib/feeds/fires')).firesSource
const network = async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url === 'https://tiles.openfreemap.org/planet') return Response.json({ tiles: ['https://tiles.openfreemap.org/planet/b1/{z}/{x}/{y}.pbf'] })
  return new Response(new Uint8Array(url.includes('openfreemap') ? [0x1a, 0x02, 0x78, 0x01] : [0x89, 0x50, 0x4e, 0x47]))
}
const SMALL = {
  tileJsonUrl: 'https://tiles.openfreemap.org/planet',
  terrainUrl: (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
}
const deps = () => ({ fetch: network as unknown as typeof fetch, wait: async () => {} })

/** The offline map saved from the fire on Dec 20: its edge plus 1 km. */
async function saveFireMap(): Promise<string> {
  const { PackRegistry } = await import('../src/lib/packs/registry')
  const { PackDownloads } = await import('../src/lib/packs/manager')
  const { openSharedPackFiles } = await import('../src/lib/storage/files')
  const registry = new PackRegistry(openSharedPackFiles)
  const downloads = new PackDownloads(registry, deps)
  const id = 'k10000-20261220'
  await downloads.startSmall({ id, name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [EDGE_DEC_20.slice(0, -1)], bufferM: 1000 } }, SMALL)
  expect((await registry.store()) && registry.packs.map((p) => p.id)).toEqual([id])
  return id
}

/** What the shared offline-maps folder holds, read straight from it. */
async function mapsOnPhone(store: FileStore) {
  const { parseManifest } = await import('../src/lib/packs/manifest')
  const out: { id: string; complete: boolean; replaces?: string }[] = []
  const folders = await store.list('')
  for (const id of folders) {
    const blob = await store.read(`${id}/pack.json`)
    if (!blob) continue
    const m = parseManifest(JSON.parse(await blob.text()))
    let complete = true
    for (const f of m.files) if ((await store.size(`${id}/${f.name}`)) !== f.bytes) complete = false
    out.push({ id, complete, ...(m.replaces ? { replaces: m.replaces } : {}) })
  }
  return { maps: out, folders: folders.sort() }
}

class Killed extends Error {}

/** The app stopped dead at its `at`-th write: that write and everything after it never happen. */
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

/** Update the fire's map to its edge today (one tap in Offline maps), through `store`. */
async function updateFireMap(store: FileStore, oldId: string) {
  const { PackRegistry } = await import('../src/lib/packs/registry')
  const { PackDownloads } = await import('../src/lib/packs/manager')
  const registry = new PackRegistry(async () => store)
  const downloads = new PackDownloads(registry, deps)
  await downloads.startSmall({ id: 'k10000-20261223', name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [grown(3).slice(0, -1)], bufferM: 1000 }, replaces: oldId }, SMALL)
}

describe('nothing a person made is removed or moved', () => {
  it('by fire data refreshing, from the bucket and from BC Wildfire Service, and by five days passing', async () => {
    const { phone, before } = await setup()
    const firesSource = await source()
    const { refreshFeed, readFeedDays, resetRefreshes } = await import('../src/lib/feeds/client')
    const root = mkdtempSync(join(tmpdir(), 'feeds-person-'))
    try {
      const fires: FakeFire[] = fakeFires(6, { perimeters: 2 })
      fires[0].ring = EDGE_DEC_20
      const bcws = fakeBcws(fires)
      const bucketFetch = async (url: string) => {
        if (url.startsWith('https://tiles.example.test/')) {
          const { readFileSync } = await import('node:fs')
          try {
            return new Response(readFileSync(join(root, new URL(url).pathname)))
          } catch {
            return new Response('', { status: 404 })
          }
        }
        return bcws.fetch(url)
      }
      // Dec 20 to 27: the job runs daily, the fire grows, the phone refreshes, from the bucket or BCWS.
      for (let d = 0; d < 8; d++) {
        if (d >= 3) fires[0].ring = grown(3)
        await buildFeed({ root, source: firesSource as FeedSource<unknown, unknown>, get: nodeGetJson({ fetchImpl: bcws.fetch as typeof fetch }), now: NOW + d * DAY })
        resetRefreshes()
        const r = await refreshFeed(firesSource, { base: d % 2 ? 'https://tiles.example.test/' : '', fetch: bucketFetch, now: () => NOW + d * DAY + 600_000 })
        expect(r.status).toBe('updated')
        expect(await personData(phone)).toEqual(before)
      }
      // Dec 20's edge is gone from the fire data: five days kept.
      expect((await readFeedDays(firesSource)).map((x) => x.day)).toEqual(['2026-12-27', '2026-12-26', '2026-12-25', '2026-12-24', '2026-12-23'])
      // The guard line drawn along Dec 20's edge is exactly where it was drawn.
      vi.resetModules()
      const store = await import('../src/lib/store')
      const guard = (await store.listFeatures()).find((f) => f.id === 'guard-crew-7')!
      expect(guard.coordinates).toEqual(EDGE_DEC_20.map(([x, y]) => [x, y]))
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('by an offline map of the fire being updated: the new map replaces the old once complete', async () => {
    const { phone, before } = await setup()
    const oldId = await saveFireMap()
    const { openSharedPackFiles } = await import('../src/lib/storage/files')
    const shared = (await openSharedPackFiles())!
    await updateFireMap(shared, oldId)
    // Done: the old map is gone, and the update is marked done (nothing later is removed on its account).
    expect(await mapsOnPhone(shared)).toEqual({ maps: [{ id: 'k10000-20261223', complete: true, replaces: oldId }], folders: ['k10000-20261223'] })
    expect(JSON.parse(await (await shared.read('k10000-20261223/replaced.json'))!.text())).toEqual({ replaces: oldId, outcome: 'removed', beside: [] })
    expect(await personData(phone)).toEqual(before)
  })

  it('by an update stopped between any two of its writes, and the app started again', async () => {
    // How many writes a whole update makes.
    let total: number
    {
      await setup()
      const oldId = await saveFireMap()
      const { openSharedPackFiles } = await import('../src/lib/storage/files')
      const counted = killedAt((await openSharedPackFiles())!, Infinity)
      await updateFireMap(counted.store, oldId)
      total = counted.writes()
    }
    expect(total).toBeGreaterThan(5)

    for (let at = 1; at <= total; at++) {
      const { phone, before } = await setup()
      const oldId = await saveFireMap()
      const { openSharedPackFiles } = await import('../src/lib/storage/files')
      const shared = (await openSharedPackFiles())!
      await updateFireMap(killedAt(shared, at).store, oldId)

      // Stopped: a whole map of the fire is still on the phone, the old one or the new one.
      const stopped = await mapsOnPhone(shared)
      expect(stopped.maps.filter((m) => m.complete).length, `write ${at}`).toBeGreaterThan(0)
      expect(await personData(phone), `write ${at}`).toEqual(before)

      // Started again: the list is read (an update that finished is completed), and a download that was going carries on.
      vi.resetModules()
      const { PackRegistry } = await import('../src/lib/packs/registry')
      const { PackDownloads } = await import('../src/lib/packs/manager')
      const files = await import('../src/lib/storage/files')
      const registry = new PackRegistry(files.openSharedPackFiles)
      const downloads = new PackDownloads(registry, deps)
      await downloads.resumeInterrupted(SMALL)
      await vi.waitFor(async () => {
        await registry.refresh()
        expect(registry.jobs).toHaveLength(0)
        expect(downloads.active.size).toBe(0)
      })
      const after = await mapsOnPhone((await files.openSharedPackFiles())!)
      // One whole map of the fire, nothing left half-done: the new one, or (stopped before it began) the old one.
      expect(after.maps.length, `write ${at}`).toBe(1)
      expect(after.maps[0].complete, `write ${at}`).toBe(true)
      expect(after.folders, `write ${at}`).toEqual([after.maps[0].id])
      expect(await personData(phone), `write ${at}`).toEqual(before)
    }
  }, 60_000)
})
