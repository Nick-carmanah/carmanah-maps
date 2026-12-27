import { useCallback, useEffect, useRef, useState } from 'react'
import type { HeatSet } from '../lib/heat/format'
import { heatProblem } from '../lib/heat/layer'
import { fetchHeat, HEAT_CACHE_KEY, HEAT_URL, readSaved, type SavedHeat } from '../lib/heat/load'
import { netError } from '../lib/net'
import { getCached, setCached } from '../lib/store'

const ENABLED_KEY = 'carmanah-heat-enabled'
/** A saved set older than this is fetched again when the layer is on and there is signal. */
const STALE_MS = 30 * 60_000
/** How often the marks are re-aged while the layer is on: a mark moves to the next step as it gets older. */
const TICK_MS = 5 * 60_000

export interface HeatDetections {
  /** Is there a place to get them from? If not, the layer isn't offered. */
  configured: boolean
  enabled: boolean
  /** The set on the phone, whether or not the layer is on. */
  set: HeatSet | null
  /** What the map shows: the set while the layer is on. */
  shown: HeatSet | null
  refreshing: boolean
  /** The clock the marks are aged by; moves every few minutes while the layer is on. */
  now: number
  toggle: () => void
  refresh: () => Promise<void>
}

/**
 * Heat detections: switched on in Layers, kept on the phone once downloaded
 * so they stay offline with their age, fetched again with signal when they
 * are older than half an hour. Like Live fires (App.tsx). The download store
 * the daily job brings will replace the fetch and the saved copy here.
 */
export function useHeatDetections(notify: (message: string, isError?: boolean) => void, url: string = HEAT_URL): HeatDetections {
  const configured = !!url
  const [enabled, setEnabled] = useState(() => configured && localStorage.getItem(ENABLED_KEY) === '1')
  const [set, setSet] = useState<HeatSet | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const savedAt = useRef<number | null>(null)
  const busy = useRef(false)
  const notifyRef = useRef(notify)
  notifyRef.current = notify

  const refresh = useCallback(async () => {
    if (!configured || busy.current) return
    busy.current = true
    setRefreshing(true)
    try {
      const { text, set: fresh } = await fetchHeat(url)
      const at = Date.now()
      setSet(fresh)
      setNow(at)
      savedAt.current = fresh.madeAt
      // Kept for offline. A full phone keeps the one on screen, and says nothing more.
      await setCached(HEAT_CACHE_KEY, { text, savedAt: at } satisfies SavedHeat).catch(() => {})
    } catch (err) {
      notifyRef.current(heatProblem(err, savedAt.current, Date.now()), true)
    } finally {
      busy.current = false
      setRefreshing(false)
    }
  }, [configured, url])

  // The copy saved on the phone; a fresh one if that is old and the layer is on.
  useEffect(() => {
    if (!configured) return
    let live = true
    getCached<SavedHeat>(HEAT_CACHE_KEY)
      .catch(() => undefined)
      .then((saved) => {
        if (!live) return
        const kept = readSaved(saved)
        if (kept) {
          setSet(kept)
          savedAt.current = kept.madeAt
        }
        const on = localStorage.getItem(ENABLED_KEY) === '1'
        if (on && navigator.onLine && (!saved || Date.now() - saved.savedAt > STALE_MS)) void refresh()
      })
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configured])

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

  const toggle = useCallback(() => {
    if (!configured) return
    setEnabled((prev) => {
      const next = !prev
      localStorage.setItem(ENABLED_KEY, next ? '1' : '0')
      if (next && !set) {
        if (navigator.onLine) void refresh()
        else notifyRef.current(heatProblem(netError('offline', 'offline'), null, Date.now()), true)
      }
      return next
    })
  }, [configured, set, refresh])

  return { configured, enabled, set, shown: enabled ? set : null, refreshing, now, toggle, refresh }
}
