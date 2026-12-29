// @vitest-environment jsdom
/**
 * PR #53's review (2026-12-29), against its reviewed head (1538b15):
 *
 *  - R1: a kept copy is refused only when older and the held run of its
 *    kind named everything it names: a type switched on with no signal is
 *    drawn from the kept copy; whichever run is shown, no danger tree reads
 *    with an older word than the newest the page was given; a row says
 *    "asking the crew app for them" only while an ask is going or due;
 *  - R2: a whole run from the server asked later always takes the held
 *    run's place, whatever the times say (a run stamped ahead);
 *  - small: a run asked before a deployment change, answering after it
 *    with no deployment named, is let go.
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
type Answered = { danger: boolean; asOf: number; items: Record<string, unknown>[] }

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  let n = 0
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => unknown>
  const realList = raw.list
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
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store: memoryShareStore(),
    kindStore: memoryKindStore(),
    changeStore: memoryChangeStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    mono: () => Date.now() - T0,
    ...opts,
  })
  return {
    standin: s,
    crew,
    asks,
    lastRun: (danger: boolean) => answered.filter((r) => r.danger === danger).at(-1)!,
    listAs: (fn: ((ask: Record<string, unknown>) => unknown) | null) => void (script = fn),
    realList: (ask?: unknown) => realList(ask) as Promise<Page>,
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

async function askNow(made: ReturnType<typeof setup>) {
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
  made.crew.askList()
  await vi.advanceTimersByTimeAsync(5_000)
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
const hotspotsDrawn = (made: ReturnType<typeof setup>) => made.crew.state.drawnMarks.filter((d) => d.shownAs === 'hotspot').length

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

describe('R1 (a): a type switched on with no signal is drawn from the kept copy, though older', () => {
  it('Hotspots off; a whole server run held; no signal; Hotspots on: the kept copy (older, naming hotspots) is taken, they draw, and the screen says it is the copy on this phone', async () => {
    const made = await started(setup({ withMarks: true }))
    made.crew.setMarksShown('hotspot', false)
    await askNow(made)
    const held = made.asks.filter((a) => !isDangerRun(a.ask) && a.ask.next === undefined).at(-1)!.ask
    expect(held.markTypes).not.toContain('hotspot')
    expect(made.crew.state.list!.fromServer).toBe(true)
    made.standin.setMode('no-signal')
    made.crew.setMarksShown('hotspot', true)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(hotspotsDrawn(made)).toBeGreaterThan(0)
    expect(made.crew.state.list!.fromServer).toBe(false)
    await layers(made)
    expect(text()).toContain('The crew app’s copy on this phone, as of')
    expect(text()).not.toContain('asking the crew app for them')
  })
})

describe('R1 (b): whichever run is shown, no danger tree reads with an older word than the newest given', () => {
  it('both danger switches off, the rest’s run held (newer) says my tree is danger; no signal, Hotspots on, the older kept copy says safe: my tree reads danger, and the hotspots draw', async () => {
    const mine = tree('my-tree')
    const made = await started(setup({ withMarks: true }), [mine])
    expect((await made.crew.share(mine)).ok).toBe(true)
    const id = made.crew.state.records.find((r) => r.featureId === mine.id)!.id
    made.standin.crewMateMarks(id, 'safe')
    await askNow(made)
    const restThen = made.lastRun(false)
    for (const t of ['danger-tree', 'safe-tree', 'hotspot']) made.crew.setMarksShown(t, false)
    made.standin.crewMateMarks(id, 'danger')
    await askNow(made)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('danger')
    // No signal: the kept copy of the first ask (named every type; my tree safe). Hotspots on.
    made.listAs(() => again(restThen))
    made.crew.setMarksShown('hotspot', true)
    await askNow(made)
    expect(made.crew.state.list!.fromServer).toBe(false)
    expect(hotspotsDrawn(made)).toBeGreaterThan(0)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('danger')
    expect(made.crew.state.ownSafe.some((o) => o.id === id)).toBe(false)
  })

  it('a crew-mate’s tree danger in a server danger trees’ run; both switches off, a newer run of the rest; no signal, switches on, the kept copy’s danger trees’ run (older) says safe: it reads danger', async () => {
    const made = setup({ withMarks: true, pageSize: 2 })
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    await started(made)
    made.standin.crewMateMarks(CREW_TREE, 'safe')
    await askNow(made)
    const dangerThen = made.lastRun(true)
    const restThen = made.lastRun(false)
    made.standin.crewMateMarks(CREW_TREE, 'danger')
    made.standin.state.breakAtPage = 3
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    made.standin.state.breakAtPage = 0
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(false)
    // No signal: both runs the kept copy of the first ask (the tree safe). The switches back on.
    made.listAs((ask) => (isDangerRun(ask) ? again(dangerThen) : again(restThen)))
    made.crew.setMarksShown('danger-tree', true)
    made.crew.setMarksShown('safe-tree', true)
    await askNow(made)
    expect(made.crew.state.list!.items.find((i) => i.id === CREW_TREE)!.condition?.state ?? 'danger').toBe('danger')
    expect(made.crew.state.drawnMarks.find((d) => d.item.id === CREW_TREE)!.shownAs).toBe('danger-tree')
  })
})

describe('R1 (c): "asking the crew app for them" only while an ask is going or due', () => {
  it('Hotspots off, a server run held; no signal; Hotspots on: whenever the row says it is asking, a list is asked within a minute', async () => {
    const made = await started(setup({ withMarks: true }))
    made.crew.setMarksShown('hotspot', false)
    await askNow(made)
    made.standin.setMode('no-signal')
    made.crew.setMarksShown('hotspot', true)
    for (let t = 0; t < 180_000; t += 5_000) {
      await layers(made)
      if (text().includes('asking the crew app for them')) {
        const from = made.asks.length
        await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
        expect(made.asks.length).toBeGreaterThan(from)
      } else await vi.advanceTimersByTimeAsync(5_000)
    }
  })
})

describe('R1 (c), with a row that no ask can name (follow-ups A6, A7)', () => {
  it('the plain pin’s switch (newer types) on while another is off, a script naming no newer type: no ask can name it, nothing is due, so the row never says it is asking; it says none is known yet', async () => {
    const made = await started(setup({ withMarks: true }))
    made.crew.setMarksShown('hotspot', false)
    made.crew.setMarksShown('', false)
    made.crew.setMarksShown('', true)
    await askNow(made)
    // The panel opened (it asks the list too): once that ask is answered, nothing is due.
    await layers(made)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 10_000)
    expect(made.crew.listDue()).toBe(false)
    const from = made.asks.length
    await layers(made)
    const row = [...host.querySelectorAll('label')].map((l) => (l.textContent ?? '').trim()).find((t) => t.startsWith('Crew: Newer kind of mark'))!
    expect(row).toContain('none known yet')
    expect(row).not.toContain('asking the crew app for them')
    expect(row).not.toContain('shown on your map')
    // And nothing was due: no list asked in the next two minutes.
    await vi.advanceTimersByTimeAsync(2 * LIST_EVERY_MS)
    expect(made.asks.length).toBe(from)
  })
})

describe('R2: a whole run from the server asked later always takes the held run’s place', () => {
  it('the held runs stamped two hours ahead say my tree is safe; the clock put right, a crew-mate marks it danger: the first later server run reads danger (its `asOf` lower than the one held)', async () => {
    const mine = tree('my-tree')
    const made = await started(setup({ withMarks: true }), [mine])
    expect((await made.crew.share(mine)).ok).toBe(true)
    const id = made.crew.state.records.find((r) => r.featureId === mine.id)!.id
    made.standin.crewMateMarks(id, 'safe')
    made.listAs(async (ask) => ({ ...(await made.realList(ask)), asOf: iso(Date.now() + 2 * 3_600_000) }))
    await askNow(made)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('safe')
    const aheadAsOf = made.crew.state.list!.asOf!
    made.listAs(null)
    made.standin.crewMateMarks(id, 'danger')
    await askNow(made)
    expect(made.crew.state.list!.asOf!).toBeLessThan(aheadAsOf)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('danger')
    expect(made.crew.state.ownSafe.some((o) => o.id === id)).toBe(false)
  })
})

describe('small: a run asked before a deployment change, answering after it with no deployment named', () => {
  it('is let go: nothing of it is mixed with the new deployment’s list', async () => {
    const made = await started(setup({ withMarks: true }))
    const old = { id: 'old-mark', kind: 'mark', type: 'hotspot', by: { label: 'Crew-mate O (made up)', key: 'made-up-o', me: false }, sharedAt: iso(T0), madeAt: iso(T0), state: 'sent', geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.61, 50.41] }, properties: { kind: 'mark', type: 'hotspot', markedAt: iso(T0), v: 1 } } }
    let once = true
    made.listAs(async (ask) => {
      if (isDangerRun(ask) || !once) return made.realList(ask)
      once = false
      // The rest's run of before: slow, naming no deployment.
      await new Promise((done) => setTimeout(done, 8_000))
      const page = await made.realList(ask)
      return { ...page, crewKey: undefined, items: [...page.items, old] }
    })
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(2_000)
    // The deployment changes while that run is going.
    made.standin.changeCrewKey()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(made.crew.state.list?.items.some((i) => i.id === 'old-mark') ?? false).toBe(false)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(made.crew.state.list?.items.some((i) => i.id === 'old-mark') ?? false).toBe(false)
    expect(made.crew.state.list?.crewKey).toBe('standin-key-2')
  })
})
