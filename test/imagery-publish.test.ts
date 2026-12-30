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
import { spawnSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkBuild, planImagery, planRemoval, publishImagery, removeImagery } from '../scripts/imagery/publish.ts'
import { addImageryEntry, COPERNICUS_LICENCE, imageryKey, type Catalog, type ImageryEntry } from '../scripts/imagery/lib/catalog.ts'
import { SpoolWriter } from '../scripts/imagery/lib/pmtiles-out.ts'
import { checkHosting } from '../scripts/packs/check-hosting.ts'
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

  it('run again once published: the file is skipped and catalog.json isn’t written', () => {
    const m = made()
    const b = bucket(live())
    expect(cli([m.file, '--publish', '--to', b]).status).toBe(0)
    const before = snapshot(b)
    const dry = cli([m.file, '--to', b])
    expect(dry.stdout).toContain(`${KEY} is already there at this file's size: skipped`)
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
  })

  it('a catalog.json without the base map or terrain the app needs', async () => {
    const c = live()
    c.sources.terrain = []
    await stopsBeforeUpload(bucket(c), /lists no sources\.terrain, which the app needs: it isn't the catalog it should be\. Nothing was published, and catalog\.json was left as it is\./)
    rmSync(join(dir, 'bucket'), { recursive: true })
    const d = live() as Record<string, unknown> & Live
    d.sources = { imagery: [YUKON] } as unknown as Live['sources']
    await stopsBeforeUpload(bucket(d), /lists no sources\.basemap and no sources\.terrain/)
  })

  it('the file already in the bucket at another size: never replaced; delete it only when catalog.json doesn’t list it', async () => {
    let b = bucket(live())
    mkdirSync(join(b, 'imagery/s2-quarterly/bc'), { recursive: true })
    writeFileSync(join(b, KEY), 'an earlier, different upload')
    await stopsBeforeUpload(
      b,
      new RegExp(
        `^${esc(KEY)} is in .* at 28 bytes, not this file's \\d+, and a file there is never replaced\\. catalog\\.json doesn't list it, so it is a broken or unfinished upload, ` +
          `unless the app's VITE_SATELLITE_PMTILES_URL points at it: delete it \\(R2 → carmanah-maps → Objects\\), then run this again\\. Nothing was published\\.$`,
        'm',
      ),
    )
    // Listed: a quarter rebuilt after it was published. That file is live: never "delete it".
    rmSync(b, { recursive: true })
    b = bucket(live([{ ...PREVIOUS, period: '2026-q3', url: KEY, bytes: 28 }, YUKON]))
    mkdirSync(join(b, 'imagery/s2-quarterly/bc'), { recursive: true })
    writeFileSync(join(b, KEY), 'an earlier, different upload')
    const live_ = new RegExp(
      `^${esc(KEY)} is in .* at 28 bytes, not this file's \\d+, and a file there is never replaced\\. catalog\\.json lists that file: it is live, so don't delete it\\. ` +
        `Publish this build under a new period instead\\. \\(To replace it after all: take its entry out first, --remove ${esc(KEY)}, point the app's VITE_SATELLITE_PMTILES_URL away from it, and only then delete it\\.\\) Nothing was published\\.$`,
      'm',
    )
    await stopsBeforeUpload(b, live_)
    const r = cli([made({ out: 'listed' }).file, '--to', b])
    expect(r.stderr).not.toMatch(/broken or unfinished upload/)
  })
})

describe('refusals after the upload: catalog.json stays as it was', () => {
  /** The bucket folder, with its upload changed. */
  const withPut = (b: string, put: Target['put']): Target => ({ ...localTarget(b), put })

  it('the upload is missing, or the wrong size, once done', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    for (const [what, put, why] of [
      ['missing', () => {}, new RegExp(`^${KEY.replace(/\./g, '\\.')} isn't in .* after the upload\\. catalog\\.json was not changed\\. Run it again\\.$`)],
      ['short', (file: string, key: string) => {
        mkdirSync(dirname(join(dir, 'bucket', key)), { recursive: true })
        writeFileSync(join(dir, 'bucket', key), readFileSync(file).subarray(0, -1))
      }, new RegExp(`^After the upload: ${esc(KEY)} is in .* at ${build.bytes - 1} bytes, not this file's ${build.bytes}, and a file there is never replaced\\. catalog\\.json doesn't list it, so it is a broken or unfinished upload.*\\. catalog\\.json was not changed\\.$`)],
    ] as const) {
      rmSync(join(dir, 'bucket'), { recursive: true, force: true })
      const b = bucket(live())
      const catalog = readFileSync(join(b, 'catalog.json'))
      expect(() => publishImagery(withPut(b, put), build), what).toThrow(why)
      expect(readFileSync(join(b, 'catalog.json')).equals(catalog), what).toBe(true)
    }
  })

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
    expect(() => publishImagery(meanwhile, build)).toThrow(
      /^catalog\.json in .* changed while the file was uploading \(another publish wrote it\)\. The file is up; catalog\.json was not changed by this run\. Run the same command again: the file is skipped/,
    )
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

describe('failures while looking, writing or reading back: it says what may have happened, and running again is safe', () => {
  /** The bucket folder, with one of its methods changed. */
  const changed = (b: string, change: Partial<Target>): Target => ({ ...localTarget(b), ...change })
  const AGAIN = /Running the same command again is safe: it skips the file, and changes catalog\.json only if it still needs it\.$/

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
      new RegExp(`^Couldn't see whether ${esc(KEY)} is in .* after the upload \\(made-up failure\\)\\. catalog\\.json was not changed\\. Run it again\\.$`),
    )
    expect(readFileSync(join(b, 'catalog.json'), 'utf8')).toBe(asWritten(live()))
    publishImagery(localTarget(b), build)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])
  })

  it('writing catalog.json fails: it may or may not have been written, the dry run shows which; running again finishes', async () => {
    const m = made()
    const build = await checkBuild(m.file)
    const b = bucket(live())
    const failing = changed(b, {
      put: (file, key) => {
        if (key === 'catalog.json') throw new Error('rclone copyto failed: made-up')
        localTarget(b).put(file, key)
      },
    })
    const said = /^Writing catalog\.json in .* stopped: rclone copyto failed: made-up\. It may or may not have been written: the dry run \(the same command without --publish\) shows which\. /
    expect(() => publishImagery(failing, build)).toThrow(said)
    expect(() => publishImagery(failing, build)).toThrow(AGAIN)
    expect(readFileSync(join(b, 'catalog.json'), 'utf8')).toBe(asWritten(live()))
    expect(cli([m.file, '--to', b]).stdout).toMatch(/ {4}before:\n {6}none\n/)
    const r = cli([m.file, '--publish', '--to', b])
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`skip    ${KEY}`)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])
    // A removal whose write fails says the same.
    expect(() => removeImagery(failing, planRemoval(localTarget(b), KEY))).toThrow(said)
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])
  })

  it('reading catalog.json back fails, or finds another entry there: it says so; running again is safe', async () => {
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
    expect(() => publishImagery(noReadBack, build)).toThrow(
      /^catalog\.json in .* was written, but couldn't be read back to check it \(made-up read failure\)\. The dry run \(the same command without --publish\) shows where it stands\. /,
    )
    reads = 0
    expect(() => publishImagery(noReadBack, build)).not.toThrow()
    expect(catalogOf(b).sources.imagery).toEqual([YUKON, m.entry])

    writeFileSync(join(b, 'catalog.json'), asWritten(live()))
    reads = 0
    const overwritten = changed(b, {
      getCatalog: () => {
        const c = localTarget(b).getCatalog()!
        return ++reads > 2 ? { ...c, sources: { ...c.sources, imagery: [YUKON] } } : c
      },
    })
    expect(() => publishImagery(overwritten, build)).toThrow(
      new RegExp(`was written, but read back it doesn't list ${esc(KEY)} as written: something else may have written it at the same moment\\. .*${AGAIN.source}`),
    )
    const r = cli([m.file, '--publish', '--to', b])
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`catalog.json already lists ${KEY} as built: not changed`)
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
  })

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
    expect(r.stderr).toMatch(new RegExp(`Writing catalog\\.json in ${WHERE} stopped: rclone copyto failed\\. It may or may not have been written: the dry run`))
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
})
