// @vitest-environment jsdom
/**
 * A download takes its name when it starts, never earlier
 * (docs/daily-fire-data.md §4). With hosted maps a size is worked out
 * ("Check size", or an update's first step) with a name picked for it, and
 * the download may start much later: by then an update of a fire's map may
 * have taken that name, or be downloading under it. Starting must never
 * write over another map, and must never say a download started when it
 * didn't. Hosted maps are made up here (test/helpers/pmtiles-fixture.ts),
 * served as Range reads; the crew app's file store in memory.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LonLat } from '../src/lib/packs/area'
import { mockCapacitor } from './helpers/mock-capacitor'
import { makeArchive } from './helpers/pmtiles-fixture'
import { squareRing } from './helpers/fake-bcws'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

/** Every tile of an area at every zoom, parents whole, as a real BC-wide archive has them. */
function pyramid(z0: number, z1: number, x0: number, x1: number, y0: number, y1: number, head: number[] = []) {
  const out: { z: number; x: number; y: number; data: Uint8Array }[] = []
  for (let z = z0; z <= z1; z++) {
    const s = z1 - z
    for (let x = x0 >> s; x <= x1 >> s; x++) for (let y = y0 >> s; y <= y1 >> s; y++) out.push({ z, x, y, data: Uint8Array.from([...head, z, x % 251, y % 251]) })
  }
  return out
}
// Made-up hosted maps around (-121.5, 50.5): z14 tiles x 2620–2715, y 5470–5565, every parent; terrain to z12.
const BASEMAP = makeArchive(pyramid(6, 14, 2620, 2715, 5470, 5565), { leafSize: 500 })
const TERRAIN = makeArchive(pyramid(6, 12, 655, 678, 1367, 1391, [0x89, 0x50, 0x4e, 0x47]), { leafSize: 200, tileType: 2 })
const BUCKET = 'https://tiles.example.test/'
const CATALOG = {
  format: 'carmanah-catalog',
  version: 1,
  updated: '2026-12-01T00:00:00Z',
  sources: {
    basemap: [{ area: 'bc', url: 'basemap/bc/b1.pmtiles', build: 'b1', bounds: [-139.1, 48.2, -114, 60], minzoom: 6, maxzoom: 14, bytes: BASEMAP.length }],
    terrain: [{ area: 'bc', url: 'terrain/bc/v1.pmtiles', version: 'v1', bounds: [-139.1, 48.2, -114, 60], minzoom: 6, maxzoom: 12, bytes: TERRAIN.length }],
  },
  packs: [],
}
const SMALL = {
  tileJsonUrl: 'https://tiles.openfreemap.org/planet',
  terrainUrl: (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
}

const EDGE: LonLat[] = squareRing(-121.5, 50.5, 2)
const GROWN: LonLat[] = EDGE.map(([x, y]) => [x > -121.5 ? x + 0.06 : x, y] as LonLat)

/** The bucket's reads wait at `gate` while it is set (a download still going). */
const net: { gate: Promise<void> | null } = { gate: null }
let cap: ReturnType<typeof mockCapacitor>
const network = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const url = String(input)
  if (url === `${BUCKET}catalog.json`) return Response.json(CATALOG)
  if (url.startsWith(BUCKET)) {
    const range = new Headers(init?.headers).get('Range')
    if (range && net.gate) await net.gate
    const bytes = url.endsWith('b1.pmtiles') ? BASEMAP : TERRAIN
    const m = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
    if (!m) return new Response(bytes.slice(), { headers: { ETag: '"v1"' } })
    const [start, end] = [+m[1], Math.min(+m[2], bytes.length - 1)]
    return new Response(bytes.slice(start, end + 1), { status: 206, headers: { ETag: '"v1"', 'Content-Range': `bytes ${start}-${end}/${bytes.length}` } })
  }
  if (url === SMALL.tileJsonUrl) return Response.json({ tiles: ['https://tiles.openfreemap.org/planet/b1/{z}/{x}/{y}.pbf'] })
  if (url.startsWith('https://')) return new Response(new Uint8Array(url.includes('openfreemap') ? [0x1a, 0x02, 0x78, 0x01] : [0x89, 0x50, 0x4e, 0x47]))
  return cap.fetch(input, init)
}

let root: Root | null = null
beforeEach(() => {
  vi.resetModules()
  net.gate = null
  cap = mockCapacitor()
  cap.install()
  vi.stubEnv('VITE_PACKS_URL', BUCKET)
  // The page's own downloads, and the sheet's size checks, read the made-up hosted maps; the phone's files as the crew app serves them.
  vi.stubGlobal('fetch', network)
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const wait = (ms: number) => act(async () => void (await new Promise((ok) => setTimeout(ok, ms))))
const button = (el: ParentNode, text: RegExp) => [...el.querySelectorAll('button')].find((b) => text.test(b.textContent ?? ''))

/** A fresh page: the modules, with the phone's store as it is. */
async function page() {
  vi.resetModules()
  const { packRegistry } = await import('../src/lib/packs/registry')
  const { packDownloads } = await import('../src/lib/packs/manager')
  const { fireAreaWatch } = await import('../src/lib/packs/fire-watch')
  const files = await import('../src/lib/storage/files')
  const download = await import('../src/lib/packs/download')
  return { packRegistry, packDownloads, fireAreaWatch, files, download }
}
type P = Awaited<ReturnType<typeof page>>

const firesNow = (ring: LonLat[]) => ({
  points: { type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [-121.5, 50.5] }, properties: { FIRE_NUMBER: 'K10000', INCIDENT_NAME: 'Madeup Creek' } }] },
  perimeters: { type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [ring] }, properties: { FIRE_NUMBER: 'K10000' } }] },
  fetchedAt: Date.now() - 600_000,
})

/** The fire's map as saved on Dec 20 (its edge plus 1 km), cut from the hosted maps. */
async function savedMap(p: P) {
  const planned = await p.download.planCut(
    { id: 'k10000-20261220', name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [EDGE.slice(0, -1)], bufferM: 1000 } },
    { url: `${BUCKET}basemap/bc/b1.pmtiles`, build: 'b1' },
    { url: `${BUCKET}terrain/bc/v1.pmtiles`, version: 'v1' },
  )
  await p.packDownloads.start(planned)
  await p.packRegistry.refresh()
  return p.packRegistry.packs.find((m) => m.id === 'k10000-20261220')!
}

/** The Offline maps sheet, with the fire grown, and the messages it gives. */
async function openSheet(p: P) {
  const said: string[] = []
  const fires = firesNow(GROWN)
  p.fireAreaWatch.setFires({ points: fires.points, perimeters: fires.perimeters, checkedAt: fires.fetchedAt })
  await wait(20)
  const { default: OfflineMapsSheet } = await import('../src/components/OfflineMapsSheet')
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () =>
    root!.render(createElement(OfflineMapsSheet, { map: null, liveFires: fires as never, userFeatures: [], native: true, small: SMALL, onClose: () => {}, onNotify: (m: string) => void said.push(m) })),
  )
  // The hosted maps' catalog, read as the sheet opens.
  await wait(50)
  return { el, said }
}

/** "Download an area": the fire, no buffer, Check size; the size panel showing. */
async function checkSize(el: HTMLElement) {
  await act(async () => void button(el, /^0 km$/)!.click())
  await act(async () => void button(el, /^Check size$/)!.click())
  await vi.waitFor(() => expect(el.querySelector('section .offline-confirm .offline-size')?.textContent).toMatch(/MB · [\d,]+ tiles$/))
  return () => act(async () => void [...el.querySelectorAll<HTMLButtonElement>('section .offline-confirm > button')].find((b) => b.textContent === 'Download')!.click())
}

/** The saved map's Update, step one (its size); resolves with step two (Download). */
async function update(el: HTMLElement) {
  await act(async () => void button(el, /^Update: see the size first$/)!.click())
  await vi.waitFor(() => expect(el.querySelector('.pack-follow .offline-confirm')).not.toBeNull())
  return () => act(async () => void button(el.querySelector('.pack-follow .offline-confirm')!, /^Download$/)!.click())
}

const packJson = async (p: P, id: string) => (await (await (await p.files.openSharedPackFiles())!.read(`${id}/pack.json`))?.text()) ?? null

describe('a download sized earlier takes a free name when it starts', () => {
  it('Check size, then the map updated under the same name: the later Download leaves the updated map exactly as it is', async () => {
    const p = await page()
    const old = await savedMap(p)
    const { el, said } = await openSheet(p)
    const downloadSized = await checkSize(el)
    // The update of the saved map: the same name (nothing names it yet), downloaded and finished; the old map removed.
    await (await update(el))()
    await vi.waitFor(() => expect(p.packRegistry.packs.map((m) => m.id)).not.toContain(old.id), { timeout: 15_000 })
    const [updated] = p.packRegistry.packs
    expect(updated.replaces).toBe(old.id)
    const before = await packJson(p, updated.id)
    // The size panel is still showing: Download.
    await downloadSized()
    await vi.waitFor(() => expect(said.some((m) => /^Downloading /.test(m))).toBe(true))
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(0), { timeout: 15_000 })
    await p.packRegistry.refresh()
    // The updated map, with all of the old one's ground, is as it was; the new one is under a name of its own.
    expect(await packJson(p, updated.id)).toBe(before)
    expect(p.packRegistry.packs).toHaveLength(2)
    const fresh = p.packRegistry.packs.find((m) => m.id !== updated.id)!
    expect(fresh.replaces).toBeUndefined()
    expect(said.filter((m) => /^Downloading /.test(m))).toEqual(['Downloading Madeup Creek (K10000). It carries on if you close this.'])
  })

  it('Download tapped while that update is still downloading under the name: a download of its own starts, and only then is it said', async () => {
    const p = await page()
    await savedMap(p)
    const { el, said } = await openSheet(p)
    const downloadSized = await checkSize(el)
    const downloadUpdate = await update(el)
    let open!: () => void
    net.gate = new Promise((ok) => (open = ok))
    await downloadUpdate()
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(1))
    const [updating] = [...p.packDownloads.active.values()]
    await downloadSized()
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(2))
    const other = [...p.packDownloads.active.values()].find((a) => a.id !== updating.id)!
    expect(other.replaces).toBeUndefined()
    await vi.waitFor(() => expect(said).toContain('Downloading Madeup Creek (K10000). It carries on if you close this.'))
    open()
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(0), { timeout: 15_000 })
    await p.packRegistry.refresh()
    // Both complete, each in its own folder: the update with its old map's name, the other without.
    expect(p.packRegistry.packs.map((m) => [m.id === updating.id, m.replaces ?? null]).sort()).toEqual([
      [false, null],
      [true, 'k10000-20261220'],
    ])
  })
})

describe('a download that doesn’t start never says it did', () => {
  it('a ready-made map already downloading: starting it again is refused with the reason, and the list shows one download', async () => {
    const p = await page()
    const planned = await p.download.planCut(
      { id: 'k10000-ready', name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [EDGE.slice(0, -1)], bufferM: 0 } },
      { url: `${BUCKET}basemap/bc/b1.pmtiles`, build: 'b1' },
      { url: `${BUCKET}terrain/bc/v1.pmtiles`, version: 'v1' },
    )
    // As a ready-made map is: its name is its own.
    const whole = { ...planned, job: { ...planned.job, kind: 'whole' as const } }
    net.gate = new Promise(() => {})
    void p.packDownloads.start(whole)
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(1))
    const listed = vi.fn()
    await expect(p.packDownloads.start(whole, listed)).rejects.toThrow(/already/)
    expect(listed).not.toHaveBeenCalled()
    expect([...p.packDownloads.active.keys()]).toEqual(['k10000-ready'])
  })

  it('a ready-made map whose name a paused download has: refused with the reason, the paused download untouched', async () => {
    const p = await page()
    const { onList } = await import('../src/lib/packs/manager')
    const store = (await p.files.openSharedPackFiles())!
    const cut = await p.download.planCut(
      { id: 'k10000-20261118', name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [EDGE.slice(0, -1)], bufferM: 0 } },
      { url: `${BUCKET}basemap/bc/b1.pmtiles`, build: 'b1' },
      { url: `${BUCKET}terrain/bc/v1.pmtiles`, version: 'v1' },
    )
    // A download of the area, paused part way: its job, and part of its first file.
    await store.write('k10000-20261118/job.json', [JSON.stringify({ ...cut.job, state: 'paused', wasRunning: false })])
    await store.write('k10000-20261118/basemap.pmtiles.part', [new Uint8Array([1, 2, 3, 4, 5])])
    await p.packRegistry.refresh()
    const before = [await (await store.read('k10000-20261118/job.json'))!.text(), await store.size('k10000-20261118/basemap.pmtiles.part')]
    // A ready-made map the builder named the same way.
    const ready = { ...cut, job: { ...cut.job, kind: 'whole' as const, name: 'Madeup Creek (ready-made)', files: cut.job.files.map((f) => ({ ...f })) } }
    const listed = vi.fn()
    await expect(onList((registered) => p.packDownloads.start(ready, () => (listed(), registered())))).rejects.toThrow(/in the list/)
    expect(listed).not.toHaveBeenCalled()
    expect([await (await store.read('k10000-20261118/job.json'))!.text(), await store.size('k10000-20261118/basemap.pmtiles.part')]).toEqual(before)
    expect(p.packDownloads.active.size).toBe(0)
  })

  it('an update with nothing to start (its step already spent) says so, and nothing says "Updating"', async () => {
    const p = await page()
    const old = await savedMap(p)
    expect(await p.packDownloads.startUpdate(old.id, SMALL)).toBe(false)
  })
})

describe('a download that didn’t start can be tried again from the same panel', () => {
  it('Download fails to start: the panel says why and offers Try again; tapping it downloads, area unchanged', async () => {
    const p = await page()
    await savedMap(p)
    const { el, said } = await openSheet(p)
    const download = await checkSize(el)
    const start = vi.spyOn(p.packDownloads, 'start').mockRejectedValueOnce(new Error('This phone is full.'))
    await download()
    await vi.waitFor(() => expect(el.querySelector('section .offline-confirm')?.textContent).toContain('Couldn’t start the download: this phone is full.'))
    expect(said.some((m) => /^Downloading /.test(m))).toBe(false)
    const again = button(el.querySelector('section .offline-confirm')!, /^Try again$/)
    expect(again).toBeDefined()
    await act(async () => void again!.click())
    await vi.waitFor(() => expect(said).toContain('Downloading Madeup Creek (K10000). It carries on if you close this.'))
    expect(start).toHaveBeenCalledTimes(2)
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(0), { timeout: 15_000 })
  })
})

describe('a name picked for a size is not handed out again while it is held', () => {
  it('not the name of an update planned, nor of one downloading before its folder is written', async () => {
    const p = await page()
    const old = await savedMap(p)
    expect(p.packDownloads.claimUpdate(old.id)).toBe(true)
    const id = await p.packDownloads.freeId('K10000')
    p.packDownloads.setUpdatePlan(old.id, {
      state: 'ready',
      req: { id, name: old.name, fireNumber: 'K10000', area: { rings: [GROWN.slice(0, -1)], bufferM: 1000 }, replaces: old.id },
      planned: null,
      partial: false,
      small: { tiles: 120, estimate: 2_400_000 },
      at: Date.now(),
    })
    const next = await p.packDownloads.freeId('K10000')
    expect(next).not.toBe(id)
    // A download on the list: its name is held from the moment it is, folder or not.
    p.packDownloads.active.set(next, { id: next, name: old.name, progress: { done: 0, total: 0, waiting: false }, controller: new AbortController() })
    const third = await p.packDownloads.freeId('K10000')
    expect([id, next]).not.toContain(third)
  })
})
