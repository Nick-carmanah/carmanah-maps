/**
 * How old data is, in words for people: "now" only while it is fresh, and
 * otherwise the date and time it was last confirmed (in the phone's own time
 * zone), so a line read after five days offline says it is five days old.
 */

/** Fire data checked within this long counts as "now". The bucket's copy is used up to 3 h old. */
export const FRESH_MS = 3 * 3600_000

export function isFresh(at: number | null | undefined, now: number): boolean {
  return at != null && now - at <= FRESH_MS && at <= now + 10 * 60_000
}

/** "Dec 21, 14:05". */
export function whenLabel(at: number): string {
  return new Date(at).toLocaleString('en-CA', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
}
