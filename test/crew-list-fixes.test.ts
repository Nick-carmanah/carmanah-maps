// @vitest-environment jsdom
/**
 * PR #49's review (2026-12-29), each point against the reviewed head
 * (d7d9bc9): this file uses only what was there then, so each test fails
 * there on its own point.
 *
 *  - L1: a run of pages has hard stops (an empty page that says there is
 *    more, a `next` already handed back, too many pages, too long), and the
 *    page gives way between pages;
 *  - L2: a `next` the page can't read breaks the page, never ends the run;
 *  - L3: "not in a whole list" proves something only about what the run
 *    asked for;
 *  - L4: with nothing switched off no types are named, and a type the page
 *    doesn't know still draws;
 *  - L5: a broken run is asked again at the pace, and says so as it is;
 *  - L6: a run holds still (the stand-in, as §16.9 proposes), and an id
 *    twice in one run reads danger over safe;
 *  - and the small ones: sooner asks bounded, a switch's row kept while it
 *    is asked for, pages checked against the deployment status() names.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real wrapper,
 * or a made-up script where a script misbehaving is the point. Fake time;
 * everything made up.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { MARK_TYPES } from '../src/lib/crew/mark-item'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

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
  /** Every list() ask, in order. */
  const asks: Record<string, unknown>[] = []
  let script: ((ask: Record<string, unknown>) => unknown) | null = null
  let scriptDanger = false
  raw.list = (ask?: unknown) => {
    const a = (ask ?? {}) as Record<string, unknown>
    asks.push(a)
    // The danger trees' own run (§16.9 item 9) goes to the stand-in unless the made-up script is meant for it too.
    if (script && (scriptDanger || !isDangerRun(a))) return script(a)
    return realList(ask)
  }
  /** From now on list() answers as this made-up script does (null: the stand-in again); the danger trees' own run too with `dangerToo`. */
  const listAs = (fn: ((ask: Record<string, unknown>) => unknown) | null, dangerToo = false) => {
    script = fn
    scriptDanger = dangerToo
  }
  return { standin: s, crew, asks, listAs, realList: (ask?: unknown) => realList(ask) }
}

async function started(made: ReturnType<typeof setup>) {
  made.crew.setFeatures([], [])
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(100)
  return made
}

/** A made-up crew-mate's hotspot entry, whole. */
const mark = (id: string, type = 'hotspot', key = 'k1') => ({
  id,
  kind: 'mark',
  type,
  geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.6, 50.4] }, properties: { kind: 'mark', type, markedAt: iso(T0 - 60_000), v: 1 } },
  by: { label: 'Crew-mate Z (made up)', key: 'made-up-z', me: false },
  sharedAt: iso(T0 - 60_000),
  madeAt: iso(T0 - 60_000),
  state: 'sent',
  ...(key ? {} : {}),
})
/** The danger trees' own run of an ask: `markTypes: ["danger-tree"]`. */
const isDangerRun = (a: Record<string, unknown>) => Array.isArray(a.markTypes) && a.markTypes.length === 1 && a.markTypes[0] === 'danger-tree'

const page = (crewKey: string, items: unknown[], next?: unknown) => ({
  asOf: iso(Date.now()),
  fromServer: true,
  crewKey,
  items,
  ...(next !== undefined ? { next } : {}),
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

/** An ask now, at a pace that allows it: how many list() calls its run of the rest made (the danger trees' own run not counted). */
async function aRun(made: ReturnType<typeof setup>, ms = LIST_EVERY_MS) {
  const from = made.asks.length
  made.crew.askList()
  await vi.advanceTimersByTimeAsync(ms)
  return made.asks.slice(from).filter((a) => !isDangerRun(a)).length
}

describe('L1: a run of pages has hard stops, and the page gives way between pages', () => {
  it('an empty page that carries `next`: broken after that one call; the list before stands', async () => {
    const made = await started(setup({ withMarks: true }))
    const before = made.crew.state.list!.items.length
    let calls = 0
    made.listAs(() => (++calls > 100 ? page('standin-key-1', []) : page('standin-key-1', [], `more-${calls}`)))
    expect(await aRun(made)).toBe(1)
    expect(made.crew.state.listBroken).toBe(true)
    expect(made.crew.state.list!.items).toHaveLength(before)
  })

  it('a `next` already handed back in this run: broken on the page that repeats it', async () => {
    const made = await started(setup({ withMarks: true }))
    let calls = 0
    made.listAs(() => (++calls > 100 ? page('standin-key-1', [mark(`z-${calls}`)]) : page('standin-key-1', [mark(`z-${calls}`)], 'same')))
    expect(await aRun(made)).toBe(2)
    expect(made.crew.state.listBroken).toBe(true)
  })

  it('one entry a page, for ever: broken after 60 pages (20,000 entries at about 500 a page, with room)', async () => {
    const made = await started(setup({ withMarks: true }))
    let calls = 0
    made.listAs(() => (++calls > 100 ? page('standin-key-1', [mark(`z-${calls}`)]) : page('standin-key-1', [mark(`z-${calls}`)], `p${calls}`)))
    expect(await aRun(made)).toBe(60)
    expect(made.crew.state.listBroken).toBe(true)
  })

  it('a slow script: a run longer than three minutes is broken', async () => {
    const made = await started(setup({ withMarks: true }))
    let calls = 0
    made.listAs(() => {
      calls++
      const answer = calls > 100 ? page('standin-key-1', [mark(`z-${calls}`)]) : page('standin-key-1', [mark(`z-${calls}`)], `p${calls}`)
      return new Promise((done) => setTimeout(() => done(answer), 9_000))
    })
    // 9 s a page: past 180 s after the 20th page (the page's turn between pages adds a little), then, broken, asked again at its pace (L5).
    let atBreak = -1
    made.crew.subscribe(() => {
      if (made.crew.state.listBroken && atBreak < 0) atBreak = calls
    })
    calls = 0
    await aRun(made, LIST_EVERY_MS + 220_000)
    expect(atBreak).toBe(20)
  })

  it('a script answering from memory: the page gets its turn between pages, not only once the run is done', async () => {
    const made = await started(setup({ withMarks: true }))
    let calls = 0
    made.listAs(() => (++calls < 30 ? page('standin-key-1', [mark(`z-${calls}`)], `p${calls}`) : page('standin-key-1', [mark(`z-${calls}`)])))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    calls = 0
    let atTimer = -1
    made.crew.askList()
    setTimeout(() => (atTimer = calls), 0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls).toBe(30)
    expect(atTimer).toBeGreaterThanOrEqual(0)
    expect(atTimer).toBeLessThan(5)
  })
})

describe('L2: a `next` the page can’t read breaks the page', () => {
  it('a `next` over 1,024 characters, or not a text: broken; nothing of the list before is taken off', async () => {
    for (const bad of ['x'.repeat(1025), 42, {}]) {
      const made = await started(setup({ withMarks: true }))
      const before = made.crew.state.list!.items.map((i) => i.id)
      made.listAs(() => page('standin-key-1', [mark('only-one')], bad))
      await aRun(made)
      expect(made.crew.state.listBroken).toBe(true)
      expect(made.crew.state.list!.items.map((i) => i.id)).toEqual(before)
    }
  })

  it('a `next` of 1,024 characters is read, and the run goes on to the next page', async () => {
    const made = await started(setup({ withMarks: true }))
    const long = 'n'.repeat(1024)
    made.listAs((ask) => (ask.next === long ? page('standin-key-1', [mark('two')]) : page('standin-key-1', [mark('one')], long)))
    expect(await aRun(made)).toBe(2)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.state.list!.items.map((i) => i.id)).toEqual(['one', 'two'])
  })
})

describe('L3: not in a whole list proves something only about what that run asked for', () => {
  it('a change to a crew-mate’s tree not answered; danger trees switched off; a whole list without them: the note stands, and switched on again the tree reads as changed, not confirmed', async () => {
    const made = await started(setup({ withMarks: true }))
    const tree = made.standin.addCrewMark('Crew-mate T (stand-in)', 'danger-tree')
    made.standin.crewMateMarks(tree, 'safe')
    await aRun(made)
    expect(made.crew.conditionShown(made.crew.state.list!.items.find((i) => i.id === tree)!)).toBe('safe')
    // I mark it danger; the crew app never answers.
    made.standin.setMode('never-answers')
    void made.crew.changeCondition(tree, 'danger')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(made.crew.pendingChange(tree)).toBeTruthy()
    made.standin.setMode('signal')
    const offFrom = made.asks.length
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    const asked = made.asks.at(-1)!
    expect(asked.markTypes).not.toContain('danger-tree')
    // No danger trees' run with both their switches off, and the rest's run didn't name them.
    expect(made.asks.length).toBeGreaterThan(offFrom)
    expect(made.asks.slice(offFrom).some(isDangerRun)).toBe(false)
    expect(made.crew.state.drawnMarks.some((d) => d.item.id === tree)).toBe(false)
    expect(made.crew.pendingChange(tree)).toBeTruthy()
    made.crew.setMarksShown('danger-tree', true)
    made.crew.setMarksShown('safe-tree', true)
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    const item = made.crew.state.list!.items.find((i) => i.id === tree)!
    expect(item.condition?.state).toBe('safe')
    expect(made.crew.pendingChange(tree)).toBeTruthy()
    expect(made.crew.conditionShown(item)).toBe('danger')
  })
})

describe('L4: the mark types named', () => {
  it('a script that takes marks and lists no types: with nothing switched off no types are named, and crew-mates’ marks come and draw', async () => {
    const made = await started(setup({ withMarks: true, markTypes: undefined as unknown as string[] }))
    await aRun(made)
    expect(made.asks.at(-1)!.markTypes).toBeUndefined()
    expect(made.crew.state.drawnMarks.length).toBeGreaterThan(0)
  })

  it('a crew-mate’s mark of a type this page doesn’t know still draws (as a plain pin)', async () => {
    const made = await started(setup({ withMarks: true }))
    made.listAs((ask) => {
      const answer = made.realList(ask) as Promise<{ items: unknown[] }>
      return Promise.resolve(answer).then((a) =>
        // The made-up script lists such a mark only when no types are named, or when it is named.
        !Array.isArray(ask.markTypes) || (ask.markTypes as string[]).includes('made-up-type')
          ? { ...a, items: [...a.items, mark('unknown-1', 'made-up-type')] }
          : a,
      )
    })
    await aRun(made)
    const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === 'unknown-1')
    expect(drawn).toBeTruthy()
    expect(drawn!.item.symbol).toBe('')
  })

  it('some switched off: the rest named; every type off: an empty list named, and the person’s own still come', async () => {
    const made = await started(setup({ withMarks: true }))
    // A mark of the person's own, shared.
    const mine = {
      id: 'own-h1',
      kind: 'pin' as const,
      name: 'Made-up own',
      notes: '',
      color: '#f97316',
      coordinates: [-120.62, 50.42],
      symbol: 'hotspot',
      layerId: 'own',
      createdAt: T0 - 1000,
      updatedAt: T0 - 1000,
    }
    made.crew.setFeatures([mine], [])
    expect((await made.crew.share(mine)).ok).toBe(true)
    made.crew.setMarksShown('hotspot', false)
    await aRun(made)
    expect(made.asks.at(-1)!.markTypes).toContain('danger-tree')
    expect(made.asks.at(-1)!.markTypes).not.toContain('hotspot')
    for (const t of [...MARK_TYPES, 'safe-tree', '']) made.crew.setMarksShown(t, false)
    await aRun(made)
    expect(made.asks.at(-1)!.markTypes).toEqual([])
    // Whatever is named, the person's own come.
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.state.list!.items.some((i) => i.by.me && i.kind === 'mark')).toBe(true)
  })
})

describe('L5: a broken run is asked again at the pace, with nobody touching the screen', () => {
  it('first ask after opening: the danger trees’ run whole, page 2 of the rest not had; only danger trees shown, said so; another ask comes by itself and is whole', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const made = await started(setup({ withMarks: true, pageSize: 2, breakAtPage: 2 }))
    expect(made.crew.state.listBroken).toBe(true)
    expect(made.crew.state.mainHeld).toBe(false)
    expect(made.crew.state.list!.items.every((i) => i.symbol === 'danger-tree' || i.by.me)).toBe(true)
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    expect(text()).toContain('The crew’s list couldn’t be read whole just now: danger trees are up to date, the rest of the crew’s isn’t shown yet. It’s asked for again.')
    expect(text()).not.toContain('No crew-mate has shared a track')
    const from = made.asks.length
    made.standin.state.breakAtPage = 0
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 1_000)
    expect(made.asks.length).toBeGreaterThan(from)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.state.list!.skipped).toBe(0)
  })

  it('a broken run, then the deployment changes: what was said of the old one goes', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2, breakAtPage: 2 }))
    expect(made.crew.state.listBroken).toBe(true)
    made.standin.state.breakAtPage = 0
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.state.listBroken).toBe(false)
  })
})

describe('L6: a run holds still, and an id twice reads danger over safe', () => {
  it('a crew-mate marks a tree danger between page 1 and page 2: the tree is in the run, as danger', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    const tree = made.standin.addCrewMark('Crew-mate T (stand-in)', 'danger-tree')
    made.standin.crewMateMarks(tree, 'safe')
    let n = 0
    made.listAs((ask) => {
      const answer = made.realList(ask)
      if (++n === 1) made.standin.crewMateMarks(tree, 'danger', 'Crew-mate C (stand-in)')
      return answer
    })
    // The run of the rest came whole, over several pages.
    expect(await aRun(made)).toBeGreaterThan(1)
    expect(made.crew.state.listBroken).toBe(false)
    const item = made.crew.state.list!.items.find((i) => i.id === tree)
    expect(item).toBeTruthy()
    expect(item!.condition?.state).toBe('danger')
  })

  it('an item removed between pages: no other item is missing from the run', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate R${i} (stand-in)`, 'hotspot')
    await aRun(made)
    const all = made.crew.state.list!.items.map((i) => i.id)
    let n = 0
    let gone = ''
    made.listAs((ask) => {
      const answer = made.realList(ask) as Promise<{ items: { id: string }[] }>
      if (++n === 1)
        void Promise.resolve(answer).then((a) => {
          gone = a.items[0].id
          made.standin.state.items = made.standin.state.items.filter((i) => i.id !== gone)
        })
      return answer
    })
    await aRun(made)
    const now = made.crew.state.list!.items.map((i) => i.id)
    for (const id of all.filter((id) => id !== gone)) expect(now).toContain(id)
  })

  it('the same id twice in one run, safe then danger: it reads danger', async () => {
    const made = await started(setup({ withMarks: true }))
    const tree = (state: 'danger' | 'safe') => ({
      ...mark('tree-1', 'danger-tree'),
      condition: state,
      changes: [{ state, by: { label: 'Crew-mate Z (made up)' }, madeAt: iso(T0 - 1000), storedAt: iso(T0 - 1000) }],
      canChange: true,
    })
    // Each page alone reads as it says.
    made.listAs((ask) => (ask.next ? page('standin-key-1', [tree('danger')]) : page('standin-key-1', [tree('safe')], 'p2')))
    await aRun(made)
    expect(made.asks.at(-2)!.next).toBeUndefined()
    expect(made.asks.at(-1)!.next).toBe('p2')
    const items = made.crew.state.list!.items.filter((i) => i.id === 'tree-1')
    expect(items).toHaveLength(1)
    expect(items[0].condition?.state).toBe('danger')
  })
})

describe('the small ones', () => {
  it('switching types on twelve times in a minute: at most one sooner run, never twelve', async () => {
    const made = await started(setup({ withMarks: true }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const from = made.asks.length
    for (let i = 0; i < 12; i++) {
      made.crew.setMarksShown('hotspot', false)
      made.crew.setMarksShown('hotspot', true)
      await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    }
    // Asks counted by the run of the rest (each ask also has the danger trees' own run).
    expect(made.asks.slice(from).filter((a) => !isDangerRun(a)).length).toBeLessThanOrEqual(2)
  })

  it('a type switched on keeps its row while it is asked for', async () => {
    const made = await started(setup({ withMarks: true }))
    made.crew.setMarksShown('hotspot', false)
    await aRun(made)
    expect(made.crew.crewMarkTypes().has('hotspot')).toBe(true)
    made.crew.setMarksShown('hotspot', true)
    expect(made.crew.crewMarkTypes().has('hotspot')).toBe(true)
  })

  it('pages of a deployment status() no longer names: the run stops at the next page, not after reading them all', async () => {
    const made = await started(setup({ withMarks: true }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    let n = 0
    made.listAs(() => {
      n++
      if (n === 1) {
        // The crew app names another deployment while this run is under way.
        made.standin.changeCrewKey()
        made.crew.refresh('change')
      }
      // Ten pages of the old deployment, 2 s each.
      const answer = n < 10 ? page('standin-key-1', [mark(`old-${n}`)], `p${n}`) : page('standin-key-1', [mark(`old-${n}`)])
      return new Promise((done) => setTimeout(() => done(answer), 2_000))
    })
    let atBreak = -1
    made.crew.subscribe(() => {
      if (made.crew.state.listBroken && atBreak < 0) atBreak = n
    })
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(n).toBeGreaterThan(0)
    // Stopped once status() named the new deployment (it answers within 5 s), not after all ten.
    expect(atBreak).toBeGreaterThan(0)
    expect(atBreak).toBeLessThan(5)
    // Nothing of those old pages is held.
    expect((made.crew.state.list?.items ?? []).some((i) => i.id.startsWith('old-'))).toBe(false)
  })
})
