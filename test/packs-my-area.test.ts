/**
 * "Offline maps → My area" keeps nothing of the person on the shared list.
 *
 * Offline maps live in `maps/_packs/`, shared by everyone on the phone and
 * kept when a person is removed. A pack saved from one of the person's own
 * areas must not carry the shape they drew or the name they gave it: not in
 * pack.json, not in the download's job file while it runs, not in the
 * folder's name. And packs an older version saved that way are converted
 * when the list is first read.
 *
 * Saved end to end here (the small-area route, tile by tile, with the network
 * faked), with an obviously made-up name on the area, and every byte and
 * path written to the shared folder is read for that name and the shape.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LonLat } from '../src/lib/packs/area'
import { myAreaRequest, uniqueName } from '../src/lib/packs/my-area'
import { mockCapacitor } from './helpers/mock-capacitor'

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
    const sheet = readFileSync(join(import.meta.dirname, '../src/components/OfflineMapsSheet.tsx'), 'utf8')
    const branch = sheet.slice(sheet.indexOf("if (choice === 'area') {"), sheet.indexOf('const b = map?.getBounds()'))
    expect(branch).toContain('myAreaRequest({ name: f.name, coordinates:')
    expect(branch).toContain('uniqueName(r.name, takenNames())')
    expect(uniqueName(BOX_NAME, [])).toBe(BOX_NAME)
    expect(uniqueName(BOX_NAME, [BOX_NAME, `${BOX_NAME} (2)`])).toBe(`${BOX_NAME} (3)`)
  })
})

describe('"My area" packs an older version saved', () => {
  /** What an older version left in the shared folder: pack.json with the person's name and shape, in a folder named after it. */
  const OLD_ID = 'zz-madeup-private-place-7731-20261201'
  const oldManifest = (id: string, name: string, extra: object = {}) => ({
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
  const put = (cap: ReturnType<typeof mockCapacitor>, path: string, data: string | object) =>
    cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${path}`, new TextEncoder().encode(typeof data === 'string' ? data : JSON.stringify(data)))

  function seed(cap: ReturnType<typeof mockCapacitor>) {
    put(cap, `${OLD_ID}/pack.json`, oldManifest(OLD_ID, PRIVATE_NAME))
    put(cap, `${OLD_ID}/basemap.pmtiles`, 'BASE1')
    put(cap, `${OLD_ID}/terrain.pmtiles`, 'TERR1')
    // Kept as they are: a fire's pack, a "This view" pack, a ready-made one.
    const elsewhere = { type: 'MultiPolygon', coordinates: [[[[-119, 51], [-118.9, 51], [-118.9, 51.1], [-119, 51]]]] }
    put(cap, 'k61067-20261201/pack.json', oldManifest('k61067-20261201', 'Made-up Fire (K61067)', { fireNumber: 'K61067', perimeter: elsewhere }))
    put(cap, 'map-view-50-100-121-500-20261201/pack.json', oldManifest('map-view-50-100-121-500-20261201', 'Map view 50.100, -121.500', { perimeter: null }))
    put(cap, 'ready-20261201/pack.json', oldManifest('ready-20261201', 'Ready-made BC', { madeBy: 'builder', perimeter: elsewhere }))
    // A paused download of someone's area, from before, with part of a file; and a paused fire download.
    put(cap, 'zz-other-madeup-private-7731-20261202/job.json', {
      id: 'zz-other-madeup-private-7731-20261202', name: 'Zz Other Madeup Private 7731', kind: 'cut', state: 'paused', bytesTotal: 99,
      created: '2026-12-02T00:00:00Z', area: { rings: [DRAWN], bufferM: 2000 }, files: [],
    })
    put(cap, 'zz-other-madeup-private-7731-20261202/basemap.pmtiles.part', 'PART')
    put(cap, 'k70001-20261202/job.json', {
      id: 'k70001-20261202', name: 'Other Fire (K70001)', fireNumber: 'K70001', kind: 'cut', state: 'paused', bytesTotal: 99,
      created: '2026-12-02T00:00:00Z', area: { rings: [[[-120, 50], [-119.9, 50], [-119.9, 50.1]]], bufferM: 0 }, files: [],
    })
  }

  it('turns each into the box, named by where it is, its map files moved with it; drops a paused one; leaves the rest', async () => {
    const t = await setup()
    seed(t.cap)
    const registry = new t.PackRegistry(t.openSharedPackFiles)
    await registry.load()
    expect(registry.packs.map((p) => [p.id, p.name]).sort()).toEqual([
      ['area-50-239-121-583-20261201', BOX_NAME],
      ['k61067-20261201', 'Made-up Fire (K61067)'],
      ['map-view-50-100-121-500-20261201', 'Map view 50.100, -121.500'],
      ['ready-20261201', 'Ready-made BC'],
    ])
    const converted = registry.packs.find((p) => p.name === BOX_NAME)!
    expect(converted.perimeter?.coordinates).toEqual([[BOX]])
    expect(converted.bbox).toEqual([-121.64, 50.2, -121.52, 50.28])
    expect(converted.files.map((f) => f.sha256)).toEqual(['a'.repeat(64), 'b'.repeat(64)])
    expect(new TextDecoder().decode(t.cap.file(`maps/_packs/${converted.id}/basemap.pmtiles`))).toBe('BASE1')
    expect(new TextDecoder().decode(t.cap.file(`maps/_packs/${converted.id}/terrain.pmtiles`))).toBe('TERR1')
    // The paused download of someone's area is gone; the fire's is kept.
    expect(registry.jobs.map((j) => j.id)).toEqual(['k70001-20261202'])
    expectNothingPersonal(sharedText(t.cap))
    expect(t.cap.paths().filter((p) => p.includes('.moving'))).toEqual([])
  })

  it('finishes a conversion a stop cut short, at the next start', async () => {
    const t = await setup()
    seed(t.cap)
    // Stopped after the note and one file moved: the old pack.json, with the name, is still there.
    const id = 'area-50-239-121-583-20261201'
    const manifest = { ...oldManifest(id, BOX_NAME), perimeter: { type: 'MultiPolygon', coordinates: [[BOX]] }, areaHa: 1700 }
    put(t.cap, `${id}/.moving`, { from: OLD_ID, manifest })
    t.cap.files.set(`LIBRARY_NO_CLOUD/maps/_packs/${id}/basemap.pmtiles`, t.cap.files.get(`LIBRARY_NO_CLOUD/maps/_packs/${OLD_ID}/basemap.pmtiles`)!)
    t.cap.files.delete(`LIBRARY_NO_CLOUD/maps/_packs/${OLD_ID}/basemap.pmtiles`)
    const registry = new t.PackRegistry(t.openSharedPackFiles)
    await registry.load()
    expect(registry.packs.filter((p) => p.name.startsWith('Area')).map((p) => p.id)).toEqual([id])
    expect(t.cap.paths().filter((p) => p.startsWith(`maps/_packs/${id}/`))).toEqual([
      `maps/_packs/${id}/basemap.pmtiles`,
      `maps/_packs/${id}/pack.json`,
      `maps/_packs/${id}/terrain.pmtiles`,
    ])
    expectNothingPersonal(sharedText(t.cap))
  })
})
