// The feeds a site serves now, copied into a folder before a run: how the
// job publishing with the test site (deploy.yml) knows the days it already
// has and the copy to compare with, with nothing stored anywhere else.
//
// Two answers only: the site's copy, whole, or the site positively has none
// (its index answers 404). Anything else (a timeout, a 5xx, a file that
// won't read) is tried again, and after that is an error: the run then
// publishes nothing, so a passing failure can never take earlier days off
// the site.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { dayOf, feedDayKey, feedIndexKey, feedIndexText, isKept, parseFeedDoc, parseFeedIndex, sha256OfText } from '../../src/lib/feeds/format.ts'
import type { FeedSource } from '../../src/lib/feeds/source.ts'
import { indexOf } from './build.ts'
import { nodeGetJson } from './get.ts'

export type PullOutcome = { state: 'copied'; days: string[] } | { state: 'none' }

export interface PullOptions {
  fetchImpl?: typeof fetch
  /** Tries in all, and the waits between them. */
  tries?: number
  waitMs?: (attempt: number) => number
  now?: number
}

const INDEX_MAX_BYTES = 1024 * 1024

/** One go at copying the site's feed. Throws if it can't tell. */
async function pullOnce(base: string, source: FeedSource<unknown, unknown>, root: string, fetchImpl: typeof fetch, now: number, attempt: number): Promise<PullOutcome> {
  // A cache-buster on the index too: GitHub Pages' cache keeps a file 10 minutes.
  const bust = `${now}-${attempt}`
  const res = await fetchImpl(`${base}${feedIndexKey(source.id)}?t=${bust}`, { signal: AbortSignal.timeout(60_000) }).catch(() => {
    throw new Error(`the site's ${source.id} index: no connection`)
  })
  if (res.status === 404) {
    void res.body?.cancel().catch(() => {})
    return { state: 'none' }
  }
  if (!res.ok) {
    void res.body?.cancel().catch(() => {})
    throw new Error(`the site's ${source.id} index: the server answered ${res.status}`)
  }
  const indexText = await res.text()
  if (indexText.length > INDEX_MAX_BYTES) throw new Error(`the site's ${source.id} index is too big`)
  const index = parseFeedIndex(JSON.parse(indexText), source.id)
  // Day files: the day-file limit, not the publisher's.
  const get = nodeGetJson({ maxBytes: source.maxBytes, fetchImpl })
  const today = dayOf(now)
  // Every file read and checked before any is written: all of the site's copy, or none of it.
  const files: { day: string; text: string }[] = []
  for (const entry of index.days) {
    if (!isKept(entry.day, today)) continue // past five days: this run drops it anyway
    const url = `${base}${feedDayKey(source.id, entry.day)}`
    let text = await get.text(`${url}?v=${entry.sha256.slice(0, 16)}`, `the site's ${entry.day} file`)
    if (sha256OfText(text) !== entry.sha256) {
      // An index and a day file from either side of a deploy (one cached, one not): the file is the
      // truth, if it reads whole. Asked once more past any cache.
      text = await get.text(`${url}?t=${bust}`, `the site's ${entry.day} file`)
    }
    const doc = parseFeedDoc(JSON.parse(text), source.id)
    if (doc.day !== entry.day) throw new Error(`the site's ${entry.day} file is for another day`)
    source.parse(doc.data)
    files.push({ day: entry.day, text })
  }
  const dir = join(root, 'feeds', source.id)
  mkdirSync(dir, { recursive: true })
  for (const f of files) writeFileSync(join(dir, `${f.day}.json`), f.text)
  // The index of what was copied, with the site's last check: sizes and checksums are the files' own.
  writeFileSync(join(dir, 'index.json'), feedIndexText(indexOf(dir, source.id, Date.parse(index.checkedAt))))
  return { state: 'copied', days: files.map((f) => f.day) }
}

/** Copy `<base>feeds/<id>/` into `<root>/feeds/<id>/`, trying again after a passing failure. Throws if the site still can't be read. */
export async function pullFeed(base: string, source: FeedSource<unknown, unknown>, root: string, opts: PullOptions = {}): Promise<PullOutcome> {
  const fetchImpl = opts.fetchImpl ?? fetch
  const tries = opts.tries ?? 3
  const wait = opts.waitMs ?? ((attempt: number) => 15_000 * attempt)
  let last: unknown
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      return await pullOnce(base, source, root, fetchImpl, opts.now ?? Date.now(), attempt)
    } catch (err) {
      last = err
      if (attempt < tries) await new Promise((ok) => setTimeout(ok, wait(attempt)))
    }
  }
  throw new Error(`${(last as Error)?.message ?? 'unreadable'} (tried ${tries} times)`)
}
