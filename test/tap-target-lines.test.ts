/**
 * A finger's width around the person's own lines (src/map/tap-target.ts): a
 * tap near one of their lines or recorded tracks opens it, not only a tap
 * right on its few drawn pixels. What must hold:
 *
 *  - within 22 px of a line's drawn edge (a 44 px finger touching it) the
 *    line opens, whatever its width, measured on the screen (any zoom);
 *  - something a finger aims at right under it still wins: a pin, a built-in
 *    pin or crew mark, a fire's point, a heat mark, another of the person's
 *    lines, a crew-mate's drawn track;
 *  - the inside of an area, a fire's perimeter and the band round a crew
 *    track give way to a line near the finger; an area's edge never takes a
 *    tap from inside one of the person's areas;
 *  - of two lines near the finger the nearer opens; the person's own line
 *    before a crew-mate's track when both are only near;
 *  - a line never takes a tap from a heat mark or square beside the finger,
 *    nor from a pin, built-in pin, crew-mate's mark (a danger tree among
 *    them), safe tree or fire's point the finger touches: those taps open
 *    what they did before;
 *  - nothing changes for measuring, dropping a pin, or open ground.
 *
 * The map is stood in for by hits as MapLibre gives them (layer, geometry,
 * properties) and a projection: here a lon/lat of [x, y] is the screen pixel
 * (x, y), times `zoom`.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Geometry, Position } from 'geojson'
import { isSmallTarget, LINE_REACH_PX, nearPx, OWN_LINE_LAYER, pickTap, tapRank, type NearHit, type TapHit } from '../src/map/tap-target'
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

describe('what gives way to a line beside the finger', () => {
  /** A big area, 0–400 × 0–400, with a track through it at y = 200. */
  const BIG = area('big', [[0, 0], [400, 0], [400, 400], [0, 400]])
  const THROUGH = line('through', [[50, 200], [350, 200]])

  it('the inside of one of the person’s areas: a track drawn inside it opens from beside it', () => {
    expect(tap({ x: 200, y: 212 }, [BIG.inside], [THROUGH])).toBe('through')
    // Away from the track, the area, as before.
    expect(tap({ x: 200, y: 300 }, [BIG.inside], [THROUGH])).toBe('big')
  })

  it('a fire’s perimeter, inside or right on its drawn edge', () => {
    expect(tap({ x: 200, y: 212 }, [under('live-perim-fill', 'fire')], [THROUGH])).toBe('through')
    expect(tap({ x: 200, y: 212 }, [under('live-perim-line', 'fire'), under('live-perim-fill')], [THROUGH])).toBe('through')
    expect(tap({ x: 200, y: 300 }, [under('live-perim-fill', 'fire')], [THROUGH])).toBe('fire')
  })

  it('a crew-mate’s track only near the finger (its unseen band): the person’s own line first, though the crew track is nearer', () => {
    expect(tap({ x: 200, y: 215 }, [under('crew-hit', 'crew')], [THROUGH])).toBe('through')
    // The crew track alone, as before.
    expect(tap({ x: 200, y: 300 }, [under('crew-hit', 'crew')], [THROUGH])).toBe('crew')
    expect(tapRank('uf-line')).toBeLessThan(tapRank('crew-hit')!)
  })

  it('without the Crew layer, the same line opens: the rule needs no crew band', () => {
    expect(tap({ x: 200, y: 215 }, [], [THROUGH])).toBe('through')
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

  it('a line just outside an area never takes a tap from inside it: the area’s own edge is nearer', () => {
    const road = line('road', [[100 - 10, 0], [100 - 10, 400]]) // 10 px outside the square's left edge
    expect(tap({ x: 85, y: 200 }, [], [road, SQUARE.edge])).toBe('road') // outside, nearer the road
    expect(tap({ x: 106, y: 200 }, [SQUARE.inside], [road, SQUARE.edge])).toBe('square')
    expect(tap({ x: 106, y: 200 }, [SQUARE.inside], [SQUARE.edge, road])).toBe('square')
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

describe('a line never takes a tap from something small beside the finger', () => {
  /** 10 px below the track: within reach of it. */
  const BESIDE = { x: 120, y: 110 }
  /** Something small the map's square round the finger found, its middle `px` from the finger. */
  const small = (layerId: string, name: string, x: number, y: number): Hit => ({
    name,
    layer: { id: layerId },
    geometry: { type: 'Point', coordinates: [x, y] },
    properties: { id: name },
  })

  it('a heat mark beside the finger opens, as before, though the line is nearer', () => {
    expect(tap(BESIDE, [], [TRACK])).toBe('track')
    expect(tap({ x: 120, y: 103 }, [], [heat('heat', 120, 116), TRACK])).toBe('heat') // 1.5 px to the line's edge, 13 to the mark
    expect(tap(BESIDE, [under('uf-fill')], [TRACK, heat('heat', 128, 118)])).toBe('heat')
  })

  it('a heat square beside the finger (up close) opens, as before, though the line is nearer', () => {
    const square: Hit = {
      name: 'square',
      layer: { id: 'heat-sq-fill' },
      geometry: { type: 'Polygon', coordinates: [[[100, 120], [160, 120], [160, 180], [100, 180], [100, 120]]] },
      properties: { i: 3 },
    }
    expect(tap({ x: 130, y: 103 }, [], [TRACK, square])).toBe('square') // 1.5 px to the line's edge, 17 to the square
    expect(tap({ x: 130, y: 103 }, [], [TRACK])).toBe('track')
  })

  const SMALL: [string, string][] = [
    ['uf-sym', 'the person’s own pin (a danger tree they marked)'],
    ['uf-pts', 'the person’s own plain pin'],
    ['ref-sym', 'a built-in pin'],
    ['ref-pts', 'a built-in plain pin'],
    ['crew-mark-sym', 'a crew-mate’s mark (a danger tree)'],
    ['crew-mark-ring', 'the ring round a crew-mate’s mark'],
    ['crew-mark-pt', 'a crew-mate’s plain pin'],
    ['crew-own-safe', 'the safe tree beside the person’s danger tree'],
    ['live-pts', 'a live fire’s point'],
  ]

  for (const [layerId, what] of SMALL) {
    it(`${what} within the finger’s 44 px: what opened before opens, not the line`, () => {
      expect(isSmallTarget(layerId)).toBe(true)
      const near = small(layerId, 'small', 135, 120) // the finger touches it: 18 px from its middle
      // Control: the same finger with nothing small near opens the line.
      expect(tap(BESIDE, [], [TRACK])).toBe('track')
      expect(tap(BESIDE, [], [TRACK, near])).toBeUndefined()
      expect(tap(BESIDE, [], [near, TRACK])).toBeUndefined()
      expect(tap(BESIDE, [under('uf-fill', 'area')], [TRACK, near])).toBe('area')
      expect(tap(BESIDE, [under('live-perim-fill', 'fire')], [near, TRACK])).toBe('fire')
      // Right on the line, the line, as before.
      expect(tap({ x: 120, y: 100 }, [TRACK], [TRACK, near])).toBe('track')
    })
  }

  it('the safe tree right under the finger (it opens nothing itself): not the line beside it', () => {
    expect(tapRank('crew-own-safe')).toBeNull()
    expect(tap(BESIDE, [under('crew-own-safe')], [TRACK])).toBeUndefined()
    expect(tap(BESIDE, [under('crew-own-safe'), under('uf-fill', 'area')], [TRACK])).toBe('area')
  })

  it('names, lines and fills are not small targets: they don’t keep a line’s reach off', () => {
    for (const id of ['uf-label', 'ref-label', 'crew-mark-label', 'uf-line', 'uf-fill', 'crew-hit', 'crew-line-1', 'live-perim-fill', 'heat-pt', 'roads']) {
      expect(isSmallTarget(id), id).toBe(false)
    }
    expect(tap(BESIDE, [under('uf-label'), under('roads')], [TRACK, under('ref-label')])).toBe('track')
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

  it('only the person’s own lines count as lines beside the finger: names and others’ lines don’t', () => {
    expect(pickTap([], () => [{ hit: under('uf-label'), px: 2 }])).toBeUndefined()
    expect(pickTap([], () => [{ hit: under('crew-line-1'), px: 2 }])).toBeUndefined()
    expect(pickTap([], () => [{ hit: under('live-perim-line'), px: 2 }])).toBeUndefined()
  })
})

describe('on the map (MapView)', () => {
  const view = readFileSync(join(import.meta.dirname, '../src/map/MapView.tsx'), 'utf8')

  it('looks for the person’s lines, and the small things that keep their reach off, in a square a finger’s width round the tap, with the heat marks', () => {
    expect(view).toContain('pickTap(map.queryRenderedFeatures(e.point), () => nearTap(map, e.point))')
    expect(view).toContain('const lineAndSmall = [OWN_LINE_LAYER, ...map.getLayersOrder().filter(isSmallTarget)]')
    expect(view).toContain('around(HEAT_TAP_LAYERS, HEAT_TAP_SLOP_PX), ...around(lineAndSmall, LINE_REACH_PX)')
    expect(OWN_LINE_LAYER).toBe('uf-line')
  })

  it('draws nothing new: the person’s layers are the same five, none of them unseen', () => {
    const ids = [...view.matchAll(/id: '(uf-[a-z-]+)'/g)].map((m) => m[1])
    expect(ids).toEqual(['uf-fill', 'uf-line', 'uf-pts', 'uf-sym', 'uf-label'])
    expect(view).not.toMatch(/'line-opacity': 0[,\s}]/)
  })

  it('measuring and dropping a pin take the tap before anything opens', () => {
    const click = view.slice(view.indexOf("map.on('click', (e) => {"))
    const measuring = click.indexOf('if (measureModeRef.current)')
    const pin = click.indexOf('if (pinModeRef.current)')
    const opening = click.indexOf('pickTap(')
    expect(measuring).toBeGreaterThan(-1)
    expect(pin).toBeGreaterThan(measuring)
    expect(opening).toBeGreaterThan(pin)
    expect(click.slice(measuring, opening)).toMatch(/setMeasurePoints[\s\S]*return[\s\S]*onDropPinRef[\s\S]*return/)
  })
})
