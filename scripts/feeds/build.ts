// One run of the daily job for one source, on a folder laid out like the
// bucket (docs/daily-fire-data.md §2): fetch from the publisher, check,
// write today's file and the index, drop days older than KEEP_DAYS.
//
// Fails closed: a fetch that fails, comes back broken, too big or not
// believable changes nothing in the folder, and the run says why. The folder
// is the bucket itself on this Mac (`--out samples/bucket`, served by
// `npm run packs:serve`), or a copy of the bucket's `feeds/` that daily.ts
// uploads afterwards.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  FEED_FORMAT,
  FEED_INDEX_FORMAT,
  FEED_VERSION,
  dayOf,
  feedDayKey,
  feedDocText,
  feedIndexKey,
  feedIndexText,
  isDay,
  isFeedId,
  isKept,
  isoSecond,
  KEEP_DAYS,
  parseFeedDoc,
  parseFeedIndex,
  sha256OfText,
  type FeedDayEntry,
  type FeedDoc,
  type FeedIndex,
} from '../../src/lib/feeds/format.ts'
import type { FeedSource, GetJson } from '../../src/lib/feeds/source.ts'

/**
 * The most `feeds/` may hold in the bucket, every source together. Fires at
 * their very worst (2023's every perimeter at once) are ~8 MB a day, ~50 MB
 * for five days and the index; heat detections at most ~4.5 MB a day
 * (a 2023-like week), ~25 MB for five days. 500 MB keeps
 * the bucket inside R2's free 10 GB with the map archives (~5.4 GB with
 * satellite) and a second basemap build during a refresh.
 */
export const FEEDS_MAX_BYTES = 500 * 1024 * 1024

export interface BuildOptions {
  /** Folder laid out like the bucket: its `feeds/<id>/` is written. */
  root: string
  source: FeedSource<unknown, unknown>
  get: GetJson
  now: number
  /** The publisher's key, for a source with `keyEnv`. */
  key?: string
  /** Write even if the copy isn't believable (a person looked: docs/daily-fire-data.md §3). */
  acceptDrop?: boolean
  /** The most `<root>/feeds/` may hold after this run. */
  maxBytes?: number
  /** Fetch even if the source isn't due (a run by hand). */
  force?: boolean
}

export interface BuildResult {
  feed: string
  /** written: today's file changed; unchanged: same data, index checked; skipped: not due yet, nothing touched; failed: nothing changed. */
  status: 'written' | 'unchanged' | 'skipped' | 'failed'
  reason?: string
  /** Failed because the copy wasn't believable (`implausible`): the one failure accept_drop can take. */
  refused?: true
  /** Keys to upload, in order: the day file before the index. */
  put: string[]
  /** Day keys that were dropped. */
  removed: string[]
  /** Size of today's file. */
  bytes?: number
  /** With --pull: what the site had (copied whole, or positively none), or that it couldn't be read. */
  site?: 'copied' | 'none' | 'unreadable'
}

const DAY_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.json$/

/** Write a file whole or not at all: a reader never sees half of one. */
function writeWhole(path: string, text: string): void {
  const tmp = `${path}.tmp-${process.pid}`
  writeFileSync(tmp, text)
  renameSync(tmp, path)
}

function dayFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .map((name) => DAY_FILE_RE.exec(name)?.[1])
    .filter((d): d is string => !!d && isDay(d))
    .sort()
    .reverse()
}

/** Bytes under a folder, every file. */
export function folderBytes(dir: string): number {
  if (!existsSync(dir)) return 0
  let total = 0
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    const st = statSync(path)
    total += st.isDirectory() ? folderBytes(path) : st.size
  }
  return total
}

/** The newest day file that reads cleanly, as the copy to compare with. */
function previousCopy(dir: string, source: FeedSource<unknown, unknown>): { day: string; doc: FeedDoc<unknown>; text: string } | null {
  for (const day of dayFiles(dir)) {
    try {
      const text = readFileSync(join(dir, `${day}.json`), 'utf8')
      const doc = parseFeedDoc(JSON.parse(text), source.id)
      return { day, doc: { ...doc, data: source.parse(doc.data) }, text }
    } catch {
      // A broken file isn't a copy to compare with; the next older one is.
    }
  }
  return null
}

/** The index, from the day files actually in the folder. */
export function indexOf(dir: string, feed: string, checkedAt: number): FeedIndex {
  const days: FeedDayEntry[] = []
  for (const day of dayFiles(dir)) {
    const text = readFileSync(join(dir, `${day}.json`), 'utf8')
    let fetchedAt: string
    try {
      fetchedAt = parseFeedDoc(JSON.parse(text), feed).fetchedAt
    } catch {
      continue // not listed: a phone would refuse it anyway
    }
    days.push({ day, bytes: Buffer.byteLength(text), sha256: sha256OfText(text), fetchedAt })
  }
  return { format: FEED_INDEX_FORMAT, version: FEED_VERSION, feed, checkedAt: isoSecond(checkedAt), days }
}

const sameData = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** A run may come a few minutes early (GitHub's schedule isn't exact): within this, a source counts as due. */
const DUE_SLACK_MS = 10 * 60_000

/** Minutes between fetches for a source at `now`. */
export function everyMinutes(source: FeedSource<unknown, unknown>, now: number): number {
  const e = source.jobEveryMinutes
  const m = typeof e === 'function' ? e(now) : e
  return typeof m === 'number' && Number.isFinite(m) && m > 0 ? m : 60
}

/** When the folder's index says the source was last checked, or null. */
function lastChecked(dir: string, feed: string): number | null {
  try {
    return Date.parse(parseFeedIndex(JSON.parse(readFileSync(join(dir, 'index.json'), 'utf8')), feed).checkedAt)
  } catch {
    return null
  }
}

/** The most a source's own folder may hold. */
export const folderCap = (source: FeedSource<unknown, unknown>) => source.maxFolderBytes ?? (KEEP_DAYS + 1) * source.maxBytes

export async function buildFeed(opts: BuildOptions): Promise<BuildResult> {
  const { source, now } = opts
  const feed = source.id
  const result: BuildResult = { feed, status: 'failed', put: [], removed: [] }
  if (!isFeedId(feed)) return { ...result, reason: `"${feed}" isn't a feed id` }
  const dir = join(opts.root, 'feeds', feed)
  const today = dayOf(now)

  // 0. Due? A source that isn't is left exactly as it is.
  const checked = lastChecked(dir, feed)
  if (!opts.force && checked !== null && checked <= now && now - checked < everyMinutes(source, now) * 60_000 - DUE_SLACK_MS) {
    return { ...result, status: 'skipped' }
  }

  // 1. Fetch, read without trusting, size.
  if (!source.fetchDirect) return { ...result, reason: 'this source has no way to fetch it' }
  if (source.keyEnv && !opts.key) return { ...result, reason: `the publisher's key isn't set (${source.keyEnv})` }
  let data: unknown
  try {
    data = source.parse(await source.fetchDirect(opts.get, opts.key, now))
  } catch (err) {
    return { ...result, reason: `couldn't fetch from ${source.publisher}: ${(err as Error).message}` }
  }
  const doc: FeedDoc<unknown> = {
    format: FEED_FORMAT,
    version: FEED_VERSION,
    feed,
    day: today,
    fetchedAt: isoSecond(now),
    // This copy's own credit: a source may have more than one publisher.
    credit: (source.creditOf?.(data) ?? source.credit).slice(0, 500),
    data,
  }
  const text = feedDocText(doc)
  const bytes = Buffer.byteLength(text)
  if (bytes > source.maxBytes) return { ...result, reason: `today's file would be ${bytes} bytes, over this source's ${source.maxBytes}` }

  // 2. Believable, next to the copy before it?
  const prev = previousCopy(dir, source)
  const why = source.implausible(data, prev ? { data: prev.doc.data, fetchedAt: Date.parse(prev.doc.fetchedAt) } : null, now)
  if (why && !opts.acceptDrop) return { ...result, reason: `not believable, so nothing was changed: ${why}`, refused: true }

  // 3. Unchanged since today's file? Then only the index says it was checked.
  const todayPath = join(dir, `${today}.json`)
  const unchanged = prev?.day === today && (source.sameData ?? sameData)(data, prev.doc.data)

  // 4. Within the size cap, counted before anything is written.
  const expired = dayFiles(dir).filter((d) => !isKept(d, today))
  const sizeOf = (p: string) => (existsSync(p) ? statSync(p).size : 0)
  const after =
    folderBytes(join(opts.root, 'feeds')) -
    (unchanged ? 0 : sizeOf(todayPath) - bytes) -
    expired.reduce((s, d) => s + sizeOf(join(dir, `${d}.json`)), 0) +
    4096 // the index, generously
  const cap = opts.maxBytes ?? FEEDS_MAX_BYTES
  if (after > cap) return { ...result, reason: `feeds/ would hold ${after} bytes, over the cap of ${cap}; nothing was changed` }
  const own =
    folderBytes(dir) -
    (unchanged ? 0 : sizeOf(todayPath) - bytes) -
    expired.reduce((s, d) => s + sizeOf(join(dir, `${d}.json`)), 0) +
    4096
  if (own > folderCap(source)) return { ...result, reason: `feeds/${feed}/ would hold ${own} bytes, over this source's cap of ${folderCap(source)}; nothing was changed` }

  // 5. Write: today's file, drop old days, then the index.
  mkdirSync(dir, { recursive: true })
  if (!unchanged) {
    writeWhole(todayPath, text)
    result.put.push(feedDayKey(feed, today))
  }
  for (const d of expired) {
    rmSync(join(dir, `${d}.json`), { force: true })
    result.removed.push(feedDayKey(feed, d))
  }
  writeWhole(join(dir, 'index.json'), feedIndexText(indexOf(dir, feed, now)))
  result.put.push(feedIndexKey(feed))
  return { ...result, status: unchanged ? 'unchanged' : 'written', bytes: unchanged ? sizeOf(todayPath) : bytes }
}
