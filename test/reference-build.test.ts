/**
 * Built-in layers in real builds (build/reference.ts, vite.config.ts,
 * docs/built-in-layers.md).
 *
 *  - The committed packs (the five medical centre packs and their index) are
 *    in BOTH builds and work with no signal in both: the website build, under
 *    the GitHub Pages base path, has them in its service worker's precache;
 *    the crew app build, under /maps/, lists them in precache-manifest.json.
 *  - Private packs in public/reference/local/ ship only in the crew app's
 *    build, never in the website build, even on a machine that has the folder.
 *  - The sample pack is only in a build that asks for it.
 *  - The website build is made with a bucket address for hosted maps
 *    (VITE_PACKS_URL, made up), as the deploy workflow passes the repository
 *    variable: the app reads it, and its service worker keeps nothing from it.
 *
 * One real build is made here, once, and every check reads its output: the
 * website as CI builds it, from a temporary public folder that also holds a
 * private local pack. The crew app's build is made, once, by
 * test/embedded-build.test.ts, which checks the same packs in it. (A build is
 * the slow part: eight seconds or more on the PR check's runner.) What a
 * build with other choices has (the crew app's with a local folder, any with
 * the sample asked for) is checked on the functions that decide it, without
 * a build.
 *
 * The temporary public folder also means the machine's own
 * public/reference/local/ (which may hold private packs) is never read here.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { EMBEDDED_MODE } from '../build/embedded'
import { localWanted, referenceIndexes, SAMPLE_ENV, sampleWanted, trimReferenceOutput } from '../build/reference'
import { COMMITTED, expectMedicalPacks, PACK_IDS, packsServed } from './helpers/reference-build'

const ROOT = resolve(import.meta.dirname, '..')
/** A made-up address for the tile bucket (docs/hosting-r2.md §3.3). */
const BUCKET = 'https://pub-XXXX.r2.dev/'
/** Where GitHub Pages serves the website (vite.config.ts). */
const PAGES_BASE = '/carmanah-maps/'
const SAMPLE = ['reference/sample/index.json', 'reference/sample/sample-medical-centres.kml']
const LOCAL_FILE = 'Local pack .kml'
const LOCAL = ['reference/local/index.json', `reference/local/${LOCAL_FILE}`]
const temps: string[] = []

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

/** A public folder with the repo's reference files, and a private local pack folder if asked. */
function publicFolder(withLocal: boolean): string {
  const dir = temp('carmanah-reference-public-')
  cpSync(join(ROOT, 'public/reference'), join(dir, 'reference'), {
    recursive: true,
    // Never the machine's own local packs.
    filter: (src) => !src.startsWith(join(ROOT, 'public/reference/local')),
  })
  if (withLocal) {
    mkdirSync(join(dir, 'reference/local'))
    writeFileSync(
      join(dir, 'reference/local/index.json'),
      JSON.stringify({ version: 1, packs: [{ id: 'local-pack', title: 'Local pack', group: 'Private', file: LOCAL_FILE }] }),
    )
    cpSync(join(ROOT, 'public/reference/sample/sample-medical-centres.kml'), join(dir, 'reference/local', LOCAL_FILE))
  }
  return dir
}

function walk(dir: string, rel = ''): string[] {
  return readdirSync(join(dir, rel)).flatMap((name) => {
    const path = rel ? `${rel}/${name}` : name
    return statSync(join(dir, path)).isDirectory() ? walk(dir, path) : [path]
  })
}

/**
 * The build is ten to fifteen seconds on the PR check's two-core runner, with
 * every other test file (and the crew app's build) running beside it, and
 * about four on a laptop. The limit is far above that on purpose: it is there
 * to stop a build that hangs, not to time one.
 */
const BUILD_LIMIT_MS = 240_000

type Build = Awaited<ReturnType<typeof runBuild>>

async function runBuild(mode: string, publicDir: string, opts: { pages?: boolean; packsUrl?: string } = {}) {
  const out = temp('carmanah-reference-build-')
  const before = {
    sample: process.env[SAMPLE_ENV],
    nodeEnv: process.env.NODE_ENV,
    actions: process.env.GITHUB_ACTIONS,
    packs: process.env.VITE_PACKS_URL,
  }
  const set = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  // Whatever the shell that runs the tests has set, these are builds without the sample.
  set(SAMPLE_ENV, undefined)
  // vite.config.ts serves the website under the GitHub Pages path when CI builds it.
  set('GITHUB_ACTIONS', opts.pages ? 'true' : undefined)
  // The hosted maps' address, as the deploy workflow passes it (docs/hosting-r2.md §8); none unless asked.
  set('VITE_PACKS_URL', opts.packsUrl)
  // As `npm run build` runs it. Under the test runner's NODE_ENV the bundle
  // carries React's development build and is too big for the precache.
  process.env.NODE_ENV = 'production'
  try {
    await build({
      root: ROOT,
      configFile: resolve(ROOT, 'vite.config.ts'),
      mode,
      logLevel: 'error',
      publicDir,
      build: { outDir: out, emptyOutDir: true },
    })
  } finally {
    set(SAMPLE_ENV, before.sample)
    set('GITHUB_ACTIONS', before.actions)
    set('VITE_PACKS_URL', before.packs)
    set('NODE_ENV', before.nodeEnv)
  }
  const files = walk(out)
  const scripts = files
    .filter((f) => f.startsWith('assets/') && f.endsWith('.js'))
    .map((f) => readFileSync(join(out, f), 'utf8'))
    .join('\n')
  return {
    out,
    files,
    reference: files.filter((f) => f.startsWith('reference/')).sort(),
    html: readFileSync(join(out, 'index.html'), 'utf8'),
    /** Is this text in the app's scripts? (A plain yes/no, so a failure doesn't print the bundle.) */
    has: (text: string) => scripts.includes(text),
  }
}

afterAll(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true })
})

describe('which index files a build has', () => {
  it('finds the committed index, the local one when wanted and there, the sample when asked', () => {
    const withLocal = publicFolder(true)
    const without = publicFolder(false)
    expect(referenceIndexes(withLocal, { local: true, sample: false })).toEqual(['index.json', 'local/index.json'])
    expect(referenceIndexes(withLocal, { local: true, sample: true })).toEqual([
      'index.json',
      'local/index.json',
      'sample/index.json',
    ])
    // The website build: the folder is on the machine, and still not used.
    expect(referenceIndexes(withLocal, { local: false, sample: false })).toEqual(['index.json'])
    expect(referenceIndexes(withLocal, { local: false, sample: true })).toEqual(['index.json', 'sample/index.json'])
    // The crew app build on a machine with no local folder (today's, and CI's).
    expect(referenceIndexes(without, { local: true, sample: false })).toEqual(['index.json'])
    expect(referenceIndexes(temp('carmanah-reference-empty-'), { local: true, sample: true })).toEqual([])
  })

  it('uses private local packs on the dev server and in the crew app build only, never in the website build', () => {
    expect(localWanted('serve', 'development')).toBe(true)
    expect(localWanted('build', EMBEDDED_MODE)).toBe(true)
    expect(localWanted('build', 'production')).toBe(false)
    expect(localWanted('build', 'development')).toBe(false)
  })

  it('leaves the invented sample pack out unless REFERENCE_SAMPLE=1 asks for it', () => {
    expect(sampleWanted({})).toBe(false)
    expect(sampleWanted({ REFERENCE_SAMPLE: '1' })).toBe(true)
    expect(sampleWanted({ REFERENCE_SAMPLE: '0' })).toBe(false)
  })

  it('takes out of a build’s output the packs that build does not ship, and nothing else', () => {
    // Vite copies all of public/ into a build; this is what the plugin then removes.
    const output = (want: { local: boolean; sample: boolean }) => {
      const out = publicFolder(true)
      trimReferenceOutput(out, want)
      return walk(out).sort()
    }
    expect(output({ local: false, sample: false })).toEqual(COMMITTED)
    expect(output({ local: true, sample: false })).toEqual([...COMMITTED, ...LOCAL].sort())
    // A build that asks for the sample (REFERENCE_SAMPLE=1, for testing offline use by hand).
    expect(output({ local: false, sample: true })).toEqual([...COMMITTED, ...SAMPLE].sort())
    expect(output({ local: true, sample: true })).toEqual([...COMMITTED, ...LOCAL, ...SAMPLE].sort())
    // A build with no reference folder at all is left alone.
    expect(() => trimReferenceOutput(temp('carmanah-reference-none-'), { local: false, sample: false })).not.toThrow()
  })
})

describe('the website build (GitHub Pages path, service worker)', () => {
  let web: Build

  beforeAll(async () => {
    // As CI builds the public site, with the repository variable VITE_PACKS_URL
    // set (a made-up bucket address), on a machine that also has private local packs.
    web = await runBuild('production', publicFolder(true), { pages: true, packsUrl: BUCKET })
  }, BUILD_LIMIT_MS)

  it('has the index and the five medical centre packs, and never a local pack or the sample', () => {
    expect(web.html).toContain(`"${PAGES_BASE}assets/`)
    expect(web.reference).toEqual(COMMITTED)
    expect(web.files.filter((f) => /\.kml$/i.test(f)).sort()).toEqual(COMMITTED.filter((f) => f.endsWith('.kml')))
    expect(web.files.filter((f) => f.includes('/local/') || f.includes('/sample/'))).toEqual([])
  })

  it('registers its service worker for the Pages path, and the service worker keeps every one of them', () => {
    const register = readFileSync(join(web.out, 'registerSW.js'), 'utf8')
    expect(register).toContain(`${PAGES_BASE}sw.js`)
    expect(register).toContain(`scope: '${PAGES_BASE}'`)
    // Its list is relative to its own address, so it follows the base.
    const sw = readFileSync(join(web.out, 'sw.js'), 'utf8')
    for (const file of COMMITTED) expect(sw.includes(`url:"${file}"`), file).toBe(true)
    expect(sw.includes('reference/local')).toBe(false)
    expect(sw.includes('reference/sample')).toBe(false)
  })

  it('reads hosted maps from the bucket address it was built with; its service worker never keeps them', () => {
    expect(web.has(BUCKET)).toBe(true)
    const sw = readFileSync(join(web.out, 'sw.js'), 'utf8')
    // Not in the precache: no archive, no catalog, nothing from the bucket.
    expect(web.files.filter((f) => f.endsWith('.pmtiles'))).toEqual([])
    for (const text of ['pmtiles', 'catalog.json', 'r2.dev']) expect(sw.includes(text), text).toBe(false)
    // Nor kept as it passes: no route the service worker answers from its caches takes a bucket address
    // (a custom domain either), so the catalog and the archives' ranges go to the bucket untouched.
    const routes = [...sw.matchAll(/registerRoute\(\/(.+?)\/([a-z]*),/g)].map((m) => new RegExp(m[1], m[2]))
    expect(routes.map(String)).toEqual([
      String(/^https:\/\/tiles\.openfreemap\.org\/planet$/),
      String(/^https:\/\/(tiles\.openfreemap\.org|s3\.amazonaws\.com\/elevation-tiles-prod)\/.*/),
    ])
    for (const url of [`${BUCKET}catalog.json`, `${BUCKET}basemap/bc/20261115_080022_pt.pmtiles`, 'https://tiles.example.com/terrain/bc/v1.pmtiles']) {
      expect(routes.filter((r) => r.test(url)), url).toEqual([])
    }
  })

  it('finds every pack under the Pages path with the app’s own loader, unchanged', async () => {
    // The app asks for exactly the index this build has.
    expect(web.has('["index.json"]')).toBe(true)
    expect(web.has('local/index.json')).toBe(false)
    expect(web.has('sample/index.json')).toBe(false)
    const served = await expectMedicalPacks(web.out, PAGES_BASE, ['index.json'])
    expect(served.packs.map((p) => p.id)).toEqual(PACK_IDS)
    // The private pack isn't there to be found, even by asking for it.
    const local = await packsServed(web.out, PAGES_BASE, ['index.json', 'local/index.json'])
    expect(local.packs.map((p) => p.id)).toEqual(PACK_IDS)
    expect(local.problems).toEqual(['local/index.json: could not be read (HTTP 404)'])
  })
})
