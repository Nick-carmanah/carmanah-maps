/**
 * Publishing a satellite imagery build (scripts/imagery/publish.ts): the
 * file first, then its entry into the bucket's own catalog.json, changing
 * nothing else there; refusing, with nothing changed, whenever something
 * isn't as it should be; a dry run by default; and a way to take an entry
 * back out.
 *
 * No real bucket and no real map: a local folder stands in for the bucket
 * (--to), or the rclone stand-in does (test/helpers/rclone-standin.ts), and
 * the build is a tiny made-up archive written by the build's own writer
 * (scripts/imagery/lib/pmtiles-out.ts), its entry by the build's own code
 * (scripts/imagery/lib/catalog.ts).
 */
import { spawn, spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkBuild, planImagery, planRemoval, publishImagery, removeImagery } from '../scripts/imagery/publish.ts'
import { outputKey, readBuildArgs } from '../scripts/imagery/lib/build-args.ts'
import { addImageryEntry, COPERNICUS_LICENCE, imageryKey, periodWithRevision, type Catalog, type ImageryEntry } from '../scripts/imagery/lib/catalog.ts'
import { SpoolWriter } from '../scripts/imagery/lib/pmtiles-out.ts'
import { checkHosting, keyProblem } from '../scripts/packs/check-hosting.ts'
import { localTarget, type Target } from '../scripts/packs/publish.ts'
import { startServer } from '../scripts/packs/serve-local.ts'
import { PmCompression, PmTileType, type PackHeaderInfo } from '../src/lib/pmtiles-writer.ts'
import { RCLONE_STANDIN } from './helpers/rclone-standin.ts'

const ROOT = join(import.meta.dirname, '..')
const KEY = 'imagery/s2-quarterly/bc/2026-q3.pmtiles'
const CREDIT = 'Contains modified Copernicus Sentinel data 2026'
const BOUNDS: [number, number, number, number] = [-121.7, 50.17, -121.45, 50.33]

/** Text to match as it is, in a RegExp. */
const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** What a publish that stopped once its file was up says to do next. */
const PUBLISH_NEXT =
  /Look at the dry run \(the same command without --publish\) before anything else\. If it shows "catalog\.json already lists it so: it is not changed\.", the publish is done \(this build's entry, bytes and all, and its file there\)\. If it shows none, or the entry your first dry run showed there, run the same command again: the file is skipped, and the entry goes in\. If it shows an entry for another build that your first dry run didn't show, another publish wrote catalog\.json meanwhile: don't run this again until you have decided which build should be listed, since a run would replace that entry\.$/
/** What a removal whose write or read-back went wrong says to do next. */
const REMOVE_NEXT =
  /Run the same --remove command again: if it says there is nothing to take out, the entry is gone and nothing more is needed; otherwise it takes it out\.$/

/** The message of what `run` throws (a run that changes things is run once). */
function errorOf(run: () => unknown): string {
  try {
    run()
  } catch (err) {
    return (err as Error).message
  }
  throw new Error('it did not stop')
}

const home = mkdtempSync(join(tmpdir(), 'imagery-publish-'))
afterAll(() => rmSync(home, { recursive: true, force: true }))

let n = 0
let dir: string
beforeEach(() => {
  dir = join(home, `t${++n}`)
  mkdirSync(dir)
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => void vi.restoreAllMocks())

/** A made-up WebP tile: the bytes only have to differ. */
const tile = (z: number, x: number, y: number) => new TextEncoder().encode(`RIFF....WEBPVP8 ${z}/${x}/${y}`)

interface Made {
  root: string
  file: string
  entry: ImageryEntry
  localCatalog: string
}

/**
 * A finished build in `<dir>/<out>`, as build-satellite.ts leaves it: the
 * archive at its bucket key, written by the build's own SpoolWriter, and its
 * entry in `<out>/catalog.json`, written by the build's own addImageryEntry.
 */
function made(
  opts: {
    out?: string
    period?: string
    tileType?: PackHeaderInfo['tileType']
    tileCompression?: PackHeaderInfo['tileCompression']
    bounds?: [number, number, number, number]
    credit?: string
    maxZoom?: number
  } = {},
): Made {
  const root = join(dir, opts.out ?? 'samples-bucket')
  const period = opts.period ?? '2026-q3'
  const key = imageryKey('s2-quarterly', 'bc', period)
  const file = join(root, ...key.split('/'))
  mkdirSync(dirname(file), { recursive: true })
  const spool = new SpoolWriter(file, false)
  for (const [z, x, y] of [[0, 0, 0], [1, 0, 0], [2, 0, 1], [2, 1, 1]]) spool.add(z, x, y, tile(z, x, y))
  spool.finish({
    tileType: opts.tileType ?? PmTileType.Webp,
    tileCompression: opts.tileCompression ?? PmCompression.None,
    minZoom: 0,
    maxZoom: opts.maxZoom ?? 2,
    bounds: opts.bounds ?? BOUNDS,
    center: [-121.58, 50.25, 1],
    metadata: { name: 'Sentinel-2 BC', attribution: opts.credit ?? CREDIT, type: 'baselayer', format: 'webp' },
  })
  const entry: ImageryEntry = {
    area: 'bc',
    product: 's2-quarterly',
    period,
    url: key,
    bounds: BOUNDS,
    minzoom: 0,
    maxzoom: 2,
    bytes: statSync(file).size,
    format: 'webp',
    attribution: CREDIT,
    licence: COPERNICUS_LICENCE,
  }
  const localCatalog = join(root, 'catalog.json')
  const local = existsSync(localCatalog) ? (JSON.parse(readFileSync(localCatalog, 'utf8')) as Catalog) : null
  writeFileSync(localCatalog, `${JSON.stringify(addImageryEntry(local, entry), null, 2)}\n`)
  return { root, file, entry, localCatalog }
}

/** Change the build's entry in its local catalog.json, as a slip or a stale build would. */
function editEntry(m: Made, change: Partial<Record<keyof ImageryEntry, unknown>>) {
  const c = JSON.parse(readFileSync(m.localCatalog, 'utf8')) as Catalog
  c.sources.imagery = c.sources.imagery!.map((e) => (e.url === m.entry.url ? ({ ...e, ...change } as ImageryEntry) : e))
  writeFileSync(m.localCatalog, `${JSON.stringify(c, null, 2)}\n`)
}

const YUKON = {
  area: 'yt', product: 's2-quarterly', period: '2026-q3', url: 'imagery/s2-quarterly/yt/2026-q3.pmtiles',
  bounds: [-141, 60, -124, 69.6], minzoom: 0, maxzoom: 13, bytes: 4321, format: 'webp', attribution: 'Made-up credit', licence: 'Made-up licence',
}
const PREVIOUS = { ...YUKON, area: 'bc', period: '2026-q2', url: 'imagery/s2-quarterly/bc/2026-q2.pmtiles', bounds: BOUNDS, bytes: 999 }

/**
 * The bucket's catalog.json, made up but shaped like the live one: the base
 * map, terrain and a pack, a top-level key and a list this tool doesn't
 * know, and fields the app doesn't read. Written as scripts/packs/publish.ts
 * writes it.
 */
/** `imagery`: its sources.imagery list; null for a catalog with none at all. */
function live(imagery: unknown[] | null = [YUKON]) {
  const bounds = [-139.06, 48.3, -114.03, 60]
  return {
    format: 'carmanah-catalog',
    version: 1,
    updated: '2026-12-29T10:00:00Z',
    note: { madeUp: ['a top-level key this tool doesn’t know'] },
    sources: {
      basemap: [{ area: 'bc', url: 'basemap/bc/20261215_080022_pt.pmtiles', build: '20261215_080022_pt', bounds, minzoom: 0, maxzoom: 14, bytes: 1500000000, attribution: 'Made-up' }],
      terrain: [{ area: 'bc', url: 'terrain/bc/v1.pmtiles', version: 'v1', bounds, minzoom: 0, maxzoom: 12, bytes: 1700000000, extra: { kept: true } }],
      ...(imagery ? { imagery } : {}),
      hillshade: [{ unknown: 'kind of source' }],
    },
    packs: [{ id: 'c40983-20261118', name: 'Made-up fire', fireNumber: 'C40983', bbox: [-127.1, 53.2, -126, 53.9], bytes: 20, created: '2026-11-18T20:00:00Z', url: 'packs/c40983-20261118/pack.json', note: 'a field the app doesn’t read' }],
  }
}
type Live = ReturnType<typeof live>
const asWritten = (c: unknown) => `${JSON.stringify(c, null, 2)}\n`

/** A folder standing in for the bucket, holding `catalog` (text or object; none when undefined). */
function bucket(catalog?: unknown): string {
  const b = join(dir, 'bucket')
  mkdirSync(b, { recursive: true })
  if (catalog !== undefined) writeFileSync(join(b, 'catalog.json'), typeof catalog === 'string' ? catalog : asWritten(catalog))
  return b
}

/** Every file in a folder, with its bytes: to show nothing changed. */
function snapshot(folder: string): Record<string, string> {
  const out: Record<string, string> = {}
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name)
      if (statSync(p).isDirectory()) walk(p)
      else out[relative(folder, p)] = readFileSync(p).toString('base64')
    }
  }
  if (existsSync(folder)) walk(folder)
  return out
}

const catalogOf = (b: string) => JSON.parse(readFileSync(join(b, 'catalog.json'), 'utf8')) as Live & Record<string, unknown>

/**
 * For tests that start the command line many times, one after another: each
 * start takes up to a second or two on a busy two-core runner, past the
 * suite's 20 s.
 */
const CLI_RUNS_TIMEOUT = 90_000

/** `node scripts/imagery/publish.ts ...args`, as the docs run it: plain node, which only strips types. */
const cli = (args: string[], env: NodeJS.ProcessEnv = {}) =>
  spawnSync(process.execPath, ['scripts/imagery/publish.ts', ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...env } })

describe('the build is checked first: the file, and the entry the build wrote for it', () => {
  it('a finished build passes: a whole PMTiles archive of the kind the build makes, its entry matching', async () => {
    const m = made()
    const b = await checkBuild(m.file)
    expect(b.key).toBe(KEY)
    expect(b.root).toBe(m.root)
    expect(b.bytes).toBe(statSync(m.file).size)
    // The entry exactly as the build wrote it, every field.
    expect(JSON.stringify(b.entry)).toBe(JSON.stringify(m.entry))
    expect(b.summary).toMatch(/^PMTiles v3, webp tiles, zoom 0–2, 4 tiles, /)
  })

  it('not a PMTiles archive, or not a whole one', async () => {
    let m = made()
    writeFileSync(m.file, 'not an archive at all')
    editEntry(m, { bytes: statSync(m.file).size })
    await expect(checkBuild(m.file)).rejects.toThrow(/: it isn't a PMTiles v3 archive \(not a PMTiles archive\)\. Nothing was published\.$/)

    m = made({ out: 'cut' })
    truncateSync(m.file, statSync(m.file).size - 5)
    editEntry(m, { bytes: statSync(m.file).size })
    await expect(checkBuild(m.file)).rejects.toThrow(/it isn't a whole archive of the kind the build makes: it is cut short: \d+ bytes, and its tiles end at \d+\./)

    m = made({ out: 'long' })
    appendFileSync(m.file, 'trailing')
    editEntry(m, { bytes: statSync(m.file).size })
    await expect(checkBuild(m.file)).rejects.toThrow(/it has 8 bytes after its tiles/)
  })

  it('not the kind the build makes: compressed tiles, or PNG', async () => {
    let m = made({ tileCompression: PmCompression.Gzip })
    await expect(checkBuild(m.file)).rejects.toThrow(/of the kind the build makes: its tiles are compressed/)
    m = made({ out: 'png', tileType: PmTileType.Png })
    await expect(checkBuild(m.file)).rejects.toThrow(/its tiles are PMTiles type 2, not WebP or JPEG/)
  })

  it('tiles not in tile order (not clustered)', async () => {
    const m = made()
    const bytes = readFileSync(m.file)
    bytes[96] = 0 // the header's "clustered" byte (PMTiles v3 spec)
    writeFileSync(m.file, bytes)
    await expect(checkBuild(m.file)).rejects.toThrow(/of the kind the build makes: its tiles aren’t in tile order \(not clustered\)\. Nothing was published\.$/)
  })

  it('an entry that doesn’t match the file: size, zooms, bounds, format, credit, licence, or its key', async () => {
    const cases: [Partial<Record<keyof ImageryEntry, unknown>>, RegExp][] = [
      [{ bytes: 12 }, /it says 12 bytes, and the file has \d+/],
      [{ maxzoom: 13 }, /its zooms are 0–13, and the file's 0–2/],
      [{ bounds: [-121.7, 50.17, -121.45, 50.4] }, /its bounds are \[-121\.7,50\.17,-121\.45,50\.4\], and the file's/],
      [{ format: 'jpeg' }, /its format is "jpeg", and the file's tiles are webp/],
      [{ attribution: 'Contains modified Copernicus Sentinel data 2025' }, /its attribution isn't the credit in the file's metadata \("Contains modified Copernicus Sentinel data 2026"\)/],
      [{ licence: '' }, /it has no licence/],
      [{ period: '2026-q4' }, /its product, area and period make imagery\/s2-quarterly\/bc\/2026-q4\.pmtiles, not imagery\/s2-quarterly\/bc\/2026-q3\.pmtiles/],
    ]
    for (const [change, why] of cases) {
      const m = made({ out: `entry-${Object.keys(change)[0]}` })
      editEntry(m, change)
      await expect(checkBuild(m.file), JSON.stringify(change)).rejects.toThrow(why)
      await expect(checkBuild(m.file)).rejects.toThrow(new RegExp(`: its entry in ${m.localCatalog.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} doesn't match it: .*\\. Nothing was published\\.$`))
    }
  })

  it('no entry for it, no catalog.json beside it, or a file not where the build writes', async () => {
    const m = made()
    editEntry(m, { url: 'imagery/s2-quarterly/bc/other.pmtiles' })
    await expect(checkBuild(m.file)).rejects.toThrow(/has no entry for imagery\/s2-quarterly\/bc\/2026-q3\.pmtiles in sources\.imagery: the build writes one when it finishes/)
    rmSync(m.localCatalog)
    await expect(checkBuild(m.file)).rejects.toThrow(/there's no catalog\.json beside it/)
    const stray = join(dir, 'stray.pmtiles')
    writeFileSync(stray, readFileSync(m.file))
    await expect(checkBuild(stray)).rejects.toThrow(/isn’t where a satellite build writes its file: <out>\/imagery\/<product>\/<area>\/<period>\.pmtiles/)
    await expect(checkBuild(join(dir, 'none.pmtiles'))).rejects.toThrow(/there's no such file/)
  })

  it('the build’s catalog.json is never taken as the file to publish', async () => {
    const m = made()
    await expect(checkBuild(m.localCatalog)).rejects.toThrow(/this tool publishes the \.pmtiles file a build made, never a catalog\.json/)
    const r = cli([m.localCatalog, '--publish', '--to', bucket(live())])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/never a catalog\.json/)
  })
})

describe('a dry run is the default: it shows what would happen, and changes nothing', () => {
  it('the file it would upload, and the imagery entry before and after; the bucket folder is exactly as it was', () => {
    const m = made()
    const b = bucket(live())
    const before = snapshot(b)
    const r = cli([m.file, '--to', b])
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain('Dry run: publishing satellite imagery')
    expect(r.stdout).toContain(`  File:  upload ${KEY} from `)
    expect(r.stdout).toContain('public, max-age=31536000, immutable')
    expect(r.stdout).toContain('catalog.json: read whole; lists 1 base map, 1 terrain, 1 imagery and 1 pack entries; updated "2026-12-29T10:00:00Z"')
    expect(r.stdout).toMatch(/Its sources\.imagery entry for area "bc", product "s2-quarterly":\n {4}before:\n {6}none\n {4}after:\n {6}\{\n {8}"area": "bc",/)
    expect(r.stdout).toContain(`"url": "${KEY}"`)
    // Only the imagery entry: not the rest of the catalog.
    expect(r.stdout).not.toContain('basemap/bc/20261215_080022_pt.pmtiles')
    expect(r.stdout).toContain("Dry run: nothing was uploaded and catalog.json wasn't changed. To do it, run:")
    expect(r.stdout).toMatch(/node scripts\/imagery\/publish\.ts .* --publish\n$/)
    expect(snapshot(b)).toEqual(before)
    // --dry-run says the same, and can't be given with --publish.
    expect(cli([m.file, '--dry-run', '--to', b]).status).toBe(0)
    expect(cli([m.file, '--dry-run', '--publish', '--to', b]).status).toBe(2)
    expect(snapshot(b)).toEqual(before)
  })

  it('in the code: planImagery only reads', async () => {
    const m = made()
    const b = bucket(live())
    const before = snapshot(b)
    const plan = planImagery(localTarget(b), await checkBuild(m.file))
    expect(plan.there).toBeNull()
    expect(plan.before).toEqual([])
    expect(plan.after).toEqual(m.entry)
    expect(snapshot(b)).toEqual(before)
  })
})

describe('a publish', () => {
  /** Everything but sources.imagery and `updated`, as it was, written the same way: byte for byte. */
  function onlyImageryChanged(b: string, before: Live, imagery: unknown[]) {
    const after = catalogOf(b)
    expect(JSON.stringify(after.sources.imagery)).toBe(JSON.stringify(imagery))
    expect(after.updated).not.toBe(before.updated)
    const back = { ...after, updated: before.updated, sources: { ...after.sources } } as Record<string, unknown> & { sources: Record<string, unknown> }
    if (before.sources.imagery) back.sources.imagery = before.sources.imagery
    else delete back.sources.imagery
    expect(asWritten(back)).toBe(asWritten(before))
  }

  it('the first imagery entry: the file goes up, the entry is added, every other key and entry stays byte for byte', () => {
    for (const [i, imagery] of [null, [], [YUKON]].entries()) {
      const m = made({ out: `out-${i}` })
      const b = join(dir, `bucket-${i}`)
      mkdirSync(b)
      writeFileSync(join(b, 'catalog.json'), asWritten(live(imagery)))
      const r = cli([m.file, '--publish', '--to', b])
      expect(r.stderr).toBe('')
      expect(r.status).toBe(0)
      expect(r.stdout).toContain(`copied  ${KEY}`)
      expect(r.stdout).toContain(`checked ${KEY} is in ${b}: ${m.entry.bytes} bytes, as built`)
      expect(r.stdout).toContain(`checked catalog.json read back: sources.imagery lists ${KEY}`)
      expect(r.stdout).toContain(`Published ${KEY} to ${b}.`)
      expect(readFileSync(join(b, ...KEY.split('/'))).equals(readFileSync(m.file))).toBe(true)
      onlyImageryChanged(b, live(imagery), [...(imagery ?? []), m.entry])
      // A sources.imagery that wasn't there goes after the lists that were.
      if (!imagery) expect(Object.keys(catalogOf(b).sources)).toEqual(['basemap', 'terrain', 'hillshade', 'imagery'])
    }
  })

  it('a newer build replaces the entry for the same area and product, in its place; the older file stays', async () => {
    const b = bucket(live([PREVIOUS, YUKON]))
    mkdirSync(join(b, 'imagery/s2-quarterly/bc'), { recursive: true })
    writeFileSync(join(b, 'imagery/s2-quarterly/bc/2026-q2.pmtiles'), 'x'.repeat(999))
    const m = made()
    const build = await checkBuild(m.file)
    const plan = planImagery(localTarget(b), build)
    expect(plan.before).toEqual([PREVIOUS])
    publishImagery(localTarget(b), build, plan)
    onlyImageryChanged(b, live([PREVIOUS, YUKON]), [m.entry, YUKON])
    expect(statSync(join(b, 'imagery/s2-quarterly/bc/2026-q2.pmtiles')).size).toBe(999)
  })

  it('more than one entry for the same area and product: the dry run shows every one going; all make way for the one', async () => {
    const Q1 = { ...PREVIOUS, period: '2026-q1', url: 'imagery/s2-quarterly/bc/2026-q1.pmtiles' }
    const b = bucket(live([PREVIOUS, YUKON, Q1]))
    const m = made()
    const before = snapshot(b)
    const dry = cli([m.file, '--to', b])
    expect(dry.status).toBe(0)
    expect(dry.stdout).toContain('    before: 2 entries, every one of them goes:')
    expect(dry.stdout).toContain(`"url": "${PREVIOUS.url}"`)
    expect(dry.stdout).toContain(`"url": "${Q1.url}"`)
    expect(dry.stdout).not.toContain(`"url": "${YUKON.url}"`)
    expect(snapshot(b)).toEqual(before)
    const build = await checkBuild(m.file)
    const plan = planImagery(localTarget(b), build)
    expect(plan.before).toEqual([PREVIOUS, Q1])
    publishImagery(localTarget(b), build, plan)
    expect(catalogOf(b).sources.imagery).toEqual([m.entry, YUKON])
  })

  it('"already lists it so" only when the entry is this build’s and its file is there; a missing file is said', () => {
    const m = made()
    const LISTED_SO = 'catalog.json already lists it so: it is not changed.'
    // This build's entry listed, its file gone: not done.
    let b = bucket(live([{ ...m.entry }, YUKON]))
    let dry = cli([m.file, '--to', b])
    expect(dry.status).toBe(0)
    expect(dry.stdout).toContain(`File:  upload ${KEY}`)
    expect(dry.stdout).not.toContain(LISTED_SO)
    expect(dry.stdout).toContain('catalog.json already lists it so, but its file is not there: phones have no file until the publish puts it back.')
    // Another build's entry in the slot (the quarter before), its file there or not: not "listed so" either.
    rmSync(b, { recursive: true })
    b = bucket(live([PREVIOUS, YUKON]))
    dry = cli([m.file, '--to', b])
    expect(dry.stdout).not.toMatch(/already lists it so/)
    expect(dry.stdout).toContain('Nothing else in catalog.json changes, apart from "updated".')
    // Published, file and entry: done.
    expect(cli([m.file, '--publish', '--to', b]).status).toBe(0)
    expect(cli([m.file, '--to', b]).stdout).toContain(LISTED_SO)
  }, CLI_RUNS_TIMEOUT)

  it('run again once published: the file is skipped and catalog.json isn’t written', () => {
    const m = made()
    const b = bucket(live())
    expect(cli([m.file, '--publish', '--to', b]).status).toBe(0)
    const before = snapshot(b)
    const dry = cli([m.file, '--to', b])
    expect(dry.stdout).toContain(`${KEY} is already there at this file's size (${m.entry.bytes} bytes): skipped`)
    expect(dry.stdout).toContain('catalog.json already lists it so: it is not changed.')
    const r = cli([m.file, '--publish', '--to', b])
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`skip    ${KEY}`)
    expect(r.stdout).toContain(`catalog.json already lists ${KEY} as built: not changed`)
    expect(snapshot(b)).toEqual(before)
  })

  it('into the folder the build wrote to: refused (that is its own catalog.json)', () => {
    const m = made()
    const before = snapshot(m.root)
    const r = cli([m.file, '--publish', '--to', m.root])
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/is the folder the build wrote to: there is nothing to publish into it/)
    expect(snapshot(m.root)).toEqual(before)
  })
})

describe('refusals: nothing is uploaded, and catalog.json stays as it was', () => {
  let builds = 0
  /** Run a publish that must stop before uploading: the bucket folder ends exactly as it began. */
  async function stopsBeforeUpload(b: string, why: RegExp) {
    const m = made({ out: `out-${++builds}` })
    const before = snapshot(b)
    const build = await checkBuild(m.file)
    expect(() => publishImagery(localTarget(b), build)).toThrow(why)
    expect(snapshot(b)).toEqual(before)
    // The command line, dry run and publish, says the same and changes nothing.
    for (const args of [[m.file, '--to', b], [m.file, '--publish', '--to', b]]) {
      const r = cli(args)
      expect(r.status, args.join(' ')).toBe(1)
      expect(r.stderr).toMatch(why)
    }
    expect(snapshot(b)).toEqual(before)
  }

  it('no catalog.json in the bucket: imagery is never put into a new one', async () => {
    await stopsBeforeUpload(bucket(), /^There is no catalog\.json in .*\. Imagery is added to the catalog that lists the base map and terrain, never to a new one: publish those first \(docs\/hosting-r2\.md §6\)\. Nothing was published\.$/m)
  })

  it('a catalog.json that doesn’t read whole: empty, not JSON, not a catalog, or with an entry the app can’t read', async () => {
    const broken = /couldn't be read whole: .*\. Nothing was published, and catalog\.json was left as it is\./
    await stopsBeforeUpload(bucket(''), broken)
    rmSync(join(dir, 'bucket'), { recursive: true })
    await stopsBeforeUpload(bucket('{"format": "carmanah-catalog", "version": 1, "sou'), /it isn't JSON/)
    rmSync(join(dir, 'bucket'), { recursive: true })
    await stopsBeforeUpload(bucket({ hello: 'world' }), /it isn't a catalog this tool can read/)
    rmSync(join(dir, 'bucket'), { recursive: true })
    const c = live()
    c.packs.push({ ...c.packs[0], id: 'bad-pack', bbox: [-122, 50, -121] })
    await stopsBeforeUpload(bucket(c), /packs\[1\] \("bad-pack"\) isn't an entry the app can read, and a catalog written from this one would lose it/)
  }, CLI_RUNS_TIMEOUT)

  it('a catalog.json without the base map or terrain the app needs', async () => {
    const c = live()
    c.sources.terrain = []
    await stopsBeforeUpload(bucket(c), /lists no sources\.terrain, which the app needs: it isn't the catalog it should be\. Nothing was published, and catalog\.json was left as it is\./)
    rmSync(join(dir, 'bucket'), { recursive: true })
    const d = live() as Record<string, unknown> & Live
    d.sources = { imagery: [YUKON] } as unknown as Live['sources']
    await stopsBeforeUpload(bucket(d), /lists no sources\.basemap and no sources\.terrain/)
  })

  it('the file already in the bucket at another size: never replaced, never advice to delete a file in use or reuse its name', async () => {
    let b = bucket(live())
    mkdirSync(join(b, 'imagery/s2-quarterly/bc'), { recursive: true })
    writeFileSync(join(b, KEY), 'an earlier, different upload')
    const REVISE = `build it again with --revision 2 \\(build-satellite\\.ts; or the next number free\\), which names it imagery/s2-quarterly/bc/2026-q3-r2\\.pmtiles, and publish that: its entry takes the place of this one's\\.`
    // Not listed: a broken upload, or an earlier build kept on purpose: delete only if it was never published and nothing points at it.
    await stopsBeforeUpload(
      b,
      new RegExp(
        `^${esc(KEY)} is in .* at 28 bytes, not this file's \\d+, and a file there is never replaced\\. catalog\\.json doesn't list it\\. ` +
          `It is either a broken or unfinished upload, or an earlier build whose entry a newer one replaced, kept on purpose \\(app builds made while it was listed have its address built in\\)\\. ` +
          // With --to, the folder the run used, never the real bucket.
          `Only if it was never published, no app build in use points at it \\(VITE_SATELLITE_PMTILES_URL\\) and no other publish is running \\(its file may be up and not yet listed\\), delete ${esc(join(b, KEY))} and run this again\\. ` +
          `Otherwise leave it, and ${REVISE} Nothing was published\\.$`,
        'm',
      ),
    )
    // Listed: a quarter rebuilt after it was published. That file is live: leave it, publish this one under a new name.
    rmSync(b, { recursive: true })
    b = bucket(live([{ ...PREVIOUS, period: '2026-q3', url: KEY, bytes: 28 }, YUKON]))
    mkdirSync(join(b, 'imagery/s2-quarterly/bc'), { recursive: true })
    writeFileSync(join(b, KEY), 'an earlier, different upload')
    await stopsBeforeUpload(
      b,
      new RegExp(
        `^${esc(KEY)} is in .* at 28 bytes, not this file's \\d+, and a file there is never replaced\\. catalog\\.json lists that file: it is live\\. ` +
          `Leave it as it is: don't delete it, and don't put another file under its name \\(phones and caches keep it as unchanging for a year\\)\\. ` +
          `To publish this build, ${REVISE} Nothing was published\\.$`,
        'm',
      ),
    )
    const r = cli([made({ out: 'listed' }).file, '--to', b])
    expect(r.stderr).not.toMatch(/broken or unfinished upload|Delete it|delete it \(|delete \/|R2 →/)
  }, CLI_RUNS_TIMEOUT)

  it('a name catalog.json lists for another build, its file gone, isn’t used again; the same build’s own entry may have its file put back', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    // Listed for another build (other bytes), no file there.
    let b = bucket(live([{ ...m.entry, bytes: 999 }, YUKON]))
    const before = snapshot(b)
    expect(() => planImagery(localTarget(b), build)).toThrow(
      new RegExp(
        `^catalog\\.json in .* lists ${esc(KEY)} for another build, but no file is at that name\\. A listed name may have been served before \\(phones and caches keep a file there as unchanging for a year\\), ` +
          `so this build doesn't go up under it: build it again with --revision 2 .*which names it imagery/s2-quarterly/bc/2026-q3-r2\\.pmtiles, and publish that: its entry takes the place of this one's\\. Nothing was published\\.$`,
      ),
    )
    expect(snapshot(b)).toEqual(before)
    // Listed for this very build (its entry, bytes and all), the file gone: it goes back up.
    rmSync(b, { recursive: true })
    b = bucket(live([{ ...m.entry }, YUKON]))
    publishImagery(localTarget(b), build)
    expect(readFileSync(join(b, KEY)).equals(readFileSync(m.file))).toBe(true)
    expect(catalogOf(b).sources.imagery).toEqual([m.entry, YUKON])
  })

  it('past --revision 99 there is none left, and it says so', async () => {
    const m = made({ period: '2026-q3-r99' })
    const build = await checkBuild(m.file)
    expect(build.key).toBe('imagery/s2-quarterly/bc/2026-q3-r99.pmtiles')
    const b = bucket(live([{ ...m.entry, bytes: 28 }, YUKON]))
    mkdirSync(join(b, 'imagery/s2-quarterly/bc'), { recursive: true })
    writeFileSync(join(b, m.entry.url), 'an earlier, different upload')
    expect(() => planImagery(localTarget(b), build)).toThrow(
      /there is no --revision left for this period \(the build takes 2 to 99\), so it can't go up under a new name\. Nothing was published\.$/,
    )
  })

  it('the build’s own arguments: --revision names its file -rN; a wrong one stops before anything is read', () => {
    for (const source of ['cdse', 'aws-l2a']) {
      const args = readBuildArgs(['--source', source, '--revision', '2'], '/repo')
      expect(args.revision).toBe('2')
      expect(args.out).toBe(join('/repo', 'samples/bucket'))
      const named = outputKey({ source: args.source, area: 'bc', quarter: '2026-Q3', sceneDates: ['2026-09-01', '2026-09-18', '2026-08-30'], revision: args.revision })
      expect(named.key, source).toBe(source === 'cdse' ? 'imagery/s2-quarterly/bc/2026-q3-r2.pmtiles' : 'imagery/s2-l2a/bc/2026-09-18-r2.pmtiles')
    }
    expect(outputKey({ source: 'cdse', area: 'bc', quarter: '2026-Q3', revision: readBuildArgs([], '/repo').revision }).key).toBe(KEY)
    for (const bad of ['1', '100', 'x', '']) expect(() => readBuildArgs(['--revision', bad], '/repo'), bad).toThrow(/--revision is a whole number from 2 to 99/)
    // Every default, as the build has always had them (a resumed build must name and find its work as before).
    expect({ ...readBuildArgs([], '/repo') }).toEqual({
      source: 'cdse',
      area: 'bc',
      quarter: 'latest',
      'fill-quarters': '1',
      dates: '2026-07-01T00:00:00Z/2026-09-30T23:59:59Z',
      'max-cloud': '5',
      'max-zoom': '13',
      format: 'webp',
      quality: '80',
      out: join('/repo', 'samples/bucket'),
      'cache-mb': '1500',
      resume: false,
      estimate: false,
      'tile-kb': '10',
    })
    // build-satellite.ts takes its arguments and its file's name from these two, --revision passed on: nothing else names the file.
    const build = readFileSync(join(ROOT, 'scripts/imagery/build-satellite.ts'), 'utf8')
    expect(build).toMatch(/const args = readBuildArgs\(process\.argv\.slice\(2\), REPO\)/)
    expect(build).toMatch(/outputKey\(\{[^}]*\brevision: args\.revision\b[^}]*\}\)/)
    expect(build).not.toMatch(/\bparseArgs\(|\bimageryKey\(|\bperiodWithRevision\(/)
  })

  it('a second build of a period (--revision 2): publishes under its own name, takes the live entry’s place, and leaves the live file', async () => {
    expect(periodWithRevision('2026-q3')).toBe('2026-q3')
    expect(periodWithRevision('2026-q3', '2')).toBe('2026-q3-r2')
    expect(periodWithRevision('2026-09-18', '12')).toBe('2026-09-18-r12')
    for (const bad of ['', '0', '1', '02', 'x', '2b', '100', ' 2']) expect(() => periodWithRevision('2026-q3', bad), bad).toThrow(/--revision is a whole number from 2 to 99/)
    const first = made()
    const b = bucket(live([YUKON]))
    expect(cli([first.file, '--publish', '--to', b]).status).toBe(0)
    // Rebuilt with --revision 2: its own key, and the build's catalog.json entry for it in place of the first's.
    const second = made({ period: periodWithRevision('2026-q3', '2'), credit: CREDIT })
    expect(second.entry.url).toBe('imagery/s2-quarterly/bc/2026-q3-r2.pmtiles')
    const build = await checkBuild(second.file)
    const plan = planImagery(localTarget(b), build)
    expect(plan.before).toEqual([first.entry])
    publishImagery(localTarget(b), build, plan)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, second.entry])
    expect(readFileSync(join(b, KEY)).equals(readFileSync(first.file))).toBe(true)
    // A third would be -r3: the advice counts on from the name it finds.
    mkdirSync(join(b, 'imagery/s2-quarterly/bc'), { recursive: true })
    writeFileSync(join(b, second.entry.url), 'another upload')
    rmSync(join(b, KEY))
    const again = made({ out: 'again', period: '2026-q3-r2' })
    expect(cli([again.file, '--to', b]).stderr).toContain('--revision 3 (build-satellite.ts; or the next number free), which names it imagery/s2-quarterly/bc/2026-q3-r3.pmtiles')
  })
})

describe('refusals after the upload: catalog.json stays as it was', () => {
  /** The bucket folder, with its upload changed. */
  const withPut = (b: string, put: Target['put']): Target => ({ ...localTarget(b), put })

  /** What a publish says once its own upload stopped or left another size: look first, delete nothing on its word. */
  const LOOK_FIRST = `Run the dry run \\(the same command without --publish\\) before anything else: it reads what is at ${esc(KEY)} now and says whether it may be deleted\\. Delete nothing on the strength of this message: another publish may have put a file there\\.`

  it('the upload is missing, or the wrong size, once done: never "delete it"; the dry run says what may be deleted', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    const short = (file: string, key: string) => {
      mkdirSync(dirname(join(dir, 'bucket', key)), { recursive: true })
      writeFileSync(join(dir, 'bucket', key), readFileSync(file).subarray(0, -1))
    }
    const otherSize = `After the upload, ${esc(KEY)} is in .* at ${build.bytes - 1} bytes, not this file's ${build.bytes}\\. catalog\\.json was not changed\\. ${LOOK_FIRST}`
    // Listed with its file absent: an entry left behind (the file deleted by hand, say).
    const listedAbsent = live([{ ...m.entry }, YUKON])
    const cases: [string, unknown, Target['put'], RegExp][] = [
      ['missing', live(), () => {}, new RegExp(`^${esc(KEY)} isn't in .* after the upload\\. catalog\\.json was not changed\\. Run it again\\.$`)],
      ['short, not listed', live(), short, new RegExp(`^${otherSize}$`)],
      ['short, listed, its file absent', listedAbsent, short, new RegExp(`^${otherSize}$`)],
      // The upload itself stops on the short file, as upload.ts does after it uploads.
      ['short and stopped', live(), (file, key) => {
        short(file, key)
        throw new Error(`${key}: the bucket has ${build.bytes - 1} bytes, expected ${build.bytes}`)
      }, new RegExp(`^Uploading ${esc(KEY)} stopped: ${esc(KEY)}: the bucket has ${build.bytes - 1} bytes, expected ${build.bytes}\\. catalog\\.json was not changed\\. ${LOOK_FIRST}$`)],
      ['nothing and stopped', listedAbsent, () => {
        throw new Error('rclone copyto failed')
      }, new RegExp(`^Uploading ${esc(KEY)} stopped: rclone copyto failed\\. catalog\\.json was not changed\\. ${LOOK_FIRST}$`)],
    ]
    for (const [what, catalog, put, why] of cases) {
      rmSync(join(dir, 'bucket'), { recursive: true, force: true })
      const b = bucket(catalog)
      const before = readFileSync(join(b, 'catalog.json'))
      const said = errorOf(() => publishImagery(withPut(b, put), build))
      expect(said, what).toMatch(why)
      expect(said, what).not.toMatch(/Delete it|delete it \(|broken upload, never published|--remove/)
      expect(readFileSync(join(b, 'catalog.json')).equals(before), what).toBe(true)
    }
  })

  it('the other build lands and is listed while this one uploads, and this upload replaces its bytes: it says so, what to check, and never to run again', async () => {
    const mine = made({ out: 'mine' })
    const theirs = made({ out: 'theirs', credit: `${CREDIT} (another build of the same quarter)` })
    const build = await checkBuild(mine.file)
    const b = bucket(live())
    const plan = planImagery(localTarget(b), build)
    expect(plan.there).toBeNull()
    // As rclone copyto does: the name was free when it began; the other's file and entry land; then this upload's bytes go over it.
    const overlap = withPut(b, (file, key) => {
      mkdirSync(dirname(join(b, key)), { recursive: true })
      writeFileSync(join(b, key), readFileSync(theirs.file))
      writeFileSync(join(b, 'catalog.json'), asWritten(live([YUKON, theirs.entry])))
      writeFileSync(join(b, key), readFileSync(file))
    })
    const said = errorOf(() => publishImagery(overlap, build, plan))
    expect(said).toBe(
      `catalog.json in ${b} now lists ${KEY} for another build (${theirs.entry.bytes} bytes), published while this one was uploading under the same name. ` +
        `This upload may have replaced that build's file: the name was free when it began, and an upload doesn't stop for a file that lands meanwhile. ` +
        `catalog.json was not changed by this run. Don't run this again. Check: the dry run (the same command without --publish) shows the size of the file at ${KEY}; ` +
        `if it isn't the ${theirs.entry.bytes} bytes catalog.json lists, that entry no longer matches its file and phones would read this build's bytes as that build. ` +
        `Then take the entry out (node scripts/imagery/publish.ts --remove ${KEY} --to ${b}, a dry run first, then the same with --publish) and publish one of the two builds again under a new name ` +
        `(--revision): this name has been served with two files. Never start a second publish until the first has ended.`,
    )
    // As it says: the bucket lists theirs and holds this build's bytes; the dry run shows the size.
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, theirs.entry])
    expect(statSync(join(b, KEY)).size).toBe(mine.entry.bytes)
    const dry = cli([mine.file, '--to', b]).stdout
    expect(dry).toContain(`File:  ${KEY} is already there at this file's size (${mine.entry.bytes} bytes): skipped`)
    expect(dry).toMatch(new RegExp(` {4}before:\\n[^]*"bytes": ${theirs.entry.bytes},[^]* {4}after:`))
  })

  it('two builds of one period published at overlapping times: the other is listed while this one uploads; this one never says to delete the live file', async () => {
    // B: this publish. A: another build of the same period, published from another window while B uploads.
    const mine = made({ out: 'mine' })
    const theirs = made({ out: 'theirs', credit: `${CREDIT} (another build of the same quarter)` })
    expect(theirs.entry.bytes).not.toBe(mine.entry.bytes)
    const build = await checkBuild(mine.file)
    for (const how of ['refused', 'answered with theirs'] as const) {
      rmSync(join(dir, 'bucket'), { recursive: true, force: true })
      const b = bucket(live())
      const plan = planImagery(localTarget(b), build)
      expect(plan.there).toBeNull()
      // During B's upload, A's file lands and A's publish lists it.
      const overlap = withPut(b, (file, key) => {
        mkdirSync(dirname(join(b, key)), { recursive: true })
        writeFileSync(join(b, key), readFileSync(theirs.file))
        writeFileSync(join(b, 'catalog.json'), asWritten(live([YUKON, theirs.entry])))
        // Then B's upload: refused, as upload.ts refuses a name holding another size; or "done", leaving A's file there.
        if (how === 'refused') localTarget(b).put(file, key)
      })
      const said = errorOf(() => publishImagery(overlap, build, plan))
      expect(said, how).toMatch(new RegExp(`${LOOK_FIRST}$`))
      expect(said, how).not.toMatch(/Delete it|delete it|broken upload|never published/)
      // A is untouched, and listed.
      expect(readFileSync(join(b, KEY)).equals(readFileSync(theirs.file)), how).toBe(true)
      expect(catalogOf(b).sources.imagery, how).toEqual([YUKON, theirs.entry])
      // The dry run reads what is there now: live, leave it.
      const dry = cli([mine.file, '--to', b])
      expect(dry.status, how).toBe(1)
      expect(dry.stderr, how).toContain('catalog.json lists that file: it is live. Leave it as it is: don\'t delete it')
    }
  }, CLI_RUNS_TIMEOUT)

  it('catalog.json changed while the file was uploading (another publish): it stops; run again, it finishes and keeps that change', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    const b = bucket(live())
    const other = live()
    other.packs.unshift({ ...other.packs[0], id: 'other-pack', url: 'packs/other-pack/pack.json' })
    other.updated = '2026-12-29T11:00:00Z'
    const meanwhile = withPut(b, (file, key) => {
      localTarget(b).put(file, key)
      if (key === KEY) writeFileSync(join(b, 'catalog.json'), asWritten(other))
    })
    const said = errorOf(() => publishImagery(meanwhile, build))
    expect(said).toMatch(/^catalog\.json in .* changed while the file was uploading \(another publish wrote it\)\. The file is up; catalog\.json was not changed by this run\. Look at the dry run/)
    expect(said).toMatch(PUBLISH_NEXT)
    expect(readFileSync(join(b, 'catalog.json'), 'utf8')).toBe(asWritten(other))
    expect(existsSync(join(b, KEY))).toBe(true)
    const r = cli([m.file, '--publish', '--to', b])
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`skip    ${KEY}`)
    const c = catalogOf(b)
    expect(c.packs.map((p) => p.id)).toEqual(['other-pack', 'c40983-20261118'])
    expect(c.sources.imagery).toEqual([YUKON, m.entry])
  })

  it('catalog.json gone by then, or unreadable: no catalog written; the packs tool’s guards hold', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    let b = bucket(live())
    const gone = withPut(b, (file, key) => {
      localTarget(b).put(file, key)
      rmSync(join(b, 'catalog.json'))
    })
    expect(() => publishImagery(gone, build)).toThrow(/was there before the uploads and isn't now, so no new one was written/)
    expect(existsSync(join(b, 'catalog.json'))).toBe(false)

    rmSync(b, { recursive: true })
    b = bucket(live())
    const emptied = withPut(b, (file, key) => {
      localTarget(b).put(file, key)
      writeFileSync(join(b, 'catalog.json'), '')
    })
    expect(() => publishImagery(emptied, build)).toThrow(/it is empty \(0 bytes\)\. The files are uploaded, but catalog\.json was not changed\./)
    expect(statSync(join(b, 'catalog.json')).size).toBe(0)
  })
})

describe('failures while looking, writing or reading back: it says what may have happened, and what to do next', () => {
  /** The bucket folder, with one of its methods changed. */
  const changed = (b: string, change: Partial<Target>): Target => ({ ...localTarget(b), ...change })

  it('the listing of the file’s folder fails: before the upload, nothing is published; after it, catalog.json isn’t changed', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    const b = bucket(live())
    const before = snapshot(b)
    const failing = changed(b, {
      sizeOf: () => {
        throw new Error("couldn't list it: made-up failure")
      },
    })
    expect(() => publishImagery(failing, build)).toThrow(
      new RegExp(`^Couldn't see whether ${esc(KEY)} is in .* yet \\(couldn't list it: made-up failure\\)\\. Nothing was published\\. Run it again\\.$`),
    )
    expect(snapshot(b)).toEqual(before)
    let looks = 0
    const afterUpload = changed(b, {
      sizeOf: (key) => {
        if (++looks > 1) throw new Error('made-up failure')
        return localTarget(b).sizeOf(key)
      },
    })
    expect(() => publishImagery(afterUpload, build)).toThrow(
      new RegExp(`^Couldn't see whether ${esc(KEY)} is in .* after the upload \\(made-up failure\\)\\. catalog\\.json was not changed\\. Run the dry run \\(the same command without --publish\\) before anything else`),
    )
    expect(readFileSync(join(b, 'catalog.json'), 'utf8')).toBe(asWritten(live()))
    publishImagery(localTarget(b), build)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])
  })

  it('writing catalog.json fails: it may or may not have been written; look at the dry run; then running again finishes', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    const b = bucket(live())
    const failing = changed(b, {
      put: (file, key) => {
        if (key === 'catalog.json') throw new Error('rclone copyto failed: made-up')
        localTarget(b).put(file, key)
      },
    })
    const said = /^Writing catalog\.json in .* stopped: rclone copyto failed: made-up\. It may or may not have been written\. /
    expect(() => publishImagery(failing, build)).toThrow(said)
    expect(() => publishImagery(failing, build)).toThrow(PUBLISH_NEXT)
    expect(readFileSync(join(b, 'catalog.json'), 'utf8')).toBe(asWritten(live()))
    expect(cli([m.file, '--to', b]).stdout).toMatch(/ {4}before:\n {6}none\n/)
    const r = cli([m.file, '--publish', '--to', b])
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`skip    ${KEY}`)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])

    // A removal has its own next step. Not written: running it again takes the entry out.
    expect(() => removeImagery(failing, planRemoval(localTarget(b), KEY))).toThrow(said)
    expect(() => removeImagery(failing, planRemoval(localTarget(b), KEY))).toThrow(REMOVE_NEXT)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])
    // Written, though the write said it failed: running it again says there is nothing to take out. That is the end of it.
    const wroteThenFailed = changed(b, {
      put: (file, key) => {
        localTarget(b).put(file, key)
        throw new Error('rclone copyto failed: made-up')
      },
    })
    expect(() => removeImagery(wroteThenFailed, planRemoval(localTarget(b), KEY))).toThrow(REMOVE_NEXT)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON])
    const again = cli(['--remove', KEY, '--publish', '--to', b])
    expect(again.stderr).toContain(`lists no imagery entry for ${KEY}: there is nothing to take out. Nothing was changed.`)
  })

  it('reading catalog.json back fails, or finds another entry there: it says so, and what to look at first', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    const b = bucket(live())
    // Reads: the plan's, the one right before the write, then the read-back.
    let reads = 0
    const noReadBack = changed(b, {
      getCatalog: () => {
        if (++reads > 2) throw new Error('made-up read failure')
        return localTarget(b).getCatalog()
      },
    })
    expect(() => publishImagery(noReadBack, build)).toThrow(/^catalog\.json in .* was written, but couldn't be read back to check it \(made-up read failure\)\. Look at the dry run/)
    reads = 0
    expect(() => publishImagery(noReadBack, build)).not.toThrow()
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])
    // A removal whose read-back fails says its own next step.
    reads = 2
    expect(() => removeImagery(noReadBack, planRemoval(localTarget(b), KEY))).toThrow(
      /^catalog\.json in .* was written, but couldn't be read back to check it \(made-up read failure\)\. Run the same --remove command again/,
    )
  })

  it('two publishes clash: another build’s entry lands last; it says not to run again before deciding, and the dry run shows that entry', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    const b = bucket(live())
    // Another publish (Q4, the same area and product) writes catalog.json just after this one does.
    const Q4 = { ...m.entry, period: '2026-q4', url: 'imagery/s2-quarterly/bc/2026-q4.pmtiles' }
    const clash = changed(b, {
      put: (file, key) => {
        localTarget(b).put(file, key)
        if (key === 'catalog.json') writeFileSync(join(b, 'catalog.json'), asWritten(live([YUKON, Q4])))
      },
    })
    const said = errorOf(() => publishImagery(clash, build))
    expect(said).toMatch(new RegExp(`^catalog\\.json in .* was written, but read back it doesn't list ${esc(KEY)} as written: something else may have written it at the same moment\\. Look at the dry run`))
    expect(said).toMatch(PUBLISH_NEXT)
    // The dry run shows the other build's entry under "before": the sign not to run this again yet.
    const dry = cli([m.file, '--to', b])
    expect(dry.stdout).toMatch(new RegExp(` {4}before:\\n {6}\\{\\n[^]*"url": "${esc(Q4.url)}"[^]* {4}after:`))
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, Q4])
  })
})

describe('taking an entry back out (a bad build): the same guards', () => {
  it('a dry run first, changing nothing; then only that entry goes, the file stays', () => {
    const b = bucket(live([PREVIOUS, YUKON]))
    mkdirSync(join(b, 'imagery/s2-quarterly/bc'), { recursive: true })
    writeFileSync(join(b, PREVIOUS.url), 'x'.repeat(999))
    const before = snapshot(b)
    const dry = cli(['--remove', PREVIOUS.url, '--to', b])
    expect(dry.stderr).toBe('')
    expect(dry.status).toBe(0)
    expect(dry.stdout).toMatch(new RegExp(`Its sources\\.imagery entry for ${PREVIOUS.url.replace(/\./g, '\\.')}:\\n {4}before:\\n {6}\\{\\n {8}"area": "bc",`))
    expect(dry.stdout).toMatch(/ {4}after:\n {6}none\n/)
    expect(dry.stdout).toContain(`--remove ${PREVIOUS.url}`)
    expect(dry.stdout).toMatch(/ --publish\n$/)
    expect(snapshot(b)).toEqual(before)

    const r = cli(['--remove', PREVIOUS.url, '--publish', '--to', b])
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`checked catalog.json read back: ${PREVIOUS.url} is no longer listed`)
    expect(r.stdout).toContain('The file itself is still there')
    const after = catalogOf(b)
    expect(after.sources.imagery).toEqual([YUKON])
    const back = { ...after, updated: live().updated, sources: { ...after.sources, imagery: [PREVIOUS, YUKON] } }
    expect(asWritten(back)).toBe(asWritten(live([PREVIOUS, YUKON])))
    expect(statSync(join(b, PREVIOUS.url)).size).toBe(999)
  })

  it('an entry that isn’t listed, a key that isn’t imagery, a broken catalog or one without the base map: refused, nothing changed', () => {
    const b = bucket(live())
    const before = snapshot(b)
    expect(() => planRemoval(localTarget(b), PREVIOUS.url)).toThrow(/lists no imagery entry for imagery\/s2-quarterly\/bc\/2026-q2\.pmtiles: there is nothing to take out\. Nothing was changed\./)
    expect(() => planRemoval(localTarget(b), 'basemap/bc/20261215_080022_pt.pmtiles')).toThrow(/isn't an imagery file's key in the bucket/)
    expect(() => planRemoval(localTarget(b), 'catalog.json')).toThrow(/isn't an imagery file's key in the bucket/)
    for (const args of [['--remove', PREVIOUS.url, '--publish', '--to', b], ['--remove', 'catalog.json', '--publish', '--to', b]]) {
      expect(cli(args).status).toBe(1)
    }
    expect(snapshot(b)).toEqual(before)

    writeFileSync(join(b, 'catalog.json'), '<html>error</html>')
    expect(() => planRemoval(localTarget(b), YUKON.url)).toThrow(/it isn't JSON\. Nothing was published, and catalog\.json was left as it is/)
    const c = live([YUKON])
    c.sources.basemap = []
    writeFileSync(join(b, 'catalog.json'), asWritten(c))
    expect(() => planRemoval(localTarget(b), YUKON.url)).toThrow(/lists no sources\.basemap, which the app needs/)
    rmSync(join(b, 'catalog.json'))
    expect(() => planRemoval(localTarget(b), YUKON.url)).toThrow(/^There is no catalog\.json in /)
  })

  it('the same file listed twice: the dry run shows both, and both go', () => {
    const b = bucket(live([PREVIOUS, YUKON, { ...PREVIOUS, note: 'a second copy' }]))
    const dry = cli(['--remove', PREVIOUS.url, '--to', b])
    expect(dry.status).toBe(0)
    expect(dry.stdout).toContain('    before: 2 entries, every one of them goes:')
    expect(dry.stdout).toContain('"note": "a second copy"')
    expect(planRemoval(localTarget(b), PREVIOUS.url).before).toHaveLength(2)
    expect(cli(['--remove', PREVIOUS.url, '--publish', '--to', b]).status).toBe(0)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON])
  })

  it('in the code: removeImagery writes the one read it planned from', () => {
    const b = bucket(live([PREVIOUS, YUKON]))
    const plan = planRemoval(localTarget(b), YUKON.url)
    removeImagery(localTarget(b), plan)
    expect(catalogOf(b).sources.imagery).toEqual([PREVIOUS])
    // The plan's copy isn't changed by it.
    expect((plan.catalog.sources as Live['sources']).imagery).toEqual([PREVIOUS, YUKON])
  })
})

describe('against the bucket, through rclone (the stand-in), as the owner runs it', () => {
  const REMOTE = 'standin-r2'
  const BUCKET = 'standin-bucket'
  const WHERE = `${REMOTE}:${BUCKET}`
  let env: NodeJS.ProcessEnv
  let log: string
  const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : [])
  /** [file sent, key] for every upload. */
  const uploads = () => calls().filter((c) => c[0] === 'copyto').map((c) => [c[1], c[2].slice(`${WHERE}/`.length)])

  beforeEach(() => {
    const bin = join(dir, 'bin')
    mkdirSync(bin)
    writeFileSync(join(bin, 'rclone'), RCLONE_STANDIN)
    chmodSync(join(bin, 'rclone'), 0o755)
    writeFileSync(join(dir, 'rclone.conf'), '')
    log = join(dir, 'calls.log')
    env = {
      PATH: `${bin}${delimiter}${process.env.PATH ?? ''}`,
      RCLONE_CONFIG: join(dir, 'rclone.conf'),
      R2_REMOTE: REMOTE,
      R2_BUCKET: BUCKET,
      STANDIN_BUCKET: bucket(live()),
      STANDIN_LOG: log,
      STANDIN_FAIL: '',
      TMPDIR: mkdtempSync(join(dir, 'tmp-')),
    }
  })

  it('after a publish it suggests the check from outside; after a removal it doesn’t (the file is no longer listed), and says never to reuse the name', () => {
    const m = made()
    const published = cli([m.file, '--publish'], env)
    expect(published.status).toBe(0)
    expect(published.stdout).toContain(`npm run packs:check -- <the bucket's public address> --key ${KEY}`)
    const removed = cli(['--remove', KEY, '--publish'], env)
    expect(removed.status).toBe(0)
    expect(removed.stdout).not.toContain('packs:check')
    expect(removed.stdout).toContain(
      'Never publish another build under this name, even once the file is deleted: phones and caches may keep the old one as unchanging for a year. ' +
        'A fixed build goes up under a new name (build-satellite.ts --revision).',
    )
  })

  it('another build listed under this name during the upload, through rclone: the advice names the bucket, no --to', () => {
    const m = made()
    const meanwhile = join(dir, 'meanwhile-catalog.json')
    writeFileSync(meanwhile, asWritten(live([YUKON, { ...m.entry, bytes: 999 }])))
    const r = cli([m.file, '--publish'], { ...env, STANDIN_MEANWHILE: meanwhile })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`catalog.json in ${WHERE} now lists ${KEY} for another build (999 bytes), published while this one was uploading under the same name.`)
    expect(r.stderr).toContain(`(node scripts/imagery/publish.ts --remove ${KEY}, a dry run first, then the same with --publish)`)
    expect(r.stderr).not.toContain('--to')
  })

  it('a dry run only reads; then --publish uploads the file, then the catalog, and never the build’s own catalog.json', () => {
    const m = made()
    const local = readFileSync(m.localCatalog)
    const b = env.STANDIN_BUCKET!
    const before = snapshot(b)
    const dry = cli([m.file], env)
    expect(dry.stderr).toBe('')
    expect(dry.status).toBe(0)
    expect(dry.stdout).toContain(`Target: ${WHERE}`)
    expect(calls().map((c) => c[0])).not.toContain('copyto')
    expect(snapshot(b)).toEqual(before)

    const r = cli([m.file, '--publish'], env)
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`upload  ${KEY}`)
    expect(r.stdout).toContain(`Published ${KEY} to ${WHERE}.`)
    // The file first, then catalog.json, from a temporary file: never the build's catalog.json.
    expect(uploads().map(([, key]) => key)).toEqual([KEY, 'catalog.json'])
    expect(uploads()[0][0]).toBe(m.file)
    expect(uploads()[1][0]).not.toBe(m.localCatalog)
    expect(dirname(uploads()[1][0])).toBe(env.TMPDIR)
    expect(readdirSync(env.TMPDIR!)).toEqual([])
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])
    expect(catalogOf(b).sources.basemap).toEqual(live().sources.basemap)
    expect(readFileSync(m.localCatalog).equals(local)).toBe(true)
  })

  it('an upload rclone cuts short, or never makes: stopped, catalog.json as it was', () => {
    const m = made()
    const b = env.STANDIN_BUCKET!
    const catalog = readFileSync(join(b, 'catalog.json'))
    for (const fail of ['copyto-short', 'copyto-none']) {
      rmSync(join(b, 'imagery'), { recursive: true, force: true })
      const r = cli([m.file, '--publish'], { ...env, STANDIN_FAIL: fail })
      expect(r.status, fail).toBe(1)
      expect(r.stderr).toMatch(new RegExp(`Uploading ${KEY.replace(/\./g, '\\.')} stopped: ${KEY.replace(/\./g, '\\.')}: the bucket has (no such file|${m.entry.bytes - 1} bytes), expected ${m.entry.bytes}\\. catalog\\.json was not changed\\.`))
      expect(readFileSync(join(b, 'catalog.json')).equals(catalog)).toBe(true)
    }
    expect(uploads().map(([, key]) => key)).toEqual([KEY, KEY])
  })

  it('no flag ever uploads the build’s catalog.json: publish, dry run, removal, refusals', () => {
    const m = made()
    const b = env.STANDIN_BUCKET!
    const runs: string[][] = [
      [m.file],
      [m.file, '--publish'],
      [m.file, '--publish'],
      ['--remove', KEY],
      ['--remove', KEY, '--publish'],
      [m.localCatalog, '--publish'],
      ['--remove', 'catalog.json', '--publish'],
      [m.file, '--publish', '--to', m.root],
    ]
    // Copies of the build's catalog.json elsewhere: under the same name, and posing as a build beside a copy of itself.
    const copy = join(dir, 'elsewhere', 'catalog.json')
    mkdirSync(dirname(copy), { recursive: true })
    writeFileSync(copy, readFileSync(m.localCatalog))
    const posing = join(dir, 'posing', ...KEY.split('/'))
    mkdirSync(dirname(posing), { recursive: true })
    writeFileSync(posing, readFileSync(m.localCatalog))
    writeFileSync(join(dir, 'posing', 'catalog.json'), readFileSync(m.localCatalog))
    const local = bucket()
    runs.push([copy, '--publish'], [posing, '--publish'], [posing, '--publish', '--to', local], ['--remove', copy, '--publish'])
    // What ends up in the bucket (and the local folder) is never those bytes, whatever path they came from.
    const theirs = readFileSync(m.localCatalog).toString('base64')
    for (const args of runs) {
      cli(args, env)
      for (const folder of [b, local]) expect(Object.values(snapshot(folder)), args.join(' ')).not.toContain(theirs)
      expect(catalogOf(b).sources.basemap, args.join(' ')).toEqual(live().sources.basemap)
    }
    expect(uploads().length).toBeGreaterThan(0)
    for (const [file] of uploads()) expect([m.localCatalog, copy, posing]).not.toContain(file)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON])
  }, CLI_RUNS_TIMEOUT)

  it('an empty --to or --remove (an unset variable) is refused: never the bucket, never a publish', () => {
    const m = made()
    for (const args of [
      [m.file, '--to', '', '--publish'],
      [m.file, '--to=', '--publish'],
      [m.file, '--to', ' ', '--publish'],
      ['--remove', '', '--publish'],
      [m.file, '--remove', '', '--publish'],
    ]) {
      const r = cli(args, env)
      expect(r.status, JSON.stringify(args)).toBe(2)
      expect(r.stderr).toMatch(/^--(to|remove) was given an empty value \(an unset variable\?\)\. Nothing was published\.$/m)
    }
    expect(calls()).toEqual([])
  })

  it('rclone can’t list the file’s folder, or can’t write catalog.json: what it says is true, and running again finishes', () => {
    const m = made()
    const b = env.STANDIN_BUCKET!
    let r = cli([m.file, '--publish'], { ...env, STANDIN_FAIL: 'lsjson:imagery/s2-quarterly/bc' })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(new RegExp(`Couldn't see whether ${esc(KEY)} is in ${WHERE} yet \\(couldn't list ${WHERE}/imagery/s2-quarterly/bc: .*StatusCode: 500\\)\\. Nothing was published\\.`))
    expect(uploads()).toEqual([])
    r = cli([m.file, '--publish'], { ...env, STANDIN_FAIL: 'copyto:catalog.json' })
    expect(r.status).toBe(1)
    // rclone's own words come first (it writes to the terminal itself), then the tool's.
    expect(r.stderr).toMatch(/StatusCode: 500\n/)
    expect(r.stderr).toMatch(new RegExp(`Writing catalog\\.json in ${WHERE} stopped: rclone copyto failed\\. It may or may not have been written\\. Look at the dry run`))
    expect(readFileSync(join(b, 'catalog.json'), 'utf8')).toBe(asWritten(live()))
    expect(cli([m.file, '--publish'], env).status).toBe(0)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])
  })

  it('a bucket catalog that rclone reads short: stopped before anything is uploaded', () => {
    const m = made()
    const r = cli([m.file, '--publish'], { ...env, STANDIN_FAIL: 'cat-short' })
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/catalog\.json in standin-r2:standin-bucket is \d+ bytes, but rclone read 40 of them\. Nothing was published\./)
    expect(uploads()).toEqual([])
  })
})

describe('check it from outside: scripts/packs/check-hosting.ts on what was published', () => {
  let server: Server | undefined
  afterEach(() => void server?.close())

  it('the file answers with ranges, an ETag and its cache header, and is listed in catalog.json at its size', async () => {
    const m = made()
    const b = bucket(live())
    expect(cli([m.file, '--publish', '--to', b]).status).toBe(0)
    server = await startServer({ root: b, port: 0 })
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    let result = await checkHosting(base, { key: KEY })
    expect(result.ok, result.lines.join('\n')).toBe(true)
    const text = result.lines.join('\n')
    expect(text).toContain(`ok    ${KEY}: listed in catalog.json (sources.imagery), at the size it lists`)
    expect(text).toContain(`ok    ${KEY}: Cache-Control "public, max-age=31536000, immutable"`)
    expect(text).toMatch(/capacitor:\/\/localhost: preflight \+ range read OK/)

    // A catalog that lists another size fails; so does one that doesn't list it, or none at all.
    const c = catalogOf(b)
    ;(c.sources.imagery as { bytes: number }[])[1].bytes = 5
    writeFileSync(join(b, 'catalog.json'), asWritten(c))
    result = await checkHosting(base, { key: KEY })
    expect(result.ok).toBe(false)
    expect(result.lines.join('\n')).toContain(`FAIL  ${KEY}: catalog.json (sources.imagery) lists 5 bytes, and the bucket serves ${m.entry.bytes}`)
    writeFileSync(join(b, 'catalog.json'), asWritten(live()))
    result = await checkHosting(base, { key: KEY })
    expect(result.ok).toBe(false)
    expect(result.lines.join('\n')).toContain(`FAIL  ${KEY}: not listed in catalog.json's sources.imagery, as a published imagery file must be`)
    // Listed, but not in sources.imagery: not listed as imagery.
    const elsewhere = live()
    elsewhere.sources.basemap.push({ ...elsewhere.sources.basemap[0], url: KEY, bytes: m.entry.bytes })
    writeFileSync(join(b, 'catalog.json'), asWritten(elsewhere))
    result = await checkHosting(base, { key: KEY })
    expect(result.ok).toBe(false)
    expect(result.lines.join('\n')).toContain(`FAIL  ${KEY}: not listed in catalog.json's sources.imagery`)
    rmSync(join(b, 'catalog.json'))
    result = await checkHosting(base, { key: KEY })
    expect(result.ok).toBe(false)
    expect(result.lines.join('\n')).toContain(`FAIL  ${KEY}: not listed: there is no catalog.json, and a published imagery file must be listed in its sources.imagery`)

    // A base map file the catalog doesn't list (the previous build, kept a month) is still only a note.
    writeFileSync(join(b, 'catalog.json'), asWritten(live()))
    mkdirSync(join(b, 'basemap/bc'), { recursive: true })
    writeFileSync(join(b, 'basemap/bc/previous.pmtiles'), readFileSync(m.file))
    result = await checkHosting(base, { key: 'basemap/bc/previous.pmtiles' })
    expect(result.ok, result.lines.join('\n')).toBe(true)
    expect(result.lines.join('\n')).toContain('note  basemap/bc/previous.pmtiles: not listed in catalog.json')
  })

  /** `node scripts/packs/check-hosting.ts ...args`, without blocking this process (it serves the bucket). */
  const checkCli = (...args: string[]) =>
    new Promise<{ status: number | null; stdout: string; stderr: string }>((done) => {
      const child = spawn(process.execPath, ['scripts/packs/check-hosting.ts', ...args], { cwd: ROOT })
      let stdout = ''
      let stderr = ''
      child.stdout.on('data', (d) => (stdout += d))
      child.stderr.on('data', (d) => (stderr += d))
      child.on('close', (status) => done({ status, stdout, stderr }))
    })

  it('a key is taken only as the bucket names it: an address, a leading / or ./, or an empty key is refused; --key=… is read', async () => {
    for (const plain of [KEY, 'LICENSE.txt', 'catalog.json', 'basemap/bc/20261215_080022_pt.pmtiles']) expect(keyProblem(plain), plain).toBeNull()
    const wrong: [string, RegExp][] = [
      ['', /empty \(an unset variable\?\)/],
      [' ', /empty/],
      [`/${KEY}`, /starts with \/ or \.\//],
      [`./${KEY}`, /starts with \/ or \.\//],
      [`../${KEY}`, /starts with \/ or \.\//],
      [`https://pub-XXXX.r2.dev/${KEY}`, /it is an address/],
      [`http://127.0.0.1:8787/${KEY}`, /it is an address/],
      ['imagery//bc/2026-q3.pmtiles', /an empty, \. or \.\. part/],
      ['imagery/../catalog.json', /an empty, \. or \.\. part/],
      [`${KEY}?x=1`, /a space, \?, #, % or \\ in it/],
      [`%69magery/s2-quarterly/bc/2026-q3.pmtiles`, /a space, \?, #, % or \\ in it/],
      [`imagery/s2-quarterly/bc/2026%2Dq3.pmtiles`, /%/],
    ]
    for (const [key, why] of wrong) expect(keyProblem(key), JSON.stringify(key)).toMatch(why)

    const m = made()
    const b = bucket(live())
    expect(cli([m.file, '--publish', '--to', b]).status).toBe(0)
    server = await startServer({ root: b, port: 0 })
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`

    // In the code: refused before anything is fetched.
    for (const [key] of wrong) {
      let fetched = 0
      const result = await checkHosting(base, { key, fetch: (() => (fetched++, Promise.reject(new Error('no')))) as typeof fetch })
      expect(result.ok, JSON.stringify(key)).toBe(false)
      expect(result.lines[0]).toMatch(new RegExp(`^ {2}FAIL {2}--key ${esc(JSON.stringify(key))}: `))
      expect(fetched).toBe(0)
    }

    // From the command line: --key=… is read; the wrong forms stop with exit 2, nothing checked.
    let r = await checkCli(base, `--key=${KEY}`)
    expect(r.stderr).toBe('')
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`ok    ${KEY}: listed in catalog.json (sources.imagery), at the size it lists`)
    expect(r.stdout).toContain('All checks passed.')
    for (const key of ['', `/${KEY}`, `./${KEY}`, `${base}${KEY}`]) {
      r = await checkCli(base, '--key', key)
      expect(r.status, JSON.stringify(key)).toBe(2)
      expect(r.stderr).toMatch(new RegExp(`^--key ${esc(JSON.stringify(key))}: .*\\. Nothing was checked\\.\\n`))
      expect(r.stdout).toBe('')
    }
    // The order of arguments doesn't matter; two addresses, or none, is a usage error.
    expect((await checkCli('--key', KEY, base)).status).toBe(0)
    expect((await checkCli(base, base)).status).toBe(2)
    expect((await checkCli('--key', KEY)).status).toBe(2)
  }, CLI_RUNS_TIMEOUT)
})
