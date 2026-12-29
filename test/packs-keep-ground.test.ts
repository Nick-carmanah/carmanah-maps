/**
 * An update of a fire's offline map never leaves the phone holding less
 * ground (docs/daily-fire-data.md §4): every tile of the old map is in the
 * new one, at every zoom the new one holds, however each was made. Real
 * maps are made here, cut from hosted archives (test/helpers/pmtiles-fixture.ts)
 * or fetched tile by tile, around ragged made-up fires, and their own tile
 * lists compared. Where the new map can't hold it all (part of the old one
 * lies outside the hosted maps), the old one stays.
 */
import 'fake-indexeddb/auto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { zxyToTileId } from 'pmtiles'
import { mockCapacitor } from './helpers/mock-capacitor'
import { makeArchive } from './helpers/pmtiles-fixture'
import { tileXToLon, tileYToLat, type LonLat } from '../src/lib/packs/area'
import type { PackManifest } from '../src/lib/packs/manifest'
import type { AreaRequest } from '../src/lib/packs/download'

type Req = Omit<AreaRequest, 'id'>

/** Every tile of an area at every zoom, parents whole, as a real BC-wide archive has them. */
function pyramid(z0: number, z1: number, x0: number, x1: number, y0: number, y1: number, head: number[] = []) {
  const out: { z: number; x: number; y: number; data: Uint8Array }[] = []
  for (let z = z0; z <= z1; z++) {
    const s = z1 - z
    for (let x = x0 >> s; x <= x1 >> s; x++) for (let y = y0 >> s; y <= y1 >> s; y++) out.push({ z, x, y, data: Uint8Array.from([...head, z, x % 251, y % 251]) })
  }
  return out
}
// Hosted archives: z14 tiles x 5280–5375, y 11360–11455, every parent; terrain to z12.
const BASEMAP = makeArchive(pyramid(4, 14, 5280, 5375, 11360, 11455), { leafSize: 500 })
const TERRAIN = makeArchive(pyramid(4, 12, 1320, 1343, 2840, 2863, [0x89, 0x50, 0x4e, 0x47]), { leafSize: 200, tileType: 2 })
const BUCKET = 'https://tiles.example.test/'
const READS = { gap: 256, max: 4096 }
const SMALL = {
  tileJsonUrl: 'https://tiles.openfreemap.org/planet',
  terrainUrl: (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
}

/** The bucket (Range reads) and the tile servers a small download uses. */
const network = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  if (url === SMALL.tileJsonUrl) return Response.json({ tiles: ['https://tiles.openfreemap.org/planet/b1/{z}/{x}/{y}.pbf'] })
  if (url.startsWith(BUCKET)) {
    const bytes = url.endsWith('b1.pmtiles') ? BASEMAP : TERRAIN
    const m = /^bytes=(\d+)-(\d+)$/.exec(new Headers(init?.headers).get('Range') ?? '')
    if (!m) return new Response(bytes.slice(), { headers: { ETag: '"v1"' } })
    const [start, end] = [+m[1], Math.min(+m[2], bytes.length - 1)]
    return new Response(bytes.slice(start, end + 1), { status: 206, headers: { ETag: '"v1"', 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } })
  }
  // Any tile, from OpenFreeMap or AWS: a few bytes of its own.
  const [z, x, y] = url.match(/(\d+)\/(\d+)\/(\d+)\.(pbf|png)$/)!.slice(1, 4).map(Number)
  return new Response(new Uint8Array([0x1a, z, x % 251, y % 251]))
}
const deps = { fetch: network as unknown as typeof fetch, wait: async () => {} }

afterEach(() => vi.unstubAllGlobals())

async function setup() {
  vi.resetModules()
  mockCapacitor().install()
  const download = await import('../src/lib/packs/download')
  const follow = await import('../src/lib/packs/follow')
  const { openSharedPackFiles } = await import('../src/lib/storage/files')
  const store = (await openSharedPackFiles())!
  return { download, follow, store }
}
type T = Awaited<ReturnType<typeof setup>>

/** A ragged fire around z14 tile (cx, cy), `r` tiles across, stretched east by `east`: points every few hundred metres, wobbling. */
function fire(cx: number, cy: number, r: number, east = 0, west = 0): LonLat[] {
  const out: LonLat[] = []
  for (let i = 0; i < 90; i++) {
    const a = (i / 90) * 2 * Math.PI
    const wob = 1 + 0.25 * Math.sin(a * 7) + 0.1 * Math.sin(a * 23)
    const dx = Math.cos(a) * r * wob + (Math.cos(a) > 0 ? Math.cos(a) * east : Math.cos(a) * west)
    const dy = Math.sin(a) * r * wob
    out.push([tileXToLon(cx + dx, 14), tileYToLat(cy + dy, 14)])
  }
  return out
}

const firesNow = (ring: LonLat[]) => ({
  points: { type: 'FeatureCollection' as const, features: [] },
  perimeters: { type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [[...ring, ring[0]]] }, properties: { FIRE_NUMBER: 'K10000' } }] },
  checkedAt: Date.now(),
})

let n = 0
/** A map cut from the hosted archives. */
async function hosted(t: T, req: Req) {
  const planned = await t.download.planCut({ id: `k10000-${++n}`, ...req }, { url: `${BUCKET}basemap/bc/b1.pmtiles`, build: 'b1' }, { url: `${BUCKET}terrain/bc/v1.pmtiles` }, deps, undefined, READS)
  const m = await t.download.runJob(planned.job, { store: t.store, deps, signal: new AbortController().signal, plans: planned.plans })
  return { m, planned }
}
/** A map fetched tile by tile. */
async function tileByTile(t: T, req: Req) {
  return t.download.downloadSmallArea({ id: `k10000-${++n}`, ...req }, { store: t.store, signal: new AbortController().signal, deps, ...SMALL })
}

/** The update of `old` for the fire as `now`: what the Offline maps sheet asks for. */
async function updateOf(t: T, old: PackManifest, now: LonLat[]) {
  const state = t.follow.fireAreaState(old, firesNow(now), Date.now())
  if (state?.kind !== 'grown') throw new Error(`expected grown, got ${state?.kind}`)
  return { ...t.follow.updateRequest(old, state), keep: await t.follow.keepTilesOf(t.store, old) }
}

/** Every tile of `old` that `next` lacks, at the zooms `next` holds, by source (from both maps' own directories). */
async function lacking(t: T, next: PackManifest, old: PackManifest): Promise<string[]> {
  const { tileIdToZxy } = await import('pmtiles')
  const a = await t.follow.keepTilesOf(t.store, old)
  const b = await t.follow.keepTilesOf(t.store, next)
  const out: string[] = []
  for (const source of ['basemap', 'terrain'] as const) {
    const f = next.files.find((x) => x.source === source)!
    const have = new Set(b[source])
    for (const id of a[source] ?? []) {
      const [z, x, y] = tileIdToZxy(id)
      if (z >= f.minzoom && z <= f.maxzoom && !have.has(id)) out.push(`${source} ${z}/${x}/${y}`)
    }
  }
  return out
}

const OLD = fire(5320, 11405, 6)
/** The fire later: its west edge mapped 3 tiles further east (smaller there), its east edge 9 tiles further out. */
const LATER = fire(5323, 11405, 6, 9, -3)

describe('every tile of the old map is in the update, at every zoom it holds', () => {
  it('old fetched tile by tile, update cut from the hosted maps', async () => {
    const t = await setup()
    const old = await tileByTile(t, { name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [OLD], bufferM: 1000 } })
    const { m: next, planned } = await hosted(t, await updateOf(t, old, LATER))
    expect(planned.keepMissing).toBe(0)
    expect(await lacking(t, next, old)).toEqual([])
    expect(await t.follow.removeReplaced(t.store, next)).toBe(true)
  })

  it('old cut from the hosted maps, update fetched tile by tile', async () => {
    const t = await setup()
    const { m: old } = await hosted(t, { name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [OLD], bufferM: 1000 } })
    const next = await tileByTile(t, await updateOf(t, old, LATER))
    expect(await lacking(t, next, old)).toEqual([])
    expect(await t.follow.removeReplaced(t.store, next)).toBe(true)
  })

  it('hosted to hosted, and the update updated again', async () => {
    const t = await setup()
    const { m: first } = await hosted(t, { name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [OLD], bufferM: 1000 } })
    const { m: second } = await hosted(t, await updateOf(t, first, LATER))
    expect(await lacking(t, second, first)).toEqual([])
    const { m: third } = await hosted(t, await updateOf(t, second, fire(5326, 11402, 6, 14, -6)))
    expect(await lacking(t, third, second)).toEqual([])
    expect(await lacking(t, third, first)).toEqual([])
  })
})

describe('when the new map can’t hold it all', () => {
  it('an old map reaching outside the hosted maps: the update says so, and the old map stays', async () => {
    const t = await setup()
    // Saved tile by tile right at the hosted maps' east edge (x 5375): part of it lies beyond.
    const edge = fire(5372, 11405, 5)
    const old = await tileByTile(t, { name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [edge], bufferM: 1000 } })
    const { m: next, planned } = await hosted(t, await updateOf(t, old, fire(5368, 11405, 5, 2, -4)))
    expect(planned.keepMissing).toBeGreaterThan(0)
    expect((await lacking(t, next, old)).length).toBeGreaterThan(0)
    // Not removed: both maps stay, and the update is marked done so nothing later removes it either.
    expect(await t.follow.removeReplaced(t.store, next)).toBe(false)
    expect(await t.store.read(`${old.id}/pack.json`)).not.toBeNull()
    expect(JSON.parse(await (await t.store.read(`${next.id}/replaced.json`))!.text())).toEqual({ replaces: old.id, outcome: 'kept', beside: [{ id: old.id, created: old.created }] })
    expect(await t.follow.finishReplacements(t.store)).toEqual([])
    expect(await t.store.read(`${old.id}/pack.json`)).not.toBeNull()
  })

  it('a tile missing from the new map, however it came to be: the old map stays', async () => {
    const t = await setup()
    const { m: old } = await hosted(t, { name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [OLD], bufferM: 1000 } })
    // An update cut around today's fire alone, without the old map's tiles (as before this check existed).
    const req = await updateOf(t, old, LATER)
    const { m: next } = await hosted(t, { ...req, keep: undefined, area: { rings: [LATER], bufferM: 1000 } })
    expect((await lacking(t, next, old)).length).toBeGreaterThan(0)
    expect(await t.follow.removeReplaced(t.store, next)).toBe(false)
    expect(await t.store.read(`${old.id}/pack.json`)).not.toBeNull()
    void zxyToTileId
  })
})
