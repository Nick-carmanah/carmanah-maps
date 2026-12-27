import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { feedAvailable, feedDayList, readFeedDay, type RefreshResult } from '../lib/feeds/client'
import { heatSource } from '../lib/feeds/heat'
import type { FeedSource } from '../lib/feeds/source'
import { decodeHeatCopies, heatOnPhone } from '../lib/heat/feed'
import { FUTURE_SLACK_MS, type HeatFileJson, type HeatSet } from '../lib/heat/format'
import { heatProblem } from '../lib/heat/layer'
import { netError } from '../lib/net'
import { useFeed, type RefreshWhy } from './useFeed'

const ENABLED_KEY = 'carmanah-heat-enabled'
/** How often the marks are re-aged while the layer is on: a mark moves to the next step as it gets older. */
const TICK_MS = 5 * 60_000

export interface HeatDetections {
  /** Is there a place to get them from (the feeds' bucket, or the test site's own copy)? If not, the layer isn't offered. */
  configured: boolean
  enabled: boolean
  /**
   * The heat on the phone, put together from the days kept, with when it was
   * last checked (`checkedAt`): for the Layers row and a printed map. Null
   * until read: it is read once the layer is on.
   */
  set: HeatSet | null
  /**
   * What the map shows while the layer is on: the same detections, as an
   * object that stays the same until they change, so a check that found
   * nothing new doesn't send every point to the map again or close an open
   * detection.
   */
  shown: HeatSet | null
  /** Copies made more than a day after the phone's clock are left out until it is set right. */
  clockBehind: boolean
  refreshing: boolean
  /** The clock the marks are aged by; moves every few minutes while the layer is on. */
  now: number
  toggle: () => void
  refresh: () => Promise<void>
}

/**
 * Heat detections: the "heat" daily feed (src/lib/feeds/heat.ts,
 * docs/heat-detections.md), switched on in Layers. While it is on, the
 * feed keeps itself current from our copy (useFeed: on opening, when the
 * app comes back to the front or gets signal, and hourly), and the days
 * kept on the phone are put together, so the last 5 days stay offline with
 * their age. With the layer off nothing is read or fetched. A phone can't
 * fetch NASA's files itself (no CORS), so with no bucket the layer isn't
 * offered.
 */
export function useHeatDetections(notify: (message: string, isError?: boolean) => void): HeatDetections {
  const configured = feedAvailable(heatSource as FeedSource<unknown, unknown>)
  const [enabled, setEnabled] = useState(() => configured && localStorage.getItem(ENABLED_KEY) === '1')
  const [now, setNow] = useState(() => Date.now())
  const notifyRef = useRef(notify)
  notifyRef.current = notify

  const onResult = useCallback((r: RefreshResult<HeatFileJson>, why: RefreshWhy) => {
    // Said when asked for (↻) or on switching on / opening with the layer on; the hourly checks are quiet.
    if (why === 'auto' || r.status !== 'kept') return
    notifyRef.current(heatProblem(r.problem, r.copy?.checkedAt ?? null, Date.now()), true)
  }, [])
  const feed = useFeed(heatSource, { wanted: enabled, read: enabled, onResult })

  // Which copy is on the phone: an hourly check that finds nothing new hands back the same copy as a new
  // object (only its check time moves), and the days needn't be read or put together again for that.
  const copy = feed.copy
  const copyKey = copy ? `${copy.day}|${copy.fetchedAt}|${copy.sha256 ?? ''}` : ''
  const copyRef = useRef(copy)
  copyRef.current = copy

  // The earlier days kept on the phone, read while the layer is on, again when the copy's day or the days change.
  const [earlier, setEarlier] = useState<HeatFileJson[]>([])
  const shownDay = copy?.day
  useEffect(() => {
    if (!enabled || !shownDay) return
    let live = true
    void (async () => {
      const out: HeatFileJson[] = []
      for (const day of await feedDayList(heatSource)) {
        if (day === shownDay) continue
        const d = await readFeedDay(heatSource, day)
        if (d) out.push(d.data)
      }
      if (live) setEarlier(out)
    })()
    return () => {
      live = false
    }
  }, [enabled, shownDay, feed.daysVersion])

  // Each read once; put together again only when a copy changes, or which are ahead of the clock does.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const latest = useMemo(() => decodeHeatCopies(copyRef.current && { data: copyRef.current.data, checkedAt: 0 }, [])[0] ?? null, [copyKey])
  const older = useMemo(() => decodeHeatCopies(null, earlier), [earlier])
  const ahead = [latest, ...older].map((s) => !!s && s.madeAt > now + FUTURE_SLACK_MS).join()
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const merged = useMemo(() => heatOnPhone(latest ? [latest, ...older] : older, now), [latest, older, ahead])
  // "Updated" as of the newest copy's last check, when that copy is the one shown.
  const checkedAt = copy?.checkedAt
  const set = useMemo(
    () => (merged.set && latest && checkedAt != null && merged.set.madeAt === latest.madeAt ? { ...merged.set, checkedAt: Math.max(merged.set.madeAt, checkedAt) } : merged.set),
    [merged, latest, checkedAt],
  )
  const { clockBehind } = merged

  // Age the marks as time passes, and at once when the app comes back to the front.
  useEffect(() => {
    if (!enabled) return
    const tick = () => setNow(Date.now())
    const timer = setInterval(tick, TICK_MS)
    const onShow = () => {
      if (document.visibilityState === 'visible') tick()
    }
    document.addEventListener('visibilitychange', onShow)
    tick()
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onShow)
    }
  }, [enabled])
  // A new copy: aged by the clock now.
  useEffect(() => setNow(Date.now()), [copyKey])

  // Switched on with no signal and nothing kept on the phone: say so, once it is known nothing is kept.
  const askedOn = useRef(false)
  useEffect(() => {
    if (!askedOn.current || !enabled || !feed.loaded) return
    askedOn.current = false
    if (!feed.copy && !navigator.onLine) notifyRef.current(heatProblem(netError('offline', 'offline'), null, Date.now()), true)
  }, [enabled, feed.loaded, feed.copy])

  const toggle = useCallback(() => {
    if (!configured) return
    setEnabled((prev) => {
      const next = !prev
      localStorage.setItem(ENABLED_KEY, next ? '1' : '0')
      // Switched on, the copy is read and, if it is old, refreshed (useFeed).
      if (next) askedOn.current = true
      return next
    })
  }, [configured])

  const { refresh: feedRefresh } = feed
  const refresh = useCallback(async () => {
    await feedRefresh('manual')
  }, [feedRefresh])

  return { configured, enabled, set, shown: enabled ? merged.set : null, clockBehind, refreshing: feed.refreshing, now, toggle, refresh }
}
