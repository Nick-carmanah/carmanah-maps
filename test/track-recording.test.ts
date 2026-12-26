/**
 * Recording a track one fix at a time (src/lib/track.ts addFix): a break in
 * the fixes breaks the line and isn't measured, fixes that can't be real are
 * dropped without dropping honest fast travel, the running totals always
 * match a full measure, and adding a fix costs the same at any length. All
 * positions are invented, around a point in the BC interior.
 */
import { describe, expect, it } from 'vitest'
import type { Position } from 'geojson'
import {
  addFix,
  AGREEING_WILD_FIXES,
  appendFix,
  breakLive,
  finishTrack,
  GAP_M,
  GAP_MS,
  LIVE_CHUNK,
  liveFromPoints,
  liveLineParts,
  liveSettledEnd,
  liveStats,
  MAX_FIX_ACCURACY_M,
  MAX_SPEED_MPS,
  newLiveTrack,
  splitSegments,
  trackSegmentStarts,
  trackStats,
  type LiveTrack,
  type TrackPoint,
} from '../src/lib/track'
import { journalRecords } from '../src/lib/track-journal'
import { haversineMeters } from '../src/lib/measure'

const T0 = Date.UTC(2026, 7, 1, 16, 0, 0)
const M_PER_DEG_LAT = (Math.PI / 180) * 6371008.8
const ORIGIN: Position = [-120.25, 50.5]
/** A point this many metres east/north of ORIGIN. */
const at = (east: number, north: number): Position => [
  ORIGIN[0] + east / (M_PER_DEG_LAT * Math.cos((ORIGIN[1] * Math.PI) / 180)),
  ORIGIN[1] + north / M_PER_DEG_LAT,
]

/** Walk north `n` fixes, `step` metres apart, one a second, from `north` at time `t`. */
function walk(t: LiveTrack, from: { north: number; time: number; east?: number }, n: number, step = 5) {
  const out = []
  for (let i = 0; i < n; i++) {
    out.push(addFix(t, { position: at(from.east ?? 0, from.north + i * step), time: from.time + i * 1000, altitude: 300 + i }))
  }
  return out
}

describe('a break in the fixes', () => {
  it('a 45 minute gap 11 km away breaks the line and is not counted', () => {
    const t = newLiveTrack()
    walk(t, { north: 0, time: T0 }, 11) // 50 m in 10 s
    const before = liveStats(t).distanceM
    // The phone locked for 45 minutes, in a truck; unlocked 11 km on.
    const outcome = addFix(t, { position: at(11_000, 50), time: T0 + 10_000 + 45 * 60_000 })
    expect(outcome).toBe('new-segment')
    walk(t, { east: 11_000, north: 55, time: T0 + 10_000 + 45 * 60_000 + 1000 }, 10)
    expect(t.starts).toEqual([11])
    expect(trackSegmentStarts(t.points)).toEqual([11])
    const s = liveStats(t)
    // 50 m before the gap, 50 m after it: the 11 km jump isn't in it.
    expect(before).toBeCloseTo(50, 0)
    expect(s.distanceM).toBeCloseTo(100, 0)
    // 10 s each side; the 45 minutes aren't time recording.
    expect(s.durationMs).toBe(20_000)
    // The line is drawn as two parts with nothing across the gap.
    const parts = liveLineParts(t.points, t.starts, 0, t.points.length - 1)
    expect(parts.map((p) => p.length)).toEqual([11, 11])
  })

  it('standing still while the fixes stop does not break the line', () => {
    const t = newLiveTrack()
    walk(t, { north: 0, time: T0 }, 5)
    // Five minutes with no fix (or only jitter), then on from 20 m further.
    expect(addFix(t, { position: at(0, 40), time: T0 + 5 * 60_000 })).toBe('kept')
    expect(t.starts).toEqual([])
  })

  it('a short break in the fixes far away is joined, a long one is not', () => {
    const near = newLiveTrack()
    walk(near, { north: 0, time: T0 }, 2)
    // 50 s without a fix at highway speed: a straight line is close enough.
    expect(addFix(near, { position: at(0, 5 + 1500), time: T0 + 1000 + 50_000 })).toBe('kept')
    expect(near.starts).toEqual([])
    const far = newLiveTrack()
    walk(far, { north: 0, time: T0 }, 2)
    expect(addFix(far, { position: at(0, 5 + GAP_M + 50), time: T0 + 1000 + GAP_MS + 1000 })).toBe('new-segment')
  })
})

describe('no fix is lost', () => {
  /** Ten looks at the phone between locks, five minutes and 400 m apart: one fix each, the rest jitter. */
  function tenLooks(): LiveTrack {
    const t = newLiveTrack()
    for (let i = 0; i < 10; i++) {
      addFix(t, { position: at(i * 400, 0), time: T0 + i * 300_000 })
      addFix(t, { position: at(i * 400, 1), time: T0 + i * 300_000 + 1000 })
    }
    return t
  }

  it('ten one-fix looks are ten points, joined, while recording and at Stop', () => {
    const t = tenLooks()
    expect(t.points).toHaveLength(10)
    // While recording, every look but the latest is already on the line.
    expect(liveLineParts(t.points, t.starts, 0, t.points.length - 1).flat()).toHaveLength(9)
    const saved = finishTrack(t.points)
    expect(saved).toHaveLength(10)
    expect(trackSegmentStarts(saved)).toEqual([])
    expect(Math.abs(trackStats(saved).distanceM - 3600)).toBeLessThan(40)
  })

  it('a lone fix between two real stretches joins the one before it', () => {
    const t = newLiveTrack()
    walk(t, { north: 0, time: T0 }, 10)
    addFix(t, { position: at(500, 45), time: T0 + 5 * 60_000 }) // one look, 500 m on
    walk(t, { east: 1200, north: 45, time: T0 + 10 * 60_000 }, 10)
    expect(t.points).toHaveLength(21)
    expect(t.starts).toEqual([11])
    expect(t.starts).toEqual(trackSegmentStarts(t.points))
    expect(liveStats(t).distanceM).toBeCloseTo(trackStats(t.points).distanceM, 6)
    expect(finishTrack(t.points)).toHaveLength(21)
  })

  it('a fix taken before the last one kept is dropped (a position the phone had kept)', () => {
    const t = newLiveTrack()
    walk(t, { north: 0, time: T0 }, 3)
    expect(addFix(t, { position: at(0, 500), time: T0 + 1000 })).toBe('stale')
    expect(t.points).toHaveLength(3)
  })
})

describe('the phone’s clock', () => {
  it('a fix or two from before the last one kept are dropped; three in a row, each later, mean the clock went back', () => {
    const t = newLiveTrack()
    walk(t, { north: 0, time: T0 }, 5)
    // The clock set back an hour: fixes now read an hour early.
    const back = T0 - 3_600_000
    expect(addFix(t, { position: at(0, 25), time: back })).toBe('stale')
    expect(addFix(t, { position: at(0, 30), time: back + 1000 })).toBe('stale')
    expect(addFix(t, { position: at(0, 35), time: back + 2000 })).toBe('clock-back')
    expect(addFix(t, { position: at(0, 40), time: back + 3000 })).toBe('kept')
    // A new part: nothing drawn or counted across the change.
    expect(t.starts).toEqual([5])
    expect(t.points).toHaveLength(7)
  })

  it('a kept position handed over again and again never counts as the clock going back', () => {
    const t = newLiveTrack()
    walk(t, { north: 0, time: T0 }, 5)
    for (let i = 0; i < 6; i++) expect(addFix(t, { position: at(0, 0), time: T0 - 60_000 })).toBe('stale')
    expect(t.points).toHaveLength(5)
  })

  it('fixes taken before recording started or carried on are not recorded', () => {
    const t = newLiveTrack(T0)
    expect(addFix(t, { position: at(0, 0), time: T0 - 5000 })).toBe('stale')
    expect(addFix(t, { position: at(0, 0), time: T0 + 1000 })).toBe('kept')
  })
})

describe('fixes that cannot be real', () => {
  it('one wild fix 50 km away is dropped and adds nothing', () => {
    const t = newLiveTrack()
    walk(t, { north: 0, time: T0 }, 3)
    expect(addFix(t, { position: at(50_000, 0), time: T0 + 3000 })).toBe('wild')
    walk(t, { north: 15, time: T0 + 4000 }, 3)
    expect(t.points).toHaveLength(6)
    expect(t.starts).toEqual([])
    expect(liveStats(t).distanceM).toBeCloseTo(25, 0)
  })

  it('honest fast travel is kept: a truck at 110 km/h, a helicopter at 250, an airliner at 900', () => {
    for (const kmh of [110, 250, 900]) {
      const t = newLiveTrack()
      const perSecond = kmh / 3.6
      for (let i = 0; i < 30; i++) addFix(t, { position: at(0, i * perSecond), time: T0 + i * 1000 })
      expect(t.points, `${kmh} km/h`).toHaveLength(30)
      expect(liveStats(t).distanceM).toBeCloseTo(29 * perSecond, -1)
    }
    expect(MAX_SPEED_MPS * 3.6).toBeGreaterThan(1200)
  })

  it('a stale first fix from far away does not stop the recording: it carries on from the real ones', () => {
    const t = newLiveTrack()
    // Where the phone was yesterday, 200 km off, handed over first.
    addFix(t, { position: at(0, 200_000), time: T0 })
    const outcomes = walk(t, { north: 0, time: T0 + 1000 }, 6)
    expect(outcomes.slice(0, AGREEING_WILD_FIXES - 1)).toEqual(['wild', 'wild'])
    // The third agrees with the other two: the stale fix is taken back, the track starts here.
    expect(outcomes.slice(AGREEING_WILD_FIXES - 1)).toEqual(['kept', 'kept', 'kept', 'kept'])
    expect(t.points).toHaveLength(4)
    expect(t.starts).toEqual([])
    expect(haversineMeters(t.points[0].position, at(0, 10))).toBeLessThan(0.01)
    expect(liveStats(t).distanceM).toBeCloseTo(15, 0)
    expect(finishTrack(t.points)).toHaveLength(4)
  })

  it('wild fixes that disagree with each other never take over', () => {
    const t = newLiveTrack()
    walk(t, { north: 0, time: T0 }, 3)
    for (let i = 0; i < 10; i++) {
      // Scattered 50 km away in every direction: each far from the last.
      const angle = (i * 2 * Math.PI) / 3
      expect(addFix(t, { position: at(50_000 * Math.cos(angle), 50_000 * Math.sin(angle)), time: T0 + 3000 + i * 1000 })).toBe('wild')
    }
    expect(t.points).toHaveLength(3)
  })

  it('a fix coarser than the limit is dropped; GPS under trees and Wi-Fi positions are kept', () => {
    const t = newLiveTrack()
    expect(addFix(t, { position: at(0, 0), time: T0, accuracy: 800 })).toBe('rough')
    expect(addFix(t, { position: at(0, 0), time: T0, accuracy: MAX_FIX_ACCURACY_M + 1 })).toBe('rough')
    expect(addFix(t, { position: at(0, 0), time: T0, accuracy: 65 })).toBe('kept')
    expect(addFix(t, { position: at(0, 10), time: T0 + 1000, accuracy: null })).toBe('kept')
    expect(addFix(t, { position: at(0, 20), time: T0 + 2000, accuracy: MAX_FIX_ACCURACY_M })).toBe('kept')
    expect(t.points).toHaveLength(3)
  })
})

describe('running totals', () => {
  /** A day's worth of everything: walking, jitter, pauses, gaps, lone fixes, wild and rough fixes, climbs. */
  function messyDay(each?: (t: LiveTrack, i: number) => void): LiveTrack {
    const t = newLiveTrack()
    let seed = 7
    const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647)
    let east = 0
    let north = 0
    let time = T0
    for (let i = 0; i < 3000; i++) {
      const r = rand()
      time += 1000
      if (r < 0.01) breakLive(t)
      else if (r < 0.02) time += 10 * 60_000 // a long break in the fixes
      if (r > 0.98) {
        addFix(t, { position: at(east + 40_000, north), time }) // wild
        continue
      }
      if (r > 0.96) {
        addFix(t, { position: at(east, north), time, accuracy: 900 }) // rough
        continue
      }
      east += (rand() - 0.5) * 12
      north += rand() * 8
      addFix(t, { position: at(east, north), time, altitude: 300 + Math.sin(i / 50) * 40 })
      each?.(t, i)
    }
    return t
  }

  it('match a full measure and the segment starts, every step of the way', () => {
    let checked = 0
    const t = messyDay((t, i) => {
      if (i % 25) return
      checked++
      expect(t.starts, `step ${i}`).toEqual(trackSegmentStarts(t.points))
      const full = trackStats(t.points)
      const live = liveStats(t)
      expect(live.distanceM, `step ${i}`).toBeCloseTo(full.distanceM, 6)
      expect(live.durationMs, `step ${i}`).toBe(full.durationMs)
      // A lone fix is never left beside a gap in the fixes (it is joined across it); only
      // between the person's own Pauses (kept, of no length, at Stop).
      const parts = splitSegments(t.points, t.starts)
      parts.slice(0, -1).forEach((part, k) => {
        if (part.length > 1) return
        const before = k > 0 ? parts[k - 1][parts[k - 1].length - 1] : null
        expect(before?.gapAfter, `step ${i}, part ${k}`).toBeFalsy()
        expect(part[0].gapAfter, `step ${i}, part ${k}`).toBeFalsy()
      })
    })
    expect(checked).toBeGreaterThan(100)
    expect(t.points.length).toBeGreaterThan(2000)
    expect(t.starts.length).toBeGreaterThan(10)
    expect(t.starts).toEqual(trackSegmentStarts(t.points))
    const full = trackStats(t.points)
    const live = liveStats(t)
    expect(live.distanceM).toBeCloseTo(full.distanceM, 6)
    expect(live.durationMs).toBe(full.durationMs)
    expect(live.elevGainM).toBeCloseTo(full.elevGainM!, 6)
    expect(live.avgSpeedKmh).toBeCloseTo(full.avgSpeedKmh, 6)
    // Rebuilt from its points (a restart, a stop), it measures the same.
    const again = liveFromPoints(t.points)
    expect(again.starts).toEqual(t.starts)
    expect(liveStats(again).distanceM).toBeCloseTo(live.distanceM, 6)
  })

  it('the same as appending one at a time the old way, where nothing is dropped', () => {
    const t = newLiveTrack()
    let old: TrackPoint[] = []
    for (let i = 0; i < 200; i++) {
      const p = at((i % 7) * 2, i * 4)
      addFix(t, { position: p, time: T0 + i * 1000, altitude: i })
      old = appendFix(old, p, T0 + i * 1000, i)
    }
    expect(t.points).toEqual(old)
  })

  it('the map gets the line in two parts that together are the whole track', () => {
    const t = messyDay()
    const n = t.points.length
    const end = liveSettledEnd(n)
    expect(end % LIVE_CHUNK).toBe(0)
    expect(n - 1 - end).toBeLessThan(LIVE_CHUNK)
    const settled = liveLineParts(t.points, t.starts, 0, end)
    const tail = liveLineParts(t.points, t.starts, end, n - 1)
    const whole = splitSegments(t.points.map((p) => p.position), t.starts).filter((s) => s.length >= 2)
    // Every leg of the whole track is drawn once, and nothing else.
    const legs = (parts: Position[][]) => parts.flatMap((p) => p.slice(1).map((q, i) => `${p[i]}>${q}`))
    expect([...legs(settled), ...legs(tail)].sort()).toEqual(legs(whole).sort())
  })
})

describe('cost per fix', () => {
  /** A track of `n` fixes, one a second, walking. */
  function trackOf(n: number): LiveTrack {
    const t = newLiveTrack()
    for (let i = 0; i < n; i++) addFix(t, { position: at((i % 50) * 1.5, i * 1.2), time: T0 + i * 1000, altitude: 300 })
    return t
  }

  /**
   * What one fix costs while recording, in ms: adding it, the totals on
   * screen, the part of the line sent to the map, and the share of the
   * journal write (every 5 fixes, the pages from the first not yet stored).
   */
  function perFix(t: LiveTrack, fixes = 2000): number {
    const n0 = t.points.length
    let stored = n0
    const started = performance.now()
    for (let i = 0; i < fixes; i++) {
      const k = n0 + i
      addFix(t, { position: at((k % 50) * 1.5, k * 1.2), time: T0 + k * 1000, altitude: 300 })
      liveStats(t)
      const n = t.points.length
      liveLineParts(t.points, t.starts, liveSettledEnd(n), n - 1)
      if (i % 5 === 4) {
        journalRecords({ phase: 'recording', points: t.points, starts: t.starts, recordedMs: 0, startedAt: T0 }, stored, 0)
        stored = n
      }
    }
    return (performance.now() - started) / fixes
  }

  /** The old way, for the record: copy the list and measure all of it again. */
  function oldPerFix(n: number, fixes = 50): number {
    let pts: TrackPoint[] = []
    for (let i = 0; i < n; i++) pts.push({ position: at((i % 50) * 1.5, i * 1.2), time: T0 + i * 1000, altitude: 300 })
    const started = performance.now()
    for (let i = 0; i < fixes; i++) {
      const k = n + i
      pts = appendFix(pts, at((k % 50) * 1.5, k * 1.2), T0 + k * 1000, 300)
      trackStats(pts)
    }
    return (performance.now() - started) / fixes
  }

  it('is the same for a short track and an eight-hour one', () => {
    const SHORT = 60 // a minute
    const EIGHT_HOURS = 8 * 3600
    // Warm up, then take the best of three of each so a busy machine doesn't decide.
    perFix(trackOf(SHORT), 500)
    const best = (f: () => number) => Math.min(f(), f(), f())
    const short = best(() => perFix(trackOf(SHORT)))
    const long = best(() => perFix(trackOf(EIGHT_HOURS)))
    const oldShort = oldPerFix(SHORT)
    const oldLong = oldPerFix(EIGHT_HOURS)
    console.log(
      `per fix — now: ${short.toFixed(4)} ms at 1 min, ${long.toFixed(4)} ms at 8 h; ` +
        `before: ${oldShort.toFixed(4)} ms at 1 min, ${oldLong.toFixed(3)} ms at 8 h`,
    )
    // Flat: an eight-hour track costs no more per fix than a short one, within
    // timing noise. The old way grew with the track, hundreds of times over.
    expect(long).toBeLessThan(Math.max(short * 3, 0.05))
    expect(oldLong).toBeGreaterThan(long * 10)
  })
})
