/**
 * "Offline maps → My area" keeps nothing of the person on the shared list.
 *
 * Offline maps live in `maps/_packs/`, shared by everyone on the phone and
 * kept when a person is removed. A pack saved from one of the person's own
 * areas must not carry the shape they drew or the name they gave it: not in
 * pack.json, not in the download's job file while it runs, not in the
 * folder's name. Saved here end to end (the small-area route, tile by tile,
 * with the network faked), and every byte written to the shared folder is
 * read for the name and the shape.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LonLat } from '../src/lib/packs/area'
import { myAreaRequest } from '../src/lib/packs/my-area'
import { mockCapacitor } from './helpers/mock-capacitor'

/** Drawn by a person: a notched block, with a notch vertex well inside its box. */
const DRAWN: LonLat[] = [
  [-121.61234, 50.21876],
  [-121.55432, 50.21876],
  [-121.55432, 50.25987],
  [-121.58765, 50.23456], // the notch: inside the box, on no edge of it
  [-121.61234, 50.25987],
]
afterEach(() => vi.unstubAllGlobals())

async function saveOffline(request: ReturnType<typeof myAreaRequest>) {
  vi.resetModules()
  const cap = mockCapacitor()
  cap.install()
  const { PackDownloads } = await import('../src/lib/packs/manager')
  const { PackRegistry } = await import('../src/lib/packs/registry')
  const { openSharedPackFiles } = await import('../src/lib/storage/files')
  const download = await import('../src/lib/packs/download')
  const registry = new PackRegistry(openSharedPackFiles)
  const store = (await registry.store())!
  const id = await new PackDownloads(registry, () => ({ fetch, wait: async () => {} })).freeId(request.name)
  const network = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url === 'https://tiles.openfreemap.org/planet') return Response.json({ tiles: ['https://tiles.openfreemap.org/planet/b1/{z}/{x}/{y}.pbf'] })
    return new Response(new Uint8Array(url.includes('openfreemap') ? [0x1a, 0x02, 0x78, 0x01] : [0x89, 0x50, 0x4e, 0x47]))
  })
  const manifest = await download.downloadSmallArea(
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
  // Everything ever written under the shared folder, as text, with its path.
  const written = cap.calls
    .filter((c) => ['writeFile', 'appendFile', 'rename'].includes(c.method))
    .map((c) => {
      const data = typeof c.options.data === 'string' ? c.options.data : ''
      const text = c.options.encoding === 'utf8' ? data : Buffer.from(data, 'base64').toString('latin1')
      return `${String(c.options.path)} ${String(c.options.to ?? '')}\n${text}`
    })
  return { id, manifest, registry, written, paths: cap.paths() }
}

const NOTCH = DRAWN[3]

describe('My area, saved as an offline map', () => {
  it('asks for the box around the area, named by where it is', () => {
    const r = myAreaRequest(DRAWN, 2000)
    expect(r.name).toBe('Area 50.239, -121.583')
    expect(r.area).toEqual({
      rings: [[[-121.61234, 50.21876], [-121.55432, 50.21876], [-121.55432, 50.25987], [-121.61234, 50.25987]]],
      bufferM: 2000,
    })
  })

  it('writes neither the drawn shape nor its name anywhere in the shared folder', async () => {
    const request = myAreaRequest(DRAWN, 0)
    const { id, manifest, registry, written, paths } = await saveOffline(request)

    expect(manifest.name).toBe('Area 50.239, -121.583')
    expect(registry.packs.map((p) => p.name)).toEqual(['Area 50.239, -121.583'])
    // The outline stored is the box, nothing finer.
    expect(manifest.perimeter?.coordinates).toEqual([[[[-121.61234, 50.21876], [-121.55432, 50.21876], [-121.55432, 50.25987], [-121.61234, 50.25987]]]])
    expect(manifest.bbox).toEqual([-121.61234, 50.21876, -121.55432, 50.25987])

    expect(id).not.toMatch(/henderson|forty/i)
    expect(paths.every((p) => p.startsWith(`maps/_packs/${id}/`))).toBe(true)
    expect(written.length).toBeGreaterThan(2) // the job file, the tiles, pack.json
    for (const text of written) {
      expect(text.toLowerCase()).not.toContain('henderson')
      expect(text).not.toContain(String(NOTCH[0]).slice(0, 8)) // -121.587
      expect(text).not.toContain(String(NOTCH[1]).slice(0, 6)) // 50.234
    }
  })

  it('is how the Offline maps sheet asks for My area', () => {
    const sheet = readFileSync(join(import.meta.dirname, '../src/components/OfflineMapsSheet.tsx'), 'utf8')
    const branch = sheet.slice(sheet.indexOf("if (choice === 'area') {"), sheet.indexOf('const b = map?.getBounds()'))
    expect(branch).toContain('return myAreaRequest(')
    expect(branch).not.toMatch(/f\.name/)
  })
})
