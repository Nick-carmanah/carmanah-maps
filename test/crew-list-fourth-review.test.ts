// @vitest-environment jsdom
/**
 * PR #49's fourth review (2026-12-29), against the reviewed head (98afe96):
 *
 *  - N2, the last case: with both danger-tree switches off, a danger trees'
 *    run newer than the next whole run of the rest is kept, and the
 *    person's own trees are read from it;
 *  - small: danger trees are said up to date by that run's age: older than
 *    the list's pace, with its time (or as from before, with none), even in
 *    the last minute of a longer wait.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real
 * wrapper, or a made-up script where the point is what a script answers.
 * Fake time; everything made up.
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
type Page = { asOf: string; fromServer: boolean; crewKey: string; items: unknown[]; next?: string }

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  let n = 0
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => unknown>
  const realList = raw.list
  const asks: { at: number; ask: Record<string, unknown> }[] = []
  let script: ((ask: Record<string, unknown>) => unknown) | null = null
  raw.list = (ask?: unknown) => {
    const a = (ask ?? {}) as Record<string, unknown>
    asks.push({ at: Date.now(), ask: a })
    return script ? script(a) : realList(ask)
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
  const restStarts = () => asks.filter((a) => !isDangerRun(a.ask) && a.ask.next === undefined)
  return {
    standin: s,
    crew,
    asks,
    restStarts,
    listAs: (fn: ((ask: Record<string, unknown>) => unknown) | null) => void (script = fn),
    realList: (ask?: unknown) => realList(ask) as Promise<Page>,
  }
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

describe('N2, the last case: a danger trees’ run newer than the next whole run of the rest is kept', () => {
  it('my tree safe (a first run); danger by a crew-mate (a newer danger trees’ run, the rest broken); both switches off; the rest whole from the crew app’s kept copy, as of that first run, safe: it reads danger', async () => {
    const mine = tree('my-tree')
    const made = await started(setup({ withMarks: true, pageSize: 2 }), [mine])
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    expect((await made.crew.share(mine)).ok).toBe(true)
    const id = made.crew.state.records.find((r) => r.featureId === mine.id)!.id
    // 1. The rest's run (and the danger trees'): my tree safe. Its pages kept, to play the crew app's kept copy of then.
    made.standin.crewMateMarks(id, 'safe')
    const kept: unknown[] = []
    let keptAsOf = 0
    made.listAs(async (ask) => {
      const page = await made.realList(ask)
      if (!isDangerRun(ask)) {
        // A run's first page starts it again; its time is the first page's.
        if (ask.next === undefined) {
          kept.length = 0
          keptAsOf = Date.parse(page.asOf)
        }
        kept.push(...page.items)
      }
      return page
    })
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('safe')
    const restAsOf = keptAsOf
    const restItems = [...kept]
    made.listAs(null)
    // 2. A crew-mate marks it danger; the next ask's danger trees' run says so, whole from the server; the rest's breaks.
    made.standin.crewMateMarks(id, 'danger')
    made.standin.state.breakAtPage = 3
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('danger')
    expect(made.crew.state.ownSafe.some((o) => o.id === id)).toBe(false)
    // 3. Both danger-tree switches off; the signal goes (the crew app answers from its kept copy below).
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    // 4. The rest's run whole from the crew app's kept copy, as of step 1: safe.
    made.listAs((ask) => {
      if (isDangerRun(ask)) throw new Error('no danger trees’ run is asked with both switches off')
      return { asOf: iso(restAsOf), fromServer: false, crewKey: 'standin-key-1', items: restItems }
    })
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(false)
    // 5. The newest word held of it is the danger trees' run of step 2: danger, on its sheet and its pin.
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('danger')
    expect(made.crew.state.ownSafe.some((o) => o.id === id)).toBe(false)
    // And a run of the rest newer than it, from the server: that one stands (here, still danger).
    made.listAs(null)
    made.standin.state.breakAtPage = 0
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(false)
    expect(made.crew.conditionShownFor(made.crew.view(mine) as Shared)).toBe('danger')
  })
})

describe('small: "up to date" by the danger trees’ run’s age', () => {
  it('the rest failing four times: in the last minute of the longer wait, its danger trees’ run (minutes old) is said with its time, not up to date', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    made.standin.state.breakAtPage = 3
    await askNow(made)
    // Asked again by itself until the wait is four minutes (the fourth in a row).
    for (let i = 0; i < 60 && made.crew.state.listAgainAt! - Date.now() < 3 * LIST_EVERY_MS; i++) await vi.advanceTimersByTimeAsync(10_000)
    expect(made.crew.state.listAgainAt! - Date.now()).toBeGreaterThan(3 * LIST_EVERY_MS)
    // Into its last minute.
    await vi.advanceTimersByTimeAsync(made.crew.state.listAgainAt! - Date.now() - 30_000)
    expect(made.crew.state.listBroken).toBe(true)
    await layers(made)
    expect(text()).not.toContain('up to date')
    expect(text()).toContain('danger trees are as of')
  })

  it('a danger trees’ run with no time, whole from the server, the rest broken: up to date while it is new; in the last minute of the longer wait "from before", never up to date', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    made.standin.state.breakAtPage = 3
    made.listAs(async (ask) => (isDangerRun(ask) ? { ...(await made.realList(ask)), asOf: undefined } : made.realList(ask)))
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    await layers(made)
    expect(text()).toContain('danger trees are up to date')
    for (let i = 0; i < 60 && made.crew.state.listAgainAt! - Date.now() < 3 * LIST_EVERY_MS; i++) await vi.advanceTimersByTimeAsync(10_000)
    expect(made.crew.state.listAgainAt! - Date.now()).toBeGreaterThan(3 * LIST_EVERY_MS)
    await vi.advanceTimersByTimeAsync(made.crew.state.listAgainAt! - Date.now() - 30_000)
    await layers(made)
    expect(text()).not.toContain('up to date')
    expect(text()).toContain('so what is shown is from before')
  })
})
