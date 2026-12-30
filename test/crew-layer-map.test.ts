/**
 * The Crew layer on the map (src/map/crew-layer.ts): its own source and
 * layers, just under the person's own things; a tap on a crew track opens
 * its read-only sheet when nothing else that opens is there but a fire's
 * perimeter (src/map/tap-target.ts). Never colour alone:
 * a pattern per person, and the name where each track starts.
 */
import { describe, expect, it } from 'vitest'
import type { Map as MlMap } from 'maplibre-gl'
import type { DrawnTrack } from '../src/lib/crew/session'
import { crewStyles, CREW_COLORS, CREW_PATTERNS } from '../src/lib/crew/styles'
import { CREW_BEFORE, CREW_LAYERS, CREW_PREFIX, CREW_SOURCE, crewGeoJSON, crewShareId, drawCrew, isCrewId, removeCrew } from '../src/map/crew-layer'
import { opensFeature, pickTap, pickTapTarget, tapKind, tapRank } from '../src/map/tap-target'

/** MapView's layers that matter, bottom to top. */
const MAPVIEW = ['background', 'raster-x', 'grid-lines', 'live-perim-fill', 'live-pts', 'uf-fill', 'uf-line', 'uf-pts', 'uf-sym', 'uf-label', 'track-line']

class FakeMap {
  layers: string[] = []
  specs = new Map<string, Record<string, unknown>>()
  sources = new Map<string, { data: unknown }>()
  getLayer(id: string) {
    return this.layers.includes(id) ? { id } : undefined
  }
  addLayer(layer: { id: string }, before?: string) {
    const at = before === undefined ? this.layers.length : this.layers.indexOf(before)
    if (at < 0) throw new Error('no such layer')
    this.layers.splice(at, 0, layer.id)
    this.specs.set(layer.id, layer as Record<string, unknown>)
  }
  removeLayer(id: string) {
    this.layers = this.layers.filter((l) => l !== id)
  }
  getSource(id: string) {
    const s = this.sources.get(id)
    return s && { setData: (data: unknown) => void (s.data = data) }
  }
  addSource(id: string, spec: { data: unknown }) {
    this.sources.set(id, { data: spec.data })
  }
  removeSource(id: string) {
    this.sources.delete(id)
  }
  on() {}
  off() {}
}

const drawn = (id: string, key: string, label: string, legs = 1): DrawnTrack => ({
  item: { id, kind: 'track', by: { label, key, me: false }, sharedAt: 0, madeAt: 0, state: 'sent' },
  track: {
    legs: Array.from({ length: legs }, (_, i) => [[-120.5 + i, 50.5], [-120.4 + i, 50.6]]),
    positions: 2 * legs,
    startedAt: null,
    endedAt: null,
    lengthM: null,
  },
  style: crewStyles([key]).get(key)!,
})

describe('the Crew layer on the map', () => {
  it('waits for the person’s own layers, then goes just under them: above live fires, the grid and opened maps', () => {
    const map = new FakeMap()
    map.layers = MAPVIEW.filter((l) => !l.startsWith('uf-'))
    expect(drawCrew(map as unknown as MlMap, [drawn('a', 'k1', 'Someone')])).toBe(false)
    expect(map.sources.size).toBe(0)
    map.layers = [...MAPVIEW]
    expect(drawCrew(map as unknown as MlMap, [drawn('a', 'k1', 'Someone')])).toBe(true)
    const at = (id: string) => map.layers.indexOf(id)
    for (const id of CREW_LAYERS) {
      expect(at(id), id).toBeGreaterThan(at('live-pts'))
      expect(at(id), id).toBeGreaterThan(at('grid-lines'))
      expect(at(id), id).toBeLessThan(at(CREW_BEFORE))
    }
    expect(CREW_BEFORE).toBe('uf-fill')
    // In order, casing under the lines, the name on top.
    expect(map.layers.filter((l) => l.startsWith('crew-'))).toEqual([...CREW_LAYERS])
    removeCrew(map as unknown as MlMap)
    expect(map.layers).toEqual(MAPVIEW)
    expect(map.sources.has(CREW_SOURCE)).toBe(false)
  })

  it('each track is its line and a point where it starts; both carry its id for a tap, the name as text, and the person’s colour and pattern', () => {
    const fc = crewGeoJSON([drawn('s1', 'k1', '<b>Name</b>'), drawn('s2', 'k2', 'Other', 2)])
    expect(fc.features.map((f) => f.properties)).toEqual([
      expect.objectContaining({ id: `${CREW_PREFIX}s1`, label: '<b>Name</b>’s track' }),
      expect.objectContaining({ id: `${CREW_PREFIX}s1`, label: '<b>Name</b>’s track' }),
      expect.objectContaining({ id: `${CREW_PREFIX}s2`, label: 'Other’s track' }),
      expect.objectContaining({ id: `${CREW_PREFIX}s2`, label: 'Other’s track' }),
    ])
    expect(fc.features.map((f) => f.geometry.type)).toEqual(['LineString', 'Point', 'MultiLineString', 'Point'])
    expect((fc.features[3].geometry as { coordinates: number[] }).coordinates).toEqual([-120.5, 50.5])
    expect(isCrewId(`${CREW_PREFIX}s1`)).toBe(true)
    expect(crewShareId(`${CREW_PREFIX}s1`)).toBe('s1')
    expect(isCrewId('ref:pack:1')).toBe(false)
  })

  it('the name is drawn as map text from a field, never as markup, at the start; the lines are three patterns', () => {
    const map = new FakeMap()
    map.layers = [...MAPVIEW]
    drawCrew(map as unknown as MlMap, [drawn('a', 'k1', 'x')])
    const label = map.specs.get('crew-label') as { layout: Record<string, unknown>; filter: unknown }
    expect(label.layout['text-field']).toEqual(['get', 'label'])
    expect(label.filter).toEqual(['==', ['geometry-type'], 'Point'])
    const dashes = [0, 1, 2].map((p) => (map.specs.get(`crew-line-${p}`) as { paint: Record<string, unknown> }).paint['line-dasharray'])
    expect(dashes[0]).toBeUndefined()
    expect(dashes[1]).toEqual([...CREW_PATTERNS[1]!])
    expect(dashes[2]).toEqual([...CREW_PATTERNS[2]!])
  })

  it('a tap: everything else that opens comes first (the person’s own things, built-in pins, a fire’s point, heat); a crew track wins only over a fire’s perimeter', () => {
    const hits = (...ids: string[]) => ids.map((id) => ({ layer: { id } }))
    expect(pickTapTarget(hits('crew-hit', 'uf-line'))?.layer.id).toBe('uf-line')
    expect(pickTapTarget(hits('crew-hit', 'uf-fill'))?.layer.id).toBe('uf-fill')
    expect(pickTapTarget(hits('crew-hit', 'ref-pts'))?.layer.id).toBe('ref-pts')
    expect(pickTapTarget(hits('crew-line-1', 'live-pts'))?.layer.id).toBe('live-pts')
    expect(pickTapTarget(hits('crew-start', 'heat-pt'))?.layer.id).toBe('heat-pt')
    expect(pickTapTarget(hits('live-perim-fill', 'crew-line-1'))?.layer.id).toBe('crew-line-1')
    expect(tapRank('crew-label')).toBeNull()
    for (const id of CREW_LAYERS.filter((l) => !l.endsWith('-label'))) {
      expect(tapRank(id), id).toBe(6)
      expect(tapKind(id), id).toBe('feature')
      expect(opensFeature(id), id).toBe(true)
    }
    expect(tapKind('live-perim-fill')).toBe('live')
    expect(opensFeature('live-pts')).toBe(false)
  })

  it('a heat mark beside the finger wins over the band around a crew track, not over the track’s drawn line', () => {
    const hits = (...ids: string[]) => ids.map((id) => ({ layer: { id } }))
    const nearHeat = () => hits('heat-pt').map((hit) => ({ hit, px: 8 }))
    // Top-most first, as the map lists them: the band is under the track's own lines.
    const map = new FakeMap()
    map.layers = [...MAPVIEW]
    drawCrew(map as unknown as MlMap, [drawn('a', 'k1', 'x')])
    expect(map.layers.indexOf('crew-hit')).toBeLessThan(map.layers.indexOf('crew-casing'))
    expect(pickTap(hits('crew-hit'), nearHeat)?.layer.id).toBe('heat-pt')
    expect(pickTap(hits('crew-line-1', 'crew-casing', 'crew-hit'), nearHeat)?.layer.id).toBe('crew-line-1')
    expect(pickTap(hits('crew-start', 'crew-hit'), nearHeat)?.layer.id).toBe('crew-start')
    // With no heat near, the band still opens the track: a gloved finger beside the line.
    expect(pickTap(hits('crew-hit'), () => [])?.layer.id).toBe('crew-hit')
  })
})

describe('one look per person', () => {
  it('the same for the same key whatever else is in the list, and up to 24 people never share one', () => {
    const keys = Array.from({ length: 24 }, (_, i) => `person-${i}`)
    const styles = crewStyles(keys)
    expect(new Set([...styles.values()].map((s) => `${s.color}/${s.pattern}`)).size).toBe(24)
    for (const s of styles.values()) expect(CREW_COLORS).toContain(s.color)
    const alone = crewStyles(['person-3']).get('person-3')
    const withOthers = crewStyles(['zz-other', 'person-3']).get('person-3')
    expect(withOthers).toEqual(alone)
  })
})
