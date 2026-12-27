// The daily job (docs/daily-fire-data.md §3): every source in FEED_SOURCES,
// fetched from its publisher, checked, written as one file per BC day plus
// an index, days past five dropped.
//
//   node scripts/feeds/daily.ts --out samples/bucket      into a folder laid out like the bucket
//                                                         (no credentials; `npm run packs:serve` serves it)
//   node scripts/feeds/daily.ts --r2 [--work <dir>]       the R2 bucket, through rclone (upload.ts's remote)
//
// Options: --feed <id> (one source), --accept-drop (write a copy that isn't
// believable, after a person has looked), --max-bytes <n> (cap on feeds/),
// --now <ISO time> (tests).
//
// Exits 1 if any source failed or the cap was reached: the run shows red,
// the bucket keeps what it had, and phones carry on from it (or from the
// publisher once the bucket's copy is 3 hours old).

import { mkdtempSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { dayOf } from '../../src/lib/feeds/format.ts'
import { FEED_SOURCES } from '../../src/lib/feeds/sources.ts'
import type { FeedSource, GetJson } from '../../src/lib/feeds/source.ts'
import { buildFeed, FEEDS_MAX_BYTES, type BuildResult } from './build.ts'
import { nodeGetJson } from './get.ts'

/**
 * One line of log, safe to print: fetched text can be in a reason, so no
 * line breaks, no GitHub workflow commands (`::`), nothing past 300 chars.
 */
export function logSafe(text: string): string {
  return text
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7e\u00a0-\u024f\u2013\u2014\u2018\u2019\u201c\u201d]/g, '?')
    .replace(/::/g, ': :')
    .slice(0, 300)
}

export interface RunOptions {
  root: string
  sources: FeedSource<unknown, unknown>[]
  get: GetJson
  now: number
  acceptDrop?: boolean
  maxBytes?: number
  env?: Record<string, string | undefined>
  log?: (line: string) => void
}

/** Every source, one after another; one that fails doesn't stop the others. */
export async function runFeeds(opts: RunOptions): Promise<BuildResult[]> {
  const log = opts.log ?? ((line: string) => console.log(line))
  const results: BuildResult[] = []
  for (const source of opts.sources) {
    const key = source.keyEnv ? opts.env?.[source.keyEnv] || undefined : undefined
    const r = await buildFeed({ root: opts.root, source, get: opts.get, now: opts.now, key, acceptDrop: opts.acceptDrop, maxBytes: opts.maxBytes })
    results.push(r)
    if (r.status === 'failed') log(`${source.id}: FAILED, nothing changed: ${logSafe(r.reason ?? '')}`)
    else log(`${source.id}: ${r.status === 'written' ? 'new copy' : 'unchanged'} for ${dayOf(opts.now)} (${r.bytes} bytes)${r.removed.length ? `; dropped ${r.removed.join(', ')}` : ''}`)
  }
  return results
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: {
      out: { type: 'string' },
      r2: { type: 'boolean' },
      work: { type: 'string' },
      feed: { type: 'string' },
      now: { type: 'string' },
      'accept-drop': { type: 'boolean' },
      'max-bytes': { type: 'string' },
    },
  })
  const fail = (msg: string, code = 1) => {
    console.error(logSafe(msg))
    if (process.env.GITHUB_ACTIONS === 'true') console.log(`::error title=Daily feeds::${logSafe(msg).replace(/%/g, '%25')}`)
    process.exit(code)
  }
  if (!values.out === !values.r2) fail('usage: node scripts/feeds/daily.ts --out <folder> | --r2 [--work <folder>]  [--feed <id>] [--accept-drop]', 2)
  const sources = values.feed ? [FEED_SOURCES[values.feed]].filter(Boolean) : Object.values(FEED_SOURCES)
  if (!sources.length) fail(`No source "${values.feed}". Sources: ${Object.keys(FEED_SOURCES).join(', ')}`, 2)
  const now = values.now ? Date.parse(values.now) : Date.now()
  if (Number.isNaN(now)) fail('--now must be an ISO time', 2)
  const maxBytes = values['max-bytes'] ? Number(values['max-bytes']) : FEEDS_MAX_BYTES
  if (!(maxBytes > 0)) fail('--max-bytes must be a number of bytes', 2)
  const acceptDrop = !!values['accept-drop'] || process.env.FEEDS_ACCEPT_DROP === 'true'

  try {
    let root = resolve(values.out ?? '')
    let listed: import('./r2.ts').Listed[] = []
    const r2 = values.r2 ? await import('./r2.ts') : null
    if (r2) {
      const { checkRemote } = await import('../packs/upload.ts')
      checkRemote()
      root = resolve(values.work ?? mkdtempSync(join(tmpdir(), 'feeds-')))
      listed = r2.pullFeeds(root, maxBytes)
      console.log(`Copied the bucket's feeds/ (${listed.length} files) to ${root}`)
    }
    const results = await runFeeds({ root, sources, get: nodeGetJson(), now, acceptDrop, maxBytes, env: process.env })
    if (r2) {
      for (const r of results) r2.pushFeed(root, r, listed, dayOf(now), (p) => statSync(p).size, maxBytes)
    }
    const failed = results.filter((r) => r.status === 'failed')
    if (failed.length) fail(`${failed.map((r) => `${r.feed}: ${r.reason}`).join(' | ')}`)
    console.log(r2 ? 'Uploaded.' : `Written to ${root}`)
  } catch (err) {
    fail((err as Error).message)
  }
}
