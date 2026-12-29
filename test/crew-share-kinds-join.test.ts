// @vitest-environment jsdom
/**
 * Sharing by kind, as the crew app's side answered §16.9 (2026-12-29): how
 * long a change waited, counting its time in the script's queue; which
 * change stands, and a stored change that doesn't; a change answered `gone`
 * or `full`; the mark types a script takes (`markTypes`), which bind both
 * sides; a moved or retyped mark naming the version it `replaces`; and names
 * that are no longer available. The stand-in (dev/crew-share-standin.ts)
 * plays the script's side as answered.
 *
 * Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, STANDIN_MARK_TYPES, STANDIN_MAX_CHANGES, type StandinOptions } from '../dev/crew-share-standin'
import { readMarkTypes, readStatus, wrapBridge } from '../src/lib/crew/bridge'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { buildMarkItem, MARK_TYPES } from '../src/lib/crew/mark-item'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import { CHANGE_GONE, conditionLine, pendingChangeWords } from '../src/lib/crew/words'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = resolve(import.meta.dirname, '..')
const T0 = Date.parse('2026-08-02T18:00:00Z')
const DAY = 24 * 3600_000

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

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  let n = 0
  const store = memoryShareStore()
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store,
    kindStore: memoryKindStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    // The page's steady count, kept with the clock so the two agree.
    mono: () => Date.now() - T0,
    ...opts,
  })
  const calls = (name: string) => s.calls.filter((c) => c === name).length
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  return { standin: s, crew, store, calls, mine, raw: s.bridge as Record<string, unknown> }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = []) {
  made.crew.setFeatures(features, [])
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(0)
  return made
}

/** The crew-mate's danger tree from the stand-in's seed, the list in. */
async function crewTree(made: ReturnType<typeof setup>) {
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
  const id = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!.id
  return () => made.crew.state.list!.items.find((i) => i.id === id)!
}

const props = (item: { geojson: unknown }) => (item.geojson as { properties: Record<string, unknown> }).properties

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
const buttons = () => [...host.querySelectorAll('button')]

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

describe('how long a change waited: the page’s time plus the script’s queue', () => {
  it('the script adds the time a change sat in its own queue', async () => {
    const made = await started(setup({ withMarks: true }))
    const tree = await crewTree(made)
    made.standin.setMode('no-signal')
    const tapped = Date.now()
    await made.crew.changeCondition(tree().id, 'safe')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    const [c] = made.standin.state.changes[tree().id]
    expect(Date.parse(c.madeAt!)).toBe(tapped)
  })

  it('null from the page, a clock that went back while queued, or over 30 days: not known; a danger of unknown age counts as made when it arrives', async () => {
    const made = await started(setup({ withMarks: true }, { mono: () => NaN }))
    const tree = await crewTree(made)
    // Null from the page, a safe, no danger stored: it stands (as if made when it arrived).
    await made.crew.changeCondition(tree().id, 'safe')
    expect(made.standin.state.changes[tree().id].slice(-1)[0]).toMatchObject({ state: 'safe', madeAt: null })
    // A danger of unknown age: made when it arrived.
    made.standin.crewMateMarks(tree().id, 'danger')
    const queued = setup({ withMarks: true, mode: 'no-signal' })
    await started(queued)
    const qTree = await crewTree(queued)
    await queued.crew.changeCondition(qTree().id, 'danger')
    vi.setSystemTime(Date.now() - 3600_000)
    queued.standin.setMode('signal')
    queued.standin.sendWaiting()
    const [back] = queued.standin.state.changes[qTree().id]
    expect(back.madeAt).toBe(back.storedAt)
    // Over 30 days in all: not known.
    const old = setup({ withMarks: true, mode: 'no-signal' })
    await started(old)
    const oTree = await crewTree(old)
    await old.crew.changeCondition(oTree().id, 'safe')
    await vi.advanceTimersByTimeAsync(31 * DAY)
    old.standin.setMode('signal')
    old.standin.sendWaiting()
    expect(old.standin.state.changes[oTree().id][0].madeAt).toBeNull()
  })
})

describe('which change stands, and a stored change that doesn’t', () => {
  it('a safe of unknown age with a danger change stored doesn’t stand: `sent`, but the list says danger, and the page says so plainly', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const made = await started(setup({ withMarks: true }, { mono: () => NaN }))
    const tree = await crewTree(made)
    made.standin.crewMateMarks(tree().id, 'danger', 'Crew-mate C (stand-in)')
    made.crew.askList()
    await vi.advanceTimersByTimeAsync(0)
    expect(await made.crew.changeCondition(tree().id, 'safe')).toEqual({ ok: true, stored: true })
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(tree().condition).toMatchObject({ state: 'danger', by: 'Crew-mate C (stand-in)' })
    expect(made.crew.pendingChange(tree().id)).toMatchObject({ state: 'overruled', to: 'safe' })
    const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === tree().id)!
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn, session: made.crew, onClose: () => {} })))
    expect(text()).toContain('Your “safe” was stored, but it doesn’t stand: the crew’s list has this tree as a danger tree')
    expect(text()).not.toMatch(/Waiting|once the crew’s list comes in/)
    expect(buttons().some((b) => b.textContent === 'Dismiss')).toBe(true)
  })

  it('changes come in the script’s order, the last standing; every allowed change is stored, a repeat too; a tree’s limit refuses `full`', async () => {
    const made = await started(setup({ withMarks: true }))
    const tree = await crewTree(made)
    made.standin.crewMateMarks(tree().id, 'safe', 'Crew-mate B (stand-in)')
    await made.crew.changeCondition(tree().id, 'safe')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.standin.state.changes[tree().id]).toHaveLength(2)
    expect(tree().condition).toMatchObject({ state: 'safe', by: 'You (stand-in)' })
    for (let i = made.standin.state.changes[tree().id].length; i < STANDIN_MAX_CHANGES; i++) made.standin.crewMateMarks(tree().id, i % 2 ? 'danger' : 'safe')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const to = made.crew.conditionShown(tree()) === 'safe' ? 'danger' : 'safe'
    expect(await made.crew.changeCondition(tree().id, to)).toMatchObject({ ok: false, code: 'full' })
    expect(made.crew.pendingChange(tree().id)).toMatchObject({ state: 'refused', refused: { code: 'full', message: expect.stringContaining('all the changes it can take') } })
  })

  it('a change answered `gone` (the tree was taken off): said in the page’s own words, until dismissed', async () => {
    const made = await started(setup({ withMarks: true }))
    const tree = await crewTree(made)
    const id = tree().id
    made.standin.state.items = made.standin.state.items.filter((i) => i.id !== id)
    expect(await made.crew.changeCondition(id, 'safe')).toMatchObject({ ok: false, code: 'gone' })
    expect(made.crew.pendingChange(id)).toMatchObject({ state: 'refused', refused: { code: 'gone', message: CHANGE_GONE } })
  })
})

describe('names', () => {
  it('neither a missing name nor one no longer available is ever worded “no longer on the crew”', () => {
    expect(conditionLine({ state: 'safe', madeAt: T0, storedAt: T0 })).toMatch(/a crew-mate \(no name given\)/)
    expect(conditionLine({ state: 'safe', byLeft: true, madeAt: T0, storedAt: T0 })).toMatch(/a crew-mate \(no name given\)/)
    const src = ['src/lib/crew/words.ts', 'src/lib/crew/bridge.ts', 'src/components/CrewKinds.tsx', 'src/map/crew-layer.ts']
      .map((f) => readFileSync(resolve(ROOT, f), 'utf8'))
      .join('\n')
    expect(src).not.toMatch(/['`]Someone no longer on the crew|No longer on the crew['`]|by someone no longer on the crew/)
    expect(pendingChangeWords('safe', 'overruled', false)).not.toMatch(/no longer/)
  })
})

describe('the mark types a script takes bind both sides', () => {
  it('status() lists them; the page reads only keys it knows; a script that takes marks and lists none gets none', () => {
    expect([...readMarkTypes(['hotspot', 'danger-tree', 'not-a-type', 'safe-tree', 7])]).toEqual(['hotspot', 'danger-tree'])
    expect(readMarkTypes(undefined).size).toBe(0)
    expect(readStatus({ canShare: true, crewKey: 'k', kinds: ['track', 'mark'] }).markTypes.size).toBe(0)
    // The crew app's copy of the table and the page's are the same, and neither has the safe tree.
    expect([...STANDIN_MARK_TYPES]).toEqual([...MARK_TYPES])
  })

  it('a type the script doesn’t take: not offered, not counted, never sent; said on the share screen', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const h = pin('h1')
    const st = pin('s1', 'structure')
    const made = await started(setup({ markTypes: ['hotspot'] }), [h, st])
    expect([...made.crew.kindsHere().keys()]).toEqual(['m:hotspot'])
    expect(made.crew.view(st)).toMatchObject({ kind: 'none', problem: expect.stringContaining('doesn’t take Structure marks yet') })
    expect(await made.crew.share(st)).toMatchObject({ ok: false })
    expect((await made.crew.shareKind('m:structure')).ok).toBe(false)
    await made.crew.shareKind('m:hotspot')
    made.crew.setFeatures([h, st, pin('s2', 'structure')], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.mine().map((i) => props(i).type)).toEqual(['hotspot'])
    expect(made.calls('share')).toBe(0)
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
    expect(text()).toContain('2 Structure marks: not shareable with this crew app yet')
    expect(text()).not.toMatch(/Structure.*waiting/)
  })

  it('a script that takes marks and lists no types: none is offered or sent, and the screen says why', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const made = setup()
    const real = made.raw.status as () => Promise<Record<string, unknown>>
    made.raw.status = () => real().then(({ markTypes: _drop, ...rest }) => (void _drop, rest))
    await started(made, [pin('h1')])
    expect(made.crew.takesMarks).toBe(true)
    expect(made.crew.noTypeList).toBe(true)
    expect(made.crew.kindsHere().size).toBe(0)
    expect(await made.crew.share(pin('h2'))).toMatchObject({ ok: false })
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
    expect(text()).toContain('hasn’t said which kinds, so none is shared from here yet')
    expect(made.calls('share') + made.calls('shareMany')).toBe(0)
  })

  it('the stand-in refuses a type off its list, and safe-tree outright', async () => {
    const made = await started(setup({ markTypes: ['hotspot'] }))
    const share = made.raw.share as (item: unknown) => Promise<unknown>
    const built = buildMarkItem(pin('s1', 'structure'), '00000000-0000-4000-8000-0000000000aa', new Date(T0))
    if (!built.ok) throw new Error(built.message)
    await expect(share(built.item)).rejects.toMatchObject({ code: 'not-valid' })
    const tree = JSON.parse(JSON.stringify(built.item))
    tree.geojson.properties.type = 'safe-tree'
    await expect(share(tree)).rejects.toMatchObject({ code: 'not-valid', message: expect.stringContaining('not on the join’s list') })
  })

  it('docs: a new symbol key is a join change, shareable only once the script lists it', () => {
    const symbols = readFileSync(resolve(ROOT, 'docs/symbols.md'), 'utf8').replace(/\s+/g, ' ')
    expect(symbols).toMatch(/a new key is a change to the join/i)
    const doc = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
    const proposal = doc.slice(doc.indexOf('### 16.9')).replace(/\s+/g, ' ')
    expect(proposal).toMatch(/`markTypes`/)
    expect(proposal).toMatch(/shares none and says so/)
  })
})

describe('a moved or retyped mark names the version it replaces', () => {
  it('the new version carries `replaces`; the crew app takes the old one off with it; the page asks no take-off of its own', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const [first] = made.mine()
    let sent: Record<string, unknown> | undefined
    const realShare = made.raw.share as (item: unknown) => Promise<unknown>
    made.raw.share = (item: unknown) => ((sent = item as Record<string, unknown>), realShare(item))
    made.crew.setFeatures([{ ...h1, coordinates: [-120.5, 50.5] }], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(sent).toMatchObject({ kind: 'mark', replaces: first.id })
    expect(Object.keys(props(sent as { geojson: unknown })).sort()).toEqual(['kind', 'markedAt', 'type', 'v'])
    expect(made.mine().map((i) => i.id)).toEqual([sent!.id])
    expect(made.calls('remove')).toBe(0)
    expect([...made.store.records.values()].map((r) => r.id)).toEqual([sent!.id])
  })

  it('edited twice with no signal: the unsent version is taken back first, the latest names the sent one; after signal only the latest', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const [first] = made.mine()
    made.standin.setMode('no-signal')
    made.crew.setFeatures([{ ...h1, symbol: 'structure' }], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    made.crew.setFeatures([{ ...h1, symbol: 'camp' }], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.standin.state.queue.map((q) => [props(q.item!).type, q.replaces])).toEqual([['camp', first.id]])
    expect(made.calls('remove')).toBe(1)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.mine().map((i) => props(i).type)).toEqual(['camp'])
    expect(made.calls('remove')).toBe(1)
  })

  it('an unsent version not taken back: nothing newer goes (it would name a version that may already be replaced)', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.setMode('no-signal')
    made.crew.setFeatures([{ ...h1, symbol: 'structure' }], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    const realRemove = made.raw.remove as (id: unknown) => Promise<unknown>
    made.raw.remove = () => Promise.reject({ code: 'unavailable', message: 'Not now (made up).' })
    const before = made.calls('share')
    made.crew.setFeatures([{ ...h1, symbol: 'camp' }], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.calls('share')).toBe(before)
    expect(made.standin.state.queue.map((q) => props(q.item!).type)).toEqual(['structure'])
    made.raw.remove = realRemove
  })

  it('a `replaces` naming anything but the sharer’s own item on the deployment is refused', async () => {
    const made = await started(setup({ withMarks: true }), [pin('h1')])
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const theirs = made.crew.state.list!.items.find((i) => i.kind === 'mark' && !i.by.me)!
    const built = buildMarkItem(pin('h2'), '00000000-0000-4000-8000-0000000000bb', new Date(T0), theirs.id)
    if (!built.ok) throw new Error(built.message)
    await expect((made.raw.share as (i: unknown) => Promise<unknown>)(built.item)).rejects.toMatchObject({ code: 'not-valid' })
  })
})

describe('§16.9 says what was agreed', () => {
  const proposal = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
    .slice(readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8').indexOf('### 16.9'))
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
  it('waiting time, which change stands, `sent` means stored, gone and full, replaces, names', () => {
    expect(proposal).toMatch(/The script adds the time the change spends in its own queue/i)
    expect(proposal).toMatch(/over 30 days/)
    expect(proposal).toMatch(/`sent` means stored/)
    expect(proposal).toMatch(/`condition` always equals the last change/)
    expect(proposal).toMatch(/`replaces`/)
    expect(proposal).toMatch(/no longer available at all/)
  })
  it('marks whole in the list, paged: the agreed direction, plainly not built on the page yet', () => {
    expect(proposal).toMatch(/Agreed direction, not built on the page yet/)
    expect(proposal).toMatch(/`next`/)
  })
})
