/**
 * GPS tracks: segments and stats.
 *
 * Pausing a recording leaves a gap: the track is not drawn, measured or timed
 * between the last fix before the pause and the first fix after it. A saved
 * track keeps that as `UserFeature.segmentStarts` (the index of the first
 * vertex of each later segment), which the map, the feature sheet, the
 * exporters (KML gx:MultiTrack, GPX <trkseg>) and the importers all read
 * through the helpers here.
 *
 * Pure: no DOM, no storage, so the recorder, the feature sheet, the exporters
 * and the tests share one definition.
 */
import type { Position } from 'geojson'
import { haversineMeters, pathLengthMeters } from './measure'

/** Sorted, unique indexes strictly inside (0, length). Anything else is
 * dropped, so a stale or hand-edited list can never break a track. */
export function cleanSegmentStarts(starts: readonly number[] | undefined, length: number): number[] {
  if (!starts?.length) return []
  return [...new Set(starts.filter((i) => Number.isInteger(i) && i > 0 && i < length))].sort(
    (a, b) => a - b,
  )
}

/** Split a list at segment starts. Always returns at least one segment. */
export function splitSegments<T>(items: readonly T[], starts?: readonly number[]): T[][] {
  const out: T[][] = []
  let from = 0
  for (const cut of cleanSegmentStarts(starts, items.length)) {
    out.push(items.slice(from, cut))
    from = cut
  }
  out.push(items.slice(from))
  return out
}

/** Segment starts for parts laid end to end (the inverse of splitSegments). */
export function startsOfParts(parts: readonly { length: number }[]): number[] {
  const out: number[] = []
  let n = 0
  for (const part of parts.slice(0, -1)) {
    n += part.length
    out.push(n)
  }
  return out
}

/** Length of a path, leaving out the gaps between segments. */
export function segmentedLengthM(coords: Position[], starts?: readonly number[]): number {
  return splitSegments(coords, starts).reduce((sum, seg) => sum + pathLengthMeters(seg), 0)
}

/** Time spent recording: each segment's first to last fix, pauses left out. */
export function segmentedDurationMs(times: number[], starts?: readonly number[]): number {
  return splitSegments(times, starts).reduce(
    (sum, seg) => sum + (seg.length >= 2 ? seg[seg.length - 1] - seg[0] : 0),
    0,
  )
}

// ---- Recording ----

export interface TrackPoint {
  position: Position
  time: number
  altitude: number | null
  /** Recording was paused after this fix: the next fix starts a new segment. */
  pausedAfter?: boolean
  /**
   * That break is a gap in the fixes (the phone locked, the signal lost),
   * not the person's own Pause: a fix alone between gaps may be joined
   * across it (finishTrack).
   */
  gapAfter?: boolean
}

/** Ignore GPS jitter below this distance between fixes. */
export const MIN_MOVE_M = 3

/** Add a fix to a recording. Jitter under MIN_MOVE_M is dropped, except for
 * the first fix after a pause, which always starts the new segment. */
export function appendFix(
  points: TrackPoint[],
  position: Position,
  time: number,
  altitude: number | null = null,
): TrackPoint[] {
  const last = points[points.length - 1]
  if (last && !last.pausedAfter && haversineMeters(last.position, position) < MIN_MOVE_M) {
    return points
  }
  return [...points, { position, time, altitude }]
}

/** Pause: mark the last fix so the next one starts a new segment. */
export function markPause(points: TrackPoint[]): TrackPoint[] {
  const last = points[points.length - 1]
  if (!last || last.pausedAfter) return points
  return [...points.slice(0, -1), { ...last, pausedAfter: true }]
}

/** Index of the first point of each later segment. A pause right at the end
 * (nothing recorded after it) is not a gap. */
export function trackSegmentStarts(points: TrackPoint[]): number[] {
  const out: number[] = []
  for (let i = 1; i < points.length; i++) if (points[i - 1].pausedAfter) out.push(i)
  return out
}

/**
 * On stop: no fix is lost. A segment of a single fix can't be drawn on its
 * own:
 * - across a gap in the fixes (one look at the phone between locks) it
 *   joins the line before it, or else the one after it, as a straight leg,
 *   if that leg could be real (MAX_SPEED_MPS);
 * - across the person's own Pause, a restart, or a leg that can't be real,
 *   no line is drawn: it stays a part of its own, made a part of no length
 *   (the fix twice) only when the line is saved (keepLoneFixes).
 * Nothing is added here, so no point moves: what is stored as the track
 * records still lines up with it. The recorder joins the same way as it goes
 * (addFix). Breaks are rebuilt.
 */
export function finishTrack(points: TrackPoint[]): TrackPoint[] {
  const segs = splitSegments(points, trackSegmentStarts(points))
    .filter((seg) => seg.length)
    .map((seg) => [...seg])
  /** Whether the break after part i is a gap in the fixes. */
  const gap = segs.map((seg) => seg[seg.length - 1].gapAfter === true)
  const parts: TrackPoint[][] = []
  const partGap: boolean[] = []
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i]
    if (seg.length === 1) {
      const p = seg[0]
      const prev = parts[parts.length - 1]
      if (prev && partGap[partGap.length - 1] && possibleLeg(prev[prev.length - 1], p)) {
        prev.push(p)
        partGap[partGap.length - 1] = gap[i]
        continue
      }
      const next = segs[i + 1]
      if (next && gap[i] && possibleLeg(p, next[0])) {
        next.unshift(p)
        continue
      }
      parts.push([p])
      partGap.push(gap[i])
      continue
    }
    parts.push(seg)
    partGap.push(gap[i])
  }
  return parts.flatMap((part, i) =>
    part.map((p, j) => {
      const { pausedAfter: _paused, gapAfter: _gap, ...rest } = p
      void _paused
      void _gap
      if (j < part.length - 1 || i === parts.length - 1) return rest
      return partGap[i] ? { ...rest, pausedAfter: true, gapAfter: true } : { ...rest, pausedAfter: true }
    }),
  )
}

/**
 * For saving a line: a part of a single fix (kept after a Pause by
 * finishTrack) becomes a part of no length, the fix twice, so the saved
 * track is valid lines that go out and come back in KML and GPX.
 */
export function keepLoneFixes(points: TrackPoint[]): TrackPoint[] {
  return splitSegments(points, trackSegmentStarts(points)).flatMap((part) => {
    if (part.length !== 1) return part
    const { pausedAfter, gapAfter, ...fix } = part[0]
    return [fix, { ...fix, ...(pausedAfter ? { pausedAfter } : {}), ...(gapAfter ? { gapAfter } : {}) }]
  })
}

export interface TrackStats {
  /** Distance travelled, gaps left out. */
  distanceM: number
  /** Time recording (first to last fix of each segment), pauses left out. */
  durationMs: number
  avgSpeedKmh: number
  /** Sum of climbs between fixes (gaps left out); null without altitudes. */
  elevGainM: number | null
}

export function trackStats(points: TrackPoint[]): TrackStats {
  let distanceM = 0
  let durationMs = 0
  let elevGainM: number | null = null
  for (const seg of splitSegments(points, trackSegmentStarts(points))) {
    distanceM += pathLengthMeters(seg.map((p) => p.position))
    if (seg.length >= 2) durationMs += seg[seg.length - 1].time - seg[0].time
    for (let i = 1; i < seg.length; i++) {
      const a = seg[i - 1].altitude
      const b = seg[i].altitude
      if (a != null && b != null) elevGainM = (elevGainM ?? 0) + Math.max(0, b - a)
    }
  }
  const hours = durationMs / 3600000
  return {
    distanceM,
    durationMs,
    avgSpeedKmh: hours > 0 ? distanceM / 1000 / hours : 0,
    elevGainM,
  }
}

// ---- Live recording: one fix at a time, at the same cost at any length ----

/**
 * A fix the phone says is coarser than this is not recorded. GPS under
 * forest canopy in steep ground reads 20–65 m; an iPhone's Wi-Fi position
 * reads 65 m. Coarser is a cell-tower position (hundreds of metres to
 * kilometres), which would zig-zag the line across the valley.
 */
export const MAX_FIX_ACCURACY_M = 100

/**
 * Faster than this between two fixes can't be real: 343 m/s is the speed of
 * sound (about 1,235 km/h). Trucks, helicopters (under 300 km/h) and
 * airliners (under 1,000 km/h) are all slower, so honest travel is never
 * dropped. A position from far away or from yesterday is.
 */
export const MAX_SPEED_MPS = 343

/**
 * A break in the fixes longer than GAP_MS that ends more than GAP_M away
 * starts a new segment: the line breaks there and the jump isn't counted.
 * While Maps is on screen a phone gives about one fix a second, so a minute
 * without one means the signal or the app stopped (the phone locked, Maps
 * went to the background), not that the person did. Someone who stood still
 * meanwhile comes back within GAP_M of where they were, and the line simply
 * carries on. Further than that, the way they went is unknown, and a
 * straight line would invent it.
 */
export const GAP_MS = 60_000
export const GAP_M = 100

/**
 * Fixes dropped as impossible that agree with each other this many times in
 * a row: it was the track's last fix that was wrong (a stale position at the
 * start), so the track carries on from them in a new segment.
 */
export const AGREEING_WILD_FIXES = 3

/**
 * Fixes taken before the last one kept are dropped (a position the phone had
 * kept). This many in a row, each later than the one before, mean the
 * phone's clock was set back: recording carries on from them, in a new part.
 */
export const CLOCK_BACK_FIXES = 3

/** A recording as it grows. Adding a fix touches only its end. */
export interface LiveTrack {
  /** Appended to in place; only the last point's `pausedAfter` ever changes. */
  points: TrackPoint[]
  /** The first point of each later segment (what trackSegmentStarts would say), kept as it goes. */
  starts: number[]
  /** The next fix kept starts a new segment (after a pause, or carrying on after a restart). */
  breakNext: boolean
  /** Running totals, gaps left out: always what trackStats(points) would say. */
  distanceM: number
  durationMs: number
  elevGainM: number | null
  /** Fixes dropped as impossible since the last one kept, the last of them, and how many agree. */
  wild: { run: number; last: TrackPoint | null }
  /** Fixes taken before this (ms, the phone's clock) are not recorded: when recording last started or carried on. */
  since: number
  /** Fixes dropped as taken too early, in a row, each later than the one before; and the last one's time. */
  early: { run: number; time: number } | null
}

/**
 * What became of a fix: kept on the line, kept as the start of a new
 * segment, kept as the start of a new part because the phone's clock went
 * back ('clock-back'), or dropped and why ('stale': taken before the last
 * fix kept, or before recording started).
 */
export type FixOutcome = 'kept' | 'new-segment' | 'clock-back' | 'jitter' | 'rough' | 'wild' | 'stale'

export interface RecordedFix {
  position: Position
  time: number
  altitude?: number | null
  /** Metres, as the phone reports it; null or missing if it doesn't. */
  accuracy?: number | null
}

export function newLiveTrack(since = 0): LiveTrack {
  return {
    points: [],
    starts: [],
    breakNext: false,
    distanceM: 0,
    durationMs: 0,
    elevGainM: null,
    wild: { run: 0, last: null },
    since,
    early: null,
  }
}

/** A recording rebuilt from its points (a restored track, or one just stopped): measured once. */
export function liveFromPoints(points: TrackPoint[]): LiveTrack {
  const stats = trackStats(points)
  return {
    points: [...points],
    starts: trackSegmentStarts(points),
    breakNext: false,
    distanceM: stats.distanceM,
    durationMs: stats.durationMs,
    elevGainM: stats.elevGainM,
    wild: { run: 0, last: null },
    since: 0,
    early: null,
  }
}

/** Could someone have gone `d` metres in `dt` ms? (A second at least: fix times are coarse.) */
const possible = (d: number, dt: number) => (d / Math.max(dt, 1000)) * 1000 <= MAX_SPEED_MPS

/** Could someone have gone from a to b? */
function possibleLeg(a: TrackPoint, b: TrackPoint): boolean {
  return possible(haversineMeters(a.position, b.position), Math.abs(b.time - a.time))
}

/** First point of the segment being recorded. */
const segmentFrom = (t: LiveTrack) => (t.starts.length ? t.starts[t.starts.length - 1] : 0)

/** Measure the leg a → b into the running totals. */
function addLeg(t: LiveTrack, a: TrackPoint, b: TrackPoint): void {
  t.distanceM += haversineMeters(a.position, b.position)
  t.durationMs += b.time - a.time
  if (a.altitude != null && b.altitude != null) t.elevGainM = (t.elevGainM ?? 0) + Math.max(0, b.altitude - a.altitude)
}

/**
 * Start a new segment at `point`, after a gap in the fixes (`gap`) or a
 * Pause, a restart or a fix proved wrong. A segment of a single fix can't be
 * drawn, so a lone fix is joined across a gap, as finishTrack does at Stop:
 * to the line before it if the break before it was a gap, or else, if this
 * break is a gap, this fix carries on from it. Each joined leg is one the
 * speed check passed when its fix was kept (addFix checks before the gap
 * rule). Across a Pause nothing is joined.
 */
function startSegment(t: LiveTrack, point: TrackPoint, gap: boolean): FixOutcome {
  const last = t.points[t.points.length - 1]
  t.breakNext = false
  t.wild = { run: 0, last: null }
  if (!last) {
    t.points.push(point)
    return 'kept'
  }
  const from = segmentFrom(t)
  if (t.points.length - from === 1) {
    const before = from > 0 ? t.points[from - 1] : null
    if (before?.gapAfter) {
      t.starts.pop()
      delete before.pausedAfter
      delete before.gapAfter
      addLeg(t, before, last)
    } else if (gap) {
      t.points.push(point)
      addLeg(t, last, point)
      return 'kept'
    }
  }
  last.pausedAfter = true
  if (gap) last.gapAfter = true
  else delete last.gapAfter
  t.starts.push(t.points.length)
  t.points.push(point)
  return 'new-segment'
}

/** The last fix was the wrong one (a lone fix proved impossible): take it back. */
function dropLast(t: LiveTrack): void {
  const i = t.points.length - 1
  t.points.pop()
  if (t.starts.length && t.starts[t.starts.length - 1] === i) t.starts.pop()
}

/**
 * Add one fix to a recording, in place. Costs the same at any length: it
 * looks only at the last point, and the totals are kept as it goes.
 *
 * Dropped: a fix coarser than MAX_FIX_ACCURACY_M, one taken before the
 * last fix kept, one within MIN_MOVE_M of the last (jitter), and one that
 * would need more than MAX_SPEED_MPS to reach. After a break in the fixes
 * (GAP_MS, GAP_M) or a pause, the fix starts a new segment and the jump
 * between them is not measured. `time` is when the fix was taken, not when
 * it arrived: a position the phone kept while locked must not look new.
 * A lone fix is never left as a segment of its own (startSegment).
 */
export function addFix(t: LiveTrack, fix: RecordedFix): FixOutcome {
  const { accuracy } = fix
  if (accuracy != null && Number.isFinite(accuracy) && accuracy > MAX_FIX_ACCURACY_M) return 'rough'
  const point: TrackPoint = { position: fix.position, time: fix.time, altitude: fix.altitude ?? null }
  const last = t.points[t.points.length - 1]
  if (point.time < Math.max(t.since, last ? last.time : -Infinity)) {
    const early = t.early
    t.early = { run: early && point.time > early.time ? early.run + 1 : 1, time: point.time }
    if (t.early.run < CLOCK_BACK_FIXES) return 'stale'
    // The phone's clock went back: carry on from here, in a new part.
    t.early = null
    t.since = point.time
    startSegment(t, point, false)
    return 'clock-back'
  }
  t.early = null
  if (!last) return startSegment(t, point, false)
  if (t.breakNext) return startSegment(t, point, false)
  const d = haversineMeters(last.position, point.position)
  if (d < MIN_MOVE_M) {
    // Next to the last fix: that one was real.
    t.wild = { run: 0, last: null }
    return 'jitter'
  }
  const dt = point.time - last.time
  if (!possible(d, dt)) {
    const prev = t.wild.last
    const agrees = prev != null && possible(haversineMeters(prev.position, point.position), point.time - prev.time)
    t.wild = { run: agrees ? t.wild.run + 1 : 1, last: point }
    if (t.wild.run < AGREEING_WILD_FIXES) return 'wild'
    // The track's last fix was the wrong one. A lone fix (a stale position
    // at the start) is taken back rather than joined to the real ones.
    if (t.points.length - segmentFrom(t) === 1) dropLast(t)
    return startSegment(t, point, false)
  }
  t.wild = { run: 0, last: null }
  if (dt > GAP_MS && d > GAP_M) return startSegment(t, point, true)
  t.points.push(point)
  addLeg(t, last, point)
  return 'kept'
}

/** Pause (or a restart): the next fix kept starts a new segment, and nothing is joined across it. */
export function breakLive(t: LiveTrack): void {
  const last = t.points[t.points.length - 1]
  if (last) {
    last.pausedAfter = true
    delete last.gapAfter
  }
  t.breakNext = true
  t.wild = { run: 0, last: null }
}

/** trackStats of a recording, from its running totals. */
export function liveStats(t: LiveTrack): TrackStats {
  const hours = t.durationMs / 3600000
  return {
    distanceM: t.distanceM,
    durationMs: t.durationMs,
    avgSpeedKmh: hours > 0 ? t.distanceM / 1000 / hours : 0,
    elevGainM: t.elevGainM,
  }
}

/**
 * The live line is drawn in two parts (map/MapView.tsx): everything up to a
 * multiple of LIVE_CHUNK points, sent to the map once every LIVE_CHUNK
 * fixes, and the rest after it, sent with every fix. So each fix sends at
 * most LIVE_CHUNK points to the map however long the track is.
 */
export const LIVE_CHUNK = 512

/** Index of the point where the settled part ends and the part sent with every fix begins. */
export function liveSettledEnd(count: number): number {
  return count <= 1 ? 0 : Math.floor((count - 1) / LIVE_CHUNK) * LIVE_CHUNK
}

/**
 * Points `from` to `to` (both included) as lines, broken at the segment
 * starts: each part has at least two positions. Costs the length of the
 * part, not of the track.
 */
export function liveLineParts(
  points: readonly { position: Position }[],
  starts: readonly number[],
  from: number,
  to: number,
): Position[][] {
  const out: Position[][] = []
  // The first segment start after `from` (starts are sorted).
  let lo = 0
  let hi = starts.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (starts[mid] <= from) lo = mid + 1
    else hi = mid
  }
  let part: Position[] = []
  for (let i = from, s = lo; i <= to && i < points.length; i++) {
    if (s < starts.length && starts[s] === i) {
      if (part.length >= 2) out.push(part)
      part = []
      s++
    }
    part.push(points[i].position)
  }
  if (part.length >= 2) out.push(part)
  return out
}

/**
 * How long a track has been recording, pauses left out: `before` is what ran
 * up to the last pause, `since` when it last started running (0 = it isn't).
 * The time between the first and last recorded point (trackStats) is no clock
 * for the screen: it stays at 0:00 until the phone has moved, and stands
 * still while the person does.
 */
export interface RecordingClock {
  before: number
  since: number
}

export const CLOCK_STOPPED: RecordingClock = { before: 0, since: 0 }

export function clockStarted(clock: RecordingClock, now: number): RecordingClock {
  return clock.since ? clock : { before: clock.before, since: now }
}

export function clockPaused(clock: RecordingClock, now: number): RecordingClock {
  return { before: recordingMs(clock, now), since: 0 }
}

export function recordingMs(clock: RecordingClock, now: number): number {
  return clock.before + (clock.since ? Math.max(0, now - clock.since) : 0)
}

export function formatDuration(ms: number): string {
  const totalSec = Math.floor(ms / 1000)
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}
