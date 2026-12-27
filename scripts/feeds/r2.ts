// The daily feeds in the R2 bucket, through rclone (scripts/packs/upload.ts:
// its remote, its headers, no credentials here). Before a run the bucket's
// `feeds/` is copied into a work folder; after it, what changed goes back up
// (day file, then index) and days past KEEP_DAYS are deleted.
//
// Deleting can only name a feed's dated files (FEED_DAY_KEY_RE): nothing
// else in the bucket can be deleted from here.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { FEED_DAY_KEY_RE, isKept } from '../../src/lib/feeds/format.ts'
import { objectHeaders } from '../packs/layout.ts'
import { BUCKET, REMOTE, rclone, uploadOne } from '../packs/upload.ts'
import type { BuildResult } from './build.ts'

export interface Listed {
  key: string
  size: number
}

/** Every object under `feeds/` in the bucket, keys from the bucket's root. */
export function listFeeds(): Listed[] {
  let raw: string
  try {
    raw = rclone(['lsjson', '--recursive', '--files-only', '--no-modtime', '--no-mimetype', `${REMOTE}:${BUCKET}/feeds`])
  } catch (err) {
    // An empty bucket has no feeds/ folder yet.
    if (/not found|doesn't exist|directory not found/i.test((err as Error).message)) return []
    throw err
  }
  const list = JSON.parse(raw) as { Path?: unknown; Size?: unknown }[]
  return list
    .filter((o) => typeof o.Path === 'string' && typeof o.Size === 'number')
    .map((o) => ({ key: `feeds/${o.Path as string}`, size: o.Size as number }))
}

/** Copy the bucket's `feeds/` into `<work>/feeds`, refusing a folder already past the cap. */
export function pullFeeds(work: string, maxBytes: number): Listed[] {
  const listed = listFeeds()
  const total = listed.reduce((s, o) => s + o.size, 0)
  if (total > maxBytes) throw new Error(`the bucket's feeds/ already holds ${total} bytes, over the cap of ${maxBytes}`)
  mkdirSync(join(work, 'feeds'), { recursive: true })
  if (listed.length) rclone(['copy', `${REMOTE}:${BUCKET}/feeds`, join(work, 'feeds'), '--stats=0'])
  return listed
}

/** Delete one feed's dated file. Refuses any other key. */
export function removeFeedDay(key: string): void {
  if (!FEED_DAY_KEY_RE.test(key)) throw new Error(`${key} isn't a feed's dated file: not deleted`)
  rclone(['deletefile', `${REMOTE}:${BUCKET}/${key}`])
  console.log(`delete  ${key}`)
}

/** The bucket's dated files for a feed that are past KEEP_DAYS on `today`. */
export function expiredDays(listed: Listed[], feed: string, today: string): string[] {
  return listed
    .map((o) => o.key)
    .filter((k) => FEED_DAY_KEY_RE.test(k) && k.startsWith(`feeds/${feed}/`) && !isKept(k.slice(-15, -5), today))
}

/**
 * What `feeds/` in the bucket would hold after uploading `put` (from the
 * work folder) and deleting `remove`.
 */
export function bytesAfter(listed: Listed[], put: { key: string; size: number }[], remove: string[]): number {
  const sizes = new Map(listed.map((o) => [o.key, o.size]))
  for (const k of remove) sizes.delete(k)
  for (const p of put) sizes.set(p.key, p.size)
  return [...sizes.values()].reduce((s, n) => s + n, 0)
}

/**
 * Upload one feed's run: its day file, then its index; then delete its old
 * days. Refused, before anything is sent, if `feeds/` or the source's own
 * folder would pass its cap.
 */
export function pushFeed(work: string, result: BuildResult, listed: Listed[], today: string, sizeOf: (path: string) => number, maxBytes: number, sourceCap = Infinity): void {
  if (result.status === 'failed' || result.status === 'skipped') return
  const put = result.put.map((key) => ({ key, size: sizeOf(join(work, ...key.split('/'))) }))
  for (const p of put) if (!objectHeaders(p.key)) throw new Error(`${p.key} isn't a key in the bucket layout`)
  const remove = expiredDays(listed, result.feed, today)
  const after = bytesAfter(listed, put, remove)
  if (after > maxBytes) throw new Error(`feeds/ in the bucket would hold ${after} bytes, over the cap of ${maxBytes}: nothing uploaded for ${result.feed}`)
  const prefix = `feeds/${result.feed}/`
  const own = bytesAfter(listed.filter((o) => o.key.startsWith(prefix)), put, remove)
  if (own > sourceCap) throw new Error(`${prefix} in the bucket would hold ${own} bytes, over this source's cap of ${sourceCap}: nothing uploaded`)
  for (const p of put) uploadOne(join(work, ...p.key.split('/')), p.key)
  for (const key of remove) removeFeedDay(key)
}
