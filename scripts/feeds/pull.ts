// The feeds a site serves now, copied into a folder before a run: how the
// job publishing with the test site (deploy.yml) knows the days it already
// has and the copy to compare with, with nothing stored anywhere else. Read
// like a phone reads them: the index, then each listed day, sha256-checked.

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { feedDayKey, feedIndexKey, parseFeedDoc, parseFeedIndex, sha256OfText } from '../../src/lib/feeds/format.ts'
import type { FeedSource } from '../../src/lib/feeds/source.ts'
import { nodeGetJson } from './get.ts'

/** Copy `<base>feeds/<id>/` into `<root>/feeds/<id>/`. Returns the days copied; none if the site has no copy yet. Throws if it can't tell. */
export async function pullFeed(base: string, source: FeedSource<unknown, unknown>, root: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  const res = await fetchImpl(`${base}${feedIndexKey(source.id)}`, { signal: AbortSignal.timeout(60_000) }).catch(() => {
    throw new Error(`the site's ${source.id} index: no connection`)
  })
  if (res.status === 404) {
    void res.body?.cancel().catch(() => {})
    return []
  }
  if (!res.ok) {
    void res.body?.cancel().catch(() => {})
    throw new Error(`the site's ${source.id} index: the server answered ${res.status}`)
  }
  const indexText = await res.text()
  if (indexText.length > 1024 * 1024) throw new Error(`the site's ${source.id} index is too big`)
  const index = parseFeedIndex(JSON.parse(indexText), source.id)
  // Day files: the day-file limit, not the publisher's.
  const get = nodeGetJson({ maxBytes: source.maxBytes, fetchImpl })
  // Every file read and checked before any is written: all of the site's copy, or none of it.
  const files: { day: string; text: string }[] = []
  for (const entry of index.days) {
    const text = await get.text(`${base}${feedDayKey(source.id, entry.day)}?v=${entry.sha256.slice(0, 16)}`, `the site's ${entry.day} file`)
    if (sha256OfText(text) !== entry.sha256) throw new Error(`the site's ${entry.day} file doesn't match its checksum`)
    if (parseFeedDoc(JSON.parse(text), source.id).day !== entry.day) throw new Error(`the site's ${entry.day} file is for another day`)
    files.push({ day: entry.day, text })
  }
  const dir = join(root, 'feeds', source.id)
  mkdirSync(dir, { recursive: true })
  for (const f of files) writeFileSync(join(dir, `${f.day}.json`), f.text)
  writeFileSync(join(dir, 'index.json'), indexText)
  return files.map((f) => f.day)
}
