// @vitest-environment jsdom
/**
 * The paged list as agreed with the crew app's side (2026-12-29, §16.9 item
 * 9): a run goes in the order things were stored, oldest first, and holds
 * still; danger trees come as a run of their own first, drawn as soon as it
 * is whole, then the rest; each run proves something only about what it
 * named; a danger tree in both runs is read from the newer; a mark moved
 * during a run comes twice and the newer is kept; a type this page doesn't
 * know says the app needs updating; a run cut short leaves out the newest,
 * and says so.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real wrapper,
 * or a made-up script where the point is what a script answers. Fake time;
 * everything made up.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, LIST_PAGES_MAX, LIST_RUN_MAX, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = resolve(import.meta.dirname, '..')
const T0 = Date.parse('2026-08-02T18:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const isDangerRun = (a: Record<string, unknown>) => Array.isArray(a.markTypes) && a.markTypes.length === 1 && a.markTypes[0] === 'danger-tree'

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  let n = 0
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store: memoryShareStore(),
    kindStore: memoryKindStore(),
    changeStore: memoryChangeStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    mono: () => Date.now() - T0,
    ...opts,
  })
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => unknown>
  const realList = raw.list
  const asks: Record<string, unknown>[] = []
  const answers: { ask: Record<string, unknown>; answer: { items: { id: string }[]; next?: string } }[] = []
  let script: ((ask: Record<string, unknown>) => unknown) | null = null
  raw.list = (ask?: unknown) => {
    const a = (ask ?? {}) as Record<string, unknown>
    asks.push(a)
    const out = script ? script(a) : realList(ask)
    void Promise.resolve(out).then(
      (answer) => answers.push({ ask: a, answer: answer as { items: { id: string }[]; next?: string } }),
      () => {},
    )
    return out
  }
  const listAs = (fn: ((ask: Record<string, unknown>) => unknown) | null) => void (script = fn)
  return { standin: s, crew, asks, answers, listAs, realList: (ask?: unknown) => realList(ask) as Promise<{ items: unknown[] }> }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = []) {
  made.crew.setFeatures(features, [])
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(100)
  // The first list is asked before status() has said what the script takes: the next is the first of two runs.
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
  return made
}
const anAsk = async (made: ReturnType<typeof setup>) => {
  made.crew.askList()
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
}

/** A made-up crew-mate's danger tree entry, whole, standing as `state`. */
const tree = (id: string, state: 'danger' | 'safe') => ({
  id,
  kind: 'mark',
  type: 'danger-tree',
  geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.6, 50.4] }, properties: { kind: 'mark', type: 'danger-tree', markedAt: iso(T0 - 60_000), v: 1 } },
  condition: state,
  changes: [{ state, by: { label: 'Crew-mate Z (made up)' }, madeAt: iso(T0 - 1000), storedAt: iso(T0 - 1000) }],
  canChange: true,
  by: { label: 'Crew-mate Z (made up)', key: 'made-up-z', me: false },
  sharedAt: iso(T0 - 60_000),
  madeAt: iso(T0 - 60_000),
  state: 'sent',
})
const markEntry = (id: string, type: string, extra: Record<string, unknown> = {}) => ({
  id,
  kind: 'mark',
  type,
  geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.61, 50.41] }, properties: { kind: 'mark', type, markedAt: iso(T0 - 60_000), v: 1 } },
  by: { label: 'Crew-mate Z (made up)', key: 'made-up-z', me: false },
  sharedAt: iso(T0 - 60_000),
  madeAt: iso(T0 - 60_000),
  state: 'sent',
  ...extra,
})
const page = (items: unknown[], asOf: number, fromServer = true, next?: string) => ({
  asOf: iso(asOf),
  fromServer,
  crewKey: 'standin-key-1',
  items,
  ...(next ? { next } : {}),
})

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('one ask, two runs: danger trees first, then the rest', () => {
  it('the danger trees’ own run is asked first, naming only them; then the rest, as the switches say', async () => {
    const made = await started(setup({ withMarks: true }))
    const from = made.asks.length
    await anAsk(made)
    const asked = made.asks.slice(from)
    expect(asked[0]).toEqual({ kinds: ['mark'], markTypes: ['danger-tree'] })
    expect(asked.slice(1).every((a) => !isDangerRun(a))).toBe(true)
    expect(asked[1]).toEqual({ kinds: ['track', 'mark'] })
  })

  it('no danger trees’ run with both their switches off, nor from a script that takes tracks only', async () => {
    const made = await started(setup({ withMarks: true }))
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    const from = made.asks.length
    await anAsk(made)
    expect(made.asks.slice(from).some(isDangerRun)).toBe(false)
    const v1 = await started(setup({ tracksOnly: true }))
    expect(v1.asks.some(isDangerRun)).toBe(false)
  })

  it('first whole, second broken: danger trees as the first run says, drawn without waiting; the rest as before (nothing of it taken off); said', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 3; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    await anAsk(made)
    const crewTree = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree' && !i.by.me)!
    const hotspot = made.crew.state.list!.items.find((i) => i.symbol === 'hotspot' && !i.by.me)!
    // A crew-mate marks the tree safe and a hotspot is taken off; the rest's run then loses its page 2.
    made.standin.crewMateMarks(crewTree.id, 'safe')
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== hotspot.id)
    made.standin.state.breakAtPage = 2
    // The rest's run slow (2 s a page): the danger trees are drawn while it is still going.
    const restAnswered: number[] = []
    made.listAs((ask) => {
      if (isDangerRun(ask)) return made.realList(ask)
      return new Promise((done) => setTimeout(() => done(made.realList(ask)), 2_000)).finally(() => void restAnswered.push(Date.now()))
    })
    let drawnAt: number | null = null
    made.crew.subscribe(() => {
      if (drawnAt === null && made.crew.state.drawnMarks.some((d) => d.item.id === crewTree.id && d.shownAs === 'safe-tree')) drawnAt = Date.now()
    })
    // The next ask (the retry already due, or this one at a pace that allows it), and the screen read before its own retry is due.
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(drawnAt).not.toBeNull()
    expect(restAnswered.some((t) => t > drawnAt!)).toBe(true)
    expect(made.crew.state.listBroken).toBe(true)
    expect(made.crew.state.dangerFresh).toBe(true)
    const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === crewTree.id)!
    expect(drawn.shownAs).toBe('safe-tree')
    expect(made.crew.state.list!.items.some((i) => i.id === hotspot.id)).toBe(true)
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    expect(text()).toContain('The crew’s list couldn’t be read whole just now: danger trees are up to date, the rest is from before. It’s asked for again.')
  })

  it('first broken, second whole: the second stands for everything it named, danger trees too', async () => {
    const made = await started(setup({ withMarks: true }))
    made.listAs((ask) => {
      if (isDangerRun(ask)) return Promise.reject(Object.assign(new Error('Stand-in: that page couldn’t be had.'), { code: 'unavailable' }))
      return made.realList(ask)
    })
    const crewTree = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree' && !i.by.me)!
    made.standin.crewMateMarks(crewTree.id, 'safe')
    await anAsk(made)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.conditionShown(made.crew.state.list!.items.find((i) => i.id === crewTree.id)!)).toBe('safe')
  })

  it('a danger tree in both runs is read from the newer: the danger trees’ run from the server, the rest from the kept copy (older), keeps the server’s', async () => {
    const made = await started(setup({ withMarks: true }))
    const now = Date.now()
    made.listAs((ask) =>
      isDangerRun(ask)
        ? page([tree('made-up-tree', 'safe')], now + 30_000)
        : page([tree('made-up-tree', 'danger'), markEntry('made-up-hotspot', 'hotspot')], now - 3_600_000, false),
    )
    await anAsk(made)
    const item = made.crew.state.list!.items.find((i) => i.id === 'made-up-tree')!
    expect(made.crew.conditionShown(item)).toBe('safe')
    // And the other way round: the rest's run newer, its reading stands.
    made.listAs((ask) =>
      isDangerRun(ask)
        ? page([tree('made-up-tree', 'safe')], Date.now() - 3_600_000)
        : page([tree('made-up-tree', 'danger'), markEntry('made-up-hotspot', 'hotspot')], Date.now() + 30_000),
    )
    await anAsk(made)
    expect(made.crew.conditionShown(made.crew.state.list!.items.find((i) => i.id === 'made-up-tree')!)).toBe('danger')
  })

  it('the danger trees’ run takes off only danger trees: a tree gone from it goes; a hotspot it didn’t name stays', async () => {
    const made = await started(setup({ withMarks: true }))
    const before = made.crew.state.list!.items
    const crewTree = before.find((i) => i.symbol === 'danger-tree' && !i.by.me)!
    const hotspot = before.find((i) => i.symbol === 'hotspot' && !i.by.me)!
    // The rest's run broken; the danger trees' run whole, without the tree.
    made.listAs((ask) =>
      isDangerRun(ask) ? page([], Date.now() + 1000) : Promise.reject(Object.assign(new Error('Stand-in: not had.'), { code: 'unavailable' })),
    )
    await anAsk(made)
    const now = made.crew.state.list!.items
    expect(now.some((i) => i.id === crewTree.id)).toBe(false)
    expect(now.some((i) => i.id === hotspot.id)).toBe(true)
  })
})

describe('a run holds still, oldest first (the stand-in plays it as agreed)', () => {
  it('stored order, `next` only forward, never an empty page with `next`; one stored during the run comes at its end', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    let added = ''
    let n = 0
    made.listAs((ask) => {
      const answer = made.realList(ask)
      if (!isDangerRun(ask) && ++n === 1) added = made.standin.addCrewMark('Crew-mate L (stand-in)', 'hotspot')
      return answer
    })
    const from = made.answers.length
    await anAsk(made)
    // The rest's run of this ask: its pages up to the first without `next` (the stand-in's change event then starts another ask).
    const all = made.answers.slice(from).filter((a) => !isDangerRun(a.ask))
    const rest = all.slice(0, all.findIndex((a) => !a.answer.next) + 1)
    expect(rest.length).toBeGreaterThan(1)
    const ids = rest.flatMap((a) => a.answer.items.map((i) => i.id))
    expect(ids.at(-1)).toBe(added)
    expect(new Set(ids).size).toBe(ids.length)
    for (const a of rest) if (a.answer.next) expect(a.answer.items.length).toBeGreaterThan(0)
    const nexts = rest.map((a) => a.answer.next).filter((x): x is string => !!x)
    for (const n of nexts) expect(n).toMatch(/^[A-Za-z0-9_-]{1,256}$/)
    // Later pages ask with `next` alone.
    for (const a of rest.slice(1)) expect(Object.keys(a.ask)).toEqual(['next'])
    const places = nexts.map((x) => Number(x.split('-').pop()))
    for (let i = 1; i < places.length; i++) expect(places[i]).toBeGreaterThan(places[i - 1])
  })

  it('a mark moved during a run comes twice, the new version naming the old in `replaces`: the newer is kept (a crew-mate moving one on the stand-in)', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    let moved = ''
    let old = ''
    made.listAs((ask) => {
      const answer = made.realList(ask) as Promise<{ items: { id: string; kind: string }[] }>
      // After the first page of the rest's run that has a mark: a crew-mate moves that mark.
      if (!isDangerRun(ask) && !old)
        void Promise.resolve(answer).then((a) => {
          const m = a.items.find((i) => i.kind === 'mark')?.id
          if (m && !old) {
            old = m
            moved = made.standin.crewMateMoves(m)
          }
        })
      return answer
    })
    await anAsk(made)
    expect(old).not.toBe('')
    expect(moved).not.toBe('')
    const all = made.answers.filter((a) => !isDangerRun(a.ask)).flatMap((a) => a.answer.items.map((i) => i.id))
    expect(all).toContain(old)
    expect(all).toContain(moved)
    const ids = made.crew.state.list!.items.map((i) => i.id)
    expect(ids).toContain(moved)
    expect(ids).not.toContain(old)
  })
})

describe('what is said', () => {
  it('a crew-mate’s mark of a type this page doesn’t know: a plain pin that says the app needs updating, on its sheet and its switch', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const made = await started(setup({ withMarks: true }))
    made.listAs((ask) =>
      Promise.resolve(made.realList(ask)).then((a) =>
        isDangerRun(ask) ? a : { ...a, items: [...a.items, markEntry('newer-1', 'made-up-newer-type')] },
      ),
    )
    await anAsk(made)
    const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === 'newer-1')!
    expect(drawn.item.symbol).toBe('')
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn, session: made.crew, onClose: () => {} })))
    expect(text()).toContain('a kind of mark this version of the map doesn’t know yet')
    expect(text()).toContain('update the app to see what it is')
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    expect(text()).toContain('Crew: Newer kind of mark (update the app to see what it is)')
  })

  it('the page’s own limits: 20,000 entries a run, read within its 60 pages', () => {
    expect(LIST_RUN_MAX).toBeGreaterThanOrEqual(20_000)
    expect(LIST_PAGES_MAX * 500).toBeGreaterThan(LIST_RUN_MAX)
  })

  it('§16.9 item 9 says what was agreed, in the join’s terms; nothing says the script sends danger trees first', () => {
    const doc = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
    const item9 = doc.slice(doc.indexOf('9. **Marks come whole in the list'), doc.indexOf('The stand-in plays all of this')).replace(/\s+/g, ' ')
    expect(item9).toContain('in the order things were stored, oldest first')
    expect(item9).toContain('appears in it exactly once')
    expect(item9).toContain('`replaces`')
    expect(item9).toContain('list({ kinds: ["mark"], markTypes: ["danger-tree"] })')
    expect(item9).toContain('at most 256 characters')
    expect(item9).not.toMatch(/Danger trees that aren't safe come first/i)
    expect(doc).not.toMatch(/danger trees not safe first|danger trees that aren['’]t safe come first/i)
  })
})

describe('carried from #50’s last review', () => {
  it('the crew app never answering from the start: an import’s marks are said as unasked about, not counted out', async () => {
    const { ImportAsks } = await import('../src/lib/import-asks')
    const made = setup({ mode: 'never-answers' })
    const marks: UserFeature[] = [1, 2].map((i) => ({
      id: `brought-${i}`,
      kind: 'pin',
      name: `Made-up ${i}`,
      notes: '',
      color: '#f97316',
      coordinates: [-120.6 + i * 0.001, 50.4],
      symbol: 'hotspot',
      layerId: 'made-up-import',
      importedAt: T0 - 1000,
      createdAt: T0 - 1000,
      updatedAt: T0 - 1000,
    }))
    made.crew.setFeatures(marks, [])
    void made.crew.start()
    await vi.advanceTimersByTimeAsync(100)
    const missed = vi.fn()
    const asks = new ImportAsks(async () => made.crew, missed)
    const asking = asks.about(marks)
    await vi.advanceTimersByTimeAsync(30_000)
    await asking
    expect(made.crew.state.status).toBeNull()
    expect(missed).toHaveBeenCalledWith(2)
  })
})

describe('found in the browser run', () => {
  it('the danger trees’ run whole on one deployment, the deployment changing before the rest’s run breaks: danger trees aren’t said to be shown', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    let moved = false
    made.listAs((ask) => {
      if (!moved && ask.next && !isDangerRun(ask)) {
        moved = true
        made.standin.changeCrewKey()
        // A slow page: status() names the new deployment before this page's answer (refused: its run is over) comes.
        return new Promise((done) => setTimeout(() => done(made.realList(ask)), 6_000))
      }
      return made.realList(ask)
    })
    // What the page holds and says at the moment the run breaks (the next whole run, on the new deployment, comes later).
    let atBreak: { dangerFresh: boolean; list: unknown; words: string } | null = null
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    made.crew.subscribe(() => {
      if (made.crew.state.listBroken && !atBreak) atBreak = { dangerFresh: made.crew.state.dangerFresh, list: made.crew.state.list, words: '' }
    })
    made.crew.askList()
    await act(async () => void (await vi.advanceTimersByTimeAsync(8_000)))
    expect(moved).toBe(true)
    expect(atBreak).toMatchObject({ dangerFresh: false, list: null })
    expect(made.crew.state.listBroken).toBe(true)
    expect(text()).toContain('The crew’s list couldn’t be read whole just now, so nothing of the crew’s is shown yet.')
    expect(text()).not.toContain('danger trees are shown')
    expect(text()).not.toContain('danger trees are up to date')
  })
})
