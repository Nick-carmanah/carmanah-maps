// @vitest-environment jsdom
/**
 * PR #49's second review (2026-12-29), M1 to M5, each against the reviewed
 * head (7a22030): this file uses only what was there then, and each test of
 * M1 to M5 fails there on its own point; the last (pages of another origin
 * or deployment) guards what that head already did.
 *
 *  - M1: an ask that ends without a whole list, for any reason, is asked
 *    again by itself, the wait growing after three in a row; danger trees
 *    are said up to date only when the latest ask's own run of them came
 *    whole from the server;
 *  - M2: a danger tree, the person's own too, is read from the newer run;
 *  - M3: nothing is said of tracks from the danger trees' run alone;
 *  - M4: a type the script names that this page doesn't know is asked for
 *    when some switch is off;
 *  - M5: on opening, the first list begins with the danger trees' run;
 *  - and pages of another origin or another deployment break a run.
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
import { MARK_TYPES } from '../src/lib/crew/mark-item'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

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
  /** Every list() ask, with when it was asked. */
  const asks: { at: number; ask: Record<string, unknown> }[] = []
  let script: ((ask: Record<string, unknown>) => unknown) | null = null
  raw.list = (ask?: unknown) => {
    const a = (ask ?? {}) as Record<string, unknown>
    asks.push({ at: Date.now(), ask: a })
    return script ? script(a) : realList(ask)
  }
  const listAs = (fn: ((ask: Record<string, unknown>) => unknown) | null) => void (script = fn)
  /** The asks' starts: each ask's first page of the rest (no `next`, not the danger trees' own run). */
  const restStarts = () => asks.filter((a) => !isDangerRun(a.ask) && a.ask.next === undefined)
  return { standin: s, crew, asks, restStarts, listAs, realList: (ask?: unknown) => realList(ask) }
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

const page = (crewKey: string, items: unknown[], next?: string, fromServer = true) => ({
  asOf: iso(Date.now()),
  fromServer,
  crewKey,
  items,
  ...(next ? { next } : {}),
})
const markEntry = (id: string, type: string) => ({
  id,
  kind: 'mark',
  type,
  geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.61, 50.41] }, properties: { kind: 'mark', type, markedAt: iso(T0 - 60_000), v: 1 } },
  by: { label: 'Crew-mate Z (made up)', key: 'made-up-z', me: false },
  sharedAt: iso(T0 - 60_000),
  madeAt: iso(T0 - 60_000),
  state: 'sent',
})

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

describe('M1: an ask without a whole list is asked again, and said as it is', () => {
  it('danger trees up to date and the rest broken; then the first pages of both runs fail: no "up to date" said, and asked again with nobody touching the screen', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    made.standin.state.breakAtPage = 3
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    expect(made.crew.state.dangerFresh).toBe(true)
    made.standin.state.breakAtPage = 1
    await askNow(made)
    expect(made.crew.state.dangerFresh).toBe(false)
    await layers(made)
    expect(text()).not.toContain('up to date')
    expect(text()).toContain('It’s asked for again.')
    const from = made.asks.length
    await vi.advanceTimersByTimeAsync(138_000)
    expect(made.asks.length).toBeGreaterThan(from)
  })

  it('a script that keeps failing: asked again by itself, three times at the pace, then waiting longer each time (to 10 minutes); a change event brings it back to the pace', async () => {
    const made = await started(setup({ withMarks: true, breakAtPage: 1 }))
    await vi.advanceTimersByTimeAsync(30 * 60_000)
    const starts = made.restStarts().map((a) => a.at)
    expect(starts.length).toBeGreaterThanOrEqual(6)
    expect(starts.length).toBeLessThanOrEqual(8)
    const gaps = starts.slice(1).map((t, i) => t - starts[i])
    for (let i = 1; i < gaps.length; i++) expect(gaps[i]).toBeGreaterThanOrEqual(gaps[i - 1] - 1_000)
    expect(gaps[0]).toBeLessThan(LIST_EVERY_MS + 5_000)
    expect(Math.max(...gaps)).toBeLessThanOrEqual(10 * 60_000 + 5_000)
    expect(gaps.at(-1)!).toBeGreaterThanOrEqual(4 * 60_000)
    // A change event: back to the list's pace.
    const before = made.restStarts().length
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(made.restStarts().length).toBeGreaterThan(before)
  })

  it('the danger trees’ run from the crew app’s kept copy: said with its time, not as up to date', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2, mode: 'no-signal' }))
    made.standin.state.breakAtPage = 2
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    expect(made.crew.state.dangerFresh).toBe(false)
    await layers(made)
    expect(text()).not.toContain('up to date')
    expect(text()).toContain('saved copy')
  })
})

describe('M2: a danger tree, the person’s own too, is read from the newer run', () => {
  it('a crew-mate marked my tree safe; I mark it danger (stored); the danger trees’ run says danger, the rest’s run breaks: it reads danger (sheet and pin)', async () => {
    const tree: UserFeature = {
      id: 'my-tree',
      kind: 'pin',
      name: 'Made-up tree',
      notes: '',
      color: '#b45309',
      coordinates: [-120.62, 50.42],
      symbol: 'danger-tree',
      layerId: 'own',
      createdAt: T0 - 1000,
      updatedAt: T0 - 1000,
    }
    const made = await started(setup({ withMarks: true, pageSize: 2 }), [tree])
    expect((await made.crew.share(tree)).ok).toBe(true)
    const id = made.crew.state.records.find((r) => r.featureId === tree.id)!.id
    made.standin.crewMateMarks(id, 'safe')
    await askNow(made)
    expect(made.crew.conditionShownFor(made.crew.view(tree) as Extract<ReturnType<CrewSession['view']>, { kind: 'shared' }>)).toBe('safe')
    // The pin: drawn as safe (the badge) while the crew's list says so.
    expect(made.crew.state.ownSafe.some((o) => o.id === id)).toBe(true)
    // From now on the rest's run loses its page 2; the danger trees' run (one page) comes whole.
    made.standin.state.breakAtPage = 2
    expect((await made.crew.changeCondition(id, 'danger')).ok).toBe(true)
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    const view = made.crew.view(tree) as Extract<ReturnType<CrewSession['view']>, { kind: 'shared' }>
    expect(made.crew.conditionShownFor(view)).toBe('danger')
    expect(made.crew.state.ownSafe.some((o) => o.id === id)).toBe(false)
  })
})

describe('M3: nothing said of tracks from the danger trees’ run alone', () => {
  it('a new deployment: its danger trees’ run whole (none there), the rest’s run broken: no "No crew-mate has shared a track"', async () => {
    const made = await started(setup({ withMarks: true, pageSize: 2 }))
    made.standin.changeCrewKey()
    for (let i = 0; i < 3; i++) made.standin.addCrewMark(`Crew-mate N${i} (stand-in)`, 'hotspot')
    made.standin.state.breakAtPage = 2
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    await layers(made)
    expect(text()).not.toContain('No crew-mate has shared a track')
    expect(text()).not.toContain('No crew-mate’s track is on this phone yet')
  })
})

describe('M4: a newer type the script names is asked for when a switch is off', () => {
  it('Hotspot switched off; the script takes a type this page doesn’t know, and a crew-mate shared one: it is asked for, and draws', async () => {
    const made = await started(setup({ withMarks: true, markTypes: ['hotspot', 'danger-tree', 'made-up-two'] }))
    const newer = made.standin.addCrewMark('Crew-mate T (stand-in)', 'made-up-two')
    made.crew.setMarksShown('hotspot', false)
    await askNow(made)
    const rest = made.asks.filter((a) => !isDangerRun(a.ask) && a.ask.next === undefined).at(-1)!.ask
    expect(rest.markTypes).toContain('made-up-two')
    expect(rest.markTypes).not.toContain('hotspot')
    const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === newer)
    expect(drawn).toBeTruthy()
    expect(drawn!.item.symbol).toBe('')
    // Every type this page knows off, the plain pin's switch on: the newer one is still named, not [].
    for (const t of [...MARK_TYPES, 'safe-tree']) made.crew.setMarksShown(t, false)
    await askNow(made)
    expect(made.asks.filter((a) => !isDangerRun(a.ask) && a.ask.next === undefined).at(-1)!.ask.markTypes).toEqual(['made-up-two'])
  })
})

describe('M5: on opening, the danger trees come first', () => {
  it('the first list() asked is the danger trees’ own run', async () => {
    const made = await started(setup({ withMarks: true }))
    expect(made.asks[0].ask).toEqual({ kinds: ['mark'], markTypes: ['danger-tree'] })
  })

  it('a script whose status() doesn’t answer: its list comes all the same, a few seconds after opening', async () => {
    const made = setup({ withMarks: true })
    made.standin.setMode('never-answers')
    made.listAs(() => page('standin-key-1', []))
    made.crew.setFeatures([], [])
    void made.crew.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(made.asks).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(made.asks.length).toBeGreaterThan(0)
  })
})

describe('pages of another origin or another deployment break a run', () => {
  it('`fromServer` changing between pages: broken, nothing of it taken; a page naming another deployment: broken too', async () => {
    const made = await started(setup({ withMarks: true }))
    const before = made.crew.state.list!.items.map((i) => i.id)
    made.listAs((ask) =>
      isDangerRun(ask) ? made.realList(ask) : ask.next ? page('standin-key-1', [markEntry('x-2', 'hotspot')], undefined, false) : page('standin-key-1', [markEntry('x-1', 'hotspot')], 'p2'),
    )
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    expect(made.crew.state.list!.items.some((i) => i.id === 'x-1' || i.id === 'x-2')).toBe(false)
    expect(made.crew.state.list!.items.map((i) => i.id).sort()).toEqual([...before].sort())
    made.listAs((ask) =>
      isDangerRun(ask) ? made.realList(ask) : ask.next ? page('standin-key-other', [markEntry('y-2', 'hotspot')]) : page('standin-key-1', [markEntry('y-1', 'hotspot')], 'p2'),
    )
    await askNow(made)
    expect(made.crew.state.listBroken).toBe(true)
    expect(made.crew.state.list?.items.some((i) => i.id === 'y-1' || i.id === 'y-2') ?? false).toBe(false)
  })
})
