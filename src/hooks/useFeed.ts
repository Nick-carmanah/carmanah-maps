import { useCallback, useEffect, useRef, useState } from 'react'
import { FEEDS_URL, newerCopy, phoneFetcher, readFeed, refreshFeed, type RefreshDeps, type RefreshResult } from '../lib/feeds/client'
import type { FeedSource } from '../lib/feeds/source'
import type { StoredCopy } from '../lib/feeds/store'

/**
 * A daily feed, kept current by itself (docs/daily-fire-data.md §1) while
 * it is `wanted`, with nobody tapping refresh:
 *
 *  - when the page starts, when it comes back to the front, and when the
 *    phone gets signal back: if the copy is older than START_STALE_MS;
 *  - while the page stays open and in front: every hour with the bucket
 *    (an unchanged hour costs ~1 kB), every three hours straight from the
 *    publisher (each check downloads all of BC's fires: ~50 kB gzipped
 *    today, up to ~4 MB in a season like 2023). BC Wildfire Service changes
 *    a fire's status and size through the day and its perimeters mostly
 *    once a day, after the night's flights, so a crew sees a change within
 *    an hour or two either way.
 *
 * A refresh that fails is tried again at the next of those, not in a loop.
 * The copy on the phone stays and is shown with its age.
 */

export const START_STALE_MS = 15 * 60_000
const TICK_MS = 60_000

export function refreshEvery(base: string): number {
  return base ? 60 * 60_000 : 3 * 3600_000
}

export type RefreshWhy = 'start' | 'manual' | 'auto'

export interface FeedState<D> {
  /** The copy on the phone (null until read, or if there is none). */
  copy: StoredCopy<D> | null
  /** The phone's copy has been read (even if there was none). */
  loaded: boolean
  refreshing: boolean
  /** Why the last refresh couldn't update; null after one that did. */
  problem: unknown
  /**
   * Will it refresh by itself? False for a job-only source with no bucket
   * (not set up), or one that may only ask our own copy by itself
   * (`direct: false`) when there is none: nothing is fetched by itself, and
   * there's no problem to report.
   */
  available: boolean
  /** The copy shown couldn't be saved on the phone (full, private browsing): it lasts this session only. */
  notSaved: boolean
  /** Changes when earlier days arrive (they come after the copy). */
  daysVersion: number
  refresh: (why?: RefreshWhy) => Promise<RefreshResult<D> | null>
}

export interface FeedOptions<D> {
  /** Refresh by itself only while true. */
  wanted: boolean
  /**
   * May the automatic refreshes ask the publisher itself when our copy (the
   * bucket or the site) can't answer, or there is none? Default true. A
   * refresh asked for (↻) always may.
   */
  direct?: boolean
  /** A copy an older version of the app kept elsewhere, moved into the feed's store once when there is none yet. */
  legacy?: () => Promise<StoredCopy<D> | null>
  /**
   * Read the copy on the phone only once this is true (default true): for a
   * big copy shown only while its layer is on (heat detections), so a phone
   * with the layer off doesn't read it at every start. Read once, it stays.
   * Nothing refreshes by itself until it has been read.
   */
  read?: boolean
  onResult?: (result: RefreshResult<D>, why: RefreshWhy) => void
  deps?: RefreshDeps
}

export function useFeed<D>(source: FeedSource<D, unknown>, opts: FeedOptions<D>): FeedState<D> {
  const [copy, setCopy] = useState<StoredCopy<D> | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [problem, setProblem] = useState<unknown>(null)
  const [notSaved, setNotSaved] = useState(false)
  const [daysVersion, setDaysVersion] = useState(0)
  const copyRef = useRef(copy)
  copyRef.current = copy
  const lastAttempt = useRef(-Infinity)
  /** The last refresh couldn't reach anything it was allowed to ask. */
  const lastFailed = useRef(false)
  const optsRef = useRef(opts)
  optsRef.current = opts

  // The copy on the phone, offline or not: once it may be read.
  const read = opts.read !== false
  useEffect(() => {
    if (!read || loaded) return
    let live = true
    void (async () => {
      let c = await readFeed(source)
      if (!c && optsRef.current.legacy) c = await optsRef.current.legacy().catch(() => null)
      if (!live) return
      setCopy((now) => now ?? c)
      setLoaded(true)
    })()
    return () => {
      live = false
    }
  }, [source, read, loaded])

  const refresh = useCallback(
    async (why: RefreshWhy = 'manual') => {
      lastAttempt.current = Date.now()
      setRefreshing(true)
      try {
        // Asked for: the publisher may be asked too. By itself: only if allowed.
        const direct = why === 'manual' || optsRef.current.direct !== false
        // The copy on screen goes with it: one the phone couldn't save may be newer than the saved one.
        const r = await refreshFeed(source, { ...optsRef.current.deps, direct, current: copyRef.current as StoredCopy<unknown> | null })
        lastFailed.current = r.status === 'kept' || r.status === 'not-set-up'
        if (r.status === 'updated' || r.status === 'current') {
          // A refresh that worked: its copy, with its latest check, is the one to show.
          setCopy(r.copy)
        } else if (r.copy) {
          // One that failed hands back the saved copy: never put that over newer fires on screen.
          setCopy((cur) => newerCopy(cur, r.copy))
        }
        if (r.status === 'updated' || r.status === 'current') setNotSaved(!!r.notSaved)
        void r.earlierDays.then((days) => {
          if (days.length) setDaysVersion((v) => v + 1)
        })
        // Not set up (a job-only source with no bucket) is a state, not a problem.
        setProblem(r.status === 'kept' ? (r.problem ?? null) : null)
        optsRef.current.onResult?.(r, why)
        return r
      } catch (err) {
        // The phone's own store refused (full): nothing was changed.
        setProblem(err)
        return null
      } finally {
        setRefreshing(false)
      }
    },
    [source],
  )

  const base = opts.deps?.base ?? FEEDS_URL
  const available = !!base || (opts.direct !== false && !!phoneFetcher(source as FeedSource<unknown, unknown>))
  const maybe = useCallback(
    (olderThan: number, why: RefreshWhy) => {
      if (!optsRef.current.wanted || !available) return
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return
      // A copy dated ahead of this phone's clock (one that is slow) is of unknown age, not fresh for a day:
      // it is refreshed, and the copy that comes back is dated by this phone's clock (client.ts).
      const checked = copyRef.current?.checkedAt ?? -Infinity
      const since = Math.max(checked > Date.now() + 10 * 60_000 ? -Infinity : checked, lastAttempt.current)
      // Within half a tick counts, so "every hour" is on the hour, not every 61 minutes.
      if (Date.now() - since >= olderThan - TICK_MS / 2) void refresh(why)
    },
    [refresh, available],
  )

  // At start, and whenever it becomes wanted (Live fires switched on).
  useEffect(() => {
    if (loaded && opts.wanted) maybe(START_STALE_MS, 'start')
  }, [loaded, opts.wanted, maybe])

  // Allowed to ask the publisher again (Live fires switched on, when a saved fire map already kept it
  // wanted): if the last refresh couldn't reach our copy, or the copy is old, ask now.
  const direct = opts.direct !== false
  const wasDirect = useRef(direct)
  useEffect(() => {
    const was = wasDirect.current
    wasDirect.current = direct
    if (!loaded || !optsRef.current.wanted || !direct || was) return
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return
    const checked = copyRef.current?.checkedAt ?? -Infinity
    if (lastFailed.current || !(Date.now() - checked < START_STALE_MS)) void refresh('start')
  }, [direct, loaded, refresh])

  // Signal back, page back in front, and every hour (or three) while open.
  useEffect(() => {
    if (!loaded) return
    const soon = () => maybe(START_STALE_MS, 'auto')
    const onVisible = () => {
      if (document.visibilityState === 'visible') soon()
    }
    const every = refreshEvery(base)
    const tick = setInterval(() => {
      if (document.visibilityState !== 'hidden') maybe(every, 'auto')
    }, TICK_MS)
    window.addEventListener('online', soon)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(tick)
      window.removeEventListener('online', soon)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [loaded, base, maybe])

  return { copy, loaded, refreshing, problem, refresh, available, notSaved, daysVersion }
}
