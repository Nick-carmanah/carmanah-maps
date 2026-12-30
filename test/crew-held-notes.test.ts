// @vitest-environment jsdom
/**
 * Held follow-ups from #57's reviews (2026-12-29), each against main as it
 * stood when they were taken up (bb9f2f7):
 *
 *  1. A refused version in the middle (V1 sent, V2 refused, V3 naming V2)
 *     doesn't split the mark: a Stop on V3 stops V1 with it.
 *  2. A Stop of a resend beside a first share not confirmed: nothing of the
 *     first goes again by itself either.
 *  3, 4. A share whose Stop wasn't confirmed stays on its sheet (with Stop
 *     again), for a mark beside the crew's tree and for a track's newer
 *     version alike.
 *  5. A Stop's button for a note on another deployment says it can only be
 *     stopped there.
 *  6. A new version stored, or refused as having nothing to replace, lets go
 *     of its own share's notes only: the crew's tree beside it keeps its note.
 *  7. Deleting a pin that holds a tree beside another share says the tree
 *     stays, here and on another deployment.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real
 * wrapper. Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import type { Position } from 'geojson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import { deletedMarkWords } from '../src/lib/crew/words'
import type { UserFeature } from '../src/lib/features'

const T0 = Date.parse('2026-08-02T18:00:00Z')
const A = 'standin-key-1'
const B = 'standin-key-2'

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

/** The page learns of another deployment (the stand-in's change event, then status() at its pace). */
async function moveTo(made: ReturnType<typeof setup>, key: string) {
  made.standin.state.crewKey = key
  made.standin.setMode('signal')
  await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
  expect(made.crew.deployment).toBe(key)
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
const moved = (f: UserFeature, by: number): UserFeature => {
  const [lon, lat] = f.coordinates as [number, number]
  return { ...f, coordinates: [lon + by, lat] as [number, number] }
}
const walk = (n: number, lon = -120.62, lat = 50.41): Position[] => Array.from({ length: n }, (_, i) => [lon + i * 2e-5 + Math.sin(i / 9) * 3e-5, lat + i * 1.5e-5])
const track = (id: string, n = 300): UserFeature => {
  const coordinates = walk(n)
  return { id, kind: 'line', name: 'Made-up track', notes: '', color: '#38bdf8', coordinates, times: coordinates.map((_, i) => T0 - 3600_000 + i * 2000), layerId: 'tracks', createdAt: T0, updatedAt: T0 }
}
const notesOf = (made: ReturnType<typeof setup>, featureId: string) => [...made.store.records.values()].filter((r) => r.featureId === featureId)
const never = () => new Promise<unknown>(() => {})

/** A danger tree shared on A (T); its pin given type Hotspot and shared again as a separate share (H, no `replaces`). */
async function treeBesideHotspot() {
  const tree = pin('my-tree', 'danger-tree')
  const made = await started(setup(), [tree])
  expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
  const t = notesOf(made, tree.id)[0]
  const retyped = { ...tree, symbol: 'hotspot' }
  made.crew.setFeatures([retyped], [])
  expect((await made.crew.share(retyped, undefined, undefined, A)).ok).toBe(true)
  const h = notesOf(made, tree.id).find((r) => r.id !== t.id)!
  expect(h.replaces).toBeUndefined()
  await askNow(made)
  return { made, retyped, t, h }
}

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('1: a refused version in the middle doesn’t split the mark', () => {
  it('V1 sent; with no signal V2 then V3 (naming V2) waiting; V2 refused and cleared: a Stop on V3 stops V1 with it', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    // Each edit follows once status() has answered again (at its pace).
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(v2).toBeDefined()
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v3 = notesOf(made, h.id).find((r) => r.replaces === v2.id)!
    expect(v3).toBeDefined()
    // The crew app answers V2 refused after taking it (in waiting()); the page reads it and clears it.
    const waiting = made.raw.waiting
    made.raw.waiting = () =>
      (waiting() as Promise<unknown[]>).then((entries) => [
        ...entries,
        { id: v2.id, kind: 'mark', action: 'share', since: new Date(T0).toISOString(), refused: { code: 'full', message: 'Stand-in: no room.' } },
      ])
    made.crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.store.records.has(v2.id)).toBe(false)
    expect(made.store.records.get(v3.id)).toMatchObject({ replaces: v1.id })
    expect(await made.crew.stopMark(h.id, { byPerson: true, forId: v3.id })).toMatchObject({ ok: true })
    for (const r of notesOf(made, h.id)) expect(r.state).not.toBe('sent')
    expect(made.store.records.get(v1.id)?.state ?? 'gone').not.toBe('sent')
  })
})

describe('2: a Stop of a resend beside a first share not confirmed', () => {
  it('nothing of the first goes again by itself: it is asked not to, and a later move of the pin sends nothing', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const passOn = made.raw.share
    let silent = true
    made.raw.share = (item: unknown) => (silent ? never() : passOn(item))
    const first = made.crew.share(h, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: true, state: 'sending' })
    const firstNote = notesOf(made, h.id)[0]
    silent = false
    // A separate resend (no confirm pinning it, so not a Try again): a new id beside the first.
    expect((await made.crew.share(h)).ok).toBe(true)
    const resend = notesOf(made, h.id).find((r) => r.id !== firstNote.id)!
    expect(resend.replaces).toBeUndefined()
    expect(await made.crew.stopMark(h.id, { byPerson: true, forId: resend.id })).toMatchObject({ ok: true })
    expect(made.store.records.get(firstNote.id)).toMatchObject({ stopAsked: true })
    const writes = made.written.length
    h = moved(h, 0.002)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.written.length).toBe(writes)
  })
})

describe('3, 4: a share whose Stop wasn’t confirmed stays on its sheet', () => {
  it('3: the tree beside H, H’s Stop not answered: the sheet shows H (Stop again), not the tree', async () => {
    const { made, retyped, h } = await treeBesideHotspot()
    made.removeAs.set(h.id, never)
    const stopping = made.crew.stopMark(retyped.id, { byPerson: true, forId: h.id })
    await vi.advanceTimersByTimeAsync(11_000)
    expect((await stopping).ok).toBe(false)
    expect(made.store.records.get(h.id)).toMatchObject({ state: 'stopping' })
    expect(made.crew.view(retyped)).toMatchObject({ kind: 'shared', record: { id: h.id }, state: 'stopping' })
  })

  it('4: a track’s newer version (its earlier still shared), its Stop not answered: the sheet shows the newer one', async () => {
    let t = track('trk-1')
    const made = await started(setup(), [t])
    expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, t.id)[0]
    // With no signal, "Share this version": the newer waits, the earlier stays shared until it is stored.
    made.standin.setMode('no-signal')
    t = { ...track('trk-1', 320), id: 'trk-1' }
    made.crew.setFeatures([t], [])
    expect(await made.crew.shareChanged(t, v1, A)).toMatchObject({ ok: true, state: 'waiting' })
    const v2 = notesOf(made, t.id).find((r) => r.id !== v1.id)!
    made.removeAs.set(v2.id, never)
    const stopping = made.crew.stopSharing(v2.id, { byPerson: true })
    await vi.advanceTimersByTimeAsync(11_000)
    await stopping
    expect(made.store.records.get(v2.id)).toMatchObject({ state: 'stopping' })
    expect(made.crew.view(t)).toMatchObject({ kind: 'shared', record: { id: v2.id }, state: 'stopping' })
  })
})

describe('5: a Stop’s button for a note on another deployment', () => {
  it('says it can only be stopped there, and asks nothing', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const note = notesOf(made, h.id)[0]
    await moveTo(made, B)
    expect(await made.crew.stopMark(h.id, { byPerson: true, forId: note.id })).toMatchObject({ ok: false, code: 'elsewhere', message: expect.stringContaining('go back to that deployment') })
    expect(made.removed).toEqual([])
  })
})

describe('6: a new version lets go of its own share’s notes only', () => {
  it('the tree beside H; H moved, its new version stored: H’s note goes, the tree’s stays', async () => {
    const { made, retyped, t, h } = await treeBesideHotspot()
    made.crew.setFeatures([moved(retyped, 0.002)], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(notesOf(made, retyped.id).some((r) => r.replaces === h.id && r.state === 'sent')).toBe(true)
    expect(made.store.records.has(h.id)).toBe(false)
    expect(made.store.records.has(t.id)).toBe(true)
  })

  it('the tree beside H; H’s new version refused as having nothing to replace: H’s share goes, the tree’s note stays', async () => {
    const { made, retyped, t, h } = await treeBesideHotspot()
    // H taken off the crew app's side alone: a new version naming it has nothing to replace.
    const chain = made.standin.state.chains[h.id]
    made.standin.state.stoppedChains = [...made.standin.state.stoppedChains, chain]
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== h.id)
    const out = await made.crew.shareChanged(moved(retyped, 0.002), h, A)
    expect(out).toMatchObject({ ok: false, code: 'nothing-to-replace' })
    expect(made.store.records.has(h.id)).toBe(false)
    expect(made.store.records.has(t.id)).toBe(true)
  })
})

describe('7: deleting a pin that holds the tree beside another share', () => {
  it('here: the other share stops, the tree stays, and the words say so', async () => {
    const { made, retyped, t, h } = await treeBesideHotspot()
    made.crew.setFeatures([], [])
    const out = await made.crew.deleted([retyped.id])
    expect(made.removed).toEqual([h.id])
    expect(out).toMatchObject({ stopped: 1, stayed: 1 })
    expect(deletedMarkWords(out)).toContain('Its danger-tree mark stays with the crew')
    expect(made.standin.state.items.some((i) => i.id === t.id)).toBe(true)
  })

  it('(9) on another deployment: the other share is stopped there by id, the tree stays, and the words say so', async () => {
    const { made, retyped, t, h } = await treeBesideHotspot()
    await moveTo(made, B)
    made.crew.setFeatures([], [])
    const out = await made.crew.deleted([retyped.id])
    expect(made.removed).toEqual([h.id])
    expect(out).toMatchObject({ stayed: 1 })
    expect(deletedMarkWords(out)).toContain('Its danger-tree mark stays with the crew')
    expect(made.standin.state.items.some((i) => i.id === t.id)).toBe(true)
  })
})
