import { openDB, type IDBPDatabase } from 'idb'
import { KEEP_DAYS, daysBetween, isDay, isFeedId } from './format.ts'

/**
 * The daily feeds on this phone: IndexedDB `carmanah-feeds`, a database of
 * their own, shared by everyone who signs in on the phone. Nothing in it is
 * anyone's: copies of public data (BC Wildfire Service's fires, and later
 * other sources) and nothing else.
 *
 *   latest   one record per feed: the copy the map shows (key: feed id)
 *   days     one record per feed and BC day, the last KEEP_DAYS: what the
 *            source keeps of that day (fires: the perimeters), for "earlier
 *            days" (key: `<feed>/<YYYY-MM-DD>`)
 *
 * Clean-up (expireDays) deletes only from `days`, only keys of the one feed
 * it is given, only days past KEEP_DAYS. It can't name anything else: not
 * the person's database (`carmanah-maps.<ownerId>`), their files
 * (`maps/<ownerId>/`), the shared offline maps (`maps/_packs/`), or another
 * feed's days.
 */

export const FEEDS_DB = 'carmanah-feeds'
const VERSION = 1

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
  data: D
}

export interface StoredDay<H = unknown> {
  feed: string
  day: string
  fetchedAt: number
  data: H
}

let opening: Promise<IDBPDatabase> | undefined

export function openFeedsDb(): Promise<IDBPDatabase> {
  if (!opening) {
    const p = openDB(FEEDS_DB, VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('latest')) db.createObjectStore('latest')
        if (!db.objectStoreNames.contains('days')) db.createObjectStore('days')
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

export async function writeDay(entry: StoredDay): Promise<void> {
  if (!isDay(entry.day)) throw new Error(`"${entry.day}" isn't a day`)
  await (await openFeedsDb()).put('days', entry, dayKey(entry.feed, entry.day))
}

/**
 * Drop a feed's days past KEEP_DAYS on `today`. Returns the days dropped.
 * A day dated after `today` stays (a phone whose clock is behind would
 * otherwise drop what it was just sent) until it too is past.
 */
export async function expireDays(feed: string, today: string): Promise<string[]> {
  const db = await openFeedsDb()
  const tx = db.transaction('days', 'readwrite')
  const gone: string[] = []
  for (const key of (await tx.store.getAllKeys(feedDays(feed))) as string[]) {
    const day = key.slice(feed.length + 1)
    if (!isDay(day) || daysBetween(day, today) >= KEEP_DAYS) {
      await tx.store.delete(key)
      gone.push(day)
    }
  }
  await tx.done
  return gone
}
