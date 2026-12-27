/**
 * Offline maps that follow their fire (src/lib/packs/follow.ts): a map saved
 * from a fire, against that fire's perimeter today. Covered, grown past the
 * map (by how much, and whether the fire itself is outside it), out, or not
 * known. Made-up fires and maps; no network.
 */
import { describe, expect, it } from 'vitest'
import type { Feature } from 'geojson'
import { fireAreaState, type FiresNow } from '../src/lib/packs/follow'
import { areaBbox, ringsHectares, type LonLat } from '../src/lib/packs/area'
import { perimeterOf, type PackManifest } from '../src/lib/packs/manifest'
import { squareRing } from './helpers/fake-bcws'

const NOW = Date.parse('2026-08-15T18:00:00Z')
const open = (ring: LonLat[]) => ring.slice(0, -1)

/** A map saved on Aug 10 around a 10 km square fire, plus 5 km, 10 MB. */
function savedMap(ring: LonLat[], extra: Partial<PackManifest> = {}): PackManifest {
  const rings = [open(ring)]
  return {
    format: 'carmanah-pack',
    version: 1,
    id: 'k10001-20260810',
    name: 'Madeup Creek (K10001)',
    fireNumber: 'K10001',
    created: '2026-08-10T18:00:00Z',
    bbox: areaBbox({ rings, bufferM: 5000 }),
    bufferKm: 5,
    perimeter: perimeterOf(rings),
    areaHa: Math.round(ringsHectares(rings)),
    files: [
      { name: 'basemap.pmtiles', source: 'basemap', format: 'mvt', minzoom: 6, maxzoom: 14, tiles: 400, bytes: 4_000_000, sha256: 'a'.repeat(64), attribution: '' },
      { name: 'terrain.pmtiles', source: 'terrain', format: 'png', minzoom: 6, maxzoom: 12, tiles: 40, bytes: 6_000_000, sha256: 'b'.repeat(64), attribution: '' },
    ],
    bytes: 10_000_000,
    attribution: '',
    madeBy: 'app',
    ...extra,
  }
}

function today(rings: LonLat[][], opts: { checkedAt?: number; point?: boolean; number?: string } = {}): FiresNow {
  const number = opts.number ?? 'K10001'
  const perimeters: Feature[] = rings.map((r) => ({ type: 'Feature', geometry: { type: 'Polygon', coordinates: [r] }, properties: { FIRE_NUMBER: number } }))
  const points: Feature[] = opts.point ? [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-121.5, 50.5] }, properties: { FIRE_NUMBER: number } }] : []
  return { points: { type: 'FeatureCollection', features: points }, perimeters: { type: 'FeatureCollection', features: perimeters }, checkedAt: opts.checkedAt ?? NOW - 3600_000 }
}

const FIRE = squareRing(-121.5, 50.5, 10)
/** The same fire's edge as BCWS has it today: a point every 25 m and a wobble of up to 10 m. */
const FIRE_TODAY = squareRing(-121.5, 50.5, 10, 25).map(([x, y], i) => [x + Math.sin(i) * 0.00014, y + Math.cos(i) * 0.00009] as LonLat)
FIRE_TODAY[FIRE_TODAY.length - 1] = FIRE_TODAY[0]

/** The square grown east by `km`. */
function grownEast(km: number): LonLat[] {
  const dLon = km / (111.32 * Math.cos((50.5 * Math.PI) / 180))
  return FIRE.map(([x, y]) => [x > -121.5 ? x + dLon : x, y] as LonLat)
}

describe('a map saved from a fire, against the fire today', () => {
  it('the same fire, its edge drawn a little differently today: covered, no false alarm', () => {
    const s = fireAreaState(savedMap(FIRE), today([FIRE_TODAY]), NOW)
    expect(s).toMatchObject({ kind: 'covered', fireNumber: 'K10001' })
  })

  it('grown 3 km east: the fire is still inside the map, but the map no longer reaches 5 km around it', () => {
    const s = fireAreaState(savedMap(FIRE), today([grownEast(3)]), NOW)
    if (s?.kind !== 'grown') throw new Error(`expected grown, got ${s?.kind}`)
    expect(s.fireOutside).toBe(false)
    // A 10 km square, and 13 km by 10 km now (within a percent: the test's square is drawn in degrees).
    expect(Math.abs(s.haSaved - 10_000)).toBeLessThan(100)
    expect(Math.abs(s.haNow - 13_000)).toBeLessThan(130)
    expect(s.extraTiles).toBeGreaterThan(0)
    // The extra is priced like the map's own tiles: a share of its 10 MB.
    expect(s.extraBytes).toBeGreaterThan(500_000)
    expect(s.extraBytes).toBeLessThan(5_000_000)
  })

  it('grown 12 km east: part of the fire itself is outside the map', () => {
    const s = fireAreaState(savedMap(FIRE), today([grownEast(12)]), NOW)
    expect(s).toMatchObject({ kind: 'grown', fireOutside: true })
  })

  it('no longer listed, with fire data from the last two days: out, with the space the map takes', () => {
    expect(fireAreaState(savedMap(FIRE), today([]), NOW)).toEqual({ kind: 'out', fireNumber: 'K10001', bytes: 10_000_000 })
    // Listed without a perimeter, or fire data too old to tell: not known.
    expect(fireAreaState(savedMap(FIRE), today([], { point: true }), NOW)).toMatchObject({ kind: 'unknown' })
    expect(fireAreaState(savedMap(FIRE), today([], { checkedAt: NOW - 72 * 3600_000 }), NOW)).toMatchObject({ kind: 'unknown' })
    expect(fireAreaState(savedMap(FIRE), null, NOW)).toMatchObject({ kind: 'unknown' })
  })

  it('another fire’s perimeter isn’t this one’s; a map not made from a fire isn’t compared', () => {
    expect(fireAreaState(savedMap(FIRE), today([grownEast(12)], { number: 'K99999' }), NOW)).toMatchObject({ kind: 'out' })
    expect(fireAreaState(savedMap(FIRE, { fireNumber: undefined }), today([grownEast(12)]), NOW)).toBeNull()
  })

  it('a fire in two parts: both are counted', () => {
    const spot = squareRing(-121.2, 50.9, 2)
    const s = fireAreaState(savedMap(FIRE), today([FIRE_TODAY, spot]), NOW)
    expect(s).toMatchObject({ kind: 'grown', fireOutside: true })
  })
})
