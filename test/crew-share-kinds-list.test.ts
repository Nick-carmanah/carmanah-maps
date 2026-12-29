// @vitest-environment jsdom
/**
 * Marks come whole in the list (docs/crew-app-handoff.md §16.9 item 9): a
 * mark's entry carries its body and the page never asks get() for a mark;
 * the list pages, with `next` handed back; the page names the kinds and
 * mark types it wants; danger trees that aren't safe come first; a list
 * given the old way draws no marks and says so; a run broken half way, or
 * another deployment between pages, proves and removes nothing; the kept
 * copy draws after a reopen with no signal; and 2,000 marks stay quick.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real wrapper.
 * Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { readList, wrapBridge } from '../src/lib/crew/bridge'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore, type ShareRecord } from '../src/lib/crew/shares'
import { crewMarksGeoJSON } from '../src/map/crew-layer'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = resolve(import.meta.dirname, '..')
const T0 = Date.parse('2026-08-02T18:00:00Z')

let pinN = 0
const pin = (id: string, symbol = 'hotspot'): UserFeature => {
  pinN++
  return {
    id,
    kind: 'pin',
    name: `Made-up ${symbol} ${id}`,
    notes: '',
    color: '#f97316',
    coordinates: [-120.61 + pinN * 0.0007, 50.412 + pinN * 0.0003],
    symbol,
    layerId: 'marks',
    createdAt: T0 - 60_000 + pinN,
    updatedAt: T0 - 60_000,
  }
}

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}, shared?: ReturnType<typeof createCrewStandin>, records: ShareRecord[] = []) {
  const target = new EventTarget()
  const s = shared ?? createCrewStandin({ target, ...standin })
  let n = 0
  const store = memoryShareStore(records)
  const crew = new CrewSession(wrapBridge(s.bridge, shared ? new EventTarget() : target)!, {
    store,
    kindStore: memoryKindStore(),
    changeStore: memoryChangeStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n + (shared ? 500 : 0)).padStart(12, '0')}`,
    mono: () => Date.now() - T0,
    ...opts,
  })
  const raw = s.bridge as Record<string, (...a: unknown[]) => Promise<unknown>>
  // Every list() ask, and every get() id.
  const asks: unknown[] = []
  const gets: string[] = []
  const realList = raw.list
  const realGet = raw.get
  raw.list = (ask?: unknown) => (asks.push(ask), realList(ask))
  raw.get = (id: unknown) => (gets.push(String(id)), realGet(id))
  const markIds = () => new Set(s.state.items.filter((i) => i.kind === 'mark').map((i) => i.id))
  const marksGot = () => gets.filter((id) => markIds().has(id) || id.startsWith('standin-mark') || id.startsWith('crew-mark') || id.startsWith('hostile-mark'))
  const calls = (name: string) => s.calls.filter((c) => c === name).length
  return { standin: s, crew, store, raw, asks, gets, marksGot, calls }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = []) {
  made.crew.setFeatures(features, [])
  await made.crew.start()
  await pages()
  return made
}

/** Long enough for a run of pages: the page gives way between pages (a 0 ms wait each, which fake time runs 1 ms on). */
const pages = () => vi.advanceTimersByTimeAsync(100)

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  pinN = 0
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('a mark comes whole in the list', () => {
  it('its entry carries its body, read with the same checks; an entry with none is one listed the old way', () => {
    const list = readList({
      fromServer: true,
      crewKey: 'k',
      items: [
        {
          id: 'm1',
          kind: 'mark',
          type: 'hotspot',
          by: { label: 'A', key: 'a' },
          state: 'sent',
          geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.6, 50.4] }, properties: { kind: 'mark', type: 'hotspot', markedAt: new Date(T0).toISOString(), v: 1 } },
        },
        { id: 'm2', kind: 'mark', type: 'hotspot', by: { label: 'A', key: 'a' }, state: 'sent' },
        { id: 'm3', kind: 'mark', type: 'hotspot', by: { label: 'A', key: 'a' }, state: 'sent', geojson: { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } } },
      ],
      next: 'k:3',
    })
    expect(list.items[0].mark).toMatchObject({ position: [-120.6, 50.4], type: 'hotspot', markedAt: T0 })
    expect(list.items[1]).toMatchObject({ bodyless: true })
    expect(list.items[1].mark).toBeUndefined()
    expect(list.items[2].mark).toBeUndefined()
    expect(list.items[2].bodyless).toBeUndefined()
    expect(list.next).toBe('k:3')
  })

  it('crew-mates’ marks are drawn from the list: get() is never asked for a mark (tracks as before)', async () => {
    const made = await started(setup({ withMarks: true }))
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.crew.state.drawnMarks.length).toBe(3)
    expect(made.marksGot()).toEqual([])
    expect(made.gets.length).toBeGreaterThan(0)
  })
})

describe('the list pages, and the page names what it wants', () => {
  it('one run: the first page, then each `next` handed back, with the kinds and types named; every entry in', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 3; i++) made.standin.addCrewMark(`Crew-mate E${i} (stand-in)`, 'hotspot')
    made.asks.length = 0
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    // Danger trees first, as a run of their own (one page), then the rest:
    // 3 tracks + 3 seed marks + 3 more = 9 entries, 2 a page: 5 pages.
    expect(made.asks[0]).toEqual({ kinds: ['mark'], markTypes: ['danger-tree'] })
    const rest = made.asks.slice(1)
    expect(rest.length).toBe(5)
    // Nothing switched off: the kinds named, no types (every type comes).
    expect(rest[0]).toEqual({ kinds: ['track', 'mark'] })
    expect((rest[1] as { next?: string }).next).toBeTruthy()
    expect(made.crew.state.list!.items).toHaveLength(9)
    expect(made.crew.state.list!.skipped).toBe(0)
    expect(made.marksGot()).toEqual([])
  })

  it('a type switched off isn’t asked for, and its switch stays; the person’s own marks come whatever is named', async () => {
    const h1 = pin('h1')
    const made = await started(setup({ withMarks: true }), [h1])
    await made.crew.share(h1)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    made.crew.setMarksShown('hotspot', false)
    made.asks.length = 0
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const ask = made.asks.at(-1) as { markTypes: string[] }
    expect(ask.markTypes).not.toContain('hotspot')
    expect(ask.markTypes).toContain('danger-tree')
    const items = made.crew.state.list!.items
    expect(items.filter((i) => i.kind === 'mark' && !i.by.me).map((i) => i.symbol)).toEqual(['danger-tree'])
    expect(items.some((i) => i.by.me && i.symbol === 'hotspot')).toBe(true)
    expect(made.crew.crewMarkTypes().has('hotspot')).toBe(true)
    // Switched on again: asked for soon, not at the minute; with nothing off, no types named.
    const before = made.asks.length
    made.crew.setMarksShown('hotspot', true)
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    // One ask: danger trees first, then the rest.
    expect(made.asks.length).toBe(before + 2)
    expect(made.asks.at(-1)).toEqual({ kinds: ['track', 'mark'] })
  })

  it('danger trees as a run of their own first: a list cut short (the newest left out) still has the newest danger tree drawn, and the cut is said', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const made = await started(setup({ pageSize: 2 }, { listRunMax: 4 }))
    for (let i = 0; i < 8; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    // Stored last, so a run in stored order (oldest first) cut at 4 entries leaves it out.
    const tree = made.standin.addCrewMark('Crew-mate T (stand-in)', 'danger-tree')
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.list!.cut).toBeGreaterThan(0)
    expect(made.crew.state.drawnMarks.map((d) => d.item.id)).toContain(tree)
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    expect(text()).toContain('The crew’s list is longer than this map reads at once, so the newest of the crew’s tracks and marks aren’t shown here.')
  })
})

describe('a list given the old way', () => {
  it('marks listed without bodies: none drawn, no get() in their place, and both screens say so; tracks as before', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const made = await started(setup({ withMarks: true, oldList: true }))
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.crew.state.marksNotListed).toBe(true)
    expect(made.crew.state.drawnMarks).toEqual([])
    expect(made.marksGot()).toEqual([])
    expect(made.crew.state.drawn.length).toBeGreaterThan(0)
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    expect(text()).toContain('This crew app can’t list crew-mates’ marks yet, so none is shown on your map.')
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await act(async () => void (await pages()))
    expect(text()).toContain('This crew app can’t list crew-mates’ marks yet')
  })
})

describe('a run broken half way proves and removes nothing', () => {
  it('a page not had: the list before stands (nothing removed), a share in it isn’t proven gone, and it is said', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const h1 = pin('h1')
    const made = await started(setup({ withMarks: true, pageSize: 2 }), [h1])
    await made.crew.share(h1)
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const before = made.crew.state.list!.items.map((i) => i.id)
    expect(before.length).toBeGreaterThan(4)
    // The person's share taken off on the server, and page 2 of the next run not had.
    made.standin.state.items = made.standin.state.items.filter((i) => i.by.key !== made.standin.state.me.key)
    made.standin.state.breakAtPage = 2
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.listBroken).toBe(true)
    expect(made.crew.state.list!.items.map((i) => i.id)).toEqual(before)
    expect(made.crew.view(h1)).toMatchObject({ kind: 'shared', listed: true })
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    // The danger trees' own run came whole (one page); the rest's broke at page 2.
    expect(text()).toContain('The crew’s list couldn’t be read whole just now: danger trees are up to date, the rest is from before.')
    // Whole again: now it is shown not listed.
    made.standin.state.breakAtPage = 0
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.view(h1)).toMatchObject({ listed: false })
  })

  it('another deployment between pages: the run is dropped, status() asked again', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const before = made.crew.state.list!.items.map((i) => i.id)
    const realList = made.raw.list
    let changed = false
    made.raw.list = (ask?: unknown) => {
      // On the second page of the run of the rest (after the danger trees' own run).
      const a = (ask ?? {}) as { next?: string; markTypes?: string[] }
      if (!changed && a.next && !(a.markTypes?.length === 1 && a.markTypes[0] === 'danger-tree')) {
        changed = true
        made.standin.changeCrewKey()
      }
      return realList(ask)
    }
    // What the page held at each moment: never a list joining two deployments.
    let atBreak: string[] | null | undefined
    const held: string[][] = []
    made.crew.subscribe(() => {
      if (made.crew.state.listBroken && atBreak === undefined) atBreak = made.crew.state.list?.items.map((i) => i.id) ?? null
      if (made.crew.state.list) held.push(made.crew.state.list.items.map((i) => i.id))
    })
    const statuses = made.calls('status')
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    // Broken, holding the list before as it was or none (status() may name the new deployment first, and the old one's list goes), and status() asked again.
    expect(atBreak).not.toBeUndefined()
    expect(atBreak === null || atBreak?.join() === before.join()).toBe(true)
    expect(made.calls('status')).toBeGreaterThan(statuses)
    // Then the new deployment's own whole run: never a list joining the two.
    await vi.advanceTimersByTimeAsync(2 * LIST_EVERY_MS)
    expect(made.crew.state.list!.crewKey).toBe('standin-key-2')
    expect(held.length).toBeGreaterThan(0)
    for (const ids of held) {
      const same = ids.join() === before.join()
      const mixed = ids.some((id) => before.includes(id) && id.startsWith('standin-mark'))
      expect(same || !mixed).toBe(true)
    }
  })

  it('a change of a tree is still settled only by a whole run asked after it, across pages', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    // Enough danger trees that their own run is two pages too, so a page not had breaks both runs.
    for (let i = 0; i < 3; i++) made.standin.addCrewMark(`Crew-mate D${i} (stand-in)`, 'danger-tree')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    made.crew.askList()
    await pages()
    expect(await made.crew.changeCondition(tree.id, 'safe')).toEqual({ ok: true, stored: true })
    made.standin.state.breakAtPage = 2
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.pendingChange(tree.id)).toMatchObject({ state: 'stored' })
    made.standin.state.breakAtPage = 0
    made.asks.length = 0
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.asks.length).toBeGreaterThan(1)
    expect(made.crew.pendingChange(tree.id)).toBeUndefined()
    expect(made.crew.conditionShown(made.crew.state.list!.items.find((i) => i.id === tree.id)!)).toBe('safe')
  })
})

describe('offline first', () => {
  it('reopened with no signal: the crew app’s kept copy, pages and all, draws the crew’s marks; no get() for them', async () => {
    const first = await started(setup({ withMarks: true, pageSize: 2 }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    first.crew.stop()
    first.standin.setMode('no-signal')
    const again = await started(setup({}, {}, first.standin))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(again.crew.state.list!.fromServer).toBe(false)
    expect(again.crew.state.drawnMarks.length).toBe(3)
    expect(again.marksGot()).toEqual([])
  })
})

describe('outside text stays text', () => {
  it('hostile entries: readable bodies drawn, the rest listed and not drawn; names cleaned; no get() for any mark', async () => {
    const made = await started(setup({ mode: 'hostile', withMarks: true }))
    await vi.advanceTimersByTimeAsync(2 * LIST_EVERY_MS)
    expect(made.marksGot()).toEqual([])
    // Their words are text: cleaned of control and direction characters, cut, and shown as text (React escapes them).
    expect(made.crew.state.drawnMarks.length).toBeGreaterThan(0)
    for (const d of made.crew.state.drawnMarks) expect(d.item.by.label).not.toMatch(/[\u202e\u0000\u0007]/)
    expect(made.crew.state.marksNotDrawn.notYet).toBeGreaterThan(0)
  })
})

describe('2,000 marks stay quick', () => {
  it('a list of 2,000 crew marks: read, joined and drawn in well under a second, with no get()', async () => {
    const made = await started(setup({ pageSize: 500 }))
    for (let i = 0; i < 2000; i++) made.standin.addCrewMark(`Crew-mate ${i % 12} (stand-in)`, i % 7 ? 'hotspot' : 'danger-tree')
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.list!.items.filter((i) => i.kind === 'mark')).toHaveLength(2000)
    expect(made.crew.state.drawnMarks).toHaveLength(500)
    expect(made.marksGot()).toEqual([])
    // Timed with the real clock (performance.now() isn't faked here): reading the pages, the redraw, and the map's GeoJSON.
    const pages: unknown[] = []
    let next: string | undefined
    do {
      const page = (await made.raw.list(next ? { next } : {})) as { next?: string }
      pages.push(page)
      next = page.next
    } while (next)
    expect(pages.length).toBeGreaterThan(1)
    const t0 = performance.now()
    for (const page of pages) readList(page)
    const parse = performance.now() - t0
    const t1 = performance.now()
    made.crew.setMarksShown('hotspot', false)
    made.crew.setMarksShown('hotspot', true)
    const redraw = (performance.now() - t1) / 2
    const t2 = performance.now()
    crewMarksGeoJSON(made.crew.state.drawnMarks)
    const geojson = performance.now() - t2
    expect(parse).toBeLessThan(500)
    expect(redraw).toBeLessThan(300)
    expect(geojson).toBeLessThan(100)
  })
})

describe('§16.9 item 9', () => {
  it('says what the page does, as the script’s promise, as agreed with the crew app’s side', () => {
    const doc = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
    const item9 = doc.slice(doc.indexOf('9. **Marks come whole in the list'), doc.indexOf('The stand-in plays all of this')).replace(/\s+/g, ' ')
    expect(item9).toContain('Marks come whole in the list, so the page needs few calls.')
    expect(item9).toContain('What the script promises the page')
    // Agreed with the crew app's side (2026-12-29): no longer marked as proposed.
    expect(item9).toContain('as agreed with the crew app\'s side (2026-12-29)')
    expect(item9).not.toContain('(proposed')
    expect(item9).toContain('plus `geojson`: the mark\'s Feature exactly as it was shared')
    expect(item9).toContain('**`markTypes` left out** means every type the server holds, also ones newer than the page')
    expect(item9).toContain('**An empty `markTypes`** means none of crew-mates\' marks')
    expect(item9).toContain('a text of at most 256 characters of letters, digits, `-` and `_` (the page reads one of up to 1,024)')
    expect(item9).toContain('at most 1,000 entries of one page')
    expect(item9).toContain('**A list given the old way** (crew-mates\' mark entries without `geojson`)')
    expect(item9).toMatch(/never calls `get\(\)` for a mark/)
  })
})
