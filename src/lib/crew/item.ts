/**
 * What "Share with crew" sends for a track: the item of the join
 * (docs/crew-app-handoff.md §16), and the check a crew-mate's track gets
 * before it is drawn.
 *
 * The item is one GeoJSON Feature in WGS84: a LineString, or a
 * MultiLineString when the recording was paused (each leg a line). Its
 * properties are exactly `kind`, `startedAt`, `endedAt`, `lengthM`,
 * `pointCount` and `v`. Nothing anyone typed (name, notes, attributes), no
 * photo, and no time on each position: the server refuses anything else,
 * and the person was told that is all that goes.
 *
 * Thinning. A recorded track has a position every second or two. What is
 * sent keeps the shape within THIN_TOLERANCES_M[0] = 2 m of the recorded line
 * (Douglas-Peucker, measured on the ground), then rounds to 5 decimals of a
 * degree (1.1 m north-south, 0.7 m east-west in BC). A phone's GPS is good
 * to 3 to 10 m, and the recorder already ignores moves under 3 m
 * (track.ts MIN_MOVE_M), so the line a crew-mate sees is the recorded one to
 * within what the phone itself can tell: never more than about 3 m off.
 * That usually leaves a few hundred to a few thousand positions, 10 to 150 KB.
 * If a very long track still has more than ITEM_TARGET_POSITIONS or
 * ITEM_TARGET_BYTES, the tolerance goes up a metre at a time to 5 m, and
 * stops there: past 5 m the shape would start to cut corners a crew-mate
 * could walk. Over the join's ceiling (1 MB or 50,000 positions) even at 5 m,
 * it isn't sent, and the person is told why.
 *
 * Pure: no DOM, no storage.
 */
import type { LineString, MultiLineString, Position } from 'geojson'
import type { UserFeature } from '../features'
import { segmentedLengthM, splitSegments } from '../track'
import { field, isoTime, isRecord, listOf } from './untrusted'

/** The join's ceiling: the server refuses more. */
export const ITEM_MAX_POSITIONS = 50_000
export const ITEM_MAX_BYTES = 1_000_000
/** What we aim for: a few thousand positions, 100 to 200 KB. */
export const ITEM_TARGET_POSITIONS = 6_000
export const ITEM_TARGET_BYTES = 200_000
/** Douglas-Peucker tolerances tried in turn, in metres on the ground. */
export const THIN_TOLERANCES_M = [2, 3, 4, 5] as const
/** Decimals kept: 5 is about a metre. */
export const DECIMALS = 5
/** Item format version. */
export const ITEM_VERSION = 1
/** What the crew app takes (docs/crew-app-handoff.md §16.3): times from 2020 to a day from now… */
export const EARLIEST_TIME = Date.UTC(2020, 0, 1)
export const AHEAD_MS = 24 * 3600_000
/** …heights in metres from -500 to 9,000 (a position outside sends no heights at all)… */
export const HEIGHT_MIN_M = -500
export const HEIGHT_MAX_M = 9000
/** …a length up to 10,000 km… */
export const LENGTH_MAX_M = 10_000_000
/** …and an id of 8 to 64 letters, digits, dashes or underscores (a UUID). */
export const ITEM_ID_RE = /^[A-Za-z0-9_-]{8,64}$/

export interface CrewTrackProperties {
  kind: 'track'
  /** ISO time of the first position. */
  startedAt: string
  /** ISO time of the last position. */
  endedAt: string
  /** Length of the recorded line in whole metres, gaps between legs left out (what the track's sheet shows). */
  lengthM: number
  /** Positions in this item (after thinning). */
  pointCount: number
  v: typeof ITEM_VERSION
}

export type CrewTrackGeometry = LineString | MultiLineString

export interface CrewTrackFeature {
  type: 'Feature'
  geometry: CrewTrackGeometry
  properties: CrewTrackProperties
}

/** One `share(item)` of the join. */
export interface CrewItem {
  /** A UUID this page made; the same id twice is one item. */
  id: string
  kind: 'track'
  /** The phone's clock when the person tapped Share, ISO. */
  madeAt: string
  geojson: CrewTrackFeature
}

/** A saved track: a line with a time for every position. Pins, areas and drawn lines aren't, and have no button. */
export function isShareableTrack(f: UserFeature): boolean {
  if (f.kind !== 'line' || !Array.isArray(f.times)) return false
  const coords = f.coordinates as Position[]
  return (
    Array.isArray(coords) &&
    coords.length >= 2 &&
    f.times.length === coords.length &&
    f.times.every((t) => typeof t === 'number' && Number.isFinite(t))
  )
}

export type ShareProblem = 'not-a-track' | 'too-short' | 'too-big' | 'times' | 'clock'

const day = (ms: number) => new Date(ms).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })

/** What about a track decides whether it can be shared, worked out once per version of it (no clock in it). */
interface TrackFacts {
  first: number
  last: number
  parts: number
  hasLine: boolean
  lengthM: number
}
const facts = new WeakMap<UserFeature, TrackFacts>()
function factsOf(f: UserFeature): TrackFacts {
  let known = facts.get(f)
  if (!known) {
    let first = Infinity
    let last = -Infinity
    for (const t of f.times!) {
      if (t < first) first = t
      if (t > last) last = t
    }
    const legs = trackLegs(f)
    known = {
      first,
      last,
      parts: legs.length,
      hasLine: legs.some((leg) =>
        leg.some((p) => round(p[0], DECIMALS) !== round(leg[0][0], DECIMALS) || round(p[1], DECIMALS) !== round(leg[0][1], DECIMALS)),
      ),
      lengthM: segmentedLengthM(f.coordinates as Position[], f.segmentStarts),
    }
    facts.set(f, known)
  }
  return known
}

/**
 * Why this saved track can't be shared, in plain words, or null if it can.
 * Asked before the button is offered, so a track the crew app would refuse
 * says why instead (no button, nothing sent, nothing to retry): times before
 * 2020 or more than a day ahead (an old import, or a phone clock set wrong),
 * no line once rounded to the metre (a pause where the person stood still),
 * more parts than a crew-mate's map draws, or more than 10,000 km. The times
 * are held against the clock each time it is asked, so a clock put right is
 * seen at once. Too many positions for one share is found when the item is
 * made (buildTrackItem).
 */
export function trackShareProblem(f: UserFeature, now = Date.now()): { problem: ShareProblem; message: string } | null {
  if (!isShareableTrack(f)) return { problem: 'not-a-track', message: 'Only a saved track can be shared with the crew.' }
  const { first, last, parts, hasLine, lengthM } = factsOf(f)
  if (first < EARLIEST_TIME)
    return {
      problem: 'times',
      message: `This track can’t be shared: its times start on ${day(first)}, and only tracks from 2020 on can be. It may have been recorded on a phone whose clock was wrong.`,
    }
  if (last > now + AHEAD_MS)
    return {
      problem: 'times',
      message: `This track can’t be shared: its times run to ${day(last)}, after today. The phone’s clock was probably wrong when it was recorded.`,
    }
  if (!hasLine) return { problem: 'too-short', message: 'This track is too short to share: it has no line to draw.' }
  if (parts > MAX_LEGS)
    return {
      problem: 'too-big',
      message: `This track has more than ${MAX_LEGS} parts (it was paused or broken off that many times), more than a crew-mate’s map draws. Split it into shorter tracks, then share those.`,
    }
  if (lengthM > LENGTH_MAX_M) return { problem: 'too-big', message: 'This track is too long to share: more than 10,000 km.' }
  return null
}

const round = (v: number, places: number) => {
  const k = 10 ** places
  return Math.round(v * k) / k
}

/** Metres per degree, near enough for distances of a few metres within one track leg. */
const M_PER_DEG = 111_320

/**
 * Douglas-Peucker on the ground: the fewest positions whose line stays within
 * `toleranceM` of every recorded one. First and last are always kept.
 * Iterative, so a 50,000-position leg can't run out of stack. Of equally far
 * positions the one nearest the middle splits, and the work is capped: a
 * line that would take Douglas-Peucker too long (a zig-zag, where it goes
 * quadratic) is thinned in one pass instead (radialThin), which keeps the
 * same promise with a few more positions. A phone never stalls on it.
 */
export function thinLine(points: readonly Position[], toleranceM: number): Position[] {
  const n = points.length
  if (n <= 2) return points.slice()
  // Flat metres around the leg's middle latitude: under 0.1% off over a few km.
  const lat0 = (points[Math.floor(n / 2)][1] * Math.PI) / 180
  const kx = M_PER_DEG * Math.cos(lat0)
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    xs[i] = points[i][0] * kx
    ys[i] = points[i][1] * M_PER_DEG
  }
  const keep = new Uint8Array(n)
  keep[0] = keep[n - 1] = 1
  const stack: number[] = [0, n - 1]
  const tol2 = toleranceM * toleranceM
  let budget = 64 * n + 1_000_000
  while (stack.length) {
    const last = stack.pop()!
    const first = stack.pop()!
    budget -= last - first
    if (budget < 0) return radialThin(points, xs, ys, toleranceM)
    const ax = xs[first]
    const ay = ys[first]
    const dx = xs[last] - ax
    const dy = ys[last] - ay
    const len2 = dx * dx + dy * dy
    const mid = (first + last) / 2
    let worst = -1
    let worstD2 = tol2
    for (let i = first + 1; i < last; i++) {
      // Distance to the segment (not the endless line), so a track that doubles back keeps its turn.
      let t = len2 ? ((xs[i] - ax) * dx + (ys[i] - ay) * dy) / len2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const ex = xs[i] - (ax + t * dx)
      const ey = ys[i] - (ay + t * dy)
      const d2 = ex * ex + ey * ey
      if (d2 > worstD2 + 1e-9 || (d2 > worstD2 - 1e-9 && worst > 0 && Math.abs(i - mid) < Math.abs(worst - mid))) {
        worstD2 = Math.max(d2, worstD2)
        worst = i
      }
    }
    if (worst > 0) {
      keep[worst] = 1
      stack.push(first, worst, worst, last)
    }
  }
  const out: Position[] = []
  for (let i = 0; i < n; i++) if (keep[i]) out.push(points[i])
  return out
}

/**
 * One pass: keep a position once it is more than `toleranceM` from the last
 * one kept. Every position dropped is within the tolerance of the kept one
 * before it, so within it of the line from there: the same promise as above.
 */
function radialThin(points: readonly Position[], xs: Float64Array, ys: Float64Array, toleranceM: number): Position[] {
  const n = points.length
  const tol2 = toleranceM * toleranceM
  const out: Position[] = [points[0]]
  let k = 0
  for (let i = 1; i < n - 1; i++) {
    const dx = xs[i] - xs[k]
    const dy = ys[i] - ys[k]
    if (dx * dx + dy * dy > tol2) {
      out.push(points[i])
      k = i
    }
  }
  out.push(points[n - 1])
  return out
}

/** The track's legs, each with at least 2 distinct positions: what a crew-mate would see drawn. */
export function trackLegs(f: UserFeature): Position[][] {
  const coords = f.coordinates as Position[]
  return splitSegments(coords, f.segmentStarts).filter((leg) => leg.length >= 2)
}

/** Every position has a usable elevation: send them; otherwise none (never a mix). */
function withElevation(legs: readonly Position[][]): boolean {
  return legs.every((leg) =>
    leg.every((p) => p.length >= 3 && Number.isFinite(p[2]) && p[2] >= HEIGHT_MIN_M && p[2] <= HEIGHT_MAX_M),
  )
}

/** Thin, round, and drop the positions rounding made the same as the one before. */
function legsAt(legs: readonly Position[][], toleranceM: number, elevation: boolean): Position[][] {
  const out: Position[][] = []
  for (const leg of legs) {
    const kept: Position[] = []
    for (const p of thinLine(leg, toleranceM)) {
      const q = elevation
        ? [round(p[0], DECIMALS), round(p[1], DECIMALS), round(p[2], 1)]
        : [round(p[0], DECIMALS), round(p[1], DECIMALS)]
      const prev = kept[kept.length - 1]
      if (prev && prev[0] === q[0] && prev[1] === q[1]) continue
      kept.push(q)
    }
    if (kept.length >= 2) out.push(kept)
  }
  return out
}

export type BuildResult =
  | {
      ok: true
      item: CrewItem
      /** The tolerance used, metres. */
      toleranceM: number
      /** Positions in the recorded track, and in the item. */
      recorded: number
      sent: number
      /** The item's size as JSON. */
      bytes: number
    }
  | { ok: false; problem: ShareProblem; message: string }

/**
 * The item to send for this saved track, with a new id. `id` is made by the
 * caller (a UUID), so the same tap can be sent again under the same id.
 */
export function buildTrackItem(f: UserFeature, id: string, now: Date = new Date()): BuildResult {
  if (!ITEM_ID_RE.test(id)) throw new Error('A share id is 8 to 64 letters, digits, dashes or underscores')
  if (!(now.getTime() >= EARLIEST_TIME))
    return {
      ok: false,
      problem: 'clock',
      message: `The phone’s clock says ${day(now.getTime())}, so nothing can be shared. Set the phone’s date and time, then share again.`,
    }
  const problem = trackShareProblem(f, now.getTime())
  if (problem) return { ok: false, ...problem }
  const legs = trackLegs(f)
  const times = f.times!
  const elevation = withElevation(legs)
  const recorded = legs.reduce((n, leg) => n + leg.length, 0)
  let startedAt = Infinity
  let endedAt = -Infinity
  for (const t of times) {
    if (t < startedAt) startedAt = t
    if (t > endedAt) endedAt = t
  }
  const lengthM = Math.round(segmentedLengthM(f.coordinates as Position[], f.segmentStarts))

  let best: Extract<BuildResult, { ok: true }> | null = null
  for (const toleranceM of THIN_TOLERANCES_M) {
    const parts = legsAt(legs, toleranceM, elevation)
    if (!parts.length) break
    const sent = parts.reduce((n, leg) => n + leg.length, 0)
    const geometry: CrewTrackGeometry =
      parts.length === 1 ? { type: 'LineString', coordinates: parts[0] } : { type: 'MultiLineString', coordinates: parts }
    const item: CrewItem = {
      id,
      kind: 'track',
      madeAt: now.toISOString(),
      geojson: {
        type: 'Feature',
        geometry,
        properties: {
          kind: 'track',
          startedAt: new Date(startedAt).toISOString(),
          endedAt: new Date(endedAt).toISOString(),
          lengthM,
          pointCount: sent,
          v: ITEM_VERSION,
        },
      },
    }
    const bytes = new TextEncoder().encode(JSON.stringify(item)).length
    best = { ok: true, item, toleranceM, recorded, sent, bytes }
    if (sent <= ITEM_TARGET_POSITIONS && bytes <= ITEM_TARGET_BYTES) break
  }
  if (!best)
    return { ok: false, problem: 'too-short', message: 'This track is too short to share: it has no line to draw.' }
  if (best.sent > ITEM_MAX_POSITIONS || best.bytes > ITEM_MAX_BYTES)
    return {
      ok: false,
      problem: 'too-big',
      message: 'This track is too long to share in one piece. Split it into shorter tracks, then share those.',
    }
  return best
}

/**
 * A short mark of the track's line as it is now: when it differs from the
 * one kept at sharing, the track has been changed since, and the crew still
 * has the old one (there is no update: a changed track is a new share).
 */
export function trackFingerprint(f: UserFeature): string {
  // Asked on every draw of an open sheet: worked out once per version of the
  // track (a change makes a new feature object).
  let mark = fingerprints.get(f)
  if (mark === undefined) {
    mark = fingerprintOf(f)
    fingerprints.set(f, mark)
  }
  return mark
}

const fingerprints = new WeakMap<UserFeature, string>()

function fingerprintOf(f: UserFeature): string {
  // FNV-1a over the rounded positions, the legs and the first and last time.
  let h = 0x811c9dc5
  const add = (n: number) => {
    const s = String(n)
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i)
      h = Math.imul(h, 0x01000193)
    }
    h ^= 44
    h = Math.imul(h, 0x01000193)
  }
  for (const p of f.coordinates as Position[]) {
    add(round(p[0], DECIMALS))
    add(round(p[1], DECIMALS))
  }
  for (const s of f.segmentStarts ?? []) add(s)
  const t = f.times ?? []
  add(t[0] ?? 0)
  add(t[t.length - 1] ?? 0)
  add((f.coordinates as Position[]).length)
  return (h >>> 0).toString(16).padStart(8, '0')
}

// ---- A crew-mate's track, from get() ----

/** Most legs in one track we draw. */
export const MAX_LEGS = 500

/** A crew-mate's track as we keep it to draw: clean copies, nothing of the original object. */
export interface CrewTrackShape {
  /** [lon, lat] legs, each with 2 or more positions. */
  legs: Position[][]
  positions: number
  startedAt: number | null
  endedAt: number | null
  lengthM: number | null
}

function position(value: unknown): Position | null {
  if (!Array.isArray(value)) return null
  const n = value.length
  if (n !== 2 && n !== 3) return null
  const lon = value[0]
  const lat = value[1]
  if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat)) return null
  if (lon < -180 || lon > 180 || lat < -90 || lat > 90) return null
  if (n === 3) {
    const ele = value[2]
    if (typeof ele !== 'number' || !Number.isFinite(ele) || ele < -1000 || ele > 10_000) return null
  }
  return [lon, lat]
}

function line(value: unknown, room: number): Position[] | string {
  const list = listOf(value, room + 1)
  if (!list) return 'a line is not a list of positions'
  if (list.items.length > room || list.more) return `more than ${ITEM_MAX_POSITIONS} positions`
  if (list.items.length < 2) return 'a line has fewer than 2 positions'
  const out: Position[] = []
  for (const p of list.items) {
    const pos = position(p)
    if (!pos) return 'a position is not [longitude, latitude] or [longitude, latitude, elevation]'
    out.push(pos)
  }
  return out
}

/**
 * Check a crew-mate's track as strictly as a file being imported, and copy
 * out what we draw. Throws with the reason when it isn't a track: a Feature
 * whose geometry is a LineString or a MultiLineString of real positions, no
 * more than the join's 50,000 of them.
 */
export function checkCrewTrack(raw: unknown, now = Date.now()): CrewTrackShape {
  try {
    if (!isRecord(raw) || field(raw, 'type') !== 'Feature') throw new Error('not a GeoJSON Feature')
    const geometry = field(raw, 'geometry')
    const type = field(geometry, 'type')
    const coordinates = field(geometry, 'coordinates')
    const legs: Position[][] = []
    let positions = 0
    if (type === 'LineString') {
      const leg = line(coordinates, ITEM_MAX_POSITIONS)
      if (typeof leg === 'string') throw new Error(leg)
      legs.push(leg)
      positions = leg.length
    } else if (type === 'MultiLineString') {
      const list = listOf(coordinates, MAX_LEGS + 1)
      if (!list || !list.items.length) throw new Error('no lines')
      if (list.items.length > MAX_LEGS || list.more) throw new Error(`more than ${MAX_LEGS} lines`)
      for (const value of list.items) {
        const leg = line(value, ITEM_MAX_POSITIONS - positions)
        if (typeof leg === 'string') throw new Error(leg)
        legs.push(leg)
        positions += leg.length
      }
    } else {
      throw new Error('not a line')
    }
    const props = field(raw, 'properties')
    const startedAt = isoTime(field(props, 'startedAt'), now)
    const endedAt = isoTime(field(props, 'endedAt'), now)
    const len = field(props, 'lengthM')
    const lengthM = typeof len === 'number' && Number.isFinite(len) && len >= 0 && len <= 10_000_000 ? Math.round(len) : null
    return {
      legs,
      positions,
      startedAt,
      endedAt: endedAt !== null && startedAt !== null && endedAt < startedAt ? null : endedAt,
      lengthM,
    }
  } catch (err) {
    let why = 'unreadable'
    try {
      // Our own reasons only: what a hostile object threw is not read.
      if (err instanceof Error && Object.getPrototypeOf(err) === Error.prototype) why = String(err.message).slice(0, 120)
    } catch {
      // keep 'unreadable'
    }
    throw new Error(`Not a track that can be drawn: ${why}`)
  }
}
