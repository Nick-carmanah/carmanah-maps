/**
 * "Offline maps → My area" keeps nothing of the person on the shared list.
 *
 * Offline maps live in `maps/_packs/`, shared by everyone on the phone and
 * kept when a person is removed. A pack saved from one of the person's own
 * areas must not carry the shape they drew or the name they gave it: not in
 * pack.json, not in the download's job file while it runs, not in the
 * folder's name. And packs an older version saved that way are renamed in
 * place when the list is first read, without touching their map files.
 *
 * Saved end to end here (the small-area route, tile by tile, with the network
 * faked), with an obviously made-up name on the area, and every byte and
 * path written to the shared folder is read for that name and the shape.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LonLat } from '../src/lib/packs/area'
import { myAreaPackRequest, myAreaRequest, renamedMessage, uniqueName } from '../src/lib/packs/my-area'
import { mockCapacitor } from './helpers/mock-capacitor'
import { memoryOpfs } from './helpers/memory-opfs'

/** Drawn by a person: a notched block, with a notch vertex well inside its box. */
const DRAWN: LonLat[] = [
  [-121.61234, 50.21876],
  [-121.55432, 50.21876],
  [-121.55432, 50.25987],
  [-121.58765, 50.23456], // the notch: inside the box, on no edge of it
  [-121.61234, 50.25987],
]
/** Made up for this test: it must never reach the shared folder. */
const PRIVATE_NAME = 'Zz Madeup Private Place 7731'
const NOTCH = DRAWN[3]
const BOX_NAME = 'Area 50.239, -121.583'
const BOX: LonLat[] = [[-121.61234, 50.21876], [-121.55432, 50.21876], [-121.55432, 50.25987], [-121.61234, 50.25987]]

afterEach(() => vi.unstubAllGlobals())

async function setup() {
  vi.resetModules()
  const cap = mockCapacitor()
  cap.install()
  const { PackDownloads } = await import('../src/lib/packs/manager')
  const { PackRegistry } = await import('../src/lib/packs/registry')
  const { openSharedPackFiles } = await import('../src/lib/storage/files')
  const download = await import('../src/lib/packs/download')
  return { cap, PackDownloads, PackRegistry, openSharedPackFiles, download }
}

/** Every path and byte under the shared folder, as text. */
function sharedText(cap: ReturnType<typeof mockCapacitor>): string[] {
  return [...cap.files]
    .filter(([key]) => key.includes('/maps/_packs/'))
    .map(([key, bytes]) => `${key}\n${Buffer.from(bytes).toString('latin1')}`)
}

/** Neither the made-up name (as words, or as a folder name's slug) nor the notch. */
function expectNothingPersonal(texts: string[]) {
  for (const text of texts) {
    expect(text.toLowerCase()).not.toMatch(/madeup|private-place|private place|7731/)
    expect(text).not.toContain(String(NOTCH[0]).slice(0, 8)) // -121.587
    expect(text).not.toContain(String(NOTCH[1]).slice(0, 6)) // 50.234
  }
}

const network = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url === 'https://tiles.openfreemap.org/planet') return Response.json({ tiles: ['https://tiles.openfreemap.org/planet/b1/{z}/{x}/{y}.pbf'] })
  return new Response(new Uint8Array(url.includes('openfreemap') ? [0x1a, 0x02, 0x78, 0x01] : [0x89, 0x50, 0x4e, 0x47]))
})

describe('My area, saved as an offline map', () => {
  it('asks for the box around the area, named by where it is, whatever the area is called', () => {
    const r = myAreaRequest({ name: PRIVATE_NAME, coordinates: DRAWN }, 2000)
    expect(r.name).toBe(BOX_NAME)
    expect(r.area).toEqual({ rings: [BOX], bufferM: 2000 })
    expectNothingPersonal([JSON.stringify(r)])
  })

  it('writes neither the drawn shape nor its name anywhere in the shared folder, while it runs or after', async () => {
    const t = await setup()
    const registry = new t.PackRegistry(t.openSharedPackFiles)
    const store = (await registry.store())!
    const request = myAreaRequest({ name: PRIVATE_NAME, coordinates: DRAWN }, 0)
    const id = await new t.PackDownloads(registry, () => ({ fetch, wait: async () => {} })).freeId(request.name)
    const manifest = await t.download.downloadSmallArea(
      { id, ...request },
      {
        store,
        signal: new AbortController().signal,
        tileJsonUrl: 'https://tiles.openfreemap.org/planet',
        terrainUrl: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
        deps: { fetch: network as unknown as typeof fetch, wait: async () => {} },
      },
    )
    await registry.refresh()
    expect(manifest.name).toBe(BOX_NAME)
    expect(registry.packs.map((p) => p.name)).toEqual([BOX_NAME])
    // The outline stored is the box, nothing finer.
    expect(manifest.perimeter?.coordinates).toEqual([[BOX]])
    // Everything ever written there (the job file while it ran, the tiles, pack.json), and every path.
    const written = t.cap.calls
      .filter((c) => ['writeFile', 'appendFile', 'rename'].includes(c.method))
      .map((c) => {
        const data = typeof c.options.data === 'string' ? c.options.data : ''
        const text = c.options.encoding === 'utf8' ? data : Buffer.from(data, 'base64').toString('latin1')
        return `${String(c.options.path ?? c.options.from)} ${String(c.options.to ?? '')}\n${text}`
      })
    expect(written.length).toBeGreaterThan(2)
    expectNothingPersonal([...written, ...sharedText(t.cap)])
  })

  it('is how the Offline maps sheet asks for My area, with a name no other pack on the list has', () => {
    expect(myAreaPackRequest({ name: PRIVATE_NAME, coordinates: DRAWN }, 0, []).name).toBe(BOX_NAME)
    expect(myAreaPackRequest({ name: PRIVATE_NAME, coordinates: DRAWN }, 0, [BOX_NAME, 'Map view 50.239, -121.583']).name).toBe(`${BOX_NAME} (2)`)
    expect(uniqueName(BOX_NAME, [BOX_NAME, `${BOX_NAME} (2)`])).toBe(`${BOX_NAME} (3)`)
    const sheet = readFileSync(join(import.meta.dirname, '../src/components/OfflineMapsSheet.tsx'), 'utf8')
    const branch = sheet.slice(sheet.indexOf("if (choice === 'area') {"), sheet.indexOf('const b = map?.getBounds()'))
    expect(branch).toContain('return myAreaPackRequest({ name: f.name, coordinates:')
    expect(branch).toContain('takenNames())')
    expect(branch).not.toMatch(/name: f\.name \|\||f\.name,\s*area/)
  })
})

describe('"My area" packs an older version saved', () => {
  /** What an older version left: pack.json with the person's name and shape, in a folder named after it. */
  const OLD_ID = 'zz-madeup-private-place-7731-20261201'
  const OTHER_ID = 'zz-another-madeup-7731-20261203'
  const elsewhere = { type: 'MultiPolygon', coordinates: [[[[-119, 51], [-118.9, 51], [-118.9, 51.1], [-119, 51]]]] }
  const manifest = (id: string, name: string, extra: object = {}) => ({
    format: 'carmanah-pack',
    version: 1,
    id,
    name,
    created: '2026-12-01T18:00:00Z',
    bbox: [-121.64, 50.2, -121.52, 50.28],
    bufferKm: 2,
    perimeter: { type: 'MultiPolygon', coordinates: [[[...DRAWN, DRAWN[0]]]] },
    areaHa: 1310,
    files: [
      { name: 'basemap.pmtiles', source: 'basemap', format: 'mvt', minzoom: 6, maxzoom: 14, tiles: 23, bytes: 5, sha256: 'a'.repeat(64), attribution: 'x' },
      { name: 'terrain.pmtiles', source: 'terrain', format: 'png', minzoom: 6, maxzoom: 12, tiles: 8, bytes: 5, sha256: 'b'.repeat(64), attribution: 'y' },
    ],
    bytes: 10,
    attribution: 'x. y',
    madeBy: 'app',
    ...extra,
  })
  /** Everything in the shared folder before: packs of every kind, and downloads paused and still going. */
  const SEED: Record<string, string | object> = {
    [`${OLD_ID}/pack.json`]: manifest(OLD_ID, PRIVATE_NAME),
    [`${OLD_ID}/basemap.pmtiles`]: 'BASE1',
    [`${OLD_ID}/terrain.pmtiles`]: 'TERR1',
    [`${OTHER_ID}/pack.json`]: manifest(OTHER_ID, 'Zz Another Madeup 7731', { bbox: [-122, 49, -121.9, 49.1], perimeter: elsewhere }),
    [`${OTHER_ID}/basemap.pmtiles`]: 'BASE2',
    'k61067-20261201/pack.json': manifest('k61067-20261201', 'Made-up Fire (K61067)', { fireNumber: 'K61067', perimeter: elsewhere }),
    'map-view-50-100-121-500-20261201/pack.json': manifest('map-view-50-100-121-500-20261201', 'Map view 50.100, -121.500', { perimeter: null }),
    'ready-20261201/pack.json': manifest('ready-20261201', 'Ready-made BC', { madeBy: 'builder', perimeter: elsewhere }),
    // Downloads of someone's areas, from before: one paused 95% of the way, one still going in another tab.
    'zz-paused-madeup-7731-20261202/job.json': {
      id: 'zz-paused-madeup-7731-20261202', name: 'Zz Paused Madeup 7731', kind: 'cut', state: 'paused', bytesTotal: 100,
      created: '2026-12-02T00:00:00Z', area: { rings: [DRAWN], bufferM: 2000 }, files: [],
    },
    'zz-paused-madeup-7731-20261202/basemap.pmtiles.part': 'PART-95-PERCENT',
    'zz-running-madeup-7731-20261202/job.json': {
      id: 'zz-running-madeup-7731-20261202', name: 'Zz Running Madeup 7731', kind: 'small', state: 'running', wasRunning: true, bytesTotal: 0,
      created: '2026-12-02T00:00:00Z', area: { rings: [DRAWN], bufferM: 0 }, files: [],
    },
  }
  const asText = (data: string | object) => (typeof data === 'string' ? data : JSON.stringify(data))

  function seedPhone(cap: ReturnType<typeof mockCapacitor>) {
    for (const [path, data] of Object.entries(SEED)) cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${path}`, new TextEncoder().encode(asText(data)))
  }

  /** The pack list as a fresh page reads it. */
  async function pageLoad() {
    vi.resetModules()
    const { PackRegistry } = await import('../src/lib/packs/registry')
    const { openSharedPackFiles } = await import('../src/lib/storage/files')
    const registry = new PackRegistry(openSharedPackFiles)
    await registry.load()
    return registry
  }

  it('renames each in place and drops its outline; its folder, map files and every download stay exactly as they were', async () => {
    const t = await setup()
    seedPhone(t.cap)
    const registry = await pageLoad()
    expect(registry.packs.map((p) => [p.id, p.name]).sort()).toEqual([
      ['k61067-20261201', 'Made-up Fire (K61067)'],
      ['map-view-50-100-121-500-20261201', 'Map view 50.100, -121.500'],
      ['ready-20261201', 'Ready-made BC'],
      [OTHER_ID, 'Area 51.050, -118.950'],
      [OLD_ID, BOX_NAME],
    ])
    const converted = registry.packs.find((p) => p.id === OLD_ID)!
    expect(converted.perimeter).toBeNull()
    expect(converted.bbox).toEqual([-121.64, 50.2, -121.52, 50.28])
    expect(converted.files.map((f) => f.sha256)).toEqual(['a'.repeat(64), 'b'.repeat(64)])
    expect(registry.renamed).toEqual([
      { from: 'Zz Another Madeup 7731', to: 'Area 51.050, -118.950' },
      { from: PRIVATE_NAME, to: BOX_NAME },
    ])
    expect(renamedMessage(registry.renamed)).toBe(
      'Offline maps: 2 maps of your own areas are now listed by where they are, like "Area 51.050, -118.950". The maps themselves are unchanged.',
    )
    // Only the two pack.json files changed; nothing was moved, renamed or deleted.
    for (const [path, data] of Object.entries(SEED)) {
      if (path === `${OLD_ID}/pack.json` || path === `${OTHER_ID}/pack.json`) continue
      expect(new TextDecoder().decode(t.cap.file(`maps/_packs/${path}`)), path).toBe(asText(data))
    }
    // (The phone's store writes pack.json beside the old one, then swaps it in.)
    const touched = t.cap.calls
      .filter((c) => ['rename', 'deleteFile', 'rmdir'].includes(c.method))
      .map((c) => String(c.options.from ?? c.options.path))
      .filter((path) => !path.includes('/.probe'))
    expect(touched.every((path) => /\/pack\.json(\.writing)?$/.test(path))).toBe(true)
    // Nothing of the person in pack.json but its id, which is the folder's name (below).
    const { id: keptId, ...rest } = JSON.parse(new TextDecoder().decode(t.cap.file(`maps/_packs/${OLD_ID}/pack.json`))) as { id: string }
    expect(keptId).toBe(OLD_ID)
    expectNothingPersonal([JSON.stringify(rest)])
    // What stays, by design: the folder's name (renaming it would mean moving the map's files),
    // and the downloads, until they finish.
    expect(t.cap.file(`maps/_packs/${OLD_ID}/basemap.pmtiles`)).toBeDefined()
    expect(registry.jobs.map((j) => j.id).sort()).toEqual(['zz-paused-madeup-7731-20261202', 'zz-running-madeup-7731-20261202'])
    // A second start finds nothing more to do.
    expect((await pageLoad()).renamed).toEqual([])
  })

  it('says once, plainly, what one renamed map is called now', () => {
    expect(renamedMessage([])).toBeNull()
    expect(renamedMessage([{ from: 'North flank', to: BOX_NAME }])).toBe(
      `Offline maps: "North flank" is now listed as "${BOX_NAME}", named by where it is. The map itself is unchanged.`,
    )
  })

  describe('in the browser’s own file storage (OPFS)', () => {
    async function browser() {
      vi.resetModules()
      const opfs = memoryOpfs()
      opfs.install()
      for (const [path, data] of Object.entries(SEED)) opfs.put(`maps/_packs/${path}`, asText(data))
      return opfs
    }
    const pack = (opfs: ReturnType<typeof memoryOpfs>, id: string) => JSON.parse(opfs.text(`maps/_packs/${id}/pack.json`)!) as { name: string; perimeter: unknown }

    it('renames them the same way, and touches nothing else', async () => {
      const opfs = await browser()
      const registry = await pageLoad()
      expect(registry.packs.find((p) => p.id === OLD_ID)?.name).toBe(BOX_NAME)
      expect(opfs.writes.filter((w) => w.startsWith('maps/_packs/') && !w.includes('/.probe'))).toEqual([`maps/_packs/${OTHER_ID}/pack.json`, `maps/_packs/${OLD_ID}/pack.json`])
      expect(opfs.paths()).toEqual(Object.keys(SEED).map((p) => `maps/_packs/${p}`).sort())
      expect(opfs.text(`maps/_packs/${OLD_ID}/basemap.pmtiles`)).toBe('BASE1')
    })

    it('leaves a map whose pack.json can’t be written exactly as it was, and still renames the others', async () => {
      const opfs = await browser()
      opfs.failWrites((path) => path.includes(OLD_ID))
      const registry = await pageLoad()
      expect(pack(opfs, OLD_ID)).toMatchObject({ name: PRIVATE_NAME })
      expect(registry.packs.find((p) => p.id === OLD_ID)?.name).toBe(PRIVATE_NAME)
      expect(registry.packs.find((p) => p.id === OTHER_ID)?.name).toBe('Area 51.050, -118.950')
      expect(registry.renamed.map((r) => r.to)).toEqual(['Area 51.050, -118.950'])
      // The next start, with writing working again, finishes it.
      opfs.failWrites(null)
      expect((await pageLoad()).renamed).toEqual([{ from: PRIVATE_NAME, to: BOX_NAME }])
    })

    it('leaves a map whose pack.json can’t be read alone', async () => {
      const opfs = await browser()
      opfs.failReads((path) => path === `maps/_packs/${OLD_ID}/pack.json`)
      const registry = await pageLoad()
      expect(registry.renamed.map((r) => r.to)).toEqual(['Area 51.050, -118.950'])
      opfs.failReads(null)
      expect(pack(opfs, OLD_ID)).toMatchObject({ name: PRIVATE_NAME })
    })

    it('two tabs starting at once end with every map whole, renamed once', async () => {
      const opfs = await browser()
      vi.resetModules()
      const tabA = new (await import('../src/lib/packs/registry')).PackRegistry((await import('../src/lib/storage/files')).openSharedPackFiles)
      vi.resetModules()
      const tabB = new (await import('../src/lib/packs/registry')).PackRegistry((await import('../src/lib/storage/files')).openSharedPackFiles)
      await Promise.all([tabA.load(), tabB.load()])
      const after = await pageLoad()
      expect(after.packs.map((p) => p.id).sort()).toEqual(
        ['k61067-20261201', 'map-view-50-100-121-500-20261201', 'ready-20261201', OTHER_ID, OLD_ID].sort(),
      )
      expect(pack(opfs, OLD_ID)).toMatchObject({ name: BOX_NAME, perimeter: null })
      expect(opfs.text(`maps/_packs/${OLD_ID}/basemap.pmtiles`)).toBe('BASE1')
      expect(opfs.text(`maps/_packs/${OLD_ID}/terrain.pmtiles`)).toBe('TERR1')
      expect(opfs.paths()).toEqual(Object.keys(SEED).map((p) => `maps/_packs/${p}`).sort())
      expect(after.renamed).toEqual([])
    })
  })

  it('puts back a pack.json whose rewrite was cut short on the phone, so the map stays on the list', async () => {
    const t = await setup()
    // Stopped between deleting the old pack.json and renaming the new one in.
    const id = 'map-view-50-100-121-500-20261201'
    t.cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${id}/pack.json.writing`, new TextEncoder().encode(JSON.stringify(manifest(id, 'Map view 50.100, -121.500', { perimeter: null }))))
    t.cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${id}/basemap.pmtiles`, new TextEncoder().encode('BASE3'))
    t.cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${id}/terrain.pmtiles`, new TextEncoder().encode('TERR3'))
    // A stray copy that isn't this folder's pack is left alone.
    t.cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/stray-20261201/pack.json.writing`, new TextEncoder().encode(JSON.stringify(manifest('other-id', 'Map view 1.000, 2.000'))))
    const registry = await pageLoad()
    expect(registry.packs.map((p) => p.id)).toEqual([id])
    expect(t.cap.paths().filter((p) => p.includes(id))).toEqual([
      `maps/_packs/${id}/basemap.pmtiles`,
      `maps/_packs/${id}/pack.json`,
      `maps/_packs/${id}/terrain.pmtiles`,
    ])
    expect(t.cap.file('maps/_packs/stray-20261201/pack.json.writing')).toBeDefined()
  })

  it('doesn’t put a waiting pack.json back when a map file it lists is missing or short', async () => {
    const t = await setup()
    const put = (path: string, text: string) => t.cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${path}`, new TextEncoder().encode(text))
    const missing = 'map-view-1-000-2-000-20261201'
    put(`${missing}/pack.json.writing`, JSON.stringify(manifest(missing, 'Map view 1.000, 2.000', { perimeter: null })))
    put(`${missing}/basemap.pmtiles`, 'BASE4') // terrain.pmtiles is gone
    const short = 'map-view-3-000-4-000-20261201'
    put(`${short}/pack.json.writing`, JSON.stringify(manifest(short, 'Map view 3.000, 4.000', { perimeter: null })))
    put(`${short}/basemap.pmtiles`, 'BASE5')
    put(`${short}/terrain.pmtiles`, 'TER') // 3 of 5 bytes
    const registry = await pageLoad()
    expect(registry.packs).toEqual([])
    expect(t.cap.file(`maps/_packs/${missing}/pack.json.writing`)).toBeDefined()
    expect(t.cap.file(`maps/_packs/${short}/pack.json.writing`)).toBeDefined()
    expect(t.cap.file(`maps/_packs/${missing}/pack.json`)).toBeUndefined()
  })

  it('keeps the new pack.json when the phone’s rename fails after the old one was deleted, and puts it back at the next start', async () => {
    const t = await setup()
    seedPhone(t.cap)
    const id = 'k61067-20261201'
    vi.resetModules()
    const { openSharedPackFiles } = await import('../src/lib/storage/files')
    const store = (await openSharedPackFiles())!
    const next = { ...manifest(id, 'Made-up Fire (K61067)', { fireNumber: 'K61067', perimeter: null }), bufferKm: 5 }
    t.cap.failNext('rename', () => new Error('rename failed'))
    await expect(store.write(`${id}/pack.json`, [JSON.stringify(next)])).rejects.toThrow(/rename failed/)
    t.cap.failNext('rename', () => undefined)
    // The old pack.json is gone; the new one waits beside it.
    expect(t.cap.file(`maps/_packs/${id}/pack.json`)).toBeUndefined()
    expect(JSON.parse(new TextDecoder().decode(t.cap.file(`maps/_packs/${id}/pack.json.writing`)))).toMatchObject({ bufferKm: 5 })
    // Its map files are listed as 5 bytes each; give it the files it lists, as a real pack has.
    t.cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${id}/basemap.pmtiles`, new TextEncoder().encode('BASE6'))
    t.cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${id}/terrain.pmtiles`, new TextEncoder().encode('TERR6'))
    const registry = await pageLoad()
    expect(registry.packs.find((p) => p.id === id)).toMatchObject({ name: 'Made-up Fire (K61067)', bufferKm: 5 })
    expect(t.cap.file(`maps/_packs/${id}/pack.json.writing`)).toBeUndefined()
  })

  it('removes a finished download’s leftover job.json, with its old name and outline, once the pack is complete', async () => {
    const t = await setup()
    const put = (path: string, text: string) => t.cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${path}`, new TextEncoder().encode(text))
    const job = (id: string) => JSON.stringify({ id, name: PRIVATE_NAME, kind: 'cut', state: 'running', area: { rings: [DRAWN], bufferM: 0 }, files: [] })
    // Stopped after pack.json was written, before job.json was removed.
    const done = 'area-50-239-121-583-20261205'
    put(`${done}/pack.json`, JSON.stringify(manifest(done, BOX_NAME, { perimeter: null })))
    put(`${done}/basemap.pmtiles`, 'BASE7')
    put(`${done}/terrain.pmtiles`, 'TERR7')
    put(`${done}/job.json`, job(done))
    // The same, but a map file is missing: left as it is.
    const partial = 'area-1-000-2-000-20261205'
    put(`${partial}/pack.json`, JSON.stringify(manifest(partial, 'Area 1.000, 2.000', { perimeter: null })))
    put(`${partial}/basemap.pmtiles`, 'BASE8')
    put(`${partial}/job.json`, job(partial))
    await pageLoad()
    expect(t.cap.file(`maps/_packs/${done}/job.json`)).toBeUndefined()
    expect(t.cap.file(`maps/_packs/${done}/basemap.pmtiles`)).toBeDefined()
    expect(t.cap.file(`maps/_packs/${partial}/job.json`)).toBeDefined()
  })
})
