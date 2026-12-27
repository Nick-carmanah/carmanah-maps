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
 *
 * One tile from the server can be several tiles to MapLibre (above zoom 14
 * the tile on screen and its zoom-14 copy share it), and refreshTiles loads
 * every one of them again. So a tile isn't let go of when the map first
 * takes it: each holder gets it from memory, for a few seconds after the
 * first. Each take is a copy, as MapLibre hands the data to its worker and
 * the original is emptied on the way.
 */

/** Kept this long at most: long enough for the map to ask for it. */
const KEEP_MS = 60_000
/** Once the map has taken a tile, kept this long more for its other holders (they ask within moments). */
const SHARED_MS = 5_000
/** Kept at most: this many tiles, and this much in all. */
const KEEP_MAX = 64
const KEEP_BYTES = 16 * 1024 * 1024

const kept = new Map<string, { data: ArrayBuffer; at: number; taken?: number }>()

/** Let go of what is too old, then the oldest until within bounds. */
function trim(now: number): void {
  for (const [url, k] of kept) {
    if (Math.abs(now - k.at) >= KEEP_MS || (k.taken !== undefined && Math.abs(now - k.taken) >= SHARED_MS)) kept.delete(url)
  }
  let bytes = 0
  for (const k of kept.values()) bytes += k.data.byteLength
  for (const [url, k] of kept) {
    if (kept.size <= KEEP_MAX && bytes <= KEEP_BYTES) break
    bytes -= k.data.byteLength
    kept.delete(url)
  }
}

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
    kept.delete(url) // newest last, so the oldest go first
    kept.set(url, { data, at: Date.now() })
    trim(Date.now())
    return true
  } catch {
    return false
  }
}

/**
 * A tile fetched for the map, as a copy of its own (null when there is none,
 * or it is old). Every holder of the tile gets it, for a few seconds after
 * the first.
 */
export function takePrefetched(url: string): ArrayBuffer | null {
  const now = Date.now()
  trim(now)
  const got = kept.get(url)
  if (!got) return null
  got.taken ??= now
  return got.data.slice(0)
}

/** Forget kept tiles (tests). */
export function forgetPrefetched(): void {
  kept.clear()
}
