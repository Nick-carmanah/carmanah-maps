import { useCallback, useEffect, useRef, useState } from 'react'
import { positionDenied, subscribeFix } from '../lib/position'
import {
  addFix,
  breakLive,
  CLOCK_STOPPED,
  clockPaused,
  clockStarted,
  finishTrack,
  liveFromPoints,
  liveStats,
  newLiveTrack,
  recordingMs,
  type LiveTrack,
  type RecordedFix,
  type TrackPoint,
} from '../lib/track'
import { createJournal, loadJournal, type Journal } from '../lib/track-journal'
import { formatDistance } from '../lib/units'
import { useScreenAwake } from './useScreenAwake'

// The maths lives in lib/track.ts; re-exported for existing imports.
export { formatDuration, trackSegmentStarts, trackStats } from '../lib/track'
export type { TrackPoint, TrackStats } from '../lib/track'

export type TrackPhase = 'idle' | 'recording' | 'paused' | 'review'

/** While recording, the track is written to the phone this often (and whenever Maps leaves the screen). */
export const JOURNAL_EVERY_MS = 5000
/** How long Discard waits for its second tap. */
export const DISCARD_ARM_MS = 4000
/** Every fix too rough to record for this long: say so. */
export const ROUGH_NOTICE_MS = 15_000
/** Off the screen this long with nothing recorded: say so on coming back. */
export const AWAY_NOTICE_MS = 60_000

/** "12 min", "1 h 5 min". */
function awayFor(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000))
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h${min % 60 ? ` ${min % 60} min` : ''}`
}

/**
 * GPS track recording with pause/resume.
 *
 * - A pause stops listening to GPS and leaves a gap: the fix after resuming
 *   starts a new segment instead of joining the last one with a straight
 *   line. So does a break in the fixes, and fixes that can't be real are
 *   dropped (lib/track.ts addFix).
 * - Adding a fix costs the same at any length: it is appended in place and
 *   the totals are kept as it goes. `version` changes with every change, so
 *   what draws the track knows to look again.
 * - The track is written to the person's own database as it records
 *   (lib/track-journal.ts), and offered back at the next start if it wasn't
 *   saved or discarded: it comes back paused, with `recovered` set.
 * - The screen is kept on while recording, asked again each time Maps comes
 *   back on screen (useScreenAwake). Nothing is recorded while the phone is
 *   locked or Maps is in the background: the clock stops too, and coming
 *   back after a while says how long nothing was recorded.
 */
export function useTrackRecorder(onNotify: (message: string, isError?: boolean) => void) {
  const [phase, setPhaseState] = useState<TrackPhase>('idle')
  const phaseRef = useRef(phase)
  const setPhase = useCallback((next: TrackPhase) => {
    phaseRef.current = next
    setPhaseState(next)
  }, [])
  const [version, setVersion] = useState(0)
  const changed = useCallback(() => setVersion((v) => v + 1), [])
  const notifyRef = useRef(onNotify)
  notifyRef.current = onNotify
  const liveRef = useRef<LiveTrack>(newLiveTrack())
  /** How long it has been recording, pauses and time off the screen left out (lib/track.ts). */
  const clockRef = useRef(CLOCK_STOPPED)
  const startedAtRef = useRef(0)
  /** Off the screen while recording: since when, and how many points it had then. */
  const awayRef = useRef<{ at: number; count: number } | null>(null)
  /** Since when every fix has been too rough to record, and whether that was said. */
  const roughRef = useRef<{ since: number; told: boolean } | null>(null)
  /** Brought back from the journal at start, and not carried on yet. */
  const [recovered, setRecovered] = useState(false)
  /** The last write of the journal worked. */
  const [journalOk, setJournalOk] = useState(true)
  const journalOkRef = useRef(true)
  const [discardArmed, setDiscardArmedState] = useState(false)
  const discardArmedRef = useRef(false)
  const setDiscardArmed = useCallback((armed: boolean) => {
    discardArmedRef.current = armed
    setDiscardArmedState(armed)
  }, [])
  /** The journal has been looked at; until then a new track would write over one to offer back. */
  const checkedRef = useRef(false)
  const startWaitingRef = useRef(false)
  // Re-render every second while recording so the duration display ticks.
  const [, setTick] = useState(0)

  const [journal] = useState<Journal>(() =>
    createJournal(() => ({
      phase: phaseRef.current === 'idle' ? 'paused' : phaseRef.current,
      points: liveRef.current.points,
      starts: liveRef.current.starts,
      recordedMs: recordingMs(clockRef.current, Date.now()),
      startedAt: startedAtRef.current,
    })),
  )

  const flush = useCallback(() => {
    void journal.flush().then((ok) => {
      if (ok === journalOkRef.current) return
      journalOkRef.current = ok
      setJournalOk(ok)
      // The banner says it in every state. Said out loud too while recording;
      // stopped, a save under way says what matters more (App.tsx).
      if (!ok && phaseRef.current === 'recording') {
        notifyRef.current(
          "Couldn't store the track on the phone as it records. It is still recording, but closing Maps now may lose some of it. The phone may be out of space.",
          true,
        )
      }
    })
  }, [journal])

  const reset = useCallback(() => {
    liveRef.current = newLiveTrack()
    clockRef.current = CLOCK_STOPPED
    awayRef.current = null
    roughRef.current = null
    setRecovered(false)
    setDiscardArmed(false)
    setPhase('idle')
    changed()
    void journal.clear().catch(() => {})
    journalOkRef.current = true
    setJournalOk(true)
  }, [journal, changed, setPhase, setDiscardArmed])

  const startNow = useCallback(() => {
    const now = Date.now()
    liveRef.current = newLiveTrack()
    clockRef.current = clockStarted(CLOCK_STOPPED, now)
    startedAtRef.current = now
    awayRef.current = null
    roughRef.current = null
    setRecovered(false)
    setDiscardArmed(false)
    setPhase('recording')
    changed()
    void journal.clear().catch(() => {})
    journal.changed(0)
    flush()
  }, [journal, flush, changed, setPhase, setDiscardArmed])

  // At start: a track that wasn't saved or discarded comes back, paused.
  useEffect(() => {
    let current = true
    const done = () => {
      checkedRef.current = true
      if (startWaitingRef.current) {
        startWaitingRef.current = false
        startNow()
      }
    }
    loadJournal().then(
      (restored) => {
        if (!current) return
        if (!restored || !restored.points.length || phaseRef.current !== 'idle') {
          if (restored && !restored.points.length) void journal.clear().catch(() => {})
          return done()
        }
        checkedRef.current = true
        startWaitingRef.current = false
        const { header, points } = restored
        liveRef.current = liveFromPoints(points)
        const stopped = header.phase === 'review'
        // Carrying on starts a new segment: nothing was recorded while Maps was closed.
        if (!stopped) breakLive(liveRef.current)
        clockRef.current = { before: header.recordedMs, since: 0 }
        startedAtRef.current = header.startedAt || header.savedAt
        journal.stored(restored.stored, points.length)
        setPhase(stopped ? 'review' : 'paused')
        setRecovered(true)
        changed()
        notifyRef.current("A track you were recording wasn't finished. Carry on, save it or discard it.")
        // It was recording when written: it is paused now.
        journal.touch()
        flush()
      },
      () => {
        // Couldn't read it (My Data says why); recording still works.
        if (current) done()
      },
    )
    return () => {
      current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** One fix from the GPS. */
  const take = useCallback(
    (fix: RecordedFix) => {
      if (phaseRef.current !== 'recording') return
      const outcome = addFix(liveRef.current, fix)
      if (outcome === 'kept' || outcome === 'new-segment') {
        roughRef.current = null
        journal.touch()
        changed()
      } else if (outcome === 'rough') {
        const now = Date.now()
        const rough = (roughRef.current ??= { since: now, told: false })
        if (!rough.told && now - rough.since >= ROUGH_NOTICE_MS) {
          rough.told = true
          notifyRef.current(
            `GPS is too rough to record here (±${formatDistance(fix.accuracy ?? 0)}). The track carries on once it is better: step into the open if you can.`,
            true,
          )
        }
      }
    },
    [journal, changed],
  )

  // Listen to the GPS while recording.
  useEffect(() => {
    if (phase !== 'recording') return
    return subscribeFix(
      (fix) => take({ position: [fix.lng, fix.lat], time: Date.now(), altitude: fix.altitude, accuracy: fix.accuracy }),
      (message) => {
        notifyRef.current(`GPS: ${message}`, true)
        // Refused before the first point: don't pretend to be recording.
        if (positionDenied() && !liveRef.current.points.length) reset()
      },
    )
  }, [phase, take, reset])

  // Keep the screen on while recording, asked again after every lock and unlock.
  useScreenAwake(phase === 'recording')

  useEffect(() => {
    if (phase !== 'recording') return
    const tick = setInterval(() => setTick((t) => t + 1), 1000)
    // The clock moves even when the phone doesn't: write it down too.
    const write = setInterval(() => {
      journal.touch()
      flush()
    }, JOURNAL_EVERY_MS)
    return () => {
      clearInterval(tick)
      clearInterval(write)
    }
  }, [phase, journal, flush])

  // Paused or stopped with a write the phone refused: try again every few
  // seconds, so the banner's warning goes as soon as there is room.
  useEffect(() => {
    if (journalOk || phase === 'idle' || phase === 'recording') return
    const retry = setInterval(flush, JOURNAL_EVERY_MS)
    return () => clearInterval(retry)
  }, [journalOk, phase, flush])

  // Write it down whenever Maps may be about to stop: hidden, frozen, closing.
  // The database write may not finish before the page goes, so what it
  // hasn't got yet is also kept at once (lib/track-journal.ts, keepTail).
  // While off the screen nothing is recorded, so the clock stops too.
  useEffect(() => {
    const save = () => {
      if (phaseRef.current === 'idle') return
      journal.touch()
      journal.keepTail()
      flush()
    }
    const onVisibility = () => {
      const now = Date.now()
      if (document.visibilityState === 'hidden') {
        if (phaseRef.current === 'recording' && !awayRef.current) {
          clockRef.current = clockPaused(clockRef.current, now)
          awayRef.current = { at: now, count: liveRef.current.points.length }
        }
        save()
        return
      }
      const away = awayRef.current
      awayRef.current = null
      if (!away || phaseRef.current !== 'recording') return
      clockRef.current = clockStarted(clockRef.current, now)
      if (now - away.at >= AWAY_NOTICE_MS && liveRef.current.points.length === away.count) {
        notifyRef.current(`Nothing was recorded for ${awayFor(now - away.at)} while Maps was off the screen. Recording again now.`)
      }
      changed()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', save)
    document.addEventListener('freeze', save)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', save)
      document.removeEventListener('freeze', save)
      save()
    }
  }, [journal, flush, changed])

  // Dev-only: feed synthetic GPS fixes from the console for desktop testing.
  // (window.__posFeed in lib/position.ts drives this and every other GPS tool.)
  useEffect(() => {
    if (!import.meta.env.DEV) return
    ;(window as unknown as Record<string, unknown>).__trackFeed = (
      lng: number,
      lat: number,
      altitude: number | null = null,
    ) => take({ position: [lng, lat], time: Date.now(), altitude })
    return () => {
      delete (window as unknown as Record<string, unknown>).__trackFeed
    }
  }, [take])

  const start = useCallback(() => {
    if (phaseRef.current !== 'idle') return
    // A track to offer back is still being looked for: start once it is known there is none.
    if (!checkedRef.current) {
      startWaitingRef.current = true
      return
    }
    startNow()
  }, [startNow])

  const pause = useCallback(() => {
    if (phaseRef.current !== 'recording') return
    clockRef.current = clockPaused(clockRef.current, Date.now())
    awayRef.current = null
    breakLive(liveRef.current)
    setPhase('paused')
    changed()
    journal.touch()
    flush()
  }, [journal, flush, changed, setPhase])

  /** Carry on: after a pause, or with a track brought back at start. */
  const resume = useCallback(() => {
    if (phaseRef.current !== 'paused') return
    clockRef.current = clockStarted(clockRef.current, Date.now())
    setRecovered(false)
    setDiscardArmed(false)
    setPhase('recording')
    changed()
    journal.touch()
    flush()
  }, [journal, flush, changed, setPhase, setDiscardArmed])

  /** Stop recording: the track waits to be saved or discarded. False if it was too short to keep. */
  const stop = useCallback((): boolean => {
    if (phaseRef.current !== 'recording' && phaseRef.current !== 'paused') return phaseRef.current === 'review'
    clockRef.current = clockPaused(clockRef.current, Date.now())
    awayRef.current = null
    const kept = finishTrack(liveRef.current.points)
    if (kept.length < 2) {
      notifyRef.current('Track too short to save', true)
      reset()
      return false
    }
    liveRef.current = liveFromPoints(kept)
    setDiscardArmed(false)
    setPhase('review')
    changed()
    // Segments of a single fix went: the stored points change, not just grow.
    journal.changed(0)
    flush()
    return true
  }, [journal, flush, changed, reset, setPhase, setDiscardArmed])

  /** The track to save: stopped first if it is running. Null if there is none to save. */
  const finish = useCallback((): TrackPoint[] | null => {
    if (!stop()) return null
    return liveRef.current.points
  }, [stop])

  /** Discard takes two taps: the first asks, the second (within DISCARD_ARM_MS) throws the track away. */
  const askDiscard = useCallback(() => {
    if (phaseRef.current === 'idle') return
    if (discardArmedRef.current) reset()
    else setDiscardArmed(true)
  }, [reset, setDiscardArmed])
  useEffect(() => {
    if (!discardArmed) return
    const t = setTimeout(() => setDiscardArmed(false), DISCARD_ARM_MS)
    return () => clearTimeout(t)
  }, [discardArmed, setDiscardArmed])

  const live = liveRef.current
  // Refused before the first point puts the phase back to idle without a stop.
  const recordedMs = phase === 'idle' ? 0 : recordingMs(clockRef.current, Date.now())
  return {
    phase,
    /** Changes whenever the track does. `points` and `starts` are changed in place. */
    version,
    points: live.points,
    /** The first point of each later segment. */
    starts: live.starts,
    stats: liveStats(live),
    recordedMs,
    /** When it was started (ms since 1970); 0 with no track. */
    startedAt: phase === 'idle' ? 0 : startedAtRef.current,
    recovered,
    journalOk,
    discardArmed,
    start,
    pause,
    resume,
    stop,
    finish,
    askDiscard,
    /** Saved: forget the track and its stored copy. */
    clear: reset,
  }
}
