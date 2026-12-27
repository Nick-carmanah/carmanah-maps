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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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

/**
 * One person's database as the map page leaves it: a pin, and a track being
 * recorded (`recording/<id>` and its pages, and the single
 * `track-recording` record of the first builds that kept one).
 */
async function seedOwner(who: string) {
  const open = indexedDB.open(`carmanah-maps.${who}`, 2)
  open.onupgradeneeded = () => {
    open.result.createObjectStore('features', { keyPath: 'id' })
    open.result.createObjectStore('kv')
  }
  const db = await req(open)
  const tx = db.transaction(['features', 'kv'], 'readwrite')
  tx.objectStore('features').put({ id: `pin-${who}`, kind: 'pin', name: `Pin of ${who}` })
  tx.objectStore('kv').put({ id: `r-${who}`, startedAt: 1 }, `recording/r-${who}`)
  tx.objectStore('kv').put([[-120.3, 50.6, 1]], `recording/r-${who}/0`)
  tx.objectStore('kv').put({ points: [] }, 'track-recording')
  await new Promise((done, fail) => {
    tx.oncomplete = done
    tx.onerror = () => fail(tx.error)
  })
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

/**
 * The crew app's page: Capacitor (unless `capacitor` says otherwise),
 * localStorage, no signal, and only this script.
 */
function loadScript(capacitor: 'app' | 'no Filesystem' | 'none' = 'app'): RemovePerson {
  vi.stubGlobal('localStorage', storage)
  if (capacitor === 'app') cap.install()
  // The store app's Capacitor, built without the Filesystem plugin.
  if (capacitor === 'no Filesystem') {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true, convertFileSrc: (s: string) => s, Plugins: {}, PluginHeaders: [{ name: 'Share' }] })
  }
  vi.stubGlobal('fetch', async (url: unknown) => {
    fetches.push(String(url))
    throw new TypeError('Network request failed (no signal)')
  })
  delete (globalThis as { carmanahMapsRemovePerson?: unknown }).carmanahMapsRemovePerson
  new Function(script)()
  return (globalThis as unknown as { carmanahMapsRemovePerson: RemovePerson }).carmanahMapsRemovePerson
}

const file = (path: string, text: string) => cap.files.set(`LIBRARY_NO_CLOUD/${path}`, new TextEncoder().encode(text))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

beforeEach(async () => {
  for (const name of await databases()) await req(indexedDB.deleteDatabase(name!))
  storage = memoryStorage()
  cap = mockCapacitor()
  fetches.length = 0
  for (const who of ['u1', 'u12']) {
    await seedOwner(who)
    file(`maps/${who}/library/originals/map.pdf`, `pdf of ${who}`)
    file(`maps/${who}/library/tiles/m1.pmtiles`, `tiles of ${who}`)
    storage.setItem(`carmanah-maps.${who}.units`, '{"distance":"metric"}')
    storage.setItem(`carmanah-maps.${who}.theme`, 'sunlight')
    storage.setItem(`carmanah-maps.${who}.recent-positions`, '[[-120.3,50.6]]')
    // A track's last points, kept as Maps left the screen; a discard whose removal failed; and the bare key of earlier builds.
    storage.setItem(`carmanah-maps.${who}.track-tail.r-${who}.page1`, '[[-120.3,50.6,2]]')
    storage.setItem(`carmanah-maps.${who}.track-gone.r-old-${who}`, '1')
    storage.setItem(`carmanah-maps.${who}.track-tail`, '[]')
  }
  // Shared by everyone on the phone: the old live-fire cache, the daily fire data (docs/daily-fire-data.md) and offline maps.
  await seedDb('carmanah-maps', 'kv', { fetchedAt: 1 }, 'livefires')
  await seedDb('carmanah-feeds', 'days', { feed: 'fires', day: '2026-07-01', fetchedAt: 1, data: [] }, 'fires/2026-07-01')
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

    expect(await databases()).toEqual(['carmanah-feeds', 'carmanah-maps', 'carmanah-maps.u12'])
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
      'carmanah-maps.u12.track-gone.r-old-u12',
      'carmanah-maps.u12.track-tail',
      'carmanah-maps.u12.track-tail.r-u12.page1',
      'carmanah-maps.u12.units',
      'carmanah.mapsContext.v1',
    ])
    expect(await readAll('carmanah-maps.u12', 'features')).toEqual([{ id: 'pin-u12', kind: 'pin', name: 'Pin of u12' }])
    // Person 12's track being recorded is all still there.
    expect(await readAll('carmanah-maps.u12', 'kv')).toHaveLength(3)
    expect(await readAll('carmanah-maps', 'kv')).toEqual([{ fetchedAt: 1 }])
    expect(await readAll('carmanah-feeds', 'days')).toEqual([{ feed: 'fires', day: '2026-07-01', fetchedAt: 1, data: [] }])
    expect(fetches).toEqual([])
  })

  it('then removes person 12 the same way, leaving only what is shared', async () => {
    const removePerson = loadScript()
    await removePerson('u1')
    await removePerson('u12')
    expect(await databases()).toEqual(['carmanah-feeds', 'carmanah-maps'])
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
    expect(await databases()).toEqual(['carmanah-feeds', 'carmanah-maps', 'carmanah-maps.u1', 'carmanah-maps.u12'])
    expect(cap.paths()).toHaveLength(6)
    expect(keys(storage)).toHaveLength(15)
  })

  it('says what failed, finishes the other steps, and can be run again', async () => {
    const removePerson = loadScript()
    cap.failNext('rmdir', () => new Error('disk busy'))
    await expect(removePerson('u1')).rejects.toThrow(/u1.*files: disk busy/)
    // The database and settings went anyway.
    expect(await databases()).toEqual(['carmanah-feeds', 'carmanah-maps', 'carmanah-maps.u12'])
    expect(keys(storage).some((k) => k.startsWith('carmanah-maps.u1.'))).toBe(false)
    cap.failNext('rmdir', () => undefined)
    await removePerson('u1')
    expect(cap.paths().some((p) => p.startsWith('maps/u1/'))).toBe(false)
    expect(cap.paths().filter((p) => p.startsWith('maps/u12/'))).toHaveLength(2)
  })

  it('in the store app without Capacitor Filesystem, says the files are still there, and finishes once it can', async () => {
    const removePerson = loadScript('no Filesystem')
    await expect(removePerson('u1')).rejects.toThrow(/u1.*files: the phone's file storage can't be reached/)
    // Their database and settings went; their files are still on the phone, so the call failed.
    expect(await databases()).toEqual(['carmanah-feeds', 'carmanah-maps', 'carmanah-maps.u12'])
    expect(keys(storage).some((k) => k.startsWith('carmanah-maps.u1.'))).toBe(false)
    expect(cap.paths().filter((p) => p.startsWith('maps/u1/'))).toHaveLength(2)
    // Run again with Filesystem there: done.
    vi.unstubAllGlobals()
    await loadScript('app')('u1')
    expect(cap.paths().some((p) => p.startsWith('maps/u1/'))).toBe(false)
  })

  it('on an iPhone page of the store app where /capacitor.js hasn’t loaded, says to load it', async () => {
    vi.stubGlobal('location', { protocol: 'capacitor:', hostname: 'localhost', href: 'capacitor://localhost/' })
    const removePerson = loadScript('none')
    await expect(removePerson('u1')).rejects.toThrow(/files: the phone's file storage can't be reached: load \/capacitor\.js before this script/)
  })

  it('on any page that isn’t http or https (an app’s own scheme) without Capacitor, says the same', async () => {
    vi.stubGlobal('location', { protocol: 'carmanah:', hostname: 'app', href: 'carmanah://app/' })
    const removePerson = loadScript('none')
    await expect(removePerson('u1')).rejects.toThrow(/load \/capacitor\.js before this script/)
  })

  it('on an Android page of the store app where Capacitor isn’t there, says the same', async () => {
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'localhost', href: 'https://localhost/' })
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 9; wv) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36' })
    const removePerson = loadScript('none')
    await expect(removePerson('u1')).rejects.toThrow(/load \/capacitor\.js before this script/)
  })

  it('on the website, removes the person’s files from the browser’s own storage (OPFS) and only theirs', async () => {
    const opfs = memoryOpfs({ maps: { u1: { 'library/map.pdf': 'pdf of u1' }, u12: { 'library/map.pdf': 'pdf of u12' }, _packs: { 'k1/pack.json': '{}' } } })
    vi.stubGlobal('location', { protocol: 'https:', hostname: 'maps.example.test', href: 'https://maps.example.test/' })
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh) Chrome/131.0', storage: { getDirectory: async () => opfs.root } })
    const removePerson = loadScript('none')
    await removePerson('u1')
    expect(opfs.paths()).toEqual(['maps/_packs/k1/pack.json', 'maps/u12/library/map.pdf'])
    expect(await databases()).toEqual(['carmanah-feeds', 'carmanah-maps', 'carmanah-maps.u12'])
  })

  it('when another page holds the person’s database, says so after 10 s, and the database goes once that page lets go', async () => {
    const removePerson = loadScript()
    // An old tab of the map, open as u1, that doesn't let go when asked.
    const holder = await req(indexedDB.open('carmanah-maps.u1'))
    holder.onversionchange = () => {}
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const result = removePerson('u1').then(() => 'resolved', (err: Error) => err.message)
    await vi.waitFor(async () => {
      await vi.advanceTimersByTimeAsync(1000)
      expect(await Promise.race([result, Promise.resolve('pending')])).not.toBe('pending')
    })
    expect(await result).toMatch(/database: another open page is still using this data/)
    // Files and settings went anyway.
    expect(cap.paths().some((p) => p.startsWith('maps/u1/'))).toBe(false)
    expect(keys(storage).some((k) => k.startsWith('carmanah-maps.u1.'))).toBe(false)
    vi.useRealTimers()
    holder.close()
    await vi.waitFor(async () => expect(await databases()).toEqual(['carmanah-feeds', 'carmanah-maps', 'carmanah-maps.u12']))
  })

  it('with a map page open as person 1 and recording: the page lets go and writes nothing more, and what it wrote on the way out goes too', async () => {
    // The map page, as its own page: the app's own storage code, open as u1.
    vi.stubGlobal('localStorage', storage)
    storage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: 'u1' }))
    vi.resetModules()
    const page = {
      db: await import('../src/lib/storage/owner-db'),
      prefs: await import('../src/lib/storage/prefs'),
      owner: await import('../src/lib/storage/owner'),
    }
    await page.db.openOwnerDb('u1')
    page.prefs.writeOwnerPref('track-tail.r-u1.page2', '[[-120.3,50.6,3]]')
    expect(storage.getItem('carmanah-maps.u1.track-tail.r-u1.page2')).not.toBeNull()
    // The page, closing as the database is deleted, writes one more setting after the first sweep.
    const removeItem = storage.removeItem.bind(storage)
    let late = false
    storage.removeItem = (key: string) => {
      removeItem(key)
      if (!late && key.startsWith('carmanah-maps.u1.')) {
        late = true
        storage.setItem('carmanah-maps.u1.track-tail.r-u1.late', '[[-120.3,50.6,4]]')
      }
    }
    // The crew app's page removes person 1.
    await loadScript()('u1')
    expect(late).toBe(true)
    // The map page let go when told the database was being deleted, and writes nothing more of u1's.
    expect(page.owner.ownerReleased('u1')).toBe(true)
    page.prefs.writeOwnerPref('track-tail.r-u1.page3', '[[-120.3,50.6,5]]')
    expect(keys(storage).filter((k) => k.startsWith('carmanah-maps.u1.'))).toEqual([])
    expect(await databases()).toEqual(['carmanah-feeds', 'carmanah-maps', 'carmanah-maps.u12'])
    expect(keys(storage).filter((k) => k.startsWith('carmanah-maps.u12.'))).toHaveLength(6)
  })

})

/** Just enough of the browser's own file storage (OPFS) for removing a folder. */
function memoryOpfs(tree: Record<string, unknown>) {
  type Node = { kind: 'directory'; children: Map<string, Node> } | { kind: 'file' }
  const dir = (): Node & { kind: 'directory' } => ({ kind: 'directory', children: new Map() })
  const top = dir()
  const add = (at: Node & { kind: 'directory' }, path: string[]) => {
    const [head, ...rest] = path
    if (!rest.length) return void at.children.set(head, { kind: 'file' })
    if (!at.children.has(head)) at.children.set(head, dir())
    add(at.children.get(head) as Node & { kind: 'directory' }, rest)
  }
  for (const [first, files] of Object.entries(tree)) {
    for (const [owner, inside] of Object.entries(files as Record<string, Record<string, string>>)) {
      for (const path of Object.keys(inside)) add(top, [first, owner, ...path.split('/')])
    }
  }
  const handle = (node: Node & { kind: 'directory' }): unknown => ({
    kind: 'directory',
    async getDirectoryHandle(name: string) {
      const child = node.children.get(name)
      if (!child) throw new DOMException(`${name} not found`, 'NotFoundError')
      if (child.kind !== 'directory') throw new DOMException(`${name} is a file`, 'TypeMismatchError')
      return handle(child)
    },
    async removeEntry(name: string, opts?: { recursive?: boolean }) {
      const child = node.children.get(name)
      if (!child) throw new DOMException(`${name} not found`, 'NotFoundError')
      if (child.kind === 'directory' && child.children.size && !opts?.recursive) throw new DOMException('not empty', 'InvalidModificationError')
      node.children.delete(name)
    },
  })
  const paths = (node: Node, prefix: string): string[] =>
    node.kind === 'file' ? [prefix] : [...node.children].flatMap(([name, child]) => paths(child, prefix ? `${prefix}/${name}` : name))
  return { root: handle(top), paths: () => paths(top, '').sort() }
}
