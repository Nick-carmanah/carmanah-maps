// @vitest-environment jsdom
/**
 * Sharing by kind (docs/crew-app-handoff.md §16.9): every control on a
 * mark's sheet does what it says, a danger tree is never stopped for a
 * delete or a kind switched off, nothing found here is ever "stopped", the
 * share screen claims nothing it can't see, a change made with no signal
 * reads right as soon as the crew's list can say, and the smaller promises
 * of the third review (a refused version cleared, a refusing server not
 * asked again and again, counts per mark).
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
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore, type ShareRecord } from '../src/lib/crew/shares'
import { deletedMarkWords, NOTHING_TO_REPLACE } from '../src/lib/crew/words'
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
  const raw = s.bridge as Record<string, (...a: unknown[]) => Promise<unknown>>
  return { standin: s, crew, store, calls, mine, raw }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = []) {
  made.crew.setFeatures(features, [])
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(0)
  return made
}
const typeOf = (i: { geojson: unknown }) => (i.geojson as { properties: { type: string } }).properties.type

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
const buttons = () => [...host.querySelectorAll('button')]
const button = (label: string) => buttons().find((b) => b.textContent === label)
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))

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

async function ownSheet(made: ReturnType<typeof setup>, f: UserFeature) {
  const { CrewShareSection } = await import('../src/components/CrewShare')
  const draw = () => root.render(createElement(CrewShareSection, { feature: f, view: made.crew.view(f), session: made.crew, status: made.crew.state.status }))
  made.crew.subscribe(() => draw())
  await act(async () => draw())
  await flush()
}

// ---- The crew app's answer: a refused version is cleared with remove() ----

describe('a version refused after queuing', () => {
  it('is cleared with remove(id) once waiting() shows it refused, and the older version stays with the crew', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const [v1] = made.mine()
    made.standin.setMode('no-signal')
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    made.standin.refuseWaiting('not-valid', 'Refused (made up).')
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(made.calls('remove')).toBe(1)
    expect(made.standin.state.queue).toHaveLength(0)
    expect(made.mine().map((i) => i.id)).toEqual([v1.id])
  })
})

// ---- T1 ----

describe('every control on a mark’s sheet does what it says', () => {
  it('a danger tree shared on two deployments: no "Stop the earlier version", and no one tap takes it off', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await made.crew.share(d1)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await ownSheet(made, d1)
    expect(button('Stop the earlier version')).toBeUndefined()
    expect(made.crew.view(d1)).toMatchObject({ kind: 'shared', older: [] })
    // Every button but the two-tap one, tapped once: nothing taken off.
    for (const b of buttons().filter((x) => x.textContent !== 'Take it off for the crew')) await click(b)
    expect(made.calls('remove')).toBe(0)
    expect(made.mine()).toHaveLength(1)
  })
})

// ---- T2 ----

describe('a danger tree is never stopped for a delete or a kind switched off', () => {
  it('a hotspot retyped to a danger tree with no signal, then deleted: the danger tree isn’t stopped, and the words say so', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.setMode('no-signal')
    made.crew.setFeatures([{ ...h1, symbol: 'danger-tree' }], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    const out = await made.crew.deleted(['h1'])
    expect(made.calls('remove')).toBe(0)
    expect(out).toMatchObject({ stopped: 0, stayed: 0, stayedPending: 1 })
    expect(deletedMarkWords(out)).toMatch(/still on its way to the crew app and isn’t taken back/)
    expect(deletedMarkWords(out)).not.toMatch(/stays with the crew/)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(made.mine().map(typeOf)).toEqual(['danger-tree'])
  })

  it('switching the hotspot kind off never stops a pin whose newest version is a danger tree', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.setMode('no-signal')
    made.crew.setFeatures([{ ...h1, symbol: 'danger-tree' }], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    // Back to a hotspot here: the danger tree on its way is left as it is.
    made.crew.setFeatures([h1], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await made.crew.stopKind('m:hotspot')
    expect(made.calls('remove')).toBe(0)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(made.mine().map(typeOf)).toEqual(['danger-tree'])
  })
})

// ---- T3 ----

describe('nothing found here is never "stopped"', () => {
  it('a Stop waiting for signal, then another deployment: its sheet says where it is, and no Stop here claims to have stopped it', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.setMode('no-signal')
    expect(await made.crew.stopMark('h1')).toMatchObject({ ok: true, waiting: 1 })
    made.standin.setMode('signal')
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const removes = made.calls('remove')
    expect(await made.crew.stopMark('h1')).toMatchObject({ ok: false, code: 'elsewhere' })
    expect(made.calls('remove')).toBe(removes)
    await ownSheet(made, h1)
    expect(text()).toContain('Being stopped on another deployment')
    expect(button('Stop again')).toBeUndefined()
    expect(text()).not.toMatch(/Stopped sharing|Taken off for the crew/)
  })
})

// ---- T4 ----

describe('the share screen claims nothing it can’t see', () => {
  it('a danger tree shared with no signal, retyped to Hazard: its row never says the crew has it', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup({ mode: 'no-signal' }), [d1])
    await made.crew.share(d1)
    made.crew.setFeatures([{ ...d1, symbol: 'hazard' }], [])
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await flush()
    const row = host.querySelector('[data-crew-kind="m:hazard"]')!.textContent!
    expect(row).not.toMatch(/crew (still )?has|still has/)
    expect(row).toContain('see its sheet')
  })
})

// ---- T5 ----

describe('"The crew keeps the earlier version" only when it does', () => {
  it('never when no earlier version reached the crew, and never while stopping', async () => {
    const h1 = pin('h1')
    const made = await started(setup({ mode: 'no-signal' }), [h1])
    await made.crew.share(h1)
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await ownSheet(made, moved(h1, 1))
    expect(text()).not.toContain('The crew keeps the earlier version')
    await made.crew.stopMark('h1')
    await ownSheet(made, moved(h1, 1))
    expect(text()).not.toContain('The crew keeps the earlier version')
  })

  it('said while an earlier version was sent and the newest is on its way', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.setMode('no-signal')
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await ownSheet(made, moved(h1, 1))
    expect(text()).toContain('The crew keeps the earlier version until this one is sent.')
  })
})

// ---- T6: signal returning, each order of answers ----

describe('a change made with no signal reads right as soon as the list can say', () => {
  async function offlineSafe() {
    const made = await started(setup({ withMarks: true }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const id = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!.id
    made.standin.setMode('no-signal')
    await made.crew.changeCondition(id, 'safe')
    expect(made.crew.pendingChange(id)).toMatchObject({ state: 'waiting' })
    return { made, id, tree: () => made.crew.state.list!.items.find((i) => i.id === id)! }
  }

  it('waiting() first: the list is asked soon, not at the minute, and the tree reads safe with nothing saying it waits', async () => {
    const { made, id, tree } = await offlineSafe()
    // Signal back (a list asked then, before the send, proves nothing), then the send.
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(0)
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(made.crew.pendingChange(id)).toBeUndefined()
    expect(made.crew.conditionShown(tree())).toBe('safe')
  })

  it('the list first: a list asked after the change was handed over, showing it standing, settles it; heading and note agree', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const { made, id, tree } = await offlineSafe()
    // waiting() slow to answer; the list free to go at once.
    const realWaiting = made.raw.waiting
    made.raw.waiting = () => new Promise((done) => setTimeout(() => done(realWaiting()), 3000))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    // Signal back without an event of its own: the first list asked is the one after the send.
    made.standin.state.mode = 'signal'
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(500)
    expect(tree().condition!.state).toBe('safe')
    expect(made.crew.pendingChange(id)).toBeUndefined()
    const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === id)!
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn, session: made.crew, onClose: () => {} })))
    expect(host.querySelector('h2')!.textContent).toContain('marked safe')
    expect(text()).not.toMatch(/Waiting for signal|danger tree to everyone|may have gone/)
  })

  it('a change that leaves the queue unconfirmed (let go): a refused Try again proves nothing; it stays “may have gone”', async () => {
    const { made, id } = await offlineSafe()
    made.standin.dropWaiting()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.pendingChange(id)).toMatchObject({ state: 'unsure', unanswered: true })
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'not-allowed'
    await made.crew.retryChange(made.crew.pendingChange(id)!.id)
    expect(made.crew.pendingChange(id)).toMatchObject({ state: 'unsure' })
  })
})

// ---- Small ----

describe('small', () => {
  it('Stop on a row in "Shared by you" stops a mark as its sheet does: every version, never sent again by itself after a reopen', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    // Moved with no signal: two versions, the one sent and the one waiting.
    made.standin.setMode('no-signal')
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.store.records.size).toBe(2)
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    await flush()
    await click(buttons().find((b) => b.textContent === 'Stop sharing'))
    await click(button('Tap again'))
    await flush()
    // Every version is being stopped, and each note keeps that the person asked.
    expect([...made.store.records.values()].map((r) => [r.state, !!r.stopAsked])).toEqual([
      ['removing', true],
      ['removing', true],
    ])
    made.crew.stop()
    const again = await started(setup({}, {}, made.standin, [...made.store.records.values()]), [moved(h1, 2)])
    again.standin.setMode('signal')
    again.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(again.mine()).toHaveLength(0)
  })

  it('after "Share it as it is now", the refusal no longer stands: the next move goes', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.clearMark(made.mine()[0].id)
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(await made.crew.share(moved(h1, 1))).toEqual({ ok: true, state: 'sent' })
    made.crew.setFeatures([moved(h1, 2)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.view(moved(h1, 2))).not.toHaveProperty('changeRefused')
    expect(made.mine()).toHaveLength(1)
    expect(NOTHING_TO_REPLACE).not.toMatch(/any more/)
  })

  it('a kept kind refused `nothing-to-replace`: the words and the button both say "Share it as it is now"', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.shareKind('m:hotspot')
    made.standin.clearMark(made.mine()[0].id)
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await ownSheet(made, moved(h1, 1))
    expect(text()).toContain('Share it as it is now if the crew should have it.')
    expect(button('Share it as it is now')).toBeTruthy()
    expect(button('Share with crew')).toBeUndefined()
  })

  it('a refusal after queuing, every time: automatic tries still wait longer each time; and a timer that finds the app unable to share is set again', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2')])
    made.standin.setMode('no-signal')
    const realMany = made.raw.shareMany
    made.raw.shareMany = (items: unknown) =>
      realMany(items).then((answer) => {
        made.standin.refuseWaiting('unavailable', 'Not now (made up).')
        return answer
      })
    await made.crew.shareKind('m:hotspot')
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(made.calls('shareMany')).toBeLessThanOrEqual(6)
    // The next timer finds the app unable to share; the one after, able: tried again by itself.
    made.standin.setMode('not-on-a-crew')
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    made.standin.setMode('signal')
    made.raw.shareMany = realMany
    const before = made.calls('shareMany')
    await vi.advanceTimersByTimeAsync(16 * 60_000)
    expect(made.calls('shareMany')).toBeGreaterThan(before)
  })

  it('counts: shared but not in a fresh list is said apart; a danger tree with two versions counts once when deleted', async () => {
    const both = [pin('h1'), pin('h2')]
    const made = await started(setup(), both)
    await made.crew.share(both[0])
    await made.crew.share(both[1])
    made.standin.state.items = made.standin.state.items.filter((i) => i.by.key !== made.standin.state.me.key)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ sent: 0, notListed: 2 })
    const d1 = pin('d1', 'danger-tree')
    const two = await started(setup(), [d1])
    await two.crew.share(d1)
    two.standin.setMode('no-signal')
    two.crew.setFeatures([moved(d1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(two.store.records.size).toBe(2)
    const out = await two.crew.deleted(['d1'])
    expect(out.stayed + out.stayedPending).toBe(1)
  })

  it('the docs: no take-back on an edit, a flat 2 s, nothing-to-replace among the codes, remove() by what the id is', () => {
    const doc = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8').replace(/\s+/g, ' ')
    expect(doc).not.toMatch(/one never sent taken back|relies on it when a mark changes with no signal|within 2 s and 1 %/)
    expect(doc).toMatch(/`full` \(and, proposed in §16\.9 for a mark's new version, `nothing-to-replace`; agreed in §16\.9 item 10, `crew-changed`\)/)
    expect(doc).toMatch(/acts by what the id is at that moment/)
    expect(doc).not.toMatch(/Until the join says, the page doesn't call it while another version/)
    expect(readFileSync(resolve(ROOT, 'src/lib/crew/session.ts'), 'utf8')).not.toMatch(/still on its way and not sent is taken back/)
  })
})

// ---- Fourth review ----

describe('a passing hold is looked at only at the growing wait', () => {
  it('an hour unable to share (canShare false), then an hour with status() failing: status() asked only at the wait, nothing sent', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2')])
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'unavailable'
    await made.crew.shareKind('m:hotspot')
    expect(made.crew.state.keptHeld).toBeTruthy()
    made.standin.setMode('not-on-a-crew')
    await vi.advanceTimersByTimeAsync(0)
    const s0 = made.calls('status')
    const m0 = made.calls('shareMany')
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    // 30 s, 1, 2, 4, 8, 15, 15, 15 min: a handful, never one every 5 s.
    expect(made.calls('status') - s0).toBeLessThanOrEqual(10)
    expect(made.calls('shareMany')).toBe(m0)
    made.standin.setMode('throws')
    await vi.advanceTimersByTimeAsync(0)
    const s1 = made.calls('status')
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    // At the cap: about every 15 minutes.
    expect(made.calls('status') - s1).toBeLessThanOrEqual(6)
    expect(made.calls('shareMany')).toBe(m0)
    expect(made.crew.state.keptHeld).toBeTruthy()
  })
})

describe('fourth review, small', () => {
  it('a change sent before any waiting() saw it queued still asks the list soon, and settles', async () => {
    const made = await started(setup({ withMarks: true }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const id = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!.id
    // waiting() slow: the first one asked answers only after the send.
    const realWaiting = made.raw.waiting
    made.raw.waiting = () => new Promise((done) => setTimeout(() => done(realWaiting()), 3000))
    made.standin.setMode('no-signal')
    await made.crew.changeCondition(id, 'safe')
    await vi.advanceTimersByTimeAsync(2000)
    made.standin.state.mode = 'signal'
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(made.crew.pendingChange(id)).toBeUndefined()
    expect(made.crew.conditionShown(made.crew.state.list!.items.find((i) => i.id === id)!)).toBe('safe')
  })

  it('"Stop all" stays when everything shared of a kind is not in the crew’s list now', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const both = [pin('h1'), pin('h2')]
    const made = await started(setup(), both)
    await made.crew.share(both[0])
    await made.crew.share(both[1])
    made.standin.state.items = made.standin.state.items.filter((i) => i.by.key !== made.standin.state.me.key)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await flush()
    const row = host.querySelector('[data-crew-kind="m:hotspot"]')!
    expect(row.textContent).toContain('2 shared but not in the crew’s list now')
    expect([...row.querySelectorAll('button')].some((b) => b.textContent === 'Stop all')).toBe(true)
  })

  it('a shared danger tree, its move refused, then retyped: no "Share this version" (never replaced by another type)', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'not-valid'
    made.crew.setFeatures([moved(d1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    made.standin.setMode('signal')
    const retyped = { ...moved(d1, 1), symbol: 'hazard' }
    made.crew.setFeatures([retyped], ['d1'])
    expect(made.crew.view(retyped)).toMatchObject({ kind: 'shared', retyped: true, changeRefused: expect.any(String) })
    await ownSheet(made, retyped)
    expect(button('Share this version')).toBeUndefined()
  })

  it('stopping a kind where some stay says what happened to the others too', async () => {
    const { stoppedKindWords } = await import('../src/lib/crew/words')
    expect(stoppedKindWords({ stopped: 1, waiting: 0, notConfirmed: 0, stayed: 1 }, 'Hotspot marks')).toMatch(/The other one was stopped/)
    expect(stoppedKindWords({ stopped: 0, waiting: 2, notConfirmed: 0, stayed: 1 }, 'Hotspot marks')).toMatch(/Stopping the other 2: the crew app does it when it has signal/)
  })

  it('the wait after passing refusals starts again from the shortest when a queued share turns sent', async () => {
    const h1 = pin('h1')
    const made = await started(setup({ mode: 'no-signal' }), [h1])
    await made.crew.share(h1)
    ;(made.crew as unknown as { passingTries: number }).passingTries = 3
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.view(h1)).toMatchObject({ state: 'sent' })
    expect((made.crew as unknown as { passingTries: number }).passingTries).toBe(0)
  })
})
