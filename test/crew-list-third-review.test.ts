// @vitest-environment jsdom
/**
 * PR #49's third review (2026-12-29), N1 to N3 and the smalls, each against
 * the reviewed head (370e5bb):
 *
 *  - N1: the person's ↻ (the real button) asks the list at the pace,
 *    whatever wait stands after asks that failed; the panel opened again
 *    asks it when it had stopped being wanted while it waited; the wait
 *    goes when the deployment changes;
 *  - N2: with both danger-tree switches off, the person's own trees are
 *    read from the run that carried them, never from the danger trees' run
 *    of before;
 *  - N3: a first status() slower than the first list: once it says marks
 *    are taken, what is held is drawn at once;
 *  - small: the plain pin's switch on with nothing to name for it asks for
 *    all, not none; "up to date" not said in a longer wait (since the
 *    fourth review, by the danger trees' run's age).
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real
 * wrapper. Fake time; everything made up.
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
import { CrewSession, LIST_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')
const isDangerRun = (a: Record<string, unknown>) => Array.isArray(a.markTypes) && a.markTypes.length === 1 && a.markTypes[0] === 'danger-tree'

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  let n = 0
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => unknown>
  const realList = raw.list
  const realStatus = raw.status
  /** Every list() ask, with when it was asked. */
  const asks: { at: number; ask: Record<string, unknown> }[] = []
  raw.list = (ask?: unknown) => {
    asks.push({ at: Date.now(), ask: (ask ?? {}) as Record<string, unknown> })
    return realList(ask)
  }
  /** status() answers held back this long (0: as the stand-in does). */
  let statusDelay = 0
  raw.status = () => (statusDelay ? new Promise((done) => setTimeout(() => done(realStatus()), statusDelay)) : realStatus())
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store: memoryShareStore(),
    kindStore: memoryKindStore(),
    changeStore: memoryChangeStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    mono: () => Date.now() - T0,
    ...opts,
  })
  /** The asks' starts: each ask's first page of the rest (no `next`, not the danger trees' own run). */
  const restStarts = () => asks.filter((a) => !isDangerRun(a.ask) && a.ask.next === undefined)
  return { standin: s, crew, asks, restStarts, slowStatus: (ms: number) => void (statusDelay = ms) }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = []) {
  made.crew.setFeatures(features, [])
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(5_000)
  return made
}

/** An ask now (after the list's pace), and its outcome a few seconds later, before any retry is due. */
async function askNow(made: ReturnType<typeof setup>) {
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
  made.crew.askList()
  await vi.advanceTimersByTimeAsync(5_000)
}

/** Asks that fail by themselves until the list waits longer than its pace (three in a row). */
async function failThrice(made: ReturnType<typeof setup>) {
  const from = made.restStarts().length
  for (let i = 0; i < 40 && made.restStarts().length < from + 3; i++) await vi.advanceTimersByTimeAsync(10_000)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(made.restStarts().length).toBeGreaterThanOrEqual(from + 3)
  expect(made.crew.state.listAgainAt! - Date.now()).toBeGreaterThan(LIST_EVERY_MS)
}

const tree = (id: string): UserFeature => ({
  id,
  kind: 'pin',
  name: 'Made-up tree',
  notes: '',
  color: '#b45309',
  coordinates: [-120.62, 50.42],
  symbol: 'danger-tree',
  layerId: 'own',
  createdAt: T0 - 1000,
  updatedAt: T0 - 1000,
})
type Shared = Extract<ReturnType<CrewSession['view']>, { kind: 'shared' }>

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
async function layers(made: ReturnType<typeof setup>) {
  const { CrewLayerSection } = await import('../src/components/CrewShare')
  await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
}
const tapAgain = async () => {
  const button = host.querySelector<HTMLButtonElement>('button[aria-label="Ask the crew app again"]')
  expect(button).toBeTruthy()
  await act(async () => button!.click())
}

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

describe('N1: the person’s ↻ asks the list whatever wait stands', () => {
  it('three asks failed, the wait longer than the pace; put right, a tap on "Ask the crew app again" asks it at the pace (within a minute of the last ask), before that wait ends, and it comes whole', async () => {
    const made = await started(setup({ withMarks: true, breakAtPage: 1 }))
    await layers(made)
    await failThrice(made)
    made.standin.state.breakAtPage = 0
    const waitEnds = made.crew.state.listAgainAt!
    const lastAsk = made.asks.at(-1)!.at
    const from = made.asks.length
    await tapAgain()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.asks.length).toBeGreaterThan(from)
    expect(made.asks[from].at).toBeLessThan(waitEnds)
    expect(made.asks[from].at).toBeLessThanOrEqual(lastAsk + LIST_EVERY_MS + 1_000)
    expect(made.crew.state.listBroken).toBe(false)
    await layers(made)
    expect(text()).not.toContain('couldn’t be read whole')
  })

  it('a script of tracks only, the layer off, nothing shared: three asks fail with the panel open; it closes, its wait ends unwanted; opened again, the list is asked', async () => {
    const made = setup({ tracksOnly: true, breakAtPage: 1 }, { layerOn: false })
    made.crew.setPanelOpen(true)
    await started(made)
    await failThrice(made)
    made.crew.setPanelOpen(false)
    await vi.advanceTimersByTimeAsync(11 * 60_000)
    made.standin.state.breakAtPage = 0
    const from = made.asks.length
    made.crew.setPanelOpen(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(made.asks.length).toBeGreaterThan(from)
    expect(made.crew.state.listBroken).toBe(false)
  })

  it('three asks failed; the deployment changes (no change event; the page coming back asks status(), which names another): its asks that fail are asked again at the pace, the wait of before gone', async () => {
    const made = await started(setup({ withMarks: true, breakAtPage: 1 }))
    await failThrice(made)
    made.standin.state.crewKey = 'standin-key-9'
    const from = made.restStarts().length
    made.crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(2 * LIST_EVERY_MS + 15_000)
    const after = made.restStarts().slice(from).map((a) => a.at)
    expect(after.length).toBeGreaterThanOrEqual(2)
    expect(after[1] - after[0]).toBeLessThanOrEqual(LIST_EVERY_MS + 5_000)
  })
})

describe('N2: with both danger-tree switches off, the person’s own trees from the run that carried them', () => {
  it('(a) my tree listed safe; both switches off; a crew-mate marks it danger: the rest’s run says danger, and so do its sheet and pin', async () => {
    const mine = tree('my-tree')
    const made = await started(setup({ withMarks: true }), [mine])
    expect((await made.crew.share(mine)).ok).toBe(true)
    const id = made.crew.state.records.find((r) => r.featureId === mine.id)!.id
    made.standin.crewMateMarks(id, 'safe')
    await askNow(made)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('safe')
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    made.standin.crewMateMarks(id, 'danger')
    await askNow(made)
    const last = made.asks.filter((a) => a.ask.next === undefined).at(-1)!.ask
    expect(isDangerRun(last)).toBe(false)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('danger')
    expect(made.crew.state.ownSafe.some((o) => o.id === id)).toBe(false)
  })

  it('(b) both switches off, a new danger tree shared: once it has gone, the list has it and its sheet says Shared, not Not confirmed', async () => {
    const mine = tree('my-new-tree')
    const made = await started(setup({ withMarks: true }), [])
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    made.crew.setFeatures([mine], [])
    expect((await made.crew.share(mine)).ok).toBe(true)
    const id = made.crew.state.records.find((r) => r.featureId === mine.id)!.id
    await askNow(made)
    await askNow(made)
    expect(made.crew.state.list!.items.some((i) => i.id === id)).toBe(true)
    const view = made.crew.view(mine) as Shared
    expect(view.state).toBe('sent')
  })
})

describe('N3: a first status() slower than the first list', () => {
  it('status() answering after 4 s: the list (asked at 3 s, naming nothing) is drawn as soon as status() says marks are taken, danger trees first', async () => {
    const made = setup({ withMarks: true })
    made.slowStatus(4_000)
    made.crew.setFeatures([], [])
    void made.crew.start()
    await vi.advanceTimersByTimeAsync(3_500)
    expect(made.asks.length).toBeGreaterThan(0)
    expect(made.crew.state.list?.items.some((i) => i.kind === 'mark')).toBe(true)
    expect(made.crew.state.drawnMarks).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(made.crew.takesMarks).toBe(true)
    const drawn = made.crew.state.drawnMarks
    expect(drawn.length).toBeGreaterThan(0)
    expect(drawn[0].shownAs).toBe('danger-tree')
  })
})

describe('small', () => {
  it('the plain pin’s switch on, every known type off, a script naming only types this page knows: all asked for (no `markTypes`), those off hidden', async () => {
    const made = await started(setup({ withMarks: true }))
    for (const t of [...MARK_TYPES, 'safe-tree']) made.crew.setMarksShown(t, false)
    await askNow(made)
    const rest = made.restStarts().at(-1)!.ask
    expect(rest.markTypes).toBeUndefined()
    expect(rest.kinds).toEqual(['track', 'mark'])
    expect(made.crew.state.drawnMarks).toHaveLength(0)
  })

  it('danger trees whole, the rest failing three times: in the longer wait, once that run is older than the pace, danger trees are said as of that run, not up to date', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    made.standin.state.breakAtPage = 3
    await askNow(made)
    await layers(made)
    expect(text()).toContain('danger trees are up to date')
    await failThrice(made)
    expect(made.crew.state.dangerFresh).toBe(true)
    // (The fourth review: by the run's age, not by when the next ask is due.)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.listAgainAt! - Date.now()).toBeGreaterThan(0)
    expect(made.crew.state.dangerFresh).toBe(false)
    await layers(made)
    expect(text()).not.toContain('up to date')
    expect(text()).toContain('danger trees are as of')
    expect(text()).toContain('It’s asked for again')
  })
})
