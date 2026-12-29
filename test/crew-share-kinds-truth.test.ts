// @vitest-environment jsdom
/**
 * Sharing by kind: what the page does and says holds whatever the order of
 * answers (docs/crew-app-handoff.md §16.9). One version of a mark with the
 * crew after any edits; a safe tree beside the maker's pin only while the
 * pin is what was shared; Stop that stops every version; "stored" only after
 * `sent`; edits said as they will go; a kept kind's off switch always there;
 * a refusing server not asked again and again; a mark with no usable `by`
 * still shown; and every state of a sheet saying only what it can prove.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real wrapper.
 * Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { readList, wrapBridge, forDeployment } from '../src/lib/crew/bridge'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { buildMarkItem } from '../src/lib/crew/mark-item'
import { memoryChangeStore, waitedFor } from '../src/lib/crew/condition'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore, type ShareRecord } from '../src/lib/crew/shares'
import { tapRank } from '../src/map/tap-target'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = resolve(import.meta.dirname, '..')
const T0 = Date.parse('2026-08-02T18:00:00Z')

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
const moved = (f: UserFeature, n: number): UserFeature => ({ ...f, coordinates: [-120.5 + n * 0.001, 50.5] })

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}, shared?: ReturnType<typeof createCrewStandin>, records: ShareRecord[] = []) {
  const target = new EventTarget()
  const s = shared ?? createCrewStandin({ target, ...standin })
  let n = 0
  const store = memoryShareStore(records)
  const crew = new CrewSession(wrapBridge(s.bridge, shared ? new EventTarget() : target)!, {
    store,
    kindStore: memoryKindStore(),
    changeStore: memoryChangeStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n + (shared ? 500 : 0)).padStart(12, '0')}`,
    mono: () => Date.now() - T0,
    ...opts,
  })
  const calls = (name: string) => s.calls.filter((c) => c === name).length
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  return { standin: s, crew, store, calls, mine, raw: s.bridge as Record<string, unknown> }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = [], open: string[] = []) {
  made.crew.setFeatures(features, open)
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(0)
  return made
}

const coordsOf = (i: { geojson: unknown }) => (i.geojson as { geometry: { coordinates: number[] } }).geometry.coordinates

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
const buttons = () => [...host.querySelectorAll('button')]
const button = (label: string) => buttons().find((b) => b.textContent === label)
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  pinN = 0
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

// ---- R1: exactly one version, whatever the order of answers ----
// The page never takes a version back as part of an edit: each new version names the newest it handed over (§16.9 `replaces`).

describe('a mark edited again and again: the crew has exactly one version, the latest', () => {
  it('the version waiting was sent before the page heard: edited again before a list, the crew still has exactly one, the latest', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.setMode('no-signal')
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    made.crew.setFeatures([moved(h1, 2)], [])
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.mine()).toHaveLength(1)
    expect(coordsOf(made.mine()[0])).toEqual(moved(h1, 2).coordinates)
  })

  it('a version stored with no answer, then edited again: exactly one, the latest', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const real = made.raw.share as (item: unknown) => Promise<unknown>
    made.raw.share = (item: unknown) => (void real(item), new Promise(() => {}))
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 10_000)
    made.raw.share = real
    made.crew.setFeatures([moved(h1, 2)], [])
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.mine()).toHaveLength(1)
    expect(coordsOf(made.mine()[0])).toEqual(moved(h1, 2).coordinates)
  })

  it('a take-back that gets no answer, edits, a reopen, then signal: exactly one version, the latest', async () => {
    const h1 = pin('h1')
    const first = await started(setup(), [h1])
    await first.crew.share(h1)
    first.standin.setMode('no-signal')
    first.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    first.raw.remove = () => new Promise(() => {})
    first.crew.setFeatures([moved(h1, 2)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 10_000)
    first.crew.setFeatures([moved(h1, 3)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 10_000)
    first.crew.stop()
    const again = await started(setup({}, {}, first.standin, [...first.store.records.values()]), [moved(h1, 3)])
    again.standin.setMode('signal')
    again.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(again.mine()).toHaveLength(1)
    expect(coordsOf(again.mine()[0])).toEqual(moved(h1, 3).coordinates)
  })
})

// ---- R2 ----

describe('the safe tree beside the maker’s pin', () => {
  it('only while the pin is the version shared: moved or retyped, it goes; a tap on it opens nothing of its own', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    const [rec] = [...made.store.records.values()]
    made.standin.crewMateMarks(rec.id, 'safe', 'Crew-mate B (stand-in)')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.ownSafe).toHaveLength(1)
    // Moved, its sheet still open (nothing sent yet): the place is no longer the one marked safe.
    made.crew.setFeatures([moved(d1, 1)], ['d1'])
    expect(made.crew.state.ownSafe).toEqual([])
    made.crew.setFeatures([{ ...d1, symbol: 'hazard' }], ['d1'])
    expect(made.crew.state.ownSafe).toEqual([])
    made.crew.setFeatures([d1], [])
    expect(made.crew.state.ownSafe).toHaveLength(1)
    expect(tapRank('crew-own-safe')).toBeNull()
  })
})

// ---- R3 ----

describe('Stop on a mark’s sheet', () => {
  it('stops every version on this deployment, says stopped only when all are, and nothing of it goes again by itself, across a reopen', async () => {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.setMode('no-signal')
    const m1 = moved(h1, 1)
    made.crew.setFeatures([m1], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.standin.state.queue).toHaveLength(1)
    const draw = () => root.render(createElement(CrewShareSection, { feature: m1, view: made.crew.view(m1), session: made.crew, status: made.crew.state.status }))
    made.crew.subscribe(() => draw())
    await act(async () => draw())
    await click(button('Stop sharing'))
    await click(button('Tap again to stop sharing'))
    await flush()
    expect(text()).not.toContain('Stopped sharing')
    expect(text()).toContain('Stopping: the crew app does it when it has signal.')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.mine()).toHaveLength(0)
    // Reopened, the mark moved again: nothing goes by itself.
    made.crew.stop()
    const again = await started(setup({}, {}, made.standin, [...made.store.records.values()]), [moved(h1, 2)])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(again.mine()).toHaveLength(0)
    expect(again.calls('share') + again.calls('shareMany')).toBe(made.calls('share') + made.calls('shareMany'))
  })
})

// ---- R4 ----

describe('"stored" only after `sent`', () => {
  async function crewTree(made: ReturnType<typeof setup>) {
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const id = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!.id
    return () => made.crew.state.list!.items.find((i) => i.id === id)!
  }

  it('a take-back answered `gone`: may have gone, never "stored"; a change to danger shows as danger meanwhile', async () => {
    const made = await started(setup({ withMarks: true }))
    const tree = await crewTree(made)
    made.standin.setMode('no-signal')
    await made.crew.changeCondition(tree().id, 'danger')
    made.raw.remove = () => Promise.reject({ code: 'gone', message: 'Not held (made up).' })
    const note = made.crew.pendingChange(tree().id)!
    await made.crew.cancelChange(note.id)
    expect(made.crew.pendingChange(tree().id)).toMatchObject({ state: 'unsure' })
    expect(made.crew.conditionShown(tree())).toBe('danger')
  })

  it('a change no longer in the crew app’s queue, never answered `sent`: may have gone, not stored', async () => {
    const made = await started(setup({ withMarks: true }))
    const tree = await crewTree(made)
    made.standin.setMode('no-signal')
    await made.crew.changeCondition(tree().id, 'safe')
    made.standin.dropWaiting()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.pendingChange(tree().id)).toMatchObject({ state: 'unsure' })
  })

  it('a change with no answer is settled by a list asked after it too: never "Safe tree, by you" beside "this phone shows a danger tree"', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const made = await started(setup({ withMarks: true }))
    const tree = await crewTree(made)
    const real = made.raw.share as (item: unknown) => Promise<unknown>
    made.raw.share = (item: unknown) => (void real(item), new Promise(() => {}))
    const changing = made.crew.changeCondition(tree().id, 'safe')
    await vi.advanceTimersByTimeAsync(10_000)
    await changing
    made.raw.share = real
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(tree().condition!.state).toBe('safe')
    expect(made.crew.pendingChange(tree().id)).toBeUndefined()
    const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === tree().id)!
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn, session: made.crew, onClose: () => {} })))
    expect(text()).toContain('Marked safe by You (stand-in)')
    expect(text()).not.toContain('this phone shows a danger tree')
  })

  it('a Try again that is refused shows the refusal, not "didn’t answer"', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const made = await started(setup({ withMarks: true }))
    const tree = await crewTree(made)
    made.standin.setMode('never-answers')
    const changing = made.crew.changeCondition(tree().id, 'safe')
    await vi.advanceTimersByTimeAsync(10_000)
    await changing
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'not-allowed'
    const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === tree().id)!
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn, session: made.crew, onClose: () => {} })))
    await click(button('Try again'))
    await flush()
    expect(text()).toContain('Stand-in refused: not-allowed.')
  })
})

// ---- R5: every state says only what it can prove ----

/** The claims a sheet can make, as the words make them. */
function claims(root: HTMLElement): Set<string> {
  const t = root.textContent ?? ''
  const word = [...root.querySelectorAll('.crew-state-word')].map((e) => e.textContent)
  const out = new Set<string>()
  if (word.includes('Shared') || /Shared with the crew\b/.test(t) || /Shared \d{1,2}:\d{2}/.test(t)) out.add('shared')
  if (/the crew has it|The crew’s list (\([^)]*\) )?(still )?has it|\bstill has\b/i.test(t)) out.add('crew has')
  if (/the crew gets it\b/i.test(t)) out.add('crew gets')
  if (/the crew keeps|\bkeeps the earlier\b/i.test(t)) out.add('crew keeps')
  if (/\bstays? with the crew\b|\balready shared\b/i.test(t)) out.add('stays')
  if (/\bStopped\b|Taken off/.test(t)) out.add('stopped')
  if (/was stored|Marked safe for the crew\.|Marked a danger tree again for the crew\./.test(t)) out.add('stored')
  if (/Safe tree|has it as a safe tree|Marked safe by/.test(t)) out.add('safe')
  return out
}

describe('every state of a sheet says only what it proves', () => {
  async function ownSheet(made: ReturnType<typeof setup>, f: UserFeature) {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    await act(async () => root.render(createElement(CrewShareSection, { feature: f, view: made.crew.view(f), session: made.crew, status: made.crew.state.status })))
    await flush()
    return claims(host)
  }
  const none = (c: Set<string>, ...allowed: string[]) => [...c].filter((x) => !allowed.includes(x))

  it('an own mark: not shared, waiting, not confirmed, sent and listed, sent and not listed, refused, held, a change that won’t go, retyped, on another deployment', async () => {
    // Not shared.
    const h0 = pin('h0')
    const a = await started(setup(), [h0])
    expect(none(await ownSheet(a, h0))).toEqual([])
    // Waiting for signal.
    const h1 = pin('h1')
    const b = await started(setup({ mode: 'no-signal' }), [h1])
    await b.crew.share(h1)
    expect(none(await ownSheet(b, h1))).toEqual([])
    // Not confirmed.
    const c = await started(setup(), [h1])
    c.standin.setMode('never-answers')
    const sharing = c.crew.share(h1)
    await vi.advanceTimersByTimeAsync(10_000)
    await sharing
    expect(none(await ownSheet(c, h1))).toEqual([])
    // Sent and listed.
    const d = await started(setup(), [h1])
    await d.crew.share(h1)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(none(await ownSheet(d, h1), 'shared')).toEqual([])
    // Sent, and not in a list asked after (taken off elsewhere).
    d.standin.state.items = d.standin.state.items.filter((i) => i.by.key !== d.standin.state.me.key)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(none(await ownSheet(d, h1), 'shared')).toEqual([])
    // Refused.
    const e = await started(setup({ mode: 'refuse', refuseCode: 'not-allowed' }), [h1])
    await e.crew.share(h1)
    expect(none(await ownSheet(e, h1))).toEqual([])
    // Held (sharing can't go now) with a change made: the change doesn't promise the crew gets it.
    const g = await started(setup(), [h1])
    await g.crew.share(h1)
    g.standin.setMode('not-on-a-crew')
    g.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    const m = moved(h1, 1)
    g.crew.setFeatures([m], ['h1'])
    expect(none(await ownSheet(g, m), 'shared')).toEqual([])
    // A change to a type that can't go (a plain pin): never "the crew gets it".
    const p0 = { ...h1, symbol: '' }
    d.crew.setFeatures([p0], ['h1'])
    await d.crew.share(h1)
    expect((await ownSheet(d, p0)).has('crew gets')).toBe(false)
    // A shared danger tree retyped, not yet in a list: nothing said of what the crew has.
    const t1 = pin('t1', 'danger-tree')
    const r = await started(setup({ mode: 'no-signal' }), [t1])
    await r.crew.share(t1)
    const rt = { ...t1, symbol: 'hazard' }
    r.crew.setFeatures([rt], ['t1'])
    expect(none(await ownSheet(r, rt))).toEqual([])
    // On another deployment.
    const o = await started(setup(), [h1])
    await o.crew.share(h1)
    o.standin.changeCrewKey()
    o.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(none(await ownSheet(o, h1))).toEqual([])
    // Shared on two deployments, shown on the second: only what is shared here, never the other as an earlier version.
    await o.crew.share(h1)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(none(await ownSheet(o, h1), 'shared')).toEqual([])
    // An earlier version sent, the newest on its way: the crew keeps the earlier one, said.
    const v = await started(setup(), [h1])
    await v.crew.share(h1)
    v.standin.setMode('no-signal')
    const vm = moved(h1, 1)
    v.crew.setFeatures([vm], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(none(await ownSheet(v, vm), 'crew keeps')).toEqual([])
    // Being stopped, waiting for signal: nothing stopped, nothing kept, nothing shared said.
    await v.crew.stopMark('h1')
    expect(none(await ownSheet(v, vm))).toEqual([])
    // No earlier version ever reached the crew: no "keeps".
    const w = await started(setup({ mode: 'no-signal' }), [h1])
    await w.crew.share(h1)
    w.crew.setFeatures([vm], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(none(await ownSheet(w, vm))).toEqual([])
  })

  it('the share screen’s rows and the delete message', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const { deletedMarkWords } = await import('../src/lib/crew/words')
    const rows = async (made: ReturnType<typeof setup>) => {
      await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
      await flush()
      return claims(host)
    }
    // A danger tree on its way, retyped: the row claims nothing of the crew.
    const d1 = pin('d1', 'danger-tree')
    const a = await started(setup({ mode: 'no-signal' }), [d1])
    await a.crew.share(d1)
    a.crew.setFeatures([{ ...d1, symbol: 'hazard' }], [])
    expect(none(await rows(a))).toEqual([])
    // Deleted while still on its way: never "stays with the crew".
    const out = await a.crew.deleted(['d1'])
    const words = deletedMarkWords(out) ?? ''
    expect(/stays with the crew|already shared/.test(words)).toBe(false)
    // Deleted once stored: it stays, and may be said so.
    const b = await started(setup(), [d1])
    await b.crew.share(d1)
    expect(deletedMarkWords(await b.crew.deleted(['d1']))).toMatch(/stays with the crew/)
  })

  it('a tree’s change: waiting, no answer, may have gone, stored, overruled, refused', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    // A crew-mate's tree is shared by them (the list says so): only claims about this person's change are held to proof here.
    const sheet = async (made: ReturnType<typeof setup>, id: string) => {
      const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === id)!
      await act(async () => root.render(createElement(CrewMarkSheet, { drawn, session: made.crew, onClose: () => {} })))
      const c = claims(host)
      c.delete('shared')
      return c
    }
    const fresh = async (standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) => {
      const made = await started(setup({ withMarks: true, ...standin }, opts))
      await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
      return { made, id: made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!.id }
    }
    // Waiting.
    let { made, id } = await fresh()
    made.standin.setMode('no-signal')
    await made.crew.changeCondition(id, 'safe')
    expect(none(await sheet(made, id))).toEqual([])
    // May have gone (let go).
    made.standin.dropWaiting()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.pendingChange(id)?.state).toBe('unsure')
    expect(none(await sheet(made, id))).toEqual([])
    // May have gone (sent, not yet in a list): reached through the send itself.
    ;({ made, id } = await fresh())
    made.standin.setMode('no-signal')
    await made.crew.changeCondition(id, 'safe')
    made.standin.state.mode = 'signal'
    const realList = made.raw.list as () => Promise<unknown>
    made.raw.list = () => new Promise(() => {})
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.pendingChange(id)?.state).toBe('unsure')
    expect(none(await sheet(made, id))).toEqual([])
    made.raw.list = realList
    // No answer.
    ;({ made, id } = await fresh())
    made.standin.setMode('never-answers')
    const changing = made.crew.changeCondition(id, 'safe')
    await vi.advanceTimersByTimeAsync(10_000)
    await changing
    expect(none(await sheet(made, id))).toEqual([])
    // Stored, before a list: stored may be said, safe may not.
    ;({ made, id } = await fresh())
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(0)
    await made.crew.changeCondition(id, 'safe')
    expect(none(await sheet(made, id), 'stored')).toEqual([])
    // Overruled: stored, and the list says danger.
    ;({ made, id } = await fresh({}, { mono: () => NaN }))
    made.standin.crewMateMarks(id, 'danger', 'Crew-mate C (stand-in)')
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(0)
    await made.crew.changeCondition(id, 'safe')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.pendingChange(id)?.state).toBe('overruled')
    expect(none(await sheet(made, id), 'stored')).toEqual([])
    // Refused.
    ;({ made, id } = await fresh())
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'not-allowed'
    await made.crew.changeCondition(id, 'safe')
    expect(none(await sheet(made, id))).toEqual([])
  })
})

// ---- R6 ----

describe('a kind kept shared always has its off switch', () => {
  it('with none of it on the map, and when the crew app stops taking its type', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.shareKind('m:hotspot')
    made.crew.setFeatures([], [])
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await flush()
    expect(host.querySelector('[data-crew-kind="m:hotspot"]')).toBeTruthy()
    expect(button('Stop sharing these')).toBeTruthy()
    // The script stops listing the type: the row stays, says so, and switches off.
    made.standin.state.markTypes = ['danger-tree']
    made.crew.refresh('change')
    await act(async () => void (await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)))
    expect(host.querySelector('[data-crew-kind="m:hotspot"]')!.textContent).toContain('doesn’t take Hotspot marks now')
    expect(button('Stop sharing these')).toBeTruthy()
  })
})

// ---- R7 ----

describe('a refusing server isn’t asked again and again', () => {
  it('after a passing refusal, tries wait longer each time (with a cap); Try again tries at once', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2')])
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'unavailable'
    await made.crew.shareKind('m:hotspot')
    const first = made.calls('shareMany')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    const inTenMinutes = made.calls('shareMany') - first
    // 30 s, 1, 2, 4 min: at most a handful in ten minutes, never one every few seconds.
    expect(inTenMinutes).toBeGreaterThan(0)
    expect(inTenMinutes).toBeLessThanOrEqual(5)
    made.crew.resumeKept()
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.calls('shareMany')).toBeGreaterThan(first + inTenMinutes)
  })
})

// ---- R8 ----

describe('the list and the published text', () => {
  it('a mark with no usable `by` is shown, with no name, never as the person’s own; a track as on main', () => {
    const list = readList({
      fromServer: true,
      crewKey: 'k',
      items: [
        { id: 'm1', kind: 'mark', type: 'danger-tree', by: {}, state: 'sent', condition: 'danger' },
        { id: 'm2', kind: 'mark', type: 'hotspot', state: 'sent' },
        { id: 'm3', kind: 'mark', type: 'hotspot', by: { me: true }, state: 'sent' },
        { id: 't1', kind: 'track', by: {}, state: 'sent' },
      ],
    })
    expect(list.items.map((i) => i.id)).toEqual(['m1', 'm2', 'm3'])
    for (const i of list.items) expect(i.by).toMatchObject({ label: 'A crew-mate (no name given)', me: false, noName: true })
  })

  it('a resend of the same id with `replaces` answers the same as the first time', async () => {
    const made = await started(setup(), [pin('h1')])
    await made.crew.share(pin('h1'))
    const [v1] = made.mine()
    const built = buildMarkItem(pin('h2'), '00000000-0000-4000-8000-0000000000cc', new Date(T0), v1.id)
    if (!built.ok) throw new Error(built.message)
    const share = made.raw.share as (i: unknown) => Promise<unknown>
    const named = forDeployment(built.item, 'standin-key-1')
    expect(await share(named)).toEqual({ id: built.item.id, state: 'sent' })
    expect(await share(named)).toEqual({ id: built.item.id, state: 'sent' })
  })

  it('the docs say what the code does, and nothing of the other side’s protections', () => {
    const doc = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
    const s16 = doc.slice(doc.indexOf('## 16')).replace(/\s+/g, ' ')
    expect(s16).toContain('As everywhere in §16, it says only what the script promises the page.')
    expect(s16).not.toMatch(/maker no longer on the crew/)
    expect(s16).not.toMatch(/whether `list\(\)` should page/)
    expect(s16).toMatch(/`kinds` and `markTypes` in `status\(\)`, `shareMany\(items\)`, a mark's `type` and a new version's `replaces`/)
    expect(s16).toMatch(/up to 500 changes of a tree/)
    expect(s16).toMatch(/A mark entry with no usable `by`/)
    expect(s16).toMatch(/answers the same as the first time/)
    expect(readFileSync(resolve(ROOT, 'FEATURES.md'), 'utf8')).toContain('never before the crew’s list says so'.replace('’', "'"))
    expect(readFileSync(resolve(ROOT, 'docs/owner-data.md'), 'utf8')).toMatch(/`unsure`/)
  })
})

// ---- The small ones ----

describe('small', () => {
  it('back on an earlier deployment, the sheet speaks for that deployment’s share', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const first = made.standin.state.crewKey
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await made.crew.share(h1)
    made.standin.state.crewKey = first
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.view(h1)).toMatchObject({ kind: 'shared', state: 'sent' })
    expect((made.crew.view(h1) as { elsewhere?: boolean }).elsewhere).toBeFalsy()
  })

  it('after ten hours a “safe” never claims to be minutes newer than it is', () => {
    const note = { id: 'c1', item: 't1', to: 'safe' as const, tappedAt: T0, mono: 0, page: 'p1', state: 'sending' as const }
    const tenHours = 10 * 3600_000
    expect(waitedFor(note, { page: 'p1', mono: tenHours, clock: T0 + tenHours + 5 * 60_000 })).toBeNull()
  })

  it('the held sentence is said once on the share screen', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const made = await started(setup(), [pin('h1'), pin('h2')])
    await made.crew.shareKind('m:hotspot')
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'full'
    made.crew.setFeatures([pin('h1'), pin('h2'), pin('h3')], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.state.keptHeld).toBeTruthy()
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await flush()
    expect(text().split('Stand-in refused: full.').length - 1).toBe(1)
  })

  it('a pin retyped from a shared danger tree: its row says why it isn’t shareable as its new type', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    made.crew.setFeatures([{ ...d1, symbol: 'hazard' }], [])
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await flush()
    const row = host.querySelector('[data-crew-kind="m:hazard"]')!.textContent!
    // What the crew has of it is on its own sheet, from the crew's list: the row claims nothing about it.
    expect(row).toContain('1 shared as a danger tree before you gave it this type: see its sheet')
    expect(row).not.toMatch(/still has|can’t be shared/)
  })
})
