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
 * Runs real builds against a temporary public folder, so the machine's own
 * public/reference/local/ (which may hold private packs) is never read here.
 */
// The app's storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'
import { EMBEDDED_BASE, EMBEDDED_MODE, MANIFEST_NAME, type PrecacheManifest } from '../build/embedded'
import { localWanted, referenceIndexes, SAMPLE_ENV, sampleWanted } from '../build/reference'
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

async function runBuild(mode: string, publicDir: string, opts: { sample?: boolean; pages?: boolean } = {}) {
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
  set(SAMPLE_ENV, opts.sample ? '1' : undefined)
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
})

describe('the crew app build (/maps/, precache-manifest.json)', () => {
  it('has the index and the five medical centre packs, listed for the crew app to keep offline', async () => {
    const b = await runBuild(EMBEDDED_MODE, publicFolder(false))
    expect(EMBEDDED_BASE).toBe('/maps/')
    expect(b.html).toContain('"/maps/assets/')
    expect(b.reference).toEqual(COMMITTED)
    // No service worker in this build: the manifest is how the crew app knows what to keep.
    expect(b.files).not.toContain('sw.js')
    const manifest = JSON.parse(readFileSync(join(b.out, MANIFEST_NAME), 'utf8')) as PrecacheManifest
    const listed = manifest.files.filter((f) => f.path.startsWith('reference/'))
    expect(listed.map((f) => f.path).sort()).toEqual(COMMITTED)
    expect(listed.map((f) => f.url).sort()).toEqual(COMMITTED.map((f) => `/maps/${f}`))
    for (const f of listed) expect(f.bytes, f.path).toBe(statSync(join(b.out, f.path)).size)
    // The app asks for exactly the indexes this build has, and finds every pack under /maps/.
    expect(b.has('["index.json"]')).toBe(true)
    expect(b.has('local/index.json')).toBe(false)
    expect(b.has('sample/index.json')).toBe(false)
    await expectMedicalPacks(b.out, '/maps/', ['index.json'])
  }, 120_000)

  it('also ships private local packs when the folder exists, and never the sample', async () => {
    const b = await runBuild(EMBEDDED_MODE, publicFolder(true))
    expect(b.reference).toEqual([...COMMITTED, ...LOCAL].sort())
    const manifest = JSON.parse(readFileSync(join(b.out, MANIFEST_NAME), 'utf8')) as PrecacheManifest
    const listed = manifest.files.filter((f) => f.path.startsWith('reference/'))
    expect(listed.map((f) => f.path).sort()).toEqual(b.reference)
    expect(listed.map((f) => f.url)).toContain('/maps/reference/local/Local%20pack%20.kml')
    for (const f of listed) expect(f.bytes, f.path).toBe(statSync(join(b.out, f.path)).size)
    expect(b.has('["index.json","local/index.json"]')).toBe(true)
    expect(b.has('sample/index.json')).toBe(false)
    const served = await expectMedicalPacks(b.out, '/maps/', ['index.json', 'local/index.json'])
    expect(served.packs.map((p) => p.id)).toEqual([...PACK_IDS, 'local-pack'])
  }, 120_000)
})

describe('the website build (GitHub Pages path, service worker)', () => {
  it('has the index and the five medical centre packs, precached for offline use, and never a local pack', async () => {
    // Built as CI builds the public site, on a machine that also has private local packs.
    const b = await runBuild('production', publicFolder(true), { pages: true })
    expect(b.html).toContain(`"${PAGES_BASE}assets/`)
    expect(b.reference).toEqual(COMMITTED)
    expect(b.files.filter((f) => /\.kml$/i.test(f)).sort()).toEqual(COMMITTED.filter((f) => f.endsWith('.kml')))
    expect(b.files.filter((f) => f.includes('/local/'))).toEqual([])
    // The service worker is registered for the Pages path and keeps every file.
    // Its list is relative to its own address, so it follows the base.
    const register = readFileSync(join(b.out, 'registerSW.js'), 'utf8')
    expect(register).toContain(`${PAGES_BASE}sw.js`)
    expect(register).toContain(`scope: '${PAGES_BASE}'`)
    const sw = readFileSync(join(b.out, 'sw.js'), 'utf8')
    for (const file of COMMITTED) expect(sw.includes(`url:"${file}"`), file).toBe(true)
    expect(sw.includes('reference/local')).toBe(false)
    expect(sw.includes('reference/sample')).toBe(false)
    expect(b.has('["index.json"]')).toBe(true)
    expect(b.has('local/index.json')).toBe(false)
    expect(b.has('sample/index.json')).toBe(false)
    await expectMedicalPacks(b.out, PAGES_BASE, ['index.json'])
  }, 120_000)

  it('precaches the sample pack too when a build asks for it, still without local packs', async () => {
    const b = await runBuild('production', publicFolder(true), { sample: true })
    expect(b.reference).toEqual([...COMMITTED, ...SAMPLE].sort())
    const sw = readFileSync(join(b.out, 'sw.js'), 'utf8')
    for (const file of b.reference) expect(sw.includes(`url:"${file}"`), file).toBe(true)
    expect(b.has('["index.json","sample/index.json"]')).toBe(true)
    expect(b.has('local/index.json')).toBe(false)
  }, 120_000)
})
