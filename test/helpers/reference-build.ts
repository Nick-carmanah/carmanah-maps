/**
 * Built-in layers in a real build, for the two tests that make one: the
 * website build (test/reference-build.test.ts) and the crew app build
 * (test/embedded-build.test.ts). Both must have the committed packs, at their
 * own base path, unchanged.
 */
// The app's storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { existsSync, readFileSync } from 'node:fs'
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
