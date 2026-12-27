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
import { afterEach, describe, expect, it } from 'vitest'
import { buildFeed, folderBytes } from '../scripts/feeds/build'
import { logSafe, runFeeds } from '../scripts/feeds/daily'
import { nodeGetJson } from '../scripts/feeds/get'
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

  it('secrets only as environment for rclone; nothing ${{ }} inside a command', () => {
    const secretLines = lines.filter((l) => l.includes('secrets.'))
    expect(secretLines.length).toBe(3)
    for (const l of secretLines) expect(l).toMatch(/^ {10}RCLONE_CONFIG_CARMANAH_R2_[A-Z_]+: \$\{\{ secrets\.R2_[A-Z_]+ \}\}$/)
    for (const l of lines.filter((l) => /^\s+(- )?run:/.test(l))) expect(l).not.toContain('${{')
  })
})
