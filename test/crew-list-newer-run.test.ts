// @vitest-environment jsdom
/**
 * A held run is never replaced by an older one (after #49, 2026-12-29),
 * each against main as #49 merged it (cf3559e):
 *
 *  - P1: for one deployment, a whole run takes the place of the held run of
 *    its kind only when it is newer; an older one changes nothing shown,
 *    removes nothing and settles nothing (the danger trees' run, for the
 *    person's own tree and a crew-mate's; and the rest's run);
 *  - P2: a kept-copy run with no time is never newer than a server run;
 *  - P3: the own tree's sheet gives the time of the run its word came from;
 *  - P4: a run that names no deployment never hides the other run's items;
 *  - P5: "up to date" by the run's age when drawn, and off at once when an
 *    ask's danger trees' run comes from the kept copy;
 *  - small: own trees from a cut run, and what both runs left out; a sheet
 *    during an ask in the longer wait; a wait that ended unwanted, and marks
 *    then taken; and tests that were missing.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real
 * wrapper, its answers replayed as the crew app's kept copy where the point
 * is an older run. Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()
const isDangerRun = (a: Record<string, unknown>) => Array.isArray(a.markTypes) && a.markTypes.length === 1 && a.markTypes[0] === 'danger-tree'
type Page = { asOf?: string; fromServer: boolean; crewKey?: string; items: Record<string, unknown>[]; next?: string }
/** A run as the crew app answered it: of danger trees or of the rest, its first page's time, and every page's items. */
type Answered = { danger: boolean; asOf: number; items: Record<string, unknown>[] }

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  let n = 0
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => unknown>
  const realList = raw.list
  const realStatus = raw.status
  const asks: { at: number; ask: Record<string, unknown> }[] = []
  const answered: Answered[] = []
  let script: ((ask: Record<string, unknown>) => unknown) | null = null
  raw.list = (ask?: unknown) => {
    const a = (ask ?? {}) as Record<string, unknown>
    asks.push({ at: Date.now(), ask: a })
    const answer = Promise.resolve(script ? script(a) : realList(ask)) as Promise<Page>
    return answer.then((page) => {
      if (a.next === undefined) answered.push({ danger: isDangerRun(a), asOf: Date.parse(page.asOf ?? ''), items: [...page.items] })
      else answered.at(-1)?.items.push(...page.items)
      return page
    })
  }
  let statusDelay = 0
  let statusAs: ((answer: Record<string, unknown>) => Record<string, unknown>) | null = null
  raw.status = () => {
    const answer = () => Promise.resolve(realStatus() as Record<string, unknown>).then((a) => (statusAs ? statusAs(a) : a))
    return statusDelay ? new Promise((done) => setTimeout(() => done(answer()), statusDelay)) : answer()
  }
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store: memoryShareStore(),
    kindStore: memoryKindStore(),
    changeStore: memoryChangeStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    mono: () => Date.now() - T0,
    ...opts,
  })
  const restStarts = () => asks.filter((x) => !isDangerRun(x.ask) && x.ask.next === undefined)
  /** The last whole run of a kind the crew app answered (every page of it). */
  const lastRun = (danger: boolean) => answered.filter((r) => r.danger === danger).at(-1)!
  return {
    standin: s,
    crew,
    asks,
    restStarts,
    lastRun,
    listAs: (fn: ((ask: Record<string, unknown>) => unknown) | null) => void (script = fn),
    realList: (ask?: unknown) => realList(ask) as Promise<Page>,
    slowStatus: (ms: number) => void (statusDelay = ms),
    statusAs: (fn: typeof statusAs) => void (statusAs = fn),
  }
}

/** A run answered before, given again as one page: the crew app's kept copy of then, by default. */
const again = (run: Answered, over: Partial<Page> = {}): Page => ({ asOf: iso(run.asOf), fromServer: false, crewKey: 'standin-key-1', items: run.items, ...over })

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

/** Asks that fail by themselves until the list waits longer than its pace (three in a row, or `times`). */
async function failUntilWaitOver(made: ReturnType<typeof setup>, over: number) {
  for (let i = 0; i < 80 && !(made.crew.state.listAgainAt !== null && made.crew.state.listAgainAt - Date.now() > over); i++) await vi.advanceTimersByTimeAsync(5_000)
  expect(made.crew.state.listAgainAt! - Date.now()).toBeGreaterThan(over)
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
const CREW_TREE = 'standin-mark-2'

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
async function layers(made: ReturnType<typeof setup>) {
  const { CrewLayerSection } = await import('../src/components/CrewShare')
  await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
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

/** Shares my tree; crew-mates' hotspots enough for the rest's run to have three pages (of 2). */
async function withMyTree() {
  const mine = tree('my-tree')
  const made = await started(setup({ withMarks: true, pageSize: 2 }), [mine])
  for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
  expect((await made.crew.share(mine)).ok).toBe(true)
  const id = made.crew.state.records.find((r) => r.featureId === mine.id)!.id
  return { made, mine, id }
}

/**
 * P1's three steps for a tree, both danger-tree switches on: (1) both runs
 * whole from the server, it reads safe; (2) the danger trees' run, whole from
 * the server, says danger, the rest's breaks; (3) no signal: both runs whole
 * from the crew app's kept copy of step 1, saying safe.
 */
async function threeSteps(made: ReturnType<typeof setup>, treeId: string) {
  made.standin.crewMateMarks(treeId, 'safe')
  await askNow(made)
  expect(made.crew.state.listBroken).toBe(false)
  const dangerThen = made.lastRun(true)
  const restThen = made.lastRun(false)
  made.standin.crewMateMarks(treeId, 'danger')
  made.standin.state.breakAtPage = 3
  await askNow(made)
  expect(made.crew.state.listBroken).toBe(true)
  made.listAs((ask) => (isDangerRun(ask) ? again(dangerThen) : again(restThen)))
  await askNow(made)
}

describe('P1: a whole run takes the place of the held run of its kind only when it is newer', () => {
  it('my own tree: safe (both from the server); danger (the danger trees’ run, from the server); the kept copy of the first, safe: it still reads danger, sheet and pin', async () => {
    const { made, mine, id } = await withMyTree()
    await threeSteps(made, id)
    // Answered, not a failure: nothing said broken, nothing asked again sooner.
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('danger')
    expect(made.crew.state.ownSafe.some((o) => o.id === id)).toBe(false)
    // What the screen says of the list is true of what is shown: the server's, as of then.
    expect(made.crew.state.list!.fromServer).toBe(true)
  })

  it('a crew-mate’s tree: the same three steps: still drawn as a danger tree, its entry danger', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    await threeSteps(made, CREW_TREE)
    expect(made.crew.state.list!.items.find((i) => i.id === CREW_TREE)!.condition?.state ?? 'danger').toBe('danger')
    expect(made.crew.state.drawnMarks.find((d) => d.item.id === CREW_TREE)!.shownAs).toBe('danger-tree')
  })

  it('the rest’s run: a made-up hotspot and track shared since; the kept copy of before (without them) changes nothing shown', async () => {
    const made = await started(setup({ withMarks: true }))
    await askNow(made)
    const restThen = made.lastRun(false)
    const hotspot = made.standin.addCrewMark('Crew-mate N (stand-in)', 'hotspot')
    made.standin.addCrewTrack('Crew-mate T (stand-in)')
    await askNow(made)
    const tracks = made.crew.state.list!.items.filter((i) => i.kind === 'track').length
    expect(made.crew.state.drawnMarks.some((d) => d.item.id === hotspot)).toBe(true)
    made.listAs((ask) => (isDangerRun(ask) ? again(made.lastRun(true)) : again(restThen)))
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.state.drawnMarks.some((d) => d.item.id === hotspot)).toBe(true)
    expect(made.crew.state.list!.items.filter((i) => i.kind === 'track')).toHaveLength(tracks)
    expect(made.crew.state.list!.fromServer).toBe(true)
  })
})

describe('P2: a kept-copy run with no time is never newer than a server run', () => {
  it('a hotspot shared since the first run; then the kept copy of that run with no `asOf`: the hotspot stays', async () => {
    const made = await started(setup({ withMarks: true }))
    await askNow(made)
    const restThen = made.lastRun(false)
    const dangerThen = made.lastRun(true)
    const hotspot = made.standin.addCrewMark('Crew-mate N (stand-in)', 'hotspot')
    await askNow(made)
    expect(made.crew.state.drawnMarks.some((d) => d.item.id === hotspot)).toBe(true)
    made.listAs((ask) => (isDangerRun(ask) ? again(dangerThen, { asOf: undefined }) : again(restThen, { asOf: undefined })))
    await askNow(made)
    expect(made.crew.state.drawnMarks.some((d) => d.item.id === hotspot)).toBe(true)
    expect(made.crew.state.list!.fromServer).toBe(true)
  })
})

describe('P3: the own tree’s sheet gives the time of the run its word came from', () => {
  it('the rest’s run whole, then the danger trees’ run (newer) says danger with the rest broken: "as of" the danger trees’ run', async () => {
    const { made, mine, id } = await withMyTree()
    await askNow(made)
    const restAsOf = made.lastRun(false).asOf
    made.standin.crewMateMarks(id, 'danger')
    made.standin.state.breakAtPage = 3
    await askNow(made)
    const dangerAsOf = made.lastRun(true).asOf
    expect(dangerAsOf).toBeGreaterThan(restAsOf)
    const view = made.crew.view(mine) as Shared
    expect(made.crew.conditionShownFor(view)).toBe('danger')
    expect(view.conditionAsOf).toBe(dangerAsOf)
  })
})

describe('P4: a run that names no deployment never hides the other run’s items', () => {
  it('both switches off, a newer danger trees’ run held; the rest whole with no `crewKey`: tracks and other marks stay on the map', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    await askNow(made)
    const restThen = made.lastRun(false)
    made.standin.state.breakAtPage = 3
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    const dangerAsOf = made.lastRun(true).asOf
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    // Newer than the rest's run held, older than the danger trees' run: the kept copy, naming no deployment.
    made.listAs(() => again(restThen, { asOf: iso(restThen.asOf + (dangerAsOf - restThen.asOf) / 2), crewKey: undefined }))
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.state.list!.items.some((i) => i.kind === 'track')).toBe(true)
    expect(made.crew.state.drawnMarks.some((d) => d.shownAs === 'hotspot')).toBe(true)
  })
})

describe('P5: "up to date" by the run’s age when drawn, and off at once with a kept copy', () => {
  it('a phone asleep past the pace (no timer has run): woken, the line doesn’t say up to date', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    made.standin.state.breakAtPage = 3
    await askNow(made)
    await layers(made)
    expect(text()).toContain('danger trees are up to date')
    // Asleep: the clock goes on, no timer runs.
    vi.setSystemTime(Date.now() + 5 * 60_000)
    await layers(made)
    expect(text()).not.toContain('up to date')
    expect(text()).toContain('danger trees are as of')
  })

  it('the next ask’s danger trees’ run from the kept copy: up to date taken off as it comes, while the rest’s run is still going', async () => {
    // The crew-mates' marks there before opening (no change event to ask a list of its own).
    const made = setup({ withMarks: true, pageSize: 2 })
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    await started(made)
    made.standin.state.breakAtPage = 3
    await askNow(made)
    await layers(made)
    expect(text()).toContain('danger trees are up to date')
    // The next ask: its danger trees' run at once from the kept copy (as of now); the rest's pages slow (8 s each).
    made.listAs(async (ask) => {
      if (isDangerRun(ask)) return { ...(await made.realList(ask)), fromServer: false }
      await new Promise((done) => setTimeout(done, 8_000))
      return made.realList(ask)
    })
    // Its retry, a second in: the danger trees' run in, the rest's first page not yet (an ask going: no retry waits).
    await vi.advanceTimersByTimeAsync(made.crew.state.listAgainAt! - Date.now() + 1_000)
    expect(made.crew.state.listAgainAt).toBeNull()
    expect(made.lastRun(true).asOf).toBeGreaterThan(made.lastRun(false).asOf)
    expect(made.crew.state.listBroken).toBe(true)
    await layers(made)
    expect(text()).not.toContain('up to date')
    expect(text()).toContain('saved copy')
  })
})

describe('small', () => {
  it('own trees from a cut run: both switches off, the newer danger trees’ run cut and without my tree: my tree stays (the older run’s reading); that run, no longer asked for, doesn’t count as left out (follow-ups A3)', async () => {
    const { made, id } = await withMyTree()
    await askNow(made)
    const restThen = made.lastRun(false)
    // The danger trees' run: an entry it couldn't read, and my tree not in it; the rest's broken.
    made.listAs(async (ask) => {
      const page = await made.realList(ask)
      return isDangerRun(ask) ? { ...page, items: [...page.items.filter((i) => i.id !== id), { id: 42 }] } : page
    })
    made.standin.state.breakAtPage = 3
    await askNow(made)
    const dangerAsOf = made.lastRun(true).asOf
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    // The rest's run, naming no danger trees, from the kept copy: newer than the one held, older than the danger trees' run.
    made.listAs(() => again(restThen, { asOf: iso(restThen.asOf + (dangerAsOf - restThen.asOf) / 2) }))
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.state.list!.items.some((i) => i.id === id)).toBe(true)
    expect(made.crew.state.list!.skipped).toBe(0)
  })

  it('a sheet opened while an ask is going in the longer wait: the next ask still waits that long, not the pace', async () => {
    const made = await started(setup({ withMarks: true, breakAtPage: 1 }))
    // Every run's first page slow (8 s), then refused.
    made.listAs(async (ask) => {
      await new Promise((done) => setTimeout(done, 8_000))
      return made.realList(ask)
    })
    await failUntilWaitOver(made, 3 * LIST_EVERY_MS)
    // That wait's own ask starts; a sheet opens while it is going.
    await vi.advanceTimersByTimeAsync(made.crew.state.listAgainAt! - Date.now() + 1_000)
    const going = made.asks.length
    expect(going).toBeGreaterThan(0)
    made.crew.refresh('sheet')
    await vi.advanceTimersByTimeAsync(20_000)
    expect(made.crew.state.listAgainAt! - Date.now()).toBeGreaterThan(3 * LIST_EVERY_MS)
    const after = made.asks.length
    await vi.advanceTimersByTimeAsync(2 * LIST_EVERY_MS)
    expect(made.asks.length).toBe(after)
  })

  it('layer off, status() silent, the list asked naming nothing fails, the panel closes, its wait ends unwanted; status() then says marks are taken: the list is asked', async () => {
    const made = setup({ withMarks: true, breakAtPage: 1 }, { layerOn: false })
    made.slowStatus(60_000)
    made.crew.setPanelOpen(true)
    made.crew.setFeatures([], [])
    void made.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(made.asks.length).toBeGreaterThan(0)
    expect(made.crew.state.listBroken).toBe(true)
    made.crew.setPanelOpen(false)
    for (let i = 0; i < 40 && made.crew.state.listAgainAt !== null; i++) await vi.advanceTimersByTimeAsync(10_000)
    expect(made.crew.state.listAgainAt).toBeNull()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const from = made.asks.length
    made.slowStatus(0)
    made.standin.state.breakAtPage = 0
    made.crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(made.crew.takesMarks).toBe(true)
    expect(made.asks.length).toBeGreaterThan(from)
    expect(made.crew.state.drawnMarks.length).toBeGreaterThan(0)
  })

  it('(was missing) a list held that carried no marks is asked again soon once status() says marks are taken', async () => {
    const made = setup({ withMarks: true })
    made.statusAs((a) => ({ ...a, kinds: ['track'] }))
    await started(made)
    expect(made.asks.at(-1)!.ask).toEqual({ kinds: ['track'] })
    expect(made.crew.state.drawnMarks).toHaveLength(0)
    made.statusAs(null)
    made.crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(made.asks.some((a) => Array.isArray(a.ask.kinds) && (a.ask.kinds as string[]).includes('mark'))).toBe(true)
    expect(made.crew.state.drawnMarks.length).toBeGreaterThan(0)
  })

  it('(was missing; since R2) a danger trees’ run stamped ahead, then a later server run of the rest without my tree: the later run stands (gone), whatever the times say', async () => {
    const { made, id } = await withMyTree()
    made.standin.crewMateMarks(id, 'safe')
    await askNow(made)
    // A danger trees' run as of later than any run asked after (a clock ahead), the rest's broken.
    made.standin.state.breakAtPage = 3
    made.listAs(async (ask) => {
      const page = await made.realList(ask)
      return isDangerRun(ask) ? { ...page, asOf: iso(Date.now() + 10 * 60_000) } : page
    })
    await askNow(made)
    expect((await made.crew.changeCondition(id, 'danger')).ok).toBe(true)
    // The rest's run whole from the server, without my tree, asked later.
    made.standin.state.breakAtPage = 0
    made.listAs(async (ask) => {
      if (isDangerRun(ask)) throw new Error('not had')
      const page = await made.realList(ask)
      return { ...page, items: page.items.filter((i) => i.id !== id) }
    })
    await askNow(made)
    expect(made.crew.state.list!.items.some((i) => i.id === id)).toBe(false)
    // The tree gone, its change note is settled with it (follow-ups A7): not left open.
    expect(made.crew.pendingChange(id)).toBeUndefined()
  })

  it('(was missing) "up to date" after a deployment change and after stop: no timer of before says anything', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    made.standin.state.breakAtPage = 3
    await askNow(made)
    expect(made.crew.state.dangerFresh).toBe(true)
    made.standin.state.crewKey = 'standin-key-9'
    made.crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(made.crew.state.dangerFresh).toBe(false)
    expect(made.crew.state.listBroken).toBe(false)
    // Fresh again on the new deployment, then stopped: nothing changes after.
    await askNow(made)
    made.crew.stop()
    const held = made.crew.state
    await vi.advanceTimersByTimeAsync(2 * LIST_EVERY_MS)
    expect(made.crew.state).toBe(held)
  })

  it('(was missing) in the longer wait the line says how long: "in about N minutes"', async () => {
    const made = await started(setup({ withMarks: true, breakAtPage: 1 }))
    await failUntilWaitOver(made, 3 * LIST_EVERY_MS)
    await layers(made)
    expect(text()).toMatch(/It’s asked for again in about [34] minutes\./)
  })
})
