import type { Geometry, Position } from 'geojson'
import { DEFAULT_LINE_WIDTH } from '../lib/features'

/**
 * Which of the things under a tap on the map opens.
 *
 * The map lists everything drawn at the tapped point, top-most first. The
 * top-most one is not always the right one: an area covers whatever is inside
 * it, and a pin under it should still open. So the choice is by kind, in this
 * order, and within a kind the top-most wins:
 *
 *  1. one of the person's own pins (My Data),
 *  2. a built-in layer's pin (src/map/reference-layers.ts), or a crew-mate's
 *     shared mark (src/map/crew-layer.ts, read-only): both are pins someone
 *     else made, drawn just under the person's own,
 *  3. a live fire's point,
 *  4. a heat detection (src/map/heat-layers.ts),
 *  5. one of the person's own lines or areas,
 *  6. a crew-mate's shared track (src/map/crew-layer.ts), read-only,
 *  7. a live fire's perimeter.
 *
 * So a built-in pin opens when it lies inside a drawn area, under a line or
 * inside a fire perimeter, and the person's own pin on the same spot still
 * wins. The same goes for the small marks, a fire's point and a heat
 * detection: crews draw areas around fires, and what is inside them has to
 * open. A fire's point wins over the heat around it. Names (layers ending
 * `-label`) never count: their hit boxes are large and invisible, and would
 * steal taps. Anything else on the map (the base map, opened GeoPDFs, the
 * grid, the track being recorded) is not something a tap opens.
 *
 * A finger in a glove is wide and the small things are thin, so a tap near
 * one counts too (pickTap):
 *
 *  - a heat mark (3 to 6 px across zoomed out, or a square up close) within
 *    14 px of the finger, in a square around it (HEAT_TAP_SLOP_PX),
 *  - one of the person's own lines, a saved track included, or the drawn
 *    edge of one of their areas, within LINE_REACH_PX (22 px) of its drawn
 *    edge: a finger taken as 44 px across, Apple's and Android's smallest
 *    touch target, touches it. Measured from the edge, not the middle, so a
 *    wide line reaches as far past its edge as a thin one.
 *
 * Something right under the finger wins over anything near it, by the order
 * above, when it is itself something a finger aims at: a pin, a built-in pin
 * or crew mark, a fire's point, a heat mark, one of the person's own lines or
 * an area's drawn edge, a crew-mate's drawn track. Only these give way to
 * something near (GIVES_WAY_TO_NEAR):
 *
 *  - the inside of one of the person's areas: tracks and lines are often
 *    drawn inside the crew's own areas, and would otherwise open only right
 *    on the line. The area still opens from anywhere else inside it, and from
 *    near its own edge: an area's edge (its own or a neighbour's sharing it)
 *    never takes a tap from inside one of the person's areas, the area under
 *    the finger opens. So a line outside the area takes a tap from inside it
 *    only if its drawn edge is nearer the finger than the area's own edge.
 *  - a fire's perimeter, inside or on its drawn edge: most heat, and most of
 *    a crew's lines and tracks, lie inside it or along it; the fire opens
 *    from its point, or anywhere in it away from them.
 *  - the wide unseen band around a crew-mate's track (`crew-hit`), itself a
 *    near hit: so the person's own line near the finger opens before a
 *    crew-mate's (5 before 6) when neither is right under it. A finger on the
 *    crew-mate's drawn line finds the line, and that wins as any exact hit
 *    does. Without the Crew layer there is no band, and nothing else changes.
 *
 * Then, of what is near the finger:
 *
 *  1. a heat mark opens first, the nearest of them, as it did before lines
 *     had a reach: a line beside it never takes its tap, even if nearer;
 *  2. a line's reach is off while anything small that a finger aims at is
 *     within the finger's 44 px (isSmallTarget): one of the person's pins, a
 *     built-in pin, a crew-mate's mark (a danger tree among them), the safe
 *     tree shown beside a pin, a fire's point. A finger that just misses one
 *     of those opens what it did before (nothing, or the area or fire under
 *     it), never the line beside it; right on the line, the line opens.
 *  3. otherwise the nearest of the person's own lines within reach (to its
 *     drawn edge): of two lines close together, the nearer one. A tap just
 *     outside an area's edge opens the area.
 *
 * When nothing is near, what is under the finger opens (an area's inside, a
 * fire, a crew track), else nothing. Measuring and dropping a pin take the
 * tap before any of this (MapView); while a route is being planned no sheet
 * opens, the tap adds a route point (useNavTools).
 */

/** 1 to 7 as above; null for a layer a tap doesn't open. */
export function tapRank(layerId: string): number | null {
  if (layerId.endsWith('-label')) return null
  // The small safe tree beside the person's own pin only says what the crew's list says: a tap opens the pin under it.
  if (layerId === 'crew-own-safe') return null
  if (layerId === 'uf-pts' || layerId === 'uf-sym') return 1
  if (layerId.startsWith('ref-') || layerId.startsWith('crew-mark-')) return 2
  if (layerId === 'live-pts') return 3
  if (layerId === 'heat-pt' || layerId === 'heat-sq-fill') return 4
  if (layerId.startsWith('uf-')) return 5
  if (layerId.startsWith('crew-')) return 6
  if (layerId.startsWith('live-')) return 7
  return null
}

/** What a tap on this layer opens. A crew track opens as a sheet, like a feature (its id starts `crew:`). */
export type TapKind = 'feature' | 'heat' | 'live'

export function tapKind(layerId: string): TapKind | null {
  const rank = tapRank(layerId)
  if (rank === null) return null
  if (rank === 4) return 'heat'
  if (rank === 3 || rank === 7) return 'live'
  return 'feature'
}

/** Does a tap on this layer open a sheet (My Data, built-in, a crew track)? Otherwise it's a live fire's popup or a heat detection. */
export function opensFeature(layerId: string): boolean {
  return tapKind(layerId) === 'feature'
}

/** Half of a 44 px finger: one of the person's own lines opens when the finger is this close to its drawn edge. */
export const LINE_REACH_PX = 22
/** The person's own lines and their areas' drawn edges (MapView): the layer a tap near a line looks in. */
export const OWN_LINE_LAYER = 'uf-line'
const AREA_INSIDE_LAYER = 'uf-fill'
const CREW_NEAR_LAYER = 'crew-hit'

/**
 * Under the finger, these give way to something near it (the header): the
 * inside of one of the person's own areas, a fire's perimeter (inside or
 * edge), and the wide unseen band around a crew-mate's track (`crew-hit`,
 * under the track's own lines, so a finger on the line itself finds the
 * line). A tap on an area's drawn edge finds its line (`uf-line`) first,
 * which doesn't.
 */
const GIVES_WAY_TO_NEAR = (layerId: string) =>
  layerId === AREA_INSIDE_LAYER || layerId.startsWith('live-perim') || layerId === CREW_NEAR_LAYER

/** What a tap looks at: a hit the map found, with its geometry and properties when it is one of the map's. */
export type TapHit = {
  layer: { id: string }
  geometry?: Geometry | { type: string } | null
  properties?: Record<string, unknown> | null
}

/** Something found near the finger (a heat mark, one of the person's lines, a small target), and how far it is in screen pixels (nearPx). */
export interface NearHit<T> {
  hit: T
  px: number
}

/**
 * The small things a finger aims at (rank 1 to 3, and the safe tree beside a
 * pin, which opens nothing of its own): near the finger, they keep a line's
 * reach off (the header). MapView looks for them in the same square as lines.
 */
export function isSmallTarget(layerId: string): boolean {
  if (layerId === 'crew-own-safe') return true
  const rank = tapRank(layerId)
  return rank !== null && rank <= 3
}

/** An area's drawn edge: the person's line layer draws their areas' outlines too. */
function isAreaEdge(hit: TapHit): boolean {
  const type = hit.geometry?.type
  return hit.layer.id === OWN_LINE_LAYER && (type === 'Polygon' || type === 'MultiPolygon')
}

function nearest<T>(found: readonly NearHit<T>[], counts: (near: NearHit<T>) => boolean): NearHit<T> | undefined {
  let best: NearHit<T> | undefined
  for (const near of found) if (counts(near) && (!best || near.px < best.px)) best = near
  return best
}

/**
 * The hit a tap opens: what the map found right under the finger, by the
 * order above, unless that is nothing, or only something that gives way
 * (GIVES_WAY_TO_NEAR): then what is near the finger (`near`), as the header
 * says: a heat mark, else (with nothing small near) the nearest of the
 * person's lines within reach. `near` is asked for only when it is needed.
 */
export function pickTap<T extends TapHit>(exact: readonly T[], near: () => readonly NearHit<T>[]): T | undefined {
  const under = pickTapTarget(exact)
  if (under && !GIVES_WAY_TO_NEAR(under.layer.id)) return under
  const found = near()
  // Heat marks: the map's square around the finger found them, so they are in reach.
  const heat = nearest(found, (n) => tapRank(n.hit.layer.id) === 4)
  if (heat) return heat.hit
  if (exact.some((h) => isSmallTarget(h.layer.id)) || found.some((n) => isSmallTarget(n.hit.layer.id))) return under
  const line = nearest(found, (n) => n.hit.layer.id === OWN_LINE_LAYER && n.px <= LINE_REACH_PX)
  if (!line) return under
  // An area's edge never takes a tap from inside one of the person's areas: that area opens.
  if (under?.layer.id === AREA_INSIDE_LAYER && isAreaEdge(line.hit)) return under
  return line.hit
}

/** The hit a tap opens, from what the map found at the point (top-most first). */
export function pickTapTarget<T extends { layer: { id: string } }>(hits: readonly T[]): T | undefined {
  let best: T | undefined
  let bestRank = Infinity
  for (const hit of hits) {
    const rank = tapRank(hit.layer.id)
    if (rank !== null && rank < bestRank) {
      best = hit
      bestRank = rank
    }
  }
  return best
}

type Px = { x: number; y: number }

/**
 * How far a hit found near the finger is from it, in screen pixels: to the
 * middle of a point (a heat mark), to the nearest side of a polygon (a heat
 * square beside the finger), and for one of the person's own lines to its
 * drawn edge (half its width in from the middle of the line, the width the
 * map draws it at). An area's edge is its outline, holes included, whether
 * the finger is inside or out. `project` is the map's, lon/lat to screen.
 */
export function nearPx(hit: TapHit, point: Px, project: (position: Position) => Px): number {
  const geometry = hit.geometry
  if (!geometry || !('coordinates' in geometry || 'geometries' in geometry)) return Infinity
  const px = pxTo(geometry as Geometry, point, project)
  if (hit.layer.id !== OWN_LINE_LAYER) return px
  const width = Number(hit.properties?.width)
  const half = (Number.isFinite(width) && width > 0 ? width : DEFAULT_LINE_WIDTH) / 2
  return Math.max(0, px - half)
}

function pxTo(geometry: Geometry, point: Px, project: (position: Position) => Px): number {
  switch (geometry.type) {
    case 'Point':
      return pxToPoint(point, project(geometry.coordinates))
    case 'MultiPoint':
      return minOf(geometry.coordinates, (c) => pxToPoint(point, project(c)))
    case 'LineString':
      return pxToPath(geometry.coordinates, point, project, false)
    case 'MultiLineString':
      return minOf(geometry.coordinates, (line) => pxToPath(line, point, project, false))
    case 'Polygon':
      return minOf(geometry.coordinates, (ring) => pxToPath(ring, point, project, true))
    case 'MultiPolygon':
      return minOf(geometry.coordinates, (rings) => minOf(rings, (ring) => pxToPath(ring, point, project, true)))
    case 'GeometryCollection':
      return minOf(geometry.geometries, (g) => pxTo(g, point, project))
  }
  return Infinity
}

function minOf<P>(parts: readonly P[], px: (part: P) => number): number {
  let best = Infinity
  for (const part of parts) best = Math.min(best, px(part))
  return best
}

const pxToPoint = (p: Px, q: Px) => Math.hypot(p.x - q.x, p.y - q.y)

/** To the nearest piece of a line on screen; a ring also back from its last point to its first. */
function pxToPath(positions: readonly Position[], point: Px, project: (position: Position) => Px, ring: boolean): number {
  if (!positions.length) return Infinity
  const first = project(positions[0]!)
  let best = pxToPoint(point, first)
  let a = first
  const last = ring ? positions.length : positions.length - 1
  for (let i = 1; i <= last; i++) {
    const b = i === positions.length ? first : project(positions[i]!)
    best = Math.min(best, pxToSegment(point, a, b))
    a = b
  }
  return best
}

function pxToSegment(p: Px, a: Px, b: Px): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length2 = dx * dx + dy * dy
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}
