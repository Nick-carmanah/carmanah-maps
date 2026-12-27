/**
 * "Share with crew": what is sent for a track (src/lib/crew/item.ts), and the
 * check a crew-mate's track gets before it is drawn. The join's item
 * (docs/crew-app-handoff.md §16): one GeoJSON Feature, a LineString (or a
 * MultiLineString for a paused recording), [lon, lat] or [lon, lat, elevation]
 * rounded to 5 decimals, six properties and nothing else, thinned to a few
 * thousand positions within a few metres of the recorded line.
 *
 * All tracks here are made up: made-up walks near a made-up point.
 */
import type { Position } from 'geojson'
import { describe, expect, it } from 'vitest'
import type { UserFeature } from '../src/lib/features'
import {
  AHEAD_MS,
  buildTrackItem,
  checkCrewTrack,
  EARLIEST_TIME,
  isShareableTrack,
  ITEM_MAX_BYTES,
  ITEM_MAX_POSITIONS,
  ITEM_TARGET_BYTES,
  ITEM_TARGET_POSITIONS,
  thinLine,
  trackFingerprint,
  trackShareProblem,
} from '../src/lib/crew/item'
import { segmentedLengthM } from '../src/lib/track'

const START = Date.parse('2026-08-02T15:00:00Z')
/** A share id as the page makes them: a UUID. */
const ID = '7d0c1b4e-2f5a-4c39-9a51-3e8f6b2d1c04'

/** A walk of `n` fixes, one a second, with GPS wobble of a few metres. */
function walk(n: number, seed = 7, lon0 = -120.5, lat0 = 50.5): { coords: Position[]; times: number[] } {
  let a = seed
  const rnd = () => ((a = (a * 1103515245 + 12345) % 2147483648) / 2147483648)
  const coords: Position[] = []
  const times: number[] = []
  let lon = lon0
  let lat = lat0
  let heading = 0
  for (let i = 0; i < n; i++) {
    heading += (rnd() - 0.5) * 0.25
    // About 1.3 m a second, plus up to 1.5 m of wobble.
    lon += (1.3 * Math.cos(heading)) / (111_320 * Math.cos((lat0 * Math.PI) / 180)) + ((rnd() - 0.5) * 3) / 111_320 / 0.64
    lat += (1.3 * Math.sin(heading)) / 111_320 + ((rnd() - 0.5) * 3) / 111_320
    coords.push([lon, lat])
    times.push(START + i * 1000)
  }
  return { coords, times }
}

const track = (patch: Partial<UserFeature> = {}, n = 2000): UserFeature => {
  const { coords, times } = walk(n)
  return {
    id: 'trk-1',
    kind: 'line',
    name: 'Edge_AUG02_K00000_DEV1 secret name',
    notes: 'notes nobody else should see',
    color: '#38bdf8',
    coordinates: coords,
    times,
    layerId: 'tracks',
    attributes: [{ k: 'Crew', v: 'private' }],
    createdAt: START,
    updatedAt: START,
    ...patch,
  }
}

/**
 * How far the recorded positions are from the line that was sent, at most.
 * Each is measured against the sent segments near the one the position
 * before it was closest to: never less than its true distance, so a bound
 * that holds here holds for the line.
 */
function worstOffset(recorded: Position[], sent: Position[]): number {
  const kx = 111_320 * Math.cos((recorded[0][1] * Math.PI) / 180)
  const xy = (p: Position) => [p[0] * kx, p[1] * 111_320]
  const segs = sent.slice(1).map((p, i) => [xy(sent[i]), xy(p)])
  let worst = 0
  let j = 0
  for (const r of recorded) {
    const [px, py] = xy(r)
    let best = Infinity
    let bestJ = j
    for (let s = Math.max(0, j - 2); s < Math.min(segs.length, j + 60); s++) {
      const [[ax, ay], [bx, by]] = segs[s]
      const dx = bx - ax
      const dy = by - ay
      const len2 = dx * dx + dy * dy
      const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0
      const d = Math.hypot(px - (ax + t * dx), py - (ay + t * dy))
      if (d < best) {
        best = d
        bestJ = s
      }
    }
    j = bestJ
    worst = Math.max(worst, best)
  }
  return worst
}

describe('the item: exactly what the join says, nothing anyone typed', () => {
  it('is one Feature with a LineString and the six properties, and nothing else', () => {
    const f = track()
    const out = buildTrackItem(f, ID, new Date('2026-08-02T18:00:00Z'))
    if (!out.ok) throw new Error(out.message)
    const { item } = out
    expect(Object.keys(item).sort()).toEqual(['geojson', 'id', 'kind', 'madeAt'])
    expect(item).toMatchObject({ id: ID, kind: 'track', madeAt: '2026-08-02T18:00:00.000Z' })
    expect(Object.keys(item.geojson).sort()).toEqual(['geometry', 'properties', 'type'])
    expect(item.geojson.type).toBe('Feature')
    expect(item.geojson.geometry.type).toBe('LineString')
    expect(Object.keys(item.geojson.properties).sort()).toEqual(['endedAt', 'kind', 'lengthM', 'pointCount', 'startedAt', 'v'])
    const p = item.geojson.properties
    expect(p).toMatchObject({ kind: 'track', v: 1, startedAt: '2026-08-02T15:00:00.000Z', endedAt: '2026-08-02T15:33:19.000Z' })
    expect(p.lengthM).toBe(Math.round(segmentedLengthM(f.coordinates as Position[])))
    expect(p.pointCount).toBe((item.geojson.geometry.coordinates as Position[]).length)
    // Nothing typed, no times per position, no colour, no layer: not anywhere in what is sent.
    const text = JSON.stringify(item)
    for (const secret of ['secret name', 'notes nobody', 'private', 'Crew', '#38bdf8', 'tracks', 'trk-1', String(START)]) {
      expect(text).not.toContain(secret)
    }
  })

  it('rounds every position to 5 decimals, and leaves no two the same in a row', () => {
    const out = buildTrackItem(track(), ID)
    if (!out.ok) throw new Error(out.message)
    const coords = out.item.geojson.geometry.coordinates as Position[]
    for (const [lon, lat] of coords) {
      expect(Math.round(lon * 1e5) / 1e5).toBe(lon)
      expect(Math.round(lat * 1e5) / 1e5).toBe(lat)
    }
    for (let i = 1; i < coords.length; i++) expect(coords[i]).not.toEqual(coords[i - 1])
    for (const p of coords) expect(p).toHaveLength(2)
  })

  it('a paused recording is a MultiLineString, one line per leg, with no line across the pause', () => {
    const f = track({ segmentStarts: [700, 1400] })
    const out = buildTrackItem(f, ID)
    if (!out.ok) throw new Error(out.message)
    const g = out.item.geojson.geometry
    expect(g.type).toBe('MultiLineString')
    const legs = g.coordinates as Position[][]
    expect(legs).toHaveLength(3)
    const recorded = f.coordinates as Position[]
    // Each leg starts and ends where its part of the recording did.
    expect(legs[1][0]).toEqual(recorded[700].map((v) => Math.round(v * 1e5) / 1e5))
    expect(legs[0][legs[0].length - 1]).toEqual(recorded[699].map((v) => Math.round(v * 1e5) / 1e5))
    expect(out.item.geojson.properties.lengthM).toBe(Math.round(segmentedLengthM(recorded, [700, 1400])))
    expect(out.item.geojson.properties.pointCount).toBe(legs.reduce((n, l) => n + l.length, 0))
  })

  it('sends elevation in metres when every position has it, and none when some don’t', () => {
    const f = track({}, 300)
    const withEle = { ...f, coordinates: (f.coordinates as Position[]).map((p, i) => [p[0], p[1], 812.34 + i / 10]) }
    const out = buildTrackItem(withEle, ID)
    if (!out.ok) throw new Error(out.message)
    for (const p of out.item.geojson.geometry.coordinates as Position[]) {
      expect(p).toHaveLength(3)
      expect(Math.round(p[2] * 10) / 10).toBe(p[2])
    }
    const mixed = { ...withEle, coordinates: (withEle.coordinates as Position[]).map((p, i) => (i === 5 ? [p[0], p[1]] : p)) }
    const out2 = buildTrackItem(mixed, ID)
    if (!out2.ok) throw new Error(out2.message)
    for (const p of out2.item.geojson.geometry.coordinates as Position[]) expect(p).toHaveLength(2)
  })

  it('only a saved track: not a pin, an area, or a drawn line without times', () => {
    expect(isShareableTrack(track())).toBe(true)
    const pin = { ...track(), kind: 'pin' as const, coordinates: [-120.5, 50.5] }
    const area = { ...track(), kind: 'area' as const }
    const drawn = { ...track(), times: undefined }
    const odd = { ...track(), times: [1, 2, 3] }
    for (const f of [pin, area, drawn, odd]) {
      expect(isShareableTrack(f as UserFeature)).toBe(false)
      expect(buildTrackItem(f as UserFeature, ID)).toMatchObject({ ok: false, problem: 'not-a-track' })
    }
  })

  it('a track that never moved has no line to send, and says so', () => {
    const f = track({ coordinates: Array.from({ length: 50 }, () => [-120.5, 50.5]), times: Array.from({ length: 50 }, (_, i) => START + i) })
    expect(buildTrackItem(f, ID)).toMatchObject({ ok: false, problem: 'too-short' })
  })
})

describe('thinning: a few thousand positions, within a few metres of the line', () => {
  it('an 8-hour walk, one fix a second (28,800), goes as a few thousand positions under 200 KB, never more than 3 m off', () => {
    const f = track({}, 8 * 3600)
    const out = buildTrackItem(f, '00000000-0000-4000-8000-000000000000')
    if (!out.ok) throw new Error(out.message)
    const sent = out.item.geojson.geometry.coordinates as Position[]
    expect(out.recorded).toBe(28_800)
    expect(out.sent).toBe(sent.length)
    expect(out.sent).toBeLessThanOrEqual(ITEM_TARGET_POSITIONS)
    expect(out.bytes).toBeLessThanOrEqual(ITEM_TARGET_BYTES)
    expect(out.bytes).toBe(new TextEncoder().encode(JSON.stringify(out.item)).length)
    expect(worstOffset(f.coordinates as Position[], sent)).toBeLessThanOrEqual(out.toleranceM + 1)
    // For the report: what this walk came to.
    console.info(`8 h walk: ${out.recorded} fixes → ${out.sent} positions, ${(out.bytes / 1024).toFixed(0)} KB, tolerance ${out.toleranceM} m, worst ${worstOffset(f.coordinates as Position[], sent).toFixed(2)} m`)
  })

  it('a one-hour walk stays at 2 m', () => {
    const f = track({}, 3600)
    const out = buildTrackItem(f, ID)
    if (!out.ok) throw new Error(out.message)
    expect(out.toleranceM).toBe(2)
    expect(worstOffset(f.coordinates as Position[], out.item.geojson.geometry.coordinates as Position[])).toBeLessThanOrEqual(3)
    console.info(`1 h walk: ${out.recorded} fixes → ${out.sent} positions, ${(out.bytes / 1024).toFixed(1)} KB`)
  })

  it('a straight line is its two ends; a sharp turn is kept', () => {
    const straight = Array.from({ length: 10_000 }, (_, i) => [-120.5 + i * 1e-5, 50.5])
    expect(thinLine(straight, 2)).toEqual([straight[0], straight[9999]])
    const turn = [...Array.from({ length: 100 }, (_, i) => [-120.5 + i * 1e-5, 50.5]), ...Array.from({ length: 100 }, (_, i) => [-120.499, 50.5 + i * 1e-5])]
    const out = thinLine(turn, 2)
    expect(out).toContainEqual(turn[100])
    // Out and back the same way: the far end is kept (distance to the segment, not the endless line).
    const back = [...Array.from({ length: 50 }, (_, i) => [-120.5 + i * 1e-5, 50.5]), ...Array.from({ length: 50 }, (_, i) => [-120.5 + (49 - i) * 1e-5, 50.5])]
    expect(thinLine(back, 2)).toContainEqual(back[49])
  })

  it('a track too wiggly to thin, past the join’s ceiling, isn’t sent, and the person is told why', () => {
    // 60,000 fixes 7 m apart, zig-zagging 44 m: nothing can be dropped within 5 m.
    const coords = Array.from({ length: 60_000 }, (_, i) => [-150 + i * 1e-4, 50.5 + (i % 2 ? 4e-4 : 0)])
    const f = track({ coordinates: coords, times: coords.map((_, i) => START + i * 1000) })
    const out = buildTrackItem(f, ID)
    expect(out).toMatchObject({ ok: false, problem: 'too-big' })
    if (!out.ok) expect(out.message).toMatch(/too long to share/)
    expect(ITEM_MAX_POSITIONS).toBe(50_000)
    expect(ITEM_MAX_BYTES).toBe(1_000_000)
  })

  it('never stalls: a line that would make Douglas-Peucker quadratic is thinned in one pass, within the tolerance', () => {
    // Swings that shrink along the line: the furthest point is always the next one, so each step peels off one.
    const coords = Array.from({ length: 60_000 }, (_, i) => [-120.5 + i * 1e-6, 50.5 + (i % 2 ? 1 : -1) * (60_000 - i) * 1e-8])
    const t0 = performance.now()
    const out = thinLine(coords, 2)
    expect(performance.now() - t0).toBeLessThan(2000)
    expect(out.length).toBeLessThan(coords.length)
    expect(worstOffset(coords, out)).toBeLessThanOrEqual(2)
  })

  it('goes up a metre at a time, to 5 m and no further, when a track is still too big', () => {
    // A wobble of ±1.8 m that 2 m keeps much of and 5 m smooths out.
    const coords = Array.from({ length: 40_000 }, (_, i) => [-120.5 + i * 1.4e-5, 50.5 + Math.sin(i * 1.7) * 1.6e-5])
    const f = track({ coordinates: coords, times: coords.map((_, i) => START + i * 1000) })
    const out = buildTrackItem(f, ID)
    if (!out.ok) throw new Error(out.message)
    expect(out.toleranceM).toBeGreaterThan(2)
    expect(out.toleranceM).toBeLessThanOrEqual(5)
    expect(worstOffset(coords.slice(0, 4000), out.item.geojson.geometry.coordinates as Position[])).toBeLessThanOrEqual(out.toleranceM + 1)
  })

  it('the mark of a track changes with its line, not with its name or notes', () => {
    const f = track({}, 500)
    const same = trackFingerprint(f)
    expect(trackFingerprint({ ...f, name: 'renamed', notes: 'new notes', color: '#fff' })).toBe(same)
    const moved = (f.coordinates as Position[]).map((p, i) => (i === 200 ? [p[0] + 1e-4, p[1]] : p))
    expect(trackFingerprint({ ...f, coordinates: moved })).not.toBe(same)
    expect(trackFingerprint({ ...f, segmentStarts: [100] })).not.toBe(same)
  })
})

// What the crew app refuses (agreed with its master, 2026-12-27; docs/crew-app-handoff.md §16.3),
// kept to on our side so a person never sends something to be refused and never waits on a retry.
describe('what the crew app refuses: never sent, and the person reads why', () => {
  const NOW = Date.parse('2026-12-27T18:00:00Z')
  const at = (startMs: number, n = 300) => {
    const f = track({}, n)
    return { ...f, times: (f.coordinates as Position[]).map((_, i) => startMs + i * 1000) }
  }

  it('1. times before 2020: not offered, with the reason (an old import, or a clock set wrong)', () => {
    const old = at(Date.UTC(2018, 5, 3, 15))
    expect(isShareableTrack(old)).toBe(true)
    const problem = trackShareProblem(old, NOW)
    expect(problem?.problem).toBe('times')
    expect(problem?.message).toMatch(/only tracks from 2020 on can be/)
    expect(buildTrackItem(old, ID, new Date(NOW))).toMatchObject({ ok: false, problem: 'times' })
    // From the first moment of 2020, it can.
    expect(trackShareProblem(at(EARLIEST_TIME), NOW)).toBeNull()
    expect(trackShareProblem(at(EARLIEST_TIME - 1000), NOW)?.problem).toBe('times')
  })

  it('1. times more than a day ahead of the phone’s clock: not offered, with the reason', () => {
    const n = 300
    const ending = (lastMs: number) => at(lastMs - (n - 1) * 1000, n)
    expect(trackShareProblem(ending(NOW + AHEAD_MS), NOW)).toBeNull()
    const ahead = trackShareProblem(ending(NOW + AHEAD_MS + 1000), NOW)
    expect(ahead?.problem).toBe('times')
    expect(ahead?.message).toMatch(/after today\. The phone’s clock was probably wrong/)
  })

  it('1. a phone whose clock says before 2020 shares nothing, and says to set the clock', () => {
    const out = buildTrackItem(track(), ID, new Date('2019-12-31T23:59:59Z'))
    expect(out).toMatchObject({ ok: false, problem: 'clock' })
    if (!out.ok) expect(out.message).toMatch(/Set the phone’s date and time/)
  })

  it('1. the three times are ISO UTC text with milliseconds and Z, and the end is never before the start', () => {
    const f = track()
    // Times out of order (an import): the first and last are still the earliest and latest.
    const shuffled = { ...f, times: [...f.times!].reverse() }
    for (const g of [f, shuffled]) {
      const out = buildTrackItem(g, ID, new Date(NOW))
      if (!out.ok) throw new Error(out.message)
      const { startedAt, endedAt } = out.item.geojson.properties
      for (const t of [startedAt, endedAt, out.item.madeAt]) expect(t).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/)
      expect(Date.parse(endedAt)).toBeGreaterThanOrEqual(Date.parse(startedAt))
      expect(out.item.madeAt).toBe(new Date(NOW).toISOString())
    }
  })

  it('1. a line without a time on every position is never offered (no button)', () => {
    const f = track()
    for (const times of [f.times!.slice(1), f.times!.map((t, i) => (i === 7 ? NaN : t)), f.times!.map((t, i) => (i === 7 ? (String(t) as unknown as number) : t))]) {
      expect(isShareableTrack({ ...f, times })).toBe(false)
    }
  })

  it('2. a leg that rounds down to one position (a pause where the person stood still) is never sent', () => {
    const f = track({}, 600)
    // The middle leg: 40 fixes within 0.3 m of one spot, which round to one position.
    const coords = [...(f.coordinates as Position[])]
    for (let i = 200; i < 240; i++) coords[i] = [-120.512342 + (i % 3) * 1e-6, 50.509871 + (i % 2) * 1e-6]
    const paused = { ...f, coordinates: coords, segmentStarts: [200, 240] }
    const out = buildTrackItem(paused, ID, new Date(NOW))
    if (!out.ok) throw new Error(out.message)
    const g = out.item.geojson.geometry
    expect(g.type).toBe('MultiLineString')
    const legs = g.coordinates as Position[][]
    expect(legs).toHaveLength(2)
    for (const leg of legs) expect(leg.length).toBeGreaterThanOrEqual(2)
    expect(out.item.geojson.properties.pointCount).toBe(legs[0].length + legs[1].length)
    // With only that leg and another like it left, nothing has 2 positions: too short, said before the button.
    const still = { ...paused, coordinates: coords.slice(200, 240), times: f.times!.slice(200, 240), segmentStarts: [20] }
    expect(trackShareProblem(still, NOW)).toMatchObject({ problem: 'too-short', message: 'This track is too short to share: it has no line to draw.' })
    expect(buildTrackItem(still, ID, new Date(NOW))).toMatchObject({ ok: false, problem: 'too-short' })
  })

  it('2. one Feature of exactly type, geometry and properties: no id, no bbox', () => {
    const out = buildTrackItem(track(), ID, new Date(NOW))
    if (!out.ok) throw new Error(out.message)
    expect(Object.keys(out.item.geojson).sort()).toEqual(['geometry', 'properties', 'type'])
    expect(Object.keys(out.item.geojson.geometry).sort()).toEqual(['coordinates', 'type'])
  })

  it('3. heights are sent only when every one is from -500 to 9,000 m; one outside sends none, never a refused track', () => {
    const withHeight = (h: number) => {
      const f = track({}, 200)
      return { ...f, coordinates: (f.coordinates as Position[]).map((p, i) => [p[0], p[1], i === 100 ? h : 1200]) }
    }
    const heights = (h: number) => {
      const out = buildTrackItem(withHeight(h), ID, new Date(NOW))
      if (!out.ok) throw new Error(out.message)
      return (out.item.geojson.geometry.coordinates as Position[]).every((p) => p.length === 3)
    }
    expect(heights(-501)).toBe(false)
    expect(heights(-500)).toBe(true)
    expect(heights(9000)).toBe(true)
    expect(heights(9001)).toBe(false)
    expect(heights(-500.04)).toBe(false)
  })

  it('3. no longitude or latitude in the text sent has more than 5 decimals, heights 1', () => {
    const f = track({}, 3000)
    const out = buildTrackItem({ ...f, coordinates: (f.coordinates as Position[]).map((p, i) => [p[0], p[1], 700 + i / 7]) }, ID, new Date(NOW))
    if (!out.ok) throw new Error(out.message)
    const text = JSON.stringify(out.item.geojson.geometry)
    const numbers = text.match(/-?\d+(\.\d+)?(e-?\d+)?/g)!
    expect(numbers.length).toBe(3 * out.sent)
    for (const n of numbers) expect(n, n).toMatch(/^-?\d+(\.\d{1,5})?$/)
    for (const p of out.item.geojson.geometry.coordinates as Position[]) expect(String(p[2])).toMatch(/^\d+(\.\d)?$/)
  })

  it('4. a length over 10,000 km is not offered', () => {
    const f = { ...track({}, 2), coordinates: [[0, 0], [179, 0]] as Position[], times: [NOW - 2000, NOW - 1000] }
    expect(trackShareProblem(f, NOW)).toMatchObject({ problem: 'too-big', message: 'This track is too long to share: more than 10,000 km.' })
    const out = buildTrackItem(track(), ID, new Date(NOW))
    if (!out.ok) throw new Error(out.message)
    expect(out.item.geojson.properties.lengthM).toBeGreaterThanOrEqual(0)
    expect(out.item.geojson.properties.lengthM).toBeLessThanOrEqual(10_000_000)
  })

  it('5. 1 MB of JSON text comes first with heights: refused before 50,000 positions, measured as the UTF-8 text sent', () => {
    // 40,000 positions 7 m apart zig-zagging 44 m, each with a height: nothing can be thinned.
    const coords = Array.from({ length: 40_000 }, (_, i) => [-150 + i * 1e-4, 50.5 + (i % 2 ? 4e-4 : 0), 1234.5])
    const f = track({ coordinates: coords, times: coords.map((_, i) => START + i * 1000) })
    const out = buildTrackItem(f, ID, new Date(NOW))
    expect(out).toMatchObject({ ok: false, problem: 'too-big' })
    // The same without heights is under 1 MB and goes.
    const flat = buildTrackItem({ ...f, coordinates: coords.slice(0, 30_000).map((p) => [p[0], p[1]]), times: f.times!.slice(0, 30_000) }, ID, new Date(NOW))
    if (!flat.ok) throw new Error(flat.message)
    expect(flat.sent).toBe(30_000)
    expect(flat.bytes).toBe(new TextEncoder().encode(JSON.stringify(flat.item)).length)
    // What the server measures, the Feature alone, is never more than what we measured.
    expect(new TextEncoder().encode(JSON.stringify(flat.item.geojson)).length).toBeLessThan(flat.bytes)
    expect(flat.bytes).toBeLessThanOrEqual(1_000_000)
  })

  it('7. an id is 8 to 64 letters, digits, dashes or underscores; anything else is never sent', () => {
    for (const bad of ['', 'short', 'has space-in-it', 'x'.repeat(65), 'dots.are.out', 'ü'.repeat(10)]) {
      expect(() => buildTrackItem(track(), bad, new Date(NOW)), bad).toThrow(/8 to 64/)
    }
    for (const good of [ID, 'abc_DEF-12', 'x'.repeat(64)]) expect(buildTrackItem(track(), good, new Date(NOW)).ok, good).toBe(true)
  })
})

describe('a crew-mate’s track: checked as strictly as an import before it is drawn', () => {
  const good = (coords: unknown, extra: Record<string, unknown> = {}) => ({
    type: 'Feature',
    geometry: { type: 'LineString', coordinates: coords },
    properties: { kind: 'track', startedAt: '2026-08-02T15:00:00Z', endedAt: '2026-08-02T16:00:00Z', lengthM: 1234.4, pointCount: 2, v: 1 },
    ...extra,
  })

  it('takes a real track, and keeps only [lon, lat] copies and the three numbers it shows', () => {
    const raw = good([[-120.5, 50.5, 900], [-120.49, 50.51, 905]])
    const out = checkCrewTrack(raw, Date.parse('2026-08-03T00:00:00Z'))
    expect(out).toEqual({
      legs: [[[-120.5, 50.5], [-120.49, 50.51]]],
      positions: 2,
      startedAt: Date.parse('2026-08-02T15:00:00Z'),
      endedAt: Date.parse('2026-08-02T16:00:00Z'),
      lengthM: 1234,
    })
    // A copy: changing what came in changes nothing drawn.
    ;(raw.geometry.coordinates as number[][])[0][0] = 0
    expect(out.legs[0][0][0]).toBe(-120.5)
  })

  it('takes a MultiLineString, leg by leg', () => {
    const out = checkCrewTrack({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: [[[-120.5, 50.5], [-120.4, 50.5]], [[-120.3, 50.5], [-120.2, 50.6]]] } })
    expect(out.legs).toHaveLength(2)
    expect(out.startedAt).toBeNull()
  })

  const throwing = () => {
    const o: Record<string, unknown> = { type: 'Feature' }
    Object.defineProperty(o, 'geometry', { enumerable: true, get: () => { throw new Error('boom') } })
    return o
  }
  const liar = new Proxy([], { get: () => { throw new Error('proxy') } })
  const cases: [string, unknown][] = [
    ['nothing', undefined],
    ['null', null],
    ['text', 'Feature'],
    ['a list', [good([[0, 0], [1, 1]])]],
    ['not a Feature', { type: 'FeatureCollection', features: [] }],
    ['a point', { type: 'Feature', geometry: { type: 'Point', coordinates: [-120, 50] } }],
    ['a polygon', { type: 'Feature', geometry: { type: 'Polygon', coordinates: [[[-120, 50], [-121, 50], [-120, 51], [-120, 50]]] } }],
    ['one position', good([[-120.5, 50.5]])],
    ['NaN', good([[NaN, 50.5], [-120.4, 50.5]])],
    ['Infinity', good([[Infinity, 50.5], [-120.4, 50.5]])],
    ['numbers as text', good([['-120.5', '50.5'], [-120.4, 50.5]])],
    ['latitude 200', good([[-120.5, 200], [-120.4, 50.5]])],
    ['longitude -500', good([[-500, 50.5], [-120.4, 50.5]])],
    ['four numbers', good([[-120.5, 50.5, 1, 2], [-120.4, 50.5]])],
    ['elevation 1e9', good([[-120.5, 50.5, 1e9], [-120.4, 50.5]])],
    ['60,000 positions', good(Array.from({ length: 60_000 }, (_, i) => [-120 + i * 1e-6, 50]))],
    ['a list that says it is a billion long', good(Object.assign([], { length: 1e9 }))],
    ['a getter that throws', throwing()],
    ['a Proxy that throws', good(liar)],
    ['600 lines', { type: 'Feature', geometry: { type: 'MultiLineString', coordinates: Array.from({ length: 600 }, () => [[-120, 50], [-120.1, 50.1]]) } }],
    ['50,001 positions over many lines', { type: 'Feature', geometry: { type: 'MultiLineString', coordinates: Array.from({ length: 101 }, () => Array.from({ length: 500 }, (_, i) => [-120 + i * 1e-5, 50])) } }],
    ['a line of nothing', { type: 'Feature', geometry: { type: 'MultiLineString', coordinates: [] } }],
  ]
  for (const [what, raw] of cases) {
    it(`refuses ${what}, with a reason and nothing thrown but its own error`, () => {
      expect(() => checkCrewTrack(raw)).toThrow(/^Not a track that can be drawn: /)
    })
  }

  it('ignores every property but the three it shows, and times it can’t believe', () => {
    const raw = good([[-120.5, 50.5], [-120.4, 50.5]], {})
    ;(raw.properties as Record<string, unknown>).name = '<b>someone’s name</b>'
    ;(raw.properties as Record<string, unknown>).startedAt = '1970-01-01T00:00:00Z'
    ;(raw.properties as Record<string, unknown>).lengthM = -5
    ;(raw.properties as Record<string, unknown>).__proto__ = { polluted: true }
    const out = checkCrewTrack(raw)
    expect(out.startedAt).toBeNull()
    expect(out.lengthM).toBeNull()
    expect(JSON.stringify(out)).not.toContain('name')
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
  })
})
