import type { FeatureCollection } from 'geojson'
import { netFailure } from './net'
import { isRejected } from './feeds/client'
import { dayOf } from './feeds/format'
import { whenLabel } from './feeds/age'
import { firesSource, type FiresData } from './feeds/fires'
import { writeDay, writeLatest, type StoredCopy } from './feeds/store'
import { getSharedCache, removeSharedCache } from './storage/shared-db'

// Fetching, checking and keeping the fires current is the "fires" daily
// feed now (src/lib/feeds/fires.ts, ./feeds/client.ts, docs/daily-fire-data.md).

/**
 * The credit in the map's corner while fires are shown. Both layers ("Fire
 * Locations - Current" and "Fire Perimeters - Current" in the BC Data
 * Catalogue) are under the Open Government Licence – British Columbia, which
 * asks for this statement and, where possible, a link to the licence. The
 * licence also forbids suggesting the Province endorses the app, so the
 * credit names the source and nothing more.
 */
export const LIVE_FIRES_CREDIT =
  'Fires: BC Wildfire Service. Contains information licensed under the ' +
  '<a href="https://www2.gov.bc.ca/gov/content/data/policy-standards/open-data/open-government-licence-bc" target="_blank">Open Government Licence – British Columbia</a>'

export interface LiveFires {
  /** When the fires shown were last confirmed current. */
  fetchedAt: number
  points: FeatureCollection
  perimeters: FeatureCollection
}

/** The fires feed's copy, as the map draws it. */
export function liveFiresOf(copy: StoredCopy<FiresData> | null): LiveFires | null {
  return copy ? { fetchedAt: copy.checkedAt, points: copy.data.points, perimeters: copy.data.perimeters } : null
}

/** Where versions before the daily feed kept their one copy (shared IndexedDB, `kv`). */
const LEGACY_KEY = 'livefires'

/**
 * The copy an older version kept, moved once into the feed's store, then
 * removed from where it was. All on the phone, no network: a phone updated
 * with no signal still shows the fires it had. Called when the app starts
 * and the feed's store has no copy yet (useFeed's `legacy`). null if there
 * is none or it doesn't read.
 */
export async function legacyLiveFires(): Promise<StoredCopy<FiresData> | null> {
  const old = await getSharedCache<{ fetchedAt?: unknown; points?: unknown; perimeters?: unknown }>(LEGACY_KEY).catch(() => undefined)
  if (!old || typeof old.fetchedAt !== 'number') return null
  let data: FiresData
  try {
    data = firesSource.parse({ points: old.points, perimeters: old.perimeters })
  } catch {
    return null
  }
  const copy: StoredCopy<FiresData> = { feed: 'fires', day: dayOf(old.fetchedAt), fetchedAt: old.fetchedAt, checkedAt: old.fetchedAt, from: 'direct', credit: firesSource.credit, data }
  try {
    await writeLatest(copy as StoredCopy)
    await writeDay({ feed: 'fires', day: copy.day, fetchedAt: copy.fetchedAt, data: firesSource.history(data) })
  } catch {
    // The phone won't take the move (full): the old copy is shown anyway, and stays where it is for next time.
    return copy
  }
  await removeSharedCache(LEGACY_KEY).catch(() => {})
  return copy
}

/**
 * What to say when live fires couldn't be updated: why, and whether fires
 * saved earlier are still on the map (`savedAt`, when they were fetched) or
 * there are none to show.
 */
export function liveFiresProblem(err: unknown, savedAt: number | null): string {
  const failure = netFailure(err)
  const why = isRejected(err)
    ? err.plain
      ? `what came back didn't look right (${err.plain})`
      : "what came back didn't look right"
    : failure === 'no-answer'
      ? "the signal is too weak: BC Wildfire Service didn't answer"
      : failure === 'server'
        ? "BC Wildfire Service isn't working right now"
        : 'there is no signal'
  return savedAt != null
    ? `Couldn't update live fires: ${why}. Showing the fires saved ${formatAge(savedAt)}.`
    : `Couldn't load live fires: ${why}. None are saved on this phone yet. Tap ↻ in Layers to try again when you have signal.`
}

/** The fires were fetched, but the phone wouldn't keep them (full, or private browsing). */
export function liveFiresNotSaved(active: number): string {
  return `Live fires updated (${active} active fires in BC), but this phone couldn't save them: it may be full. They're shown until the app closes.`
}

/** A few words for the Layers row, under the age: why the last update didn't happen. */
export function liveFiresNote(err: unknown): string {
  if (isRejected(err)) return "last update didn't look right, kept this one"
  const failure = netFailure(err)
  return failure === 'no-answer' ? 'signal too weak to update' : failure === 'server' ? "BC Wildfire Service isn't answering" : 'no signal to update'
}

/** "Out of Control" → red, etc. Mirrors BCWS map conventions. */
export const STATUS_COLORS: Record<string, string> = {
  'Out of Control': '#ef4444',
  'Being Held': '#f97316',
  'Under Control': '#22c55e',
  New: '#a855f7',
}

export const STATUS_FALLBACK_COLOR = '#eab308'

export function formatAge(fetchedAt: number): string {
  // Dated ahead of this phone's clock (one that is behind): its time, not "just now".
  if (fetchedAt > Date.now() + 10 * 60_000) return `at ${whenLabel(fetchedAt)}`
  const mins = Math.round((Date.now() - fetchedAt) / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins} min ago`
  const hours = Math.floor(mins / 60)
  if (hours < 48) return `${hours} h ago`
  return `${Math.floor(hours / 24)} d ago`
}
