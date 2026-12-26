import { useSyncExternalStore } from 'react'
import { packDownloads } from '../lib/packs/manager'

function status(): string {
  const all = [...packDownloads.active.values()]
  if (!all.length) return ''
  const done = all.reduce((s, d) => s + d.progress.done, 0)
  const total = all.reduce((s, d) => s + d.progress.total, 0)
  if (all.some((d) => d.progress.waiting)) return 'Waiting'
  return total ? `${Math.floor((100 * done) / total)}%` : 'Saving'
}

/**
 * Short progress of the offline maps being saved ("45%", "Waiting" for
 * signal, "Saving"), or '' when none is. Shown on the tool bar's More button
 * and on its Offline maps row, so a download is seen without opening anything.
 */
export function useDownloadStatus(): string {
  return useSyncExternalStore((onChange) => packDownloads.subscribe(onChange), status)
}
