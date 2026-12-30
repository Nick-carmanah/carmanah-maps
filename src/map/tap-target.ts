import type { Geometry, Position } from 'geojson'
import { DEFAULT_LINE_WIDTH } from '../lib/features'
import { CREW_TRACK_WIDTH } from './crew-layer'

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
 * A finger in a glove is wide and the small things are small, so a tap near
 * one counts too (pickTap). Around the finger the map looks (MapView,
 * tap-near.ts) for:
 *
 *  - heat marks (3 to 6 px across zoomed out, or a square up close) in a
 *    square 14 px each way (HEAT_TAP_SLOP_PX), always, as before; the
 *    nearest of them opens, a square measured to its nearest side (before,
 *    of several squares, the first the map listed);
 *
 * and on the flat map (3D terrain off), as the finger sees them there:
 *
 *  - pins whose drawn mark comes within PIN_REACH_PX (8 px) of the finger:
 *    the map's own hit box for each (as for a tap right on it), grown 8 px
 *    each way, so measured from the pin's drawn edge, not its middle (a
 *    symbol is already about 40 px across, a plain dot 18): the person's own
 *    pins (imported ones too), built-in pins, crew-mates' marks (danger
 *    trees among them), a fire's point. A danger tree sitting on a track so
 *    takes taps along it up to about 28 px from its middle, a plain dot
 *    about 16 (measured with touch on the map); further along, the track.
 *    (Planning a route keeps its own 20 px square, useNavTools: there a pin
 *    only competes with a bare spot on the map.)
 *  - lines within LINE_REACH_PX (22 px) of their drawn edge: the person's
 *    own lines and saved tracks (imported ones too: everything of theirs is
 *    drawn by `uf-line`), the drawn edges of their areas, and crew-mates'
 *    tracks. 22 px is half a finger taken as 44 px across, Apple's and
 *    Android's smallest touch target, so the finger touches the line.
 *    Measured from the drawn edge, not the middle, so a wide line reaches as
 *    far past its edge as a thin one.
 *
 * Something right under the finger wins over anything near it, by the order
 * above, when it is itself something a finger aims at: a pin, a built-in pin
 * or crew mark, a fire's point, a heat mark, one of the person's own lines or
 * an area's drawn edge, a crew-mate's drawn track. Otherwise (nothing, or
 * only one of the big things below under the finger), of what is near:
 *
 *  1. a heat mark, the nearest, as before lines and pins had a reach. Every
 *     big thing gives way to it (GIVES_WAY_TO_HEAT): the inside of one of
 *     the person's areas, a fire's perimeter (inside or on its drawn line),
 *     and the unseen band round a crew-mate's track (`crew-hit`);
 *  2. right on a fire's drawn perimeter line, the fire: only heat takes that
 *     tap. Its inside, an area's inside and the crew band give way to what
 *     follows (GIVES_WAY_TO_REACH);
 *  3. a pin, the one whose middle is nearest: a danger tree marked on or
 *     beside a track opens from up to 8 px off its drawn edge, before the
 *     track. The track still wins right on its drawn line (an exact hit),
 *     and heat beside the finger wins over both (1). The safe tree beside a
 *     pin opens nothing itself; a finger right on it opens nothing, never
 *     the line beside it;
 *  4. a line, the nearest (own first on a tie): of two lines close together
 *     the nearer, so a crew-mate's track the finger is nearly on opens before
 *     one of the person's own lines further off, as two people walking
 *     together leave parallel tracks. A tap just outside an area's edge
 *     opens the area. From inside one of the person's areas, an area's edge
 *     (its own, or a neighbour's sharing it) is not a choice: the area under
 *     the finger opens unless a line is nearer than that edge, so a track
 *     drawn inside the area opens from beside it, while a road just outside
 *     a small area never takes a tap from inside it.
 *
 * When nothing is near, what is under the finger opens (an area's inside, a
 * fire, a crew track), else nothing. Measuring and dropping a pin take the
 * tap before any of this (MapView).
 *
 * Only heat is looked for beside the finger, as before lines and pins had a
 * reach, so a tap opens what is right under the finger or a heat mark beside
 * it:
 *
 *  - with 3D terrain on. The map drapes lines over the hills, and a line
 *    behind a ridge can lie beside the finger on the screen though the ridge
 *    hides it; telling a hidden line from a seen one needs more than the map
 *    says for certain, so in 3D only what the finger is right on opens (with
 *    heat beside it), never something hidden or further;
 *  - while a route is being planned: the tap adds a route point
 *    (useNavTools), and a fire's popup opens only from right on its point.
 *
 * Every line and pin found round the finger is measured: the person's own
 * lines and areas to their own shapes as the app drew them, never to the
 * tile pieces the map gives (outlineNear); each line cut to the drawn ground
 * round the finger first, so a long straight side is measured by its part in
 * view. Of everything near, the nearest of each kind wins. The work is
 * counted (REACH_WORK, below): when there is too much beside the finger to
 * measure, the reach is given up for that tap, as if it had none (so as
 * before, what is right under the finger or a heat mark beside it).
 * tap-near.ts gives the times measured.
 */

/** 1 to 7 as above; null for a layer a tap doesn't open. */
export function tapRank(layerId: string): number | null {
  if (layerId.endsWith('-label')) return null
  // The small safe tree beside the person's own pin only says what the crew's list says: a tap opens the pin under it.
  if (layerId === SAFE_TREE_LAYER) return null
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

/** Half of a 44 px finger: a line opens when the finger is this close to its drawn edge. */
export const LINE_REACH_PX = 22
/** How far past its drawn edge (the map's hit box for it) a pin is looked for: a square grown this far each way. */
export const PIN_REACH_PX = 8
/** The person's own lines and their areas' drawn edges (MapView): the layer a tap near one of their lines looks in. */
export const OWN_LINE_LAYER = 'uf-line'
/** A crew-mate's track, its widest drawn part (crew-layer.ts): the layer a tap near a crew track looks in. */
export const CREW_TRACK_LAYER = 'crew-casing'
const AREA_INSIDE_LAYER = 'uf-fill'
const CREW_NEAR_LAYER = 'crew-hit'
const SAFE_TREE_LAYER = 'crew-own-safe'

/**
 * Under the finger, these give way to a heat mark near it (the header, 1):
 * the inside of one of the person's own areas, a fire's perimeter (inside or
 * its drawn line), and the wide unseen band around a crew-mate's track
 * (`crew-hit`, under the track's own lines, so a finger on the line itself
 * finds the line). A tap on an area's drawn edge finds its line (`uf-line`)
 * first, which doesn't.
 */
const GIVES_WAY_TO_HEAT = (layerId: string) =>
  layerId === AREA_INSIDE_LAYER || layerId.startsWith('live-perim') || layerId === CREW_NEAR_LAYER

/** And these to a pin or a line near it (2 to 4): the same, but for a fire's drawn perimeter line, which keeps its tap. */
const GIVES_WAY_TO_REACH = (layerId: string) =>
  layerId === AREA_INSIDE_LAYER || layerId === 'live-perim-fill' || layerId === CREW_NEAR_LAYER

/** A pin a tap near it can open (rank 1 to 3): the person's own, a built-in one, a crew-mate's mark, a fire's point. */
export function isPinLayer(layerId: string): boolean {
  const rank = tapRank(layerId)
  return rank !== null && rank <= 3
}

const isLineLayer = (layerId: string) => layerId === OWN_LINE_LAYER || layerId === CREW_TRACK_LAYER

/** What a tap looks at: a hit the map found, with its geometry and properties when it is one of the map's. */
export type TapHit = {
  layer: { id: string }
  geometry?: Geometry | { type: string } | null
  properties?: Record<string, unknown> | null
}

/**
 * Something found near the finger (a heat mark, a pin, a line), and how far
 * it is in screen pixels (nearPx); `area`: whether one of the person's own is
 * an area (MapView knows from its own shape, so the map's tile coordinates
 * need not be asked for); otherwise its geometry says.
 */
export interface NearHit<T> {
  hit: T
  px: number
  area?: boolean
}

/** An area's drawn edge: the person's line layer draws their areas' outlines too. */
function isAreaEdge(hit: TapHit): boolean {
  const type = hit.geometry?.type
  return hit.layer.id === OWN_LINE_LAYER && (type === 'Polygon' || type === 'MultiPolygon')
}

/** The nearest of those that count; on a tie, the one first in the order (own line before crew track). */
function nearest<T extends TapHit>(found: readonly NearHit<T>[], counts: (near: NearHit<T>) => boolean): NearHit<T> | undefined {
  let best: NearHit<T> | undefined
  for (const near of found) {
    if (!counts(near)) continue
    if (!best || near.px < best.px || (near.px === best.px && (tapRank(near.hit.layer.id) ?? 9) < (tapRank(best.hit.layer.id) ?? 9))) best = near
  }
  return best
}

/**
 * The hit a tap opens: what the map found right under the finger, by the
 * order above, unless that is nothing, or only something big that gives way
 * (GIVES_WAY_TO_HEAT, GIVES_WAY_TO_REACH): then what is near the finger
 * (`near`), as the header says, 1 to 4. `near` is asked for only when it is
 * needed. Heat marks and pins count when the map's square round the finger
 * found them; lines when within LINE_REACH_PX of their drawn edge.
 */
export function pickTap<T extends TapHit>(exact: readonly T[], near: () => readonly NearHit<T>[]): T | undefined {
  const under = pickTapTarget(exact)
  if (under && !GIVES_WAY_TO_HEAT(under.layer.id)) return under
  const found = near()
  const heat = nearest(found, (n) => tapRank(n.hit.layer.id) === 4)
  if (heat) return heat.hit
  if (under && !GIVES_WAY_TO_REACH(under.layer.id)) return under
  const pin = nearest(found, (n) => isPinLayer(n.hit.layer.id))
  if (pin) return pin.hit
  // Right on the safe tree beside a pin (and not on the pin): nothing of its own opens, and no line beside it.
  if (exact.some((h) => h.layer.id === SAFE_TREE_LAYER)) return under
  // From inside an area, the edges are no choice, only a limit: a line opens if strictly nearer than every
  // area edge (so never an edge itself, which is never nearer than itself).
  const edge = (n: NearHit<T>) => n.hit.layer.id === OWN_LINE_LAYER && (n.area ?? isAreaEdge(n.hit))
  const fence = under?.layer.id === AREA_INSIDE_LAYER ? (nearest(found, edge)?.px ?? Infinity) : Infinity
  const line = nearest(found, (n) => isLineLayer(n.hit.layer.id) && n.px <= LINE_REACH_PX && n.px < fence)
  return line?.hit ?? under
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
 * The map's projection, lon/lat to screen pixels; null for a place it can't
 * draw (behind the camera, past its far limit, at a steep pitch): what is
 * there isn't measured, rather than measured wrong at a mirrored place.
 */
export type Project = (position: Position) => Px | null

/**
 * How far a place lies ahead of the map's middle, along the way the camera
 * faces, in any unit (aheadOf). On a tilted map the camera's near and far
 * limits run straight across that way: what is behind the camera lies
 * behind the middle, what is past the far limit ahead of it, and every place
 * level with the middle is drawn.
 */
export type Ahead = (position: Position) => number

/** Ahead for a map with its middle at `middle`, facing `bearing` (degrees clockwise from north), in Web Mercator as the map draws. */
export function aheadOf(middle: { lng: number; lat: number }, bearing: number): Ahead {
  const b = (bearing * Math.PI) / 180
  const east = Math.sin(b)
  const north = Math.cos(b)
  const x0 = (middle.lng * Math.PI) / 180
  const y0 = mercatorY(middle.lat)
  return ([lng, lat]) => ((lng! * Math.PI) / 180 - x0) * east + (mercatorY(lat!) - y0) * north
}

/**
 * The most work the reach round one tap may do, counted, not timed, so the
 * same tap always gives the same answer. Each corner of a line or outline
 * looked at counts 1 (a few comparisons, to see whether it reaches the
 * ground round the finger), each line, outline or pin measured HIT_WORK
 * (setting it up), each place put on the screen PLACE_WORK (the camera's
 * depth there, then the map's projection). The weights are as measured on
 * the map with the CPU 6× slower, where a unit takes 15 to 20 ns. Past
 * REACH_WORK the search stops and the tap gives up its reach altogether
 * (nearTap, tap-near.ts): it opens what main opens, what is right under the
 * finger or a heat mark beside it. Nothing found so far is used, since the
 * nearest so far may not be the nearest. Chosen so the worst tap stays under
 * a tenth of a second with the CPU 6× slower, the map's own search for what
 * is round the finger included (tap-near.ts gives the times): measuring up
 * to the bound takes about 40 ms there, on top of about 44 ms for the map's
 * search round 2,000 lines. A 100,000-point track at zoom 8, tilted 60°,
 * uses about a seventh of it; 2,000 lines meeting beside the finger, tens
 * of thousands of corners within reach of it, are past it, and there a
 * reach would mean nothing.
 */
export const REACH_WORK = 2_000_000
export const HIT_WORK = 25
export const PLACE_WORK = 75

/** What is left of REACH_WORK for one tap. */
export interface Work {
  left: number
}

/** Thrown when a tap's reach has used up its work (REACH_WORK): nearTap then gives the reach up. */
export class ReachTooCostly extends Error {
  constructor() {
    super('too much beside the finger to measure')
  }
}

/** Where the finger is and how what is near it is put on the screen (nearPx). */
export interface Near {
  /** The ground round the finger (tap-near.ts): each piece of a line is cut to it first. */
  box?: GroundBox
  /** On a tilted map, to find the drawn part of a piece with neither end drawn. */
  ahead?: Ahead
  /** The work left (REACH_WORK); none given, no limit. */
  work?: Work
  /**
   * With `box`: how far apart two places on the ground are, at most, to lie
   * within a quarter of a pixel of each other anywhere in it, in degrees of
   * longitude and of latitude (tap-near.ts). A corner of a line that close
   * to the last one put on the screen is passed over.
   */
  sameSpot?: { lon: number; lat: number }
}

/**
 * How far a hit found near the finger is from it, in screen pixels: to the
 * middle of a point (a heat mark, a pin), to the nearest side of a polygon
 * (a heat square beside the finger), and for a line to its drawn edge (half
 * its width in from its middle: the person's own at the width the map draws
 * it, a crew-mate's at its casing). An area's edge is its outline, holes
 * included, whether the finger is inside or out.
 *
 * With `near.box`, the ground round the finger, each piece of a line is
 * first cut to it, asking the map nothing, so only what lies near the finger
 * is put on the screen, and a long straight side is measured by its part
 * near the finger. A piece with an end the map can't draw (behind the
 * camera, or past its far limit, on a tilted map) is measured only where it
 * is drawn, found by halving (24 places); one with neither end drawn, where
 * it passes level with the map's middle (`near.ahead`) when one end is
 * behind the camera and the other past the far limit, and not at all when
 * both are on the same side. Throws ReachTooCostly when `near.work` runs out.
 */
export function nearPx(hit: TapHit, point: Px, project: Project, near: Near = {}): number {
  const geometry = hit.geometry
  if (!geometry || !('coordinates' in geometry || 'geometries' in geometry)) return Infinity
  const m: Measure = {
    point,
    project,
    box: near.box,
    ahead: near.ahead,
    work: near.work ?? { left: Infinity },
    sameSpot: near.box ? near.sameSpot : undefined,
  }
  if ((m.work.left -= HIT_WORK) < 0) throw new ReachTooCostly()
  let best = Infinity
  for (const part of partsOf(geometry as Geometry)) {
    best = Math.min(best, part.kind === 'place' ? pxToPlace(m, part.at) : pxToPath(m, part.path, part.ring))
  }
  return Math.max(0, best - drawnHalfWidth(hit))
}

/** A box on the ground, in degrees. */
export interface GroundBox {
  west: number
  south: number
  east: number
  north: number
}

/**
 * An area found near the finger, as the map gives it, is cut to the map's
 * tiles; cutting a concave area (a horseshoe, a fire outline with a bay)
 * adds a straight edge across its gap, along the tile's edge, that is never
 * drawn. So an area is measured to its whole outline as the app drew it
 * (`shape`, found by its id: tap-near.ts), never to the pieces: of that
 * outline, the sides that reach into `near` (the ground round the finger),
 * as a set of lines, so a long outline costs only its sides near the finger
 * (each side looked at counts against `work`). A crew-mate's track is still
 * measured to the map's pieces: a line cut to tiles only splits, nothing is
 * added. A heat square is convex, so what cutting adds lies inside it,
 * further from a finger outside than its own sides.
 */
export function outlineNear(shape: Geometry, near: GroundBox, work: Work = { left: Infinity }): Geometry {
  const runs: Position[][] = []
  for (const part of partsOf(shape)) {
    if (part.kind !== 'path') continue
    const n = part.path.length
    if ((work.left -= n) < 0) throw new ReachTooCostly()
    // Sides next to each other that both reach into the box go as one run, so the corner they share is put on the
    // screen once.
    let run: Position[] | null = null
    for (let i = 1; i <= n; i++) {
      const a = part.path[i - 1]!
      const b = part.path[i % n]!
      const reaches =
        !(i === n && a[0] === b[0] && a[1] === b[1]) &&
        Math.max(a[0]!, b[0]!) >= near.west &&
        Math.min(a[0]!, b[0]!) <= near.east &&
        Math.max(a[1]!, b[1]!) >= near.south &&
        Math.min(a[1]!, b[1]!) <= near.north
      if (!reaches) run = null
      else if (run) run.push(b)
      else runs.push((run = [a, b]))
    }
  }
  return { type: 'MultiLineString', coordinates: runs }
}

function drawnHalfWidth(hit: TapHit): number {
  if (hit.layer.id === CREW_TRACK_LAYER) return CREW_TRACK_WIDTH / 2
  if (hit.layer.id !== OWN_LINE_LAYER) return 0
  const width = Number(hit.properties?.width)
  return (Number.isFinite(width) && width > 0 ? width : DEFAULT_LINE_WIDTH) / 2
}

type Measure = {
  point: Px
  project: Project
  box: GroundBox | undefined
  ahead: Ahead | undefined
  work: Work
  sameSpot: { lon: number; lat: number } | undefined
}

/** A place put on the screen, its work counted. */
function put(m: Measure, position: Position): Px | null {
  if ((m.work.left -= PLACE_WORK) < 0) throw new ReachTooCostly()
  return m.project(position)
}

type Part = { kind: 'place'; at: Position } | { kind: 'path'; path: readonly Position[]; ring: boolean }

/** A geometry's points, and its lines and rings (a polygon's outline, holes included). */
function* partsOf(geometry: Geometry): Generator<Part> {
  switch (geometry.type) {
    case 'Point':
      yield { kind: 'place', at: geometry.coordinates }
      return
    case 'MultiPoint':
      for (const at of geometry.coordinates) yield { kind: 'place', at }
      return
    case 'LineString':
      yield { kind: 'path', path: geometry.coordinates, ring: false }
      return
    case 'MultiLineString':
      for (const path of geometry.coordinates) yield { kind: 'path', path, ring: false }
      return
    case 'Polygon':
      for (const path of geometry.coordinates) yield { kind: 'path', path, ring: true }
      return
    case 'MultiPolygon':
      for (const rings of geometry.coordinates) for (const path of rings) yield { kind: 'path', path, ring: true }
      return
    case 'GeometryCollection':
      for (const g of geometry.geometries) yield* partsOf(g)
  }
}

const pxBetween = (p: Px, q: Px) => Math.hypot(p.x - q.x, p.y - q.y)

function pxToPlace(m: Measure, position: Position): number {
  const at = put(m, position)
  return at ? pxBetween(m.point, at) : Infinity
}

/**
 * To the nearest piece of a line on screen; a ring also back from its last
 * point to its first. With a ground box, each piece is first cut to it and
 * one wholly off it skipped; a corner shared by two pieces is put on the
 * screen once, and one within a quarter pixel of the last put there
 * (`sameSpot`) not at all.
 */
function pxToPath(m: Measure, positions: readonly Position[], ring: boolean): number {
  const n = positions.length
  if (!n) return Infinity
  if ((m.work.left -= n) < 0) throw new ReachTooCostly()
  const placed = new Map<Position, Px | null>()
  const place = (p: Position) => {
    if (!placed.has(p)) placed.set(p, put(m, p))
    return placed.get(p)!
  }
  if (n === 1) {
    if (!inBox(m.box, positions[0]!)) return Infinity
    const at = place(positions[0]!)
    return at ? pxBetween(m.point, at) : Infinity
  }
  let best = Infinity
  const last = ring ? n : n - 1
  const box = m.box
  const spot = m.sameSpot
  // The last corner put on the screen, ending a run of pieces wholly in the box: a corner a hair from it on the ground
  // is passed over, the run going on from it.
  let kept: Position | null = null
  for (let i = 1; i <= last; i++) {
    const a = positions[i - 1]!
    const b = i === n ? positions[0]! : positions[i]!
    let span: readonly [number, number] | null = [0, 1]
    if (box) {
      // Wholly to one side of the box: skipped at once (most pieces of a long line). Partly out: cut to it.
      if (
        Math.max(a[0]!, b[0]!) < box.west ||
        Math.min(a[0]!, b[0]!) > box.east ||
        Math.max(a[1]!, b[1]!) < box.south ||
        Math.min(a[1]!, b[1]!) > box.north
      ) {
        kept = null
        continue
      }
      if (!inBox(box, a) || !inBox(box, b)) span = cutTo(box, a, b)
    }
    if (!span) {
      kept = null
      continue
    }
    if (kept && spot && span[0] === 0 && span[1] === 1) {
      // Wholly in the box, and the run so far ends at `kept`: measured from there. Its far end within a quarter
      // pixel of `kept`: passed over, so a track of fixes a few metres apart, zoomed out, costs a few places a
      // pixel, not dozens. What is passed over lies within that quarter pixel of what is measured.
      if (Math.abs(b[0]! - kept[0]!) < spot.lon && Math.abs(b[1]! - kept[1]!) < spot.lat) continue
      best = Math.min(best, pxToPiece(m, kept, b, place(kept), place(b)))
      kept = b
      continue
    }
    const from = span[0] > 0 ? along(a, b, span[0]) : a
    const to = span[1] < 1 ? along(a, b, span[1]) : b
    best = Math.min(best, pxToPiece(m, from, to, place(from), place(to)))
    kept = span[1] === 1 ? b : null
  }
  return best
}

function inBox(box: GroundBox | undefined, [lon, lat]: Position): boolean {
  return !box || (lon! >= box.west && lon! <= box.east && lat! >= box.south && lat! <= box.north)
}

/** The part of a straight piece (straight in Web Mercator, as the map draws it) within the box: from and to, 0 to 1; null if none. */
function cutTo(box: GroundBox, a: Position, b: Position): readonly [number, number] | null {
  const ax = a[0]!
  const ay = mercatorY(a[1]!)
  const dx = b[0]! - ax
  const dy = mercatorY(b[1]!) - ay
  let t0 = 0
  let t1 = 1
  for (const [p, q] of [
    [-dx, ax - box.west],
    [dx, box.east - ax],
    [-dy, ay - mercatorY(box.south)],
    [dy, mercatorY(box.north) - ay],
  ] as const) {
    if (p === 0) {
      if (q < 0) return null
      continue
    }
    const t = q / p
    if (p < 0) {
      if (t > t1) return null
      if (t > t0) t0 = t
    } else {
      if (t < t0) return null
      if (t < t1) t1 = t
    }
  }
  return [t0, t1]
}

const mercatorY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))

/** The place `t` of the way from `a` to `b` along a straight piece as the map draws it (straight in Web Mercator). */
function along(a: Position, b: Position, t: number): Position {
  const ya = mercatorY(a[1]!)
  const yb = mercatorY(b[1]!)
  const lat = ((2 * Math.atan(Math.exp(ya + (yb - ya) * t)) - Math.PI / 2) * 180) / Math.PI
  return [a[0]! + (b[0]! - a[0]!) * t, lat]
}

/** How many times a piece running out of what is drawn is halved to find where it stops. */
const HALVINGS = 24

function pxToPiece(m: Measure, a: Position, b: Position, pa: Px | null, pb: Px | null): number {
  if (pa && pb) return pxToSegment(m.point, pa, pb)
  if (!pa && !pb) {
    // Neither end drawn. Both behind the camera, or both past its far limit (on the same side of the map's middle):
    // none of it is. One behind and the other past the far limit: it is drawn where it passes level with the
    // middle, and measured from there both ways.
    if (!m.ahead) return Infinity
    const ha = m.ahead(a)
    const hb = m.ahead(b)
    if (!(ha * hb < 0)) return Infinity
    const mid = along(a, b, ha / (ha - hb))
    const pm = put(m, mid)
    return pm ? Math.min(pxToPiece(m, a, mid, null, pm), pxToPiece(m, mid, b, pm, null)) : Infinity
  }
  // One end not drawn: measure only the part drawn, up to where it stops.
  let front = pa ? a : b
  let back = pa ? b : a
  let edge = (pa ?? pb)!
  for (let i = 0; i < HALVINGS; i++) {
    const mid = along(front, back, 0.5)
    const at = put(m, mid)
    if (at) {
      front = mid
      edge = at
    } else back = mid
  }
  return pxToSegment(m.point, (pa ?? pb)!, edge)
}

function pxToSegment(p: Px, a: Px, b: Px): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length2 = dx * dx + dy * dy
  const t = length2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2)) : 0
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}
