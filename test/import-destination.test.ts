/**
 * Where newly imported layers are shown (importDestination, src/lib/library/
 * viewer.ts). They are fitted on screen, and a GeoPDF is shown on its own,
 * so layers that reach past the open GeoPDF's frame would sit on blank grey:
 * those are shown on the base map instead. Every map here is made up.
 */
import { describe, expect, it } from 'vitest'
import type { Position } from 'geojson'
import { boundsOf, boundsOfPositions } from '../src/lib/geo'
import { metresPerDegree } from '../src/lib/geodesic'
import type { Corners } from '../src/lib/library/types'
import { BASE_MAP, importDestination, viewerSettled, type ImportView, type MapChoice } from '../src/lib/library/viewer'

/** A frame rotated like a UTM map in BC (grid convergence ~2°): corners TL, TR, BR, BL. */
function frame(lon: number, lat: number, wKm: number, hKm: number, rotDeg = 2): Corners {
  const { east: kx, north: ky } = metresPerDegree(lat)
  const r = (rotDeg * Math.PI) / 180
  const pt = (dx: number, dy: number): Position => {
    const x = dx * Math.cos(r) - dy * Math.sin(r)
    const y = dx * Math.sin(r) + dy * Math.cos(r)
    return [lon + (x * 1000) / kx, lat + (y * 1000) / ky]
  }
  return [pt(-wKm / 2, hKm / 2), pt(wKm / 2, hKm / 2), pt(wKm / 2, -hKm / 2), pt(-wKm / 2, -hKm / 2)]
}

/** `km` east and north of a position. */
const offset = ([lon, lat]: Position, eastKm: number, northKm: number): Position => {
  const { east, north } = metresPerDegree(lat)
  return [lon + (eastKm * 1000) / east, lat + (northKm * 1000) / north]
}
const box = (...points: Position[]) => boundsOfPositions(points)!

const CENTRE: Position = [-120.35, 50.67]
/** An 8 × 6 km operations map. */
const OPS_MAP = { corners: frame(CENTRE[0], CENTRE[1], 8, 6) }
const A_MAP: MapChoice = { kind: 'map', id: 'ops-map' }

const onGeoPdf: ImportView = { screen: 'map', choice: A_MAP, current: OPS_MAP, basemapAround: false }
const onBaseMap: ImportView = { screen: 'map', choice: BASE_MAP, current: null, basemapAround: false }

describe('an import with a GeoPDF open on the map', () => {
  it('stays on the GeoPDF when everything imported is inside its frame', () => {
    expect(importDestination(onGeoPdf, box(offset(CENTRE, -2, -1), offset(CENTRE, 3, 2)))).toBe('stay')
    // One pin.
    expect(importDestination(onGeoPdf, box(offset(CENTRE, 1, 1)))).toBe('stay')
  })

  it('goes to the base map when the data is somewhere else', () => {
    // Another fire, 60 km east.
    expect(importDestination(onGeoPdf, box(offset(CENTRE, 60, 0), offset(CENTRE, 62, 1)))).toBe('base')
    // Just off the sheet.
    expect(importDestination(onGeoPdf, box(offset(CENTRE, 4.5, 0)))).toBe('base')
  })

  it('goes to the base map when part of the data reaches past the frame', () => {
    // A perimeter that starts on the map and runs 3 km off its east edge.
    expect(importDestination(onGeoPdf, box(offset(CENTRE, 0, 0), offset(CENTRE, 7, 1)))).toBe('base')
    // Bigger than the map on every side.
    expect(importDestination(onGeoPdf, box(offset(CENTRE, -20, -20), offset(CENTRE, 20, 20)))).toBe('base')
  })

  it('follows the frame’s tilted edge, not its bounding box', () => {
    // The top-left corner of the frame's bounding box lies outside the tilted frame.
    const lons = OPS_MAP.corners.map((c) => c[0])
    const lats = OPS_MAP.corners.map((c) => c[1])
    const bboxCorner: Position = [Math.min(...lons), Math.max(...lats)]
    expect(importDestination(onGeoPdf, box(bboxCorner))).toBe('base')
    // The frame's own corner is on its edge, which counts as inside.
    expect(importDestination(onGeoPdf, box(OPS_MAP.corners[0]))).toBe('stay')
  })

  it('goes to the base map when the library doesn’t have the open map (gone, or it couldn’t be opened)', () => {
    expect(importDestination({ ...onGeoPdf, current: null }, box(CENTRE))).toBe('base')
  })
})

describe('an import with a GeoPDF open and the base map shown around it', () => {
  const withBaseMapAround: ImportView = { ...onGeoPdf, basemapAround: true }

  it('stays on the GeoPDF wherever the data is: nothing lands on grey', () => {
    expect(importDestination(withBaseMapAround, box(offset(CENTRE, 1, 1)))).toBe('stay')
    // Partly off the sheet, just off it, and another fire 60 km east.
    expect(importDestination(withBaseMapAround, box(offset(CENTRE, 0, 0), offset(CENTRE, 7, 1)))).toBe('stay')
    expect(importDestination(withBaseMapAround, box(offset(CENTRE, 4.5, 0)))).toBe('stay')
    expect(importDestination(withBaseMapAround, box(offset(CENTRE, 60, 0), offset(CENTRE, 62, 1)))).toBe('stay')
  })

  it('still goes to the base map from My Maps, and when the library doesn’t have the map', () => {
    expect(importDestination({ ...withBaseMapAround, screen: 'list' }, box(CENTRE))).toBe('base')
    expect(importDestination({ ...withBaseMapAround, current: null }, box(CENTRE))).toBe('base')
  })

  it('makes no difference on the base map', () => {
    expect(importDestination({ ...onBaseMap, basemapAround: true }, box(offset(CENTRE, 500, 500)))).toBe('stay')
  })
})

describe('an import anywhere else', () => {
  it('stays on the base map, wherever the data is', () => {
    expect(importDestination(onBaseMap, box(offset(CENTRE, 500, 500)))).toBe('stay')
  })

  it('goes to the base map from My Maps, even when the map open last covers the data', () => {
    expect(importDestination({ ...onGeoPdf, screen: 'list' }, box(CENTRE))).toBe('base')
    expect(importDestination({ ...onBaseMap, screen: 'list' }, box(CENTRE))).toBe('base')
  })
})

describe('when an import can be placed at launch (viewerSettled)', () => {
  it('waits for the library while the map open last is only remembered', () => {
    expect(viewerSettled(A_MAP, { ready: false })).toBe(false)
    expect(viewerSettled(A_MAP, { ready: false, failed: false })).toBe(false)
    // Loaded: the map is there to judge against, or known to be gone.
    expect(viewerSettled(A_MAP, { ready: true })).toBe(true)
  })

  it('doesn’t wait when no GeoPDF was open, or when the library can’t be opened', () => {
    expect(viewerSettled(BASE_MAP, { ready: false })).toBe(true)
    expect(viewerSettled(A_MAP, { ready: false, failed: true })).toBe(true)
  })
})

describe('with the bounds an import really has', () => {
  it('takes what boundsOf gives for the imported features', () => {
    const feature = (coordinates: Position) => ({
      type: 'Feature' as const,
      properties: {},
      geometry: { type: 'Point' as const, coordinates },
    })
    const inside = boundsOf({ type: 'FeatureCollection', features: [feature(offset(CENTRE, -1, 1)), feature(offset(CENTRE, 2, -2))] })!
    const outside = boundsOf({ type: 'FeatureCollection', features: [feature(offset(CENTRE, -1, 1)), feature(offset(CENTRE, 30, -2))] })!
    expect(importDestination(onGeoPdf, inside)).toBe('stay')
    expect(importDestination(onGeoPdf, outside)).toBe('base')
  })
})
