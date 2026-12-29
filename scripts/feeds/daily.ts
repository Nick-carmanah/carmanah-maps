// The daily job (docs/daily-fire-data.md §3): every source in FEED_SOURCES,
// fetched from its publisher, checked, written as one file per BC day plus
// an index, days past five dropped.
//
//   node scripts/feeds/daily.ts --out samples/bucket      into a folder laid out like the bucket
//                                                         (no credentials; `npm run packs:serve` serves it)
//   node scripts/feeds/daily.ts --r2 [--work <dir>]       the R2 bucket, through rclone (upload.ts's remote)
//   node scripts/feeds/daily.ts --out dist --pull <site>  the test site (deploy.yml): starts from the files
//                                                         the site serves now, writes into the built site
//
// Options: --feed <id> (one source), --force (fetch sources that aren't due
// yet), --accept-drop (write a copy that isn't believable, after a person
// has looked), --max-bytes <n> (cap on feeds/), --now <ISO time> (tests).
//
// Exits 1 if any source failed or the cap was reached: the run shows red,
// the bucket keeps what it had, and phones carry on from it (or from the
// publisher once the bucket's copy is 3 hours old).

import { appendFileSync, mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'
import { dayOf } from '../../src/lib/feeds/format.ts'
import { FEED_SOURCES } from '../../src/lib/feeds/sources.ts'
import type { FeedSource, GetJson } from '../../src/lib/feeds/source.ts'
import { buildFeed, FEEDS_MAX_BYTES, type BuildResult } from './build.ts'
import { nodeGetJson } from './get.ts'
import { pullFeed } from './pull.ts'

/**
 * One line of log, safe to print: fetched text can be in a reason, so no
 * line breaks, no GitHub workflow commands (`::`), nothing past 300 chars.
 */
export function logSafe(text: string): string {
  return text
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7e\u00a0-\u024f\u2013\u2014\u2018\u2019\u201c\u201d]/g, '?')
    .replace(/:(?=:)/g, ': ')
    .replace(/##\[/g, '# #[')
    .slice(0, 300)
}

/**
 * For the workflow (deploy.yml), in words it can act on, never fetched
 * text: `site` is `complete` when every source's site copy was read whole
 * or the site positively has none (then the run may publish), `unreadable`
 * otherwise (then it publishes nothing); `sources` is `ok` when every source
 * was updated or not due, `failed` otherwise; `refused` is `yes` when a
 * source failed because what it sent didn't look believable (the one
 * failure accept_drop takes), `no` otherwise.
 */
export function runState(results: BuildResult[]): { site: 'complete' | 'unreadable'; sources: 'ok' | 'failed'; refused: 'yes' | 'no' } {
  return {
    site: results.some((r) => r.site === 'unreadable') ? 'unreadable' : 'complete',
    sources: results.some((r) => r.status === 'failed') ? 'failed' : 'ok',
    refused: results.some((r) => r.status === 'failed' && r.refused) ? 'yes' : 'no',
  }
}

export interface RunOptions {
  root: string
  sources: FeedSource<unknown, unknown>[]
  /** One fetcher for every source (tests). By default each source gets its own, capped at its maxFetchBytes (else maxBytes). */
  get?: GetJson
  now: number
  acceptDrop?: boolean
  force?: boolean
  maxBytes?: number
  /** A site to copy each source's current files from first (the test site). */
  pull?: string
  /**
   * The site's copy has stayed unreadable and a person has looked (the
   * workflow's start_fire_data_afresh): publish without its earlier days.
   */
  startAfresh?: boolean
  /** Tries and waits for reading the site (tests). */
  pullTries?: number
  pullWaitMs?: (attempt: number) => number
  fetchImpl?: typeof fetch
  env?: Record<string, string | undefined>
  log?: (line: string) => void
}

/** Every source, one after another; one that fails doesn't stop the others. */
export async function runFeeds(opts: RunOptions): Promise<BuildResult[]> {
  const log = opts.log ?? ((line: string) => console.log(line))
  const results: BuildResult[] = []
  for (const source of opts.sources) {
    let site: BuildResult['site']
    let afresh = false
    if (opts.pull) {
      try {
        const got = await pullFeed(opts.pull, source, opts.root, { fetchImpl: opts.fetchImpl, now: opts.now, tries: opts.pullTries, waitMs: opts.pullWaitMs })
        site = got.state
        log(`${source.id}: the site's copy: ${got.state === 'copied' ? got.days.join(', ') || 'no days' : 'none yet'}`)
      } catch (err) {
        if (opts.startAfresh) {
          // Asked for by hand: the site's earlier days are let go, and today's is fetched as if there were none.
          site = 'none'
          afresh = true
          log(`${source.id}: the site's copy can't be read (${logSafe((err as Error).message)}): starting afresh, as asked, without its earlier days`)
        } else {
          // Without the site's copy there is nothing to compare with or keep: this run must not publish.
          const r: BuildResult = { feed: source.id, status: 'failed', site: 'unreadable', reason: `couldn't read the site's current copy: ${(err as Error).message}`, put: [], removed: [] }
          results.push(r)
          log(`${source.id}: FAILED: ${logSafe(r.reason!)}`)
          continue
        }
      }
    }
    const key = source.keyEnv ? opts.env?.[source.keyEnv] || undefined : undefined
    const get = opts.get ?? nodeGetJson({ maxBytes: source.maxFetchBytes ?? source.maxBytes, fetchImpl: opts.fetchImpl })
    const r: BuildResult = { ...(await buildFeed({ root: opts.root, source, get, now: opts.now, key, acceptDrop: opts.acceptDrop, force: opts.force, maxBytes: opts.maxBytes })), ...(site ? { site } : {}) }
    // Starting afresh with the publisher down too would publish a site with no fire data at all:
    // count it as the site's copy unread, so nothing is deployed and the message says so.
    if (afresh && r.status === 'failed') r.site = 'unreadable'
    results.push(r)
    if (r.status === 'failed') log(`${source.id}: FAILED, nothing changed: ${logSafe(r.reason ?? '')}`)
    else if (r.status === 'skipped') log(`${source.id}: not due yet, left as it was`)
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
      pull: { type: 'string' },
      force: { type: 'boolean' },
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
  if (!values.out === !values.r2) fail('usage: node scripts/feeds/daily.ts --out <folder> [--pull <site>] | --r2 [--work <folder>]  [--feed <id>] [--force] [--accept-drop]', 2)
  if (values.pull && (values.r2 || !/^https:\/\/[^\s]+\/$/.test(values.pull))) fail('--pull takes the site address, https://…/ ending in /, with --out', 2)
  const sources = values.feed ? [FEED_SOURCES[values.feed]].filter(Boolean) : Object.values(FEED_SOURCES)
  if (!sources.length) fail(`No source "${values.feed}". Sources: ${Object.keys(FEED_SOURCES).join(', ')}`, 2)
  const now = values.now ? Date.parse(values.now) : Date.now()
  if (Number.isNaN(now)) fail('--now must be an ISO time', 2)
  const maxBytes = values['max-bytes'] ? Number(values['max-bytes']) : FEEDS_MAX_BYTES
  if (!(maxBytes > 0)) fail('--max-bytes must be a number of bytes', 2)
  const acceptDrop = !!values['accept-drop'] || process.env.FEEDS_ACCEPT_DROP === 'true'

  try {
    let root = resolve(values.out ?? '')
    mkdirSync(root, { recursive: true })
    let listed: import('./r2.ts').Listed[] = []
    const r2 = values.r2 ? await import('./r2.ts') : null
    if (r2) {
      const { checkRemote } = await import('../packs/upload.ts')
      checkRemote()
      root = resolve(values.work ?? mkdtempSync(join(tmpdir(), 'feeds-')))
      listed = r2.pullFeeds(root, maxBytes)
      console.log(`Copied the bucket's feeds/ (${listed.length} files) to ${root}`)
    }
    const startAfresh = process.env.FEEDS_START_AFRESH === 'true'
    const results = await runFeeds({ root, sources, now, acceptDrop, force: !!values.force, maxBytes, pull: values.pull, startAfresh, env: process.env })
    if (values.pull) {
      // What the workflow acts on: our own two words, in a file beside the feeds and in the step's outputs.
      const state = runState(results)
      writeFileSync(join(root, 'state.txt'), `${state.site}\n`)
      if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `site=${state.site}\nsources=${state.sources}\nrefused=${state.refused}\n`)
      console.log(`site: ${state.site}; sources: ${state.sources}; refused: ${state.refused}`)
    }
    if (r2) {
      const { folderCap } = await import('./build.ts')
      for (const r of results) r2.pushFeed(root, r, listed, dayOf(now), (p) => statSync(p).size, maxBytes, folderCap(FEED_SOURCES[r.feed]))
    }
    const failed = results.filter((r) => r.status === 'failed')
    if (failed.length) fail(`${failed.map((r) => `${r.feed}: ${r.reason}`).join(' | ')}`)
    console.log(r2 ? 'Uploaded.' : `Written to ${root}`)
  } catch (err) {
    fail((err as Error).message)
  }
}
