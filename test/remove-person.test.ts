/**
 * Removing a person from a shared phone, the way the crew app does it: from
 * its own page, with `/maps/remove-person.js` (src/remove-person.ts, built by
 * build/embedded.ts). Two people on one phone, `u1` and `u12`, each with a
 * database, files and settings, plus what everyone shares.
 *
 * The script is built for real and run on its own, as the crew app's page
 * would run it: none of the map page's code is loaded, and there is no
 * signal (any request fails the test).
 *
 * In-memory IndexedDB and localStorage; the native file store is the
 * stand-in Capacitor Filesystem of test/helpers/mock-capacitor.ts.
 */
import 'fake-indexeddb/auto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { REMOVE_PERSON_SCRIPT, bundleRemovePerson } from '../build/embedded'
import { memoryStorage, mockCapacitor } from './helpers/mock-capacitor'

const ROOT = resolve(import.meta.dirname, '..')

type RemovePerson = ((ownerId: string) => Promise<void>) & { version: number }

let out: string
let script: string
let modules: string[]

beforeAll(async () => {
  out = mkdtempSync(join(tmpdir(), 'carmanah-remove-person-'))
  modules = await bundleRemovePerson(ROOT, out)
  script = readFileSync(join(out, REMOVE_PERSON_SCRIPT), 'utf8')
}, 120_000)

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true })
})

const req = <T,>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })

/** A database as the map page leaves it, with one record in a store. */
async function seedDb(name: string, store: string, record: object, key?: string) {
  const open = indexedDB.open(name, 2)
  open.onupgradeneeded = () => open.result.createObjectStore(store, key ? undefined : { keyPath: 'id' })
  const db = await req(open)
  await req(db.transaction(store, 'readwrite').objectStore(store).put(record, key))
  db.close()
}

async function readAll(name: string, store: string) {
  const db = await req(indexedDB.open(name))
  try {
    return await req(db.transaction(store).objectStore(store).getAll())
  } finally {
    db.close()
  }
}

const databases = async () => (await indexedDB.databases()).map((d) => d.name).sort()
const keys = (s: Storage) => Array.from({ length: s.length }, (_, i) => s.key(i)!).sort()

let storage: Storage
let cap: ReturnType<typeof mockCapacitor>
const fetches: string[] = []

/** The crew app's page: Capacitor, localStorage, no signal, and only this script. */
function loadScript(): RemovePerson {
  vi.stubGlobal('localStorage', storage)
  cap.install()
  vi.stubGlobal('fetch', async (url: unknown) => {
    fetches.push(String(url))
    throw new TypeError('Network request failed (no signal)')
  })
  delete (globalThis as { carmanahMapsRemovePerson?: unknown }).carmanahMapsRemovePerson
  new Function(script)()
  return (globalThis as unknown as { carmanahMapsRemovePerson: RemovePerson }).carmanahMapsRemovePerson
}

const file = (path: string, text: string) => cap.files.set(`LIBRARY_NO_CLOUD/${path}`, new TextEncoder().encode(text))

beforeEach(async () => {
  for (const name of await databases()) await req(indexedDB.deleteDatabase(name!))
  storage = memoryStorage()
  cap = mockCapacitor()
  fetches.length = 0
  for (const who of ['u1', 'u12']) {
    await seedDb(`carmanah-maps.${who}`, 'features', { id: `pin-${who}`, kind: 'pin', name: `Pin of ${who}` })
    file(`maps/${who}/library/originals/map.pdf`, `pdf of ${who}`)
    file(`maps/${who}/library/tiles/m1.pmtiles`, `tiles of ${who}`)
    storage.setItem(`carmanah-maps.${who}.units`, '{"distance":"metric"}')
    storage.setItem(`carmanah-maps.${who}.theme`, 'sunlight')
    storage.setItem(`carmanah-maps.${who}.recent-positions`, '[[-120.3,50.6]]')
  }
  // Shared by everyone on the phone.
  await seedDb('carmanah-maps', 'kv', { fetchedAt: 1 }, 'livefires')
  file('maps/_packs/k61067-20260701/pack.json', '{}')
  file('maps/_packs/k61067-20260701/basemap.pmtiles', 'pack tiles')
  storage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: 'u12' }))
  storage.setItem('carmanah-grid', '1')
  storage.setItem('carmanah-maps._legacy-prefs-adopted', '[]')
})

describe('remove-person.js', () => {
  it('is one script on its own: no imports, and only the storage code', () => {
    expect(script).not.toMatch(/\bimport\s*[({"']|\bimport\s*\(/)
    expect(script).not.toMatch(/\bexport\b/)
    const own = modules.filter((m) => !m.includes('node_modules')).map((m) => m.replace(/^.*\/src\//, 'src/'))
    expect(own.sort()).toEqual(
      [
        'src/lib/storage/capacitor.ts',
        'src/lib/storage/delete-owner.ts',
        'src/lib/storage/files.ts',
        'src/lib/storage/owner-db.ts',
        'src/lib/storage/owner.ts',
        'src/lib/storage/prefs.ts',
        'src/remove-person.ts',
      ].sort(),
    )
    expect(script.length).toBeLessThan(20_000)
  })

  it('removes everything of person 1, and nothing of person 12 or anything shared', async () => {
    const removePerson = loadScript()
    expect(removePerson.version).toBe(1)
    await removePerson('u1')

    expect(await databases()).toEqual(['carmanah-maps', 'carmanah-maps.u12'])
    expect(cap.paths()).toEqual([
      'maps/_packs/k61067-20260701/basemap.pmtiles',
      'maps/_packs/k61067-20260701/pack.json',
      'maps/u12/library/originals/map.pdf',
      'maps/u12/library/tiles/m1.pmtiles',
    ])
    expect(keys(storage)).toEqual([
      'carmanah-grid',
      'carmanah-maps._legacy-prefs-adopted',
      'carmanah-maps.u12.recent-positions',
      'carmanah-maps.u12.theme',
      'carmanah-maps.u12.units',
      'carmanah.mapsContext.v1',
    ])
    expect(await readAll('carmanah-maps.u12', 'features')).toEqual([{ id: 'pin-u12', kind: 'pin', name: 'Pin of u12' }])
    expect(await readAll('carmanah-maps', 'kv')).toEqual([{ fetchedAt: 1 }])
    expect(fetches).toEqual([])
  })

  it('then removes person 12 the same way, leaving only what is shared', async () => {
    const removePerson = loadScript()
    await removePerson('u1')
    await removePerson('u12')
    expect(await databases()).toEqual(['carmanah-maps'])
    expect(cap.paths().every((p) => p.startsWith('maps/_packs/'))).toBe(true)
    expect(keys(storage).filter((k) => k.startsWith('carmanah-maps.u'))).toEqual([])
  })

  it('removing someone with nothing on the phone, or twice, is not an error', async () => {
    const removePerson = loadScript()
    await expect(removePerson('u999')).resolves.toBeUndefined()
    await removePerson('u1')
    await expect(removePerson('u1')).resolves.toBeUndefined()
    expect(await databases()).toContain('carmanah-maps.u12')
  })

  it('refuses anything that is not a person, and touches nothing', async () => {
    const removePerson = loadScript()
    for (const id of ['', '_packs', '..', '../u1', 'u1/..', 'maps/u1', 'u1 ', 'u1.', 'carmanah-maps.u1']) {
      await expect(removePerson(id), JSON.stringify(id)).rejects.toThrow(/not an owner id/)
    }
    await expect(removePerson(12 as unknown as string)).rejects.toThrow(/not an owner id/)
    expect(await databases()).toEqual(['carmanah-maps', 'carmanah-maps.u1', 'carmanah-maps.u12'])
    expect(cap.paths()).toHaveLength(6)
    expect(keys(storage)).toHaveLength(9)
  })

  it('says what failed, finishes the other steps, and can be run again', async () => {
    const removePerson = loadScript()
    cap.failNext('rmdir', () => new Error('disk busy'))
    await expect(removePerson('u1')).rejects.toThrow(/u1.*files: disk busy/)
    // The database and settings went anyway.
    expect(await databases()).toEqual(['carmanah-maps', 'carmanah-maps.u12'])
    expect(keys(storage).some((k) => k.startsWith('carmanah-maps.u1.'))).toBe(false)
    cap.failNext('rmdir', () => undefined)
    await removePerson('u1')
    expect(cap.paths().some((p) => p.startsWith('maps/u1/'))).toBe(false)
    expect(cap.paths().filter((p) => p.startsWith('maps/u12/'))).toHaveLength(2)
  })
})
