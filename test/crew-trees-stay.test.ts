// @vitest-environment jsdom
/**
 * After #56 (2026-12-29), each against main as #56 merged it (ca34061):
 *
 *  - D1: stopping or deleting a pin never takes off a danger tree the crew
 *    has unless the person asked for the tree itself: a danger tree given
 *    another type here, then shared again as a new share, keeps the crew's
 *    tree when the newer share is stopped (its remove answering gone, or
 *    failing) and when the pin is deleted;
 *  - D2: a plain Share of a share queued (listed as waiting) or not
 *    confirmed (absent from a fresh list) never makes a second id: it stands,
 *    or is tried again under its id;
 *  - and the review of c5ab80e (each against that head): E1, a Stop acts on
 *    what its button showed (the tree's own button names the tree); E2, the
 *    tree's row in "Shared by you" is the tree's own; E4, a newer share
 *    being stopped is no "earlier version"; E5, a changed share not
 *    confirmed goes as one new share;
 *  - and the review of da17044 (each against that head): F1, a tree that
 *    replaces a plain share is one share, and its Stop stops all of it; F2,
 *    a button whose share isn't here any more does nothing.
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
import { CrewSession, LIST_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')
const A = 'standin-key-1'

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, withMarks: true, ...standin })
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => unknown>
  const written: Record<string, unknown>[] = []
  for (const call of ['share', 'shareMany'] as const) {
    const real = raw[call]
    if (!real) continue
    raw[call] = (arg: unknown) => {
      written.push(...((Array.isArray(arg) ? arg : [arg]) as Record<string, unknown>[]))
      return real(arg)
    }
  }
  const removed: unknown[] = []
  const realRemove = raw.remove
  /** remove(id) as the stand-in answers it, unless a test says otherwise for an id. */
  const removeAs = new Map<string, () => Promise<unknown>>()
  raw.remove = (id: unknown) => {
    removed.push(id)
    const instead = removeAs.get(String(id))
    return instead ? instead() : realRemove(id)
  }
  let n = 0
  const store = memoryShareStore()
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store,
    kindStore: memoryKindStore(),
    changeStore: memoryChangeStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    mono: () => Date.now() - T0,
    ...opts,
  })
  return { standin: s, raw, crew, store, written, removed, removeAs }
}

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

/** A danger tree shared on A; its pin given type Hotspot here and shared again (a new share: the crew's tree stays). */
async function treeThenHotspot() {
  const tree = pin('my-tree', 'danger-tree')
  const made = await started(setup(), [tree])
  expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
  const treeRec = [...made.store.records.values()][0]
  const retyped = { ...tree, symbol: 'hotspot' }
  made.crew.setFeatures([retyped], [])
  expect((await made.crew.share(retyped, undefined, undefined, A)).ok).toBe(true)
  const newer = [...made.store.records.values()].find((r) => r.id !== treeRec.id)!
  expect(made.written.at(-1)!.replaces).toBeUndefined()
  await askNow(made)
  return { made, retyped, treeRec, newer }
}
const crewHasTree = (made: ReturnType<typeof setup>, id: string) => made.standin.state.items.some((i) => i.id === id)

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
const button = (label: string) => [...host.querySelectorAll('button')].filter((b) => b.textContent === label).at(-1)
async function tap(label: string, wait = 12_000) {
  const b = button(label)
  expect(b, label).toBeTruthy()
  await act(async () => {
    b!.click()
    await vi.advanceTimersByTimeAsync(wait)
  })
}
async function sheet(made: ReturnType<typeof setup>, feature: UserFeature) {
  const { CrewShareSection } = await import('../src/components/CrewShare')
  const draw = () => root.render(createElement(CrewShareSection, { feature, view: made.crew.view(feature), session: made.crew, status: made.crew.state.status }))
  made.crew.subscribe(() => draw())
  await act(async () => draw())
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

describe('D1: stopping or deleting the pin never takes off the crew’s tree', () => {
  it('Stop of the newer share, its remove answering gone: no remove names the tree, and the crew still has it', async () => {
    const { made, retyped, treeRec, newer } = await treeThenHotspot()
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== newer.id)
    await made.crew.stopMark(retyped.id)
    expect(made.removed).toEqual([newer.id])
    expect(made.removed).not.toContain(treeRec.id)
    expect(crewHasTree(made, treeRec.id)).toBe(true)
    expect(made.store.records.has(treeRec.id)).toBe(true)
  })

  it('Stop of the newer share, its remove failing: no remove names the tree, and the crew still has it', async () => {
    const { made, retyped, treeRec, newer } = await treeThenHotspot()
    made.removeAs.set(newer.id, () => Promise.reject({ code: 'unavailable', message: 'Stand-in: not now.' }))
    const out = await made.crew.stopMark(retyped.id)
    expect(out.ok).toBe(false)
    expect(made.removed).toEqual([newer.id])
    expect(made.removed).not.toContain(treeRec.id)
    expect(crewHasTree(made, treeRec.id)).toBe(true)
    expect(made.store.records.has(treeRec.id)).toBe(true)
  })

  it('the pin deleted: the newer share stops; no remove names the tree, the crew still has it, and its note stays', async () => {
    const { made, retyped, treeRec, newer } = await treeThenHotspot()
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== newer.id)
    made.crew.setFeatures([], [])
    await made.crew.deleted([retyped.id])
    expect(made.removed).toEqual([newer.id])
    expect(made.removed).not.toContain(treeRec.id)
    expect(crewHasTree(made, treeRec.id)).toBe(true)
    expect(made.store.records.has(treeRec.id)).toBe(true)
  })

  it('unchanged: a pin that is a danger tree, its own Stop ("Take it off for the crew") still takes it off', async () => {
    const tree = pin('my-tree', 'danger-tree')
    const made = await started(setup(), [tree])
    expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
    const [treeRec] = [...made.store.records.values()]
    expect(await made.crew.stopMark(tree.id)).toMatchObject({ ok: true })
    expect(made.removed).toContain(treeRec.id)
    expect(crewHasTree(made, treeRec.id)).toBe(false)
  })
})

describe('D2: a plain Share of a queued or unconfirmed share never makes a second id', () => {
  it('queued (a fresh list carries it as waiting): it stands, nothing written', async () => {
    const h1 = pin('h1')
    const made = await started(setup({ mode: 'waiting-then-sent', sendAfterMs: 10 * 60_000 }), [h1])
    expect(await made.crew.share(h1, undefined, undefined, A)).toMatchObject({ ok: true, state: 'waiting' })
    await askNow(made)
    expect(made.crew.state.list!.fromServer).toBe(true)
    const writes = made.written.length
    expect(await made.crew.share(h1, undefined, undefined, A)).toEqual({ ok: true, state: 'waiting' })
    expect(made.written.length).toBe(writes)
  })

  it('not confirmed, absent from a fresh list: tried again under its id', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    const passOn = made.raw.share
    let silent = true
    made.raw.share = (item: unknown) => (silent ? new Promise(() => {}) : passOn(item))
    const first = made.crew.share(h1, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: true, state: 'sending' })
    const [rec] = [...made.store.records.values()]
    silent = false
    await askNow(made)
    expect(made.crew.state.list!.fromServer).toBe(true)
    expect(made.crew.state.list!.items.some((i) => i.id === rec.id)).toBe(false)
    expect(await made.crew.share(h1, undefined, undefined, A)).toMatchObject({ ok: true, state: 'sent' })
    expect(made.written.at(-1)!.id).toBe(rec.id)
    expect([...made.store.records.values()].filter((r) => r.featureId === h1.id)).toHaveLength(1)
  })
})

describe('review of c5ab80e: a Stop acts on what its button showed', () => {
  it('E1: H stopped with no signal; the sheet shows the tree: its "Take it off for the crew" names the tree, and what is said is about it', async () => {
    const { made, retyped, treeRec, newer } = await treeThenHotspot()
    made.standin.setMode('no-signal')
    expect(await made.crew.stopMark(retyped.id, { byPerson: true, forId: newer.id })).toMatchObject({ ok: true, waiting: 1 })
    expect(made.removed).toEqual([newer.id])
    await sheet(made, retyped)
    await tap('Take it off for the crew', 0)
    await tap('Tap again: off for everyone')
    expect(made.removed).toEqual([newer.id, treeRec.id])
    expect(text()).toContain('Stopping')
    // E4: the newer share being stopped is no "earlier version" of the tree.
    expect(text()).not.toContain('earlier version')
    // Signal back: the tree goes, said of it.
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHasTree(made, treeRec.id)).toBe(false)
  })

  it('E1, E4: H’s Stop failing: the sheet shows H (its own Stop, naming H again), and says nothing of the tree as an earlier version', async () => {
    const { made, retyped, treeRec, newer } = await treeThenHotspot()
    made.removeAs.set(newer.id, () => Promise.reject({ code: 'unavailable', message: 'Stand-in: not now.' }))
    expect((await made.crew.stopMark(retyped.id, { byPerson: true, forId: newer.id })).ok).toBe(false)
    await sheet(made, retyped)
    expect(made.crew.view(retyped)).toMatchObject({ kind: 'shared', record: { id: newer.id } })
    expect(text()).not.toContain('earlier version')
    expect(button('Take it off for the crew')).toBeUndefined()
    made.removeAs.delete(newer.id)
    await tap('Stop sharing', 0)
    await tap('Tap again to stop sharing')
    expect(made.removed).toEqual([newer.id, newer.id])
    expect(crewHasTree(made, treeRec.id)).toBe(true)
  })

  it('E1, E2: the tree’s row in "Shared by you" reads as the tree’s own, and its Stop names the tree; the newer share stays', async () => {
    const { made, treeRec, newer } = await treeThenHotspot()
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    expect(made.crew.mine().find((m) => m.id === treeRec.id)).toMatchObject({ symbol: 'danger-tree' })
    expect(text()).toContain('Take off for crew')
    expect(await made.crew.stopShare(treeRec.id)).toMatchObject({ ok: true })
    expect(made.removed).toEqual([treeRec.id])
    expect(crewHasTree(made, treeRec.id)).toBe(false)
    expect(made.standin.state.items.some((i) => i.id === newer.id)).toBe(true)
  })

  it('E5: a changed share not confirmed: one new share, naming nothing it replaces', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    const passOn = made.raw.share
    let silent = true
    made.raw.share = (item: unknown) => (silent ? new Promise(() => {}) : passOn(item))
    const first = made.crew.share(h1, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: true, state: 'sending' })
    silent = false
    const [lon, lat] = h1.coordinates as [number, number]
    const moved = { ...h1, coordinates: [lon + 0.002, lat] as [number, number] }
    made.crew.setFeatures([moved], [])
    expect(await made.crew.share(moved, undefined, undefined, A)).toMatchObject({ ok: true })
    expect(made.written.at(-1)!.replaces).toBeUndefined()
  })
})

describe('review of da17044: a tree that replaces a plain share is one share', () => {
  /** A Hotspot pin shared (H0, sent); no signal; given type Danger tree, its new version T names H0 (waiting). */
  async function hotspotThenTree(silentT = false) {
    const h = pin('my-pin', 'hotspot')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const h0 = [...made.store.records.values()][0]
    await askNow(made)
    made.standin.setMode('no-signal')
    if (silentT) {
      const passOn = made.raw.share
      made.raw.share = (item: unknown) => ((item as { replaces?: string }).replaces === h0.id ? new Promise(() => {}) : passOn(item))
    }
    const tree = { ...h, symbol: 'danger-tree' }
    made.crew.setFeatures([tree], [])
    await vi.advanceTimersByTimeAsync(12_000)
    const t = [...made.store.records.values()].find((r) => r.id !== h0.id)!
    expect(t).toMatchObject({ replaces: h0.id, state: silentT ? 'sending' : 'waiting' })
    return { made, tree, h0, t }
  }
  /** Rows of the pin, none sent; or none at all, and then its sheet shares nothing (never passing on nothing to look at). */
  const nothingShared = (made: ReturnType<typeof setup>, feature: UserFeature) => {
    const rows = made.crew.mine().filter((x) => x.featureId === feature.id)
    const view = made.crew.view(feature)
    if (rows.length) for (const m of rows) expect(m.state).not.toBe('sent')
    else expect(view.kind).toBe('none')
    if (view.kind === 'shared') expect(view.state).not.toBe('sent')
  }
  async function treeButton(made: ReturnType<typeof setup>, tree: UserFeature) {
    await sheet(made, tree)
    await tap('Take it off for the crew', 0)
    await tap('Tap again: off for everyone')
  }
  async function nothingGoesAgain(made: ReturnType<typeof setup>) {
    const writes = made.written.length
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.written.length).toBe(writes)
  }

  it('F1: the tree’s button, remove(T) answering waiting: both come off together; nothing reads as shared; nothing goes again', async () => {
    const { made, tree, h0, t } = await hotspotThenTree()
    await treeButton(made, tree)
    expect(made.removed).toEqual([t.id])
    expect(made.store.records.get(h0.id)).toMatchObject({ state: 'removing' })
    nothingShared(made, tree)
    await nothingGoesAgain(made)
  })

  it('F1: the tree’s button with signal back and T still queued, remove(T) answering removed: both notes go; the crew has neither; nothing goes again', async () => {
    const { made, tree, h0, t } = await hotspotThenTree()
    made.standin.setMode('signal')
    await treeButton(made, tree)
    // T not known stored: its `removed` might have been a refused entry cleared, so H0 is asked too (gone: off with T).
    expect(made.removed).toEqual([t.id, h0.id])
    expect(made.store.records.has(h0.id)).toBe(false)
    expect(made.standin.state.items.some((i) => i.id === h0.id)).toBe(false)
    nothingShared(made, tree)
    await nothingGoesAgain(made)
  })

  it('F1: the tree’s button with T never arrived, remove(T) answering gone: the next older, H0, is asked; the crew has neither; nothing goes again', async () => {
    const { made, tree, h0, t } = await hotspotThenTree(true)
    made.standin.setMode('signal')
    await treeButton(made, tree)
    expect(made.removed).toEqual([t.id, h0.id])
    expect(made.standin.state.items.some((i) => i.id === h0.id)).toBe(false)
    nothingShared(made, tree)
    await nothingGoesAgain(made)
  })

  it('F2: a button whose share isn’t among the pin’s notes here any more: nothing is stopped, and it says so', async () => {
    const { made, retyped, treeRec, newer } = await treeThenHotspot()
    expect(await made.crew.stopMark(retyped.id, { byPerson: true, forId: 'no-such-note-1234' })).toMatchObject({ ok: false, message: 'It isn’t shared here any more.' })
    expect(made.removed).toEqual([])
    expect(made.store.records.has(treeRec.id) && made.store.records.has(newer.id)).toBe(true)
  })
})
