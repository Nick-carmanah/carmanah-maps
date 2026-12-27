import { fetchWithin } from './net'

/**
 * Tiles fetched before the map is asked to load them again.
 *
 * Asking MapLibre to load a failed tile again (refreshTiles) makes it count
 * that tile as drawable while it waits, so the coarser tile it was drawing in
 * that place is hidden, and let go at its next update. If the tile then fails
 * again, that part of the screen stays blank until the map moves. So the app
 * fetches the tile itself first, away from the map, within the usual time
 * limit (src/lib/net.ts), and keeps it here; only a tile that came is handed to
 * the map, which then gets it from here at once (the tile protocols ask here
 * first: src/lib/outside-tiles.ts, src/lib/packs/protocol.ts). A retry that
 * fails changes nothing on screen.
 */

/** Kept this long at most: long enough for the map to ask for it. */
const KEEP_MS = 60_000
const KEEP_MAX = 64

const kept = new Map<string, { data: ArrayBuffer; at: number }>()

/** Fetch a tile and keep it for the map. True when it came. */
export async function prefetchTile(url: string, fetchImpl?: typeof fetch, signal?: AbortSignal): Promise<boolean> {
  if (!/^https:\/\//.test(url)) return false
  try {
    const res = await fetchWithin(url, signal ? { signal } : {}, fetchImpl ? { fetch: fetchImpl } : {})
    if (!res.ok) {
      void res.body?.cancel().catch(() => {})
      return false
    }
    const data = await res.arrayBuffer()
    kept.set(url, { data, at: Date.now() })
    while (kept.size > KEEP_MAX) kept.delete(kept.keys().next().value!)
    return true
  } catch {
    return false
  }
}

/** A tile fetched for the map, once (null when there is none, or it is old). */
export function takePrefetched(url: string): ArrayBuffer | null {
  const got = kept.get(url)
  if (!got) return null
  kept.delete(url)
  return Math.abs(Date.now() - got.at) < KEEP_MS ? got.data : null
}

/** Forget kept tiles (tests). */
export function forgetPrefetched(): void {
  kept.clear()
}
