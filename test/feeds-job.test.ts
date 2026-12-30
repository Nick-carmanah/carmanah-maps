/**
 * The daily job (scripts/feeds/): one file per BC day plus an index, days
 * past five dropped, and nothing changed when a fetch fails, comes back
 * broken, isn't believable or would pass the size cap. Run against a
 * made-up BC Wildfire Service (test/helpers/fake-bcws.ts) into a temporary
 * folder laid out like the bucket, which the local stand-in server serves.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildFeed, folderBytes } from '../scripts/feeds/build'
import { logSafe, runFeeds, runState } from '../scripts/feeds/daily'
import { pullFeed } from '../scripts/feeds/pull'
import { spawnSync } from 'node:child_process'
import { nodeGetJson } from '../scripts/feeds/get'
import { RCLONE_STANDIN } from './helpers/rclone-standin.ts'
import { bytesAfter, expiredDays, pushFeed, removeFeedDay } from '../scripts/feeds/r2'
import { objectHeaders } from '../scripts/packs/layout'
import { startServer } from '../scripts/packs/serve-local'
import { firesSource } from '../src/lib/feeds/fires'
import { parseFeedDoc, parseFeedIndex, sha256OfText } from '../src/lib/feeds/format'
import type { FeedSource } from '../src/lib/feeds/source'
import { fakeBcws, fakeFires } from './helpers/fake-bcws'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
function bucket(): string {
  const d = mkdtempSync(join(tmpdir(), 'feeds-test-'))
  dirs.push(d)
  return d
}

/** Every file under a folder, with its bytes: to show a run changed nothing. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      if (statSync(p).isDirectory()) walk(p)
      else out[p.slice(root.length + 1)] = readFileSync(p, 'latin1')
    }
  }
  walk(root)
  return out
}

const source = firesSource as FeedSource<unknown, unknown>
/** Noon in BC on a day in December 2026 (`d` = day of the month). */
const noon = (d: number) => Date.parse(`2026-12-${String(d).padStart(2, '0')}T20:00:00Z`)

async function run(root: string, bcws: ReturnType<typeof fakeBcws>, now: number, extra: Partial<Parameters<typeof buildFeed>[0]> = {}) {
  return buildFeed({ root, source, get: nodeGetJson({ fetchImpl: bcws.fetch as typeof fetch }), now, ...extra })
}

describe('one run', () => {
  it('writes today’s file and an index that names it, its size and its sha256', async () => {
    const root = bucket()
    const r = await run(root, fakeBcws(fakeFires(12, { perimeters: 4 })), noon(20))
    expect(r).toMatchObject({ feed: 'fires', status: 'written', put: ['feeds/fires/2026-12-20.json', 'feeds/fires/index.json'], removed: [] })
    const text = readFileSync(join(root, 'feeds/fires/2026-12-20.json'), 'utf8')
    const doc = parseFeedDoc(JSON.parse(text), 'fires')
    expect(doc.fetchedAt).toBe('2026-12-20T20:00:00Z')
    expect((doc.data as { points: { features: unknown[] } }).points.features).toHaveLength(12)
    expect(doc.credit).toMatch(/Open Government Licence – British Columbia/)
    const index = parseFeedIndex(JSON.parse(readFileSync(join(root, 'feeds/fires/index.json'), 'utf8')), 'fires')
    expect(index.days).toEqual([{ day: '2026-12-20', bytes: Buffer.byteLength(text), sha256: sha256OfText(text), fetchedAt: '2026-12-20T20:00:00Z' }])
    expect(index.checkedAt).toBe('2026-12-20T20:00:00Z')
  })

  it('the same data an hour later: the day file stays as it was, only the index says it was checked', async () => {
    const root = bucket()
    const bcws = fakeBcws(fakeFires(12, { perimeters: 4 }))
    await run(root, bcws, noon(20))
    const before = readFileSync(join(root, 'feeds/fires/2026-12-20.json'), 'utf8')
    const r = await run(root, bcws, noon(20) + 3600_000)
    expect(r.status).toBe('unchanged')
    expect(r.put).toEqual(['feeds/fires/index.json'])
    expect(readFileSync(join(root, 'feeds/fires/2026-12-20.json'), 'utf8')).toBe(before)
    expect(parseFeedIndex(JSON.parse(readFileSync(join(root, 'feeds/fires/index.json'), 'utf8')), 'fires').checkedAt).toBe('2026-12-20T21:00:00Z')
  })
})

describe('five days, and only its own files', () => {
  it('a week of runs leaves the last five days; everything else in the bucket stays as it was', async () => {
    const root = bucket()
    // Things that aren't the job's: the map catalog, a pack, another feed, and odd files in its own folder.
    const others: Record<string, string> = {
      'catalog.json': '{"format":"carmanah-catalog"}',
      'packs/c40983-20261118/pack.json': '{"id":"c40983-20261118"}',
      'feeds/heat/2026-11-01.json': 'another feed’s old day',
      'feeds/fires/notes.txt': 'kept',
      'feeds/fires/2026-11-01.json.bak': 'kept',
    }
    for (const [k, v] of Object.entries(others)) {
      mkdirSync(join(root, k, '..'), { recursive: true })
      writeFileSync(join(root, k), v)
    }
    const fires = fakeFires(10, { perimeters: 3 })
    const bcws = fakeBcws(fires)
    const removed: string[] = []
    for (let d = 18; d <= 24; d++) {
      fires[0].ha = d // a fire grows a little each day
      removed.push(...(await run(root, bcws, noon(d))).removed)
    }
    expect(removed).toEqual(['feeds/fires/2026-12-18.json', 'feeds/fires/2026-12-19.json'])
    expect(readdirSync(join(root, 'feeds/fires')).sort()).toEqual([
      '2026-11-01.json.bak', '2026-12-20.json', '2026-12-21.json', '2026-12-22.json', '2026-12-23.json', '2026-12-24.json', 'index.json', 'notes.txt',
    ])
    for (const [k, v] of Object.entries(others)) expect(readFileSync(join(root, k), 'utf8')).toBe(v)
    const index = parseFeedIndex(JSON.parse(readFileSync(join(root, 'feeds/fires/index.json'), 'utf8')), 'fires')
    expect(index.days.map((d) => d.day)).toEqual(['2026-12-24', '2026-12-23', '2026-12-22', '2026-12-21', '2026-12-20'])
  })
})

describe('fails closed: the earlier files stay, and the run says why', () => {
  async function seeded() {
    const root = bucket()
    await run(root, fakeBcws(fakeFires(40, { perimeters: 8 })), noon(20))
    return { root, before: snapshot(root) }
  }

  it('the service down, an error answered as 200, an answer that came back empty by mistake', async () => {
    const { root, before } = await seeded()
    for (const trouble of ['http-500', 'error-json', 'empty'] as const) {
      const r = await run(root, fakeBcws(fakeFires(40, { perimeters: 8 }), { trouble }), noon(20) + 3600_000)
      expect(r.status, trouble).toBe('failed')
      expect(r.put).toEqual([])
      expect(r.reason).toMatch(/couldn't fetch from BC Wildfire Service/)
      expect(snapshot(root), trouble).toEqual(before)
    }
  })

  it('a view being rebuilt (no fires, count 0) an hour after 40: not believable, unless a person says so', async () => {
    const { root, before } = await seeded()
    const gone = fakeBcws(fakeFires(40), { trouble: 'gone' })
    const r = await run(root, gone, noon(20) + 3600_000)
    expect(r.status).toBe('failed')
    expect(r.reason).toBe('not believable, so nothing was changed: BC Wildfire Service listed no fires, where it listed 40 1 h before')
    // The workflow is told it was refused, not unreachable: accept_drop is what takes it.
    expect(runState([r])).toEqual({ site: 'complete', sources: 'failed', refused: 'yes' })
    expect(snapshot(root)).toEqual(before)
    // After checking BCWS's own map: the workflow's "accept_drop".
    expect((await run(root, gone, noon(20) + 2 * 3600_000, { acceptDrop: true })).status).toBe('written')
  })

  it('a day file over the source’s limit, or feeds/ over the cap: nothing written', async () => {
    const { root, before } = await seeded()
    const big = { ...source, maxBytes: 1000 }
    const r1 = await buildFeed({ root, source: big, get: nodeGetJson({ fetchImpl: fakeBcws(fakeFires(41, { perimeters: 8 })).fetch as typeof fetch }), now: noon(21) })
    expect(r1.status).toBe('failed')
    expect(r1.reason).toMatch(/over this source's 1000/)
    const r2 = await run(root, fakeBcws(fakeFires(41, { perimeters: 8 })), noon(21), { maxBytes: folderBytes(root) + 500 })
    expect(r2.status).toBe('failed')
    expect(r2.reason).toMatch(/over the cap/)
    expect(snapshot(root)).toEqual(before)
  })

  it('one source failing doesn’t stop another', async () => {
    const root = bucket()
    const other: FeedSource<unknown, unknown> = {
      id: 'test-other',
      name: 'test data',
      publisher: 'Made-up Agency',
      credit: 'Made-up',
      fetchDirect: async () => ({ n: 1 }),
      parse: (raw) => raw,
      implausible: () => null,
      history: (d) => d,
      parseHistory: (d) => d,
      maxBytes: 1000,
    }
    const lines: string[] = []
    const results = await runFeeds({ root, sources: [source, other], get: nodeGetJson({ fetchImpl: fakeBcws([], { trouble: 'http-500' }).fetch as typeof fetch }), now: noon(20), log: (l) => lines.push(l) })
    expect(results.map((r) => r.status)).toEqual(['failed', 'written'])
    expect(readdirSync(join(root, 'feeds/test-other')).sort()).toEqual(['2026-12-20.json', 'index.json'])
    expect(lines[0]).toMatch(/^fires: FAILED, nothing changed/)
  })
})

describe('keys and what reaches the log', () => {
  it('a source with a publisher key: refused without it; the key never appears in an error', async () => {
    const root = bucket()
    const keyed: FeedSource<unknown, unknown> = {
      id: 'test-keyed', name: 'keyed', publisher: 'Made-up Agency', credit: '', keyEnv: 'TEST_MADEUP_KEY',
      fetchDirect: async (get, key) => get(`https://example.test/data?key=${key}`, 'made-up data'),
      parse: (raw) => raw, implausible: () => null, history: (d) => d, parseHistory: (d) => d, maxBytes: 1000,
    }
    const down = nodeGetJson({ fetchImpl: (async () => new Response('no', { status: 403 })) as typeof fetch })
    const r0 = await runFeeds({ root, sources: [keyed], get: down, now: noon(20), env: {}, log: () => {} })
    expect(r0[0].reason).toBe("the publisher's key isn't set (TEST_MADEUP_KEY)")
    const lines: string[] = []
    const r1 = await runFeeds({ root, sources: [keyed], get: down, now: noon(20), env: { TEST_MADEUP_KEY: 'SECRET-123' }, log: (l) => lines.push(l) })
    expect(r1[0].status).toBe('failed')
    expect(JSON.stringify([r1, lines])).not.toContain('SECRET-123')
    expect(JSON.stringify([r1, lines])).not.toContain('example.test')
  })

  it('fetched text is made safe to print: one line, no workflow commands', () => {
    expect(logSafe('bad\n::add-mask::x\r\n::error::y')).toBe('bad : :add-mask: :x : :error: :y')
    expect(logSafe('a:::b ##[group]c')).not.toMatch(/::|##\[/)
    expect(logSafe('x'.repeat(1000))).toHaveLength(300)
  })

  it('answers are capped in size, and must be JSON', async () => {
    const big = nodeGetJson({ maxBytes: 100, fetchImpl: (async () => new Response('x'.repeat(1000))) as typeof fetch })
    await expect(big('https://example.test/', 'test')).rejects.toThrow(/passed the 100 bytes/)
    const declared = nodeGetJson({ maxBytes: 100, fetchImpl: (async () => new Response('{}', { headers: { 'content-length': '5000' } })) as typeof fetch })
    await expect(declared('https://example.test/', 'test')).rejects.toThrow(/5000 bytes/)
    const html = nodeGetJson({ fetchImpl: (async () => new Response('<html>')) as typeof fetch })
    await expect(html('https://example.test/', 'test')).rejects.toThrow(/isn't JSON/)
  })
})

describe('the bucket', () => {
  it('its layout has the feed keys, short-cached and rewritable; nothing else under feeds/', () => {
    expect(objectHeaders('feeds/fires/index.json')).toEqual({ contentType: 'application/json', cacheControl: 'public, max-age=60', immutable: false })
    expect(objectHeaders('feeds/fires/2026-12-26.json')).toEqual({ contentType: 'application/json', cacheControl: 'public, max-age=300', immutable: false })
    for (const key of ['feeds/fires/notes.json', 'feeds/Fires/index.json', 'feeds/fires/../catalog.json', 'feeds/index.json']) expect(objectHeaders(key), key).toBeNull()
  })

  it('deleting can only name a feed’s dated files', () => {
    for (const key of ['catalog.json', 'feeds/fires/index.json', 'packs/c1-20261201/pack.json', 'basemap/bc/x.pmtiles', 'feeds/fires/../catalog.json', 'feeds/fires/2026-12-01.json --dry-run']) {
      expect(() => removeFeedDay(key), key).toThrow(/not deleted/)
    }
    const listed = [
      { key: 'feeds/fires/2026-12-18.json', size: 5 },
      { key: 'feeds/fires/2026-12-20.json', size: 5 },
      { key: 'feeds/fires/index.json', size: 1 },
      { key: 'feeds/heat/2026-12-01.json', size: 5 },
      { key: 'feeds/fires/old-notes.json', size: 5 },
    ]
    expect(expiredDays(listed, 'fires', '2026-12-24')).toEqual(['feeds/fires/2026-12-18.json'])
    expect(bytesAfter(listed, [{ key: 'feeds/fires/2026-12-24.json', size: 7 }, { key: 'feeds/fires/index.json', size: 2 }], ['feeds/fires/2026-12-18.json'])).toBe(5 + 2 + 5 + 5 + 7)
  })

  it('an upload that would pass the cap is refused before anything is sent', () => {
    const root = bucket()
    mkdirSync(join(root, 'feeds/fires'), { recursive: true })
    writeFileSync(join(root, 'feeds/fires/2026-12-24.json'), 'x'.repeat(600))
    writeFileSync(join(root, 'feeds/fires/index.json'), 'x')
    const result = { feed: 'fires', status: 'written' as const, put: ['feeds/fires/2026-12-24.json', 'feeds/fires/index.json'], removed: [] }
    expect(() => pushFeed(root, result, [{ key: 'feeds/heat/2026-12-24.json', size: 500 }], '2026-12-24', (p) => statSync(p).size, 1000)).toThrow(/over the cap of 1000: nothing uploaded/)
  })

  it('the local stand-in serves the job’s files as the bucket will', async () => {
    const root = bucket()
    await run(root, fakeBcws(fakeFires(3, { perimeters: 1 })), noon(20))
    const server = await startServer({ root, port: 0, policy: [{ AllowedOrigins: ['*'], AllowedMethods: ['GET', 'HEAD'], AllowedHeaders: ['*'] }] })
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
      const index = await fetch(`${base}feeds/fires/index.json`)
      expect(index.headers.get('cache-control')).toBe('public, max-age=60')
      const sha = parseFeedIndex(await index.json(), 'fires').days[0].sha256
      const day = await fetch(`${base}feeds/fires/2026-12-20.json?v=${sha.slice(0, 16)}`)
      expect(sha256OfText(await day.text())).toBe(sha)
    } finally {
      server.close()
    }
  })
})

describe('the workflow', () => {
  const wf = readFileSync(join(import.meta.dirname, '../.github/workflows/daily-feeds.yml'), 'utf8')
  const lines = wf.split('\n')

  it('runs on a schedule or by hand only, reads nothing but the repo, and is off until turned on', () => {
    const on = wf.slice(wf.indexOf('\non:'), wf.indexOf('\npermissions:'))
    expect([...on.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1])).toEqual(['schedule', 'workflow_dispatch'])
    expect(wf).toMatch(/\npermissions:\n {2}contents: read\n\n/)
    expect(wf).toContain("if: vars.FEEDS_ENABLED == 'true'")
    expect(wf).toContain('persist-credentials: false')
  })

  it('pins actions the way the other workflows do', () => {
    const others = ['deploy.yml', 'pr-check.yml'].map((f) => readFileSync(join(import.meta.dirname, '../.github/workflows', f), 'utf8')).join('\n')
    const pinned = new Set([...others.matchAll(/uses: (\S+)/g)].map((m) => m[1]))
    const uses = [...wf.matchAll(/uses: (\S+)/g)].map((m) => m[1])
    expect(uses.length).toBeGreaterThan(0)
    for (const u of uses) expect(pinned, u).toContain(u)
  })

  it('installs rclone pinned (the version the tests’ stand-in is), checked against its SHA-256 before it is installed or run; never Ubuntu’s 1.60.1', () => {
    // Ubuntu's rclone 1.60.1 followed each upload with a HEAD naming the version id R2 hands back; R2 answers that
    // 501 NotImplemented, so every upload logged a failed first try. rclone 1.61.0: "Ignore versionIDs from uploads
    // unless using --s3-versions".
    expect(wf).not.toMatch(/apt(-get)? install[^\n]*rclone/)
    const step = wf.slice(wf.indexOf('- name: Install rclone'), wf.indexOf('- name: Fetch, check and upload'))
    const version = /\n {10}PIN_VERSION: (v(\d+)\.(\d+)\.(\d+))\n/.exec(step)
    expect(version).not.toBeNull()
    const [, tag, major, minor] = version!
    expect(Number(major) > 1 || Number(minor) >= 61, tag).toBe(true)
    // The same rclone the tests model (test/helpers/rclone-standin.ts), so what they prove holds for the job.
    expect(RCLONE_STANDIN).toContain(`rclone ${tag} (stand-in)`)
    expect(step).toMatch(/\n {10}PIN_SHA256: [0-9a-f]{64}\n/)
    expect(step).toContain('https://github.com/rclone/rclone/releases/download/$PIN_VERSION/rclone-$PIN_VERSION-linux-amd64.zip')
    const checked = step.indexOf('sha256sum --check --strict -')
    const installed = step.indexOf('sudo install -m 0755')
    const ran = step.indexOf('rclone version')
    expect(checked).toBeGreaterThan(0)
    expect(installed).toBeGreaterThan(checked)
    expect(ran).toBeGreaterThan(installed)
    // No secret reaches this step; it runs before the one that has them.
    expect(step).not.toContain('secrets.')
    expect(wf.indexOf('- name: Install rclone')).toBeLessThan(wf.indexOf('RCLONE_CONFIG_CARMANAH_R2_ACCESS_KEY_ID'))
  })

  it('no RCLONE_ variable where rclone runs but the remote’s own config: rclone reads every RCLONE_<FLAG> as that flag', () => {
    // #73 set RCLONE_VERSION for its own use in the install step; `rclone version` took it as --version and died
    // ("CRITICAL: Invalid value when setting --version from environment variable"), so the job never uploaded.
    // RCLONE_CONFIG_<REMOTE>_<KEY> is a remote's configuration, not a flag: only the upload step's carmanah_r2 ones.
    const envOf = (part: string) => [...part.matchAll(/^ +([A-Z][A-Z0-9_]*): /gm)].map((m) => m[1])
    // Anywhere outside a step (workflow or job env) would reach every step.
    const beforeSteps = wf.slice(0, wf.indexOf('    steps:'))
    expect(envOf(beforeSteps).filter((n) => n.startsWith('RCLONE_'))).toEqual([])
    const steps = wf.slice(wf.indexOf('    steps:')).split(/\n(?= {6}- )/)
    const runsRclone = steps.filter((step) => /\brclone\b|scripts\/feeds\/daily\.ts|scripts\/packs\//.test(step.replace(/^ *#.*$/gm, '')))
    expect(runsRclone.length).toBeGreaterThanOrEqual(2)
    const found = runsRclone.flatMap(envOf).filter((n) => n.startsWith('RCLONE_'))
    expect(found.filter((n) => !/^RCLONE_CONFIG_CARMANAH_R2_[A-Z_]+$/.test(n))).toEqual([])
    expect(found.sort()).toEqual(
      ['ACCESS_KEY_ID', 'ENDPOINT', 'PROVIDER', 'SECRET_ACCESS_KEY', 'TYPE'].map((k) => `RCLONE_CONFIG_CARMANAH_R2_${k}`),
    )
  })

  it('secrets only as environment for rclone; nothing ${{ }} inside a command', () => {
    const secretLines = lines.filter((l) => l.includes('secrets.'))
    expect(secretLines.length).toBe(3)
    for (const l of secretLines) expect(l).toMatch(/^ {10}RCLONE_CONFIG_CARMANAH_R2_[A-Z_]+: \$\{\{ secrets\.R2_[A-Z_]+ \}\}$/)
    for (const l of lines.filter((l) => /^\s+(- )?run:/.test(l))) expect(l).not.toContain('${{')
  })
})

/** A made-up source of CSV files, as a heat-detection source would be: job only, several files a fetch. */
function csvSource(files: string[], extra: Partial<FeedSource<unknown, unknown>> = {}): FeedSource<unknown, unknown> {
  return {
    id: 'test-csv',
    name: 'test detections',
    publisher: 'Made-up Agency',
    credit: 'Made-up Agency',
    phoneFetch: false,
    fetchDirect: async (get) => ({ rows: (await Promise.all(files.map((u, i) => get.text(u, `file ${i}`)))).flatMap((t) => t.trim().split('\n').slice(1)) }),
    parse: (raw) => raw,
    implausible: () => null,
    history: (d) => d,
    parseHistory: (d) => d,
    maxBytes: 10_000,
    ...extra,
  }
}
const csvServer = (rows: Record<string, number>) =>
  (async (input: RequestInfo | URL) => {
    const name = new URL(String(input)).pathname.slice(1)
    const n = rows[name] ?? 0
    return new Response(['lat,lon,frp', ...Array.from({ length: n }, (_, i) => `50.${i},-121.${i},${i}`)].join('\n'), { headers: { 'content-type': 'text/csv' } })
  }) as typeof fetch

describe('each source on its own terms', () => {
  it('text files, several in one fetch, each answer capped at the source’s own maxBytes', async () => {
    const root = bucket()
    const files = ['https://example.test/a.csv', 'https://example.test/b.csv', 'https://example.test/c.csv']
    const ok = await runFeeds({ root, sources: [csvSource(files)], now: noon(20), fetchImpl: csvServer({ 'a.csv': 3, 'b.csv': 2, 'c.csv': 1 }), log: () => {} })
    expect(ok[0].status).toBe('written')
    const doc = parseFeedDoc(JSON.parse(readFileSync(join(root, 'feeds/test-csv/2026-12-20.json'), 'utf8')), 'test-csv')
    expect((doc.data as { rows: string[] }).rows).toHaveLength(6)
    // One file of many MB on a bad day: over this source's cap, so nothing changes.
    const big = await runFeeds({ root, sources: [csvSource(files)], now: noon(21), fetchImpl: csvServer({ 'a.csv': 3, 'b.csv': 2000, 'c.csv': 1 }), log: () => {} })
    expect(big[0]).toMatchObject({ status: 'failed' })
    expect(big[0].reason).toMatch(/file 1: the answer passed the 10000 bytes/)
    // A source whose publisher's files are bigger than its day files: its own cap for an answer.
    const roomy = await runFeeds({ root, sources: [csvSource(files, { maxFetchBytes: 100_000 })], now: noon(21), fetchImpl: csvServer({ 'a.csv': 3, 'b.csv': 2000, 'c.csv': 1 }), log: () => {} })
    expect(roomy[0].reason).toMatch(/today's file would be \d+ bytes, over this source's 10000/)
  })

  it('as often as the source asks; a source not due is left exactly as it was; --force runs it anyway', async () => {
    const root = bucket()
    // Every 3 hours, except hourly from May to October (fire season).
    const src = csvSource(['https://example.test/a.csv'], { jobEveryMinutes: (now) => ([4, 5, 6, 7, 8, 9].includes(new Date(now).getUTCMonth()) ? 60 : 180) })
    const run = (at: number, force = false) => runFeeds({ root, sources: [src], now: at, force, fetchImpl: csvServer({ 'a.csv': 1 }), log: () => {} })
    const winter = Date.parse('2026-12-20T20:17:00Z')
    expect((await run(winter))[0].status).toBe('written')
    const before = snapshot(root)
    expect((await run(winter + 3600_000))[0]).toMatchObject({ status: 'skipped', put: [], removed: [] })
    expect((await run(winter + 2 * 3600_000 - 4 * 60_000))[0].status).toBe('skipped')
    expect(snapshot(root)).toEqual(before)
    expect((await run(winter + 3600_000, true))[0].status).toBe('unchanged')
    expect((await run(winter + 4 * 3600_000 - 5 * 60_000))[0].status).toBe('unchanged') // a run 5 minutes early still counts
    const summer = Date.parse('2027-07-20T20:17:00Z')
    expect((await run(summer))[0].status).toBe('written')
    expect((await run(summer + 3600_000 - 3 * 60_000))[0].status).toBe('unchanged')
  })

  it('each source’s own folder has a cap of its own', async () => {
    const root = bucket()
    const src = csvSource(['https://example.test/a.csv'], { maxFolderBytes: 300 })
    const r = await runFeeds({ root, sources: [src], now: noon(20), fetchImpl: csvServer({ 'a.csv': 2 }), log: () => {} })
    expect(r[0].status).toBe('failed')
    expect(r[0].reason).toMatch(/feeds\/test-csv\/ would hold \d+ bytes, over this source's cap of 300/)
    expect(snapshot(root)).toEqual({})
  })

  it('the credit travels with each copy', async () => {
    const root = bucket()
    const src = csvSource(['https://example.test/a.csv'], { creditOf: (d) => `Made-up Agency, ${(d as { rows: string[] }).rows.length} rows` })
    await runFeeds({ root, sources: [src], now: noon(20), fetchImpl: csvServer({ 'a.csv': 4 }), log: () => {} })
    expect(parseFeedDoc(JSON.parse(readFileSync(join(root, 'feeds/test-csv/2026-12-20.json'), 'utf8')), 'test-csv').credit).toBe('Made-up Agency, 4 rows')
  })
})

describe('published with the test site', () => {
  it('starts from the files the site serves now, adds today, keeps five days, and compares with the site’s copy', async () => {
    const site = bucket()
    const fires = fakeFires(40, { perimeters: 8 })
    for (const d of [17, 18, 19, 20, 21]) await run(site, fakeBcws(fires), noon(d))
    const server = await startServer({ root: site, port: 0, policy: [{ AllowedOrigins: ['*'], AllowedMethods: ['GET', 'HEAD'], AllowedHeaders: ['*'] }] })
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
      const dist = bucket()
      const lines: string[] = []
      const r = await runFeeds({ root: dist, sources: [source], pull: base, get: nodeGetJson({ fetchImpl: fakeBcws(fires).fetch as typeof fetch }), now: noon(22), log: (l) => lines.push(l) })
      // The 17th is past five days on the 22nd: not copied, so not published again.
      expect(r[0]).toMatchObject({ status: 'written', site: 'copied' })
      expect(lines[0]).toBe("fires: the site's copy: 2026-12-21, 2026-12-20, 2026-12-19, 2026-12-18")
      expect(readdirSync(join(dist, 'feeds/fires')).sort()).toEqual(['2026-12-18.json', '2026-12-19.json', '2026-12-20.json', '2026-12-21.json', '2026-12-22.json', 'index.json'])
      expect(readFileSync(join(dist, 'feeds/fires/2026-12-21.json'), 'utf8')).toBe(readFileSync(join(site, 'feeds/fires/2026-12-21.json'), 'utf8'))
      // The site's copy is the one compared with: a sudden "no fires" isn't believed.
      const gone = await runFeeds({ root: bucket(), sources: [source], pull: base, get: nodeGetJson({ fetchImpl: fakeBcws(fires, { trouble: 'gone' }).fetch as typeof fetch }), now: noon(21) + 3600_000, log: () => {} })
      expect(gone[0].reason).toMatch(/not believable/)
      // A site with no fire data yet: a fresh start.
      // (The site's own page answers: so a 404 for the index is the site's answer, not an outage.)
      const isSitePage = (u: RequestInfo | URL) => String(u).startsWith(base) && new URL(String(u)).pathname === '/'
      const siteOrCsv = ((u: RequestInfo | URL) => (isSitePage(u) ? Promise.resolve(new Response('site')) : String(u).startsWith(base) ? fetch(u) : csvServer({ 'a.csv': 1 })(u))) as typeof fetch
      const fresh = await runFeeds({ root: bucket(), sources: [csvSource(['https://example.test/a.csv'])], pull: base, pullWaitMs: () => 0, now: noon(22), fetchImpl: siteOrCsv, log: () => {} })
      expect(fresh[0].status).toBe('written')
      // A site file that won't read (cut short): tried again, then that source can't be published, and nothing is written for it.
      writeFileSync(join(site, 'feeds/fires/2026-12-20.json'), readFileSync(join(site, 'feeds/fires/2026-12-20.json'), 'utf8').slice(0, 500))
      const dist2 = bucket()
      const bad = await runFeeds({ root: dist2, sources: [source], pull: base, pullWaitMs: () => 0, get: nodeGetJson({ fetchImpl: fakeBcws(fires).fetch as typeof fetch }), now: noon(22), log: () => {} })
      expect(bad[0]).toMatchObject({ status: 'failed', site: 'unreadable', put: [] })
      expect(bad[0].reason).toMatch(/couldn't read the site's current copy: .*\(tried 3 times\)/)
      expect(snapshot(dist2)).toEqual({})
    } finally {
      server.close()
    }
  })

})

/** A site serving a folder, whose answers a test can spoil: by path, the next N answers. */
function siteOf(root: string) {
  const spoil = new Map<string, { times: number; answer: () => Response }>()
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input))
    if (url.pathname === '/') return new Response('the site')
    const s = spoil.get(url.pathname)
    if (s && s.times > 0) {
      s.times--
      return s.answer()
    }
    try {
      return new Response(readFileSync(join(root, url.pathname)))
    } catch {
      return new Response('Not Found', { status: 404 })
    }
  }) as typeof fetch
  return { base: 'https://site.example.test/', fetchImpl, spoil }
}

describe('copying the site’s fire data before publishing it again', () => {
  async function siteWithDays() {
    const site = bucket()
    const fires = fakeFires(40, { perimeters: 8 })
    for (const d of [18, 19, 20, 21]) await run(site, fakeBcws(fires), noon(d))
    return { site, fires }
  }
  const quick = { tries: 3, waitMs: () => 0, now: noon(22) }

  it('a site with no fire data yet answers 404: positively none, and the run may publish', async () => {
    const empty = siteOf(bucket())
    expect(await pullFeed(empty.base, source, bucket(), { ...quick, fetchImpl: empty.fetchImpl })).toEqual({ state: 'none' })
    const r = await runFeeds({ root: bucket(), sources: [source], pull: empty.base, fetchImpl: empty.fetchImpl, pullWaitMs: () => 0, get: nodeGetJson({ fetchImpl: fakeBcws(fakeFires(3)).fetch as typeof fetch }), now: noon(22), log: () => {} })
    expect(r[0]).toMatchObject({ status: 'written', site: 'none' })
    expect(runState(r)).toEqual({ site: 'complete', sources: 'ok', refused: 'no' })
  })

  it('a passing failure (a 503, a timeout) is tried again; the copy then comes whole', async () => {
    const { site } = await siteWithDays()
    const s = siteOf(site)
    s.spoil.set('/feeds/fires/index.json', { times: 1, answer: () => new Response('busy', { status: 503 }) })
    s.spoil.set('/feeds/fires/2026-12-19.json', { times: 1, answer: () => new Response('{"trunc') })
    const got = await pullFeed(s.base, source, bucket(), { ...quick, fetchImpl: s.fetchImpl })
    expect(got).toEqual({ state: 'copied', days: ['2026-12-21', '2026-12-20', '2026-12-19', '2026-12-18'] })
  })

  it('an index and a day file from either side of a deploy (one from the cache) read cleanly: the file is taken, the index rebuilt from it', async () => {
    const { site, fires } = await siteWithDays()
    const staleIndex = readFileSync(join(site, 'feeds/fires/index.json'), 'utf8')
    // A deploy at :10 rewrote the 21st; the cache still hands out the index from before it.
    fires[0].ha = 999
    await run(site, fakeBcws(fires), noon(21) + 3600_000)
    const s = siteOf(site)
    s.spoil.set('/feeds/fires/index.json', { times: 99, answer: () => new Response(staleIndex) })
    const dist = bucket()
    expect((await pullFeed(s.base, source, dist, { ...quick, fetchImpl: s.fetchImpl })).state).toBe('copied')
    const copied = readFileSync(join(dist, 'feeds/fires/2026-12-21.json'), 'utf8')
    expect(copied).toBe(readFileSync(join(site, 'feeds/fires/2026-12-21.json'), 'utf8'))
    const idx = parseFeedIndex(JSON.parse(readFileSync(join(dist, 'feeds/fires/index.json'), 'utf8')), 'fires')
    expect(idx.days.find((d) => d.day === '2026-12-21')!.sha256).toBe(sha256OfText(copied))
  })

  it('still unreadable after three tries: the run must not publish, and says so', async () => {
    const { site } = await siteWithDays()
    const s = siteOf(site)
    s.spoil.set('/feeds/fires/index.json', { times: 99, answer: () => new Response('down', { status: 502 }) })
    const dist = bucket()
    await expect(pullFeed(s.base, source, dist, { ...quick, fetchImpl: s.fetchImpl })).rejects.toThrow(/answered 502 \(tried 3 times\)/)
    const r = await runFeeds({ root: dist, sources: [source], pull: s.base, fetchImpl: s.fetchImpl, pullWaitMs: () => 0, get: nodeGetJson({ fetchImpl: fakeBcws(fakeFires(3)).fetch as typeof fetch }), now: noon(22), log: () => {} })
    expect(r[0]).toMatchObject({ status: 'failed', site: 'unreadable' })
    expect(runState(r).site).toBe('unreadable')
    expect(snapshot(dist)).toEqual({})
  })

  it('a 404 is believed only after the site’s own page answers, asked past the cache', async () => {
    const empty = siteOf(bucket())
    const asked: string[] = []
    const fetchImpl = ((input: RequestInfo | URL, init?: RequestInit) => (asked.push(String(input)), empty.fetchImpl(input, init))) as typeof fetch
    expect(await pullFeed(empty.base, source, bucket(), { ...quick, fetchImpl })).toEqual({ state: 'none' })
    const root = asked.filter((u) => new URL(u).pathname === '/')
    expect(root).toHaveLength(1)
    expect(root[0]).toMatch(/^https:\/\/site\.example\.test\/\?t=\d+$/)
  })

  it('started afresh by hand, the site unreadable: today’s fires alone are published', async () => {
    const { site } = await siteWithDays()
    const s = siteOf(site)
    s.spoil.set('/feeds/fires/index.json', { times: 99, answer: () => new Response('down', { status: 502 }) })
    const dist = bucket()
    const r = await runFeeds({ root: dist, sources: [source], pull: s.base, startAfresh: true, fetchImpl: s.fetchImpl, pullWaitMs: () => 0, get: nodeGetJson({ fetchImpl: fakeBcws(fakeFires(3)).fetch as typeof fetch }), now: noon(22), log: () => {} })
    expect(r[0]).toMatchObject({ status: 'written', site: 'none' })
    expect(runState(r)).toEqual({ site: 'complete', sources: 'ok', refused: 'no' })
    expect(readdirSync(join(dist, 'feeds/fires')).sort()).toEqual(['2026-12-22.json', 'index.json'])
  })

  it('started afresh by hand with BC Wildfire Service down too: nothing to publish, and the run says the site’s copy is unread', async () => {
    const { site } = await siteWithDays()
    const s = siteOf(site)
    s.spoil.set('/feeds/fires/index.json', { times: 99, answer: () => new Response('down', { status: 502 }) })
    const dist = bucket()
    const lines: string[] = []
    const r = await runFeeds({ root: dist, sources: [source], pull: s.base, startAfresh: true, fetchImpl: s.fetchImpl, pullWaitMs: () => 0, get: nodeGetJson({ fetchImpl: fakeBcws([], { trouble: 'http-500' }).fetch as typeof fetch }), now: noon(22), log: (l) => lines.push(l) })
    expect(r[0]).toMatchObject({ status: 'failed', site: 'unreadable' })
    expect(runState(r).site).toBe('unreadable')
    expect(snapshot(dist)).toEqual({})
    expect(lines.join('\n')).toMatch(/starting afresh, as asked/)
  })

  it('BC Wildfire Service down, the site read whole: published with the site’s days, and said', async () => {
    const { site } = await siteWithDays()
    const s = siteOf(site)
    const dist = bucket()
    const r = await runFeeds({ root: dist, sources: [source], pull: s.base, fetchImpl: s.fetchImpl, pullWaitMs: () => 0, get: nodeGetJson({ fetchImpl: fakeBcws([], { trouble: 'http-500' }).fetch as typeof fetch }), now: noon(22), log: () => {} })
    expect(runState(r)).toEqual({ site: 'complete', sources: 'failed', refused: 'no' })
    expect(readdirSync(join(dist, 'feeds/fires')).sort()).toEqual(['2026-12-18.json', '2026-12-19.json', '2026-12-20.json', '2026-12-21.json', 'index.json'])
  })
})

describe('the deploy workflow', () => {
  const wf = readFileSync(join(import.meta.dirname, '../.github/workflows/deploy.yml'), 'utf8')
  const job = (name: string, next: string) => wf.slice(wf.indexOf(`\n  ${name}:\n`), next ? wf.indexOf(`\n  ${next}:\n`) : undefined)
  const feeds = job('feeds', 'deploy')
  const deploy = job('deploy', 'fire-data-failed')
  const failed = job('fire-data-failed', '')
  /** A step's `run: |` script, as bash will see it. */
  const script = (part: string, name: string) => {
    const at = part.indexOf(name)
    const lines = part.slice(part.indexOf('run: |', at)).split('\n').slice(1)
    const indent = lines[0].match(/^ */)![0].length
    const end = lines.findIndex((l) => l.trim() && !l.startsWith(' '.repeat(indent)))
    return lines.slice(0, end < 0 ? undefined : end).map((l) => l.slice(indent)).join('\n')
  }
  // As GitHub Actions runs a step: bash -e -o pipefail.
  const bash = (code: string, cwd: string, env: Record<string, string> = {}) => spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', code], { cwd, env: { PATH: process.env.PATH!, ...env }, encoding: 'utf8' })

  it('fetched data only in a job that can just read the repository, and handed on only when the site was read whole', () => {
    expect(feeds).toContain('permissions:\n      contents: read\n')
    expect(feeds).not.toMatch(/pages: write|id-token|\$\{\{\s*secrets\./)
    expect(feeds).toContain('node scripts/feeds/daily.ts --out site-feeds --pull https://nick-carmanah.github.io/carmanah-maps/')
    expect(feeds).toContain("if: steps.feeds.outputs.site == 'complete'")
    expect(feeds).toContain('if-no-files-found: error')
  })

  it('deploys only when the site’s fire data was read whole, or the fire data is off; never on a failure upstream', () => {
    expect(deploy).toContain("(needs.feeds.result == 'skipped' || (needs.feeds.result == 'success' && needs.feeds.outputs.site == 'complete'))")
    expect(deploy).not.toContain('continue-on-error')
    expect(deploy).not.toContain('scripts/feeds')
    expect(deploy.indexOf('npm run build')).toBeLessThan(deploy.indexOf('actions/download-artifact'))
    expect(deploy.indexOf('Fire data into the site')).toBeLessThan(deploy.indexOf('upload-pages-artifact'))
    for (const l of wf.split('\n').filter((l) => /^\s+(- )?run:/.test(l))) expect(l).not.toContain('${{')
  })

  it('the step that puts fire data into the site takes only feed files, and only a complete copy', () => {
    const code = script(deploy, 'Fire data into the site')
    const make = (files: Record<string, string>) => {
      const dir = bucket()
      for (const [k, v] of Object.entries(files)) {
        mkdirSync(join(dir, k, '..'), { recursive: true })
        writeFileSync(join(dir, k), v)
      }
      mkdirSync(join(dir, 'dist'))
      return dir
    }
    const ok = make({ 'feeds-in/state.txt': 'complete\n', 'feeds-in/feeds/fires/index.json': '{}', 'feeds-in/feeds/fires/2026-12-21.json': '{}' })
    expect(bash(code, ok).status).toBe(0)
    expect(readdirSync(join(ok, 'dist/feeds/fires')).sort()).toEqual(['2026-12-21.json', 'index.json'])
    const none = make({ 'feeds-in/state.txt': 'complete\n' })
    expect(bash(code, none).status).toBe(0)
    expect(readdirSync(join(none, 'dist'))).toEqual([])
    const extra = make({ 'feeds-in/state.txt': 'complete\n', 'feeds-in/feeds/fires/index.json': '{}', 'feeds-in/feeds/fires/evil.html': '<script>' })
    expect(bash(code, extra).status).not.toBe(0)
    expect(readdirSync(join(extra, 'dist'))).toEqual([])
    expect(bash(code, make({ 'feeds-in/state.txt': 'unreadable\n' })).status).not.toBe(0)
  })

  it('the red message says what is true in each case', () => {
    const code = script(failed, '- run: |')
    const said = (env: Record<string, string>) => {
      const r = bash(code, bucket(), env)
      expect(r.status).toBe(1)
      return r.stdout
    }
    expect(said({ FEEDS_RESULT: 'failure', SITE: '', SOURCES: '', DEPLOY: 'skipped' })).toMatch(/didn't finish, so nothing was deployed/)
    expect(said({ FEEDS_RESULT: 'success', SITE: 'unreadable', SOURCES: 'failed', DEPLOY: 'skipped' })).toMatch(/couldn't be read \(tried three times\), so nothing was deployed/)
    // Asked to start afresh, and the publisher down too: not told to tick what was just ticked.
    const afresh = said({ FEEDS_RESULT: 'success', SITE: 'unreadable', SOURCES: 'failed', DEPLOY: 'skipped', AFRESH: 'true' })
    expect(afresh).toMatch(
      /^::error title=Daily fire data::Started afresh as asked, but today's fire data couldn't be fetched either: its publisher \(BC Wildfire Service for fires, NASA FIRMS for heat detections\) couldn't be reached/,
    )
    expect(afresh).not.toMatch(/tried three times/)
    expect(failed).toContain("AFRESH: ${{ inputs.start_fire_data_afresh == true && 'true' || 'false' }}")
    expect(said({ FEEDS_RESULT: 'success', SITE: 'complete', SOURCES: 'ok', DEPLOY: 'failure' })).toMatch(/the deploy didn't finish/)
    expect(said({ FEEDS_RESULT: 'success', SITE: 'complete', SOURCES: 'failed', DEPLOY: 'success' })).toMatch(/deployed with what it already had of that source \(nothing, if it had none yet\)/)
    // Asked to start afresh, and what came was refused rather than unreachable: running again won't do; accept_drop may.
    const refusedAfresh = said({ FEEDS_RESULT: 'success', SITE: 'unreadable', SOURCES: 'failed', REFUSED: 'yes', DEPLOY: 'skipped', AFRESH: 'true' })
    expect(refusedAfresh).toMatch(/^::error title=Daily fire data::Started afresh as asked, but today's fire data wasn't taken: what its publisher sent didn't look believable/)
    expect(refusedAfresh).toMatch(/accept_drop is what is needed: Run workflow with both start_fire_data_afresh and accept_drop ticked/)
    expect(refusedAfresh).not.toMatch(/once that publisher answers/)
    expect(said({ FEEDS_RESULT: 'success', SITE: 'unreadable', SOURCES: 'failed', REFUSED: 'no', DEPLOY: 'skipped', AFRESH: 'true' })).toMatch(/once that publisher answers\.$/m)
    expect(said({ FEEDS_RESULT: 'success', SITE: 'complete', SOURCES: 'failed', REFUSED: 'yes', DEPLOY: 'success' })).toMatch(/didn't look believable.*accept_drop ticked/)
    expect(feeds).toContain('refused: ${{ steps.feeds.outputs.refused }}')
    expect(failed).toContain("needs.feeds.outputs.sources != 'ok'")
  })

  it('with PAGES_FEEDS = false, an hourly run cancels nothing and does nothing; an hourly run never cancels a deploy in progress', () => {
    expect(wf).toContain("group: ${{ github.event_name == 'schedule' && vars.PAGES_FEEDS == 'false' && format('pages-idle-{0}', github.run_id) || 'pages' }}")
    expect(wf).toContain("cancel-in-progress: ${{ github.event_name != 'schedule' }}")
    expect(feeds).toContain("if: vars.PAGES_FEEDS != 'false'")
    expect(deploy).toContain("(github.event_name != 'schedule' || vars.PAGES_FEEDS != 'false')")
    expect(failed).toContain("needs.feeds.result != 'skipped'")
  })

  it('hosted maps from the repository variable VITE_PACKS_URL; the fire data comes from where it did', async () => {
    // The build step's settings, as written.
    const build = deploy.slice(deploy.indexOf('- run: npm run build'), deploy.indexOf('actions/download-artifact'))
    expect(Object.fromEntries([...build.matchAll(/^ {10}(VITE_\w+): (.*)$/gm)].map((m) => [m[1], m[2]]))).toEqual({
      VITE_SATELLITE_PMTILES_URL: '${{ vars.VITE_SATELLITE_PMTILES_URL }}',
      VITE_FEEDS_URL: "${{ vars.PAGES_FEEDS != 'false' && '/carmanah-maps/' || '' }}",
      VITE_PACKS_URL: '${{ vars.VITE_PACKS_URL }}',
    })
    // What those give (a variable that isn't set reads as ''), and where the app then reads from.
    const bucket = 'https://pub-XXXX.r2.dev/'
    const cases = [
      // As today.
      { PAGES_FEEDS: undefined, VITE_PACKS_URL: undefined, feeds: '/carmanah-maps/', packs: '' },
      // Hosted maps from the bucket; the fire data still from this site's own copy.
      { PAGES_FEEDS: undefined, VITE_PACKS_URL: bucket, feeds: '/carmanah-maps/', packs: bucket },
      // As today with PAGES_FEEDS off: fires straight from BC Wildfire Service.
      { PAGES_FEEDS: 'false', VITE_PACKS_URL: undefined, feeds: '', packs: '' },
      // docs/hosting-r2.md §9.4: the fire data from the bucket's feeds/, once its job runs.
      { PAGES_FEEDS: 'false', VITE_PACKS_URL: bucket, feeds: bucket, packs: bucket },
    ]
    try {
      for (const c of cases) {
        vi.stubEnv('VITE_FEEDS_URL', c.PAGES_FEEDS !== 'false' ? '/carmanah-maps/' : '')
        vi.stubEnv('VITE_PACKS_URL', c.VITE_PACKS_URL ?? '')
        vi.resetModules()
        const { FEEDS_URL } = await import('../src/lib/feeds/client')
        const { PACKS_URL } = await import('../src/lib/packs/catalog')
        expect({ feeds: FEEDS_URL, packs: PACKS_URL }, JSON.stringify(c)).toEqual({ feeds: c.feeds, packs: c.packs })
      }
    } finally {
      vi.unstubAllEnvs()
    }
  })
})

describe('the site’s copy, read carefully', () => {
  const quick = { tries: 3, waitMs: () => 0, now: noon(22) }

  it('a new index with an older day file (the cache the other way round): refused, tried again, then the run says it can’t read the site', async () => {
    const site = bucket()
    const fires = fakeFires(40, { perimeters: 8 })
    for (const d of [19, 20, 21]) await run(site, fakeBcws(fires), noon(d))
    const older = readFileSync(join(site, 'feeds/fires/2026-12-21.json'), 'utf8')
    fires[0].ha = 999
    await run(site, fakeBcws(fires), noon(21) + 3600_000) // the index now names a newer 21st
    const s = siteOf(site)
    s.spoil.set('/feeds/fires/2026-12-21.json', { times: 99, answer: () => new Response(older) })
    await expect(pullFeed(s.base, source, bucket(), { ...quick, fetchImpl: s.fetchImpl })).rejects.toThrow(/older than its index says \(tried 3 times\)/)
  })

  it('one 404 for the index is tried again, and the site’s days are copied', async () => {
    const site = bucket()
    for (const d of [20, 21]) await run(site, fakeBcws(fakeFires(10, { perimeters: 2 })), noon(d))
    const s = siteOf(site)
    s.spoil.set('/feeds/fires/index.json', { times: 1, answer: () => new Response('Not Found', { status: 404 }) })
    expect(await pullFeed(s.base, source, bucket(), { ...quick, fetchImpl: s.fetchImpl })).toEqual({ state: 'copied', days: ['2026-12-21', '2026-12-20'] })
  })

  it('"none" only when every try says 404 and the site itself answers', async () => {
    const empty = siteOf(bucket())
    const down = ((u: RequestInfo | URL) => (new URL(String(u)).pathname === '/' ? Promise.resolve(new Response('', { status: 503 })) : empty.fetchImpl(u))) as typeof fetch
    await expect(pullFeed(empty.base, source, bucket(), { ...quick, fetchImpl: down })).rejects.toThrow(/404 \(tried 3 times\)/)
    expect(await pullFeed(empty.base, source, bucket(), { ...quick, fetchImpl: empty.fetchImpl })).toEqual({ state: 'none' })
  })
})

describe('a site that stays unreadable has a way out, by hand', () => {
  it('start_fire_data_afresh: publishes today’s without the site’s earlier days; off by default, and the red message says to use it', async () => {
    const s = siteOf(bucket())
    s.spoil.set('/feeds/fires/index.json', { times: 99, answer: () => new Response('down', { status: 502 }) })
    const dist = bucket()
    const r = await runFeeds({ root: dist, sources: [source], pull: s.base, fetchImpl: s.fetchImpl, pullWaitMs: () => 0, startAfresh: true, get: nodeGetJson({ fetchImpl: fakeBcws(fakeFires(3)).fetch as typeof fetch }), now: noon(22), log: () => {} })
    expect(r[0]).toMatchObject({ status: 'written', site: 'none' })
    expect(runState(r)).toEqual({ site: 'complete', sources: 'ok', refused: 'no' })
    expect(readdirSync(join(dist, 'feeds/fires')).sort()).toEqual(['2026-12-22.json', 'index.json'])
    const wf = readFileSync(join(import.meta.dirname, '../.github/workflows/deploy.yml'), 'utf8')
    expect(wf).toMatch(/start_fire_data_afresh:\n {8}description: [^\n]+\n {8}type: boolean\n {8}default: false\n/)
    expect(wf).toContain("FEEDS_START_AFRESH: ${{ inputs.start_fire_data_afresh == true && 'true' || 'false' }}")
    expect(wf).toMatch(/couldn't be read[^\n]*Run workflow with start_fire_data_afresh ticked/)
  })
})

describe('the deploy workflow keeps its basic safety', () => {
  const wf = readFileSync(join(import.meta.dirname, '../.github/workflows/deploy.yml'), 'utf8')
  it('the feeds job checks out without credentials; the workflow reads the repository only; no secrets anywhere', () => {
    expect(wf.slice(wf.indexOf('\n  feeds:\n'), wf.indexOf('\n  deploy:\n'))).toContain('persist-credentials: false')
    expect(wf).toMatch(/\npermissions:\n {2}contents: read\n/)
    expect(wf).not.toMatch(/\$\{\{\s*secrets\./)
    expect(wf).toContain('find . ! -type d ! -path ./state.txt')
  })
})
