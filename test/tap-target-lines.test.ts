/**
 * A finger's width around the person's own lines (src/map/tap-target.ts): a
 * tap near one of their lines or recorded tracks opens it, not only a tap
 * right on its few drawn pixels. What must hold:
 *
 *  - within 22 px of a line's drawn edge (a 44 px finger touching it) the
 *    line opens, whatever its width, measured on the screen (any zoom);
 *  - something a finger aims at right under it still wins: a pin, a built-in
 *    pin or crew mark, a fire's point, a heat mark, another of the person's
 *    lines, a crew-mate's drawn track, a fire's drawn perimeter line;
 *  - beside the finger, a heat mark comes first, then a pin (within 20 px,
 *    as when planning a route): a danger tree is never harder to open than
 *    the track it stands on; then the nearest line, own first on a tie, a
 *    crew-mate's track measured like the person's own;
 *  - the inside of an area, a fire's perimeter's inside and the band round a
 *    crew track give way; from inside an area, an area's edge is no choice,
 *    only a limit a line must be nearer than;
 *  - 3D terrain (lines draped over the ground) and places behind the camera
 *    are measured where the map draws them, or not at all;
 *  - nothing changes for measuring, dropping a pin, or open ground.
 *
 * The map is stood in for by hits as MapLibre gives them (layer, geometry,
 * properties) and a projection: here a lon/lat of [x, y] is the screen pixel
 * (x, y), times `zoom`. MapView's own search round the finger runs on a
 * stand-in map in test/tap-near.test.ts.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Geometry, Position } from 'geojson'
import {
  CREW_TRACK_LAYER,
  DRAPE_STEP_PX,
  GUESS_SLACK_PX,
  measureNear,
  isPinLayer,
  LINE_REACH_PX,
  nearPx,
  OWN_LINE_LAYER,
  PIN_REACH_PX,
  pickTap,
  type NearHit,
  type Project,
  type TapHit,
} from '../src/map/tap-target'
import { CREW_TRACK_WIDTH } from '../src/map/crew-layer'
import { HEAT_TAP_SLOP_PX } from '../src/map/heat-layers'

type Hit = TapHit & { name: string }

const at = (zoom = 1) => (p: Position) => ({ x: p[0]! * zoom, y: p[1]! * zoom })

/** One of the person's own lines (or a recorded track) through these screen points. */
const line = (name: string, coords: Position[], width?: number): Hit => ({
  name,
  layer: { id: 'uf-line' },
  geometry: { type: 'LineString', coordinates: coords },
  properties: { id: name, ...(width === undefined ? {} : { width }) },
})
/** One of the person's own areas: its drawn edge (uf-line) and its inside (uf-fill), the same feature. */
const area = (name: string, ring: Position[]) => {
  const geometry: Geometry = { type: 'Polygon', coordinates: [[...ring, ring[0]!]] }
  return {
    edge: { name, layer: { id: 'uf-line' }, geometry, properties: { id: name, width: 3 } } as Hit,
    inside: { name, layer: { id: 'uf-fill' }, geometry, properties: { id: name } } as Hit,
  }
}
/** Something right under the finger, by its layer. */
const under = (layerId: string, name = layerId): Hit => ({ name, layer: { id: layerId } })
/** A crew-mate's track as the map finds it near the finger: its casing, drawn CREW_TRACK_WIDTH wide. */
const crewTrack = (name: string, coords: Position[]): Hit => ({
  name,
  layer: { id: CREW_TRACK_LAYER },
  geometry: { type: 'LineString', coordinates: coords },
  properties: { id: `crew:${name}` },
})
/** A pin (of any kind, by its layer) the map's square round the finger found. */
const pin = (layerId: string, name: string, x: number, y: number): Hit => ({
  name,
  layer: { id: layerId },
  geometry: { type: 'Point', coordinates: [x, y] },
  properties: { id: name },
})
const heat = (name: string, x: number, y: number): Hit => ({
  name,
  layer: { id: 'heat-pt' },
  geometry: { type: 'Point', coordinates: [x, y] },
  properties: { i: 0 },
})

/**
 * What a tap at `point` opens: `exact` is what the map found right under the
 * finger, `around` what its square round the finger found (MapView's nearTap),
 * measured as MapView measures it.
 */
function tap(point: { x: number; y: number }, exact: Hit[], around: Hit[], zoom = 1): string | undefined {
  const project = at(zoom)
  const near = (): NearHit<Hit>[] => around.map((hit) => ({ hit, px: nearPx(hit, point, project) }))
  return pickTap(exact, near)?.name
}

/** A track running across the screen at y = 100, from x = 0 to x = 400, drawn 3 px wide (the default). */
const TRACK = line('track', [[0, 100], [200, 100], [400, 100]])

describe('a finger’s width around the person’s own lines', () => {
  it('is 22 px past the drawn edge on each side: a 44 px finger touching the line', () => {
    expect(LINE_REACH_PX).toBe(22)
    // Wider than the heat marks' allowance: a line is long and thin, a finger is wide.
    expect(LINE_REACH_PX).toBeGreaterThanOrEqual(HEAT_TAP_SLOP_PX)
  })

  it('opens the line from 5, 15 and 22 px past its edge, on either side; not from 25 or 30', () => {
    // On the line itself the map finds it right under the finger.
    expect(tap({ x: 120, y: 100 }, [TRACK], [TRACK])).toBe('track')
    for (const off of [1.5 + 5, 1.5 + 15, 1.5 + 22]) {
      expect(tap({ x: 120, y: 100 + off }, [], [TRACK]), `${off} px below`).toBe('track')
      expect(tap({ x: 120, y: 100 - off }, [], [TRACK]), `${off} px above`).toBe('track')
    }
    expect(tap({ x: 120, y: 125 }, [], [TRACK])).toBeUndefined()
    expect(tap({ x: 120, y: 130 }, [], [TRACK])).toBeUndefined()
  })

  it('past the ends of a line and at its corners: measured to the nearest piece of it', () => {
    const bent = line('bent', [[0, 0], [100, 0], [100, 100]])
    expect(tap({ x: 115, y: -15 }, [], [bent])).toBe('bent') // 21 px from the corner, less half the width
    expect(tap({ x: 50, y: 20 }, [], [bent])).toBe('bent')
    expect(tap({ x: 125, y: -25 }, [], [bent])).toBeUndefined() // 35 px from the corner
    expect(tap({ x: -20, y: 0 }, [], [bent])).toBe('bent') // past its start
  })

  it('a line of any width: 22 px past its own drawn edge', () => {
    for (const width of [1, 2, 3, 4, 6, 8, 20]) {
      const wide = line(`w${width}`, [[0, 100], [400, 100]], width)
      expect(tap({ x: 200, y: 100 + width / 2 + 21.5 }, [], [wide]), `${width} px`).toBe(`w${width}`)
      expect(tap({ x: 200, y: 100 + width / 2 + 23 }, [], [wide]), `${width} px`).toBeUndefined()
    }
    // No width given: the map draws it 3 px wide (DEFAULT_LINE_WIDTH).
    expect(tap({ x: 200, y: 100 + 1.5 + 21.5 }, [], [line('plain', [[0, 100], [400, 100]])])).toBe('plain')
  })

  it('at any zoom: measured on the screen, not on the ground', () => {
    // The same line, the same finger 15 px away on the screen, zoomed out and in.
    for (const zoom of [1 / 64, 1, 64]) {
      const z = line('z', [[0, 100 / zoom], [400 / zoom, 100 / zoom]])
      expect(tap({ x: 120, y: 115 }, [], [z], zoom), `×${zoom}`).toBe('z')
      expect(tap({ x: 120, y: 140 }, [], [z], zoom), `×${zoom}`).toBeUndefined()
    }
  })

  it('a recorded track with gaps (several pieces): the nearest piece', () => {
    const gaps: Hit = {
      name: 'gaps',
      layer: { id: 'uf-line' },
      geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [100, 0]], [[300, 0], [400, 0]]] },
      properties: { id: 'gaps', width: 3 },
    }
    expect(tap({ x: 50, y: 15 }, [], [gaps])).toBe('gaps')
    expect(tap({ x: 350, y: -15 }, [], [gaps])).toBe('gaps')
    expect(tap({ x: 200, y: 0 }, [], [gaps])).toBeUndefined() // in the gap, 100 px from either piece
  })

  it('open ground far from everything, and only the base map under the finger: nothing opens', () => {
    expect(tap({ x: 120, y: 160 }, [], [TRACK])).toBeUndefined()
    expect(tap({ x: 120, y: 160 }, [under('roads'), under('water'), under('grid-lines')], [])).toBeUndefined()
    expect(tap({ x: 120, y: 112 }, [under('roads'), under('satellite')], [TRACK])).toBe('track')
  })
})

describe('right under the finger wins over a line beside it', () => {
  /** 10 px below the track: within reach of it. */
  const BESIDE = { x: 120, y: 110 }

  it('without anything under the finger the track opens (the control for each case below)', () => {
    expect(tap(BESIDE, [], [TRACK])).toBe('track')
  })

  it('the person’s own pin', () => {
    expect(tap(BESIDE, [], [TRACK])).toBe('track')
    expect(tap(BESIDE, [under('uf-sym', 'pin')], [TRACK])).toBe('pin')
    expect(tap(BESIDE, [under('uf-pts', 'pin')], [TRACK])).toBe('pin')
  })

  it('a built-in pin, and a crew-mate’s mark', () => {
    expect(tap(BESIDE, [], [TRACK])).toBe('track')
    expect(tap(BESIDE, [under('ref-sym', 'built-in')], [TRACK])).toBe('built-in')
    expect(tap(BESIDE, [under('ref-pts', 'built-in'), under('uf-fill', 'area')], [TRACK])).toBe('built-in')
    expect(tap(BESIDE, [under('crew-mark-sym', 'crew mark')], [TRACK])).toBe('crew mark')
  })

  it('a live fire’s point', () => {
    expect(tap(BESIDE, [], [TRACK])).toBe('track')
    expect(tap(BESIDE, [under('live-pts', 'fire'), under('live-perim-fill')], [TRACK])).toBe('fire')
  })

  it('a heat mark right under the finger, even nearer the line than the finger is', () => {
    expect(tap(BESIDE, [], [TRACK])).toBe('track')
    expect(tap(BESIDE, [under('heat-pt', 'heat')], [TRACK])).toBe('heat')
    expect(tap(BESIDE, [under('heat-sq-fill', 'square'), under('uf-fill')], [TRACK])).toBe('square')
  })

  it('another of the person’s lines right under the finger, though the line beside is the one the finger is nearer the middle of', () => {
    const other = line('other', [[0, 108], [400, 108]], 8) // drawn from 104 to 112: the finger at 110 is on it
    expect(tap(BESIDE, [], [TRACK])).toBe('track')
    expect(tap(BESIDE, [other], [other, TRACK])).toBe('other')
  })

  it('a crew-mate’s drawn track right under the finger (its line, its casing, its start)', () => {
    expect(tap(BESIDE, [under('crew-hit')], [TRACK])).toBe('track')
    expect(tap(BESIDE, [under('crew-line-1', 'crew'), under('crew-casing'), under('crew-hit')], [TRACK])).toBe('crew')
    expect(tap(BESIDE, [under('crew-casing', 'crew'), under('crew-hit')], [TRACK])).toBe('crew')
    expect(tap(BESIDE, [under('crew-start', 'crew')], [TRACK])).toBe('crew')
  })

  it('asks the map what is near only when nothing a finger aims at is under it', () => {
    let asked = 0
    const near = () => {
      asked++
      return [{ hit: TRACK, px: 5 }]
    }
    for (const id of ['uf-sym', 'ref-pts', 'crew-mark-pt', 'live-pts', 'heat-pt', 'uf-line', 'crew-line-0', 'crew-casing', 'crew-start']) {
      pickTap([under(id)], near)
    }
    expect(asked).toBe(0)
    for (const id of ['uf-fill', 'live-perim-fill', 'live-perim-line', 'crew-hit']) pickTap([under(id)], near)
    pickTap([], near)
    expect(asked).toBe(5)
  })
})

describe('a pin beside the finger', () => {
  /** 5 px below the track (3.5 past its drawn edge), 12 px from the pin's middle. */
  const FINGER = { x: 120, y: 105 }
  const PIN_AT = [120 + Math.sqrt(12 ** 2 - 0), 105] as const // 12 px to the right of the finger

  it('reaches 8 px past its drawn edge (tap-near.ts grows the map’s own hit box by that): planning a route keeps its own 20 px square', () => {
    expect(PIN_REACH_PX).toBe(8)
    const nav = readFileSync(join(import.meta.dirname, '../src/hooks/useNavTools.tsx'), 'utf8')
    expect(nav).toContain('const TAP_SLOP_PX = 20')
  })

  const PINS: [string, string][] = [
    ['uf-sym', 'the person’s own pin: a danger tree they marked while recording'],
    ['uf-pts', 'the person’s own plain pin (imported ones too)'],
    ['crew-mark-sym', 'a crew-mate’s danger tree'],
    ['crew-mark-ring', 'the ring round a crew-mate’s mark'],
    ['crew-mark-pt', 'a crew-mate’s plain pin'],
    ['ref-sym', 'a built-in pin (a medical centre)'],
    ['ref-pts', 'a built-in plain pin'],
    ['live-pts', 'a live fire’s point'],
  ]
  for (const [layerId, what] of PINS) {
    it(`${what}, 12 px away, opens before the track 5 px away`, () => {
      expect(isPinLayer(layerId)).toBe(true)
      const p = pin(layerId, 'pin', PIN_AT[0], PIN_AT[1])
      // Control: without the pin, the track.
      expect(tap(FINGER, [], [TRACK])).toBe('track')
      expect(tap(FINGER, [], [TRACK, p])).toBe('pin')
      expect(tap(FINGER, [], [p, TRACK])).toBe('pin')
      // From inside an area, a fire's perimeter, or the band round a crew track, the same.
      expect(tap(FINGER, [under('uf-fill', 'area')], [TRACK, p])).toBe('pin')
      expect(tap(FINGER, [under('live-perim-fill', 'fire')], [TRACK, p])).toBe('pin')
      expect(tap(FINGER, [under('crew-hit', 'crew')], [TRACK, p])).toBe('pin')
    })
  }

  it('of several pins, the nearest', () => {
    const far = pin('uf-sym', 'far', 135, 105) // 15 px
    const near = pin('crew-mark-sym', 'near', 120, 114) // 9 px
    expect(tap(FINGER, [], [far, TRACK, near])).toBe('near')
    expect(tap(FINGER, [], [near, far])).toBe('near')
  })

  it('a heat mark beside the finger still comes first, as before pins had a reach', () => {
    expect(tap(FINGER, [], [pin('uf-sym', 'pin', 125, 105), heat('heat', 132, 105)])).toBe('heat')
  })

  it('right on a fire’s drawn perimeter line, the fire, though a pin or a line is beside the finger', () => {
    const p = pin('uf-sym', 'pin', PIN_AT[0], PIN_AT[1])
    expect(tap(FINGER, [under('live-perim-line', 'fire'), under('live-perim-fill')], [TRACK, p])).toBe('fire')
  })

  it('the safe tree beside the person’s danger tree opens nothing itself: right on it, no line opens either; beside it, the line', () => {
    expect(isPinLayer('crew-own-safe')).toBe(false)
    expect(tap(FINGER, [under('crew-own-safe')], [TRACK])).toBeUndefined()
    expect(tap(FINGER, [under('crew-own-safe'), under('uf-fill', 'area')], [TRACK])).toBe('area')
    // Not right on it (no dead strip beside it): the track, or its own pin when that is near.
    const safe = pin('crew-own-safe', 'safe', 130, 100)
    expect(tap(FINGER, [], [TRACK, safe])).toBe('track')
    expect(tap(FINGER, [], [TRACK, safe, pin('uf-sym', 'danger tree', 125, 112)])).toBe('danger tree')
  })

  it('names are not pins', () => {
    for (const id of ['uf-label', 'ref-label', 'crew-mark-label', 'live-pts-label', 'uf-line', 'uf-fill', 'heat-pt', 'roads']) {
      expect(isPinLayer(id), id).toBe(false)
    }
    expect(tap(FINGER, [under('uf-label'), under('roads')], [TRACK, under('ref-label')])).toBe('track')
  })
})

describe('a heat mark beside the finger', () => {
  const FINGER = { x: 120, y: 103 } // 1.5 px past the track's drawn edge

  it('opens before a line, though the line is nearer', () => {
    expect(tap(FINGER, [], [TRACK])).toBe('track')
    expect(tap(FINGER, [], [heat('heat', 120, 116), TRACK])).toBe('heat') // 13 px to the mark
  })

  it('a heat square (up close) too', () => {
    const square: Hit = {
      name: 'square',
      layer: { id: 'heat-sq-fill' },
      geometry: { type: 'Polygon', coordinates: [[[100, 120], [160, 120], [160, 180], [100, 180], [100, 120]]] },
      properties: { i: 3 },
    }
    expect(tap({ x: 130, y: 103 }, [], [TRACK, square])).toBe('square')
  })

  it('inside one of the person’s areas, near its edge: the heat mark, not the area (the edge 5 px away, the mark 8)', () => {
    const SQUARE = area('square', [[100, 100], [300, 100], [300, 300], [100, 300]])
    const finger = { x: 200, y: 106.5 } // 6.5 px from the edge's middle: 5 px past its drawn edge
    expect(nearPx(SQUARE.edge, finger, at())).toBe(5)
    expect(tap(finger, [SQUARE.inside], [SQUARE.edge, heat('heat', 200, 114.5)])).toBe('heat')
    expect(tap(finger, [SQUARE.inside], [heat('heat', 200, 114.5), SQUARE.edge])).toBe('heat')
    expect(tap(finger, [SQUARE.inside], [SQUARE.edge])).toBe('square')
  })

  it('right on a fire’s drawn perimeter line: the heat mark, as before', () => {
    expect(tap(FINGER, [under('live-perim-line', 'fire')], [heat('heat', 125, 110), TRACK])).toBe('heat')
  })
})

describe('what gives way to a line beside the finger', () => {
  /** A big area, 0–400 × 0–400, with a track through it at y = 200. */
  const BIG = area('big', [[0, 0], [400, 0], [400, 400], [0, 400]])
  const THROUGH = line('through', [[50, 200], [350, 200]])

  it('the inside of one of the person’s areas: a track drawn inside it opens from beside it', () => {
    expect(tap({ x: 200, y: 212 }, [BIG.inside], [THROUGH])).toBe('through')
    // Away from the track, the area, as before.
    expect(tap({ x: 200, y: 300 }, [BIG.inside], [THROUGH])).toBe('big')
  })

  it('a fire’s perimeter, inside: the line', () => {
    expect(tap({ x: 200, y: 212 }, [under('live-perim-fill', 'fire')], [THROUGH])).toBe('through')
    expect(tap({ x: 200, y: 300 }, [under('live-perim-fill', 'fire')], [THROUGH])).toBe('fire')
  })

  it('a fire’s drawn perimeter line right under the finger: the fire, as before (a small perimeter zoomed out opens from more than its point)', () => {
    expect(tap({ x: 200, y: 212 }, [under('live-perim-line', 'fire'), under('live-perim-fill')], [THROUGH])).toBe('fire')
    expect(tap({ x: 200, y: 212 }, [under('live-perim-line', 'fire')], [THROUGH])).toBe('fire')
  })
})

describe('a crew-mate’s track and the person’s own line, both beside the finger', () => {
  const OWN = line('own', [[0, 100], [400, 100]])
  const CREW = crewTrack('crew', [[0, 130], [400, 130]]) // walking alongside, 30 px apart

  it('the crew track is measured to its drawn edge, its casing', () => {
    expect(CREW_TRACK_WIDTH).toBe(7)
    expect(nearPx(CREW, { x: 200, y: 120 }, at())).toBe(10 - 3.5)
  })

  it('the nearer opens: the crew track the finger is nearly on, before the person’s own further off', () => {
    // The finger 4 px past the crew track's casing, in its unseen band, 20.5 px past the own line's edge.
    const finger = { x: 200, y: 122.5 }
    expect(tap(finger, [under('crew-hit', 'band')], [OWN, CREW])).toBe('crew')
    expect(tap(finger, [], [CREW, OWN])).toBe('crew')
    // Nearer the own line: the own line.
    expect(tap({ x: 200, y: 108 }, [under('crew-hit', 'band')], [CREW, OWN])).toBe('own')
  })

  it('on a tie, the person’s own', () => {
    const tie = pickTap<Hit>([], () => [
      { hit: CREW, px: 6 },
      { hit: OWN, px: 6 },
    ])
    expect(tie?.name).toBe('own')
  })

  it('without the Crew layer, the own line opens: nothing else is needed', () => {
    expect(tap({ x: 200, y: 122.5 }, [], [OWN])).toBe('own')
  })

  it('a crew track alone beside the finger opens from as far as the person’s own would', () => {
    expect(tap({ x: 200, y: 130 + 3.5 + 21 }, [], [CREW])).toBe('crew')
    expect(tap({ x: 200, y: 130 + 3.5 + 23 }, [], [CREW])).toBeUndefined()
  })

  it('inside one of the person’s areas, a crew track drawn through it opens from beside it too', () => {
    const BIG = area('big', [[-100, -100], [500, -100], [500, 500], [-100, 500]])
    expect(tap({ x: 200, y: 140 }, [BIG.inside], [CREW, BIG.edge])).toBe('crew')
  })
})

describe('areas: their edge is a line too', () => {
  const SQUARE = area('square', [[100, 100], [300, 100], [300, 300], [100, 300]])

  it('a tap just outside an area’s edge opens the area', () => {
    expect(tap({ x: 200, y: 85 }, [], [SQUARE.edge])).toBe('square')
    expect(tap({ x: 315, y: 200 }, [], [SQUARE.edge])).toBe('square')
    expect(tap({ x: 200, y: 60 }, [], [SQUARE.edge])).toBeUndefined()
  })

  it('a tap inside opens the area, near its edge or not', () => {
    expect(tap({ x: 200, y: 110 }, [SQUARE.inside], [SQUARE.edge])).toBe('square')
    expect(tap({ x: 200, y: 200 }, [SQUARE.inside], [])).toBe('square')
  })

  it('from inside, a line opens only if nearer than the area’s edge: a road just outside never takes the tap', () => {
    const road = line('road', [[100 - 10, 0], [100 - 10, 400]]) // 10 px outside the square's left edge
    expect(tap({ x: 85, y: 200 }, [], [road, SQUARE.edge])).toBe('road') // outside, nearer the road
    expect(tap({ x: 106, y: 200 }, [SQUARE.inside], [road, SQUARE.edge])).toBe('square')
    expect(tap({ x: 106, y: 200 }, [SQUARE.inside], [SQUARE.edge, road])).toBe('square')
    // A track inside the square, nearer the finger than the edge: the track.
    const inner = line('inner', [[115, 100], [115, 300]])
    expect(tap({ x: 108, y: 200 }, [SQUARE.inside], [SQUARE.edge, inner])).toBe('inner')
    // The same track, the finger nearer the edge: the square.
    expect(tap({ x: 103, y: 200 }, [SQUARE.inside], [SQUARE.edge, inner])).toBe('square')
    // Just as near as the edge (6 px past each drawn edge): the square, the edge being the limit.
    expect(nearPx(SQUARE.edge, { x: 107.5, y: 200 }, at())).toBe(nearPx(inner, { x: 107.5, y: 200 }, at()))
    expect(tap({ x: 107.5, y: 200 }, [SQUARE.inside], [SQUARE.edge, inner])).toBe('square')
    expect(tap({ x: 107.5, y: 200 }, [SQUARE.inside], [inner, SQUARE.edge])).toBe('square')
  })

  it('two areas side by side: a tap inside one, beside the edge they share, opens the one it is in', () => {
    const left = area('left', [[0, 0], [100, 0], [100, 100], [0, 100]])
    // The neighbour's copy of the shared edge, a hair nearer the finger (drawn from its own points).
    const right = area('right', [[99.8, 0], [200, 0], [200, 100], [99.8, 100]])
    expect(tap({ x: 92, y: 50 }, [left.inside], [right.edge, left.edge])).toBe('left')
    expect(tap({ x: 108, y: 50 }, [right.inside], [left.edge, right.edge])).toBe('right')
  })
})

describe('two lines near the finger', () => {
  const A = line('a', [[0, 100], [400, 100]])
  const B = line('b', [[0, 130], [400, 130]])

  it('the nearer one opens, whichever the map listed first', () => {
    expect(tap({ x: 200, y: 110 }, [], [A, B])).toBe('a')
    expect(tap({ x: 200, y: 110 }, [], [B, A])).toBe('a')
    expect(tap({ x: 200, y: 122 }, [], [A, B])).toBe('b')
    expect(tap({ x: 200, y: 122 }, [], [B, A])).toBe('b')
  })

  it('nearer by its drawn edge: a wide line whose edge is nearer opens before a thin one whose middle is', () => {
    const thin = line('thin', [[0, 100], [400, 100]], 1) // edge at 100.5
    const wide = line('wide', [[0, 124], [400, 124]], 20) // edge at 114
    expect(tap({ x: 200, y: 110 }, [], [thin, wide])).toBe('wide') // 9.5 px to the thin one's edge, 4 to the wide one's
  })
})

describe('how far: nearPx', () => {
  const finger = { x: 0, y: 0 }

  it('to a point’s middle; to a line’s drawn edge, never below 0', () => {
    expect(nearPx(heat('h', 3, 4), finger, at())).toBe(5)
    expect(nearPx(line('l', [[-10, 10], [10, 10]], 4), finger, at())).toBe(8)
    expect(nearPx(line('l', [[-10, 1], [10, 1]], 8), finger, at())).toBe(0)
  })

  it('to an area’s outline, inside or out, its holes included, and around its last corner back to its first', () => {
    const ring: Position[] = [[-50, -50], [50, -50], [50, 50], [-50, 50]]
    const hole: Position[] = [[-5, -5], [5, -5], [5, 5], [-5, 5], [-5, -5]]
    const edge = (coordinates: Position[][]): TapHit => ({ layer: { id: 'uf-line' }, geometry: { type: 'Polygon', coordinates }, properties: { width: 2 } })
    expect(nearPx(edge([ring]), finger, at())).toBe(49) // to the nearest side, from inside: the ring isn't closed here
    expect(nearPx(edge([ring, hole]), finger, at())).toBe(4)
    const multi: TapHit = { layer: { id: 'heat-sq-fill' }, geometry: { type: 'MultiPolygon', coordinates: [[ring.map(([x, y]) => [x! + 200, y!])]] }, properties: {} }
    expect(nearPx(multi, finger, at())).toBe(150)
  })

  it('nothing to measure: never near', () => {
    expect(nearPx({ layer: { id: OWN_LINE_LAYER } }, finger, at())).toBe(Infinity)
    expect(pickTap([], () => [{ hit: { layer: { id: OWN_LINE_LAYER } }, px: nearPx({ layer: { id: OWN_LINE_LAYER } }, finger, at()) }])).toBeUndefined()
  })

  it('only lines count as lines beside the finger: names and fills don’t', () => {
    expect(pickTap([], () => [{ hit: under('uf-label'), px: 2 }])).toBeUndefined()
    expect(pickTap([], () => [{ hit: under('crew-line-1'), px: 2 }])).toBeUndefined()
    expect(pickTap([], () => [{ hit: under('live-perim-line'), px: 2 }])).toBeUndefined()
    expect(pickTap([], () => [{ hit: under('uf-fill'), px: 2 }])).toBeUndefined()
  })

  /** Real places: 0.0001° of longitude is 10 px across, latitude up the screen; nothing behind the camera. */
  const lon0 = -120.5
  const lat0 = 50.5
  const flat = ([lon, lat]: Position) => ({ x: (lon! - lon0) * 1e5, y: (lat0 - lat!) * 1e5 })

  it('with 3D terrain, where the line is drawn over the ground, not the straight chord between its corners', () => {
    // A line straight across a valley: its two corners on the rims, its middle 100 px lower on the screen.
    const valley: Project = (p) => {
      const at = flat(p)
      const across = at.x / 400 // 0 at one rim, 1 at the other
      return { x: at.x, y: at.y + 400 * across * (1 - across) }
    }
    const crossing = line('crossing', [[lon0, lat0], [lon0 + 0.004, lat0]])
    const onTheFloor = { x: 200, y: 100 } // where the map draws the line's middle
    expect(DRAPE_STEP_PX).toBeLessThanOrEqual(16)
    expect(nearPx(crossing, onTheFloor, valley)).toBeGreaterThan(90) // the chord: as if drawn straight
    expect(nearPx(crossing, onTheFloor, valley, { drapeStepPx: DRAPE_STEP_PX })).toBeLessThan(2)
    expect(pickTap<Hit>([], () => [{ hit: crossing, px: nearPx(crossing, onTheFloor, valley, { drapeStepPx: DRAPE_STEP_PX }) }])?.name).toBe('crossing')
  })

  it('with a ground region, only the part of a line on the ground near the finger is put on the screen', () => {
    let asked = 0
    const counting: Project = (p) => {
      asked++
      return flat(p)
    }
    // A 2,000-corner line along y = 100 (lat0 − 0.001), 10 px between corners: 20,000 px long.
    const corners: Position[] = Array.from({ length: 2000 }, (_, i) => [lon0 + i * 0.0001, lat0 - 0.001])
    const long = line('long', corners)
    const finger = { x: 5000, y: 110 } // 10 px below it, half way along
    const region = { west: lon0 + 0.0496, east: lon0 + 0.0504, south: lat0 - 0.0016, north: lat0 - 0.0004 }
    expect(nearPx(long, finger, counting)).toBeCloseTo(10 - 1.5, 6)
    expect(asked).toBeGreaterThan(2000)
    asked = 0
    expect(nearPx(long, finger, counting, { region })).toBeCloseTo(10 - 1.5, 6)
    expect(asked).toBeLessThan(40)
    // A piece crossing the region with both corners outside it is cut to it, not dropped.
    const across = line('across', [[lon0, lat0 - 0.001], [lon0 + 0.2, lat0 - 0.001]])
    expect(nearPx(across, finger, flat, { region })).toBeCloseTo(10 - 1.5, 6)
    // Nothing of it on that ground: not measured at all, the map never asked.
    asked = 0
    const away = line('away', [[lon0, lat0 - 0.01], [lon0 + 0.2, lat0 - 0.01]])
    expect(nearPx(away, finger, counting, { region })).toBe(Infinity)
    expect(asked).toBe(0)
  })

  it('given a guess at where places are, the nearest pieces of all the lines first: a limit on places leaves out only the far ones', () => {
    // A tangle of 1,500 corners 40 px or more off the finger, listed first, and a plain line 3 px off it, listed last.
    const tangle = line('tangle', Array.from({ length: 1500 }, (_, i) => [lon0 + (i % 40) * 0.00005, lat0 - 0.0014 - (i % 7) * 0.00001] as Position))
    const plain = line('plain', [[lon0, lat0 - 0.001 - 0.00003], [lon0 + 0.002, lat0 - 0.001 - 0.00003]])
    const finger = { x: 100, y: 100 }
    let granted = 0
    /** The map, asked about at most 50 places. */
    const limited: Project = (p) => (granted >= 50 ? null : (granted++, flat(p)))
    // In the order found, the limit runs out in the tangle: the plain line is never measured.
    const asFound = measureNear([tangle, plain], finger, limited)
    expect(asFound[1]!.px).toBe(Infinity)
    // Nearest guessed first: the plain line; the tangle, guessed more than GUESS_SLACK_PX further, not measured at all.
    granted = 0
    const nearestFirst = measureNear([tangle, plain], finger, limited, { guess: flat })
    expect(nearestFirst[1]!.px).toBeCloseTo(3 - 1.5, 6)
    expect(nearestFirst[0]!.px).toBe(Infinity)
    expect(granted).toBe(2)
    expect(pickTap<Hit>([], () => nearestFirst)?.name).toBe('plain')
    // A guess off by less than the slack still finds the nearest: here 15 px off, the same way for every place.
    granted = 0
    const off = (p: Position) => ({ x: flat(p).x + 9, y: flat(p).y + 12 })
    expect(measureNear([tangle, plain], finger, limited, { guess: off })[1]!.px).toBeCloseTo(3 - 1.5, 6)
    expect(GUESS_SLACK_PX).toBeGreaterThanOrEqual(15)
  })

  it('a piece running behind the camera is measured only up to the camera; one wholly behind it, not at all', () => {
    // Behind the camera: south of 50.499 (the camera looks north). The map would draw it mirrored.
    const camera: Project = (p) => (p[1]! < 50.499 ? null : flat(p))
    const long = line('long', [[lon0, lat0], [lon0, 50.49]]) // from in view to far behind the camera
    // Beside the part in front of the camera (x = 0, y from 0 down to 100): in reach.
    expect(nearPx(long, { x: 10, y: 50 }, camera)).toBeCloseTo(10 - 1.5, 3)
    // Where the part behind the camera would be (y 100 to 1000): nothing there.
    expect(nearPx(long, { x: 5, y: 500 }, camera)).toBeGreaterThan(300)
    expect(nearPx(line('behind', [[lon0, 50.495], [lon0 + 0.001, 50.49]]), { x: 0, y: 0 }, camera)).toBe(Infinity)
    expect(nearPx(heat('h', lon0, 50.49), { x: 0, y: 1000 }, camera)).toBe(Infinity)
  })
})

describe('on the map (MapView)', () => {
  const view = readFileSync(join(import.meta.dirname, '../src/map/MapView.tsx'), 'utf8')

  it('looks round the finger with tap-near.ts’s nearTap (test/tap-near.test.ts runs it)', () => {
    expect(view).toContain("import { nearTap } from './tap-near'")
    expect(view).toContain('pickTap(map.queryRenderedFeatures(e.point), () => nearTap(map, e.point, { heatOnly: planningRouteRef.current }))')
    expect(OWN_LINE_LAYER).toBe('uf-line')
  })

  it('while a route is being planned, only heat is looked for beside the finger: a fire’s popup opens only from right on its point', () => {
    const app = readFileSync(join(import.meta.dirname, '../src/App.tsx'), 'utf8')
    expect(app).toContain('planningRoute={navTools.ownsMapTaps}')
    const nav = readFileSync(join(import.meta.dirname, '../src/hooks/useNavTools.tsx'), 'utf8')
    expect(nav).toContain("ownsMapTaps: open === 'route'")
  })

  it('draws nothing new: the person’s layers are the same five, none of them unseen', () => {
    const ids = [...view.matchAll(/id: '(uf-[a-z-]+)'/g)].map((m) => m[1])
    expect(ids).toEqual(['uf-fill', 'uf-line', 'uf-pts', 'uf-sym', 'uf-label'])
    expect(view).not.toMatch(/'line-opacity': 0[,\s}]/)
  })

  it('measuring and dropping a pin take the tap before anything opens', () => {
    const click = view.slice(view.indexOf("map.on('click', (e) => {"))
    const measuring = click.indexOf('if (measureModeRef.current)')
    const pinMode = click.indexOf('if (pinModeRef.current)')
    const opening = click.indexOf('pickTap(')
    expect(measuring).toBeGreaterThan(-1)
    expect(pinMode).toBeGreaterThan(measuring)
    expect(opening).toBeGreaterThan(pinMode)
    expect(click.slice(measuring, opening)).toMatch(/setMeasurePoints[\s\S]*return[\s\S]*onDropPinRef[\s\S]*return/)
  })
})
