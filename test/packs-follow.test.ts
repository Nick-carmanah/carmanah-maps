/**
 * Offline maps that follow their fire (src/lib/packs/follow.ts): a map saved
 * from a fire, against that fire's perimeter today. Covered, grown past the
 * map (by how much, and whether the fire itself is outside it), out, or not
 * known. Made-up fires and maps; no network.
 */
import { describe, expect, it } from 'vitest'
import type { Feature } from 'geojson'
import { fireAreaState, followText, grownNotice, noPerimetersText, updateConfirmText, updateRequest, type FiresNow } from '../src/lib/packs/follow'
import { areaBbox, coverArea, ringsHectares, simplifyArea, type LonLat, type PackArea } from '../src/lib/packs/area'
import { earlierEdgeMeta, earlierPrompt } from '../src/components/LayerPanel'
import { formatAge } from '../src/lib/livefires'
import { perimeterOf, type PackManifest } from '../src/lib/packs/manifest'
import { squareRing } from './helpers/fake-bcws'

const NOW = Date.parse('2026-08-15T18:00:00Z')
const open = (ring: LonLat[]) => ring.slice(0, -1)

/** A map saved on Aug 10 around a 10 km square fire (or the rings given), plus 5 km, 10 MB. */
function savedMap(ring: LonLat[] | LonLat[][], extra: Partial<PackManifest> = {}): PackManifest {
  const rings = Array.isArray(ring[0][0]) ? (ring as LonLat[][]).map(open) : [open(ring as LonLat[])]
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
    // No size is guessed here: only the update's plan, counting every zoom, can say it (test/packs-update.test.ts).
    expect(s).not.toHaveProperty('extraBytes')
  })

  it('grown 12 km east: part of the fire itself is outside the map', () => {
    const s = fireAreaState(savedMap(FIRE), today([grownEast(12)]), NOW)
    expect(s).toMatchObject({ kind: 'grown', fireOutside: true })
  })

  it('no longer listed, with fire data from the last two days: out, with the space the map takes', () => {
    expect(fireAreaState(savedMap(FIRE), today([]), NOW)).toEqual({ kind: 'out', fireNumber: 'K10001', bytes: 10_000_000, asOf: NOW - 3600_000 })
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

/** Every tile, at every zoom, a map cut around `area` holds: what planCut and the small download take. */
const tilesOf = (area: PackArea) => new Set(coverArea(simplifyArea(area, 14), 6, 14).flatMap((l) => l.keys.map((k) => `${l.z}/${k}`)))

describe('an update never leaves the phone holding less ground', () => {
  /** A ragged fire, as BCWS draws one: a point every 30 m, wobbling. */
  const ragged = (lon: number, lat: number, km: number) => {
    const r = squareRing(lon, lat, km, 30).map(([x, y], i) => [x + Math.sin(i / 3) * 0.002, y + Math.cos(i / 5) * 0.0013] as LonLat)
    r[r.length - 1] = r[0]
    return r
  }

  it('a perimeter redrawn smaller on one side, grown on another: the new map holds every tile the old one did', () => {
    const was = ragged(-121.5, 50.5, 10)
    const pack = savedMap(was)
    const oldTiles = tilesOf({ rings: [open(was)], bufferM: 5000 })
    // Today: the west edge mapped 2 km further east, the east edge 6 km further out.
    const dLon = (km: number) => km / (111.32 * Math.cos((50.5 * Math.PI) / 180))
    const nowRing = was.map(([x, y]) => [x < -121.5 ? x + dLon(2) : x + dLon(6), y] as LonLat)
    const state = fireAreaState(pack, today([nowRing]), NOW)
    if (state?.kind !== 'grown') throw new Error(`expected grown, got ${state?.kind}`)
    const req = updateRequest(pack, state)
    const newTiles = tilesOf(req.area)
    const lost = [...oldTiles].filter((t) => !newTiles.has(t))
    expect(lost).toEqual([])
    expect(req).toMatchObject({ bufferKm: 5, areaHa: state.haNow, replaces: pack.id, fireNumber: 'K10001' })
  })

  it('a fire in two parts, today’s data missing one of them: that part’s ground stays too', () => {
    const a = ragged(-121.5, 50.5, 6)
    const b = ragged(-121.2, 50.7, 3)
    const pack = savedMap([a, b])
    const oldTiles = tilesOf({ rings: [open(a), open(b)], bufferM: 5000 })
    const grownA = a.map(([x, y]) => [x > -121.5 ? x + 0.12 : x, y] as LonLat)
    const state = fireAreaState(pack, today([grownA]), NOW)
    if (state?.kind !== 'grown') throw new Error(`expected grown, got ${state?.kind}`)
    const newTiles = tilesOf(updateRequest(pack, state).area)
    expect([...oldTiles].filter((t) => !newTiles.has(t))).toEqual([])
  })
})

describe('no "now" about old fire data without its date', () => {
  const ha = (h: number) => `${Math.round(h)} ha`
  const fiveDaysAgo = NOW - 5 * 24 * 3600_000

  it('the line under a fire map says the date of the data it was worked out from', () => {
    for (const fires of [today([FIRE_TODAY], { checkedAt: fiveDaysAgo }), today([grownEast(3)], { checkedAt: fiveDaysAgo })]) {
      const state = fireAreaState(savedMap(FIRE), fires, NOW)!
      const said = followText(state, NOW, ha)!
      expect(said.text, state.kind).not.toMatch(/\bnow\b|today/)
      expect(said.text, state.kind).toContain(new Date(fiveDaysAgo).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }))
    }
    // Fresh data may say "now".
    expect(followText(fireAreaState(savedMap(FIRE), today([FIRE_TODAY]), NOW)!, NOW, ha)!.text).toMatch(/as it is now/)
  })

  it('Layers: "Solid" is the latest copy, dated when it is old', () => {
    const earlier = { day: '2026-08-10', fetchedAt: Date.parse('2026-08-10T21:00:00Z') }
    expect(earlierEdgeMeta(earlier, NOW - 600_000, NOW)).toMatch(/Solid: now\.$/)
    const old = earlierEdgeMeta(earlier, fiveDaysAgo, NOW)
    expect(old).not.toMatch(/today|Solid: now/)
    expect(old).toMatch(/Solid: as of Aug 10/)
  })
})

describe('no "now", "today" or "right now" on fire data older than 3 hours, on any line', () => {
  const ha = (h: number) => `${Math.round(h)} ha`
  const mb = (b: number) => `${(b / 1e6).toFixed(1)} MB`
  const label = (at: number) => new Date(at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  const AGES: [string, number, boolean][] = [
    ['10 minutes old', 10 * 60_000, true],
    ['4 hours old', 4 * 3600_000, false],
    ['2 days old', 2 * 86_400_000, false],
    ['6 days old', 6 * 86_400_000, false],
    ['dated ahead of the phone’s clock', -2 * 3600_000, false],
  ]
  for (const [what, age, fresh] of AGES) {
    it(what, () => {
      const asOf = NOW - age
      const grown = fireAreaState(savedMap(FIRE), today([grownEast(3)], { checkedAt: asOf }), NOW)!
      const covered = fireAreaState(savedMap(FIRE), today([FIRE_TODAY], { checkedAt: asOf }), NOW)!
      const lines = [
        updateConfirmText({ bytes: 9_600_000, approx: false, oldBytes: 5_800_000, keepMissing: 0, asOf, now: NOW, where: 'phone', mb }),
        updateConfirmText({ bytes: 9_600_000, approx: true, oldBytes: 5_800_000, keepMissing: 4, asOf, now: NOW, where: 'phone', mb }),
        grownNotice({ fireNumber: 'K10001', mapName: 'Madeup Creek (K10001)', asOf, now: NOW }),
        noPerimetersText(asOf, NOW),
        earlierPrompt(asOf, NOW),
        earlierEdgeMeta({ day: '2026-08-10', fetchedAt: asOf - 86_400_000 }, asOf, NOW),
        followText(grown, NOW, ha, mb)!.text,
        followText(covered, NOW, ha, mb)!.text,
      ]
      for (const line of lines) {
        if (fresh) continue
        expect(line).not.toMatch(/\b(now|today)\b/i)
        expect(line).toContain(label(asOf))
      }
      // The notice states no size, as the Update button doesn't: the first tap works it out.
      expect(lines[2]).toMatch(/Update it in Offline maps: it shows the size before anything downloads\.$/)
      expect(lines[2]).not.toMatch(/MB|more/)
    })
  }

  it('the age in Layers isn’t "just now" for a time ahead of the phone’s clock', () => {
    const ahead = Date.now() + 5 * 3600_000
    expect(formatAge(ahead)).toBe(`at ${label(ahead)}`)
    expect(formatAge(Date.now() - 60_000)).toBe('1 min ago')
  })
})
