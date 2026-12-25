/**
 * Built-in layers in real builds (build/reference.ts, vite.config.ts,
 * docs/built-in-layers.md): a build made where public/reference/local/
 * exists ships those packs and lists them for offline use: in
 * precache-manifest.json for the crew app, and in the service worker's
 * precache for the website. A build made without that folder has none and
 * asks for none. The synthetic sample pack is only in a build that asks for
 * it.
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
import { referenceIndexes, SAMPLE_ENV, sampleWanted } from '../build/reference'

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
  it('finds the committed index, the local one when the folder is there, the sample when asked', () => {
    const withLocal = publicFolder(true)
    const without = publicFolder(false)
    expect(referenceIndexes(withLocal, false)).toEqual(['index.json', 'local/index.json'])
    expect(referenceIndexes(withLocal, true)).toEqual(['index.json', 'local/index.json', 'sample/index.json'])
    expect(referenceIndexes(without, false)).toEqual(['index.json'])
    expect(referenceIndexes(temp('carmanah-reference-empty-'), true)).toEqual([])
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
  it('precaches every index and pack file the build has, the sample included when asked for', async () => {
    const b = await runBuild('production', publicFolder(true), true)
    expect(b.reference).toEqual(
      [
        'reference/index.json',
        'reference/local/index.json',
        `reference/local/${LOCAL_FILE}`,
        'reference/sample/index.json',
        'reference/sample/sample-medical-centres.kml',
      ].sort(),
    )
    const sw = readFileSync(join(b.out, 'sw.js'), 'utf8')
    for (const file of b.reference) expect(sw.includes(`url:"${file}"`), file).toBe(true)
    expect(b.has('["index.json","local/index.json","sample/index.json"]')).toBe(true)
  }, 120_000)
})
