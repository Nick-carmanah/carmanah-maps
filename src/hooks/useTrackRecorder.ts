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
import { afterTakeOver, createJournal, loadJournal, type FlushResult, type Journal } from '../lib/track-journal'
import type { UserFeature } from '../lib/features'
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
  const [recovered, setRecoveredState] = useState(false)
  const recoveredRef = useRef(false)
  const setRecovered = useCallback((value: boolean) => {
    recoveredRef.current = value
    setRecoveredState(value)
  }, [])
  /** The last write of the journal worked. */
  const [journalOk, setJournalOk] = useState(true)
  const journalOkRef = useRef(true)
  const [discardArmed, setDiscardArmedState] = useState(false)
  const discardArmedRef = useRef(false)
  const setDiscardArmed = useCallback((armed: boolean) => {
    discardArmedRef.current = armed
    setDiscardArmedState(armed)
  }, [])
  /**
   * Has a track to offer back been looked for: until then, or after the look
   * failed, a tap on Track first looks (again), so one is never written over.
   */
  const lookRef = useRef<'looking' | 'done' | 'failed'>('looking')
  const startWaitingRef = useRef(false)
  /** A save or discard didn't happen, and why was said here (App doesn't say it again). */
  const explainedRef = useRef(false)
  // Re-render every second while recording so the duration display ticks.
  const [, setTick] = useState(0)

  const [journal] = useState<Journal>(() =>
    createJournal(
      () => ({
        phase: phaseRef.current === 'idle' ? 'paused' : phaseRef.current,
        points: liveRef.current.points,
        starts: liveRef.current.starts,
        recordedMs: recordingMs(clockRef.current, Date.now()),
        startedAt: startedAtRef.current,
      }),
      undefined,
      undefined,
      // Carried on with a track another window had stored more of: that is kept,
      // and what was recorded here since follows it.
      (points, upTo) => {
        liveRef.current = afterTakeOver(points, liveRef.current, upTo)
        setVersion((v) => v + 1)
      },
    ),
  )

  /** Stop and forget the track in this page only: what is stored is someone else's now, or gone. */
  const forgetHere = useCallback(() => {
    journal.drop()
    liveRef.current = newLiveTrack()
    clockRef.current = CLOCK_STOPPED
    awayRef.current = null
    roughRef.current = null
    setRecovered(false)
    setDiscardArmed(false)
    setPhase('idle')
    changed()
    journalOkRef.current = true
    setJournalOk(true)
  }, [journal, changed, setPhase, setDiscardArmed])

  /** The adopted track grew in another window since it was read here: show it as it is stored now. */
  const refresh = useCallback(
    async (again: string) => {
      const fresh = await journal.reread()
      if (!fresh?.points.length) {
        forgetHere()
        return
      }
      const stopped = phaseRef.current === 'review'
      const live = liveFromPoints(stopped ? finishTrack(fresh.points) : fresh.points)
      if (!stopped) breakLive(live)
      liveRef.current = live
      clockRef.current = { before: fresh.header.recordedMs, since: 0 }
      journal.adopt(fresh)
      setDiscardArmed(false)
      changed()
      explainedRef.current = true
      notifyRef.current(`This track was still being recorded in another window. It is up to date here now: tap ${again} again.`, true)
    },
    [journal, forgetHere, changed, setDiscardArmed],
  )

  /** Throw the track away, here and where it is stored. */
  const discardTrack = useCallback(() => {
    if (!recoveredRef.current) {
      // This page's own: gone here at once; the stored copy is removed (or marked) behind it.
      void journal.discard()
      forgetHere()
      return
    }
    // Brought back at start: removed only if no other window wrote to it since.
    void journal.discard().then((result) => {
      if (result === 'changed') void refresh('Discard')
      else forgetHere()
    })
  }, [journal, forgetHere, refresh])

  const flush = useCallback(() => {
    void journal.flush().then((result: FlushResult) => {
      if (result === 'lost') {
        // Saved, discarded or carried on in another window (or this page came
        // back from the back/forward cache after that): it is not ours to write.
        if (phaseRef.current === 'idle') return
        forgetHere()
        notifyRef.current('This track was saved, discarded or carried on in another Maps window, so it has stopped here.', true)
        return
      }
      const ok = result === 'ok'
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
  }, [journal, forgetHere])

  const startNow = useCallback(() => {
    const now = Date.now()
    // Fixes taken before now (a position the phone had kept) belong to no recording.
    liveRef.current = newLiveTrack(now)
    clockRef.current = clockStarted(CLOCK_STOPPED, now)
    startedAtRef.current = now
    awayRef.current = null
    roughRef.current = null
    setRecovered(false)
    setDiscardArmed(false)
    setPhase('recording')
    changed()
    // A new recording of its own: nothing stored is cleared to make room.
    journal.begin()
    flush()
  }, [journal, flush, changed, setPhase, setDiscardArmed])

  /**
   * Look for a track that wasn't saved or discarded: it comes back, paused.
   * Resolves whether there was one, none, or the look failed.
   */
  const lookForTrack = useCallback(async (): Promise<'found' | 'none' | 'failed'> => {
    let restored
    try {
      restored = await loadJournal()
    } catch {
      return 'failed'
    }
    if (!restored?.points.length || phaseRef.current !== 'idle') return 'none'
    const { header, points } = restored
    liveRef.current = liveFromPoints(points)
    const stopped = header.phase === 'review'
    // Carrying on starts a new segment: nothing was recorded while Maps was closed.
    if (!stopped) breakLive(liveRef.current)
    clockRef.current = { before: header.recordedMs, since: 0 }
    startedAtRef.current = header.startedAt || header.savedAt
    // Written only once the person carries on here: it may still be
    // recording in another window (lib/track-journal.ts).
    journal.adopt(restored)
    setPhase(stopped ? 'review' : 'paused')
    setRecovered(true)
    changed()
    notifyRef.current("A track you were recording wasn't finished. Carry on, save it or discard it.")
    return 'found'
  }, [journal, changed, setPhase])

  /** Start once it is known no track waits to be offered: looking again first if the last look failed. */
  const startAfterLook = useCallback(
    (found: 'found' | 'none' | 'failed', again: boolean) => {
      lookRef.current = found === 'failed' ? 'failed' : 'done'
      if (found === 'found') return
      if (found === 'failed' && again) {
        lookRef.current = 'looking'
        void lookForTrack().then((second) => startAfterLook(second, false))
        return
      }
      // None, or it still can't be read: record anyway (a new recording has its own records).
      startNow()
    },
    [lookForTrack, startNow],
  )

  // At start: look for one.
  useEffect(() => {
    let current = true
    void lookForTrack().then((found) => {
      if (!current) return
      lookRef.current = found === 'failed' ? 'failed' : 'done'
      if (!startWaitingRef.current) return
      // Track was tapped while looking: start now, looking again first if the look failed.
      startWaitingRef.current = false
      startAfterLook(found, true)
    })
    return () => {
      current = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** One fix from the GPS. `fix.time` is when it was taken, on the phone's clock. */
  const take = useCallback(
    (fix: RecordedFix) => {
      if (phaseRef.current !== 'recording') return
      const before = liveRef.current.points.length
      const outcome = addFix(liveRef.current, fix)
      if (outcome === 'clock-back') {
        notifyRef.current("The phone's clock went back. The track carries on in a new part.")
      }
      if (outcome === 'kept' || outcome === 'new-segment' || outcome === 'clock-back') {
        roughRef.current = null
        // A wrong first fix was taken back: the stored points change, not just grow.
        if (liveRef.current.points.length <= before) journal.changed(before - 1)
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
      // When it was taken: how late it arrived is judged from the fixes
      // themselves (lib/position.ts lateOnArrival), never the GPS's clock.
      (fix, lateMs = 0) =>
        take({ position: [fix.lng, fix.lat], time: Date.now() - lateMs, altitude: fix.altitude, accuracy: fix.accuracy }),
      (message) => {
        notifyRef.current(`GPS: ${message}`, true)
        // Refused before the first point: don't pretend to be recording.
        if (positionDenied() && !liveRef.current.points.length) discardTrack()
      },
    )
  }, [phase, take, discardTrack])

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
    /** Back on screen, or back from the back/forward cache: still this page's to write? */
    const check = () => {
      if (phaseRef.current === 'idle') return
      journal.touch()
      flush()
    }
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) check()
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
      check()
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
    window.addEventListener('pageshow', onShow)
    document.addEventListener('freeze', save)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', save)
      window.removeEventListener('pageshow', onShow)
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
    if (lookRef.current === 'looking') {
      startWaitingRef.current = true
      return
    }
    // The look at start failed: look again first, so an unfinished track is offered, not passed over.
    if (lookRef.current === 'failed') startAfterLook('failed', true)
    else startNow()
  }, [startNow, startAfterLook])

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

  /** Carry on: after a pause, or with a track brought back at start (this page takes it over). */
  const resume = useCallback(() => {
    if (phaseRef.current !== 'paused') return
    const now = Date.now()
    clockRef.current = clockStarted(clockRef.current, now)
    // A position the phone kept from before now is not taken as new.
    liveRef.current.since = now
    journal.claim()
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
    // No fix is lost here: a lone one joins a line (lib/track.ts finishTrack).
    const before = liveRef.current.points.length
    const kept = finishTrack(liveRef.current.points)
    if (kept.length < 2) {
      // One fix or none: there is no line to save.
      notifyRef.current('Track too short to save', true)
      discardTrack()
      return false
    }
    liveRef.current = liveFromPoints(kept)
    setDiscardArmed(false)
    setPhase('review')
    changed()
    // A lone fix joined changes only the breaks (in the header); were points
    // ever added or taken away, every page is written again.
    if (kept.length !== before) journal.changed(0)
    else journal.touch()
    flush()
    return true
  }, [journal, flush, changed, discardTrack, setPhase, setDiscardArmed])

  /** The track to save: stopped first if it is running. Null if there is none to save. */
  const finish = useCallback((): TrackPoint[] | null => {
    if (!stop()) return null
    return liveRef.current.points
  }, [stop])

  /**
   * Save the stopped track as `feature`: the feature is stored and the
   * recording removed in one transaction, so it is never offered again once
   * saved, and stays (here and stored) if the save fails. Rejects then.
   */
  const save = useCallback(
    async (feature: UserFeature) => {
      const result = await journal.saveWith(feature)
      if (result === 'ok') {
        forgetHere()
        return
      }
      if (result === 'changed') await refresh('Save track')
      else {
        forgetHere()
        explainedRef.current = true
        notifyRef.current('This track was already saved, discarded or carried on in another Maps window.', true)
      }
      // Not saved here: createFeature shows nothing for it.
      throw new Error('not saved here')
    },
    [journal, forgetHere, refresh],
  )

  /** Whether the last save that didn't happen was explained already (and forget it). */
  const saveExplained = useCallback(() => {
    const was = explainedRef.current
    explainedRef.current = false
    return was
  }, [])

  /** Discard takes two taps: the first asks, the second (within DISCARD_ARM_MS) throws the track away. */
  const askDiscard = useCallback(() => {
    if (phaseRef.current === 'idle') return
    if (discardArmedRef.current) discardTrack()
    else setDiscardArmed(true)
  }, [discardTrack, setDiscardArmed])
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
    save,
    saveExplained,
  }
}
