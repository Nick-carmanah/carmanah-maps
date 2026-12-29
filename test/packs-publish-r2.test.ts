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
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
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
  // Not there: nothing, and success.
  else if (fs.existsSync(at) && fs.statSync(at).isFile()) process.stdout.write(fs.readFileSync(at))
} else if (cmd === 'copyto') {
  const key = keyOf(args[1])
  if (failing(key)) said(1, 'ERROR : ' + key + ': Failed to copy: StatusCode: 500')
  else {
    fs.mkdirSync(path.dirname(path.join(root, key)), { recursive: true })
    fs.copyFileSync(args[0], path.join(root, key))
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

describe('a catalog.json that is there but can’t be read: the publish stops, nothing is uploaded, and it stays as it was', () => {
  const stops = (why: RegExp) => {
    const before = readFileSync(inBucket('catalog.json'))
    expect(() => publish.publishArea(publish.r2Target(), area())).toThrow(why)
    expect(() => publish.publishArea(publish.r2Target(), area())).toThrow(/Nothing was published and it was left as it is, since a new one in its place would drop every map it lists/)
    expect(uploads()).toEqual([])
    expect(readFileSync(inBucket('catalog.json')).equals(before)).toBe(true)
    expect(existsSync(inBucket('basemap/bc/b2.pmtiles'))).toBe(false)
  }

  it('empty (0 bytes)', () => {
    put('catalog.json', '')
    stops(new RegExp(`^catalog\\.json in ${WHERE} is there, but couldn't be read: it is empty \\(0 bytes\\)\\.`))
  })

  it('there, but the read gives nothing and says it worked (as rclone 1.76.1 does for a file it can’t find)', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    vi.stubEnv('STANDIN_FAIL', 'cat-empty')
    stops(new RegExp(`couldn't be read: the listing says ${statSync(inBucket('catalog.json')).size} bytes, but rclone read 0\\.`))
  })

  it('there, and rclone says it couldn’t read it', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    vi.stubEnv('STANDIN_FAIL', 'cat:catalog.json')
    stops(/couldn't be read: rclone couldn't read it \(.*StatusCode: 500\)\./)
  })

  it('not JSON: an error page, or cut short', () => {
    put('catalog.json', '<html><body>Error</body></html>')
    stops(/couldn't be read: it isn't JSON\./)
    put('catalog.json', JSON.stringify(EARLIER).slice(0, 80))
    stops(/couldn't be read: it isn't JSON\./)
  })

  it('JSON, but not a catalog', () => {
    put('catalog.json', '{"hello": "world"}')
    stops(/couldn't be read: it isn't a catalog this tool can read \(.*not a Carmanah catalog\)\./)
  })

  it('a ready-made pack is not uploaded either', () => {
    put('catalog.json', '')
    expect(() => publish.publishPack(publish.r2Target(), pack())).toThrow(/is there, but couldn't be read: it is empty/)
    expect(() => publish.removePack(publish.r2Target(), 'earlier-pack')).toThrow(/is there, but couldn't be read: it is empty/)
    expect(uploads()).toEqual([])
    expect(statSync(inBucket('catalog.json')).size).toBe(0)
  })
})

describe('a listing that fails', () => {
  it('of the bucket’s top: the publish stops before anything is uploaded; the catalog stays as it was', () => {
    put('catalog.json', JSON.stringify(EARLIER))
    put('basemap/bc/b2.pmtiles', 'an older, different file')
    vi.stubEnv('STANDIN_FAIL', 'lsjson')
    expect(() => publish.publishArea(publish.r2Target(), area())).toThrow(
      new RegExp(`^Couldn't see whether ${WHERE} has a catalog\\.json yet \\(couldn't list ${WHERE}/: .*StatusCode: 500\\)\\. Nothing was published\\.$`),
    )
    expect(uploads()).toEqual([])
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
    expect(() => publish.publishArea(publish.r2Target(), area())).toThrow(/^Couldn't see whether .* \(couldn't list .*: rclone's answer wasn't a list of files\)\. Nothing was published\.$/)
    expect(uploads()).toEqual([])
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
