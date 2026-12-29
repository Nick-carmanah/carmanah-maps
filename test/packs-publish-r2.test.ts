/**
 * Publishing to the R2 bucket (scripts/packs/publish.ts r2Target, through
 * scripts/packs/upload.ts), driven through a stand-in for rclone 1.76.1: a
 * folder is the bucket. As that rclone does, `cat` of a file that isn't
 * there prints nothing and succeeds, and a listing of a folder that isn't
 * there is `[]`.
 *
 * No network and no real bucket. The stand-in comes first on PATH; in case
 * the real rclone were ever reached instead, it would find no remotes
 * (RCLONE_CONFIG names an empty file) and the remote's name is made up.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

type Publish = typeof import('../scripts/packs/publish.ts')
type Upload = typeof import('../scripts/packs/upload.ts')

const REMOTE = 'standin-r2'
const BUCKET = 'standin-bucket'
const WHERE = `${REMOTE}:${BUCKET}`

/** rclone 1.76.1 as far as these tools use it. Every call is logged as a JSON line. */
const STANDIN = `#!/usr/bin/env node
// A stand-in for rclone 1.76.1, for tests: the folder STANDIN_BUCKET is the bucket.
const fs = require('node:fs')
const path = require('node:path')
const root = process.env.STANDIN_BUCKET
const fails = (process.env.STANDIN_FAIL || '').split(',').filter(Boolean)
const [cmd, ...args] = process.argv.slice(2)
if (cmd === 'version') { process.stdout.write('rclone v1.76.1 (stand-in)\\n'); return }
if (cmd === 'listremotes') { process.stdout.write(process.env.R2_REMOTE + ':\\n'); return }
fs.appendFileSync(process.env.STANDIN_LOG, JSON.stringify([cmd, ...args]) + '\\n')
const keyOf = (arg) => {
  const m = /^[^:/]+:[^/]+\\/?(.*)$/.exec(arg || '')
  if (!m) { process.stderr.write('ERROR : not a remote path: ' + arg + '\\n'); process.exit(1) }
  return m[1].replace(/\\/$/, '')
}
const failing = (key) => fails.includes(cmd) || fails.includes(cmd + ':' + key)
const said = (code, text) => { process.stderr.write(text + '\\n'); process.exitCode = code }
if (cmd === 'lsjson') {
  const dir = keyOf(args[args.length - 1])
  const at = path.join(root, dir)
  if (failing(dir)) said(1, 'ERROR : : error listing: operation error S3: ListObjectsV2, https response error StatusCode: 500')
  // lsjson-garbage: an answer that says it worked but isn't a list of files.
  else if (fails.includes('lsjson-garbage')) process.stdout.write('{"oops":1}\\n')
  else if (!fs.existsSync(at)) {
    if (process.env.STANDIN_OLD === '1') said(3, 'ERROR : : error listing: directory not found')
    else process.stdout.write('[]\\n')
  } else {
    const files = fs.readdirSync(at).filter((n) => fs.statSync(path.join(at, n)).isFile())
    process.stdout.write(JSON.stringify(files.map((n) => ({ Path: n, Name: n, Size: fs.statSync(path.join(at, n)).size, IsDir: false }))) + '\\n')
  }
} else if (cmd === 'cat') {
  const key = keyOf(args[0])
  const at = path.join(root, key)
  if (failing(key)) said(1, 'ERROR : ' + key + ': Failed to open: operation error S3: GetObject, https response error StatusCode: 500')
  // cat-empty: the read gives nothing and succeeds, as rclone 1.76.1 does for a file it doesn't find.
  else if (fails.includes('cat-empty')) {}
  // cat-short: the read stops part way, and says it worked.
  else if (fails.includes('cat-short') && fs.existsSync(at)) process.stdout.write(fs.readFileSync(at).subarray(0, 40))
  // Not there: nothing, and success.
  else if (fs.existsSync(at) && fs.statSync(at).isFile()) process.stdout.write(fs.readFileSync(at))
} else if (cmd === 'copyto') {
  const key = keyOf(args[1])
  if (failing(key)) said(1, 'ERROR : ' + key + ': Failed to copy: StatusCode: 500')
  else {
    fs.mkdirSync(path.dirname(path.join(root, key)), { recursive: true })
    fs.copyFileSync(args[0], path.join(root, key))
    // STANDIN_MEANWHILE: a file that becomes catalog.json once a first upload is done, as if another
    // publish finished meanwhile (used once: the file is moved).
    // 'gone': catalog.json is deleted instead, as if someone took it away meanwhile.
    const meanwhile = process.env.STANDIN_MEANWHILE
    const catalog = path.join(root, 'catalog.json')
    if (meanwhile === 'gone' && key !== 'catalog.json' && fs.existsSync(catalog)) fs.unlinkSync(catalog)
    else if (meanwhile && key !== 'catalog.json' && fs.existsSync(meanwhile)) fs.renameSync(meanwhile, catalog)
  }
} else said(1, 'stand-in: unknown command ' + cmd)
`

let publish: Publish
let upload: Upload
let home: string
let bucket: string
let built: string
let log: string

/** Every rclone call since the test began: [command, ...arguments]. */
const calls = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as string[]) : [])
const uploads = () => calls().filter((c) => c[0] === 'copyto').map((c) => c[2].slice(`${WHERE}/`.length))
const inBucket = (key: string) => join(bucket, ...key.split('/'))
const put = (key: string, content: string | Uint8Array) => {
  mkdirSync(join(inBucket(key), '..'), { recursive: true })
  writeFileSync(inBucket(key), content)
}
const catalogIn = () => JSON.parse(readFileSync(inBucket('catalog.json'), 'utf8')) as { sources: Record<string, { url: string }[]>; packs: { id: string }[] }

const src = (url: string) => ({ area: 'bc', url, bounds: [-139, 48, -114, 60], minzoom: 0, maxzoom: 14, bytes: 1 })

/** A built area, as build-pack.ts --area leaves it: one basemap and one terrain archive. */
function area(): string {
  const dir = join(built, 'area-bc')
  mkdirSync(join(dir, 'basemap', 'bc'), { recursive: true })
  mkdirSync(join(dir, 'terrain', 'bc'), { recursive: true })
  writeFileSync(join(dir, 'basemap', 'bc', 'b2.pmtiles'), 'made-up basemap')
  writeFileSync(join(dir, 'terrain', 'bc', 'v1.pmtiles'), 'made-up terrain')
  writeFileSync(join(dir, 'sources.json'), JSON.stringify({ basemap: [src('basemap/bc/b2.pmtiles')], terrain: [src('terrain/bc/v1.pmtiles')] }))
  return dir
}

/** A built ready-made pack, as build-pack.ts leaves it. */
function pack(): string {
  const dir = join(built, 'made-up-pack')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'basemap.pmtiles'), 'x'.repeat(12))
  writeFileSync(
    join(dir, 'pack.json'),
    JSON.stringify({
      format: 'carmanah-pack', version: 1, id: 'made-up-pack', name: 'Made-up pack', created: '2026-12-29T00:00:00Z',
      bbox: [-122, 50, -121, 51], bufferKm: 5, perimeter: null, areaHa: 1,
      files: [{ name: 'basemap.pmtiles', source: 'basemap', format: 'mvt', minzoom: 6, maxzoom: 14, tiles: 1, bytes: 12, sha256: 'a'.repeat(64), attribution: 'x' }],
      bytes: 12, attribution: 'x', madeBy: 'builder',
    }),
  )
  return dir
}

/** A catalog already in the bucket, listing an earlier basemap and a ready-made pack. */
const EARLIER = {
  format: 'carmanah-catalog',
  version: 1,
  updated: '2026-12-01T00:00:00Z',
  sources: { basemap: [src('basemap/bc/b1.pmtiles')], terrain: [], imagery: [] },
  packs: [{ id: 'earlier-pack', name: 'Made-up fire', bbox: [-122, 50, -121, 51], bytes: 20, created: '2026-12-01T00:00:00Z', url: 'packs/earlier-pack/pack.json' }],
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'rclone-standin-'))
  mkdirSync(join(home, 'bin'))
  writeFileSync(join(home, 'bin', 'rclone'), STANDIN, { mode: 0o755 })
  writeFileSync(join(home, 'rclone.conf'), '')
  vi.stubEnv('PATH', `${join(home, 'bin')}${delimiter}${process.env.PATH ?? ''}`)
  vi.stubEnv('RCLONE_CONFIG', join(home, 'rclone.conf'))
  vi.stubEnv('R2_REMOTE', REMOTE)
  vi.stubEnv('R2_BUCKET', BUCKET)
  vi.resetModules()
  publish = await import('../scripts/packs/publish.ts')
  upload = await import('../scripts/packs/upload.ts')
})

afterAll(() => {
  vi.unstubAllEnvs()
  rmSync(home, { recursive: true, force: true })
})

let n = 0
beforeEach(() => {
  n++
  bucket = join(home, `bucket-${n}`)
  built = join(home, `built-${n}`)
  log = join(home, `calls-${n}.log`)
  mkdirSync(bucket)
  mkdirSync(built)
  vi.stubEnv('STANDIN_BUCKET', bucket)
  vi.stubEnv('STANDIN_LOG', log)
  vi.stubEnv('STANDIN_FAIL', '')
  vi.stubEnv('STANDIN_OLD', '')
  vi.stubEnv('STANDIN_MEANWHILE', '')
  vi.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => void vi.restoreAllMocks())

it('runs the stand-in, never the real rclone', () => {
  expect(spawnSync('rclone', ['version'], { encoding: 'utf8' }).stdout).toContain('(stand-in)')
  expect(upload.REMOTE).toBe(REMOTE)
  expect(upload.BUCKET).toBe(BUCKET)
})

describe('a bucket with no catalog.json yet', () => {
  it('the first publish starts a new catalog: no hand-made one needed', () => {
    // As on 2026-12-29: the licence is up, nothing else.
    put('LICENSE.txt', 'licence')
    publish.publishArea(publish.r2Target(), area())
    expect(readFileSync(inBucket('basemap/bc/b2.pmtiles'), 'utf8')).toBe('made-up basemap')
    expect(readFileSync(inBucket('terrain/bc/v1.pmtiles'), 'utf8')).toBe('made-up terrain')
    const c = catalogIn()
    expect(c.sources.basemap.map((s) => s.url)).toEqual(['basemap/bc/b2.pmtiles'])
    expect(c.sources.terrain.map((s) => s.url)).toEqual(['terrain/bc/v1.pmtiles'])
    // The catalog goes up last.
    expect(uploads()).toEqual(['basemap/bc/b2.pmtiles', 'terrain/bc/v1.pmtiles', 'catalog.json'])
  })

  it('an empty bucket, a ready-made pack; and with an rclone older than 1.76 ("directory not found")', () => {
    for (const old of ['', '1']) {
      vi.stubEnv('STANDIN_OLD', old)
      rmSync(bucket, { recursive: true, force: true })
      mkdirSync(bucket)
      publish.publishPack(publish.r2Target(), pack())
      expect(catalogIn().packs.map((p) => p.id), `old rclone: ${old}`).toEqual(['made-up-pack'])
    }
  })
})

const BROKEN_ADVICE = /\. Nothing was published, and catalog\.json was left as it is\. Put it right \(or, if it should list nothing yet, delete it\), then publish again \(docs\/hosting-r2\.md §6\)\.$/
const AGAIN_ADVICE = /\. Nothing was published\. Publish again; if it says the same each time, see docs\/hosting-r2\.md §6\.$/

/** Every publish stops on this catalog, uploads nothing, and leaves catalog.json as it was. */
function everyPublishStops(why: RegExp, advice: RegExp) {
  const before = readFileSync(inBucket('catalog.json'))
  const target = publish.r2Target()
  for (const run of [() => publish.publishArea(target, area()), () => publish.publishPack(target, pack()), () => publish.removePack(target, 'earlier-pack')]) {
    expect(run).toThrow(why)
    expect(run).toThrow(advice)
  }
  expect(uploads()).toEqual([])
  expect(readFileSync(inBucket('catalog.json')).equals(before)).toBe(true)
}

describe('a catalog.json that is there but can’t be read whole: every publish stops, nothing is uploaded, and it stays as it was', () => {
  it('empty (0 bytes)', () => {
    put('catalog.json', '')
    everyPublishStops(new RegExp(`^catalog\\.json in ${WHERE} is there, but couldn't be read whole: it is empty \\(0 bytes\\)\\.`), BROKEN_ADVICE)
  })

  it('not JSON: an error page, or cut short', () => {
    put('catalog.json', '<html><body>Error</body></html>')
    everyPublishStops(/couldn't be read whole: it isn't JSON\./, BROKEN_ADVICE)
    put('catalog.json', JSON.stringify(EARLIER).slice(0, 80))
    everyPublishStops(/couldn't be read whole: it isn't JSON\./, BROKEN_ADVICE)
  })

  it('JSON, but not a catalog', () => {
    put('catalog.json', '{"hello": "world"}')
    everyPublishStops(/couldn't be read whole: it isn't a catalog this tool can read \(.*not a Carmanah catalog\)\./, BROKEN_ADVICE)
  })

  it('an entry the app can’t read (a pack with a mistyped bbox): it would be lost, so nothing is written', () => {
    const badPack = { ...EARLIER.packs[0], id: 'bad-pack', bbox: [-122, 50, -121] }
    put('catalog.json', JSON.stringify({ ...EARLIER, packs: [...EARLIER.packs, badPack] }, null, 2))
    everyPublishStops(/couldn't be read whole: packs\[1\] \("bad-pack"\) isn't an entry the app can read, and a catalog written from this one would lose it\./, BROKEN_ADVICE)
  })

  it('a list that isn’t a list ("packs": {}, or imagery that isn’t one)', () => {
    put('catalog.json', JSON.stringify({ ...EARLIER, packs: {} }))
    everyPublishStops(/couldn't be read whole: its "packs" isn't a list\./, BROKEN_ADVICE)
    put('catalog.json', JSON.stringify({ ...EARLIER, sources: { ...EARLIER.sources, imagery: 'none' } }))
    everyPublishStops(/couldn't be read whole: its "sources\.imagery" isn't a list\./, BROKEN_ADVICE)
  })
})

describe('a catalog.json that couldn’t be read this time: every publish stops, nothing is uploaded, publishing again may work', () => {
  it('the read gives nothing and says it worked (as rclone 1.76.1 does for a file it can’t find)', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    vi.stubEnv('STANDIN_FAIL', 'cat-empty')
    everyPublishStops(new RegExp(`^catalog\\.json in ${WHERE} is ${statSync(inBucket('catalog.json')).size} bytes, but rclone read 0 of them\\.`), AGAIN_ADVICE)
  })

  it('the read is cut short part way, and says it worked', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    vi.stubEnv('STANDIN_FAIL', 'cat-short')
    everyPublishStops(new RegExp(`^catalog\\.json in ${WHERE} is ${statSync(inBucket('catalog.json')).size} bytes, but rclone read 40 of them\\.`), AGAIN_ADVICE)
  })

  it('rclone says it couldn’t read it', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    vi.stubEnv('STANDIN_FAIL', 'cat:catalog.json')
    everyPublishStops(new RegExp(`^catalog\\.json in ${WHERE} couldn't be read: rclone said .*StatusCode: 500\\.`), AGAIN_ADVICE)
  })
})

describe('a listing that fails', () => {
  it('of the bucket’s top: every publish stops before anything is uploaded; the catalog stays as it was', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    put('basemap/bc/b2.pmtiles', 'an older, different file')
    vi.stubEnv('STANDIN_FAIL', 'lsjson')
    everyPublishStops(new RegExp(`^Couldn't see whether ${WHERE} has a catalog\\.json yet \\(couldn't list ${WHERE}/: .*StatusCode: 500\\)\\.`), AGAIN_ADVICE)
    expect(catalogIn()).toEqual(EARLIER)
    expect(readFileSync(inBucket('basemap/bc/b2.pmtiles'), 'utf8')).toBe('an older, different file')
  })

  it('of an archive’s folder: an immutable file isn’t uploaded unseen, so one already there is never replaced', () => {
    put('basemap/bc/b2.pmtiles', 'an older, different file')
    vi.stubEnv('STANDIN_FAIL', 'lsjson:basemap/bc')
    const file = join(built, 'b2.pmtiles')
    writeFileSync(file, 'made-up basemap')
    expect(() => upload.uploadOne(file, 'basemap/bc/b2.pmtiles')).toThrow(
      new RegExp(`^basemap/bc/b2\\.pmtiles wasn't uploaded: couldn't list ${WHERE}/basemap/bc: .*StatusCode: 500\\.`),
    )
    expect(uploads()).toEqual([])
    expect(readFileSync(inBucket('basemap/bc/b2.pmtiles'), 'utf8')).toBe('an older, different file')
    // And in a publish: stopped at the first archive, the catalog untouched.
    put('catalog.json', JSON.stringify(EARLIER))
    expect(() => publish.publishArea(publish.r2Target(), area())).toThrow(/^basemap\/bc\/b2\.pmtiles wasn't uploaded/)
    expect(uploads()).toEqual([])
    expect(catalogIn()).toEqual(EARLIER)
  })

  it('an answer that isn’t a list of files is a failed listing too, never "nothing there"', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    vi.stubEnv('STANDIN_FAIL', 'lsjson-garbage')
    everyPublishStops(/^Couldn't see whether .* \(couldn't list .*: rclone's answer wasn't a list of files\)\./, AGAIN_ADVICE)
    expect(catalogIn()).toEqual(EARLIER)
  })
})

describe('a catalog.json that reads whole', () => {
  it('is kept: the new archive replaces its area’s, the pack it lists stays', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    publish.publishArea(publish.r2Target(), area())
    const c = catalogIn()
    expect(c.sources.basemap.map((s) => s.url)).toEqual(['basemap/bc/b2.pmtiles'])
    expect(c.sources.terrain.map((s) => s.url)).toEqual(['terrain/bc/v1.pmtiles'])
    expect(c.packs.map((p) => p.id)).toEqual(['earlier-pack'])
  })

  it('a folder that isn’t there yet lets an immutable file go up, with either rclone', () => {
    for (const old of ['', '1']) {
      vi.stubEnv('STANDIN_OLD', old)
      const key = `terrain/new-${old || 'current'}/v1.pmtiles`
      const file = join(built, 'v1.pmtiles')
      writeFileSync(file, 'made-up terrain')
      expect(upload.uploadOne(file, key)).toBe('uploaded')
      expect(readFileSync(inBucket(key), 'utf8')).toBe('made-up terrain')
    }
  })
})

describe('what a publish doesn’t mean to change goes back exactly as it was', () => {
  /** Made up, shaped as scripts/imagery writes it: fields the app's reading leaves out. */
  const IMAGERY = {
    area: 'bc', product: 's2-quarterly', period: '2026-q3', url: 'imagery/s2-quarterly/bc/2026-q3.pmtiles',
    bounds: [-139, 48, -114, 60], minzoom: 0, maxzoom: 13, bytes: 1234, format: 'webp',
    attribution: 'Made-up credit', licence: 'Made-up licence',
  }
  const FULL = {
    format: 'carmanah-catalog',
    version: 1,
    updated: '2026-12-01T00:00:00Z',
    note: { madeUp: ['a top-level key this tool doesn’t know'] },
    sources: {
      basemap: [src('basemap/bc/b1.pmtiles'), { ...src('basemap/yt/y1.pmtiles'), area: 'yt', extra: { kept: true } }],
      terrain: [],
      imagery: [IMAGERY],
      hillshade: [{ unknown: 'kind of source' }],
    },
    packs: [
      { ...EARLIER.packs[0], note: 'a field the app doesn’t read' },
      { ...EARLIER.packs[0], id: 'second-pack', url: 'packs/second-pack/pack.json' },
    ],
  }
  const text = (v: unknown) => JSON.stringify(v)
  type Full = typeof FULL
  const kept = (c: Full, before: Full) => {
    expect(text(c.note)).toBe(text(before.note))
    expect(text(c.sources.imagery)).toBe(text(before.sources.imagery))
    expect(text(c.sources.hillshade)).toBe(text(before.sources.hillshade))
    expect(text(c.sources.basemap.find((s) => s.area === 'yt'))).toBe(text(before.sources.basemap[1]))
    expect(Object.keys(c)).toEqual(Object.keys(before))
    expect(Object.keys(c.sources)).toEqual(Object.keys(before.sources))
  }

  it('an area, a pack and a removal, one after another', () => {
    put('catalog.json', JSON.stringify(FULL, null, 2))
    publish.publishArea(publish.r2Target(), area())
    let c = catalogIn() as unknown as Full
    kept(c, FULL)
    expect(c.sources.basemap.map((s) => s.url)).toEqual(['basemap/bc/b2.pmtiles', 'basemap/yt/y1.pmtiles'])
    expect(text(c.packs)).toBe(text(FULL.packs))

    publish.publishPack(publish.r2Target(), pack())
    c = catalogIn() as unknown as Full
    kept(c, FULL)
    expect(c.packs.map((p) => p.id)).toEqual(['made-up-pack', 'earlier-pack', 'second-pack'])
    expect(text(c.packs.slice(1))).toBe(text(FULL.packs))

    publish.removePack(publish.r2Target(), 'second-pack')
    c = catalogIn() as unknown as Full
    kept(c, FULL)
    expect(c.packs.map((p) => p.id)).toEqual(['made-up-pack', 'earlier-pack'])
    expect(text(c.packs[1])).toBe(text(FULL.packs[0]))
    expect(c.updated).not.toBe(FULL.updated)
  })
})

describe('the catalog is read again right before it is written', () => {
  /** The same catalog with one more pack, as another publish would leave it. */
  const withOther = () => ({ ...EARLIER, packs: [{ ...EARLIER.packs[0], id: 'other-pack', url: 'packs/other-pack/pack.json' }, ...EARLIER.packs] })

  it('a publish that finishes meanwhile is kept', () => {
    for (const run of ['area', 'pack'] as const) {
      put('catalog.json', JSON.stringify(EARLIER))
      const meanwhile = join(built, `meanwhile-${run}.json`)
      writeFileSync(meanwhile, JSON.stringify(withOther()))
      vi.stubEnv('STANDIN_MEANWHILE', meanwhile)
      if (run === 'area') publish.publishArea(publish.r2Target(), area())
      else publish.publishPack(publish.r2Target(), pack())
      expect(existsSync(meanwhile), run).toBe(false)
      const ids = catalogIn().packs.map((p) => p.id)
      expect(ids, run).toContain('other-pack')
      expect(ids, run).toContain('earlier-pack')
    }
  })

  it('one that was there and is gone by then: no new one listing only this publish; the files are up', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    vi.stubEnv('STANDIN_MEANWHILE', 'gone')
    expect(() => publish.publishArea(publish.r2Target(), area())).toThrow(
      new RegExp(
        `^catalog\\.json in ${WHERE} was there before the uploads and isn't now, so no new one was written: it would list only this publish\\. ` +
          `The files are uploaded\\. Don't publish again until catalog\\.json is back: a publish now would start a new catalog listing only itself\\. ` +
          `See "catalog\\.json is missing" in docs/hosting-r2\\.md §6\\.$`,
      ),
    )
    expect(uploads()).toEqual(['basemap/bc/b2.pmtiles', 'terrain/bc/v1.pmtiles'])
    expect(existsSync(inBucket('catalog.json'))).toBe(false)
  })

  it('none at the first read and one there by the second (another publish started it): that one is used and kept', () => {
    const meanwhile = join(built, 'meanwhile.json')
    writeFileSync(meanwhile, JSON.stringify(withOther()))
    vi.stubEnv('STANDIN_MEANWHILE', meanwhile)
    publish.publishArea(publish.r2Target(), area())
    const c = catalogIn()
    expect(c.packs.map((p) => p.id)).toEqual(['other-pack', 'earlier-pack'])
    expect(c.sources.basemap.map((s) => s.url)).toEqual(['basemap/bc/b2.pmtiles'])
  })

  it('one that can’t be read by then: the files are up, the catalog isn’t changed, and publishing again finishes', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    const meanwhile = join(built, 'meanwhile.json')
    writeFileSync(meanwhile, '')
    vi.stubEnv('STANDIN_MEANWHILE', meanwhile)
    expect(() => publish.publishArea(publish.r2Target(), area())).toThrow(
      new RegExp(
        `^catalog\\.json in ${WHERE} is there, but couldn't be read whole: it is empty \\(0 bytes\\)\\. The files are uploaded, but catalog\\.json was not changed\\. ` +
          `Publishing again skips the files already up and finishes, once catalog\\.json is put right \\(docs/hosting-r2\\.md §6\\)\\.$`,
      ),
    )
    expect(uploads()).toEqual(['basemap/bc/b2.pmtiles', 'terrain/bc/v1.pmtiles'])
    expect(statSync(inBucket('catalog.json')).size).toBe(0)
    // Put right (here: the catalog as it was), then again: the archives are skipped, only the catalog goes up.
    put('catalog.json', JSON.stringify(EARLIER))
    publish.publishArea(publish.r2Target(), area())
    expect(uploads()).toEqual(['basemap/bc/b2.pmtiles', 'terrain/bc/v1.pmtiles', 'catalog.json'])
    expect(catalogIn().sources.basemap.map((s) => s.url)).toEqual(['basemap/bc/b2.pmtiles'])
    expect(catalogIn().packs.map((p) => p.id)).toEqual(['earlier-pack'])
  })
})

describe('the catalog written goes up from a temporary file, which is removed after', () => {
  const temp = () => join(tmpdir(), `catalog-${process.pid}.json`)
  it('after a publish, and after one whose upload of the catalog failed', () => {
    publish.publishArea(publish.r2Target(), area())
    expect(existsSync(inBucket('catalog.json'))).toBe(true)
    expect(existsSync(temp())).toBe(false)
    vi.stubEnv('STANDIN_FAIL', 'copyto:catalog.json')
    expect(() => publish.publishPack(publish.r2Target(), pack())).toThrow(/rclone copyto failed/)
    expect(existsSync(temp())).toBe(false)
  })
})

describe('from the command line, as the docs run it: plain node, which only strips types', () => {
  const ROOT = join(import.meta.dirname, '..')
  /** `node scripts/packs/<script> ...args`, as `npm run packs:*` and docs/hosting-r2.md start it (this test's stand-in rclone on PATH). */
  const node = (script: string, ...args: string[]) =>
    spawnSync(process.execPath, [`scripts/packs/${script}`, ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env } })
  const IMAGERY = {
    area: 'bc', product: 's2-quarterly', period: '2026-q3', url: 'imagery/s2-quarterly/bc/2026-q3.pmtiles',
    bounds: [-139, 48, -114, 60], minzoom: 0, maxzoom: 13, bytes: 1234, format: 'webp', attribution: 'Made-up credit', licence: 'Made-up licence',
  }
  /** A made-up local catalog: imagery entry, an unknown top-level key, a pack with a field the app doesn't read. */
  const local = (packs: unknown[]) => {
    const folder = join(built, 'local-bucket')
    mkdirSync(folder, { recursive: true })
    const catalog = { format: 'carmanah-catalog', version: 1, updated: '2026-12-01T00:00:00Z', note: { madeUp: true }, sources: { basemap: [], terrain: [], imagery: [IMAGERY] }, packs }
    writeFileSync(join(folder, 'catalog.json'), JSON.stringify(catalog, null, 2))
    return { folder, catalog, bytes: () => readFileSync(join(folder, 'catalog.json')) }
  }
  const kept = { ...EARLIER.packs[0], id: 'kept-pack', extra: { madeUp: 'a field the app doesn’t read' } }
  const second = { ...EARLIER.packs[0], id: 'second-pack', url: 'packs/second-pack/pack.json' }

  it('publish.ts --remove-pack --to <folder>: only that pack goes; the imagery entry, the unknown key and the extra field stay', () => {
    const l = local([kept, second])
    const r = node('publish.ts', '--remove-pack', 'second-pack', '--to', l.folder)
    expect(r.stderr).not.toMatch(/ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|SyntaxError/)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`Published to ${l.folder}`)
    const after = JSON.parse(l.bytes().toString('utf8'))
    expect(JSON.stringify(after.sources.imagery)).toBe(JSON.stringify([IMAGERY]))
    expect(JSON.stringify(after.note)).toBe(JSON.stringify(l.catalog.note))
    expect(JSON.stringify(after.packs)).toBe(JSON.stringify([kept]))
  })

  it('publish.ts on a catalog with a pack whose bbox is text: stops, says which, the file untouched', () => {
    const l = local([kept, { ...second, bbox: '-122, 50, -121, 51' }])
    const before = l.bytes()
    const r = node('publish.ts', '--remove-pack', 'kept-pack', '--to', l.folder)
    expect(r.status).toBe(1)
    expect(r.stderr).toMatch(/packs\[1\] \("second-pack"\) isn't an entry the app can read, and a catalog written from this one would lose it\. Nothing was published/)
    expect(l.bytes().equals(before)).toBe(true)
  })

  it('publish.ts --remove-pack with an id that isn’t listed: says so, changes nothing', () => {
    const l = local([kept])
    const before = l.bytes()
    const r = node('publish.ts', '--remove-pack', 'none-such', '--to', l.folder)
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`No pack with the id "none-such" is listed in ${l.folder}'s catalog.json: nothing was changed.`)
    expect(l.bytes().equals(before)).toBe(true)
  })

  it('publish.ts --pack --to <folder>, catalog.json gone by the second read: stops, writes no catalog, says not to publish again', () => {
    const l = local([kept])
    // As if someone deleted catalog.json during the uploads: a hook loaded before the script deletes it after the first file copied.
    const hook = join(built, 'gone-hook.mjs')
    writeFileSync(
      hook,
      [
        "import fs from 'node:fs'",
        "import { syncBuiltinESMExports } from 'node:module'",
        'const catalog = process.env.GONE_CATALOG',
        'const copy = fs.copyFileSync',
        "fs.copyFileSync = (from, to, mode) => { copy(from, to, mode); if (!String(to).endsWith('catalog.json') && fs.existsSync(catalog)) fs.unlinkSync(catalog) }",
        'syncBuiltinESMExports()',
      ].join('\n'),
    )
    const tmp = join(built, 'tmp')
    mkdirSync(tmp)
    const r = spawnSync(process.execPath, ['--import', pathToFileURL(hook).href, 'scripts/packs/publish.ts', '--pack', pack(), '--to', l.folder], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, GONE_CATALOG: join(l.folder, 'catalog.json'), TMPDIR: tmp },
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(
      `catalog.json in ${l.folder} was there before the uploads and isn't now, so no new one was written: it would list only this publish. ` +
        `The files are uploaded. Don't publish again until catalog.json is back: a publish now would start a new catalog listing only itself. ` +
        `See "catalog.json is missing" in docs/hosting-r2.md §6.`,
    )
    expect(existsSync(join(l.folder, 'catalog.json'))).toBe(false)
    expect(existsSync(join(l.folder, 'packs/made-up-pack/pack.json'))).toBe(true)
    expect(readdirSync(tmp)).toEqual([])
  })

  it('publish.ts --remove-pack with no catalog.json at all: says so, writes nothing; no temporary file left', () => {
    const folder = join(built, 'empty-bucket')
    const tmp = join(built, 'tmp')
    mkdirSync(folder)
    mkdirSync(tmp)
    const r = spawnSync(process.execPath, ['scripts/packs/publish.ts', '--remove-pack', 'none-such', '--to', folder], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...process.env, TMPDIR: tmp },
    })
    expect(r.status).toBe(1)
    expect(r.stderr).toContain(`There is no catalog.json in ${folder}, so no pack "none-such" to remove: nothing was changed.`)
    expect(readdirSync(folder)).toEqual([])
    // And a publish that writes one leaves no temporary file behind.
    const ok = spawnSync(process.execPath, ['scripts/packs/publish.ts', '--area', area(), '--to', folder], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, TMPDIR: tmp } })
    expect(ok.status).toBe(0)
    expect(existsSync(join(folder, 'catalog.json'))).toBe(true)
    expect(readdirSync(tmp)).toEqual([])
  })

  it('publish.ts --area to the bucket, and upload.ts <file> <key>, through rclone', () => {
    const r = node('publish.ts', '--area', area())
    expect(r.stderr).not.toMatch(/ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|SyntaxError/)
    expect(r.status).toBe(0)
    expect(r.stdout).toContain(`Published to ${WHERE}`)
    expect(catalogIn().sources.basemap.map((s) => s.url)).toEqual(['basemap/bc/b2.pmtiles'])
    const licence = join(built, 'LICENSE.txt')
    writeFileSync(licence, 'made-up licence')
    const u = node('upload.ts', licence, 'LICENSE.txt')
    expect(u.stderr).not.toMatch(/ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|SyntaxError/)
    expect(u.status).toBe(0)
    expect(readFileSync(inBucket('LICENSE.txt'), 'utf8')).toBe('made-up licence')
    expect(node('upload.ts').stderr).toMatch(/^usage: node scripts\/packs\/upload\.ts/)
  })
})
