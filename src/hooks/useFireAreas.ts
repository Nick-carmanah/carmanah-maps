import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { LiveFires } from '../lib/livefires'
import { fireAreaWatch } from '../lib/packs/fire-watch'
import { grownNotice } from '../lib/packs/follow'
import { formatMB } from '../lib/packs/format'
import { packRegistry } from '../lib/packs/registry'

const hasFirePacks = () => packRegistry.packs.some((p) => !!p.fireNumber)

/** Is there an offline map saved from a fire on this phone? Then the fires are kept current even with their layer off. */
export function useHasFirePacks(): boolean {
  useEffect(() => void packRegistry.load(), [])
  return useSyncExternalStore((fn) => packRegistry.subscribe(fn), hasFirePacks)
}

/**
 * Hands the fires to the watch (lib/packs/fire-watch.ts) as they update, and
 * says once per map, while the app is open, when a fire has outgrown an
 * offline map saved from it.
 */
export function useFireAreaNotices(fires: LiveFires | null, notify: (message: string) => void, check?: (why: 'manual') => Promise<unknown>): void {
  const told = useRef(new Set<string>())
  const notifyRef = useRef(notify)
  notifyRef.current = notify

  useEffect(() => {
    fireAreaWatch.setFires(fires ? { points: fires.points, perimeters: fires.perimeters, checkedAt: fires.fetchedAt } : null)
  }, [fires])

  // The Offline maps sheet's "Check now": a refresh asked for, so BC Wildfire Service may be asked too.
  useEffect(() => {
    fireAreaWatch.setCheck(check ? () => check('manual').then(() => undefined) : null)
    return () => fireAreaWatch.setCheck(null)
  }, [check])

  useEffect(
    () =>
      fireAreaWatch.subscribe(() => {
        for (const [id, s] of fireAreaWatch.states) {
          if (s.kind !== 'grown' || told.current.has(id)) continue
          told.current.add(id)
          const pack = packRegistry.packs.find((p) => p.id === id)
          // The whole download, as the Update button says it, and the data's date once it is old.
          notifyRef.current(grownNotice({ fireNumber: s.fireNumber, mapName: pack?.name, bytes: (pack?.bytes ?? 0) + s.extraBytes, asOf: s.asOf, now: Date.now(), mb: formatMB }))
        }
      }),
    [],
  )
}
