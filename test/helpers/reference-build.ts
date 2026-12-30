/**
 * Built-in layers in a real build, for the two tests that make one: the
 * website build (test/reference-build.test.ts) and the crew app build
 * (test/embedded-build.test.ts). Both must have the committed packs, at their
 * own base path, unchanged, and nothing of public/reference/local/.
 */
// The app's storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { expect } from 'vitest'
import { ReferenceLibrary } from '../../src/lib/reference-layers'

const ROOT = resolve(import.meta.dirname, '../..')

export const PACK_IDS = ['medical-cariboo', 'medical-coastal', 'medical-kamloops', 'medical-northwest', 'medical-southeast']
/** What the repo commits under public/reference/, as a build ships it. */
export const COMMITTED = ['reference/index.json', ...PACK_IDS.map((id) => `reference/${id}.kml`)].sort()

/**
 * The build as a web server would serve it under `base`: the app's own loader
 * reads the index and then every pack at the address it works out. Anything
 * asked for outside `base`, or not in the build, is a 404.
 */
export async function packsServed(out: string, base: string, indexes: string[]) {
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
export async function expectMedicalPacks(out: string, base: string, indexes: string[]) {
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

/**
 * A made-up pack in `<publicDir>/reference/local/`, as a machine trying one
 * out on the dev server would have it. Its names and its one pin are unusual
 * on purpose, so a build that kept any of it is found by a plain search
 * (LOCAL_TRACES).
 */
export const LOCAL_PACK = { id: 'made-up-local-pack', title: 'Made-up local pack', file: 'Made-up local pack .kml' }
const LOCAL_PIN = 'Pin only in the made-up local pack'
/** What only the local folder has: its files' names, its index's, its pack's and its pin's. */
export const LOCAL_TRACES = [
  'reference/local',
  'local/index.json',
  LOCAL_PACK.id,
  LOCAL_PACK.title,
  LOCAL_PACK.file,
  encodeURIComponent(LOCAL_PACK.file),
  LOCAL_PIN,
]
/** The local folder's files, as a build would have them if it shipped them. */
export const LOCAL_FILES = ['reference/local/index.json', `reference/local/${LOCAL_PACK.file}`]

export function addMadeUpLocalPack(publicDir: string): void {
  const dir = join(publicDir, 'reference/local')
  mkdirSync(dir, { recursive: true })
  writeFileSync(
    join(dir, 'index.json'),
    JSON.stringify({ version: 1, packs: [{ ...LOCAL_PACK, group: 'Made-up group', pins: 1 }] }),
  )
  writeFileSync(
    join(dir, LOCAL_PACK.file),
    '<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder>' +
      `<Placemark><name>${LOCAL_PIN}</name><Point><coordinates>-120.5,50.5,0</coordinates></Point></Placemark>` +
      '</Folder></Document></kml>\n',
  )
}

/** Each file under `out` that has something only the local folder has, with what it has. */
export function localTraces(out: string): string[] {
  const found: string[] = []
  const walk = (rel: string) => {
    for (const name of readdirSync(join(out, rel))) {
      const path = rel ? `${rel}/${name}` : name
      if (name === 'local') found.push(`${path}: a folder named local`)
      if (statSync(join(out, path)).isDirectory()) {
        walk(path)
        continue
      }
      const bytes = readFileSync(join(out, path))
      for (const trace of LOCAL_TRACES) if (bytes.includes(trace)) found.push(`${path}: ${trace}`)
    }
  }
  walk('')
  return found
}
