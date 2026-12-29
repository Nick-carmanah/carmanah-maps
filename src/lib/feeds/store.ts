import { openDB, type IDBPDatabase } from 'idb'
import { KEEP_DAYS, daysBetween, isDay, isFeedId } from './format.ts'

/**
 * The daily feeds on this phone: IndexedDB `carmanah-feeds`, a database of
 * their own, shared by everyone who signs in on the phone. Nothing in it is
 * anyone's: copies of public data (BC Wildfire Service's fires, NASA's
 * heat detections) and nothing else.
 *
 *   latest   one record per feed: the copy the map shows (key: feed id)
 *   days     one record per feed and feed day, the last KEEP_DAYS: what
 *            the source keeps of that day (fires: the perimeters), for
 *            "earlier days" (key: `<feed>/<YYYY-MM-DD>`)
 *   dayMeta  the same keys: each day's sha256 and when it was fetched, small,
 *            so a refresh can tell which days changed without loading them
 *
 * Clean-up (expireDays) deletes only from `days` and `dayMeta`, only keys of the one feed
 * it is given, only days past KEEP_DAYS. It can't name anything else: not
 * the person's database (`carmanah-maps.<ownerId>`), their files
 * (`maps/<ownerId>/`), the shared offline maps (`maps/_packs/`), or another
 * feed's days.
 */

export const FEEDS_DB = 'carmanah-feeds'
/** 2 added `dayMeta` (a test build had 1 without it): the upgrade adds whatever store is missing. */
const VERSION = 2

export interface StoredCopy<D = unknown> {
  feed: string
  /** BC date of the copy. */
  day: string
  /** When it was fetched from the publisher (by the job or by this phone). */
  fetchedAt: number
  /** The last time it was confirmed current: by this phone, or the job's last check of a copy the phone already had. */
  checkedAt: number
  from: 'bucket' | 'direct'
  /** The day file's sha256, for a copy from the bucket. */
  sha256?: string
  /**
   * The job's check time (its own clock) of the newest index this phone had
   * read when it kept this copy. An index checked no later is older than
   * this copy, however wrong the phone's own clock is.
   */
  indexAt?: number
  /** The credit its publisher asks for (it travels with the copy). */
  credit: string
  data: D
}

export interface StoredDay<H = unknown> {
  feed: string
  day: string
  fetchedAt: number
  /** The day file's sha256, for a day taken from the bucket: a day that changed there since is fetched again. */
  sha256?: string
  data: H
}

let opening: Promise<IDBPDatabase> | undefined

export function openFeedsDb(): Promise<IDBPDatabase> {
  if (!opening) {
    const p = openDB(FEEDS_DB, VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('latest')) db.createObjectStore('latest')
        if (!db.objectStoreNames.contains('days')) db.createObjectStore('days')
        if (!db.objectStoreNames.contains('dayMeta')) db.createObjectStore('dayMeta')
      },
      blocking() {
        // Another page wants to change or delete it: let go, reopen on next use.
        void p.then((d) => d.close())
        if (opening === p) opening = undefined
      },
      terminated() {
        // The browser closed it: reopen on next use.
        if (opening === p) opening = undefined
      },
    })
    opening = p
    p.catch(() => {
      if (opening === p) opening = undefined
    })
  }
  return opening
}

function feedOnly(feed: string): string {
  if (!isFeedId(feed)) throw new Error(`"${feed}" isn't a feed id`)
  return feed
}

const dayKey = (feed: string, day: string) => `${feedOnly(feed)}/${day}`

/** Every key of one feed's days, and nothing else: `<feed>/` up to `<feed>/` + the highest character. */
const feedDays = (feed: string) => IDBKeyRange.bound(`${feedOnly(feed)}/`, `${feed}/\uffff`)

export async function readLatest<D>(feed: string): Promise<StoredCopy<D> | undefined> {
  return (await (await openFeedsDb()).get('latest', feedOnly(feed))) as StoredCopy<D> | undefined
}

export async function writeLatest(copy: StoredCopy): Promise<void> {
  await (await openFeedsDb()).put('latest', copy, feedOnly(copy.feed))
}

export async function readDays<H>(feed: string): Promise<StoredDay<H>[]> {
  const db = await openFeedsDb()
  const rows = (await db.getAll('days', feedDays(feed))) as StoredDay<H>[]
  return rows.filter((r) => r && r.feed === feed && isDay(r.day)).sort((a, b) => b.day.localeCompare(a.day))
}

export async function readDay<H>(feed: string, day: string): Promise<StoredDay<H> | undefined> {
  if (!isDay(day)) return undefined
  return (await (await openFeedsDb()).get('days', dayKey(feed, day))) as StoredDay<H> | undefined
}

/** The days stored for a feed, without their data. */
export async function storedDayKeys(feed: string): Promise<string[]> {
  const db = await openFeedsDb()
  return ((await db.getAllKeys('days', feedDays(feed))) as string[]).map((k) => k.slice(feed.length + 1))
}

/** Each stored day's sha256 (undefined for a day the phone fetched itself), without loading the days. */
/** Each kept day's sha256 (a day taken from the bucket) and when it was fetched, by day, without loading the days. */
export async function readDayMeta(feed: string): Promise<Map<string, { sha256?: string; fetchedAt?: number }>> {
  const db = await openFeedsDb()
  const tx = db.transaction('dayMeta')
  const keys = (await tx.store.getAllKeys(feedDays(feed))) as string[]
  const metas = (await tx.store.getAll(feedDays(feed))) as { sha256?: unknown; fetchedAt?: unknown }[]
  return new Map(
    keys.map((k, i) => [
      k.slice(feed.length + 1),
      {
        ...(typeof metas[i]?.sha256 === 'string' ? { sha256: metas[i].sha256 as string } : {}),
        ...(typeof metas[i]?.fetchedAt === 'number' ? { fetchedAt: metas[i].fetchedAt as number } : {}),
      },
    ]),
  )
}

export async function writeDay(entry: StoredDay): Promise<void> {
  if (!isDay(entry.day)) throw new Error(`"${entry.day}" isn't a day`)
  const key = dayKey(entry.feed, entry.day)
  const tx = (await openFeedsDb()).transaction(['days', 'dayMeta'], 'readwrite')
  await Promise.all([
    tx.objectStore('days').put(entry, key),
    tx.objectStore('dayMeta').put({ fetchedAt: entry.fetchedAt, ...(entry.sha256 ? { sha256: entry.sha256 } : {}) }, key),
    tx.done,
  ])
}

/**
 * Drop a feed's days past KEEP_DAYS on `today`. Returns the days dropped.
 * A day dated after `today` stays (a phone whose clock is behind would
 * otherwise drop what it was just sent) until it too is past.
 */
export async function expireDays(feed: string, today: string): Promise<string[]> {
  const db = await openFeedsDb()
  const tx = db.transaction(['days', 'dayMeta'], 'readwrite')
  const gone: string[] = []
  const keys = new Set([...((await tx.objectStore('days').getAllKeys(feedDays(feed))) as string[]), ...((await tx.objectStore('dayMeta').getAllKeys(feedDays(feed))) as string[])])
  for (const key of keys) {
    const day = key.slice(feed.length + 1)
    if (!isDay(day) || daysBetween(day, today) >= KEEP_DAYS) {
      await tx.objectStore('days').delete(key)
      await tx.objectStore('dayMeta').delete(key)
      gone.push(day)
    }
  }
  await tx.done
  return gone
}
