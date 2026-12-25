import type { Position } from 'geojson'
import { readOwnerPref, writeOwnerPref } from './storage/prefs'

/** A position the person went to, for typing it once only. Kept per person. */
export interface RecentPosition {
  lng: number
  lat: number
  /** What it was, when it was found by name. */
  name?: string
}

const PREF = 'recent-positions'
const KEEP = 8
/** Closer than this is the same place (about a metre). */
const SAME_DEG = 0.00001

export function withRecent(list: RecentPosition[], [lng, lat]: Position, name?: string): RecentPosition[] {
  const others = list.filter((r) => Math.abs(r.lng - lng) > SAME_DEG || Math.abs(r.lat - lat) > SAME_DEG)
  return [{ lng, lat, ...(name ? { name } : {}) }, ...others].slice(0, KEEP)
}

export function sanitizeRecents(value: unknown): RecentPosition[] {
  if (!Array.isArray(value)) return []
  return value
    .filter(
      (r): r is RecentPosition =>
        !!r && Number.isFinite(r.lng) && Number.isFinite(r.lat) && Math.abs(r.lat) <= 90 && Math.abs(r.lng) <= 180,
    )
    .map(({ lng, lat, name }) => ({ lng, lat, ...(typeof name === 'string' && name ? { name } : {}) }))
    .slice(0, KEEP)
}

export function readRecents(): RecentPosition[] {
  try {
    return sanitizeRecents(JSON.parse(readOwnerPref(PREF) ?? '[]'))
  } catch {
    return []
  }
}

export function rememberPosition(position: Position, name?: string): void {
  writeOwnerPref(PREF, JSON.stringify(withRecent(readRecents(), position, name)))
}
