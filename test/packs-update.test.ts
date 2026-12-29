// @vitest-environment jsdom
/**
 * Updating an offline map of a fire that has grown (docs/daily-fire-data.md
 * §4), in the Offline maps sheet and on the phone's store:
 *  - the person sees what really downloads (the whole map again) and the
 *    space it needs before anything downloads;
 *  - an update can't be started twice for one map: not after closing and
 *    reopening the sheet, not after the app restarts;
 *  - once an update is done, no later start removes a map on its account.
 * The crew app's file store in memory (test/helpers/mock-capacitor.ts),
 * made-up fires, the network stood in for.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LonLat } from '../src/lib/packs/area'
import { mockCapacitor } from './helpers/mock-capacitor'
import { squareRing } from './helpers/fake-bcws'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const EDGE: LonLat[] = squareRing(-121.5, 50.5, 2)
const GROWN: LonLat[] = EDGE.map(([x, y]) => [x > -121.5 ? x + 0.06 : x, y] as LonLat)
const SMALL = {
  tileJsonUrl: 'https://tiles.openfreemap.org/planet',
  terrainUrl: (z: number, x: number, y: number) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
}
/** Tiles answer at once; `hang` makes them never answer (a download still going); `gate` holds them until opened. */
const net: { hang: boolean; gate: Promise<void> | null } = { hang: false, gate: null }
const network = async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url === SMALL.tileJsonUrl) return Response.json({ tiles: ['https://tiles.openfreemap.org/planet/b1/{z}/{x}/{y}.pbf'] })
  if (net.hang) return new Promise<Response>(() => {})
  if (net.gate) await net.gate
  return new Response(new Uint8Array(url.includes('openfreemap') ? [0x1a, 0x02, 0x78, 0x01] : [0x89, 0x50, 0x4e, 0x47]))
}
const deps = () => ({ fetch: network as unknown as typeof fetch, wait: async () => {} })

let root: Root | null = null
let cap: ReturnType<typeof mockCapacitor>
beforeEach(() => {
  vi.resetModules()
  net.hang = false
  net.gate = null
  cap = mockCapacitor()
  cap.install()
})
afterEach(async () => {
  if (root) await act(async () => root!.unmount())
  root = null
  vi.unstubAllGlobals()
})

/** A fresh "page": the modules, with the phone's store as it is. */
async function page() {
  vi.resetModules()
  const { packRegistry, PackRegistry } = await import('../src/lib/packs/registry')
  const { packDownloads, PackDownloads } = await import('../src/lib/packs/manager')
  const { fireAreaWatch } = await import('../src/lib/packs/fire-watch')
  const { finishReplacements } = await import('../src/lib/packs/follow')
  const files = await import('../src/lib/storage/files')
  return { packRegistry, PackRegistry, packDownloads, PackDownloads, fireAreaWatch, finishReplacements, files }
}

/** The fire's map as saved on Dec 20 (its edge plus 1 km), through the page's own downloads. */
async function savedMap(p: Awaited<ReturnType<typeof page>>) {
  const downloads = new p.PackDownloads(p.packRegistry, deps)
  await downloads.startSmall({ id: 'k10000-20261220', name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [EDGE.slice(0, -1)], bufferM: 1000 } }, SMALL)
  await p.packRegistry.refresh()
  return p.packRegistry.packs[0]
}

const firesNow = (ring: LonLat[]) => ({
  points: { type: 'FeatureCollection' as const, features: [] },
  perimeters: { type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [ring] }, properties: { FIRE_NUMBER: 'K10000' } }] },
  checkedAt: Date.now() - 600_000,
})

/** The sheet, as the map opens it, on the current page's modules. */
async function openSheet(_p: Awaited<ReturnType<typeof page>>) {
  const { default: OfflineMapsSheet } = await import('../src/components/OfflineMapsSheet')
  const el = document.createElement('div')
  document.body.append(el)
  root = createRoot(el)
  await act(async () => root!.render(createElement(OfflineMapsSheet, { map: null, liveFires: null, userFeatures: [], native: true, small: SMALL, onClose: () => {}, onNotify: () => {} })))
  await act(async () => void (await new Promise((ok) => setTimeout(ok, 20))))
  return el
}
const button = (el: HTMLElement, text: RegExp) => [...el.querySelectorAll('button')].find((b) => text.test(b.textContent ?? ''))

describe('what an update downloads, said before it starts', () => {
  it('the button names no size; the next step says the exact download and the space; nothing downloads until Download', async () => {
    const p = await page()
    const pack = await savedMap(p)
    p.fireAreaWatch.setFires(firesNow(GROWN))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 20))))
    const state = p.fireAreaWatch.states.get(pack.id)
    if (state?.kind !== 'grown') throw new Error(`expected grown, got ${state?.kind}`)
    // A stand-in download: on the list at once, nothing fetched.
    const started = vi.spyOn(p.packDownloads, 'startSmall').mockImplementation(async (_req, _sources, registered) => registered?.())
    const el = await openSheet(p)
    const update = button(el, /^Update: see the size first$/)
    expect(update).toBeDefined()
    expect(el.querySelector('.pack-follow')?.textContent).not.toMatch(/MB/)
    await act(async () => void update!.click())
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 50))))
    const confirm = el.querySelector('.pack-follow .offline-confirm')?.textContent ?? ''
    expect(confirm).toMatch(/^Downloads about [\d.]+ MB: the whole map again, around the fire as it is now and all this map covers\. It needs about [\d.]+ MB free on the phone while both are kept; this map \([\d.]+ MB\) is removed once the new one is complete and holds all of it\./)
    expect(started).not.toHaveBeenCalled()
    await act(async () => void button(el, /^Download$/)!.click())
    expect(started).toHaveBeenCalledTimes(1)
    const req = started.mock.calls[0][0]
    expect(req).toMatchObject({ replaces: pack.id, bufferKm: 1, fireNumber: 'K10000' })
    // The fire as it is now and the old map's outline: never less ground than before.
    expect(req.area.rings.length).toBe(2)
  })
})

describe('the size of an update: said once, by the plan that downloads it', () => {
  it('a small map, its fire now six times wider: the notice and the button state no size; the step before Download states the plan\u2019s', async () => {
    const p = await page()
    // Saved tile by tile with no buffer, as a crew would around a small fire.
    const downloads = new p.PackDownloads(p.packRegistry, deps)
    await downloads.startSmall({ id: 'k10000-20261220', name: 'Madeup Creek (K10000)', fireNumber: 'K10000', area: { rings: [EDGE.slice(0, -1)], bufferM: 0 } }, SMALL)
    await p.packRegistry.refresh()
    const pack = p.packRegistry.packs[0]
    // The fire six times wider, through the hook the map uses (it tells once when a fire outgrows a map).
    const notices: string[] = []
    const { useFireAreaNotices } = await import('../src/hooks/useFireAreas')
    const wide = firesNow(squareRing(-121.5, 50.5, 12))
    const fires = { points: wide.points, perimeters: wide.perimeters, fetchedAt: wide.checkedAt } as never
    function Watch() {
      useFireAreaNotices(fires, (m) => void notices.push(m))
      return null
    }
    const hook = createRoot(document.createElement('div'))
    await act(async () => hook.render(createElement(Watch)))
    await vi.waitFor(() => expect(p.fireAreaWatch.states.get(pack.id)?.kind).toBe('grown'))
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    expect(notices[0]).toBe('Fire K10000 has grown past the offline map \u201cMadeup Creek (K10000)\u201d. Update it in Offline maps: it shows the size before anything downloads.')
    const el = await openSheet(p)
    const update = button(el, /^Update/)!
    expect(update.textContent).toBe('Update: see the size first')
    expect(el.querySelector('.pack-follow')?.textContent).not.toMatch(/\d\s*(MB|kB|GB)/)
    await act(async () => void update.click())
    await vi.waitFor(() => expect(el.querySelector('.pack-follow .offline-confirm')).not.toBeNull())
    // The one figure is the plan's own.
    const plan = p.packDownloads.updatePlan(pack.id)
    if (plan?.state !== 'ready' || !plan.small) throw new Error('expected a tile-by-tile plan')
    const { formatMB } = await import('../src/lib/packs/format')
    expect(el.querySelector('.pack-follow .offline-confirm')!.textContent).toMatch(new RegExp(`^Downloads about ${formatMB(plan.small.estimate).replace('.', '\\.')}:`))
    await act(async () => hook.unmount())
  })
})

describe('one update of a map at a time', () => {
  it('while one runs: not offered again after the sheet is reopened, and a second can’t start', async () => {
    const p = await page()
    const pack = await savedMap(p)
    net.hang = true
    void p.packDownloads.startSmall({ id: 'k10000-20261223', name: pack.name, fireNumber: 'K10000', area: { rings: [GROWN.slice(0, -1)], bufferM: 1000 }, replaces: pack.id }, SMALL)
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(1))
    expect(p.packDownloads.isUpdating(pack.id)).toBe(true)
    expect(p.packDownloads.claimUpdate(pack.id)).toBe(false)
    await expect(p.packDownloads.startSmall({ id: 'k10000-20261223-2', name: pack.name, fireNumber: 'K10000', area: { rings: [GROWN.slice(0, -1)], bufferM: 1000 }, replaces: pack.id }, SMALL)).rejects.toThrow(/already being updated/)
    p.fireAreaWatch.setFires(firesNow(GROWN))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 20))))
    const el = await openSheet(p)
    expect(button(el, /^Update/)).toBeUndefined()
    expect(el.textContent).toContain('Updating: this map stays until the new one is complete.')
  })

  it('after the app restarts mid-update: its job names the map, so it isn’t offered again', async () => {
    const p = await page()
    const pack = await savedMap(p)
    net.hang = true
    void p.packDownloads.startSmall({ id: 'k10000-20261223', name: pack.name, fireNumber: 'K10000', area: { rings: [GROWN.slice(0, -1)], bufferM: 1000 }, replaces: pack.id }, SMALL)
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(1))
    // The app is closed; a new page reads the store.
    const q = await page()
    await q.packRegistry.load()
    expect(q.packRegistry.jobs.map((j) => j.replaces)).toEqual([pack.id])
    expect(q.packDownloads.isUpdating(pack.id)).toBe(true)
    expect(q.packDownloads.claimUpdate(pack.id)).toBe(false)
  })
})

describe('once an update is done', () => {
  it('no later start removes a map on its account, even one of the same fire under the old name, as old or older', async () => {
    const p = await page()
    const pack = await savedMap(p)
    await new p.PackDownloads(p.packRegistry, deps).startSmall({ id: 'k10000-20261223', name: pack.name, fireNumber: 'K10000', area: { rings: [GROWN.slice(0, -1)], bufferM: 1000 }, replaces: pack.id }, SMALL)
    const store = (await p.files.openSharedPackFiles())!
    expect(await store.list('')).toEqual(['k10000-20261223'])
    expect(JSON.parse(await (await store.read('k10000-20261223/replaced.json'))!.text())).toEqual({ replaces: pack.id, outcome: 'removed', beside: [] })
    // A complete map of the same fire comes back under the old name (downloaded again; a clock set back).
    for (const name of ['basemap.pmtiles', 'terrain.pmtiles']) await store.write(`${pack.id}/${name}`, [new Uint8Array(pack.files.find((f) => f.name === name)!.bytes)])
    await store.write(`${pack.id}/pack.json`, [JSON.stringify({ ...pack, created: '2020-01-01T00:00:00Z' })])
    expect(await p.finishReplacements(store)).toEqual([])
    const q = await page()
    await q.packRegistry.load()
    expect(q.packRegistry.packs.map((m) => m.id).sort()).toEqual([pack.id, 'k10000-20261223'])
  })
})

describe('an update being prepared survives the sheet closing', () => {
  const readyPlan = (pack: { name: string }) => ({
    state: 'ready' as const,
    req: { id: 'k10000-20261223', name: pack.name, fireNumber: 'K10000', area: { rings: [GROWN.slice(0, -1)], bufferM: 1000 }, replaces: 'k10000-20261220' },
    planned: null,
    partial: false,
    small: { tiles: 120, estimate: 2_400_000 },
    at: Date.now(),
  })

  it('size shown, sheet closed (Done, Back, backdrop), reopened: the same step, Download and Cancel, not Update again', async () => {
    const p = await page()
    const pack = await savedMap(p)
    p.fireAreaWatch.setFires(firesNow(GROWN))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 20))))
    let el = await openSheet(p)
    await act(async () => void button(el, /^Update: see the size first$/)!.click())
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 50))))
    expect(button(el, /^Download$/)).toBeDefined()
    // Closed: the sheet goes from the page.
    await act(async () => root!.unmount())
    root = null
    el = await openSheet(p)
    expect(button(el, /^Update: see the size first$/)).toBeUndefined()
    expect(button(el, /^Download$/)).toBeDefined()
    // Cancel lets the map go: Update is offered again.
    await act(async () => void button(el, /^Cancel$/)!.click())
    expect(button(el, /^Update: see the size first$/)).toBeDefined()
    expect(p.packDownloads.isUpdating(pack.id)).toBe(false)
  })

  it('closed while the size is being worked out, the size arriving with the sheet gone: shown when it reopens', async () => {
    const p = await page()
    const pack = await savedMap(p)
    p.fireAreaWatch.setFires(firesNow(GROWN))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 20))))
    expect(p.packDownloads.claimUpdate(pack.id)).toBe(true)
    let el = await openSheet(p)
    expect(button(el, /Working out the size/)?.disabled).toBe(true)
    await act(async () => root!.unmount())
    root = null
    p.packDownloads.setUpdatePlan(pack.id, readyPlan(pack))
    el = await openSheet(p)
    expect(el.querySelector('.offline-confirm')?.textContent).toMatch(/^Downloads about 2\.4 MB/)
  })

  it('the id the plan picked taken meanwhile (the same fire downloaded fresh): it starts under a free id, and the map is let go', async () => {
    const p = await page()
    const pack = await savedMap(p)
    expect(p.packDownloads.claimUpdate(pack.id)).toBe(true)
    p.packDownloads.setUpdatePlan(pack.id, readyPlan(pack))
    const store = (await p.files.openSharedPackFiles())!
    await store.write('k10000-20261223/job.json', ['{"id":"k10000-20261223"}'])
    net.hang = true
    expect(await p.packDownloads.startUpdate(pack.id, SMALL)).toBe(true)
    const [started] = [...p.packDownloads.active.values()]
    expect(started.id).not.toBe('k10000-20261223')
    expect(started.replaces).toBe(pack.id)
    expect(p.packDownloads.updatePlans.has(pack.id)).toBe(false)
  })

  it('a start that fails: the map is let go, and why is kept to show', async () => {
    const p = await page()
    const pack = await savedMap(p)
    expect(p.packDownloads.claimUpdate(pack.id)).toBe(true)
    p.packDownloads.setUpdatePlan(pack.id, readyPlan(pack))
    vi.spyOn(p.packDownloads, 'startSmall').mockRejectedValue(new Error('The phone is full.'))
    await expect(p.packDownloads.startUpdate(pack.id, SMALL)).rejects.toThrow()
    expect(p.packDownloads.isUpdating(pack.id)).toBe(false)
    expect(p.packDownloads.updatePlan(pack.id)).toMatchObject({ state: 'failed' })
    expect(p.packDownloads.claimUpdate(pack.id)).toBe(true)
  })
})

describe('the row of a map being updated, or downloading', () => {
  it('an update that finds the map already being updated: the row says Updating, with no Update that can’t start', async () => {
    const p = await page()
    const pack = await savedMap(p)
    p.fireAreaWatch.setFires(firesNow(GROWN))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 20))))
    const el = await openSheet(p)
    await act(async () => void button(el, /^Update: see the size first$/)!.click())
    await vi.waitFor(() => expect(button(el, /^Download$/)).toBeDefined())
    // Meanwhile another tab starts an update of the same map: its job is on the phone, and this tab's list reads it.
    const store = (await p.files.openSharedPackFiles())!
    await store.write('k10000-elsewhere/job.json', [JSON.stringify({ id: 'k10000-elsewhere', name: pack.name, fireNumber: 'K10000', bytesTotal: 0, state: 'running', replaces: pack.id })])
    await act(async () => p.packRegistry.refresh())
    await act(async () => void button(el, /^Download$/)!.click())
    await vi.waitFor(() => expect(p.packDownloads.updatePlan(pack.id)).toMatchObject({ state: 'failed', message: 'This map is already being updated.' }))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 20))))
    expect(button(el, /^Update/)).toBeUndefined()
    expect(el.querySelector('.pack-follow')?.textContent).toBe('Updating: this map stays until the new one is complete.')
  })

  it('a small map started with the sheet open: its row says how many tiles from the start, not 0', async () => {
    const p = await page()
    await savedMap(p)
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith('https://') ? network(input) : cap.fetch(input, init)))
    const el = await openSheet(p)
    net.gate = new Promise(() => {})
    const area = { rings: [GROWN.slice(0, -1)], bufferM: 1000 }
    void p.packDownloads.startSmall({ id: 'k10000-20261223', name: 'Madeup Ridge (K10001)', fireNumber: 'K10001', area }, SMALL)
    const { planSmall } = await import('../src/lib/packs/download')
    const tiles = planSmall(area)
    const meta = () => [...el.querySelectorAll('.pack-row')].find((r) => r.querySelector('.pack-name')?.textContent === 'Madeup Ridge (K10001)')?.querySelector('.pack-meta')?.textContent
    await vi.waitFor(() => expect(meta()).toBe(`Downloading 0% of ${(tiles.basemap.length + tiles.terrain.length).toLocaleString()} tiles`))
  })

  it('a small map downloading tile by tile says how many tiles, not a size it doesn’t know yet', async () => {
    const p = await page()
    await savedMap(p)
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith('https://') ? network(input) : cap.fetch(input, init)))
    net.gate = new Promise(() => {})
    const area = { rings: [GROWN.slice(0, -1)], bufferM: 1000 }
    void p.packDownloads.startSmall({ id: 'k10000-20261223', name: 'Madeup Ridge (K10001)', fireNumber: 'K10001', area }, SMALL)
    await vi.waitFor(() => expect(p.packDownloads.active.has('k10000-20261223')).toBe(true))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 20))))
    const el = await openSheet(p)
    const row = [...el.querySelectorAll('.pack-row')].find((r) => r.querySelector('.pack-name')?.textContent === 'Madeup Ridge (K10001)')!
    const { planSmall } = await import('../src/lib/packs/download')
    const tiles = planSmall(area)
    expect(row.querySelector('.pack-meta')?.textContent).toBe(`Downloading 0% of ${(tiles.basemap.length + tiles.terrain.length).toLocaleString()} tiles`)
    // The total saved here is the saved map's size alone: no tile count added in as bytes.
    const { formatMB } = await import('../src/lib/packs/format')
    expect(el.querySelector('h3 .muted')?.textContent).toBe(formatMB(p.packRegistry.packs[0].bytes))
  })
})

describe('what is said about an update, and when', () => {
  /** The sheet, with what it says and what the downloads say (as the map does) in one list, in order. */
  async function updating(p: Awaited<ReturnType<typeof page>>) {
    const said: string[] = []
    // The page's own downloads read tiles from the network stood in for; the phone's files as the crew app serves them.
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith('https://') ? network(input) : cap.fetch(input, init)))
    p.packDownloads.setNotifier(
      (m, replaced) => said.push(`ready: ${m.name}${replaced ? ` (old map ${replaced})` : ''}`),
      (name, message) => said.push(`failed: ${name}: ${message}`),
    )
    const pack = await savedMap(p)
    p.fireAreaWatch.setFires(firesNow(GROWN))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 20))))
    const { default: OfflineMapsSheet } = await import('../src/components/OfflineMapsSheet')
    const el = document.createElement('div')
    root = createRoot(el)
    await act(async () => root!.render(createElement(OfflineMapsSheet, { map: null, liveFires: null, userFeatures: [], native: true, small: SMALL, onClose: () => {}, onNotify: (m: string) => void said.push(m) })))
    await act(async () => void button(el, /^Update: see the size first$/)!.click())
    await vi.waitFor(() => expect(button(el, /^Download$/)).toBeDefined())
    return { said, pack, el, download: () => act(async () => void button(el, /^Download$/)!.click()) }
  }
  const UPDATING = 'Updating Madeup Creek (K10000). The map you have stays until the new one is complete.'

  it('said when the download starts; when it finishes, the last word is that the map is ready', async () => {
    const p = await page()
    const u = await updating(p)
    let open!: () => void
    net.gate = new Promise((ok) => (open = ok))
    await u.download()
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(1))
    await vi.waitFor(() => expect(u.said).toEqual([UPDATING]))
    open()
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(0), { timeout: 15_000 })
    await vi.waitFor(() => expect(u.said).toEqual([UPDATING, 'ready: Madeup Creek (K10000) (old map removed)']))
  })

  it('a download that fails (the phone full at its first write): the last word is the reason', async () => {
    const p = await page()
    const u = await updating(p)
    cap.failNext('writeFile', () => new DOMException('The quota has been exceeded.', 'QuotaExceededError'))
    await u.download()
    await vi.waitFor(() => expect(u.said.length).toBe(2))
    cap.failNext('writeFile', () => undefined)
    expect(u.said[0]).toBe(UPDATING)
    expect(u.said[1]).toMatch(/^failed: Madeup Creek \(K10000\): This phone is full/)
  })

  it('paused: nothing says "Updating" afterwards', async () => {
    const p = await page()
    const u = await updating(p)
    net.gate = new Promise(() => {})
    await u.download()
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(1))
    await vi.waitFor(() => expect(u.said).toEqual([UPDATING]))
    const [id] = [...p.packDownloads.active.keys()]
    p.packDownloads.pause(id)
    await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(0))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 30))))
    expect(u.said).toEqual([UPDATING])
  })

  it('a second Download before the first is on the list starts nothing and changes nothing', async () => {
    const p = await page()
    const u = await updating(p)
    net.gate = new Promise(() => {})
    const plan = p.packDownloads.updatePlan(u.pack.id)
    if (plan?.state !== 'ready') throw new Error('not ready')
    const first = p.packDownloads.startUpdate(u.pack.id, SMALL)
    const second = p.packDownloads.startUpdate(u.pack.id, SMALL)
    await second
    await first
    // One download, under the plan's own id; the plan for the map spent, not started again.
    expect([...p.packDownloads.active.keys()]).toEqual([plan.req.id])
    expect(p.packDownloads.updatePlan(u.pack.id)).toBeNull()
    await p.packDownloads.startUpdate(u.pack.id, SMALL)
    expect([...p.packDownloads.active.keys()]).toEqual([plan.req.id])
  })
})

describe('a map is called kept only when its update kept it', () => {
  const NAME = 'Madeup Creek (K10000)'
  type P = Awaited<ReturnType<typeof page>>
  /** A map of the fire, saved through downloads of its own (the edge plus `bufferM`); `replaces` makes it an update. */
  const save = async (p: P, id: string, bufferM: number, replaces?: string, rings: LonLat[][] = [EDGE.slice(0, -1)], name = NAME) => {
    await new p.PackDownloads(p.packRegistry, deps).startSmall({ id, name, fireNumber: 'K10000', area: { rings, bufferM }, ...(replaces ? { replaces } : {}) }, SMALL)
    await p.packRegistry.refresh()
  }
  const ids = (p: P) => p.packRegistry.packs.map((m) => m.id).sort()
  /** The fire grown past every map: what the map's own notice says, the watch, and the sheet. */
  async function grownPastAll(p: P) {
    const notices: string[] = []
    const { useFireAreaNotices } = await import('../src/hooks/useFireAreas')
    const wide = firesNow(squareRing(-121.5, 50.5, 14))
    const fires = { points: wide.points, perimeters: wide.perimeters, fetchedAt: wide.checkedAt } as never
    function Watch() {
      useFireAreaNotices(fires, (m) => void notices.push(m))
      return null
    }
    const hook = createRoot(document.createElement('div'))
    await act(async () => hook.render(createElement(Watch)))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 30))))
    const el = await openSheet(p)
    await act(async () => hook.unmount())
    return { notices, el }
  }
  /** Every map on the phone compared with its fire like any other: grown, Update offered, its notice, no "Kept beside". */
  async function noneKept(p: P) {
    const seen = await grownPastAll(p)
    for (const id of ids(p)) expect([id, p.fireAreaWatch.states.get(id)?.kind]).toEqual([id, 'grown'])
    expect(seen.el.textContent).not.toMatch(/Kept beside/)
    expect([...seen.el.querySelectorAll('button')].filter((b) => /^Update: see the size first$/.test(b.textContent ?? ''))).toHaveLength(ids(p).length)
    expect(seen.notices).toHaveLength(ids(p).length)
    for (const n of seen.notices) expect(n).toMatch(/^Fire K10000 has grown past the offline map/)
  }

  it('a: saved, updated (the old map removed), saved again the same day: the new map is not called kept', async () => {
    const p = await page()
    const x = await p.packDownloads.freeId('K10000')
    await save(p, x, 1000)
    const u = await p.packDownloads.freeId('K10000')
    await save(p, u, 3000, x)
    expect(ids(p)).toEqual([u])
    // Saved again, wider: not under the name the update on the phone gives as the map it replaced.
    const again = await p.packDownloads.freeId('K10000')
    expect([x, u]).not.toContain(again)
    await save(p, again, 5000)
    await noneKept(p)
  })

  it('b: saved, updated, updated again, saved again: the new map is not called kept', async () => {
    const p = await page()
    const x = await p.packDownloads.freeId('K10000')
    await save(p, x, 1000)
    const u1 = await p.packDownloads.freeId('K10000')
    await save(p, u1, 3000, x)
    const u2 = await p.packDownloads.freeId('K10000')
    await save(p, u2, 4000, u1)
    expect(ids(p)).toEqual([u2])
    // Not under a name a map on the phone gives as the map it replaced (u2 names u1; x is named by none now).
    const again = await p.packDownloads.freeId('K10000')
    expect([u1, u2]).not.toContain(again)
    await save(p, again, 5000)
    await noneKept(p)
  })

  it('c: a ready-made map (one name) downloaded again after its update, whether that update removed it or kept it and it was deleted', async () => {
    const p = await page()
    await save(p, 'k10000-ready', 1000)
    await save(p, 'k10000-update', 3000, 'k10000-ready')
    expect(ids(p)).toEqual(['k10000-update'])
    await save(p, 'k10000-ready', 1000)
    await noneKept(p)

    const q = p
    for (const id of ids(q)) await q.packDownloads.remove(id)
    expect(ids(q)).toEqual([])
    await save(q, 'k10000-ready', 1000)
    // An update cut around new ground alone, which can't hold the old map: kept beside it.
    await save(q, 'k10000-update', 1000, 'k10000-ready', [squareRing(-121.44, 50.5, 2).slice(0, -1)])
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 30))))
    expect(q.fireAreaWatch.states.get('k10000-ready')?.kind).toBe('kept')
    // The person deletes the kept map, then (a minute on: maps are dated to the second) downloads it
    // again: newer than the update, so not the map it kept.
    await q.packDownloads.remove('k10000-ready')
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(Date.now() + 60_000)
      await save(q, 'k10000-ready', 1000)
      await noneKept(q)
    } finally {
      vi.useRealTimers()
    }
  })

  it('d: an update that ended with neither outcome recorded (removing the old map failed): the old map is not called kept', async () => {
    const p = await page()
    const x = await p.packDownloads.freeId('K10000')
    await save(p, x, 1000)
    const u = await p.packDownloads.freeId('K10000')
    // The old map's pack.json can't be removed: both stay, and the update records neither outcome.
    cap.failNext('deleteFile', () => (String(cap.calls.at(-1)?.options.path).endsWith(`${x}/pack.json`) ? new Error('busy') : undefined))
    await save(p, u, 3000, x)
    cap.failNext('deleteFile', () => undefined)
    expect(ids(p)).toEqual([u, x].sort())
    await noneKept(p)
  })

  /** An update of `of` that holds all of it (its outline and every tile it has), so `of` is removed. */
  const saveHolding = async (p: P, id: string, of: string, name = NAME) => {
    const { keepTilesOf } = await import('../src/lib/packs/follow')
    const old = p.packRegistry.packs.find((m) => m.id === of)!
    const keep = await keepTilesOf((await p.files.openSharedPackFiles())!, old)
    const rings = old.perimeter!.coordinates.map((poly) => poly[0].slice(0, -1) as LonLat[])
    await new p.PackDownloads(p.packRegistry, deps).startSmall({ id, name, fireNumber: 'K10000', area: { rings, bufferM: old.bufferKm * 1000 }, replaces: of, keep }, SMALL)
    await p.packRegistry.refresh()
  }
  const EAST = [squareRing(-121.44, 50.5, 2).slice(0, -1)]
  const FURTHER_EAST = [squareRing(-121.38, 50.5, 2).slice(0, -1)]
  const updateButtons = (el: HTMLElement) => [...el.querySelectorAll('button')].filter((b) => /^Update: see the size first$/.test(b.textContent ?? ''))
  const rowOf = (el: HTMLElement, name: string) => [...el.querySelectorAll('.pack-row')].find((r) => r.querySelector('.pack-name')?.textContent === name)!
  /** Maps a minute apart (maps are dated to the second), so each one's date can be told. */
  async function minutesApart(run: (next: () => void) => Promise<void>) {
    let at = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(at)
      await run(() => vi.setSystemTime((at += 60_000)))
    } finally {
      vi.useRealTimers()
    }
  }

  it('a kept map stays kept beside the newest map of its fire, for any number of updates that each removed the one before', async () => {
    const p = await page()
    const { whenLabel } = await import('../src/lib/feeds/age')
    await minutesApart(async (next) => {
      await save(p, 'k10000-a', 1000, undefined, undefined, 'A')
      next()
      // b can't hold all of a: kept.
      await save(p, 'k10000-b', 1000, 'k10000-a', EAST, 'B')
      next()
      // c holds all of b: b removed; then d holds all of c: c removed.
      await saveHolding(p, 'k10000-c', 'k10000-b', 'C')
      expect(ids(p)).toEqual(['k10000-a', 'k10000-c'])
      next()
      await saveHolding(p, 'k10000-d', 'k10000-c', 'D')
      expect(ids(p)).toEqual(['k10000-a', 'k10000-d'])
      const d = p.packRegistry.packs.find((m) => m.id === 'k10000-d')!
      const seen = await grownPastAll(p)
      expect(p.fireAreaWatch.states.get('k10000-a')).toMatchObject({ kind: 'kept', byName: 'D', byCreated: d.created })
      expect(p.fireAreaWatch.states.get('k10000-d')?.kind).toBe('grown')
      // No Update and no notice for a; its row names the map beside it now, with its date.
      expect(updateButtons(seen.el)).toHaveLength(1)
      expect(rowOf(seen.el, 'A').textContent).toContain(`Kept beside its update (D, ${whenLabel(Date.parse(d.created))})`)
      expect([...rowOf(seen.el, 'A').querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Show', 'Delete'])
      expect(seen.notices).toEqual(['Fire K10000 has grown past the offline map \u201cD\u201d. Update it in Offline maps: it shows the size before anything downloads.'])
      // Only once no map on the phone comes from the update that kept it is it compared with its fire again.
      if (root) await act(async () => root!.unmount())
      root = null
      await p.packDownloads.remove('k10000-d')
      expect(ids(p)).toEqual(['k10000-a'])
      await noneKept(p)
    })
  })

  it('the map between a kept map and its update deleted while that update downloads: the update still keeps it beside', async () => {
    const p = await page()
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => (String(input).startsWith('https://') ? network(input) : cap.fetch(input, init)))
    await minutesApart(async (next) => {
      await save(p, 'k10000-a', 1000, undefined, undefined, 'A')
      next()
      // b can't hold all of a: kept.
      await save(p, 'k10000-b', 1000, 'k10000-a', EAST, 'B')
      next()
      // b's own update, planned and downloading.
      const seen = await grownPastAll(p)
      expect(p.fireAreaWatch.states.get('k10000-a')?.kind).toBe('kept')
      await act(async () => void button(rowOf(seen.el, 'B') as HTMLElement, /^Update: see the size first$/)!.click())
      await vi.waitFor(() => expect(seen.el.querySelector('.pack-follow .offline-confirm')).not.toBeNull())
      let open!: () => void
      net.gate = new Promise((ok) => (open = ok))
      await act(async () => void button(seen.el.querySelector('.pack-follow .offline-confirm')!, /^Download$/)!.click())
      await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(1))
      // The person deletes b (its row still offers Delete) while its update downloads.
      await p.packDownloads.remove('k10000-b')
      open()
      await vi.waitFor(() => expect(p.packDownloads.active.size).toBe(0), { timeout: 15_000 })
      await p.packRegistry.refresh()
      const c = p.packRegistry.packs.find((m) => m.id !== 'k10000-a')!
      expect([c.replaces, ids(p).length]).toEqual(['k10000-b', 2])
      await act(async () => void (await new Promise((ok) => setTimeout(ok, 30))))
      // c comes from the update that kept a: a is kept beside it.
      expect(p.fireAreaWatch.states.get('k10000-a')).toMatchObject({ kind: 'kept', byCreated: c.created })
    })
  })

  it('a kept map stays kept when its update is itself kept beside a newer one, and when that update is deleted', async () => {
    const p = await page()
    await minutesApart(async (next) => {
      await save(p, 'k10000-a', 1000, undefined, undefined, 'A')
      next()
      await save(p, 'k10000-b', 1000, 'k10000-a', EAST, 'B')
      next()
      // c can't hold all of b either: b kept beside c.
      await save(p, 'k10000-c', 1000, 'k10000-b', FURTHER_EAST, 'C')
      expect(ids(p)).toEqual(['k10000-a', 'k10000-b', 'k10000-c'])
      const c = p.packRegistry.packs.find((m) => m.id === 'k10000-c')!
      let seen = await grownPastAll(p)
      expect(p.fireAreaWatch.states.get('k10000-a')).toMatchObject({ kind: 'kept', byName: 'C', byCreated: c.created })
      expect(p.fireAreaWatch.states.get('k10000-b')).toMatchObject({ kind: 'kept', byName: 'C', byCreated: c.created })
      expect(p.fireAreaWatch.states.get('k10000-c')?.kind).toBe('grown')
      expect(updateButtons(seen.el)).toHaveLength(1)
      expect(seen.el.textContent?.match(/Kept beside its update \(C, /g)).toHaveLength(2)
      expect(seen.notices).toHaveLength(1)
      // b deleted: c still comes from the update that kept a.
      if (root) await act(async () => root!.unmount())
      root = null
      await p.packDownloads.remove('k10000-b')
      seen = await grownPastAll(p)
      expect(p.fireAreaWatch.states.get('k10000-a')).toMatchObject({ kind: 'kept', byName: 'C' })
      expect(updateButtons(seen.el)).toHaveLength(1)
      // c deleted too: nothing on the phone comes from it any more.
      if (root) await act(async () => root!.unmount())
      root = null
      await p.packDownloads.remove('k10000-c')
      await noneKept(p)
    })
  })
})

describe('an old map kept beside its update', () => {
  it('offers no Update and says why both are there; a later growth offers Update on the newer map only', async () => {
    const p = await page()
    const old = await savedMap(p)
    // An update that can't hold all of the old map (cut around the new ground alone), so the old one stays.
    const east: LonLat[] = squareRing(-121.44, 50.5, 2)
    await new p.PackDownloads(p.packRegistry, deps).startSmall({ id: 'k10000-20261223', name: old.name, fireNumber: 'K10000', area: { rings: [east.slice(0, -1)], bufferM: 1000 }, replaces: old.id }, SMALL)
    await p.packRegistry.refresh()
    expect(p.packRegistry.packs.map((m) => m.id).sort()).toEqual([old.id, 'k10000-20261223'])
    const store = (await p.files.openSharedPackFiles())!
    expect(JSON.parse(await (await store.read('k10000-20261223/replaced.json'))!.text())).toEqual({ replaces: old.id, outcome: 'kept', beside: [{ id: old.id, created: old.created }] })
    // The fire grows past both.
    p.fireAreaWatch.setFires(firesNow(GROWN.map(([x, y]) => [x + 0.05, y] as LonLat)))
    await act(async () => void (await new Promise((ok) => setTimeout(ok, 30))))
    expect(p.fireAreaWatch.states.get(old.id)?.kind).toBe('kept')
    expect(p.fireAreaWatch.states.get('k10000-20261223')?.kind).toBe('grown')
    const el = await openSheet(p)
    const rows = [...el.querySelectorAll('.pack-row')]
    const oldRow = rows.find((r) => r.textContent?.includes('Dec 20') || r.textContent?.includes('Kept beside'))!
    expect(oldRow.textContent).toMatch(/Kept beside its update .*couldn't hold all of it: part of this map lies outside the hosted maps\. The update follows the fire now\. Delete this one to free [\d.]+ MB; the ground only it holds goes with it\./)
    expect([...oldRow.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Show', 'Delete'])
    expect([...el.querySelectorAll('button')].filter((b) => /^Update: see the size first$/.test(b.textContent ?? ''))).toHaveLength(1)
  })
})
