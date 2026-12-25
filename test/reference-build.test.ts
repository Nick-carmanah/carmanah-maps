/**
 * Built-in layers in real builds (build/reference.ts, vite.config.ts,
 * docs/built-in-layers.md). The real packs are for the crew app only:
 *
 *  - The crew app's build, made where public/reference/local/ exists, ships
 *    those packs and lists them in precache-manifest.json. Made without that
 *    folder it has none and asks for none.
 *  - The website build never ships them, even on a machine that has the
 *    folder, and no build runs with a file in the public part of
 *    public/reference/ that isn't the empty index or the synthetic sample.
 *  - The sample pack is only in a build that asks for it.
 *
 * Runs real builds against a temporary public folder, so the machine's own
 * public/reference/local/ (which may hold real packs) is never read here.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'
import { EMBEDDED_MODE, MANIFEST_NAME, type PrecacheManifest } from '../build/embedded'
import {
  COMMITTED_FILES,
  committedReferenceProblems,
  localWanted,
  referenceIndexes,
  SAMPLE_ENV,
  sampleWanted,
} from '../build/reference'

const ROOT = resolve(import.meta.dirname, '..')
const LOCAL_FILE = 'Local pack .kml'
const temps: string[] = []

function temp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  temps.push(dir)
  return dir
}

/** A public folder with the repo's reference files, and a local pack folder if asked. */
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
      JSON.stringify({ version: 1, packs: [{ id: 'local-pack', title: 'Local pack', group: 'Medical centres', file: LOCAL_FILE }] }),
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

async function runBuild(mode: string, publicDir: string, sample: boolean) {
  const out = temp('carmanah-reference-build-')
  const before = { sample: process.env[SAMPLE_ENV], nodeEnv: process.env.NODE_ENV }
  if (sample) process.env[SAMPLE_ENV] = '1'
  else delete process.env[SAMPLE_ENV]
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
    if (before.sample === undefined) delete process.env[SAMPLE_ENV]
    else process.env[SAMPLE_ENV] = before.sample
    process.env.NODE_ENV = before.nodeEnv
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
    expect(referenceIndexes(without, { local: true, sample: false })).toEqual(['index.json'])
    expect(referenceIndexes(temp('carmanah-reference-empty-'), { local: true, sample: true })).toEqual([])
  })

  it('uses local packs on the dev server and in the crew app build only, never in the website build', () => {
    expect(localWanted('serve', 'development')).toBe(true)
    expect(localWanted('build', EMBEDDED_MODE)).toBe(true)
    expect(localWanted('build', 'production')).toBe(false)
    expect(localWanted('build', 'development')).toBe(false)
  })

  it('shows the sample on the dev server, and in a build only with REFERENCE_SAMPLE=1', () => {
    expect(sampleWanted('serve', {})).toBe(true)
    expect(sampleWanted('build', {})).toBe(false)
    expect(sampleWanted('build', { REFERENCE_SAMPLE: '1' })).toBe(true)
    expect(sampleWanted('build', { REFERENCE_SAMPLE: '0' })).toBe(false)
  })
})

describe('the crew app build (precache-manifest.json)', () => {
  it('ships and lists the local packs when the folder exists, and never the sample', async () => {
    const b = await runBuild(EMBEDDED_MODE, publicFolder(true), false)
    expect(b.reference).toEqual(['reference/index.json', 'reference/local/index.json', `reference/local/${LOCAL_FILE}`].sort())
    const manifest = JSON.parse(readFileSync(join(b.out, MANIFEST_NAME), 'utf8')) as PrecacheManifest
    const listed = manifest.files.filter((f) => f.path.startsWith('reference/'))
    expect(listed.map((f) => f.path)).toEqual(b.reference)
    expect(listed.map((f) => f.url)).toContain('/maps/reference/local/Local%20pack%20.kml')
    for (const f of listed) expect(f.bytes).toBe(statSync(join(b.out, f.path)).size)
    // The app asks for exactly the indexes this build has.
    expect(b.has('["index.json","local/index.json"]')).toBe(true)
    expect(b.has('sample/index.json')).toBe(false)
  }, 120_000)

  it('builds cleanly with no local folder: no packs, and nothing asks for any', async () => {
    const b = await runBuild(EMBEDDED_MODE, publicFolder(false), false)
    expect(b.reference).toEqual(['reference/index.json'])
    const manifest = JSON.parse(readFileSync(join(b.out, MANIFEST_NAME), 'utf8')) as PrecacheManifest
    expect(manifest.files.filter((f) => f.path.startsWith('reference/')).map((f) => f.path)).toEqual(['reference/index.json'])
    expect(b.has('["index.json"]')).toBe(true)
    expect(b.has('local/index.json')).toBe(false)
    expect(b.has('sample/index.json')).toBe(false)
  }, 120_000)
})

describe('the website build (service worker precache)', () => {
  it('never ships local packs, even on a machine that has the folder', async () => {
    const b = await runBuild('production', publicFolder(true), false)
    expect(b.reference).toEqual(['reference/index.json'])
    // No pack file of any kind anywhere in the build, and nothing asks for one.
    expect(b.files.filter((f) => /\.kml$/i.test(f))).toEqual([])
    expect(b.files.filter((f) => f.includes('/local/'))).toEqual([])
    const sw = readFileSync(join(b.out, 'sw.js'), 'utf8')
    expect(sw.includes('url:"reference/index.json"')).toBe(true)
    expect(sw.includes('.kml')).toBe(false)
    expect(sw.includes('reference/local')).toBe(false)
    expect(b.has('["index.json"]')).toBe(true)
    expect(b.has('local/index.json')).toBe(false)
    expect(b.has('sample/index.json')).toBe(false)
  }, 120_000)

  it('precaches the index and pack file of the sample when a build asks for it, still without local packs', async () => {
    const b = await runBuild('production', publicFolder(true), true)
    expect(b.reference).toEqual(
      ['reference/index.json', 'reference/sample/index.json', 'reference/sample/sample-medical-centres.kml'].sort(),
    )
    const sw = readFileSync(join(b.out, 'sw.js'), 'utf8')
    for (const file of b.reference) expect(sw.includes(`url:"${file}"`), file).toBe(true)
    expect(b.has('["index.json","sample/index.json"]')).toBe(true)
    expect(b.has('local/index.json')).toBe(false)
  }, 120_000)
})

describe('the public part of public/reference/', () => {
  it('is fine as the repo has it, with or without a local folder beside it', () => {
    expect(committedReferenceProblems(publicFolder(false))).toEqual([])
    expect(committedReferenceProblems(publicFolder(true))).toEqual([])
    expect(committedReferenceProblems(temp('carmanah-reference-empty-'))).toEqual([])
    expect([...COMMITTED_FILES].sort()).toEqual(
      ['index.json', 'sample/index.json', 'sample/sample-medical-centres.kml'].sort(),
    )
  })

  it('reports any other file there, wherever it is, but not what an operating system leaves behind', () => {
    const dir = publicFolder(true)
    writeFileSync(join(dir, 'reference/medical-somewhere.kml'), '<kml/>')
    writeFileSync(join(dir, 'reference/sample/another.kml'), '<kml/>')
    writeFileSync(join(dir, 'reference/notes.txt'), 'notes')
    mkdirSync(join(dir, 'reference/packs'))
    writeFileSync(join(dir, 'reference/packs/index.json'), '{}')
    writeFileSync(join(dir, 'reference/.DS_Store'), '')
    const problems = committedReferenceProblems(dir)
    expect(problems).toHaveLength(4)
    for (const file of ['medical-somewhere.kml', 'notes.txt', 'packs/index.json', 'sample/another.kml']) {
      expect(problems.some((p) => p.startsWith(`public/reference/${file} must not be here`)), file).toBe(true)
    }
  })

  it('reports a committed index that lists a pack, or is not an index', () => {
    const dir = publicFolder(false)
    const index = join(dir, 'reference/index.json')
    writeFileSync(index, JSON.stringify({ version: 1, packs: [{ id: 'x', title: 'X', file: 'x.kml' }] }))
    expect(committedReferenceProblems(dir)).toEqual([expect.stringContaining('must list no packs')])
    writeFileSync(index, 'not json')
    expect(committedReferenceProblems(dir)).toEqual([expect.stringContaining('is not a built-in layers index')])
  })

  it('stops both builds when a pack file is in it', async () => {
    const dir = publicFolder(false)
    writeFileSync(join(dir, 'reference/medical-somewhere.kml'), '<kml/>')
    await expect(runBuild('production', dir, false)).rejects.toThrow(/medical-somewhere\.kml must not be here/)
    await expect(runBuild(EMBEDDED_MODE, dir, false)).rejects.toThrow(/medical-somewhere\.kml must not be here/)
  }, 120_000)
})
