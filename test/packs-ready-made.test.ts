// @vitest-environment jsdom
/**
 * A ready-made map (a whole pack from the bucket) keeps its own name, so it
 * can't start where something the offline maps list shows already is: a map
 * saved under that name, or a download in the list (docs/daily-fire-data.md
 * §4). But a job file the list wouldn't show (empty, broken, naming another
 * folder: a first write cut short by a full phone or a stop) is no download,
 * and must not lock the map out. In the website's own file storage (OPFS, in
 * memory: test/helpers/memory-opfs.ts), where a file being written exists,
 * empty, from the moment it is created. The pack and the bucket are made up.
 */
import 'fake-indexeddb/auto'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { memoryOpfs } from './helpers/memory-opfs'
import { makeArchive } from './helpers/pmtiles-fixture'

const ID = 'k10000-20261118'
const BUCKET = 'https://tiles.example.test/'
const PACK_URL = `${BUCKET}packs/${ID}/pack.json`
const BASEMAP = makeArchive([{ z: 6, x: 10, y: 21, data: Uint8Array.from([1, 2, 3]) }, { z: 7, x: 20, y: 43, data: Uint8Array.from([4, 5, 6]) }])
const TERRAIN = makeArchive([{ z: 6, x: 10, y: 21, data: Uint8Array.from([0x89, 0x50, 0x4e, 0x47]) }], { tileType: 2 })
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const MANIFEST = {
  format: 'carmanah-pack',
  version: 1,
  id: ID,
  name: 'Madeup Creek (ready-made)',
  fireNumber: 'K10000',
  created: '2026-11-18T12:00:00Z',
  bbox: [-122, 50, -121, 51],
  bufferKm: 0,
  perimeter: null,
  areaHa: 0,
  files: [
    { name: 'basemap.pmtiles', source: 'basemap', format: 'mvt', minzoom: 6, maxzoom: 7, tiles: 2, bytes: BASEMAP.length, sha256: sha(BASEMAP), attribution: 'made up' },
    { name: 'terrain.pmtiles', source: 'terrain', format: 'png', encoding: 'terrarium', minzoom: 6, maxzoom: 6, tiles: 1, bytes: TERRAIN.length, sha256: sha(TERRAIN), attribution: 'made up' },
  ],
  bytes: BASEMAP.length + TERRAIN.length,
  attribution: 'made up',
  madeBy: 'builder',
}
/** The bucket: the pack's pack.json, and its files by Range. */
const network = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  if (url === PACK_URL) return Response.json(MANIFEST)
  const bytes = url.endsWith('basemap.pmtiles') ? BASEMAP : url.endsWith('terrain.pmtiles') ? TERRAIN : null
  if (!bytes) return new Response('NoSuchKey', { status: 404 })
  const m = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range') ?? '')
  if (!m) return new Response(bytes.slice(), { headers: { ETag: '"v1"' } })
  const [start, end] = [+m[1], Math.min(+m[2], bytes.length - 1)]
  return new Response(bytes.slice(start, end + 1), { status: 206, headers: { ETag: '"v1"', 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } })
}
const deps = { fetch: network as unknown as typeof fetch, wait: async () => {} }
const JOB = `maps/_packs/${ID}/job.json`

let opfs: ReturnType<typeof memoryOpfs>
beforeEach(() => {
  vi.resetModules()
  opfs = memoryOpfs()
  opfs.install()
})
afterEach(() => vi.unstubAllGlobals())

/** The website: its list, its downloads, and the ready-made map planned from the bucket. */
async function browser() {
  const { PackRegistry } = await import('../src/lib/packs/registry')
  const { PackDownloads, onList } = await import('../src/lib/packs/manager')
  const { planWhole } = await import('../src/lib/packs/download')
  const { openSharedPackFiles } = await import('../src/lib/storage/files')
  const registry = new PackRegistry(openSharedPackFiles)
  const failed: string[] = []
  const downloads = new PackDownloads(registry, () => deps, () => {}, (_name, message) => void failed.push(message))
  /** Download it, as Download in the Ready-made list does: resolves when it ends; rejects if it doesn't start. */
  const download = async () => {
    const planned = await planWhole(PACK_URL, deps)
    let ended!: Promise<void>
    await onList((registered) => (ended = downloads.start(planned, registered)))
    await ended
  }
  const saved = async () => {
    await registry.refresh()
    return registry.packs.map((p) => p.id)
  }
  return { registry, downloads, download, saved, failed }
}

describe('a job file the list wouldn’t show doesn’t lock a ready-made map out', () => {
  it('its first job write fails (the phone full): the file is left empty; with space again, the same map downloads', async () => {
    const t = await browser()
    opfs.failWrites((path) => path === JOB)
    await t.download()
    expect(t.failed).toHaveLength(1)
    expect(opfs.text(JOB)).toBe('')
    expect(await t.saved()).toEqual([])
    opfs.failWrites(null)
    await t.download()
    expect(await t.saved()).toEqual([ID])
    expect(opfs.text(JOB)).toBeUndefined()
  })

  it('an empty job file left by a tile-by-tile or cut download under the same name: it downloads', async () => {
    const t = await browser()
    opfs.put(JOB, '')
    await t.download()
    expect(await t.saved()).toEqual([ID])
  })

  it('a job file that is broken, with a part file beside it, or that names another folder: it downloads, whole', async () => {
    for (const job of ['{"id":"k10000-20261118","sta', JSON.stringify({ id: 'k10000-20261117', name: 'Another', state: 'paused' })]) {
      vi.resetModules()
      opfs = memoryOpfs()
      opfs.install()
      const t = await browser()
      opfs.put(JOB, job)
      opfs.put(`maps/_packs/${ID}/basemap.pmtiles.part`, new Uint8Array([9, 9, 9, 9]))
      await t.download()
      expect([job, t.failed, await t.saved()]).toEqual([job, [], [ID]])
      expect(opfs.paths().filter((p) => p.startsWith(`maps/_packs/${ID}/`))).toEqual([`maps/_packs/${ID}/basemap.pmtiles`, `maps/_packs/${ID}/pack.json`, `maps/_packs/${ID}/terrain.pmtiles`])
    }
  })
})

describe('what does keep a ready-made map from starting, said truly', () => {
  it('a download in the list under that name: refused, and its job and parts left as they are', async () => {
    const t = await browser()
    const job = JSON.stringify({ id: ID, name: 'Madeup Creek (cut)', bytesTotal: 100, state: 'paused', kind: 'cut', files: [] })
    opfs.put(JOB, job)
    opfs.put(`maps/_packs/${ID}/basemap.pmtiles.part`, new Uint8Array([1, 2, 3]))
    const before = opfs.paths().map((p) => [p, opfs.text(p)])
    await expect(t.download()).rejects.toThrow(/^A download in the list has the same name as Madeup Creek \(ready-made\): resume or delete it there first\.$/)
    expect(opfs.paths().map((p) => [p, opfs.text(p)])).toEqual(before)
    expect(t.registry.jobs.map((j) => j.id)).toEqual([ID])
  })

  it('reading its folder fails: not started, and said so (not "in the list", not "already saved"); once it reads, it downloads', async () => {
    const t = await browser()
    opfs.put(JOB, '')
    for (const file of ['job.json', 'pack.json']) {
      opfs.failReads((path) => path === `maps/_packs/${ID}/${file}`)
      if (file === 'pack.json') opfs.put(`maps/_packs/${ID}/pack.json`, '{}')
      const err = await t.download().then(
        () => null,
        (e: Error) => e.message,
      )
      expect([file, err]).toEqual([file, 'Couldn’t check whether Madeup Creek (ready-made) is already on this browser: reading its folder failed. Try again.'])
    }
    opfs.failReads(null)
    await t.download()
    expect(await t.saved()).toEqual([ID])
  })
})
