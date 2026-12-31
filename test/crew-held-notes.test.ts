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
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Position } from 'geojson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { markFingerprint } from '../src/lib/crew/mark-item'
import { memoryShareStore, readShareRecord, type ShareRecord } from '../src/lib/crew/shares'
import { deletedMarkWords, stoppedKindWords } from '../src/lib/crew/words'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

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
  /** The page opened again on the same phone (the same crew app): its notes as given (an older page's, say). */
  const reopen = (records: ShareRecord[], features: UserFeature[], more: Partial<CrewSessionOptions> = {}) => {
    const again = memoryShareStore(records)
    const page = new CrewSession(wrapBridge(s.bridge, target)!, {
      store: again,
      kindStore: memoryKindStore(),
      changeStore: memoryChangeStore(),
      layerOn: true,
      newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
      mono: () => Date.now() - T0,
      ...opts,
      ...more,
    })
    page.setFeatures(features, [])
    return { crew: page, store: again }
  }
  return { standin: s, raw, crew, store, written, removed, removeAs, reopen, target, realRemove: realRemove as (id: unknown) => Promise<unknown> }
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

/**
 * The crew app refuses a queued version (in waiting()) just as the next version naming it is handed over: its entry stays,
 * refused, until remove(id) clears it, and the next one takes over what it named (§16.9 items 3 and 6).
 */
function refuseWhenNamed(made: ReturnType<typeof setup>) {
  const refused = new Set<string>()
  const passOn = made.raw.share
  made.raw.share = (item: unknown) => {
    const named = (item as { replaces?: string }).replaces
    if (named && refused.has(named))
      made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === named ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
    return passOn(item)
  }
  return (id: string) => void refused.add(id)
}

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
    // The crew app answers V2 refused after taking it (in waiting()); the page reads it and clears it.
    refuseWhenNamed(made)(v2.id)
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v3 = notesOf(made, h.id).find((r) => r.id !== v1.id && r.id !== v2.id)!
    expect(v3).toBeDefined()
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

// ---- the review of e6bc69a ----

/** Every row of the pin in "Shared by you" that reads as shared and isn't a danger tree, stopped as a person would. */
async function stopHotspotRows(crew: CrewSession, featureId: string) {
  for (const row of crew.mine().filter((m) => m.featureId === featureId && m.symbol !== 'danger-tree' && m.state === 'sent')) await crew.stopShare(row.id)
}
const crewHas = (made: ReturnType<typeof setup>, id: string) => made.standin.state.items.some((i) => i.id === id)

/** A Hotspot pin shared (V1, sent), then given type Danger tree: its new version T3 names V1 and is stored. */
async function hotspotThenTree() {
  const h = pin('h1')
  const made = await started(setup(), [h])
  expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
  const v1 = notesOf(made, h.id)[0]
  made.crew.setFeatures([{ ...h, symbol: 'danger-tree' }], [])
  await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
  const t3 = notesOf(made, h.id).find((r) => r.id !== v1.id)!
  expect(t3).toMatchObject({ state: 'sent', replaces: v1.id })
  expect(crewHas(made, t3.id)).toBe(true)
  return { made, h, v1, t3 }
}

describe('review of e6bc69a, 1: an older version’s note left beside the crew’s tree can never take the tree off', () => {
  it('1a: notes kept by an older page (V1 sent, T3 naming a V2 no longer held), the pin back to Hotspot: the Hotspot row’s Stop can’t reach the tree; a whole list from the server lets V1 go', async () => {
    const { made, h, v1, t3 } = await hotspotThenTree()
    made.crew.stop()
    made.standin.setMode('no-signal')
    const page = made.reopen([{ ...v1 }, { ...t3, replaces: '00000000-0000-4000-8000-00000000ff02' }], [{ ...h, symbol: 'hotspot' }])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
    await stopHotspotRows(page.crew, h.id)
    expect(made.removed).not.toContain(v1.id)
    // Signal: the crew's list (from the server, whole) hasn't V1: its note goes, as any share the crew no longer has.
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    page.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(page.store.records.has(v1.id)).toBe(false)
    expect(crewHas(made, t3.id)).toBe(true)
  })

  it('1b: T3 on its way when the refused V2 is cleared: its answer keeps the note naming V1, V1’s note goes once T3 is stored, and the Hotspot row’s Stop can’t reach the tree', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(v2).toMatchObject({ state: 'waiting' })
    made.standin.setMode('signal')
    // T3 is stored at once; its answer is held 8 s, while the crew app refuses V2 in its queue and the page clears it.
    const passOn = made.raw.share
    made.raw.share = (item: unknown) => {
      if ((item as { replaces?: string }).replaces !== v2.id) return passOn(item)
      const answer = passOn(item) as Promise<unknown>
      made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v2.id ? { ...q, refused: { code: 'full', message: 'Stand-in: no room.' } } : q))
      made.standin.setMode('signal')
      return answer.then((a) => new Promise((done) => setTimeout(() => done(a), 8_000)))
    }
    made.crew.setFeatures([{ ...h, symbol: 'danger-tree' }], [])
    await vi.advanceTimersByTimeAsync(4 * STATUS_EVERY_MS)
    const t3 = notesOf(made, h.id).find((r) => r.id !== v1.id && r.id !== v2.id)!
    expect(made.store.records.has(v2.id)).toBe(false)
    expect(t3).toMatchObject({ state: 'sent', replaces: v1.id })
    expect(made.store.records.has(v1.id)).toBe(false)
    made.crew.setFeatures([{ ...h, symbol: 'hotspot' }], [])
    await stopHotspotRows(made.crew, h.id)
    expect(made.removed).not.toContain(v1.id)
    expect(crewHas(made, t3.id)).toBe(true)
  })

  it('1c: two refused versions in the middle (T4 names V3 names V2): both cleared, T4 names V1; V1’s note goes once T4 is stored; the Hotspot row’s Stop can’t reach the tree', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    // The crew app answers V2 and V3 refused after taking them; the page clears both.
    const refuse = refuseWhenNamed(made)
    refuse(v2.id)
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v3 = notesOf(made, h.id).find((r) => r.id !== v1.id && r.id !== v2.id)!
    refuse(v3.id)
    made.crew.setFeatures([{ ...h, symbol: 'danger-tree' }], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const t4 = notesOf(made, h.id).find((r) => r.id !== v1.id && r.id !== v2.id && r.id !== v3.id)!
    expect(t4).toBeDefined()
    made.crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.store.records.has(v2.id) || made.store.records.has(v3.id)).toBe(false)
    expect(made.store.records.get(t4.id)).toMatchObject({ replaces: v1.id })
    // Signal: T4 is stored; V1's note goes.
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(made.store.records.get(t4.id)).toMatchObject({ state: 'sent' })
    expect(made.store.records.has(v1.id)).toBe(false)
    made.crew.setFeatures([{ ...h, symbol: 'hotspot' }], [])
    await stopHotspotRows(made.crew, h.id)
    expect(made.removed).not.toContain(v1.id)
    expect(crewHas(made, t4.id)).toBe(true)
  })

  it('1 (iv): a stale note beside a newer stored tree, not linked to it at all: its Stop sends no remove, says why, and the tree stays', async () => {
    const { made, h, v1, t3 } = await hotspotThenTree()
    made.crew.stop()
    made.standin.setMode('no-signal')
    const { replaces: _named, ...unlinked } = t3
    void _named
    const page = made.reopen([{ ...v1 }, unlinked], [{ ...h, symbol: 'hotspot' }])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false, message: expect.stringContaining('own Stop first') })
    expect(made.removed).not.toContain(v1.id)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, t3.id)).toBe(true)
  })
})

describe('review of e6bc69a, 2: the tree’s own Stop beside a newer share', () => {
  it('a newer hotspot share not confirmed isn’t marked as asked to stop; confirmed later, its moves still follow', async () => {
    const tree = pin('my-tree', 'danger-tree')
    const made = await started(setup(), [tree])
    expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
    const t = notesOf(made, tree.id)[0]
    let retyped: UserFeature = { ...tree, symbol: 'hotspot' }
    made.crew.setFeatures([retyped], [])
    const passOn = made.raw.share
    let silent = true
    made.raw.share = (item: unknown) => (silent ? never() : passOn(item))
    const first = made.crew.share(retyped, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: true, state: 'sending' })
    const h = notesOf(made, tree.id).find((r) => r.id !== t.id)!
    silent = false
    expect(await made.crew.stopShare(t.id)).toMatchObject({ ok: true })
    expect(made.store.records.get(h.id)?.stopAsked).toBeUndefined()
    expect(await made.crew.share(retyped, made.store.records.get(h.id), undefined, A)).toMatchObject({ ok: true, state: 'sent' })
    const writes = made.written.length
    retyped = moved(retyped, 0.002)
    made.crew.setFeatures([retyped], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.written.length).toBe(writes + 1)
  })
})

describe('review of e6bc69a, 3: what the sheet says after a Stop with another share of the pin left', () => {
  it('a resend stopped beside a first share not confirmed: "Stopped sharing." only, never that the crew no longer gets it', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    const passOn = made.raw.share
    let silent = true
    made.raw.share = (item: unknown) => (silent ? never() : passOn(item))
    const first = made.crew.share(h, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: true, state: 'sending' })
    silent = false
    expect((await made.crew.share(h)).ok).toBe(true)
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const draw = () => root.render(createElement(CrewShareSection, { feature: h, view: made.crew.view(h), session: made.crew, status: made.crew.state.status }))
    made.crew.subscribe(() => draw())
    await act(async () => draw())
    await tap('Stop sharing', 0)
    await tap('Tap again to stop sharing')
    expect(text()).toContain('Stopped sharing.')
    expect(text()).not.toContain('The crew no longer gets this mark')
  })
})

describe('review of e6bc69a, 4 and 6: deleting a pin, each share counted', () => {
  it('4: a pin holding two danger trees’ shares: both said to stay', async () => {
    const tree = pin('my-tree', 'danger-tree')
    const made = await started(setup(), [tree])
    expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
    // A second, separate share of the same tree (no confirm naming the deployment, so not taken for the first).
    expect((await made.crew.share(tree)).ok).toBe(true)
    expect(notesOf(made, tree.id).filter((r) => r.state === 'sent')).toHaveLength(2)
    made.crew.setFeatures([], [])
    const out = await made.crew.deleted([tree.id])
    expect(out).toMatchObject({ stopped: 0, stayed: 2 })
    expect(deletedMarkWords(out)).toContain('2 danger-tree marks stay')
  })

  it('6: on another deployment, a refused version in the middle doesn’t split the share: a tree retyped to Hotspot through it isn’t counted as staying', async () => {
    const made = await started(setup())
    const base = { featureId: 'p1', kind: 'mark' as const, fingerprint: 'made-up', crewKey: A }
    const v1: ShareRecord = { ...base, id: '00000000-0000-4000-8000-00000000aa01', symbol: 'danger-tree', sharedAt: T0 - 3_000, state: 'sent' }
    const v2: ShareRecord = {
      ...base,
      id: '00000000-0000-4000-8000-00000000aa02',
      symbol: 'hotspot',
      sharedAt: T0 - 2_000,
      state: 'waiting',
      replaces: v1.id,
      refused: { code: 'full', message: 'Stand-in: no room.' },
    }
    const v3: ShareRecord = { ...base, id: '00000000-0000-4000-8000-00000000aa03', symbol: 'hotspot', sharedAt: T0 - 1_000, state: 'sent', replaces: v2.id }
    made.crew.stop()
    // The refused one's clearing never answers, so its note is still held when the pin is deleted.
    made.removeAs.set(v2.id, never)
    made.standin.state.crewKey = B
    const page = made.reopen([v1, v2, v3], [])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.crew.deployment).toBe(B)
    const out = await page.crew.deleted(['p1'])
    expect(out.stayed).toBe(0)
  })
})

describe('review of e6bc69a, 7: the headline of note 1', () => {
  it('V1 sent, V2 refused and cleared, V3 naming it: a Stop on V3 whose remove answers gone goes on to remove(V1)', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    refuseWhenNamed(made)(v2.id)
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v3 = notesOf(made, h.id).find((r) => r.id !== v1.id && r.id !== v2.id)!
    made.crew.refresh('visible')
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.store.records.get(v3.id)).toMatchObject({ replaces: v1.id })
    made.standin.setMode('signal')
    made.removeAs.set(v3.id, () => Promise.reject({ code: 'gone', message: 'Stand-in: not there.' }))
    const removedBefore = made.removed.length
    expect(await made.crew.stopMark(h.id, { byPerson: true, forId: v3.id })).toMatchObject({ ok: true })
    expect(made.removed.slice(removedBefore)).toEqual([v3.id, v1.id])
    expect(crewHas(made, v1.id)).toBe(false)
    expect(notesOf(made, h.id).filter((r) => r.state === 'sent')).toHaveLength(0)
  })
})

// ---- the review of 7e82ac1 ----

describe('review of 7e82ac1, B1: nothing of another deployment is let go, across a reopen', () => {
  it('a hotspot shared on A and on B; moved, its new version stored on B; the page reopened: A’s note is still there', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const onA = notesOf(made, h.id)[0]
    await moveTo(made, B)
    expect((await made.crew.share(h, undefined, undefined, B)).ok).toBe(true)
    h = moved(h, 0.002)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    const onB = notesOf(made, h.id).filter((r) => r.crewKey === B)
    expect(onB.some((r) => r.replaces && r.state === 'sent')).toBe(true)
    expect(made.store.records.has(onA.id)).toBe(true)
    made.crew.stop()
    const page = made.reopen([...made.store.records.values()], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(page.store.records.get(onA.id)).toMatchObject({ crewKey: A, state: 'sent' })
    // Back on A: still there, and listed as shared there.
    made.standin.state.crewKey = A
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
    expect(page.crew.deployment).toBe(A)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    // (The pin's move follows on A too: A's share is A's note or the new version naming it, sent, and with A's crew.)
    const onAnow = [...page.store.records.values()].filter((r) => r.crewKey === A && (r.id === onA.id || r.replaces === onA.id))
    expect(onAnow.some((r) => r.state === 'sent')).toBe(true)
    expect(onAnow.some((r) => crewHas(made, r.id))).toBe(true)
  })
})

describe('review of 7e82ac1, B2: the guard counts a tree that isn’t stored yet, and one naming no deployment', () => {
  for (const state of ['waiting', 'sending'] as const) {
    it(`an older page’s V1 (sent) beside T3 noted ${state} (stored by the crew app while the page was closed): V1’s Stop sends nothing, and the tree stays`, async () => {
      const { made, h, v1, t3 } = await hotspotThenTree()
      made.crew.stop()
      made.standin.setMode('no-signal')
      const page = made.reopen([{ ...v1 }, { ...t3, state, replaces: '00000000-0000-4000-8000-00000000ff02' }], [{ ...h, symbol: 'hotspot' }])
      await page.crew.start()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false, message: expect.stringContaining('own Stop first') })
      expect(made.removed).not.toContain(v1.id)
      // Not stopped, and nothing of it changed: not noted as asked to stop.
      expect(page.store.records.get(v1.id)?.stopAsked).toBeFalsy()
      made.standin.setMode('signal')
      made.standin.sendWaiting()
      expect(crewHas(made, t3.id)).toBe(true)
    })
  }

  it('an old V1 naming no deployment beside a stored tree not linked to it: its Stop sends nothing', async () => {
    const { made, h, v1, t3 } = await hotspotThenTree()
    made.crew.stop()
    const { crewKey: _k, ...noKey } = v1
    void _k
    const { replaces: _r, ...unlinked } = t3
    void _r
    const page = made.reopen([noKey, unlinked], [{ ...h, symbol: 'hotspot' }])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false })
    expect(made.removed).not.toContain(v1.id)
    expect(crewHas(made, t3.id)).toBe(true)
  })

  it('deleting the pin (the tree noted waiting), a separate newer hotspot share answering gone: no remove reaches V1, and the tree stays', async () => {
    const { made, h, v1, t3 } = await hotspotThenTree()
    made.crew.stop()
    // No signal, and the pin deleted before any list from the server says where T3 stands: its note still says waiting.
    made.standin.setMode('no-signal')
    const page = made.reopen([{ ...v1 }, { ...t3, state: 'waiting', replaces: '00000000-0000-4000-8000-00000000ff02' }], [{ ...h, symbol: 'hotspot' }])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(1_000)
    // A separate, newer hotspot share of the pin (no confirm naming the deployment, so not taken for the others).
    expect((await page.crew.share({ ...h, symbol: 'hotspot' })).ok).toBe(true)
    const newer = notesOf({ ...made, store: page.store } as ReturnType<typeof setup>, h.id).find((r) => r.id !== v1.id && r.id !== t3.id)!
    made.removeAs.set(newer.id, () => Promise.reject({ code: 'gone', message: 'Stand-in: not there.' }))
    expect(['waiting', 'sending']).toContain(page.store.records.get(t3.id)?.state)
    page.crew.setFeatures([], [])
    const out = await page.crew.deleted([h.id])
    expect(made.removed).toContain(newer.id)
    expect(made.removed).not.toContain(v1.id)
    // Said as held back by the tree, and what to do: not as "not confirmed, stop it again".
    expect(out).toMatchObject({ heldByTree: 1, notConfirmed: 0 })
    expect(deletedMarkWords(out)).toContain('take the tree off first with its own Stop')
    expect(deletedMarkWords(out)).not.toContain('isn’t confirmed')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, t3.id)).toBe(true)
  })
})

describe('review of 7e82ac1, smaller', () => {
  it('deleting a pin with two separate hotspot shares: each is asked, so the crew has neither (one taken off says nothing of the other)', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    expect((await made.crew.share(h)).ok).toBe(true)
    const both = notesOf(made, h.id)
    expect(both).toHaveLength(2)
    expect(both.every((r) => !r.replaces && crewHas(made, r.id))).toBe(true)
    made.crew.setFeatures([], [])
    const out = await made.crew.deleted([h.id])
    expect(both.filter((r) => crewHas(made, r.id))).toEqual([])
    expect(out).toMatchObject({ stopped: 1, notConfirmed: 0 })
  })

  it('1: on another deployment, a pin holding two danger trees’ shares: both said to stay', async () => {
    const tree = pin('my-tree', 'danger-tree')
    const made = await started(setup(), [tree])
    expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
    expect((await made.crew.share(tree)).ok).toBe(true)
    await moveTo(made, B)
    made.crew.setFeatures([], [])
    const out = await made.crew.deleted([tree.id])
    expect(out).toMatchObject({ stayed: 2 })
  })

  it('2: a first share whose answer was lost, beside a resend that was then moved and stored: the first keeps its note, pass after pass', async () => {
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
    expect((await made.crew.share(h)).ok).toBe(true)
    h = moved(h, 0.002)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    await askNow(made)
    await askNow(made)
    expect(made.store.records.has(firstNote.id)).toBe(true)
  })

  it('3: a share whose Stop wasn’t confirmed counts as still shared beside another', async () => {
    const { made, retyped, h } = await treeBesideHotspot()
    made.removeAs.set(h.id, never)
    const stopping = made.crew.stopMark(retyped.id, { byPerson: true, forId: h.id })
    await vi.advanceTimersByTimeAsync(11_000)
    await stopping
    const t = notesOf(made, retyped.id).find((r) => r.id !== h.id)!
    expect(made.crew.sharedBeside(retyped.id, t.id)).toBe(true)
  })

  it('4: a share whose newest version isn’t a tree, though an older one was: its Stop is held back by a newer tree beside it', async () => {
    const { made, h, v1, t3 } = await hotspotThenTree()
    made.crew.stop()
    made.standin.setMode('no-signal')
    const w: ShareRecord = { ...v1, id: '00000000-0000-4000-8000-00000000ff01', symbol: 'danger-tree', sharedAt: v1.sharedAt - 1_000 }
    // V1 not confirmed yet, so W (the tree it replaced) is still noted: one share, W then V1, its newest a hotspot.
    const page = made.reopen([w, { ...v1, state: 'waiting', replaces: w.id }, { ...t3, replaces: '00000000-0000-4000-8000-00000000ff02' }], [{ ...h, symbol: 'hotspot' }])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.store.records.has(w.id)).toBe(true)
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false, code: 'tree-stays' })
    expect(made.removed).not.toContain(v1.id)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, t3.id)).toBe(true)
  })

  it('5: the stand-in, a refused version cleared (it names a stored version: gone), then asked again: gone, and the live version stays', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v2.id ? { ...q, refused: { code: 'full', message: 'Stand-in: no room.' } } : q))
    const remove = made.raw.remove as (id: unknown) => Promise<unknown>
    await expect(remove(v2.id)).rejects.toMatchObject({ code: 'gone' })
    expect(made.standin.state.queue.some((q) => q.id === v2.id)).toBe(false)
    await expect(remove(v2.id)).rejects.toMatchObject({ code: 'gone' })
    expect(crewHas(made, v1.id)).toBe(true)
  })
})

// ---- §16.9 item 3, the crew app's answer: the same id sent again is the same item ----

describe('the same id sent again (§16.9 item 3): a Try again sends what its first try sent, and is answered as the same item', () => {
  /** Every item the page handed to share(), in order. */
  function recordShares(made: ReturnType<typeof setup>) {
    const sent: { id: string; madeAt: string; geojson: unknown; replaces?: string }[] = []
    const passOn = made.raw.share
    let lose: ((item: { id: string; replaces?: string }) => boolean) | null = null
    made.raw.share = (item: unknown) => {
      const it = item as { id: string; madeAt: string; geojson: unknown; replaces?: string }
      sent.push(JSON.parse(JSON.stringify(it)))
      const answer = passOn(item) as Promise<unknown>
      // Taken by the crew app, its answer lost on the way back.
      if (lose?.(it)) {
        answer.catch(() => {})
        return never()
      }
      return answer
    }
    return { sent, loseIf: (f: typeof lose) => void (lose = f) }
  }

  it('the first try stored, its answer lost; Try again a minute later: the same madeAt and Feature, answered sent, one item', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    const { sent, loseIf } = recordShares(made)
    loseIf(() => true)
    const first = made.crew.share(h, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: true, state: 'sending' })
    const note = notesOf(made, h.id)[0]
    expect(crewHas(made, note.id)).toBe(true)
    loseIf(null)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await made.crew.share(h, made.store.records.get(note.id))).toMatchObject({ ok: true, state: 'sent' })
    const ofNote = sent.filter((i) => i.id === note.id)
    expect(ofNote.length).toBeGreaterThanOrEqual(2)
    expect(new Set(ofNote.map((i) => i.madeAt)).size).toBe(1)
    expect(new Set(ofNote.map((i) => JSON.stringify(i.geojson))).size).toBe(1)
    expect(made.standin.state.items.filter((i) => i.id === note.id)).toHaveLength(1)
    expect(made.store.records.get(note.id)).toMatchObject({ state: 'sent' })
  })

  it('the pin moved before the Try again: the Try again sends the first try’s Feature; the move follows as a new version once it is settled', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const { sent, loseIf } = recordShares(made)
    loseIf(() => true)
    const first = made.crew.share(h, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    await first
    const note = notesOf(made, h.id)[0]
    const firstFeature = JSON.stringify(sent[0].geojson)
    loseIf(null)
    h = moved(h, 0.002)
    expect(await made.crew.share(h, made.store.records.get(note.id))).toMatchObject({ ok: true, state: 'sent' })
    expect(sent.filter((i) => i.id === note.id).map((i) => JSON.stringify(i.geojson))).toEqual([firstFeature, firstFeature])
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    const next = notesOf(made, h.id).find((r) => r.replaces === note.id)
    expect(next).toMatchObject({ state: 'sent' })
    expect(crewHas(made, next!.id)).toBe(true)
    expect(made.standin.state.items.some((i) => i.id === note.id)).toBe(false)
  })

  it('re-pointed: T3 stored but its answer lost, the refused V2 cleared meanwhile; Try again sends T3 naming V1, same madeAt and Feature, answered sent, the same item', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(v2).toMatchObject({ state: 'waiting' })
    made.standin.setMode('signal')
    const { sent, loseIf } = recordShares(made)
    // T3 (naming V2) is stored at once, and its answer lost; the crew app refuses V2 in its queue.
    loseIf((it) => {
      if (it.replaces !== v2.id) return false
      made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v2.id ? { ...q, refused: { code: 'full', message: 'Stand-in: no room.' } } : q))
      return true
    })
    made.crew.setFeatures([{ ...h, symbol: 'danger-tree' }], [])
    await vi.advanceTimersByTimeAsync(4 * STATUS_EVERY_MS)
    const t3 = notesOf(made, h.id).find((r) => r.id !== v1.id && r.id !== v2.id)!
    expect(crewHas(made, t3.id)).toBe(true)
    expect(made.store.records.has(v2.id)).toBe(false)
    expect(made.store.records.get(t3.id)).toMatchObject({ state: 'sending', replaces: v1.id })
    loseIf(null)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await made.crew.share({ ...h, symbol: 'danger-tree' }, made.store.records.get(t3.id))).toMatchObject({ ok: true, state: 'sent' })
    const ofT3 = sent.filter((i) => i.id === t3.id)
    expect(ofT3[0].replaces).toBe(v2.id)
    expect(ofT3[ofT3.length - 1].replaces).toBe(v1.id)
    expect(new Set(ofT3.map((i) => `${i.madeAt} ${JSON.stringify(i.geojson)}`)).size).toBe(1)
    expect(made.standin.state.items.filter((i) => i.id === t3.id)).toHaveLength(1)
    expect(crewHas(made, t3.id)).toBe(true)
  })

  it('the stand-in: under an id already used, another madeAt or Feature, or a `replaces` of another mark, is refused as not valid and nothing changes; a refused entry sent again answers its refusal', async () => {
    const h = pin('h1')
    const other = pin('h2')
    const made = await started(setup(), [h, other])
    const { sent } = recordShares(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    expect((await made.crew.share(other, undefined, undefined, A)).ok).toBe(true)
    const [first, second] = sent
    const raw = made.raw.share as (item: unknown) => Promise<unknown>
    const items = JSON.stringify(made.standin.state.items)
    await expect(raw({ ...first, crewKey: A, madeAt: new Date(Date.parse(first.madeAt) + 1).toISOString() })).rejects.toMatchObject({ code: 'not-valid' })
    await expect(raw({ ...first, crewKey: A, geojson: second.geojson })).rejects.toMatchObject({ code: 'not-valid' })
    await expect(raw({ ...first, crewKey: A, replaces: second.id })).rejects.toMatchObject({ code: 'not-valid' })
    expect(JSON.stringify(made.standin.state.items)).toBe(items)
    await expect(raw({ ...first, crewKey: A })).resolves.toMatchObject({ id: first.id, state: 'sent' })
    // A refused entry, sent again under its id: the refusal it already has, never a second item.
    made.standin.setMode('no-signal')
    const third = pin('h3')
    made.crew.setFeatures([h, other, third], [])
    expect((await made.crew.share(third, undefined, undefined, A)).ok).toBe(true)
    const queued = sent[sent.length - 1]
    made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === queued.id ? { ...q, refused: { code: 'full', message: 'Stand-in: no room.' } } : q))
    await expect(raw({ ...queued, crewKey: A })).rejects.toMatchObject({ code: 'full' })
    expect(made.standin.state.queue.filter((q) => q.id === queued.id)).toHaveLength(1)
  })
})

describe('the same id sent again: what a note keeps of its first try', () => {
  it('a mark’s note keeps its madeAt and place across a reopen; a track’s note keeps neither; damaged ones are left out', () => {
    const base = { id: '00000000-0000-4000-8000-0000000000a1', featureId: 'f', sharedAt: 5, state: 'sent', fingerprint: 'm1' }
    const mark = { ...base, kind: 'mark', symbol: 'hotspot', madeAt: '2026-08-02T18:00:00.000Z', point: [-120.61, 50.41] }
    expect(readShareRecord(JSON.parse(JSON.stringify(mark)))).toMatchObject({ madeAt: mark.madeAt, point: mark.point })
    const track = readShareRecord({ ...base, madeAt: mark.madeAt, point: mark.point })!
    expect('madeAt' in track || 'point' in track).toBe(false)
    const damaged = readShareRecord({ ...mark, madeAt: 'yesterday', point: [1, 'x'] })!
    expect(damaged).toMatchObject({ id: base.id, kind: 'mark' })
    expect('madeAt' in damaged || 'point' in damaged).toBe(false)
  })
})

// ---- the review of ecaca7f ----

const MISSING = '00000000-0000-4000-8000-00000000ff02'

/** A danger tree shared on A (T1), then moved: its new version (T3) stored, the crew's tree now. */
async function treeMoved() {
  let t = pin('t1', 'danger-tree')
  const made = await started(setup(), [t])
  expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
  const t1 = notesOf(made, t.id)[0]
  t = moved(t, 0.002)
  made.crew.setFeatures([t], [])
  await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
  const t3 = notesOf(made, t.id).find((r) => r.id !== t1.id)!
  expect(t3).toMatchObject({ state: 'sent', replaces: t1.id })
  expect(crewHas(made, t3.id)).toBe(true)
  return { made, t, t1, t3 }
}

describe('review of ecaca7f, blocker 1: an old danger tree’s row can’t take the live tree off', () => {
  it('T1’s note beside T3 naming a V2 no longer held: T1’s “Take off for crew” sends nothing, and T3 stays', async () => {
    const { made, t, t1, t3 } = await treeMoved()
    made.crew.stop()
    made.standin.setMode('no-signal')
    const page = made.reopen([{ ...t1 }, { ...t3, replaces: MISSING }], [t])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.crew.mine().some((m) => m.id === t1.id)).toBe(true)
    expect(await page.crew.stopShare(t1.id)).toMatchObject({ ok: false, code: 'tree-stays', message: expect.stringContaining('own Stop first') })
    expect(made.removed).not.toContain(t1.id)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, t3.id)).toBe(true)
  })

  it('a fresh, whole list from the server without T1: T1’s note goes, its row with it; T3 stays, noted as stored', async () => {
    const { made, t, t1, t3 } = await treeMoved()
    made.crew.stop()
    const page = made.reopen([{ ...t1 }, { ...t3, replaces: MISSING }], [t])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    page.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(page.store.records.has(t1.id)).toBe(false)
    expect(page.crew.mine().some((m) => m.id === t1.id)).toBe(false)
    expect(page.store.records.get(t3.id)).toMatchObject({ state: 'sent' })
    expect(crewHas(made, t3.id)).toBe(true)
  })
})

describe('review of ecaca7f, blocker 2: nothing is let go on “gone” before the deployment is known', () => {
  it('a hotspot shared on A; the page opens on B with no status() or list() answer yet; the pin deleted, remove answers gone: the note stays, and it isn’t said stopped', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const note = notesOf(made, h.id)[0]
    made.crew.stop()
    made.standin.state.crewKey = B
    made.raw.status = () => never()
    made.raw.list = () => never()
    made.removeAs.set(note.id, () => Promise.reject({ code: 'gone', message: 'Stand-in: not there.' }))
    const page = made.reopen([{ ...note }], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(page.crew.deployment).toBeUndefined()
    page.crew.setFeatures([], [])
    const out = await page.crew.deleted([h.id])
    expect(made.removed).toContain(note.id)
    expect(page.store.records.get(note.id)).toMatchObject({ crewKey: A, state: 'sent' })
    expect(out).toMatchObject({ stopped: 0, notConfirmed: 1 })
    expect(deletedMarkWords(out)).toContain('isn’t confirmed')
    expect(crewHas(made, note.id)).toBe(true)
  })
})

describe('review of ecaca7f, smaller', () => {
  it('1: the tree already on its way off (its Stop queued with no signal): the older hotspot’s Stop goes', async () => {
    const { made, h, v1, t3 } = await hotspotThenTree()
    made.crew.stop()
    made.standin.setMode('no-signal')
    const page = made.reopen([{ ...v1 }, { ...t3, replaces: MISSING }], [{ ...h, symbol: 'hotspot' }])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await page.crew.stopShare(t3.id)).toMatchObject({ ok: true, removed: false })
    expect(page.store.records.get(t3.id)).toMatchObject({ state: 'removing' })
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: true })
    expect(made.removed).toContain(v1.id)
  })

  it('2: an old version’s note naming no deployment, its newer version stored: kept until a fresh, whole list lacks it, then let go', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(v2).toMatchObject({ state: 'sent' })
    made.crew.stop()
    const { crewKey: _k, ...noKey } = v1
    void _k
    made.standin.setMode('no-signal')
    const page = made.reopen([noKey, { ...v2 }], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(page.store.records.has(v1.id)).toBe(true)
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    page.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(page.store.records.has(v1.id)).toBe(false)
    expect(page.store.records.get(v2.id)).toMatchObject({ state: 'sent' })
    expect(crewHas(made, v2.id)).toBe(true)
  })

  it('3: deleting the pin on another deployment, a share there held back by its newer tree: said as held, not “stop it again”', async () => {
    const { made, h, v1, t3 } = await hotspotThenTree()
    made.crew.stop()
    made.standin.setMode('no-signal')
    const page = made.reopen([{ ...v1 }, { ...t3, state: 'waiting', replaces: MISSING }], [{ ...h, symbol: 'hotspot' }])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.crew.deployment).toBe(A)
    // A separate, newer hotspot share there too (newest of the pin on A, so its shares are stopped there).
    expect((await page.crew.share({ ...h, symbol: 'hotspot' })).ok).toBe(true)
    made.standin.state.crewKey = B
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
    expect(page.crew.deployment).toBe(B)
    page.crew.setFeatures([], [])
    const out = await page.crew.deleted([h.id])
    expect(made.removed).not.toContain(v1.id)
    expect(out).toMatchObject({ heldByTree: 1, notConfirmed: 0 })
    expect(deletedMarkWords(out)).toContain('take the tree off first with its own Stop')
  })

  it('4: a Stop out while a refused version is cleared: its note is written back naming what it names now', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    const refuse = refuseWhenNamed(made)
    // The page sees V2's refusal only once the Stop is out.
    let reveal = false
    const waiting = made.raw.waiting
    made.raw.waiting = () => (waiting() as Promise<{ refused?: unknown }[]>).then((entries) => (reveal ? entries : entries.filter((e) => !e.refused)))
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    refuse(v2.id)
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v3 = notesOf(made, h.id).find((r) => r.id !== v1.id && r.id !== v2.id)!
    expect(v3).toMatchObject({ replaces: v2.id })
    made.removeAs.set(v3.id, () => {
      reveal = true
      made.crew.refresh('visible')
      return new Promise((done) => setTimeout(() => done({ id: v3.id, state: 'waiting' }), 8_000))
    })
    const stopping = made.crew.stopMark(h.id, { byPerson: true, forId: v3.id })
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    await stopping
    expect(made.store.records.has(v2.id)).toBe(false)
    expect(made.store.records.get(v3.id)).toMatchObject({ state: 'removing', replaces: v1.id })
  })

  it('5: before the deployment is known (no status() or list() answer yet), opening the page lets no note go', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(v2).toMatchObject({ state: 'sent' })
    made.crew.stop()
    made.raw.status = () => never()
    made.raw.list = () => never()
    const page = made.reopen([{ ...v1 }, { ...v2 }], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.crew.deployment).toBeUndefined()
    expect(page.store.records.has(v1.id)).toBe(true)
  })

  it('6: the stand-in as item 6 says: a remove of a swapped-out version takes off the live one, and clears the mark’s refused entries at the call', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(crewHas(made, v2.id)).toBe(true)
    // A third version queued with no signal, then refused.
    made.standin.setMode('no-signal')
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v3 = notesOf(made, h.id).find((r) => r.replaces === v2.id)!
    made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v3.id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
    made.standin.setMode('signal')
    const remove = made.raw.remove as (id: unknown) => Promise<unknown>
    expect(await remove(v1.id)).toMatchObject({ state: 'removed' })
    expect(crewHas(made, v2.id)).toBe(false)
    expect(made.standin.state.queue.some((q) => q.id === v3.id)).toBe(false)
  })
})

describe('review of ecaca7f, 5: another deployment’s note is never let go as a version', () => {
  it('a version of the share noted on another deployment than the stored one that names it, and still carried by the list there: kept', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    await moveTo(made, B)
    expect((await made.crew.share(h, undefined, undefined, B)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.crew.stop()
    // A note of A naming V1 (as no crew app would store): one share by its link, two deployments by its notes.
    const v2: ShareRecord = { ...v1, id: '00000000-0000-4000-8000-00000000ff03', sharedAt: v1.sharedAt + 1_000, crewKey: A, replaces: v1.id }
    const page = made.reopen([{ ...v1 }, v2], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    page.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(page.crew.deployment).toBe(B)
    expect(page.store.records.get(v1.id)).toMatchObject({ crewKey: B, state: 'sent' })
  })
})

describe('review of ecaca7f, blocker 1 and 2: the same rules from a row on another deployment, and in a row’s words', () => {
  it('T1’s row on another deployment (it goes to remove(id) by id): T1 isn’t asked, and T3 stays there', async () => {
    const { made, t, t1, t3 } = await treeMoved()
    made.crew.stop()
    made.standin.setMode('no-signal')
    const page = made.reopen([{ ...t1 }, { ...t3, replaces: MISSING }], [t])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    // Now on B (with signal: B's lists say nothing of A's notes).
    made.standin.state.crewKey = B
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
    expect(page.crew.deployment).toBe(B)
    expect(page.store.records.has(t1.id)).toBe(true)
    expect(await page.crew.stopShare(t1.id)).toMatchObject({ ok: false, code: 'tree-stays' })
    expect(made.removed).not.toContain(t1.id)
    expect(crewHas(made, t3.id)).toBe(true)
  })

  it('a row’s Stop answered gone before the deployment is known: not stopped, its note kept, and the words say why (a note naming no deployment too)', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const note = notesOf(made, h.id)[0]
    made.crew.stop()
    const { crewKey: _k, ...noKey } = note
    void _k
    made.raw.status = () => never()
    made.raw.list = () => never()
    made.removeAs.set(note.id, () => Promise.reject({ code: 'gone', message: 'Stand-in: not there.' }))
    const page = made.reopen([noKey], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(page.crew.deployment).toBeUndefined()
    expect(await page.crew.stopShare(note.id)).toMatchObject({ ok: false, message: expect.stringContaining('hasn’t said which deployment') })
    expect(page.store.records.get(note.id)).toMatchObject({ state: 'sent' })
  })
})

// ---- the review of 7f3477b ----

/** Hotspot V1 shared on A, retyped: T3 (replacing V1) stored on A; the crew app now on B; the page reopened on B with `notes`. */
async function treeOnAPageOnB(notes: (v1: ShareRecord, t3: ShareRecord) => ShareRecord[]) {
  const { made, h, v1, t3 } = await hotspotThenTree()
  made.crew.stop()
  made.standin.state.crewKey = B
  const page = made.reopen(notes(v1, t3), [{ ...h, symbol: 'hotspot' }])
  await page.crew.start()
  await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
  expect(page.crew.deployment).toBe(B)
  return { made, page, h, v1, t3 }
}

/** A note as kept before writes named their deployment. */
const noKeyOf = (r: ShareRecord): ShareRecord => {
  const { crewKey: _k, ...rest } = r
  void _k
  return rest
}

describe('review of 7f3477b, blocker: a link to a note of another deployment, or one naming none, never exempts the tree', () => {
  it('R1: V1’s note names no deployment, T3’s names A, the pin Hotspot again, on B: the sheet’s Stop sends nothing, and T3 stays', async () => {
    const { made, page, h, v1, t3 } = await treeOnAPageOnB((v1, t3) => [noKeyOf(v1), { ...t3 }])
    expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: false, code: 'tree-stays' })
    expect(made.removed).not.toContain(v1.id)
    expect(crewHas(made, t3.id)).toBe(true)
  })

  it('R3: the same notes, the pin deleted: V1 isn’t asked, T3 stays, and the words say V1’s share is held back by the tree', async () => {
    const { made, page, h, v1, t3 } = await treeOnAPageOnB((v1, t3) => [noKeyOf(v1), { ...t3 }])
    page.crew.setFeatures([], [])
    const out = await page.crew.deleted([h.id])
    expect(made.removed).not.toContain(v1.id)
    expect(crewHas(made, t3.id)).toBe(true)
    expect(out).toMatchObject({ stopped: 0, heldByTree: 1 })
    expect(deletedMarkWords(out)).not.toContain('stopped sharing it')
    expect(deletedMarkWords(out)).toContain('take the tree off first with its own Stop')
  })

  it('R2: T3’s note names no deployment, V1’s names A, on B: deleting the pin doesn’t ask V1, and T3 stays', async () => {
    const { made, page, h, v1, t3 } = await treeOnAPageOnB((v1, t3) => [{ ...v1 }, noKeyOf(t3)])
    page.crew.setFeatures([], [])
    const out = await page.crew.deleted([h.id])
    expect(made.removed).not.toContain(v1.id)
    expect(crewHas(made, t3.id)).toBe(true)
    expect(deletedMarkWords(out) ?? '').not.toContain('stopped sharing it')
  })
})

describe('review of 7f3477b, 1: a note naming no deployment is let go only as a version of the same share', () => {
  it('a separate tree’s note naming none, live on A; on B the pin shared as a hotspot, then moved: B’s list keeps the tree’s note, and deleting the pin says the tree stays', async () => {
    const tree = pin('t1', 'danger-tree')
    const made = await started(setup(), [tree])
    expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
    const t = notesOf(made, tree.id)[0]
    made.crew.stop()
    made.standin.state.crewKey = B
    let h: UserFeature = { ...tree, symbol: 'hotspot' }
    const page = made.reopen([noKeyOf(t)], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
    expect(page.crew.deployment).toBe(B)
    expect((await page.crew.share(h)).ok).toBe(true)
    h = moved(h, 0.002)
    page.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect([...page.store.records.values()].some((r) => r.crewKey === B && r.replaces && r.state === 'sent')).toBe(true)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    page.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    expect(page.store.records.has(t.id)).toBe(true)
    page.crew.setFeatures([], [])
    const out = await page.crew.deleted([h.id])
    expect(out).toMatchObject({ stayed: 1 })
    expect(deletedMarkWords(out)).toContain('danger-tree mark stays')
    expect(crewHas(made, t.id)).toBe(true)
  })
})

describe('review of 7f3477b, 2: a Try again notes the type it sent', () => {
  it('a tree’s share whose answer was lost, the pin then retyped Hotspot: the Try again sends the tree and notes it as one; deleting the pin leaves it with the crew', async () => {
    const tree = pin('t1', 'danger-tree')
    const made = await started(setup(), [tree])
    const passOn = made.raw.share
    let lose = true
    made.raw.share = (item: unknown) => {
      const answer = passOn(item) as Promise<unknown>
      if (!lose) return answer
      answer.catch(() => {})
      return never()
    }
    const first = made.crew.share(tree, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: true, state: 'sending' })
    const note = notesOf(made, tree.id)[0]
    const retyped: UserFeature = { ...tree, symbol: 'hotspot' }
    made.crew.setFeatures([retyped], [])
    lose = false
    expect(await made.crew.share(retyped, made.store.records.get(note.id))).toMatchObject({ ok: true, state: 'sent' })
    expect(made.store.records.get(note.id)).toMatchObject({ symbol: 'danger-tree', state: 'sent' })
    made.crew.setFeatures([], [])
    await made.crew.deleted([tree.id])
    expect(made.removed).not.toContain(note.id)
    expect(crewHas(made, note.id)).toBe(true)
  })
})

describe('review of 7f3477b, 3: only a fresh, whole list that doesn’t carry a note at all lets it go', () => {
  async function t1BesideT3(change: (items: Record<string, unknown>[], t1: ShareRecord, t3: ShareRecord) => Record<string, unknown>[]) {
    const { made, t, t1, t3 } = await treeMoved()
    made.crew.stop()
    const list = made.raw.list
    // Without `replaces` in the list (that is proof of its own that T1 was swapped out): only whether it is carried decides.
    const plain = (items: Record<string, unknown>[]) => items.map(({ replaces: _r, ...i }) => (void _r, i))
    made.raw.list = (ask?: unknown) =>
      (list(ask) as Promise<{ items: Record<string, unknown>[] }>).then((l) => ({ ...l, items: change(plain(l.items), t1, t3) }))
    const page = made.reopen([{ ...t1 }, { ...t3, replaces: MISSING }], [t])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    page.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
    return { page, t1 }
  }

  it('the list carries T1 as waiting: carried, so its note stays', async () => {
    const { page, t1 } = await t1BesideT3((items, t1, t3) => {
      const t3Entry = items.find((i) => i.id === t3.id)
      return t3Entry ? [...items, { ...t3Entry, id: t1.id, state: 'waiting' }] : items
    })
    expect(page.store.records.has(t1.id)).toBe(true)
  })

  it('a list with an item it couldn’t read (not whole): T1’s note stays', async () => {
    const { page, t1 } = await t1BesideT3((items) => [...items, { id: 42, kind: 'mark' }])
    expect(page.store.records.has(t1.id)).toBe(true)
  })

  it('(the same, whole and without T1: T1’s note goes)', async () => {
    const { page, t1 } = await t1BesideT3((items) => items)
    expect(page.store.records.has(t1.id)).toBe(false)
  })
})

// ---- after #62: the later list ----

/** Pin H: an older hotspot share (H1) and a separate, newer danger tree's share (T), both stored with the crew on A. */
async function hotspotBesideTree() {
  const h = pin('h1')
  const t = pin('t1', 'danger-tree')
  const made = await started(setup(), [h, t])
  expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
  await vi.advanceTimersByTimeAsync(5_000)
  expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
  const h1 = notesOf(made, h.id)[0]
  const tree = { ...notesOf(made, t.id)[0], featureId: h.id }
  expect(tree.sharedAt).toBeGreaterThan(h1.sharedAt)
  made.crew.stop()
  return { made, h, h1, tree }
}

async function listCame(page: { crew: CrewSession }) {
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
  page.crew.askList()
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
}

describe('later 1: an older separate hotspot beside a live danger tree (main’s hold kept)', () => {
  it('even with a fresh, whole list showing both stored, the hotspot’s Stop is held and names the tree’s own Stop; the tree’s Stop, then the hotspot’s, take both off', async () => {
    const { made, h, h1, tree } = await hotspotBesideTree()
    const page = made.reopen([{ ...h1 }, { ...tree }], [h])
    await page.crew.start()
    await listCame(page)
    expect(await page.crew.stopShare(h1.id)).toMatchObject({ ok: false, code: 'tree-stays', message: expect.stringContaining('own Stop first') })
    expect(made.removed).toEqual([])
    expect(page.store.records.get(h1.id)?.stopAsked).toBeFalsy()
    expect(await page.crew.stopShare(tree.id)).toMatchObject({ ok: true })
    expect(crewHas(made, tree.id)).toBe(false)
    expect(await page.crew.stopShare(h1.id)).toMatchObject({ ok: true })
    expect(crewHas(made, h1.id)).toBe(false)
  })

  it('after the pin is deleted (its newest share a tree: everything stays), the hotspot’s row is held the same way, and the words name the tree’s own Stop', async () => {
    const { made, h, h1, tree } = await hotspotBesideTree()
    const page = made.reopen([{ ...h1 }, { ...tree }], [h])
    await page.crew.start()
    await listCame(page)
    page.crew.setFeatures([], [])
    await page.crew.deleted([h.id])
    expect(page.crew.mine().some((m) => m.id === h1.id)).toBe(true)
    expect(await page.crew.stopShare(h1.id)).toMatchObject({ ok: false, code: 'tree-stays', message: expect.stringContaining('own Stop first') })
    expect(crewHas(made, h1.id)).toBe(true)
    expect(crewHas(made, tree.id)).toBe(true)
  })

  it('the list carries V1 as stored but the tree only as waiting (T3 queued in the crew app, naming V1): held back, so T3 isn’t cancelled with it', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    made.crew.setFeatures([{ ...h, symbol: 'danger-tree' }], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const t3 = notesOf(made, h.id).find((r) => r.id !== v1.id)!
    expect(t3).toMatchObject({ state: 'waiting', replaces: v1.id })
    made.crew.stop()
    // Signal again, T3 still in the crew app's queue; the list carries no `replaces` (only what is carried decides).
    made.standin.setMode('signal')
    const list = made.raw.list
    made.raw.list = (ask?: unknown) =>
      (list(ask) as Promise<{ items: Record<string, unknown>[] }>).then((l) => ({ ...l, items: l.items.map(({ replaces: _r, ...i }) => (void _r, i)) }))
    const page = made.reopen([{ ...v1 }, { ...t3, replaces: MISSING }], [{ ...h, symbol: 'hotspot' }])
    await page.crew.start()
    await listCame(page)
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false, code: 'tree-stays' })
    expect(made.removed).not.toContain(v1.id)
    made.standin.sendWaiting()
    expect(crewHas(made, t3.id)).toBe(true)
  })

  it('a version the crew no longer has (swapped out by the tree, no link to it here) that a fresh, whole list doesn’t carry: its Stop asks nothing, and its note goes', async () => {
    const { made, h, v1, t3 } = await hotspotThenTree()
    made.crew.stop()
    // Without `replaces` in the list (proof of its own that V1 was swapped out): only whether it is carried decides.
    const list = made.raw.list
    made.raw.list = (ask?: unknown) =>
      (list(ask) as Promise<{ items: Record<string, unknown>[] }>).then((l) => ({ ...l, items: l.items.map(({ replaces: _r, ...i }) => (void _r, i)) }))
    const { replaces: _named, ...unlinked } = t3
    void _named
    const page = made.reopen([{ ...v1 }, unlinked], [{ ...h, symbol: 'hotspot' }])
    await page.crew.start()
    await listCame(page)
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: true })
    expect(made.removed).not.toContain(v1.id)
    expect(page.store.records.has(v1.id)).toBe(false)
    expect(crewHas(made, t3.id)).toBe(true)
  })
})

describe('later 2: never “stopped” while a version is still shared', () => {
  it('V1 stored; V2 queued, then refused by the crew app before the page has read waiting(): a Stop asks V2 (only cleared) and V1 too, and V1 comes off', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    // The page doesn't see the refusal before the Stop.
    const waiting = made.raw.waiting
    made.raw.waiting = () => (waiting() as Promise<{ refused?: unknown }[]>).then((entries) => entries.filter((e) => !e.refused))
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(v2).toMatchObject({ state: 'waiting' })
    made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v2.id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
    made.standin.setMode('signal')
    expect(await made.crew.stopMark(h.id, { byPerson: true, forId: v2.id })).toMatchObject({ ok: true, waiting: 0 })
    expect(made.removed).toEqual([v2.id, v1.id])
    expect(crewHas(made, v1.id)).toBe(false)
    expect(notesOf(made, h.id)).toEqual([])
  })
})

// ---- #81, narrowed: outside the clean case the page does what main does ----

type V2State = 'refused' | 'queued' | 'stored-waiting' | 'gone' | 'silent'
type Entry = 'sheet' | 'row' | 'delete'

/**
 * V1 a danger tree stored on A; V2 a hotspot naming it (as only older notes can hold), in the state given; the page, its
 * notes as given, opened with no list yet, then signal and a Stop (from the sheet, a row, or by deleting the pin).
 */
async function outsideClean(v2s: V2State, entry: Entry, opts: { noKey?: 'v1' | 'v2'; shownB?: boolean; v1Hotspot?: boolean } = {}) {
  const tree = pin('t1', opts.v1Hotspot ? 'hotspot' : 'danger-tree')
  const made = await started(setup(), [tree])
  const sent: Record<string, unknown>[] = []
  const passOn = made.raw.share
  made.raw.share = (item: unknown) => {
    sent.push(JSON.parse(JSON.stringify(item)))
    return passOn(item)
  }
  expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
  const v1 = notesOf(made, tree.id)[0]
  made.crew.stop()
  const h: UserFeature = { ...tree, symbol: 'hotspot' }
  const v2id = '00000000-0000-4000-8000-00000000ff07'
  const first = sent[0] as { geojson: { properties: Record<string, unknown> } }
  const item = { ...first, id: v2id, replaces: v1.id, geojson: { ...first.geojson, properties: { ...first.geojson.properties, type: 'hotspot' } } }
  const shareRaw = made.raw.share as (i: unknown) => Promise<unknown>
  if (v2s === 'refused' || v2s === 'queued' || v2s === 'silent') {
    made.standin.setMode('no-signal')
    await shareRaw(item)
  }
  if (v2s === 'refused')
    made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v2id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
  if (v2s === 'stored-waiting') await shareRaw(item)
  if (v2s === 'silent') made.removeAs.set(v2id, never)
  // The page hasn't read a refusal yet, and has no list before the Stop.
  const waiting = made.raw.waiting
  made.raw.waiting = () => (waiting() as Promise<{ refused?: unknown }[]>).then((entries) => entries.filter((e) => !e.refused))
  made.standin.setMode('no-signal')
  if (opts.shownB) made.standin.state.crewKey = B
  let v2: ShareRecord = { ...v1, id: v2id, symbol: 'hotspot', sharedAt: v1.sharedAt + 1_000, state: v2s === 'gone' || v2s === 'silent' ? 'sending' : 'waiting', replaces: v1.id, fingerprint: markFingerprint(h) }
  let first1: ShareRecord = { ...v1 }
  if (opts.noKey === 'v1') first1 = noKeyOf(first1)
  if (opts.noKey === 'v2') v2 = noKeyOf(v2)
  const page = made.reopen([first1, v2], [h])
  await page.crew.start()
  await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
  made.standin.setMode('signal')
  const before = made.removed.length
  const label = (id: unknown) => (id === v1.id ? 'V1' : id === v2id ? 'V2' : 'other')
  let act: Promise<unknown>
  if (entry === 'sheet') act = page.crew.stopMark(h.id, { byPerson: true, forId: v2id })
  else if (entry === 'row') act = page.crew.stopShare(v2id)
  else {
    page.crew.setFeatures([], [])
    act = page.crew.deleted([h.id])
  }
  await vi.advanceTimersByTimeAsync(11_000)
  const result = await act
  return {
    calls: made.removed.slice(before).map(label),
    result,
    ...(entry === 'delete' ? { words: deletedMarkWords(result as Parameters<typeof deletedMarkWords>[0]) } : {}),
    notes: [...page.store.records.values()].map((r) => `${label(r.id)} ${r.state}`).sort(),
    v1Live: crewHas(made, v1.id),
  }
}

const OUTSIDE_CLEAN: [string, V2State, Entry, { noKey?: 'v1' | 'v2'; shownB?: boolean; v1Hotspot?: boolean }][] = []
for (const v2s of ['refused', 'queued', 'stored-waiting', 'gone', 'silent'] as const)
  for (const entry of ['sheet', 'row', 'delete'] as const) OUTSIDE_CLEAN.push([`${v2s}, ${entry}`, v2s, entry, {}])
for (const [name, o] of [
  ['V1 naming no deployment', { noKey: 'v1' as const }],
  ['V2 naming no deployment', { noKey: 'v2' as const }],
  ['B shown', { shownB: true }],
  ['no tree, V1 naming no deployment', { v1Hotspot: true, noKey: 'v1' as const }],
  ['no tree, V2 naming no deployment', { v1Hotspot: true, noKey: 'v2' as const }],
] as const)
  for (const entry of ['sheet', 'row', 'delete'] as const) OUTSIDE_CLEAN.push([`refused, ${name}, ${entry}`, 'refused', entry, o])

describe('#81 narrowed: a tree below a non-tree newest version, outside the clean case: the calls, outcomes and words are main’s but where they changed on purpose (CHANGED)', () => {
  for (const [name, v2s, entry, o] of OUTSIDE_CLEAN)
    it(name, async () => {
      const got = await outsideClean(v2s, entry, o)
      if (process.env.RECORD_MAIN) {
        console.log(`RECORD ${JSON.stringify(name)}: ${JSON.stringify(got)},`)
        return
      }
      expect(got).toEqual(CHANGED[name] ?? FROM_MAIN[name])
    })

  it('no row takes the tree off or asks its version, and none says stopped while V1 is live but where it says the tree stays', () => {
    const v2sOf = (name: string) => OUTSIDE_CLEAN.find(([n]) => n === name)![1]
    for (const [name] of OUTSIDE_CLEAN) {
      const row = (CHANGED[name] ?? FROM_MAIN[name]) as { calls: string[]; result: Record<string, unknown>; words?: string; v1Live: boolean }
      const tree = !name.includes('no tree')
      // (In "stored-waiting" V2 was stored before the Stop and took V1's place: the tree was off before anything was asked.)
      if (tree && v2sOf(name) !== 'stored-waiting') expect(row, name).toMatchObject({ v1Live: true })
      if (tree) expect(row.calls, name).not.toContain('V1')
      const saidStopped = name.endsWith('delete')
        ? (row.words ?? '').includes('stopped sharing it')
        : row.result.ok === true && (name.endsWith('row') ? row.result.removed === true : !row.result.waiting)
      if (saidStopped && row.v1Live) expect(row.words ?? '', name).toContain('danger-tree mark stays')
    }
  })
})

/**
 * The rows where the page no longer does what main does, as recorded on this branch:
 * - a Stop of the hotspot's version (its sheet, its row, deleting the pin, on the deployment shown or another) never asks
 *   the danger tree's version below it, whatever V2 answered (gone, nothing, or a refused entry cleared): the tree stays
 *   with the crew, its note as it was, and it is said so;
 * - a refused V2 cleared answers `gone` when it names a stored version (§16.9 item 6), so the Stop goes on to V1, the
 *   version with the crew, and takes it off ("no tree"); from another deployment that `gone` proves nothing ("B shown").
 */
const CHANGED: Record<string, unknown> = {
  "refused, sheet": {"calls":["V2"],"result":{"ok":false,"removed":1,"waiting":0,"notConfirmed":0,"held":0,"others":0,"kept":1,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "refused, row": {"calls":["V2"],"result":{"ok":false,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "refused, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":1,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew. Its danger-tree mark stays with the crew, even after your account is deleted, then without your name. To take it off: Layers → Crew → Shared by you.","notes":["V1 sent"],"v1Live":true},
  "queued, sheet": {"calls":["V2"],"result":{"ok":false,"removed":1,"waiting":0,"notConfirmed":0,"held":0,"others":0,"kept":1,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "queued, row": {"calls":["V2"],"result":{"ok":false,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "queued, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":1,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew. Its danger-tree mark stays with the crew, even after your account is deleted, then without your name. To take it off: Layers → Crew → Shared by you.","notes":["V1 sent"],"v1Live":true},
  "gone, sheet": {"calls":["V2"],"result":{"ok":false,"removed":1,"waiting":0,"notConfirmed":0,"held":0,"others":0,"kept":1,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "gone, row": {"calls":["V2"],"result":{"ok":false,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "gone, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":1,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew. Its danger-tree mark stays with the crew, even after your account is deleted, then without your name. To take it off: Layers → Crew → Shared by you.","notes":["V1 sent"],"v1Live":true},
  "silent, sheet": {"calls":["V2"],"result":{"ok":false,"removed":0,"waiting":0,"notConfirmed":1,"held":0,"others":1,"kept":1,"message":"The crew app didn’t answer. Try again in a moment.","code":"no-answer"},"notes":["V1 sent","V2 stopping"],"v1Live":true},
  "silent, row": {"calls":["V2"],"result":{"ok":false,"message":"The crew app didn’t answer. Try again in a moment.","code":"no-answer"},"notes":["V1 sent","V2 stopping"],"v1Live":true},
  "silent, delete": {"calls":["V2"],"result":{"stopped":0,"waiting":0,"notConfirmed":1,"stayed":1,"stayedPending":0},"words":"Deleted here. Stopping sharing it isn’t confirmed, so the crew may still have it. Stop it again: Layers → Crew → Shared by you. Its danger-tree mark stays with the crew, even after your account is deleted, then without your name. To take it off: Layers → Crew → Shared by you.","notes":["V1 sent","V2 stopping"],"v1Live":true},
  "refused, V1 naming no deployment, sheet": {"calls":["V2"],"result":{"ok":false,"removed":1,"waiting":0,"notConfirmed":0,"held":0,"others":0,"kept":1,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "refused, V1 naming no deployment, row": {"calls":["V2"],"result":{"ok":false,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "refused, V1 naming no deployment, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":1,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew. Its danger-tree mark stays with the crew, even after your account is deleted, then without your name. To take it off: Layers → Crew → Shared by you.","notes":["V1 sent"],"v1Live":true},
  "refused, V2 naming no deployment, sheet": {"calls":["V2"],"result":{"ok":false,"removed":1,"waiting":0,"notConfirmed":0,"held":0,"others":0,"kept":1,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "refused, V2 naming no deployment, row": {"calls":["V2"],"result":{"ok":false,"message":"This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.","code":"tree-kept"},"notes":["V1 sent"],"v1Live":true},
  "refused, V2 naming no deployment, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":1,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew. Its danger-tree mark stays with the crew, even after your account is deleted, then without your name. To take it off: Layers → Crew → Shared by you.","notes":["V1 sent"],"v1Live":true},
  "refused, B shown, row": {"calls":["V2"],"result":{"ok":false,"code":"gone","message":"The crew app can’t find it from this deployment. It may still be shared on the one it was made on: stop it from there."},"notes":["V1 sent","V2 sending"],"v1Live":true},
  "refused, B shown, delete": {"calls":["V2"],"result":{"stopped":0,"waiting":0,"notConfirmed":1,"stayed":1,"stayedPending":0},"words":"Deleted here. Stopping sharing it isn’t confirmed, so the crew may still have it. Stop it again: Layers → Crew → Shared by you. Its danger-tree mark stays with the crew, even after your account is deleted, then without your name. To take it off: Layers → Crew → Shared by you.","notes":["V1 sent","V2 sending"],"v1Live":true},
  "refused, no tree, V1 naming no deployment, sheet": {"calls":["V2","V1"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":false},
  "refused, no tree, V1 naming no deployment, row": {"calls":["V2","V1"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":false},
  "refused, no tree, V1 naming no deployment, delete": {"calls":["V2","V1"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":false},
  "refused, no tree, V2 naming no deployment, sheet": {"calls":["V2","V1"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":false},
  "refused, no tree, V2 naming no deployment, row": {"calls":["V2","V1"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":false},
  "refused, no tree, V2 naming no deployment, delete": {"calls":["V2","V1"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":false},
}

/**
 * What main's page code does in each case, recorded by running these same cases on it (d90b4ac); the three “queued” rows
 * recorded again on main 3012db0 with the stand-in under §16.9 item 6's terms as the crew app answered them (V2, a hotspot
 * held naming the live tree V1, answers gone at once; main's page then asks V1 through V1 itself, which takes it off).
 */
const FROM_MAIN: Record<string, unknown> = {
  "refused, sheet": {"calls":["V2"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":true},
  "refused, row": {"calls":["V2"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":true},
  "refused, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":true},
  "queued, sheet": {"calls":["V2","V1"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":false},
  "queued, row": {"calls":["V2","V1"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":false},
  "queued, delete": {"calls":["V2","V1"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":false},
  "stored-waiting, sheet": {"calls":["V2"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":false},
  "stored-waiting, row": {"calls":["V2"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":false},
  "stored-waiting, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":false},
  "gone, sheet": {"calls":["V2","V1"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":false},
  "gone, row": {"calls":["V2","V1"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":false},
  "gone, delete": {"calls":["V2","V1"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":false},
  "silent, sheet": {"calls":["V2","V1"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":false},
  "silent, row": {"calls":["V2","V1"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":false},
  "silent, delete": {"calls":["V2","V1"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":false},
  "refused, V1 naming no deployment, sheet": {"calls":["V2"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":true},
  "refused, V1 naming no deployment, row": {"calls":["V2"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":true},
  "refused, V1 naming no deployment, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":true},
  "refused, V2 naming no deployment, sheet": {"calls":["V2"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":true},
  "refused, V2 naming no deployment, row": {"calls":["V2"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":true},
  "refused, V2 naming no deployment, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":true},
  "refused, B shown, sheet": {"calls":[],"result":{"ok":false,"removed":0,"waiting":0,"notConfirmed":0,"code":"elsewhere","message":"It was shared on another deployment than the one the crew app shows now, so it can’t be stopped from here: go back to that deployment to stop it."},"notes":["V1 sent","V2 sending"],"v1Live":true},
  "refused, B shown, row": {"calls":["V2"],"result":{"ok":true,"removed":true},"notes":["V1 sent"],"v1Live":true},
  "refused, B shown, delete": {"calls":["V2","V1"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":false},
  "refused, no tree, V1 naming no deployment, sheet": {"calls":["V2"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":true},
  "refused, no tree, V1 naming no deployment, row": {"calls":["V2"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":true},
  "refused, no tree, V1 naming no deployment, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":true},
  "refused, no tree, V2 naming no deployment, sheet": {"calls":["V2"],"result":{"ok":true,"removed":2,"waiting":0,"notConfirmed":0,"held":0,"others":0},"notes":[],"v1Live":true},
  "refused, no tree, V2 naming no deployment, row": {"calls":["V2"],"result":{"ok":true,"removed":true},"notes":[],"v1Live":true},
  "refused, no tree, V2 naming no deployment, delete": {"calls":["V2"],"result":{"stopped":1,"waiting":0,"notConfirmed":0,"stayed":0,"stayedPending":0},"words":"Deleted, and stopped sharing it with the crew.","notes":[],"v1Live":true},
}

describe('#81 narrowed: the clean case, and what pins it', () => {
  it('finding 3: a tree’s own Stop, its newest version stored but noted waiting, no list yet: the older version of its own chain isn’t held by the tree being taken off; taken off, said so', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.crew.setFeatures([{ ...h, symbol: 'danger-tree' }], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const t = notesOf(made, h.id).find((r) => r.id !== v1.id)!
    expect(t).toMatchObject({ symbol: 'danger-tree', replaces: v1.id })
    expect(crewHas(made, t.id)).toBe(true)
    made.crew.stop()
    made.standin.setMode('no-signal')
    const tree: UserFeature = { ...h, symbol: 'danger-tree' }
    const page = made.reopen([{ ...v1 }, { ...t, state: 'waiting' }], [tree])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    made.standin.setMode('signal')
    const out = await page.crew.stopMark(h.id, { byPerson: true, forId: t.id })
    expect(out).toMatchObject({ ok: true, waiting: 0 })
    expect(out.code).toBeUndefined()
    // `removed` means every version is off (§16.9 item 6): nothing more is asked.
    expect(made.removed).toEqual([t.id])
    expect(crewHas(made, t.id) || crewHas(made, v1.id)).toBe(false)
    expect([...page.store.records.values()].filter((r) => r.featureId === h.id)).toEqual([])
  })

  it('“not there” needs a list asked after the note last changed: a whole list from before V1 was shared lets nothing go; its Stop is held', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    await askNow(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    // A separate, newer danger tree's share of the same pin (a plain Share: no confirm, nothing named).
    expect((await made.crew.share({ ...h, symbol: 'danger-tree' })).ok).toBe(true)
    const t = notesOf(made, h.id).find((r) => r.id !== v1.id)!
    expect(t).toMatchObject({ symbol: 'danger-tree', state: 'sent' })
    expect(t.replaces).toBeUndefined()
    expect(await made.crew.stopShare(v1.id)).toMatchObject({ ok: false, code: 'tree-stays' })
    expect(made.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
    expect(crewHas(made, v1.id)).toBe(true)
  })

  it('a danger tree retyped here is never sent as a version naming the tree: not followed, the sheet offers no “Share this version”, and a Share or a kind sends it as a new share', async () => {
    const tree = pin('t1', 'danger-tree')
    const made = await started(setup(), [tree])
    const sent: { id: string; replaces?: string }[] = []
    const passOn = made.raw.share
    made.raw.share = (item: unknown) => {
      sent.push(item as { id: string; replaces?: string })
      return passOn(item)
    }
    const passMany = made.raw.shareMany
    if (passMany)
      made.raw.shareMany = (items: unknown) => {
        sent.push(...(items as { id: string; replaces?: string }[]))
        return passMany(items)
      }
    expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
    const t = notesOf(made, tree.id)[0]
    const retyped: UserFeature = { ...tree, symbol: 'hotspot' }
    made.crew.setFeatures([retyped], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.crew.view(retyped)).toMatchObject({ kind: 'shared', retyped: true })
    const { CrewShareSection } = await import('../src/components/CrewShare')
    await act(async () => root.render(createElement(CrewShareSection, { feature: retyped, view: made.crew.view(retyped), session: made.crew, status: made.crew.state.status })))
    expect(button('Share this version')).toBeUndefined()
    await made.crew.share(retyped, undefined, undefined, A)
    await made.crew.shareKind('m:hotspot', A)
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(sent.filter((i) => i.replaces === t.id)).toEqual([])
    expect(crewHas(made, t.id)).toBe(true)
  })
})

describe('#81, last push: the hold worked out as each version is reached; three conditions pinned', () => {
  it('a tree’s own Stop where every version answers gone (all of it already off): V1 (naming no deployment) is asked too; only gone, so never said taken off, the notes go and the list is read again', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.crew.setFeatures([{ ...h, symbol: 'danger-tree' }], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const t = notesOf(made, h.id).find((r) => r.id !== v1.id)!
    expect(t).toMatchObject({ symbol: 'danger-tree', state: 'sent', replaces: v1.id })
    made.crew.stop()
    // All of it is already off the crew's maps.
    expect(await (made.raw.remove as (id: unknown) => Promise<unknown>)(t.id)).toMatchObject({ state: 'removed' })
    expect(crewHas(made, t.id) || crewHas(made, v1.id)).toBe(false)
    made.standin.setMode('no-signal')
    const page = made.reopen([noKeyOf(v1), { ...t }], [{ ...h, symbol: 'danger-tree' }])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.crew.deployment).toBe(A)
    const before = made.removed.length
    const out = await page.crew.stopMark(h.id, { byPerson: true, forId: t.id })
    expect(out).toMatchObject({ ok: false, code: 'tree-gone', message: expect.stringContaining('Nothing was taken off from here') })
    expect(made.removed.slice(before)).toEqual([t.id, v1.id])
    expect([...page.store.records.values()].filter((r) => r.featureId === h.id)).toEqual([])
  })

  it('“not there” only for a note noted as stored: one never confirmed (its share may still arrive), not carried by a fresh, whole list, is held', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    const passOn = made.raw.share
    let lost = true
    made.raw.share = (item: unknown) => (lost ? never() : passOn(item))
    const first = made.crew.share(h, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: true, state: 'sending' })
    const v1 = notesOf(made, h.id)[0]
    lost = false
    // A separate, newer danger tree's share of the same pin (a plain Share: nothing named).
    expect((await made.crew.share({ ...h, symbol: 'danger-tree' })).ok).toBe(true)
    await askNow(made)
    expect(made.store.records.get(v1.id)).toMatchObject({ state: 'sending' })
    expect(await made.crew.stopShare(v1.id)).toMatchObject({ ok: false, code: 'tree-stays' })
    expect(made.store.records.has(v1.id)).toBe(true)
  })

  it('“not there” never from a cut list: a run stopped at its limit proves nothing missing; the Stop is held', async () => {
    const { made: first, h, v1, t3 } = await hotspotThenTree()
    first.crew.stop()
    // The same stand-in, a page of one item, and a run of at most one: the list comes cut.
    first.standin.state.pageSize = 1
    const page = first.reopen([{ ...v1 }, { ...t3, replaces: MISSING }], [{ ...h, symbol: 'hotspot' }], { listRunMax: 1 })
    await page.crew.start()
    await listCame(page)
    expect(page.crew.state.list?.fromServer).toBe(true)
    expect(page.crew.state.list?.cut).toBeGreaterThan(0)
    expect(page.crew.state.list?.items.some((i) => i.id === v1.id)).toBe(false)
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false, code: 'tree-stays' })
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
  })

  it('the walk never goes on after a version noted as stored: its `removed` means every version is off (one ask, as before)', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(v2).toMatchObject({ state: 'sent' })
    made.crew.stop()
    // No waiting() or list() answer yet: V1's note is still beside V2's (nothing has let it go).
    made.raw.waiting = () => never()
    made.raw.list = () => never()
    const page = made.reopen([{ ...v1 }, { ...v2 }], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
    expect(page.crew.deployment).toBe(A)
    expect(page.store.records.has(v1.id)).toBe(true)
    const before = made.removed.length
    expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })).toMatchObject({ ok: true, waiting: 0 })
    expect(made.removed.slice(before)).toEqual([v2.id])
  })
})

// ---- two locks: shareChanged never names a tree it shouldn't; a stale row's Stop asks nothing ----

/** Every item handed to share(), in order. */
function itemsSent(made: ReturnType<typeof setup>) {
  const sent: { id: string; replaces?: string }[] = []
  const passOn = made.raw.share
  made.raw.share = (item: unknown) => {
    sent.push(item as { id: string; replaces?: string })
    return passOn(item)
  }
  return sent
}

describe('lock 1: shareChanged never names a danger tree from a version that isn’t one, nor a tree of a separate share', () => {
  it('a danger tree retyped Hotspot, shareChanged called directly: a new share naming nothing; the tree stays', async () => {
    const tree = pin('t1', 'danger-tree')
    const made = await started(setup(), [tree])
    const sent = itemsSent(made)
    expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
    const t = notesOf(made, tree.id)[0]
    const retyped: UserFeature = { ...tree, symbol: 'hotspot' }
    expect(await made.crew.shareChanged(retyped, t, A)).toMatchObject({ ok: true, state: 'sent' })
    const last = sent[sent.length - 1]
    expect(last.id).not.toBe(t.id)
    expect(last.replaces).toBeUndefined()
    expect(crewHas(made, t.id)).toBe(true)
    expect(crewHas(made, last.id)).toBe(true)
  })

  it('an older hotspot share, a newer separate tree whose Stop went unanswered, the pin moved, then a confirmed Share: a version of the hotspot, never naming the tree; the tree stays', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const sent = itemsSent(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const hs = notesOf(made, h.id)[0]
    await vi.advanceTimersByTimeAsync(5_000)
    // A separate, newer danger tree's share of the same pin (a plain Share: nothing named).
    expect((await made.crew.share({ ...h, symbol: 'danger-tree' })).ok).toBe(true)
    const t = notesOf(made, h.id).find((r) => r.id !== hs.id)!
    expect(t).toMatchObject({ symbol: 'danger-tree', state: 'sent' })
    expect(t.replaces).toBeUndefined()
    // The tree's own Stop goes unanswered.
    made.removeAs.set(t.id, never)
    const stopping = made.crew.stopMark(h.id, { byPerson: true, forId: t.id })
    await vi.advanceTimersByTimeAsync(11_000)
    await stopping
    expect(made.store.records.get(t.id)).toMatchObject({ state: 'stopping' })
    h = moved(h, 0.002)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const last = sent[sent.length - 1]
    expect(last.replaces).toBe(hs.id)
    expect(sent.some((i) => i.replaces === t.id)).toBe(false)
    expect(crewHas(made, t.id)).toBe(true)
  })
})

describe('lock 1, the pin itself a tree now', () => {
  it('an older hotspot share, a newer separate tree whose Stop went unanswered, the pin now a danger tree and moved, a confirmed Share: a version of the hotspot’s share, never naming the separate tree; that tree stays', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const sent = itemsSent(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const hs = notesOf(made, h.id)[0]
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await made.crew.share({ ...h, symbol: 'danger-tree' })).ok).toBe(true)
    const t = notesOf(made, h.id).find((r) => r.id !== hs.id)!
    expect(t.replaces).toBeUndefined()
    made.removeAs.set(t.id, never)
    const stopping = made.crew.stopMark(h.id, { byPerson: true, forId: t.id })
    await vi.advanceTimersByTimeAsync(11_000)
    await stopping
    h = moved({ ...h, symbol: 'danger-tree' }, 0.002)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    expect(sent[sent.length - 1].replaces).toBe(hs.id)
    expect(sent.some((i) => i.replaces === t.id)).toBe(false)
    expect(crewHas(made, t.id)).toBe(true)
  })
})

describe('lock 1, everywhere else as before (main’s choice of what to name)', () => {
  it('a hotspot moved, a confirmed Share: names it', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const sent = itemsSent(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    h = moved(h, 0.002)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    expect(sent[sent.length - 1].replaces).toBe(v1.id)
  })

  it('a danger tree moved, a confirmed Share: a version naming the tree (its own)', async () => {
    let t = pin('t1', 'danger-tree')
    const made = await started(setup(), [t])
    const sent = itemsSent(made)
    expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, t.id)[0]
    t = moved(t, 0.002)
    expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
    expect(sent[sent.length - 1].replaces).toBe(v1.id)
  })

  it('an older hotspot share and a newer separate hotspot share, the pin moved: names the newest (as main does)', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const sent = itemsSent(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await made.crew.share(h)).ok).toBe(true)
    const [, newer] = notesOf(made, h.id).sort((a, b) => a.sharedAt - b.sharedAt)
    h = moved(h, 0.002)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    expect(sent[sent.length - 1].replaces).toBe(newer.id)
  })

  it('shareChanged called directly on the older of two separate hotspot shares: names the newest (main’s choice, not the older share’s own)', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const sent = itemsSent(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await made.crew.share(h)).ok).toBe(true)
    const [older, newer] = notesOf(made, h.id).sort((a, b) => a.sharedAt - b.sharedAt)
    h = moved(h, 0.002)
    expect((await made.crew.shareChanged(h, older, A)).ok).toBe(true)
    expect(sent[sent.length - 1].replaces).toBe(newer.id)
  })

  it('shareChanged called directly, no tree anywhere: names the newest', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const sent = itemsSent(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    h = moved(h, 0.002)
    expect((await made.crew.shareChanged(h, v1, A)).ok).toBe(true)
    expect(sent[sent.length - 1].replaces).toBe(v1.id)
  })
})

describe('lock 2: a row’s Stop for a note this page has just let go asks nothing', () => {
  it('V1 sent, V2 stored and V1’s note let go; V1’s row, drawn before, tapped: nothing asked, said so, and V2 stays', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    expect(made.crew.mine().some((m) => m.id === v1.id)).toBe(true)
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(v2).toMatchObject({ state: 'sent' })
    expect(made.store.records.has(v1.id)).toBe(false)
    const before = made.removed.length
    expect(await made.crew.stopShare(v1.id)).toEqual({ ok: false, code: 'gone', message: 'It isn’t shared here any more.' })
    expect(made.removed.length).toBe(before)
    expect(crewHas(made, v2.id)).toBe(true)
  })

  it('a note let go by the list (its Stop unanswered, then proven gone): its row, drawn before, tapped: nothing asked', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.removeAs.set(v1.id, never)
    const stopping = made.crew.stopShare(v1.id)
    await vi.advanceTimersByTimeAsync(11_000)
    await stopping
    expect(made.store.records.get(v1.id)).toMatchObject({ state: 'stopping' })
    // The crew app did take it off: a whole list without it proves it gone, and the note goes.
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== v1.id)
    await askNow(made)
    expect(made.store.records.has(v1.id)).toBe(false)
    // (A remove asked now would answer, so a wrong one shows as a call, not a wait.)
    made.removeAs.delete(v1.id)
    const before = made.removed.length
    expect(await made.crew.stopShare(v1.id)).toMatchObject({ ok: false, code: 'gone' })
    expect(made.removed.length).toBe(before)
  })

  it('(as before) a list row of the person’s never noted on this phone: its Stop asks remove(id)', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.crew.stop()
    const page = made.reopen([], [h])
    await page.crew.start()
    await listCame(page)
    expect(page.crew.mine().some((m) => m.id === v1.id)).toBe(true)
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: true })
    expect(made.removed).toContain(v1.id)
    expect(crewHas(made, v1.id)).toBe(false)
  })

  it('(as before) a note let go, then a list asked after shows it again: its row’s Stop asks remove(id)', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    const item = { ...made.standin.state.items.find((i) => i.id === v1.id)! }
    expect(await made.crew.stopShare(v1.id)).toMatchObject({ ok: true })
    expect(made.store.records.has(v1.id)).toBe(false)
    // The crew app shows it again (made up): a list asked after the note went carries it.
    made.standin.state.items = [...made.standin.state.items, item]
    await askNow(made)
    expect(made.crew.mine().some((m) => m.id === v1.id)).toBe(true)
    const before = made.removed.length
    expect(await made.crew.stopShare(v1.id)).toMatchObject({ ok: true })
    expect(made.removed.slice(before)).toEqual([v1.id])
  })
})

describe('lock 2: only a note the page held whose share went is remembered', () => {
  for (const code of ['unavailable', 'not-allowed'])
    it(`a live tree with only the list’s row here (no note); its Stop refused (${code}): the next Stop asks again, and takes it off`, async () => {
      const tree = pin('t1', 'danger-tree')
      const made = await started(setup(), [tree])
      expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
      const t = notesOf(made, tree.id)[0]
      made.crew.stop()
      const page = made.reopen([], [tree])
      await page.crew.start()
      await listCame(page)
      expect(page.crew.mine().some((m) => m.id === t.id)).toBe(true)
      made.removeAs.set(t.id, () => Promise.reject({ code, message: 'Stand-in: not now.' }))
      expect(await page.crew.stopShare(t.id)).toMatchObject({ ok: false })
      expect(page.store.records.has(t.id)).toBe(false)
      made.removeAs.delete(t.id)
      const before = made.removed.length
      expect(await page.crew.stopShare(t.id)).toMatchObject({ ok: true })
      expect(made.removed.slice(before)).toEqual([t.id])
      expect(crewHas(made, t.id)).toBe(false)
    })
})

describe('lock 1: no loop between share and shareChanged', () => {
  for (const asTree of [false, true])
    it(`a hotspot shared on A, the page on B, the pin shared there as a tree, then moved${asTree ? ' (as a tree)' : ''}: a Share or shareChanged pinned to A answers crew-changed, nothing sent`, async () => {
      let h = pin('h1')
      const made = await started(setup(), [h])
      const sent = itemsSent(made)
      expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
      const hs = notesOf(made, h.id)[0]
      await moveTo(made, B)
      expect((await made.crew.share({ ...h, symbol: 'danger-tree' }, undefined, undefined, B)).ok).toBe(true)
      h = moved(asTree ? { ...h, symbol: 'danger-tree' } : h, 0.002)
      const count = sent.length
      expect(await made.crew.share(h, undefined, undefined, A)).toMatchObject({ ok: false, code: 'crew-changed' })
      expect(await made.crew.shareChanged(h, hs, A)).toMatchObject({ ok: false, code: 'crew-changed' })
      expect(sent.length).toBe(count)
    })

  it('on one deployment, notes of an older shape (H live and not asked to stop, its tree version T being stopped): the pin a hotspot again and moved, a confirmed Share ends, never naming T', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const sent = itemsSent(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const hs = notesOf(made, h.id)[0]
    made.crew.stop()
    // T, a danger tree naming H, never arrived; its Stop wasn't confirmed; H not marked as asked to stop (as before #57).
    const t: ShareRecord = { ...hs, id: '00000000-0000-4000-8000-00000000ff09', symbol: 'danger-tree', sharedAt: hs.sharedAt + 1_000, state: 'stopping', replaces: hs.id }
    // No list or waiting() answer yet (nothing has settled T's note).
    made.raw.list = () => never()
    made.raw.waiting = () => never()
    const page = made.reopen([{ ...hs }, t], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
    expect(page.crew.deployment).toBe(A)
    h = moved(h, 0.002)
    const out = await page.crew.share(h, undefined, undefined, A)
    expect(out.ok).toBe(true)
    expect(sent.some((i) => i.replaces === t.id)).toBe(false)
  })
})

describe('lock 1: a danger tree pin, no note of the changed share here', () => {
  it('a hotspot shared on A; on B the pin shared as a tree (T), then moved; shareChanged on A’s note, pinned to B: a version naming T, so the crew has one tree, as main', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    const sent = itemsSent(made)
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const hs = notesOf(made, h.id)[0]
    await moveTo(made, B)
    expect((await made.crew.share({ ...h, symbol: 'danger-tree' }, undefined, undefined, B)).ok).toBe(true)
    const t = notesOf(made, h.id).find((r) => r.crewKey === B)!
    expect(t).toMatchObject({ symbol: 'danger-tree', state: 'sent' })
    h = moved({ ...h, symbol: 'danger-tree' }, 0.002)
    expect(await made.crew.shareChanged(h, hs, B)).toMatchObject({ ok: true, state: 'sent' })
    const last = sent[sent.length - 1]
    expect(last.replaces).toBe(t.id)
    expect(crewHas(made, t.id)).toBe(false)
    expect(crewHas(made, last.id)).toBe(true)
  })
})

// ---- §16.9, the crew app's answers: item 9's `replaces`, item 6's changed term ----

/** V1 stored; no signal; `versions` more moves queued (each naming the one before); signal: the last goes. */
async function movedWhileQueued(versions: number, opts: { refuseFirst?: boolean; alone?: boolean } = {}) {
  let h = pin('h1')
  // `alone`: no crew-mates' marks in the made-up crew, and a second pin shared after V1, so a run lists V1 on a page
  // that has more after it.
  const after = pin('h9')
  const made = await started(setup(opts.alone ? { withMarks: false } : {}), opts.alone ? [h, after] : [h])
  expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
  const v1 = notesOf(made, h.id)[0]
  if (opts.alone) expect((await made.crew.share(after, undefined, undefined, A)).ok).toBe(true)
  made.standin.setMode('no-signal')
  const ids: string[] = [v1.id]
  for (let n = 0; n < versions; n++) {
    h = moved(h, 0.001)
    made.crew.setFeatures(opts.alone ? [h, after] : [h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const next = notesOf(made, h.id).find((r) => !ids.includes(r.id))!
    expect(next).toBeDefined()
    ids.push(next.id)
    // The first queued one refused by the crew app (it is never stored).
    if (n === 0 && opts.refuseFirst)
      made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === next.id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
  }
  return { made, h, ids }
}

describe('§16.9 item 9: a mark’s list entry carries the version it actually took the place of', () => {
  it('V3 sent naming V2, V2 never stored (refused): V3 takes V1’s place, and its entry carries `replaces: V1`; V2 is in no list', async () => {
    const { made, ids } = await movedWhileQueued(2, { refuseFirst: true })
    const [v1, v2, v3] = ids
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v3)).toBe(true)
    expect(crewHas(made, v1)).toBe(false)
    const list = (await (made.raw.list as (a?: unknown) => Promise<{ items: { id: string; replaces?: string }[] }>)()).items
    expect(list.find((i) => i.id === v3)?.replaces).toBe(v1)
    expect(list.some((i) => i.id === v2 || i.replaces === v2)).toBe(false)
  })

  it('one longer: V4 naming V3 naming V2, neither stored: V4’s entry carries `replaces: V1`', async () => {
    const { made, ids } = await movedWhileQueued(3)
    const [v1, v2, v3, v4] = ids
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    const list = (await (made.raw.list as (a?: unknown) => Promise<{ items: { id: string; replaces?: string }[] }>)()).items
    expect(list.find((i) => i.id === v4)?.replaces).toBe(v1)
    expect(list.some((i) => [v2, v3].includes(i.id) || (i.replaces !== undefined && [v2, v3].includes(i.replaces)))).toBe(false)
  })

  for (const versions of [2, 3])
    it(`the page: a paged run in which V1 comes first and V${versions + 1} (naming a version never stored) is stored meanwhile and comes at its end: V1 is dropped from the run, and the page’s notes end with V${versions + 1} only`, async () => {
      const { made, h, ids } = await movedWhileQueued(versions, { refuseFirst: true, alone: true })
      const v1 = ids[0]
      const last = ids[ids.length - 1]
      made.standin.setMode('signal')
      made.standin.state.pageSize = 1
      // The swap happens right after the run's page that carries V1.
      const list = made.raw.list
      let swapped = false
      made.raw.list = (ask?: unknown) =>
        (list(ask) as Promise<{ items: { id: string }[] }>).then((page) => {
          if (!swapped && !(ask as { markTypes?: unknown } | undefined)?.markTypes && page.items.some((i) => i.id === v1)) {
            swapped = true
            made.standin.sendWaiting()
          }
          return page
        })
      const pages: string[][] = []
      const listed = made.raw.list
      made.raw.list = (ask?: unknown) =>
        (listed(ask) as Promise<{ items: { id: string }[] }>).then((page) => {
          if (!(ask as { markTypes?: unknown } | undefined)?.markTypes) pages.push(page.items.map((i) => i.id))
          return page
        })
      // Every list the page holds, as it comes.
      const held: string[][] = []
      made.crew.subscribe(() => {
        const ids = (made.crew.state.list?.items ?? []).map((i) => i.id)
        if (held.length === 0 || held[held.length - 1].join() !== ids.join()) held.push(ids)
      })
      made.crew.askList()
      await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 5_000)
      expect(swapped).toBe(true)
      // The run with the swap carried both; the page never holds V1 and its new version together.
      expect(held.some((ids) => ids.includes(last))).toBe(true)
      expect(held.filter((ids) => ids.includes(v1) && ids.includes(last))).toEqual([])
      // The run carried V1 on one page and the new version on a later one.
      const at = pages.findIndex((p) => p.includes(v1))
      expect(at).toBeGreaterThanOrEqual(0)
      expect(pages.slice(at + 1).some((p) => p.includes(last))).toBe(true)
      const items = made.crew.state.list?.items ?? []
      expect(items.some((i) => i.id === last)).toBe(true)
      expect(items.some((i) => i.id === v1)).toBe(false)
      await askNow(made)
      expect(notesOf(made, h.id).filter((r) => !r.refused).map((r) => r.id)).toEqual([last])
    })
})

/** Hotspot V1 shared on A; elsewhere (another phone of theirs) the pin made a danger tree: T, stored in V1's place. */
async function treeReplacedElsewhere() {
  const h = pin('h1')
  const other = pin('h2')
  const made = await started(setup(), [h, other])
  const sent = itemsSent(made)
  expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
  expect((await made.crew.share(other, undefined, undefined, A)).ok).toBe(true)
  const v1 = notesOf(made, h.id)[0]
  const o = notesOf(made, other.id)[0]
  made.crew.stop()
  const first = sent[0] as unknown as { geojson: { properties: Record<string, unknown> } }
  const t = { ...first, id: '00000000-0000-4000-8000-00000000ff0b', replaces: v1.id, crewKey: A, geojson: { ...first.geojson, properties: { ...first.geojson.properties, type: 'danger-tree' } } }
  return { made, h, other, v1, o, t }
}

describe('§16.9 item 6, changed: a type that stays comes off only by remove(id) of that very version, by its maker', () => {

  it('the stand-in: held calls go in the order they were made: remove(V1) held, then V2 naming it: V1 comes off first, and V2 is never stored', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    expect(await (made.raw.remove as (id: unknown) => Promise<unknown>)(v1.id)).toMatchObject({ state: 'waiting' })
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v1.id)).toBe(false)
    expect(notesOf(made, h.id).filter((r) => r.id !== v1.id).every((r) => !crewHas(made, r.id))).toBe(true)
  })

  it('the stand-in, as before: an older version while a plain mark is live: the live one comes off (removed)', async () => {
    const { made, ids } = await movedWhileQueued(1)
    const [v1, v2] = ids
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v2)).toBe(true)
    expect(await (made.raw.remove as (id: unknown) => Promise<unknown>)(v1)).toMatchObject({ state: 'removed' })
    expect(crewHas(made, v2)).toBe(false)
  })

  it('the page: a stale row it holds no note for (V1, the tree now live in its place) answered gone: nothing it holds is dropped, not said stopped, the list is read again, and the tree’s own row shows', async () => {
    const { made, h, other, v1, o, t } = await treeReplacedElsewhere()
    const page = made.reopen([{ ...o }], [h, other])
    await page.crew.start()
    await listCame(page)
    // A list asked just now (its own pace won't ask again for a minute), showing V1.
    page.crew.askList()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(page.crew.mine().some((m) => m.id === v1.id)).toBe(true)
    // T is stored elsewhere; this page's list is from before.
    expect(await (made.raw.share as (i: unknown) => Promise<unknown>)(t)).toMatchObject({ state: 'sent' })
    expect(page.crew.mine().some((m) => m.id === v1.id)).toBe(true)
    const before = made.removed.length
    expect(await page.crew.stopShare(v1.id)).toEqual({
      ok: false,
      code: 'gone',
      message: 'Nothing was taken off: this row is no longer what the crew has. The crew’s list is read again.',
    })
    expect(made.removed.slice(before)).toEqual([v1.id])
    expect(crewHas(made, t.id)).toBe(true)
    expect([...page.store.records.values()].map((r) => r.id)).toEqual([o.id])
    expect(page.crew.state.stopped.some((s) => s.id === v1.id)).toBe(false)
    // Read again soon, sooner than the list's own pace.
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const rows = page.crew.mine()
    expect(rows.some((m) => m.id === v1.id)).toBe(false)
    expect(rows.find((m) => m.id === t.id)).toMatchObject({ symbol: 'danger-tree', state: 'sent' })
  })

  it('the page: #87’s rule beside it: a row tapped just after its note was let go asks nothing', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(made.store.records.has(v1.id)).toBe(false)
    const before = made.removed.length
    expect(await made.crew.stopShare(v1.id)).toEqual({ ok: false, code: 'gone', message: 'It isn’t shared here any more.' })
    expect(made.removed.length).toBe(before)
  })

  it('the page: no read loop: with the list failing, or a second tap answered gone again, the list is asked again at most once a tap, and nothing else is asked', async () => {
    const { made, h, other, v1, o, t } = await treeReplacedElsewhere()
    const page = made.reopen([{ ...o }], [h, other])
    await page.crew.start()
    await listCame(page)
    expect(await (made.raw.share as (i: unknown) => Promise<unknown>)(t)).toMatchObject({ state: 'sent' })
    // From now on the list fails.
    let asks = 0
    made.raw.list = () => {
      asks++
      return Promise.reject({ code: 'unavailable', message: 'Stand-in: not now.' })
    }
    const before = made.removed.length
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false, code: 'gone' })
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const afterFirst = asks
    expect(afterFirst).toBeGreaterThanOrEqual(1)
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false, code: 'gone' })
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(asks - afterFirst).toBeLessThanOrEqual(1)
    expect(made.removed.slice(before)).toEqual([v1.id, v1.id])
    expect([...page.store.records.values()].map((r) => r.id)).toEqual([o.id])
  })
})

// ---- #89, the review: a moved tree whose new version is still queued ----

/** T1 a danger tree, stored on A; with no signal the tree moved: T2, naming T1, queued. */
async function movedTreeQueued() {
  let t = pin('t1', 'danger-tree')
  const made = await started(setup(), [t])
  expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
  const t1 = notesOf(made, t.id)[0]
  made.standin.setMode('no-signal')
  t = moved(t, 0.002)
  made.crew.setFeatures([t], [])
  await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
  const t2 = notesOf(made, t.id).find((r) => r.id !== t1.id)!
  expect(t2).toMatchObject({ symbol: 'danger-tree', state: 'waiting', replaces: t1.id })
  expect(made.standin.state.queue.some((q) => q.id === t2.id && !q.refused)).toBe(true)
  return { made, t, t1, t2 }
}


describe('#89: the stand-in decides a queued remove by item 6 when the queue goes', () => {
  async function queuedRemoveThenSwap(type: string) {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    expect(await (made.raw.remove as (id: unknown) => Promise<unknown>)(v1.id)).toMatchObject({ state: 'waiting' })
    // Meanwhile (from another phone of theirs, with signal) a version is stored in V1's place.
    const item = made.standin.state.items.find((i) => i.id === v1.id)!
    const geojson = item.geojson as { properties: Record<string, unknown> }
    const next = { ...item, id: '00000000-0000-4000-8000-00000000ff0d', replaces: v1.id, geojson: { ...geojson, properties: { ...geojson.properties, type } } }
    made.standin.state.items = [...made.standin.state.items.filter((i) => i.id !== v1.id), next]
    made.standin.state.chains = { ...made.standin.state.chains, [next.id]: made.standin.state.chains[v1.id] }
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(made.standin.state.queue.some((q) => q.id === v1.id)).toBe(false)
    return { made, next }
  }

  it('remove(V1) queued, a danger tree stored in its place meanwhile: when it goes, the tree stays', async () => {
    const { made, next } = await queuedRemoveThenSwap('danger-tree')
    expect(crewHas(made, next.id)).toBe(true)
  })

  it('(as before) the same with a hotspot stored in its place: when it goes, the live one comes off', async () => {
    const { made, next } = await queuedRemoveThenSwap('hotspot')
    expect(crewHas(made, next.id)).toBe(false)
  })
})

describe('#89: item 9 on a direct store', () => {
  it('V3 sent at once, naming V2 that the crew app refused (never stored): its entry carries `replaces: V1`', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    // The page doesn't see the refusal before V3 goes.
    const waiting = made.raw.waiting
    made.raw.waiting = () => (waiting() as Promise<{ refused?: unknown }[]>).then((entries) => entries.filter((e) => !e.refused))
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v2.id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
    made.standin.setMode('signal')
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v3 = notesOf(made, h.id).find((r) => r.replaces === v2.id)!
    expect(v3).toMatchObject({ state: 'sent' })
    const list = (await (made.raw.list as (a?: unknown) => Promise<{ items: { id: string; replaces?: string }[] }>)()).items
    expect(list.find((i) => i.id === v3.id)?.replaces).toBe(v1.id)
  })
})


// ---- #89, part A: a tree's own Stop on the road T1 stored (its answer lost), T2 held ----

/**
 * T1 a danger tree stored on A, its answer lost (noted `sending`); with no signal the tree moved: T2, naming T1, held on
 * the phone. The page reopened with those notes, `status()` not answered yet (never, or after `statusAfterMs`).
 */
async function storedAnswerLostThenMoved(statusAfterMs?: number) {
  const tree = pin('t1', 'danger-tree')
  const made = await started(setup(), [tree])
  const sent: Record<string, unknown>[] = []
  const passOn = made.raw.share
  made.raw.share = (item: unknown) => {
    sent.push(JSON.parse(JSON.stringify(item)))
    return passOn(item)
  }
  expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
  const t1 = notesOf(made, tree.id)[0]
  made.crew.stop()
  made.standin.setMode('no-signal')
  const t2id = '00000000-0000-4000-8000-00000000ff0e'
  expect(await (made.raw.share as (i: unknown) => Promise<unknown>)({ ...sent[0], id: t2id, replaces: t1.id })).toMatchObject({ state: 'waiting' })
  const t2: ShareRecord = { ...t1, id: t2id, sharedAt: t1.sharedAt + 1_000, state: 'waiting', replaces: t1.id }
  const status = made.raw.status
  made.raw.status = () => (statusAfterMs === undefined ? never() : new Promise((done) => setTimeout(() => done(status()), statusAfterMs)))
  const page = made.reopen([{ ...t1, state: 'sending' }, t2], [tree])
  await page.crew.start()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(page.crew.deployment).toBeUndefined()
  return { made, page, tree, t1, t2 }
}



describe('#89, part A: a version let go as stopped keeps the versions on either side one share', () => {
  it('T1 stored (answer lost), two moves offline (T3 held, T2 no longer); a Stop with T3 refused: T2 answers gone and goes, T3 now names T1; the next Stop reaches T1, so nothing is said stopped while it is live', async () => {
    let t = pin('t1', 'danger-tree')
    const made = await started(setup(), [t])
    const passOn = made.raw.share
    let lose = true
    made.raw.share = (item: unknown) => {
      const a = passOn(item) as Promise<unknown>
      if (!lose) return a
      a.catch(() => {})
      return never()
    }
    const first = made.crew.share(t, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    await first
    lose = false
    const t1 = notesOf(made, t.id)[0]
    expect(t1).toMatchObject({ state: 'sending' })
    expect(crewHas(made, t1.id)).toBe(true)
    made.standin.setMode('no-signal')
    const ids = [t1.id]
    for (let n = 0; n < 2; n++) {
      t = moved(t, 0.001)
      made.crew.setFeatures([t], [])
      await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
      ids.push(notesOf(made, t.id).find((r) => !ids.includes(r.id))!.id)
    }
    const [, t2, t3] = ids
    made.removeAs.set(t3, () => Promise.reject({ code: 'unavailable', message: 'Stand-in: not now.' }))
    made.removeAs.set(t1.id, never)
    const stopping = made.crew.stopShare(t3)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await stopping).toMatchObject({ ok: false })
    expect(made.store.records.has(t2)).toBe(false)
    expect(made.store.records.get(t3)).toMatchObject({ replaces: t1.id })
    made.removeAs.delete(t3)
    made.removeAs.delete(t1.id)
    made.standin.setMode('signal')
    const out = await made.crew.stopShare(t3)
    if (out.ok && out.removed) expect(crewHas(made, t1.id)).toBe(false)
    expect(crewHas(made, t1.id)).toBe(false)
  })
})

// ---- §16.9 item 6, as the crew app answered: remove(id) is a Stop of the mark ----

/** A pin of `type` shared on A (V1, stored); `item(type, replaces?)` builds another version of that mark as the page sends it. */
async function markForTerms(type: string) {
  const h = pin('h1', type)
  const made = await started(setup(), [h])
  const sent: Record<string, unknown>[] = []
  const passOn = made.raw.share
  made.raw.share = (it: unknown) => {
    sent.push(JSON.parse(JSON.stringify(it)))
    return passOn(it)
  }
  expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
  const v1 = notesOf(made, h.id)[0]
  made.crew.stop()
  const first = sent[0] as { geojson: { properties: Record<string, unknown> } }
  let n = 0
  const item = (t: string, replaces?: string) => ({
    ...first,
    id: `00000000-0000-4000-8000-0000000002${String(++n).padStart(2, '0')}`,
    ...(replaces ? { replaces } : {}),
    geojson: { ...first.geojson, properties: { ...first.geojson.properties, type: t } },
  })
  const raw = made.raw as unknown as { share: (i: unknown) => Promise<unknown>; remove: (id: unknown) => Promise<unknown>; waiting: () => Promise<{ id: string; action: string }[]> }
  /** Another phone of theirs stores a version of type `t` in place of the live one. */
  const elsewhere = (t: string) => {
    const live = made.standin.state.items.find((i) => made.standin.state.chains[i.id] === made.standin.state.chains[v1.id])!
    const geojson = live.geojson as { properties: Record<string, unknown> }
    const next = { ...live, id: '00000000-0000-4000-8000-0000000002ff', replaces: live.id, geojson: { ...geojson, properties: { ...geojson.properties, type: t } } }
    made.standin.state.items = [...made.standin.state.items.filter((i) => i !== live), next]
    made.standin.state.chains = { ...made.standin.state.chains, [next.id]: made.standin.state.chains[v1.id] }
    return next
  }
  const heldShares = () => made.standin.state.queue.filter((q) => q.action === 'share' && !q.refused)
  return { made, h, v1, item, raw, elsewhere, heldShares }
}

describe('§16.9 item 6, as the crew app answered: remove(id) is a Stop of the mark (the stand-in)', () => {
  it('2: V1 a hotspot, V2 held naming it; remove(V2) with signal: V2 cancelled, V1 taken off, removed', async () => {
    const { made, v1, item, raw, heldShares } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2 = item('hotspot', v1.id)
    expect(await raw.share(v2)).toMatchObject({ state: 'waiting' })
    made.standin.setMode('signal')
    expect(await raw.remove(v2.id)).toMatchObject({ id: v2.id, state: 'removed' })
    expect(heldShares()).toEqual([])
    made.standin.sendWaiting()
    expect(crewHas(made, v1.id) || crewHas(made, v2.id)).toBe(false)
  })

  it('2, 6: with no signal: waiting, the take-off held under the id asked (V2, never V1); V1 comes off when it goes', async () => {
    const { made, v1, item, raw, heldShares } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2 = item('hotspot', v1.id)
    await raw.share(v2)
    expect(await raw.remove(v2.id)).toMatchObject({ id: v2.id, state: 'waiting' })
    const waiting = await raw.waiting()
    expect(waiting.some((e) => e.id === v2.id && e.action === 'remove')).toBe(true)
    expect(waiting.some((e) => e.id === v1.id)).toBe(false)
    expect(heldShares()).toEqual([])
    expect(crewHas(made, v1.id)).toBe(true)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v1.id) || crewHas(made, v2.id)).toBe(false)
  })

  it('3: a new mark held, never sent (it names nothing): cancelled, removed at once', async () => {
    const { made, item, raw, heldShares } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const fresh = item('hotspot')
    expect(await raw.share(fresh)).toMatchObject({ state: 'waiting' })
    expect(await raw.remove(fresh.id)).toMatchObject({ state: 'removed' })
    expect(heldShares()).toEqual([])
  })

  it('4: remove(V3) with V2 and V3 held cancels every held version and takes V1 off; remove(V1) while V2 is held cancels V2 too', async () => {
    const first = await markForTerms('hotspot')
    first.made.standin.setMode('no-signal')
    const v2 = first.item('hotspot', first.v1.id)
    await first.raw.share(v2)
    const v3 = first.item('hotspot', v2.id)
    await first.raw.share(v3)
    first.made.standin.setMode('signal')
    expect(await first.raw.remove(v3.id)).toMatchObject({ state: 'removed' })
    expect(first.heldShares()).toEqual([])
    first.made.standin.sendWaiting()
    expect([first.v1.id, v2.id, v3.id].some((id) => crewHas(first.made, id))).toBe(false)
    const second = await markForTerms('hotspot')
    second.made.standin.setMode('no-signal')
    const w2 = second.item('hotspot', second.v1.id)
    await second.raw.share(w2)
    second.made.standin.setMode('signal')
    expect(await second.raw.remove(second.v1.id)).toMatchObject({ state: 'removed' })
    expect(second.heldShares()).toEqual([])
    second.made.standin.sendWaiting()
    expect(crewHas(second.made, second.v1.id) || crewHas(second.made, w2.id)).toBe(false)
  })

  it('7: a hotspot edited offline, its take-off held: when it goes, whichever version is live then comes off (another phone changed it meanwhile)', async () => {
    const { made, v1, item, raw, elsewhere } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2 = item('hotspot', v1.id)
    await raw.share(v2)
    expect(await raw.remove(v2.id)).toMatchObject({ state: 'waiting' })
    const theirs = elsewhere('hotspot')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, theirs.id)).toBe(false)
  })

  it('8, 11: a tree moved offline: remove(T2) takes T1 off (removed); with another phone’s newer tree stored before the held take-off goes, nothing comes off', async () => {
    const one = await markForTerms('danger-tree')
    one.made.standin.setMode('no-signal')
    const t2 = one.item('danger-tree', one.v1.id)
    await one.raw.share(t2)
    one.made.standin.setMode('signal')
    expect(await one.raw.remove(t2.id)).toMatchObject({ state: 'removed' })
    one.made.standin.sendWaiting()
    expect(crewHas(one.made, one.v1.id) || crewHas(one.made, t2.id)).toBe(false)
    const two = await markForTerms('danger-tree')
    two.made.standin.setMode('no-signal')
    const u2 = two.item('danger-tree', two.v1.id)
    await two.raw.share(u2)
    expect(await two.raw.remove(u2.id)).toMatchObject({ state: 'waiting' })
    const theirs = two.elsewhere('danger-tree')
    two.made.standin.setMode('signal')
    two.made.standin.sendWaiting()
    expect(crewHas(two.made, theirs.id)).toBe(true)
  })

  it('8: an older version while a tree is live: gone, nothing comes off', async () => {
    const { made, v1, raw, elsewhere } = await markForTerms('hotspot')
    const tree = elsewhere('danger-tree')
    await expect(raw.remove(v1.id)).rejects.toMatchObject({ code: 'gone' })
    expect(crewHas(made, tree.id)).toBe(true)
  })

  it('9: V1 a tree, V2 a hotspot held naming it: with signal gone at once, V2 cancelled, the tree stays; with no signal waiting, and nothing comes off when it goes', async () => {
    const one = await markForTerms('danger-tree')
    one.made.standin.setMode('no-signal')
    const v2 = one.item('hotspot', one.v1.id)
    await one.raw.share(v2)
    one.made.standin.setMode('signal')
    await expect(one.raw.remove(v2.id)).rejects.toMatchObject({ code: 'gone' })
    expect(one.heldShares()).toEqual([])
    one.made.standin.sendWaiting()
    expect(crewHas(one.made, one.v1.id)).toBe(true)
    expect(crewHas(one.made, v2.id)).toBe(false)
    const two = await markForTerms('danger-tree')
    two.made.standin.setMode('no-signal')
    const w2 = two.item('hotspot', two.v1.id)
    await two.raw.share(w2)
    expect(await two.raw.remove(w2.id)).toMatchObject({ state: 'waiting' })
    expect(two.heldShares()).toEqual([])
    two.made.standin.setMode('signal')
    two.made.standin.sendWaiting()
    expect(crewHas(two.made, two.v1.id)).toBe(true)
    expect(crewHas(two.made, w2.id)).toBe(false)
  })

  it('10: V1 a hotspot, V2 a tree held naming it: V2 cancelled and V1 taken off: removed with signal; waiting, then off, with none', async () => {
    const one = await markForTerms('hotspot')
    one.made.standin.setMode('no-signal')
    const t2 = one.item('danger-tree', one.v1.id)
    await one.raw.share(t2)
    one.made.standin.setMode('signal')
    expect(await one.raw.remove(t2.id)).toMatchObject({ state: 'removed' })
    expect(crewHas(one.made, one.v1.id)).toBe(false)
    const two = await markForTerms('hotspot')
    two.made.standin.setMode('no-signal')
    const u2 = two.item('danger-tree', two.v1.id)
    await two.raw.share(u2)
    expect(await two.raw.remove(u2.id)).toMatchObject({ state: 'waiting' })
    two.made.standin.setMode('signal')
    two.made.standin.sendWaiting()
    expect(crewHas(two.made, two.v1.id) || crewHas(two.made, u2.id)).toBe(false)
  })

  it('a held version cancelled is no part of the mark from then on: a new version naming it is refused nothing-to-replace', async () => {
    const { made, v1, item, raw } = await markForTerms('danger-tree')
    made.standin.setMode('no-signal')
    const v2 = item('hotspot', v1.id)
    await raw.share(v2)
    made.standin.setMode('signal')
    await expect(raw.remove(v2.id)).rejects.toMatchObject({ code: 'gone' })
    await expect(raw.share(item('hotspot', v2.id))).rejects.toMatchObject({ code: 'nothing-to-replace' })
    expect(crewHas(made, v1.id)).toBe(true)
  })
})

describe('#89, the page under the crew app’s terms', () => {
  it('a tree moved offline (T2 held), Stop with no signal: one call, of T2; on its way off, never said taken off; T1’s note stays on its way off after waiting() is read; with signal both come off, and the notes go', async () => {
    const { made, t, t1, t2 } = await movedTreeQueued()
    const before = made.removed.length
    expect(await made.crew.stopMark(t.id, { byPerson: true, forId: t2.id })).toMatchObject({ ok: true, waiting: 2 })
    expect(made.removed.slice(before)).toEqual([t2.id])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(made.store.records.get(t1.id)).toMatchObject({ state: 'removing' })
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, t1.id) || crewHas(made, t2.id)).toBe(false)
    await askNow(made)
    expect(notesOf(made, t.id)).toEqual([])
  })

  it('the same with signal: T2 asked first and answers removed; both off, said so', async () => {
    const { made, t, t1, t2 } = await movedTreeQueued()
    made.standin.setMode('signal')
    const before = made.removed.length
    expect(await made.crew.stopMark(t.id, { byPerson: true, forId: t2.id })).toMatchObject({ ok: true, waiting: 0 })
    expect(made.removed[before]).toBe(t2.id)
    expect(crewHas(made, t1.id) || crewHas(made, t2.id)).toBe(false)
    expect(notesOf(made, t.id)).toEqual([])
  })

  for (const statusAfterMs of [undefined, 8_000])
    for (const signal of [false, true])
      it(`the road (T1 stored with its answer lost, T2 held), status() ${statusAfterMs === undefined ? 'never answering' : 'answering after 8 s'}, ${signal ? 'with' : 'with no'} signal: never said taken off while a version is live; the crew ends with neither`, async () => {
        const { made, page, tree, t1, t2 } = await storedAnswerLostThenMoved(statusAfterMs)
        if (signal) made.standin.setMode('signal')
        const before = made.removed.length
        const out = await page.crew.stopMark(tree.id, { byPerson: true, forId: t2.id })
        expect(made.removed[before]).toBe(t2.id)
        const saidOff = out.ok && !out.waiting
        if (saidOff) expect(crewHas(made, t1.id) || crewHas(made, t2.id)).toBe(false)
        if (!signal) expect(out).toMatchObject({ ok: true, waiting: 2 })
        made.standin.setMode('signal')
        made.standin.sendWaiting()
        expect(crewHas(made, t1.id) || crewHas(made, t2.id)).toBe(false)
      })

  it('deleting the pin, and the tree kind’s Stop, on that road: nothing asked, both notes kept, the tree said to stay', async () => {
    const { made, page, tree, t1, t2 } = await storedAnswerLostThenMoved()
    const before = made.removed.length
    expect(await page.crew.stopKind('m:danger-tree')).toMatchObject({ stopped: 0, notConfirmed: 0 })
    page.crew.setFeatures([], [])
    const out = await page.crew.deleted([tree.id])
    expect(out).toMatchObject({ stopped: 0, notConfirmed: 0 })
    expect(deletedMarkWords(out) ?? '').not.toContain('stopped sharing')
    expect(made.removed.length).toBe(before)
    expect(page.store.records.has(t1.id) && page.store.records.has(t2.id)).toBe(true)
  })

  it('a refused newest version not read yet, the deployment not known: its remove clears it (gone, proving nothing yet), so T1 is asked next and comes off', async () => {
    const { made, t, t1, t2 } = await movedTreeQueued()
    made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === t2.id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
    made.crew.stop()
    const waiting = made.raw.waiting
    made.raw.waiting = () => (waiting() as Promise<{ refused?: unknown }[]>).then((entries) => entries.filter((e) => !e.refused))
    made.raw.status = () => never()
    made.raw.list = () => never()
    const page = made.reopen([{ ...t1 }, { ...t2 }], [t])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(page.crew.deployment).toBeUndefined()
    made.standin.setMode('signal')
    const before = made.removed.length
    const out = await page.crew.stopMark(t.id, { byPerson: true, forId: t2.id })
    expect(made.removed.slice(before)).toEqual([t2.id, t1.id])
    expect(crewHas(made, t1.id)).toBe(false)
    expect(out).toMatchObject({ ok: true })
  })

  it('9 on the page (older notes: V1 a tree, V2 a hotspot held naming it), the hotspot’s Stop with no signal: on its way, then nothing comes off when it goes; never said taken off, and the tree’s note stays', async () => {
    const { made, h, v1, item, raw } = await markForTerms('danger-tree')
    made.standin.setMode('no-signal')
    const v2item = item('hotspot', v1.id)
    await raw.share(v2item)
    const hot: UserFeature = { ...h, symbol: 'hotspot' }
    const v2: ShareRecord = { ...v1, id: v2item.id, symbol: 'hotspot', sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id, fingerprint: markFingerprint(hot) }
    const page = made.reopen([{ ...v1 }, v2], [hot])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    const out = await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })
    // On its way off: the hotspot's version only; the tree's note isn't marked as being stopped, and the tree is said to stay.
    expect(out).toMatchObject({ ok: true, waiting: 1, kept: 1 })
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v1.id)).toBe(true)
    await listCame(page)
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
    expect(page.crew.state.stopped.some((x) => x.id === v1.id)).toBe(false)
  })
})

// ---- A Stop of another type's version never asks a danger tree's version below it (§16.9 item 6) ----

/** Older notes: V1 a danger tree stored on A; V2 a hotspot held naming it; the page opened on them with no signal. */
async function hotspotHeldOverTree() {
  const { made, h, v1, item, raw } = await markForTerms('danger-tree')
  made.standin.setMode('no-signal')
  const v2item = item('hotspot', v1.id)
  await raw.share(v2item)
  const hot: UserFeature = { ...h, symbol: 'hotspot' }
  const v2: ShareRecord = { ...v1, id: v2item.id, symbol: 'hotspot', sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id, fingerprint: markFingerprint(hot) }
  const page = made.reopen([{ ...v1 }, v2], [hot])
  await page.crew.start()
  await vi.advanceTimersByTimeAsync(5_000)
  return { made, page, hot, v1, v2 }
}

describe('a Stop of a hotspot’s version never asks the danger tree’s version below it', () => {
  async function sheetStop(page: { crew: CrewSession }, hot: UserFeature) {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const draw = () => root.render(createElement(CrewShareSection, { feature: hot, view: page.crew.view(hot), session: page.crew, status: page.crew.state.status }))
    page.crew.subscribe(() => draw())
    await act(async () => draw())
    await tap('Stop sharing', 0)
    await tap('Tap again to stop sharing')
  }

  it('its sheet, with signal: V2 only is asked; the sheet says it isn’t shared any more and the tree is still with the crew (not as a fault); the tree and its note stay, and the list is read again', async () => {
    const { made, page, hot, v1, v2 } = await hotspotHeldOverTree()
    made.standin.setMode('signal')
    const before = made.removed.length
    const lists = () => made.standin.calls.filter((c) => c === 'list').length
    const listsBefore = lists()
    await sheetStop(page, hot)
    expect(made.removed.slice(before)).toEqual([v2.id])
    expect(text()).toContain('This isn’t shared any more. A danger tree of this mark is still with the crew: only that tree’s own Stop takes it off.')
    expect(text()).not.toContain('Taken off for the crew')
    expect(host.querySelector('.crew-message.error')).toBeNull()
    expect(crewHas(made, v1.id)).toBe(true)
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
    expect(page.store.records.has(v2.id)).toBe(false)
    expect(lists()).toBeGreaterThan(listsBefore)
  })

  it('its sheet, with no signal: on its way, the tree said to stay; when it goes, nothing comes off, and the tree’s note never shows as being stopped', async () => {
    const { made, page, hot, v1, v2 } = await hotspotHeldOverTree()
    const before = made.removed.length
    await sheetStop(page, hot)
    expect(made.removed.slice(before)).toEqual([v2.id])
    expect(text()).toContain('Stopping: the crew app does it when it has signal. A danger tree of this mark is still with the crew')
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    await listCame(page)
    expect(crewHas(made, v1.id)).toBe(true)
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
  })

  it('the Stop of the hotspots kind: V2 only is asked, and the tree is said to stay', async () => {
    const { made, page, v1, v2 } = await hotspotHeldOverTree()
    made.standin.setMode('signal')
    const before = made.removed.length
    const out = await page.crew.stopKind('m:hotspot')
    expect(made.removed.slice(before)).toEqual([v2.id])
    expect(out).toMatchObject({ stopped: 1, treesKept: 1 })
    expect(stoppedKindWords(out, 'hotspots')).toContain('A danger tree of one of them is still with the crew. Only a tree’s own Stop takes it off')
    expect(crewHas(made, v1.id)).toBe(true)
  })

  it('the tree’s own row (its note is the tree’s, the hotspot above it in its share): V2 and then V1 are asked, and the tree comes off, as the person asked', async () => {
    const { made, page, v1, v2 } = await hotspotHeldOverTree()
    made.standin.setMode('signal')
    const before = made.removed.length
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: true, removed: true })
    expect(made.removed.slice(before)).toEqual([v2.id, v1.id])
    expect(crewHas(made, v1.id)).toBe(false)
  })

  it('a version above the tree known stored (it took the tree’s place) answering gone: the tree isn’t asked, said only to be perhaps with the crew, and not counted as staying', async () => {
    const tree = pin('t1', 'danger-tree')
    const made = await started(setup(), [tree])
    expect((await made.crew.share(tree, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, tree.id)[0]
    made.crew.stop()
    const hot: UserFeature = { ...tree, symbol: 'hotspot' }
    const v2: ShareRecord = { ...v1, id: '00000000-0000-4000-8000-00000000ff17', symbol: 'hotspot', sharedAt: v1.sharedAt + 1_000, state: 'sent', replaces: v1.id, fingerprint: markFingerprint(hot) }
    made.removeAs.set(v2.id, () => Promise.reject({ code: 'gone', message: 'Stand-in: not there.' }))
    // No list yet, so V1's note (naming no deployment) is still held beside the version that took its place.
    made.raw.list = () => never()
    const page = made.reopen([noKeyOf(v1), v2], [hot])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    const before = made.removed.length
    const out = await page.crew.stopMark(hot.id, { byPerson: true, forId: v2.id })
    expect(made.removed.slice(before)).toEqual([v2.id])
    expect(out).toMatchObject({ ok: false, code: 'tree-kept', message: expect.stringContaining('may still be with the crew') })
    expect(out.kept ?? 0).toBe(0)
    expect(out.keptPending ?? 0).toBe(0)
    expect(page.store.records.get(v1.id)).toMatchObject({ state: 'sent' })
  })
})

// ---- §16.9 item 6, terms 13 to 18 (the crew app's answers), and the stand-in's fixes b and d ----

describe('§16.9 item 6, terms 13 to 18: refused entries, a Stop clearing them, a repeat while a take-off is held (the stand-in)', () => {
  /** V1 stored; with no signal V2 queued naming it, then refused by the server. */
  async function refusedOver(type: string) {
    const t = await markForTerms(type)
    t.made.standin.setMode('no-signal')
    const v2 = t.item(type, t.v1.id)
    await t.raw.share(v2)
    t.made.standin.state.queue = t.made.standin.state.queue.map((q) => (q.id === v2.id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
    return { ...t, v2 }
  }

  for (const type of ['hotspot', 'danger-tree'])
    it(`13, 14, 15 (${type}): a refused entry naming a stored version is cleared at the call and answers gone; nothing stored comes off, no held version is cancelled, no take-off is asked`, async () => {
      const { made, v1, v2, item, raw, heldShares } = await refusedOver(type)
      const v3 = item(type, v1.id)
      await raw.share(v3)
      made.standin.setMode('signal')
      await expect(raw.remove(v2.id)).rejects.toMatchObject({ code: 'gone' })
      expect(made.standin.state.queue.some((q) => q.id === v2.id)).toBe(false)
      expect(heldShares().map((q) => q.id)).toEqual([v3.id])
      expect(made.standin.state.queue.some((q) => q.action === 'remove')).toBe(false)
      expect(crewHas(made, v1.id)).toBe(true)
    })

  it('14: a refused entry naming nothing (a new mark), or only versions refused too: removed', async () => {
    const { made, item, raw } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const n1 = item('hotspot')
    await raw.share(n1)
    const n2 = item('hotspot', n1.id)
    await raw.share(n2)
    made.standin.state.queue = made.standin.state.queue.map((q) => ({ ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } }))
    expect(await raw.remove(n2.id)).toMatchObject({ state: 'removed' })
  })

  it('17: a Stop through a held version clears the mark’s refused entries at the call; once decided, waiting() holds nothing of the mark', async () => {
    const { made, v1, v2, item, raw } = await refusedOver('hotspot')
    const v3 = item('hotspot', v1.id)
    await raw.share(v3)
    expect(await raw.remove(v3.id)).toMatchObject({ state: 'waiting' })
    expect(made.standin.state.queue.some((q) => q.id === v2.id)).toBe(false)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(await raw.waiting()).toEqual([])
    expect(crewHas(made, v1.id)).toBe(false)
  })

  it('18: a repeat while a take-off is held, through the id asked or the live version: waiting, nothing added; the outcome once', async () => {
    const { made, v1, item, raw } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2 = item('hotspot', v1.id)
    await raw.share(v2)
    expect(await raw.remove(v2.id)).toMatchObject({ state: 'waiting' })
    expect(await raw.remove(v2.id)).toMatchObject({ id: v2.id, state: 'waiting' })
    expect(await raw.remove(v1.id)).toMatchObject({ id: v1.id, state: 'waiting' })
    expect((await raw.waiting()).filter((e) => e.action === 'remove').map((e) => e.id)).toEqual([v2.id])
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v1.id)).toBe(false)
  })

  it('18: a repeat through a version that couldn’t itself take the mark off (a hotspot’s over a live tree, or an older one): gone, and the held take-off stands', async () => {
    const { made, v1, item, raw } = await markForTerms('danger-tree')
    made.standin.setMode('no-signal')
    const v2 = item('hotspot', v1.id)
    await raw.share(v2)
    expect(await raw.remove(v2.id)).toMatchObject({ state: 'waiting' })
    await expect(raw.remove(v2.id)).rejects.toMatchObject({ code: 'gone' })
    expect((await raw.waiting()).filter((e) => e.action === 'remove').map((e) => e.id)).toEqual([v2.id])
    const second = await markForTerms('hotspot')
    second.made.standin.setMode('no-signal')
    const w2 = second.item('hotspot', second.v1.id)
    await second.raw.share(w2)
    expect(await second.raw.remove(w2.id)).toMatchObject({ state: 'waiting' })
    const theirs = second.elsewhere('hotspot')
    await expect(second.raw.remove(second.v1.id)).rejects.toMatchObject({ code: 'gone' })
    expect((await second.raw.waiting()).filter((e) => e.action === 'remove').map((e) => e.id)).toEqual([w2.id])
    second.made.standin.setMode('signal')
    second.made.standin.sendWaiting()
    expect(crewHas(second.made, theirs.id)).toBe(false)
  })

  it('b: a held tree version rests on what it names, not on what is live when it is held: with another phone’s T9 stored over T1, a Stop through T2 (or T3 naming T2) takes nothing off', async () => {
    for (const via of ['T2', 'T3'] as const)
      for (const signal of [true, false]) {
        const { made, v1, item, raw, elsewhere } = await markForTerms('danger-tree')
        const t9 = elsewhere('danger-tree')
        made.standin.setMode('no-signal')
        const t2 = item('danger-tree', v1.id)
        await raw.share(t2)
        let asked = t2.id
        if (via === 'T3') {
          const t3 = item('danger-tree', t2.id)
          await raw.share(t3)
          asked = t3.id
        }
        if (signal) {
          made.standin.setMode('signal')
          await expect(raw.remove(asked), `${via}, signal`).rejects.toMatchObject({ code: 'gone' })
        } else {
          expect(await raw.remove(asked), `${via}, no signal`).toMatchObject({ state: 'waiting' })
          made.standin.setMode('signal')
          made.standin.sendWaiting()
        }
        expect(crewHas(made, t9.id), `${via}, ${signal}`).toBe(true)
      }
  })

  it('8: a tree moved twice offline (T3 held naming T2, held naming T1): a Stop through T3 takes T1 off, with signal or when it goes', async () => {
    for (const signal of [true, false]) {
      const { made, v1, item, raw } = await markForTerms('danger-tree')
      made.standin.setMode('no-signal')
      const t2 = item('danger-tree', v1.id)
      await raw.share(t2)
      const t3 = item('danger-tree', t2.id)
      await raw.share(t3)
      if (signal) {
        made.standin.setMode('signal')
        expect(await raw.remove(t3.id)).toMatchObject({ state: 'removed' })
      } else {
        expect(await raw.remove(t3.id)).toMatchObject({ state: 'waiting' })
        made.standin.setMode('signal')
        made.standin.sendWaiting()
      }
      expect(crewHas(made, v1.id), String(signal)).toBe(false)
    }
  })

  it('d: sharing again under an id whose take-off is held is refused, and the take-off stays', async () => {
    const { made, v1, item, raw } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2 = item('hotspot', v1.id)
    await raw.share(v2)
    expect(await raw.remove(v2.id)).toMatchObject({ state: 'waiting' })
    await expect(raw.share(v2)).rejects.toMatchObject({ code: 'not-valid' })
    expect((await raw.waiting()).map((e) => [e.id, e.action])).toEqual([[v2.id, 'remove']])
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v1.id) || crewHas(made, v2.id)).toBe(false)
  })

  it('a Stop through an older version while a tree is live cancels nothing held of the mark', async () => {
    const { made, v1, item, raw, elsewhere, heldShares } = await markForTerms('hotspot')
    const tree = elsewhere('danger-tree')
    made.standin.setMode('no-signal')
    const v3 = item('hotspot', tree.id)
    await raw.share(v3)
    made.standin.setMode('signal')
    await expect(raw.remove(v1.id)).rejects.toMatchObject({ code: 'gone' })
    expect(heldShares().map((q) => q.id)).toEqual([v3.id])
    expect(crewHas(made, tree.id)).toBe(true)
  })

  it('a Stop with signal marks the mark stopped: a new version naming it is refused nothing-to-replace', async () => {
    const { made, v1, item, raw } = await markForTerms('hotspot')
    expect(await raw.remove(v1.id)).toMatchObject({ state: 'removed' })
    await expect(raw.share(item('hotspot', v1.id))).rejects.toMatchObject({ code: 'nothing-to-replace' })
    expect(crewHas(made, v1.id)).toBe(false)
  })
})

describe('blocker 1 of the fourth review: a danger tree is never said taken off on gone', () => {
  /** T1 stored on A; the same person's other phone stores T9 over it; with `held`, this phone holds T2 naming T1. */
  async function treeReplacedElsewhereNow(held: boolean) {
    const { made, h, v1, item, raw, elsewhere } = await markForTerms('danger-tree')
    const t9 = elsewhere('danger-tree')
    made.standin.setMode('no-signal')
    let t2: ShareRecord | undefined
    if (held) {
      const t2item = item('danger-tree', v1.id)
      await raw.share(t2item)
      t2 = { ...v1, id: t2item.id, sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id }
    }
    const page = made.reopen([{ ...v1 }, ...(t2 ? [t2] : [])], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    return { made, page, h, v1, t2, t9 }
  }

  for (const held of [false, true])
    for (const entry of ['sheet', 'row'] as const)
      it(`T1${held ? ' and a held T2' : ''}, T9 stored over it from another phone, ${entry}: every id gone, never said taken off; the list is read again`, async () => {
        const { made, page, h, v1, t2, t9 } = await treeReplacedElsewhereNow(held)
        made.standin.setMode('signal')
        const lists = () => made.standin.calls.filter((c) => c === 'list').length
        const before = made.removed.length
        const listsBefore = lists()
        const out = entry === 'sheet' ? await page.crew.stopMark(h.id, { byPerson: true, forId: (t2 ?? v1).id }) : await page.crew.stopShare((t2 ?? v1).id)
        expect(made.removed.slice(before)).toEqual(t2 ? [t2.id, v1.id] : [v1.id])
        expect(out).toMatchObject({ ok: false, code: 'tree-gone' })
        // Never in the "Stopped sharing" rows either.
        expect(page.crew.state.stopped.some((s) => s.id === v1.id || s.id === t2?.id)).toBe(false)
        expect(crewHas(made, t9.id)).toBe(true)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(lists()).toBeGreaterThan(listsBefore)
      })

  it('the tree’s sheet says so, never “Taken off for the crew”', async () => {
    const { made, page, h } = await treeReplacedElsewhereNow(false)
    made.standin.setMode('signal')
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const draw = () => root.render(createElement(CrewShareSection, { feature: h, view: page.crew.view(h), session: page.crew, status: page.crew.state.status }))
    page.crew.subscribe(() => draw())
    await act(async () => draw())
    await tap('Take it off for the crew', 0)
    await tap('Tap again: off for everyone')
    expect(text()).toContain('Nothing was taken off from here: this phone’s share of the tree is gone.')
    expect(text()).not.toContain('Taken off for the crew')
  })

  for (const listSilent of [false, true])
    it(`with no signal and T2 held: on its way at first; once the queue has gone (nothing came off), a second Stop isn’t said taken off either (${listSilent ? 'no list: the notes stay on their way off' : 'the list lets the notes go'})`, async () => {
      const { made, page, h, v1, t2, t9 } = await treeReplacedElsewhereNow(true)
      if (listSilent) made.raw.list = () => never()
      expect(await page.crew.stopMark(h.id, { byPerson: true, forId: t2!.id })).toMatchObject({ ok: true, waiting: 2 })
      made.standin.setMode('signal')
      made.standin.sendWaiting()
      expect(crewHas(made, t9.id)).toBe(true)
      await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
      if (listSilent) {
        // The take-off left waiting(): nothing new is said until a list from the server comes (§16.9 item 6).
        expect(page.store.records.get(t2!.id)?.state).toBe('removing')
        expect(page.store.records.get(v1.id)?.state).toBe('removing')
        // Its take-off was on its way (as far as the page can tell): this Stop took nothing off, and the notes stay.
        expect(await page.crew.stopMark(h.id, { byPerson: true, forId: t2!.id })).toMatchObject({ ok: false, code: 'took-nothing' })
        expect(page.store.records.get(v1.id)?.state).toBe('stopping')
      } else {
        expect([...page.store.records.values()]).toEqual([])
        expect(await page.crew.stopMark(h.id, { byPerson: true })).toMatchObject({ ok: false })
      }
      expect(crewHas(made, t9.id)).toBe(true)
    })
})

describe('blocker 2 of the fourth review: a hotspot whose newest version was refused, unread, stopped before status() and waiting() answer', () => {
  /** V1 stored; moved with no signal (V2 held), V2 refused, the page not having read it; reopened with status() and waiting() silent (or late). */
  async function refusedUnread(lateMs?: number) {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    expect(v2).toMatchObject({ state: 'waiting' })
    made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v2.id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
    made.crew.stop()
    const late = <T,>(f: () => Promise<T>) => () => (lateMs === undefined ? (never() as Promise<T>) : new Promise<T>((ok) => setTimeout(() => ok(f()), lateMs)))
    made.raw.status = late(made.raw.status as () => Promise<unknown>)
    made.raw.waiting = late(made.raw.waiting as () => Promise<unknown>)
    const page = made.reopen([{ ...v1 }, { ...v2 }], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(1_000)
    made.standin.setMode('signal')
    return { made, page, h, v1, v2 }
  }

  for (const lateMs of [undefined, 8_000])
    for (const entry of ['sheet', 'row', 'kind', 'delete'] as const)
      it(`${entry}, status() and waiting() ${lateMs ? 'late' : 'never answering'}: V2 (cleared: gone), then V1 asked; said stopped only with V1 off`, async () => {
        const { made, page, h, v1, v2 } = await refusedUnread(lateMs)
        const before = made.removed.length
        let saidStopped: boolean
        if (entry === 'sheet') {
          const out = await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })
          saidStopped = out.ok && !out.waiting
        } else if (entry === 'row') {
          const out = await page.crew.stopShare(v2.id)
          saidStopped = out.ok && !!out.removed
        } else if (entry === 'kind') {
          const out = await page.crew.stopKind('m:hotspot')
          saidStopped = out.stopped > 0
        } else {
          page.crew.setFeatures([], [])
          const out = await page.crew.deleted([h.id])
          saidStopped = (deletedMarkWords(out) ?? '').includes('stopped sharing')
        }
        expect(made.removed.slice(before)).toEqual([v2.id, v1.id])
        expect(crewHas(made, v1.id)).toBe(false)
        expect(saidStopped).toBe(true)
      })
})

describe('term 18 on the page: a second Stop while the take-off is held', () => {
  it('a hotspot moved offline and stopped (waiting), stopped again before it goes: still on its way, never said stopped while V1 is live', async () => {
    const { made, h, v1, item, raw } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2item = item('hotspot', v1.id)
    await raw.share(v2item)
    const v2: ShareRecord = { ...v1, id: v2item.id, sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id }
    const page = made.reopen([{ ...v1 }, v2], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })).toMatchObject({ ok: true, waiting: 2 })
    const out = await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })
    expect(out.ok && !out.waiting).toBe(false)
    expect(crewHas(made, v1.id)).toBe(true)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v1.id)).toBe(false)
  })
})

describe('reconcile(): a held remove stands for its own share only', () => {
  it('a version whose share entry left the queue unsent is not confirmed, though a newer version of its share is held to be shared', async () => {
    const { made, h, v1, item, raw } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2item = item('hotspot', v1.id)
    await raw.share(v2item)
    const v3item = item('hotspot', v2item.id)
    await raw.share(v3item)
    // V2's entry was skipped by V3's (the stand-in keeps one held version a mark): V2 waits no more.
    expect(made.standin.state.queue.map((q) => q.id)).toEqual([v3item.id])
    const v2: ShareRecord = { ...v1, id: v2item.id, sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id }
    const v3: ShareRecord = { ...v1, id: v3item.id, sharedAt: v1.sharedAt + 2_000, state: 'waiting', replaces: v2item.id }
    const page = made.reopen([{ ...v1 }, v2, v3], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(page.store.records.get(v2.id)?.state).toBe('sending')
  })

  for (const tOnList of [true, false])
    it(`a note of another share of the pin on its way off, its remove no longer held, a remove of the pin’s other share held: ${tOnList ? 'the list from the server still carries it: not confirmed off' : 'the list from the server lacks it: its note goes'}`, async () => {
      const { made, retyped, t, h } = await treeBesideHotspot()
      made.crew.stop()
      made.standin.setMode('no-signal')
      // H's take-off held under its id; T's note says on its way off, but nothing of T is held.
      expect(await (made.raw.remove as (id: unknown) => Promise<unknown>)(h.id)).toMatchObject({ state: 'waiting' })
      if (!tOnList) made.standin.state.items = made.standin.state.items.filter((i) => i.id !== t.id)
      const page = made.reopen([{ ...t, state: 'removing' }, { ...h, state: 'removing' }], [retyped])
      // Signal back (H's take-off still held: the queue hasn't gone), so the list is the server's.
      made.standin.setMode('signal')
      await page.crew.start()
      await listCame(page)
      await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 2 * STATUS_EVERY_MS)
      // H's held take-off doesn't stand for T.
      expect(page.store.records.get(h.id)?.state).toBe('removing')
      if (tOnList) expect(page.store.records.get(t.id)?.state).toBe('stopping')
      else expect(page.store.records.has(t.id)).toBe(false)
    })
})

describe('a hotspot whose mark another phone of theirs stored as a danger tree since', () => {
  it('its Stop (gone: off, §16.9 item 6) says only that it isn’t shared any more, never that this Stop took it off or that the crew no longer gets the mark; the list is read again', async () => {
    const { made, h, v1, elsewhere } = await markForTerms('hotspot')
    const tree = elsewhere('danger-tree')
    const page = made.reopen([{ ...v1 }], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    const lists = () => made.standin.calls.filter((c) => c === 'list').length
    const listsBefore = lists()
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const draw = () => root.render(createElement(CrewShareSection, { feature: h, view: page.crew.view(h), session: page.crew, status: page.crew.state.status }))
    page.crew.subscribe(() => draw())
    await act(async () => draw())
    await tap('Stop sharing', 0)
    await tap('Tap again to stop sharing')
    expect(text()).toContain('This hotspot mark isn’t shared any more. What the crew has shows in Layers → Crew → Shared by you.')
    expect(text()).not.toContain('Stopped sharing')
    expect(page.crew.state.stopped.some((x) => x.id === v1.id)).toBe(false)
    expect(crewHas(made, tree.id)).toBe(true)
    expect(lists()).toBeGreaterThan(listsBefore)
  })
})

// ---- §16.9 item 6, terms 19 to 24: a held take-off's outcome, the list's word, a take-off refused when carried out ----

describe('terms 19 to 23 (the stand-in)', () => {
  /** V1 stored; with no signal V2 held naming it, and its Stop held (waiting). */
  async function takeOffHeld(type = 'hotspot') {
    const t = await markForTerms(type)
    t.made.standin.setMode('no-signal')
    const v2 = t.item(type, t.v1.id)
    await t.raw.share(v2)
    expect(await t.raw.remove(v2.id)).toMatchObject({ state: 'waiting' })
    return { ...t, v2 }
  }

  it('19, 21: carried out and removed, the entry leaves waiting() and the change event fires; a list answered from the phone right after doesn’t carry the mark', async () => {
    const { made, v1, raw } = await takeOffHeld()
    let events = 0
    made.target.addEventListener('carmanahcrewchange', () => void events++)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(await raw.waiting()).toEqual([])
    expect(events).toBeGreaterThan(0)
    made.standin.setMode('no-signal')
    const list = (await (made.raw.list as () => Promise<{ fromServer?: boolean; items: { id: string }[] }>)())
    expect(list.items.some((i) => i.id === v1.id)).toBe(false)
  })

  it('19, 21: carried out and gone (a newer tree stored from another phone), the entry leaves too; the kept copy is unchanged', async () => {
    const { made, raw, elsewhere } = await takeOffHeld('danger-tree')
    const t9 = elsewhere('danger-tree')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(await raw.waiting()).toEqual([])
    made.standin.setMode('no-signal')
    const list = (await (made.raw.list as () => Promise<{ items: { id: string }[] }>)())
    expect(list.items.some((i) => i.id === t9.id)).toBe(true)
  })

  it('22, 23: refused when carried out, it stays in waiting() as a remove entry with the refusal, under the first id asked; remove(id) clears it, asks nothing, answers gone; a new Stop through V1 takes it off', async () => {
    const { made, v1, v2, raw } = await takeOffHeld()
    expect(await raw.remove(v1.id)).toMatchObject({ state: 'waiting' })
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    const entries = (await raw.waiting()) as { id: string; action: string; refused?: unknown }[]
    expect(entries.map((e) => [e.id, e.action, !!e.refused])).toEqual([[v2.id, 'remove', true]])
    expect(crewHas(made, v1.id)).toBe(true)
    await expect(raw.remove(v2.id)).rejects.toMatchObject({ code: 'gone' })
    expect(await raw.waiting()).toEqual([])
    expect(crewHas(made, v1.id)).toBe(true)
    expect(await raw.remove(v1.id)).toMatchObject({ state: 'removed' })
    expect(crewHas(made, v1.id)).toBe(false)
  })
})

describe('terms 17 and 22 (the stand-in): a new Stop while a refused take-off is still in waiting()', () => {
  it('through V1, with signal: the refused entry is cleared at the call, and V1 is taken off (removed)', async () => {
    const { made, v1, item, raw } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2 = item('hotspot', v1.id)
    await raw.share(v2)
    expect(await raw.remove(v2.id)).toMatchObject({ state: 'waiting' })
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(((await raw.waiting()) as { refused?: unknown }[]).filter((e) => e.refused)).toHaveLength(1)
    expect(await raw.remove(v1.id)).toMatchObject({ state: 'removed' })
    expect(await raw.waiting()).toEqual([])
    expect(crewHas(made, v1.id)).toBe(false)
  })
})

describe('term 20 on the page: when a take-off it was waiting on leaves waiting(), the list first', () => {
  /** A hotspot moved offline and stopped (waiting); the page holds both notes on their way off. */
  async function stoppedOffline() {
    const { made, h, v1, item, raw } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2item = item('hotspot', v1.id)
    await raw.share(v2item)
    const v2: ShareRecord = { ...v1, id: v2item.id, sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id }
    const page = made.reopen([{ ...v1 }, v2], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })).toMatchObject({ ok: true, waiting: 2 })
    return { made, page, h, v1, v2 }
  }

  it('carried out with signal: nothing new said until a list from the server comes; then the notes go, said as nothing (never “Stopped sharing” for a Stop that went later)', async () => {
    const { made, page, v1, v2 } = await stoppedOffline()
    const list = made.raw.list
    let hold = true
    made.raw.list = (ask?: unknown) => (hold ? never() : (list(ask) as Promise<unknown>))
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(page.store.records.get(v1.id)?.state).toBe('removing')
    expect(page.store.records.get(v2.id)?.state).toBe('removing')
    hold = false
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 2 * STATUS_EVERY_MS)
    expect(page.store.records.has(v1.id) || page.store.records.has(v2.id)).toBe(false)
    expect(page.crew.state.stopped.some((s) => s.id === v1.id || s.id === v2.id)).toBe(false)
    expect(crewHas(made, v1.id)).toBe(false)
  })

  it('with only a list answered from the phone after it, nothing new is said: the notes stay on their way off', async () => {
    const { made, page, v1 } = await stoppedOffline()
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    made.standin.setMode('no-signal')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 2 * STATUS_EVERY_MS)
    expect(page.store.records.get(v1.id)?.state).toBe('removing')
  })

  it('a take-off refused when carried out: its words on the sheet, cleared with remove(id) (gone), the notes not left on their way off but not confirmed (Stop again); Stop again takes it off and the words go', async () => {
    const { made, page, h, v1, v2 } = await stoppedOffline()
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v1.id)).toBe(true)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 3 * STATUS_EVERY_MS)
    expect(await (made.raw.waiting as () => Promise<unknown[]>)()).toEqual([])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(page.store.records.get(v1.id)?.state).toBe('stopping')
    expect(page.store.records.get(v2.id)?.state).toBe('stopping')
    expect(page.store.records.get(v2.id)?.refused).toBeUndefined()
    expect(page.crew.view(h)).toMatchObject({ kind: 'shared', stopRefused: 'Stand-in: not taken off.' })
    const { CrewShareSection } = await import('../src/components/CrewShare')
    await act(async () => root.render(createElement(CrewShareSection, { feature: h, view: page.crew.view(h), session: page.crew, status: page.crew.state.status })))
    expect(text()).toContain('Not taken off: the crew app refused it. Stand-in: not taken off.')
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: true, removed: true })
    expect(crewHas(made, v1.id)).toBe(false)
    expect(page.crew.view(h)).not.toHaveProperty('stopRefused')
  })

  it('24: a hotspot’s row whose every version answers gone reads that it isn’t shared any more, never “Stopped.”', async () => {
    const { made, v1 } = await markForTerms('hotspot')
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== v1.id)
    const page = made.reopen([{ ...v1 }], [])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: true, removed: true, gone: true })
  })
})

// ---- pass 5 on e9bffd2 ----

describe('pass 5, blocker 1: a refused take-off’s words end once the mark is taken off', () => {
  for (const type of ['hotspot', 'danger-tree'])
    it(`${type}: refused, then stopped from the row the list shows (removed): the sheet no longer says “Not taken off”`, async () => {
      const { made, h, v1, item, raw } = await markForTerms(type)
      made.standin.setMode('no-signal')
      const v2item = item(type, v1.id)
      await raw.share(v2item)
      const v2: ShareRecord = { ...v1, id: v2item.id, sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id }
      const page = made.reopen([{ ...v1 }, v2], [h])
      await page.crew.start()
      await vi.advanceTimersByTimeAsync(5_000)
      await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })
      made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
      made.standin.setMode('signal')
      made.standin.sendWaiting()
      await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 3 * STATUS_EVERY_MS)
      expect(page.crew.view(h)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
      expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: true, removed: true })
      await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 2 * STATUS_EVERY_MS)
      expect(crewHas(made, v1.id)).toBe(false)
      expect(page.crew.view(h)).not.toHaveProperty('stopRefused')
      const { CrewShareSection } = await import('../src/components/CrewShare')
      await act(async () => root.render(createElement(CrewShareSection, { feature: h, view: page.crew.view(h), session: page.crew, status: page.crew.state.status })))
      expect(text()).not.toContain('Not taken off')
    })
})

describe('pass 5, blocker 2: a take-off on its way that gets only gone is never said off', () => {
  for (const waitingSilent of [false, true])
    it(`a hotspot stopped with no signal, the take-off refused when carried out, Stop again before waiting() is read${waitingSilent ? ' (waiting() silent)' : ''}: this Stop took nothing off, V1 still live`, async () => {
      const { made, h, v1 } = await markForTerms('hotspot')
      const page = made.reopen([{ ...v1 }], [h])
      made.standin.setMode('no-signal')
      await page.crew.start()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 1 })
      if (waitingSilent) made.raw.waiting = () => never()
      made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
      made.standin.setMode('signal')
      made.standin.sendWaiting()
      const row = await page.crew.stopShare(v1.id)
      expect(row).toMatchObject({ ok: false, message: expect.stringContaining('This Stop took nothing off') })
      expect(crewHas(made, v1.id)).toBe(true)
      expect(page.crew.state.stopped.some((x) => x.id === v1.id)).toBe(false)
    })
})

describe('pass 5, a: a hotspot answered only gone (another phone’s tree of the mark live) is never said stopped', () => {
  async function hotspotUnderTree() {
    const { made, h, v1, elsewhere } = await markForTerms('hotspot')
    const tree = elsewhere('danger-tree')
    const page = made.reopen([{ ...v1 }], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    return { made, page, h, v1, tree }
  }

  it('the hotspots kind’s Stop: counted as not shared any more, never as stopped', async () => {
    const { made, page, v1, tree } = await hotspotUnderTree()
    const out = await page.crew.stopKind('m:hotspot')
    expect(out).toMatchObject({ stopped: 0, gone: 1 })
    const words = stoppedKindWords(out, 'hotspots')
    expect(words).toContain('shared any more: what the crew has shows in Layers → Crew → Shared by you.')
    expect(words).not.toMatch(/Stopped\.|no longer gets/)
    expect(page.crew.state.stopped.some((x) => x.id === v1.id)).toBe(false)
    expect(crewHas(made, tree.id)).toBe(true)
  })

  it('deleting the pin: “It isn’t shared any more”, never “stopped sharing it”', async () => {
    const { page, h, v1 } = await hotspotUnderTree()
    page.crew.setFeatures([], [])
    const out = await page.crew.deleted([h.id])
    expect(out).toMatchObject({ stopped: 0, gone: 1 })
    const words = deletedMarkWords(out) ?? ''
    expect(words).toContain('It isn’t shared any more: what the crew has shows in Layers → Crew → Shared by you.')
    expect(words).not.toContain('stopped sharing')
    expect(page.crew.state.stopped.some((x) => x.id === v1.id)).toBe(false)
  })
})

describe('pass 5, e: a row with no note, its first Stop unanswered, asked again', () => {
  it('another phone stored a newer tree in between: the second Stop (gone) took nothing off, never said stopped; the tree stays', async () => {
    const { made, v1, elsewhere } = await markForTerms('danger-tree')
    const page = made.reopen([], [])
    await page.crew.start()
    await listCame(page)
    expect(page.crew.mine().some((m) => m.id === v1.id)).toBe(true)
    made.removeAs.set(v1.id, never)
    const first = page.crew.stopShare(v1.id)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: false })
    made.removeAs.delete(v1.id)
    const tree = elsewhere('danger-tree')
    const second = await page.crew.stopShare(v1.id)
    expect(second).toMatchObject({ ok: false, message: expect.stringContaining('This Stop took nothing off') })
    expect(page.crew.state.stopped.some((x) => x.id === v1.id)).toBe(false)
    expect(crewHas(made, tree.id)).toBe(true)
  })
})

describe('pass 5, b: term 20 and a refused take-off, pinned', () => {
  /** A hotspot moved offline and stopped (waiting), more than a minute ago; the page holds both notes on their way off. */
  async function stoppedAWhileAgo() {
    const { made, h, v1, item, raw } = await markForTerms('hotspot')
    made.standin.setMode('no-signal')
    const v2item = item('hotspot', v1.id)
    await raw.share(v2item)
    const v2: ShareRecord = { ...v1, id: v2item.id, sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id }
    const page = made.reopen([{ ...v1 }, v2], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })).toMatchObject({ ok: true, waiting: 2 })
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 1_000)
    return { made, page, h, v1, v2 }
  }
  const lists = (made: { standin: { calls: string[] } }) => made.standin.calls.filter((c) => c === 'list').length

  it('a list asked before the take-off left, answered after, changes nothing; one asked after lets the notes go', async () => {
    const { made, page, v1 } = await stoppedAWhileAgo()
    made.standin.setMode('signal')
    // Each list call answered 8 s after it is asked (within the page's time for a call), as things stood when it was asked.
    const list = made.raw.list
    let asked = 0
    made.raw.list = (ask?: unknown) => {
      asked++
      const answer = list(ask) as Promise<unknown>
      return new Promise((done) => setTimeout(() => done(answer), 8_000))
    }
    // The danger trees' run first, then the rest: wait until the rest (the run whose epoch counts) has been asked.
    for (let t = 0; t < LIST_EVERY_MS + 20_000 && asked < 2; t += 1_000) await vi.advanceTimersByTimeAsync(1_000)
    expect(asked).toBe(2)
    // The take-off leaves just after that list was asked; the page sees it gone at its next waiting(), before the list comes.
    await vi.advanceTimersByTimeAsync(1_000)
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect((page.crew as unknown as { wentAt: Map<string, number> }).wentAt.has(v1.id)).toBe(true)
    // That list comes now: nothing changes.
    await vi.advanceTimersByTimeAsync(3_000)
    expect(page.store.records.get(v1.id)?.state).toBe('removing')
    // One asked after it left: the notes go.
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 60_000)
    expect(page.store.records.has(v1.id)).toBe(false)
  })

  it('a list asked as the take-off leaves: soon, not at the minute’s pace', async () => {
    const { made, page, v1 } = await stoppedAWhileAgo()
    made.standin.setMode('signal')
    const before = lists(made)
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(lists(made)).toBeGreaterThan(before)
    expect(page.store.records.has(v1.id)).toBe(false)
  })

  it('a list for another deployment lets nothing go', async () => {
    const { made, page, v1 } = await stoppedAWhileAgo()
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    made.standin.state.crewKey = B
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 3 * STATUS_EVERY_MS)
    expect(page.store.records.get(v1.id)?.state).toBe('removing')
  })

  it('held again after it left (under the id asked, so the share’s other note is held through it): what left before says nothing of the second', async () => {
    const { made, page, v1, v2 } = await stoppedAWhileAgo()
    const takeOff = made.standin.state.queue.find((q) => q.action === 'remove')!
    expect(takeOff.id).toBe(v2.id)
    // The take-off leaves (as far as the page can tell), with no list yet.
    const list = made.raw.list
    made.raw.list = () => never()
    made.standin.state.queue = made.standin.state.queue.filter((q) => q !== takeOff)
    page.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(page.store.records.get(v1.id)?.state).toBe('removing')
    expect((page.crew as unknown as { wentAt: Map<string, number> }).wentAt.has(v1.id)).toBe(true)
    // Held again, under the same id; a list from the server comes while it is held.
    made.standin.state.queue = [...made.standin.state.queue, takeOff]
    page.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    made.standin.setMode('signal')
    made.raw.list = list
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 2 * STATUS_EVERY_MS)
    expect(page.store.records.get(v1.id)?.state).toBe('removing')
    // It leaves again, and no list comes after: V1 (stored, carried by that list) stays on its way off. (V2, never stored,
    // goes by the list that didn't carry it, as before.)
    made.raw.list = () => never()
    made.standin.state.queue = made.standin.state.queue.filter((q) => q !== takeOff)
    page.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(page.store.records.get(v1.id)?.state).toBe('removing')
  })

  it('a refused take-off whose clearing never reaches the crew app: the notes saved as not confirmed off before it is asked, its words said, nothing of the refusal saved, not let go by a list', async () => {
    const { made, page, h, v1, v2 } = await stoppedAWhileAgo()
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    made.standin.setMode('signal')
    made.removeAs.set(v2.id, () => Promise.reject({ code: 'unavailable', message: 'Stand-in: no answer.' }))
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(page.store.records.get(v2.id)?.refused).toBeUndefined()
    expect(page.store.records.get(v2.id)?.state).toBe('stopping')
    expect(page.store.records.get(v1.id)?.state).toBe('stopping')
    expect(page.crew.view(h)).toMatchObject({ kind: 'shared', stopRefused: 'Stand-in: not taken off.' })
    await listCame(page)
    expect(page.store.records.get(v1.id)?.state).toBe('stopping')
  })

  it('a refused take-off cleared: its note stays as not confirmed, and the list is asked soon after', async () => {
    const { made, h, v1 } = await markForTerms('hotspot')
    const page = made.reopen([{ ...v1 }], [h])
    made.standin.setMode('no-signal')
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 1 })
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 1_000)
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    const before = lists(made)
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(page.store.records.get(v1.id)?.state).toBe('stopping')
    expect(lists(made)).toBeGreaterThan(before)
  })
})

// ---- pass 6 on 9ddebfa ----

/** Two hotspots shared on A; with no signal a Stop on the first; its take-off refused when carried out, read and cleared by the page. */
async function twoHotspotsOneRefused(only = false, opts: Partial<CrewSessionOptions> = {}, standin: StandinOptions = {}) {
  const h1 = pin('h1')
  const h2 = pin('h2')
  const made = await started(setup(standin, opts), only ? [h1] : [h1, h2])
  expect((await made.crew.share(h1, undefined, undefined, A)).ok).toBe(true)
  if (!only) expect((await made.crew.share(h2, undefined, undefined, A)).ok).toBe(true)
  const v1 = notesOf(made, h1.id)[0]
  const v2 = only ? undefined : notesOf(made, h2.id)[0]
  made.standin.setMode('no-signal')
  expect(await made.crew.stopMark(h1.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 1 })
  made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
  made.standin.setMode('signal')
  made.standin.sendWaiting()
  made.crew.refresh('change')
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 3 * STATUS_EVERY_MS)
  // Not confirmed off: its note stays, with Stop again.
  expect(notesOf(made, h1.id).map((r) => r.state)).toEqual(['stopping'])
  expect(crewHas(made, v1.id)).toBe(true)
  return { made, h1, h2, v1, v2 }
}

describe('pass 6, blocker: a hotspot whose take-off was refused is stopped by its kind’s Stop and by deleting the pin, across a reopen too', () => {
  it('reopened after the refusal was cleared: the kind’s Stop still takes it off, and deleting the pin too', async () => {
    for (const how of ['kind', 'delete'] as const) {
      const { made, h1, h2, v1 } = await twoHotspotsOneRefused()
      made.crew.stop()
      const page = made.reopen([...made.store.records.values()], [h1, h2])
      await page.crew.start()
      await vi.advanceTimersByTimeAsync(5_000)
      if (how === 'kind') expect(await page.crew.stopKind('m:hotspot')).toMatchObject({ stopped: 2 })
      else {
        page.crew.setFeatures([h2], [])
        expect(deletedMarkWords(await page.crew.deleted([h1.id]))).toBe('Deleted, and stopped sharing it with the crew.')
      }
      expect(crewHas(made, v1.id), how).toBe(false)
    }
  })

  it('the kind’s Stop, two hotspots: both come off, and it is said so', async () => {
    const { made, v1, v2 } = await twoHotspotsOneRefused()
    const out = await made.crew.stopKind('m:hotspot')
    expect(out).toMatchObject({ stopped: 2, waiting: 0, notConfirmed: 0 })
    expect(crewHas(made, v1.id) || crewHas(made, v2!.id)).toBe(false)
    expect(stoppedKindWords(out, 'hotspots')).toBe('Stopped. The crew no longer gets these.')
  })

  it('the kind’s Stop, only that one: it comes off, never “none was shared”', async () => {
    const { made, v1 } = await twoHotspotsOneRefused(true)
    const out = await made.crew.stopKind('m:hotspot')
    expect(out).toMatchObject({ stopped: 1 })
    expect(crewHas(made, v1.id)).toBe(false)
    expect(stoppedKindWords(out, 'hotspots')).not.toContain('none was shared')
  })

  it('deleting that pin: it comes off, and it is said so', async () => {
    const { made, h1, h2, v1 } = await twoHotspotsOneRefused()
    made.crew.setFeatures([h2], [])
    const out = await made.crew.deleted([h1.id])
    expect(out).toMatchObject({ stopped: 1 })
    expect(deletedMarkWords(out)).toBe('Deleted, and stopped sharing it with the crew.')
    expect(crewHas(made, v1.id)).toBe(false)
  })

  it('the refusal’s words end with a whole list from the server that holds none of it (taken off from another phone)', async () => {
    const { made, h1, v1 } = await twoHotspotsOneRefused()
    expect(made.crew.view(h1)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== v1.id)
    // The crew app's change event (its list changed).
    made.crew.refresh('change')
    await listCame(made)
    expect(notesOf(made, h1.id)).toEqual([])
    expect(made.crew.view(h1)).not.toHaveProperty('stopRefused')
  })
})

describe('pass 6, 1 and 4: a first Stop whose answer was lost, its take-off refused, stopped again', () => {
  /** V1 stored; a Stop with no signal reaches the stand-in but its answer is lost; waiting() silent; the take-off refused. */
  async function answerLostThenRefused() {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    // The Stop reaches the crew app (its take-off held) but its answer is lost; waiting() stays silent.
    made.raw.waiting = () => never()
    const chain = made.standin.state.chains[v1.id]
    made.removeAs.set(v1.id, () => {
      made.standin.state.queue = [...made.standin.state.queue, { id: v1.id, kind: 'mark', action: 'remove', since: new Date(T0).toISOString(), takeOff: { chain, asked: v1.id, held: null } }]
      return never()
    })
    const first = made.crew.stopMark(h.id, { byPerson: true, forId: v1.id })
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: false })
    expect(made.store.records.get(v1.id)?.state).toBe('stopping')
    made.removeAs.delete(v1.id)
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 1_000)
    return { made, h, v1 }
  }

  for (const entry of ['sheet', 'row', 'kind', 'delete'] as const)
    it(`${entry}: this Stop took nothing off, never “isn’t shared any more” with V1 live`, async () => {
      const { made, h, v1 } = await answerLostThenRefused()
      let words: string
      if (entry === 'sheet') {
        const out = await made.crew.stopMark(h.id, { byPerson: true, forId: v1.id })
        expect(out).toMatchObject({ ok: false, code: 'took-nothing' })
        words = out.message ?? ''
      } else if (entry === 'row') {
        const out = await made.crew.stopShare(v1.id)
        // As the row says it (CrewShare).
        words = !out.ok ? out.message : out.removed ? (out.gone ? 'It isn’t shared any more.' : 'Stopped.') : 'Stopping: the crew app does it when it has signal.'
      } else if (entry === 'kind') {
        const out = await made.crew.stopKind('m:hotspot')
        expect(out).toMatchObject({ stopped: 0, notConfirmed: 1 })
        words = stoppedKindWords(out, 'hotspots')
      } else {
        made.crew.setFeatures([], [])
        const out = await made.crew.deleted([h.id])
        expect(out).toMatchObject({ stopped: 0, notConfirmed: 1 })
        words = deletedMarkWords(out) ?? ''
      }
      expect(words).not.toMatch(/isn’t shared any more|Stopped\b|stopped sharing it with/)
      expect(crewHas(made, v1.id)).toBe(true)
    })

  it('the list is asked again after it, and the kind’s second Stop then takes it off (its row)', async () => {
    const { made, v1 } = await answerLostThenRefused()
    const lists = () => made.standin.calls.filter((c) => c === 'list').length
    const before = lists()
    expect(await made.crew.stopKind('m:hotspot')).toMatchObject({ notConfirmed: 1 })
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(lists()).toBeGreaterThan(before)
    expect(await made.crew.stopKind('m:hotspot')).toMatchObject({ stopped: 1 })
    expect(crewHas(made, v1.id)).toBe(false)
  })
})

describe('pass 6, 2: “Stopped sharing” only for a share that ended on removed', () => {
  for (const type of ['hotspot', 'danger-tree'])
    it(`${type}: V2 refused but not read, Stop with no signal: V2 cleared (gone), V1 on its way off; neither under “Stopped sharing”`, async () => {
      const { made, h, v1, item, raw } = await markForTerms(type)
      made.standin.setMode('no-signal')
      const v2item = item(type, v1.id)
      await raw.share(v2item)
      made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v2item.id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
      const v2: ShareRecord = { ...v1, id: v2item.id, sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id }
      const waiting = made.raw.waiting
      made.raw.waiting = () => (waiting() as Promise<{ refused?: unknown }[]>).then((entries) => entries.filter((e) => !e.refused))
      const page = made.reopen([{ ...v1 }, v2], [h])
      await page.crew.start()
      await vi.advanceTimersByTimeAsync(5_000)
      expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })).toMatchObject({ ok: true, waiting: 2 })
      expect(crewHas(made, v1.id)).toBe(true)
      expect(page.crew.state.stopped.some((x) => x.id === v1.id || x.id === v2.id)).toBe(false)
    })
})

describe('pass 6, 3: the words and the list after nothing was taken off', () => {
  it('a row with no note asked again after a Stop with no answer, answered gone: its note goes, and the list is asked again', async () => {
    const { made, v1, elsewhere } = await markForTerms('danger-tree')
    const page = made.reopen([], [])
    await page.crew.start()
    await listCame(page)
    made.removeAs.set(v1.id, never)
    const first = page.crew.stopShare(v1.id)
    await vi.advanceTimersByTimeAsync(11_000)
    await first
    made.removeAs.delete(v1.id)
    elsewhere('danger-tree')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 1_000)
    const lists = () => made.standin.calls.filter((c) => c === 'list').length
    const before = lists()
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false })
    expect(page.store.records.has(v1.id)).toBe(false)
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(lists()).toBeGreaterThan(before)
  })

  it('“isn’t shared any more” counts: one alone, two, and one more beside others', () => {
    expect(deletedMarkWords({ stopped: 0, waiting: 0, notConfirmed: 0, gone: 1 })).toContain('It isn’t shared any more')
    expect(deletedMarkWords({ stopped: 0, waiting: 0, notConfirmed: 0, gone: 2 })).toContain('2 aren’t shared any more')
    expect(stoppedKindWords({ stopped: 1, waiting: 0, notConfirmed: 0, gone: 1 }, 'hotspots')).toBe(
      'Stopped. The crew no longer gets these. One more wasn’t shared any more: what the crew has shows in Layers → Crew → Shared by you.',
    )
    expect(stoppedKindWords({ stopped: 2, waiting: 0, notConfirmed: 0, gone: 2 }, 'hotspots')).toContain('2 more weren’t shared any more')
  })
})

describe('pass 6, pinned further', () => {
  it('a danger tree whose take-off was refused (its note let go), its pin deleted with no list from the server to show its row: nothing asked, nothing said of stopping', async () => {
    const { made, h, v1, item, raw } = await markForTerms('danger-tree')
    made.standin.setMode('no-signal')
    const v2item = item('danger-tree', v1.id)
    await raw.share(v2item)
    const v2: ShareRecord = { ...v1, id: v2item.id, sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id }
    const page = made.reopen([{ ...v1 }, v2], [h])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    page.crew.refresh('change')
    await listCame(page)
    expect(page.crew.view(h)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
    // No signal now: the list in hand is the phone's, so no row of it is shown.
    made.standin.setMode('no-signal')
    await listCame(page)
    page.crew.setFeatures([], [])
    const before = made.removed.length
    const out = await page.crew.deleted([h.id])
    expect(made.removed.length).toBe(before)
    expect(out).toMatchObject({ stopped: 0, waiting: 0, notConfirmed: 0 })
    expect(crewHas(made, v1.id)).toBe(true)
  })

  it('a row with no note asked again after a Stop with no answer, answered gone: the list is asked sooner than its pace', async () => {
    const { made, v1, elsewhere } = await markForTerms('danger-tree')
    const page = made.reopen([], [])
    await page.crew.start()
    await listCame(page)
    made.removeAs.set(v1.id, never)
    const first = page.crew.stopShare(v1.id)
    await vi.advanceTimersByTimeAsync(11_000)
    await first
    made.removeAs.delete(v1.id)
    // A list just now (still carrying V1): the next at its pace is a minute away.
    page.crew.askList()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 1_000)
    page.crew.askList()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(page.store.records.get(v1.id)?.state).toBe('stopping')
    elsewhere('danger-tree')
    const lists = () => made.standin.calls.filter((c) => c === 'list').length
    const before = lists()
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: false })
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(lists()).toBeGreaterThan(before)
  })

  it('a refused take-off’s words end once the mark is stopped, and a new share of the pin shows none', async () => {
    const { made, h1 } = await twoHotspotsOneRefused()
    expect(made.crew.view(h1)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
    expect(await made.crew.stopKind('m:hotspot')).toMatchObject({ stopped: 2 })
    expect((await made.crew.share(h1, undefined, undefined, A)).ok).toBe(true)
    expect(made.crew.view(h1)).not.toHaveProperty('stopRefused')
  })

  it('a refused take-off’s words stay through a list answered from the phone, even one that no longer holds it', async () => {
    const { made, h1, v1 } = await twoHotspotsOneRefused()
    expect(made.crew.view(h1)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
    made.standin.setMode('no-signal')
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== v1.id)
    await listCame(made)
    expect(made.crew.view(h1)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
  })

  it('a refused take-off’s words stay through a list from the server cut short before it', async () => {
    const { made, h1, v1 } = await twoHotspotsOneRefused(false, { listRunMax: 3 }, { pageSize: 2 })
    expect(made.crew.view(h1)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
    await listCame(made)
    const list = (made.crew as unknown as { snap: { list: { fromServer: boolean; cut: number; items: { id: string }[] } } }).snap.list
    expect(list.fromServer && list.cut > 0 && !list.items.some((i) => i.id === v1.id)).toBe(true)
    expect(crewHas(made, v1.id)).toBe(true)
    expect(made.crew.view(h1)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
  })

  it('a refused take-off’s words stay through a list for another deployment that doesn’t hold it', async () => {
    const { made, h1 } = await twoHotspotsOneRefused()
    expect(made.crew.view(h1)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
    made.standin.state.crewKey = B
    await listCame(made)
    expect(made.crew.view(h1)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
  })
})

describe('pass 6, a refused take-off across a second refusal and a reopen', () => {
  it('refused, cleared, stopped again and refused again: cleared again, its note not left with a refusal', async () => {
    const { made, h1, v1 } = await twoHotspotsOneRefused(true)
    made.standin.setMode('no-signal')
    expect(await made.crew.stopMark(h1.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 1 })
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.store.records.get(v1.id)).toMatchObject({ state: 'stopping' })
    expect(made.store.records.get(v1.id)?.refused).toBeUndefined()
    expect(await (made.raw.waiting as () => Promise<unknown[]>)()).toEqual([])
  })

  for (const type of ['danger-tree', 'hotspot'])
    for (const signal of [true, false])
      it(`${type}: the clearing reached the crew app but its answer was lost: no remove(id) asked again, in this session or the next${signal ? '' : ' (no signal)'}; the notes stay as not confirmed and the mark with the crew; Stop again takes it off`, async () => {
        const t = pin('t1', type)
        const made = await started(setup(), [t])
        expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
        const v1 = notesOf(made, t.id)[0]
        made.standin.setMode('no-signal')
        expect(await made.crew.stopMark(t.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 1 })
        made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
        // The clearing reaches the stand-in (its entry goes), but its answer never comes back.
        made.removeAs.set(v1.id, () => {
          made.realRemove(v1.id).catch(() => {})
          return never()
        })
        made.standin.setMode('signal')
        made.standin.sendWaiting()
        made.crew.refresh('change')
        await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
        made.removeAs.delete(v1.id)
        if (!signal) made.standin.setMode('no-signal')
        const asked = made.removed.length
        // This session: a whole waiting() read, asked after the clearing, no longer holds it: nothing is asked.
        made.crew.refresh('change')
        await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 2 * STATUS_EVERY_MS)
        expect(made.removed.length).toBe(asked)
        expect(made.store.records.get(v1.id)).toMatchObject({ state: 'stopping' })
        expect(crewHas(made, v1.id)).toBe(true)
        // The next session: nothing is asked by itself either.
        made.crew.stop()
        const page = made.reopen([...made.store.records.values()], [t])
        await page.crew.start()
        await listCame(page)
        expect(made.removed.length).toBe(asked)
        expect(crewHas(made, v1.id)).toBe(true)
        expect(page.store.records.get(v1.id)).toMatchObject({ state: 'stopping' })
        // Stop again (a tap) takes it off.
        made.standin.setMode('signal')
        expect(await page.crew.stopMark(t.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 0 })
        expect(crewHas(made, v1.id)).toBe(false)
      })

  it('the clearing reached, its answer lost, and the next waiting() read still from before it (stale): nothing asked again until a read asked after it', async () => {
    const t = pin('t1', 'danger-tree')
    const made = await started(setup(), [t])
    expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, t.id)[0]
    made.standin.setMode('no-signal')
    await made.crew.stopMark(t.id, { byPerson: true, forId: v1.id })
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    // Every waiting() answer held back 8 s, as things stood when it was asked.
    const waiting = made.raw.waiting
    made.raw.waiting = () => {
      const answer = waiting() as Promise<unknown>
      return new Promise((done) => setTimeout(() => done(answer), 8_000))
    }
    made.removeAs.set(v1.id, () => {
      made.realRemove(v1.id).catch(() => {})
      return never()
    })
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    made.crew.refresh('change')
    for (let i = 0; i < 12; i++) {
      made.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(3_000)
    }
    made.removeAs.delete(v1.id)
    for (let i = 0; i < 12; i++) {
      made.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(3_000)
    }
    expect(made.removed.filter((id) => id === v1.id)).toHaveLength(2)
    expect(crewHas(made, v1.id)).toBe(true)
  })
})

it('pass 6, 8: deleting a pin whose take-off was refused, its clearing not reached yet: the deletion’s remove(id) is then only the clearing (term 22: gone), so not confirmed, the notes kept; the row’s Stop then takes it off', async () => {
  const h = pin('h1')
  const made = await started(setup(), [h])
  expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
  const v1 = notesOf(made, h.id)[0]
  made.standin.setMode('no-signal')
  await made.crew.stopMark(h.id, { byPerson: true, forId: v1.id })
  made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
  made.removeAs.set(v1.id, never)
  made.standin.setMode('signal')
  made.standin.sendWaiting()
  made.crew.refresh('change')
  await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
  // The clearing stays unanswered; the deletion's own call goes through.
  made.removeAs.delete(v1.id)
  expect(made.store.records.get(v1.id)?.state).toBe('stopping')
  made.crew.setFeatures([], [])
  const out = await made.crew.deleted([h.id])
  expect(out).toMatchObject({ stopped: 0, notConfirmed: 1 })
  expect(deletedMarkWords(out)).toContain('isn’t confirmed')
  expect(crewHas(made, v1.id)).toBe(true)
  expect(made.store.records.get(v1.id)?.state).toBe('stopping')
  expect(await made.crew.stopShare(v1.id)).toMatchObject({ ok: true, removed: true })
  expect(crewHas(made, v1.id)).toBe(false)
})

describe('pass 7: the notes kept as not confirmed, pinned', () => {
  it('2: a hotspot already off, its note kept after a Stop that took nothing off: a whole list from the server without it lets it go, waiting() silent or not', async () => {
    const h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    await made.crew.stopMark(h.id, { byPerson: true, forId: v1.id })
    // The take-off goes, and the page never reads waiting() again.
    made.raw.waiting = () => never()
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(crewHas(made, v1.id)).toBe(false)
    expect(await made.crew.stopMark(h.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: false, code: 'took-nothing' })
    expect(made.store.records.get(v1.id)).toMatchObject({ state: 'stopping' })
    await listCame(made)
    expect(made.store.records.has(v1.id)).toBe(false)
  })

  it('a refused take-off’s words end with its own pin’s notes, never when another pin’s note goes', async () => {
    const { made, h1, h2, v2 } = await twoHotspotsOneRefused()
    // The other pin stopped with no signal; its take-off goes; a list from the server after lets its note go.
    made.standin.setMode('no-signal')
    await made.crew.stopMark(h2.id, { byPerson: true, forId: v2!.id })
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    made.crew.refresh('change')
    await listCame(made)
    expect(made.store.records.has(v2!.id)).toBe(false)
    expect(made.crew.view(h1)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
  })

  for (const lost of [false, true])
  it(`cleared${lost ? ' (its answer lost: known from a whole read)' : ''}: only the notes on their way off are kept as not confirmed; a danger tree’s below a hotspot’s (older notes) stays as it was`, async () => {
    const { made, h, v1, item, raw } = await markForTerms('danger-tree')
    made.standin.setMode('no-signal')
    const v2item = item('hotspot', v1.id)
    await raw.share(v2item)
    const hot: UserFeature = { ...h, symbol: 'hotspot' }
    const v2: ShareRecord = { ...v1, id: v2item.id, symbol: 'hotspot', sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id, fingerprint: markFingerprint(hot) }
    const page = made.reopen([{ ...v1 }, v2], [hot])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })).toMatchObject({ ok: true })
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    if (lost)
      made.removeAs.set(v2.id, () => {
        made.realRemove(v2.id).catch(() => {})
        return never()
      })
    made.standin.setMode('signal')
    page.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    if (lost) {
      page.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    }
    // V2 (never stored) not confirmed off, or let go by a list that proves it gone.
    expect(['stopping', undefined]).toContain(page.store.records.get(v2.id)?.state)
    expect(page.store.records.get(v1.id)?.state).toBe('sent')
    expect(crewHas(made, v1.id)).toBe(true)
  })
})

/**
 * The rule (pass 7): the page calls remove(id) only on a tap that asks a Stop, or to clear an entry that its own current
 * waiting() read shows as refused under that id. Every call is checked as it is made.
 */
describe('pass 7: remove(id) only on a tap, or for an entry the page’s own read shows refused', () => {
  it('across a refusal, an answer lost, a reopen and silence: no other call', async () => {
    for (const type of ['danger-tree', 'hotspot']) {
      const t = pin('t1', type)
      const made = await started(setup(), [t])
      expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
      const v1 = notesOf(made, t.id)[0]
      let page: { crew: CrewSession; store: { records: Map<string, ShareRecord> } } = { crew: made.crew, store: made.store }
      let tapping = false
      const wrong: string[] = []
      const remove = made.raw.remove
      made.raw.remove = (id: unknown) => {
        const read = (page.crew as unknown as { snap: { waiting: { entries: { id: string; refused?: unknown }[] } | null } }).snap.waiting
        if (!tapping && !read?.entries.some((e) => e.id === id && e.refused)) wrong.push(String(id))
        return remove(id)
      }
      const tap = async <T,>(f: () => Promise<T>) => {
        tapping = true
        try {
          return await f()
        } finally {
          tapping = false
        }
      }
      made.standin.setMode('no-signal')
      await tap(() => page.crew.stopMark(t.id, { byPerson: true, forId: v1.id }))
      made.standin.refuseWaitingRemoves('not-allowed', 'x')
      made.removeAs.set(v1.id, () => {
        made.realRemove(v1.id).catch(() => {})
        return never()
      })
      made.standin.setMode('signal')
      made.standin.sendWaiting()
      page.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
      made.removeAs.delete(v1.id)
      for (const silent of [true, false]) {
        page.crew.stop()
        const waiting = made.raw.waiting
        if (silent) made.raw.waiting = () => never()
        page = made.reopen([...page.store.records.values()], [t])
        await page.crew.start()
        await listCame(page)
        made.raw.waiting = waiting
      }
      expect(wrong, type).toEqual([])
      expect(crewHas(made, v1.id), type).toBe(true)
    }
  })
})

// ---- pass 8 on 654466d: the notes saved as not confirmed before the clearing is asked ----

/** A pin of `type` shared on A, stopped with no signal, its take-off refused when carried out; `moved`: with V2 held first. */
async function refusedTakeOff(type: string, moved = false) {
  let t = pin('t1', type)
  const made = await started(setup(), [t])
  expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
  const v1 = notesOf(made, t.id)[0]
  made.standin.setMode('no-signal')
  let v2: ShareRecord | undefined
  if (moved) {
    t = moved_(t)
    made.crew.setFeatures([t], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    v2 = notesOf(made, t.id).find((r) => r.replaces === v1.id)
    expect(v2).toBeDefined()
  }
  expect(await made.crew.stopMark(t.id, { byPerson: true, forId: (v2 ?? v1).id })).toMatchObject({ ok: true })
  made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
  made.standin.setMode('signal')
  return { made, t, v1, v2, asked: (v2 ?? v1).id }
}
const moved_ = (f: UserFeature) => moved(f, 0.001)
/** The clearing of `id` reaches the stand-in (its entry goes), its answer never comes back. */
const answerLost = (made: ReturnType<typeof setup>, id: string) =>
  made.removeAs.set(id, () => {
    made.realRemove(id).catch(() => {})
    return never()
  })

describe('pass 8: a clearing whose answer is lost, the app closed or not', () => {
  for (const type of ['danger-tree', 'hotspot'])
    it(`road A (${type}): closed right after the clearing reached the crew app: the next open finds the notes not confirmed off, never lets them go, and Stop, its kind’s Stop and deleting reach it`, async () => {
      const { made, t, v1, asked } = await refusedTakeOff(type)
      answerLost(made, asked)
      made.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
      // The clearing was asked (and reached the stand-in): close at once.
      expect(made.removed.filter((id) => id === asked)).toHaveLength(2)
      made.crew.stop()
      made.removeAs.delete(asked)
      expect(made.store.records.get(v1.id)?.state).toBe('stopping')
      const page = made.reopen([...made.store.records.values()], [t])
      await page.crew.start()
      await listCame(page)
      await listCame(page)
      expect(page.store.records.get(v1.id)?.state).toBe('stopping')
      expect(crewHas(made, v1.id)).toBe(true)
      if (type === 'hotspot') {
        expect(await page.crew.stopKind('m:hotspot')).toMatchObject({ stopped: 1 })
        expect(crewHas(made, v1.id)).toBe(false)
      } else {
        expect(await page.crew.stopMark(t.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 0 })
        expect(crewHas(made, v1.id)).toBe(false)
      }
    })

  for (const type of ['danger-tree', 'hotspot'])
    it(`road B (${type}): moved offline, stopped and refused, the clearing’s answer lost in the same session: the stored version’s note is never let go`, async () => {
      const { made, t, v1, v2, asked } = await refusedTakeOff(type, true)
      answerLost(made, asked)
      made.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
      made.removeAs.delete(asked)
      await listCame(made)
      await listCame(made)
      expect(made.store.records.get(v1.id)?.state).toBe('stopping')
      expect(['stopping', undefined]).toContain(made.store.records.get(v2!.id)?.state)
      expect(crewHas(made, v1.id)).toBe(true)
      void t
    })

  for (const type of ['danger-tree', 'hotspot'])
    it(`${type}: closed after the save was written but before the clearing was asked: nothing is asked; the next open reads the refusal again, clears it, and the notes stay not confirmed`, async () => {
      const { made, t, v1, asked } = await refusedTakeOff(type)
      // Each write of a note as not confirmed held until let through.
      const put = made.store.put.bind(made.store)
      let release: (() => void) | null = null
      const gate = new Promise<void>((done) => (release = done))
      made.store.put = async (r: ShareRecord) => {
        if (r.state === 'stopping') await gate
        return put(r)
      }
      const before = made.removed.length
      made.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
      // The save is not written yet: nothing asked.
      expect(made.removed.length).toBe(before)
      made.crew.stop()
      release!()
      await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
      expect(made.removed.length).toBe(before)
      made.store.put = put
      expect(made.store.records.get(v1.id)?.state).toBe('stopping')
      expect(made.standin.state.queue.some((q) => q.id === asked && q.refused)).toBe(true)
      const page = made.reopen([...made.store.records.values()], [t])
      await page.crew.start()
      await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
      expect(made.standin.state.queue.some((q) => q.id === asked)).toBe(false)
      expect(page.store.records.get(v1.id)?.state).toBe('stopping')
      expect(crewHas(made, v1.id)).toBe(true)
    })

  for (const type of ['danger-tree', 'hotspot'])
    it(`${type}: a save that fails asks nothing`, async () => {
      const { made, asked } = await refusedTakeOff(type)
      const put = made.store.put.bind(made.store)
      made.store.put = async (r: ShareRecord) => {
        if (r.state === 'stopping') throw new Error('full')
        return put(r)
      }
      const before = made.removed.length
      made.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
      expect(made.removed.length).toBe(before)
      expect(made.standin.state.queue.some((q) => q.id === asked && q.refused)).toBe(true)
    })
})

describe('pass 8: the mutations that survived, pinned', () => {
  /** A hotspot already off, its note kept after a Stop that took nothing off; waiting() silent from then. */
  async function tookNothingOff(opts: Partial<CrewSessionOptions> = {}, standin: StandinOptions = {}) {
    const h = pin('h1')
    const made = await started(setup(standin, opts), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    await made.crew.stopMark(h.id, { byPerson: true, forId: v1.id })
    made.raw.waiting = () => never()
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(await made.crew.stopMark(h.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: false, code: 'took-nothing' })
    return { made, h, v1 }
  }

  it('after a Stop that took nothing off, a list cut short does not let the note go', async () => {
    const { made, v1 } = await tookNothingOff({ listRunMax: 3 }, { pageSize: 2 })
    await listCame(made)
    expect(made.store.records.get(v1.id)?.state).toBe('stopping')
  })

  it('after a Stop that took nothing off, a list with rows it couldn’t read does not let the note go', async () => {
    const { made, v1 } = await tookNothingOff()
    const list = made.raw.list
    made.raw.list = (ask?: unknown) => (list(ask) as Promise<{ items: unknown[] }>).then((l) => ({ ...l, items: [...l.items, { id: 7 }] }))
    await listCame(made)
    expect(made.store.records.get(v1.id)?.state).toBe('stopping')
  })

  it('after a Stop that took nothing off, a list for another deployment does not let the note go', async () => {
    const { made, v1 } = await tookNothingOff()
    made.standin.state.crewKey = B
    await listCame(made)
    expect(made.store.records.get(v1.id)?.state).toBe('stopping')
  })

  it('a refused share’s note is not let go on a waiting() read that couldn’t be read whole', async () => {
    let h = pin('h1')
    const made = await started(setup(), [h])
    expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, h.id)[0]
    made.standin.setMode('no-signal')
    h = moved(h, 0.001)
    made.crew.setFeatures([h], [])
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const v2 = notesOf(made, h.id).find((r) => r.replaces === v1.id)!
    made.standin.state.queue = made.standin.state.queue.map((q) => (q.id === v2.id ? { ...q, refused: { code: 'not-valid', message: 'Stand-in: not valid.' } } : q))
    // Its clearing never answers, so its note stays refused.
    made.removeAs.set(v2.id, never)
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(made.store.records.get(v2.id)?.refused).toBeTruthy()
    made.removeAs.delete(v2.id)
    // A read that couldn't be read whole (an entry it can't read), without the refused one.
    made.raw.waiting = () => Promise.resolve([{ id: '', action: 'what' }])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.store.records.get(v2.id)?.refused).toBeTruthy()
  })

  it('no clearing is asked while the person’s own Stop of it is on its way', async () => {
    const { made, t, v1, asked } = await refusedTakeOff('hotspot')
    // The read showing the refusal is held back until the person's Stop is out.
    const waiting = made.raw.waiting
    let hold = true
    made.raw.waiting = () => (hold ? never() : (waiting() as Promise<unknown>))
    made.removeAs.set(asked, never)
    const stop = made.crew.stopMark(t.id, { byPerson: true, forId: v1.id })
    await vi.advanceTimersByTimeAsync(1_000)
    hold = false
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(3_000)
    // Only the person's Stop is out: no clearing beside it.
    expect(made.removed.filter((id) => id === asked)).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(11_000)
    await stop
  })

  it('a take-off held again under the same id (not refused) is never cleared', async () => {
    const { made, t, v1, asked } = await refusedTakeOff('hotspot')
    // The first clearing reaches nothing (no answer): the refusal stays known to this page.
    made.removeAs.set(asked, () => Promise.reject({ code: 'unavailable', message: 'x' }))
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    made.removeAs.delete(asked)
    // The entry goes (cleared from elsewhere), and the person stops again with no signal: a new take-off held, not refused.
    made.standin.state.queue = made.standin.state.queue.filter((q) => q.id !== asked)
    made.standin.setMode('no-signal')
    expect(await made.crew.stopMark(t.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 1 })
    const before = made.removed.length
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.removed.length).toBe(before)
  })

  it('the refusal’s words on the row: on the note on its way off, never on a danger tree’s below it (older notes)', async () => {
    const { made, h, v1, item, raw } = await markForTerms('danger-tree')
    made.standin.setMode('no-signal')
    const v2item = item('hotspot', v1.id)
    await raw.share(v2item)
    const hot: UserFeature = { ...h, symbol: 'hotspot' }
    const v2: ShareRecord = { ...v1, id: v2item.id, symbol: 'hotspot', sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id, fingerprint: markFingerprint(hot) }
    const page = made.reopen([{ ...v1 }, v2], [hot])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    await page.crew.stopMark(h.id, { byPerson: true, forId: v2.id })
    made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
    page.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const rows = page.crew.mine()
    expect(rows.find((m) => m.id === v2.id)).toMatchObject({ stopRefused: 'Stand-in: not taken off.' })
    expect(rows.find((m) => m.id === v1.id)?.stopRefused).toBeUndefined()
  })
})

// ---- pass 9 on 72b22bd ----

/** Each write of the share store made in order, each after `ms`: a store that takes its time. */
function slowStore(made: ReturnType<typeof setup>, ms = 2_000) {
  const put = made.store.put.bind(made.store)
  let chain: Promise<unknown> = Promise.resolve()
  made.store.put = (r: ShareRecord) => {
    const done = chain.then(() => new Promise<void>((ok) => setTimeout(ok, ms))).then(() => put(r))
    chain = done.catch(() => {})
    return done
  }
  return () => void (made.store.put = put)
}

describe('pass 9, blocker 1: a never-stored middle version is not let go while the take-off is held', () => {
  for (const type of ['danger-tree', 'hotspot'])
    it(`${type}: moved twice offline and stopped; a whole read and a server list while the take-off is held; then refused: the stored version’s note is never let go`, async () => {
      let t = pin('t1', type)
      const made = await started(setup(), [t])
      expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
      const v1 = notesOf(made, t.id)[0]
      made.standin.setMode('no-signal')
      for (let i = 0; i < 2; i++) {
        t = moved(t, 0.001)
        made.crew.setFeatures([t], [])
        await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
      }
      const v3 = notesOf(made, t.id).sort((a, b) => b.sharedAt - a.sharedAt)[0]
      const v2 = notesOf(made, t.id).find((r) => r.id !== v1.id && r.id !== v3.id)!
      expect(v3.replaces).toBe(v2.id)
      expect(await made.crew.stopMark(t.id, { byPerson: true, forId: v3.id })).toMatchObject({ ok: true })
      // Signal back, the take-off still held: a whole read and a list from the server (V2 is on none).
      made.standin.setMode('signal')
      made.crew.refresh('change')
      await listCame(made)
      expect(made.store.records.has(v2.id)).toBe(true)
      made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
      made.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
      await listCame(made)
      await listCame(made)
      expect(made.store.records.get(v1.id)?.state).toBe('stopping')
      expect(crewHas(made, v1.id)).toBe(true)
      if (type === 'hotspot') expect(stoppedKindWords(await made.crew.stopKind('m:hotspot'), 'hotspots')).not.toContain('none was shared')
    })
})

describe('pass 9, blocker 2: a Stop whose answer is lost, the refusal not read yet', () => {
  for (const type of ['danger-tree', 'hotspot'])
    it(`${type}: moved offline and stopped; refused, not read; Stop again, its call clears the entry and its answer is lost; a read meanwhile shows no entry: the stored version’s note is never let go`, async () => {
      let t = pin('t1', type)
      const made = await started(setup(), [t])
      expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
      const v1 = notesOf(made, t.id)[0]
      made.standin.setMode('no-signal')
      t = moved(t, 0.001)
      made.crew.setFeatures([t], [])
      await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
      const v2 = notesOf(made, t.id).find((r) => r.replaces === v1.id)!
      expect(await made.crew.stopMark(t.id, { byPerson: true, forId: v2.id })).toMatchObject({ ok: true, waiting: 2 })
      // Refused, and the page doesn't read it.
      const waiting = made.raw.waiting
      made.raw.waiting = () => never()
      made.standin.refuseWaitingRemoves('not-allowed', 'Stand-in: not taken off.')
      made.standin.setMode('signal')
      answerLost(made, v2.id)
      const tap = made.crew.stopMark(t.id, { byPerson: true, forId: v2.id })
      await vi.advanceTimersByTimeAsync(1_000)
      // While its answer is awaited: a read shows no entry, and a list from the server comes.
      made.raw.waiting = waiting
      made.crew.refresh('change')
      await vi.advanceTimersByTimeAsync(2_000)
      made.crew.askList()
      await vi.advanceTimersByTimeAsync(10_000)
      const out = await tap
      made.removeAs.delete(v2.id)
      await listCame(made)
      await listCame(made)
      // Never live with no note here, and never said stopped while live.
      if (crewHas(made, v1.id)) expect(made.store.records.get(v1.id)?.state).toBe('stopping')
      if (out.ok && !out.waiting) expect(crewHas(made, v1.id)).toBe(false)
      if (type === 'hotspot' && crewHas(made, v1.id)) expect(stoppedKindWords(await made.crew.stopKind('m:hotspot'), 'hotspots')).not.toContain('none was shared')
    })
})

describe('pass 9, 3: a Stop tapped while the clearing’s save is written', () => {
  for (const type of ['danger-tree', 'hotspot'])
    it(`${type}: the person’s Stop goes, and the clearing asks nothing after its save`, async () => {
      const { made, t, asked } = await refusedTakeOff(type, true)
      slowStore(made)
      const before = made.removed.length
      made.crew.refresh('change')
      // The read shows the refusal; the save of two notes is under way.
      await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
      expect(made.removed.length).toBe(before)
      const tap = made.crew.stopMark(t.id, { byPerson: true, forId: asked })
      await vi.advanceTimersByTimeAsync(30_000)
      await tap
      // Only the person's Stop asked it: never a clearing beside it.
      expect(made.removed.slice(before).filter((id) => id === asked)).toHaveLength(1)
    })
})

describe('pass 9, 4: the mutations that survived', () => {
  it('the clearing’s save writes every note of the share on its way off, not only the asked one (the read’s own write of one failing)', async () => {
    const { made, v1, asked } = await refusedTakeOff('hotspot', true)
    const put = made.store.put.bind(made.store)
    let failed = false
    made.store.put = async (r: ShareRecord) => {
      if (!failed && r.id === v1.id && r.state === 'stopping') {
        failed = true
        throw new Error('busy')
      }
      return put(r)
    }
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(failed).toBe(true)
    expect(made.standin.state.queue.some((q) => q.id === asked)).toBe(false)
    expect(made.store.records.get(v1.id)?.state).toBe('stopping')
  })

  it('the row in “Shared by you” says the refusal’s words for the mark on its way off', async () => {
    const { made, t, v1 } = await refusedTakeOff('hotspot')
    made.removeAs.set(v1.id, never)
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    made.crew.setPanelOpen(true)
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    expect(text()).toContain('Not taken off: the crew app refused it. Stand-in: not taken off.')
    void t
  })
})

// ---- pass 9, items 5 and 6: a take-off that left, and the list's word ----

describe('pass 9, item 5: a note whose take-off left goes only when the list no longer carries its id', () => {
  /** A hotspot stopped with no signal; its take-off leaves waiting() without being carried out (the version still live). */
  async function leftButLive(type = 'hotspot') {
    const t = pin('t1', type)
    const made = await started(setup(), [t])
    expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
    const v1 = notesOf(made, t.id)[0]
    made.standin.setMode('no-signal')
    expect(await made.crew.stopMark(t.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 1 })
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 1_000)
    made.standin.setMode('signal')
    made.standin.state.queue = made.standin.state.queue.filter((q) => q.action !== 'remove')
    made.crew.refresh('change')
    return { made, t, v1 }
  }

  for (const type of ['danger-tree', 'hotspot'])
    it(`${type}: the mark’s own id still on the whole list: its note reads not confirmed off, and Stop again (its row) takes it off through that id`, async () => {
      const { made, v1 } = await leftButLive(type)
      await listCame(made)
      await listCame(made)
      expect(made.store.records.get(v1.id)?.state).toBe('stopping')
      expect(crewHas(made, v1.id)).toBe(true)
      const before = made.removed.length
      expect(await made.crew.stopShare(v1.id)).toMatchObject({ ok: true, removed: true })
      expect(made.removed.slice(before)).toEqual([v1.id])
      expect(crewHas(made, v1.id)).toBe(false)
    })

  it('another phone’s version live under another id: this note’s id is on no list, so it goes, as before', async () => {
    const { made, h, v1, elsewhere } = await markForTerms('hotspot')
    const page = made.reopen([{ ...v1 }], [h])
    made.standin.setMode('no-signal')
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    expect(await page.crew.stopMark(h.id, { byPerson: true, forId: v1.id })).toMatchObject({ ok: true, waiting: 1 })
    const theirs = elsewhere('hotspot')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    page.crew.refresh('change')
    // The take-off went (taking their version off as the live one): put theirs back as if stored again since.
    made.standin.state.items = [...made.standin.state.items, theirs]
    await listCame(page)
    await listCame(page)
    expect(page.store.records.has(v1.id)).toBe(false)
  })

  it('item 6: a list cut short, or with rows it couldn’t read, lets nothing go: the note reads not confirmed off; a whole list then lets it go', async () => {
    for (const how of ['cut', 'skipped'] as const) {
      const h = pin('h1')
      const made = await started(setup(how === 'cut' ? { pageSize: 2 } : {}, how === 'cut' ? { listRunMax: 3 } : {}), [h])
      expect((await made.crew.share(h, undefined, undefined, A)).ok).toBe(true)
      const v1 = notesOf(made, h.id)[0]
      made.standin.setMode('no-signal')
      await made.crew.stopMark(h.id, { byPerson: true, forId: v1.id })
      await vi.advanceTimersByTimeAsync(LIST_EVERY_MS + 1_000)
      made.standin.setMode('signal')
      // The take-off goes (carried out), but every list from now is not whole.
      made.standin.sendWaiting()
      const list = made.raw.list
      if (how === 'skipped') made.raw.list = (ask?: unknown) => (list(ask) as Promise<{ items: unknown[] }>).then((l) => ({ ...l, items: [...l.items, { id: 7 }] }))
      made.crew.refresh('change')
      await listCame(made)
      await listCame(made)
      expect(made.store.records.get(v1.id)?.state, how).toBe('stopping')
      // A whole one: it goes.
      if (how === 'skipped') made.raw.list = list
      else (made.crew as unknown as { opts: { listRunMax?: number } }).opts.listRunMax = undefined
      await listCame(made)
      await listCame(made)
      expect(made.store.records.has(v1.id), how).toBe(false)
    }
  })

  it('a danger tree under a held hotspot version (older notes): its own Stop goes through the hotspot’s, so the tree stays, then reads not confirmed off; Stop again from its row takes it off through its own id', async () => {
    const { made, h, v1, item, raw } = await markForTerms('danger-tree')
    made.standin.setMode('no-signal')
    const v2item = item('hotspot', v1.id)
    await raw.share(v2item)
    const hot: UserFeature = { ...h, symbol: 'hotspot' }
    const v2: ShareRecord = { ...v1, id: v2item.id, symbol: 'hotspot', sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id, fingerprint: markFingerprint(hot) }
    const page = made.reopen([{ ...v1 }, v2], [hot])
    await page.crew.start()
    await vi.advanceTimersByTimeAsync(5_000)
    // The tree's own row: its Stop asks the hotspot's version first (held: waiting).
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: true, removed: false })
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    page.crew.refresh('change')
    await listCame(page)
    await listCame(page)
    expect(crewHas(made, v1.id)).toBe(true)
    expect(page.store.records.get(v1.id)?.state).toBe('stopping')
    const before = made.removed.length
    expect(await page.crew.stopShare(v1.id)).toMatchObject({ ok: true, removed: true })
    expect(made.removed.slice(before)).toContain(v1.id)
    expect(crewHas(made, v1.id)).toBe(false)
  })

  for (const how of ['kind', 'row', 'delete'] as const)
    it(`a danger tree under a held hotspot version (older notes): the hotspot’s ${how === 'kind' ? 'kind’s Stop' : how === 'row' ? 'row' : 'pin deleted'} never takes the tree off, and its note stays shared`, async () => {
      const { made, h, v1, item, raw } = await markForTerms('danger-tree')
      made.standin.setMode('no-signal')
      const v2item = item('hotspot', v1.id)
      await raw.share(v2item)
      const hot: UserFeature = { ...h, symbol: 'hotspot' }
      const v2: ShareRecord = { ...v1, id: v2item.id, symbol: 'hotspot', sharedAt: v1.sharedAt + 1_000, state: 'waiting', replaces: v1.id, fingerprint: markFingerprint(hot) }
      const page = made.reopen([{ ...v1 }, v2], [hot])
      await page.crew.start()
      await vi.advanceTimersByTimeAsync(5_000)
      if (how === 'kind') await page.crew.stopKind('m:hotspot')
      else if (how === 'row') await page.crew.stopShare(v2.id)
      else {
        page.crew.setFeatures([], [])
        await page.crew.deleted([h.id])
      }
      made.standin.setMode('signal')
      made.standin.sendWaiting()
      page.crew.refresh('change')
      await listCame(page)
      await listCame(page)
      expect(crewHas(made, v1.id)).toBe(true)
      expect(page.store.records.get(v1.id)?.state).toBe('sent')
    })
})

describe('pass 10: a Stop keeps the share’s notes as not confirmed before its own call', () => {
  for (const type of ['danger-tree', 'hotspot'])
    it(`${type}: while the Stop’s answer is still out, the older version’s note already reads not confirmed off`, async () => {
      let t = pin('t1', type)
      const made = await started(setup(), [t])
      expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
      const v1 = notesOf(made, t.id)[0]
      made.standin.setMode('no-signal')
      t = moved(t, 0.001)
      made.crew.setFeatures([t], [])
      await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
      const v2 = notesOf(made, t.id).find((r) => r.replaces === v1.id)!
      expect(await made.crew.stopMark(t.id, { byPerson: true, forId: v2.id })).toMatchObject({ ok: true, waiting: 2 })
      expect(made.store.records.get(v1.id)?.state).toBe('removing')
      // Stop again; its answer never comes.
      made.removeAs.set(v2.id, never)
      const again = made.crew.stopMark(t.id, { byPerson: true, forId: v2.id })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(made.store.records.get(v1.id)?.state).toBe('stopping')
      await vi.advanceTimersByTimeAsync(11_000)
      await again
    })
})
