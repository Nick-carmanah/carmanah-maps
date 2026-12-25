import type { FeatureCollection, Position } from 'geojson'
import { azimuthDeg } from './geodesic'

/** Initial bearing from a to b along the geodesic (WGS84), degrees true (0–360). */
export function bearingDeg(a: Position, b: Position): number {
  return azimuthDeg(a, b)
}

/** Simple vertex centroid — good enough for picking a navigation target. */
export function centroidOf(coords: Position[]): Position {
  let sx = 0
  let sy = 0
  for (const [x, y] of coords) {
    sx += x
    sy += y
  }
  return [sx / coords.length, sy / coords.length]
}

/** A bounding box: [[west, south], [east, north]]. Fits where MapLibre wants a LngLatBoundsLike. */
export type Bounds = [[number, number], [number, number]]

/** Compute a bounding box for a plain list of [lon, lat] positions. */
export function boundsOfPositions(positions: Position[]): Bounds | null {
  if (!positions.length) return null
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const [x, y] of positions) {
    if (x < minX) minX = x
    if (y < minY) minY = y
    if (x > maxX) maxX = x
    if (y > maxY) maxY = y
  }
  return [
    [minX, minY],
    [maxX, maxY],
  ]
}

/** Compute a bounding box for any GeoJSON FeatureCollection. */
export function boundsOf(fc: FeatureCollection): Bounds | null {
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity

  const visit = (coords: unknown): void => {
    if (!Array.isArray(coords)) return
    if (typeof coords[0] === 'number') {
      const [x, y] = coords as Position
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      return
    }
    for (const c of coords) visit(c)
  }

  for (const feature of fc.features) {
    if (feature.geometry && 'coordinates' in feature.geometry) {
      visit(feature.geometry.coordinates)
    }
  }

  if (!isFinite(minX)) return null
  return [
    [minX, minY],
    [maxX, maxY],
  ]
}
