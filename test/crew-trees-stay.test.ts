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
 *    or is tried again under its id.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real
 * wrapper. Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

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

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('D1: stopping or deleting the pin never takes off the crew’s tree', () => {
  it('Stop of the newer share, its remove answering gone: no remove names the tree, and the crew still has it', async () => {
    const { made, retyped, treeRec, newer } = await treeThenHotspot()
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== newer.id)
    await made.crew.stopMark(retyped.id)
    expect(made.removed).not.toContain(treeRec.id)
    expect(crewHasTree(made, treeRec.id)).toBe(true)
    expect(made.store.records.has(treeRec.id)).toBe(true)
  })

  it('Stop of the newer share, its remove failing: no remove names the tree, and the crew still has it', async () => {
    const { made, retyped, treeRec, newer } = await treeThenHotspot()
    made.removeAs.set(newer.id, () => Promise.reject({ code: 'unavailable', message: 'Stand-in: not now.' }))
    const out = await made.crew.stopMark(retyped.id)
    expect(out.ok).toBe(false)
    expect(made.removed).not.toContain(treeRec.id)
    expect(crewHasTree(made, treeRec.id)).toBe(true)
    expect(made.store.records.has(treeRec.id)).toBe(true)
  })

  it('the pin deleted: the newer share stops; no remove names the tree, the crew still has it, and its note stays', async () => {
    const { made, retyped, treeRec, newer } = await treeThenHotspot()
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== newer.id)
    made.crew.setFeatures([], [])
    await made.crew.deleted([retyped.id])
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
