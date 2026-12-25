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
 *
 * Two real builds are made, once each, and every check reads their output:
 * the website as CI builds it, and the crew app. Both are made from one
 * temporary public folder that also holds a private local pack, so the same
 * two builds show what each ships and what each leaves out. (A build is the
 * slow part: about ten seconds each on the PR check's runner.) What a build
 * with other choices has (no local folder, the sample asked for) is checked
 * on the functions that decide it, without a build.
 *
 * The temporary public folder also means the machine's own
 * public/reference/local/ (which may hold private packs) is never read here.
 */
// The app's storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { EMBEDDED_BASE, EMBEDDED_MODE, MANIFEST_NAME, type PrecacheManifest } from '../build/embedded'
import { localWanted, referenceIndexes, SAMPLE_ENV, sampleWanted, trimReferenceOutput } from '../build/reference'
import { ReferenceLibrary } from '../src/lib/reference-layers'

const ROOT = resolve(import.meta.dirname, '..')
/** Where GitHub Pages serves the website (vite.config.ts). */
const PAGES_BASE = '/carmanah-maps/'
const PACK_IDS = ['medical-cariboo', 'medical-coastal', 'medical-kamloops', 'medical-northwest', 'medical-southeast']
/** What the repo commits under public/reference/, as a build ships it. */
const COMMITTED = ['reference/index.json', ...PACK_IDS.map((id) => `reference/${id}.kml`)].sort()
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
 * A build is about ten seconds on the PR check's runner with every other test
 * file running beside it, and less on a laptop. The limit is far above that
 * on purpose: it is there to stop a build that hangs, not to time one.
 */
const BUILD_LIMIT_MS = 240_000

type Build = Awaited<ReturnType<typeof runBuild>>

async function runBuild(mode: string, publicDir: string, opts: { pages?: boolean } = {}) {
  const out = temp('carmanah-reference-build-')
  const before = {
    sample: process.env[SAMPLE_ENV],
    nodeEnv: process.env.NODE_ENV,
    actions: process.env.GITHUB_ACTIONS,
  }
  const set = (key: string, value: string | undefined) => {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  // Whatever the shell that runs the tests has set, these are builds without the sample.
  set(SAMPLE_ENV, undefined)
  // vite.config.ts serves the website under the GitHub Pages path when CI builds it.
  set('GITHUB_ACTIONS', opts.pages ? 'true' : undefined)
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

/**
 * The build as a web server would serve it under `base`: the app's own loader
 * reads the index and then every pack at the address it works out. Anything
 * asked for outside `base`, or not in the build, is a 404.
 */
async function packsServed(out: string, base: string, indexes: string[]) {
  const requests: string[] = []
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    requests.push(url)
    const file = url.startsWith(base) ? join(out, decodeURIComponent(url.slice(base.length))) : ''
    if (!file || !existsSync(file)) return new Response('Not found', { status: 404 })
    return new Response(readFileSync(file))
  }) as typeof globalThis.fetch
  const library = new ReferenceLibrary({ baseUrl: base, indexes, fetch })
  const packs = await library.loadIndex()
  const bytes = new Map<string, Buffer>()
  for (const pack of packs) {
    const answer = await fetch(pack.url)
    expect(answer.status, pack.url).toBe(200)
    bytes.set(pack.id, Buffer.from(await answer.arrayBuffer()))
  }
  return { packs, bytes, requests, problems: library.problems }
}

/** The five medical centre packs are in this build, at this base, unchanged. */
async function expectMedicalPacks(out: string, base: string, indexes: string[]) {
  const served = await packsServed(out, base, indexes)
  expect(served.problems).toEqual([])
  expect(served.requests[0]).toBe(`${base}reference/index.json`)
  const medical = served.packs.filter((p) => p.group === 'Medical centres')
  expect(medical.map((p) => p.id)).toEqual(PACK_IDS)
  expect(medical.map((p) => p.url)).toEqual(PACK_IDS.map((id) => `${base}reference/${id}.kml`))
  expect(medical.reduce((n, p) => n + (p.pins ?? 0), 0)).toBe(92)
  // Byte for byte the files in the repo: "Share" sends the original on.
  for (const id of PACK_IDS) {
    expect(served.bytes.get(id)!.equals(readFileSync(join(ROOT, `public/reference/${id}.kml`))), id).toBe(true)
  }
  return served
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

describe('the two builds', () => {
  let crew: Build
  let web: Build

  beforeAll(async () => {
    // One after the other: each sets the environment its build reads.
    const publicDir = publicFolder(true)
    crew = await runBuild(EMBEDDED_MODE, publicDir)
    // As CI builds the public site, on a machine that also has private local packs.
    web = await runBuild('production', publicDir, { pages: true })
  }, BUILD_LIMIT_MS)

  describe('the crew app build (/maps/, precache-manifest.json)', () => {
    const listed = () =>
      (JSON.parse(readFileSync(join(crew.out, MANIFEST_NAME), 'utf8')) as PrecacheManifest).files.filter((f) =>
        f.path.startsWith('reference/'),
      )

    it('has the index and the five medical centre packs, and the private local pack of the machine that built it', () => {
      expect(EMBEDDED_BASE).toBe('/maps/')
      expect(crew.html).toContain('"/maps/assets/')
      expect(crew.reference).toEqual([...COMMITTED, ...LOCAL].sort())
      for (const file of COMMITTED) expect(crew.reference, file).toContain(file)
    })

    it('lists every one of them for the crew app to keep offline: there is no service worker in this build', () => {
      expect(crew.files).not.toContain('sw.js')
      expect(listed().map((f) => f.path).sort()).toEqual(crew.reference)
      expect(listed().map((f) => f.url).sort()).toEqual(
        [...COMMITTED.map((f) => `/maps/${f}`), '/maps/reference/local/index.json', '/maps/reference/local/Local%20pack%20.kml'].sort(),
      )
      for (const f of listed()) expect(f.bytes, f.path).toBe(statSync(join(crew.out, f.path)).size)
    })

    it('never ships or lists the sample pack', () => {
      expect(crew.files.filter((f) => f.includes('/sample/'))).toEqual([])
      expect(crew.has('sample/index.json')).toBe(false)
    })

    it('finds every pack under /maps/ with the app’s own loader, unchanged', async () => {
      // The app asks for exactly the indexes this build has.
      expect(crew.has('["index.json","local/index.json"]')).toBe(true)
      const served = await expectMedicalPacks(crew.out, '/maps/', ['index.json', 'local/index.json'])
      expect(served.packs.map((p) => p.id)).toEqual([...PACK_IDS, 'local-pack'])
      // And a crew app built on a machine with no local folder asks for the committed index alone.
      await expectMedicalPacks(crew.out, '/maps/', ['index.json'])
    })
  })

  describe('the website build (GitHub Pages path, service worker)', () => {
    it('has the index and the five medical centre packs, and never a local pack', () => {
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

    it('finds every pack under the Pages path with the app’s own loader, unchanged', async () => {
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
})
