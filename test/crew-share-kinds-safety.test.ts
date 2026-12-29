// @vitest-environment jsdom
/**
 * Sharing by kind, the cases where something could leave that the person
 * didn't choose, or a tree could read safe when it may not be
 * (docs/crew-app-handoff.md §16.9): a tree's condition kept through a
 * reopen, never safe ahead of a list asked after the person's own change, a
 * change taken back, how long a change waited, a shared danger tree given
 * another type, runs that end when the person stops them, the deployment a
 * thing was shared on, and words that say only what is so.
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
import { readList, wrapBridge } from '../src/lib/crew/bridge'
import { memoryKindStore, type KindSettings, type KindStore } from '../src/lib/crew/kinds'
import { CrewSession, HOLD_WAIT_MIN_MS, LIST_EVERY_MS, MAX_DRAWN_MARKS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore, type ShareRecord } from '../src/lib/crew/shares'
import { markShareProblem, MARK_TYPES } from '../src/lib/crew/mark-item'
import { memoryChangeStore, readChangeNote, waitedFor, type ChangeNote } from '../src/lib/crew/condition'
import { conditionLine, pendingChangeWords } from '../src/lib/crew/words'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = resolve(import.meta.dirname, '..')
const T0 = Date.parse('2026-08-02T18:00:00Z')

let pinN = 0
const pin = (id: string, symbol = 'hotspot', extra: Partial<UserFeature> = {}): UserFeature => {
  pinN++
  return {
    id,
    kind: 'pin',
    name: `Made-up ${symbol} ${id}`,
    notes: 'Made-up notes that stay on this phone.',
    color: '#f97316',
    coordinates: [-120.61 + pinN * 0.0007, 50.412 + pinN * 0.0003],
    symbol,
    layerId: 'marks',
    createdAt: T0 - 60_000 + pinN,
    updatedAt: T0 - 60_000,
    ...extra,
  }
}
const walk = (n: number, lon = -120.62) => Array.from({ length: n }, (_, i) => [lon + i * 2e-5, 50.41 + i * 1.5e-5])
const track = (id: string, lon = -120.62): UserFeature => {
  const coordinates = walk(200, lon)
  return {
    id,
    kind: 'line',
    name: `Made-up ${id}`,
    notes: '',
    color: '#38bdf8',
    coordinates,
    times: coordinates.map((_, i) => T0 - 600_000 + i * 3000),
    layerId: 'tracks',
    createdAt: T0 - 600_000,
    updatedAt: T0,
  }
}

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}, initial: ShareRecord[] = [], shared?: ReturnType<typeof createCrewStandin>) {
  const target = new EventTarget()
  const s = shared ?? createCrewStandin({ target, ...standin })
  const store = memoryShareStore(initial)
  const kinds = memoryKindStore()
  let n = 0
  const crew = new CrewSession(wrapBridge(s.bridge, shared ? new EventTarget() : target)!, {
    store,
    kindStore: kinds,
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ...opts,
  })
  const calls = (name: string) => s.calls.filter((c) => c === name).length
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  const raw = s.bridge as Record<string, unknown>
  return { standin: s, store, kinds, crew, calls, mine, raw }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = [], open: string[] = []) {
  made.crew.setFeatures(features, open)
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(0)
  return made
}

const settle = () => vi.advanceTimersByTimeAsync(0)
/** What goes by itself waits for a status() answer asked for then (at status()'s pace). */
const goes = () => vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
const props = (item: { geojson: unknown }) => (item.geojson as { properties: Record<string, unknown> }).properties

/** shareMany() that answers after `ms`, counting calls: a batch can be seen on its way. */
function slowBatches(raw: Record<string, unknown>, ms = 50) {
  const real = raw.shareMany as (items: unknown[]) => Promise<unknown>
  const sizes: number[] = []
  raw.shareMany = (items: unknown[]) => {
    sizes.push(items.length)
    return new Promise((done) => setTimeout(() => done(real(items)), ms))
  }
  return sizes
}

let root: Root
let host: HTMLElement
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const buttons = (within: ParentNode = host) => [...within.querySelectorAll('button')]
const button = (label: string | RegExp, within: ParentNode = host) =>
  buttons(within).find((b) => (typeof label === 'string' ? b.textContent === label : label.test(b.textContent ?? '')))
const text = () => host.textContent ?? ''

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

/** A crew-mate's danger tree in the list (the stand-in's seed), marked safe by another crew-mate, the list in. */
async function safeCrewTree(made: ReturnType<typeof setup>) {
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
  const tree = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
  made.standin.crewMateMarks(tree.id, 'safe', 'Person A (stand-in)')
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
  const listed = () => made.crew.state.list!.items.find((i) => i.id === tree.id)!
  expect(made.crew.conditionShown(listed())).toBe('safe')
  return listed
}

/**
 * A list has just been read, so none is asked for the next minute: a change
 * made now isn't followed by an ask already under way (an ask is two runs,
 * danger trees first, and the second, asked after the change, would rightly
 * settle it).
 */
async function listJustRead(made: ReturnType<typeof setup>) {
  await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
  made.crew.askList()
  await vi.advanceTimersByTimeAsync(100)
}

// ---- 1. A change is kept in the person's own database ----

describe('a change of a tree is kept in the person’s own database, through a reopen', () => {
  it('the page builds its session with the person’s own change store, as it does their shares and kinds', async () => {
    const page = await import('../src/lib/crew/page')
    const { crewSessionOptions } = await import('../src/hooks/useCrew')
    const opts = crewSessionOptions(page)
    expect(page.ownerChangeStore).toBeTruthy()
    expect(opts.changeStore).toBe(page.ownerChangeStore)
    expect(opts.store).toBe(page.ownerShareStore)
    expect(opts.kindStore).toBe(page.ownerKindStore)
  })

  it('every state a change can be in reads back from the database as it was kept', () => {
    const base = { id: 'c1', item: 't1', to: 'danger', tappedAt: T0, mono: 5, page: 'p1', crewKey: 'k1' }
    expect(readChangeNote({ ...base, state: 'stored', storedAt: T0 + 5, storedPage: 'p1' })).toEqual({ ...base, state: 'stored', storedAt: T0 + 5, storedPage: 'p1' })
    expect(readChangeNote({ ...base, state: 'refused', refused: { code: 'not-allowed', message: 'No (made up).' } })).toMatchObject({ state: 'refused', refused: { code: 'not-allowed' } })
    expect(readChangeNote({ ...base, state: 'sending', unanswered: true })).toMatchObject({ state: 'sending', unanswered: true })
    // A refused note without the app's words is damaged: never trusted.
    expect(readChangeNote({ ...base, state: 'refused' })).toBeNull()
  })

  it('closed and opened again with a change back to danger waiting: still there, still a danger tree here, and it can be taken back', async () => {
    const changes = memoryChangeStore()
    const first = await started(setup({ withMarks: true }, { changeStore: changes }))
    const listed = await safeCrewTree(first)
    first.standin.setMode('no-signal')
    expect(await first.crew.changeCondition(listed().id, 'danger')).toEqual({ ok: true, stored: false })
    first.crew.stop()
    // The same crew app, a new page.
    const again = await started(setup({}, { changeStore: changes }, [], first.standin))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = again.crew.state.list!.items.find((i) => i.id === listed().id)!
    expect(again.crew.pendingChange(tree.id)).toMatchObject({ to: 'danger', state: 'waiting' })
    expect(again.crew.conditionShown(tree)).toBe('danger')
    expect(await again.crew.cancelChange(again.crew.pendingChange(tree.id)!.id)).toEqual({ ok: true })
    expect(first.standin.state.queue).toHaveLength(0)
    expect(again.crew.conditionShown(tree)).toBe('safe')
  })
})

// ---- 2. Never safe from a list older than the person's own change to danger ----

describe('the person’s own change back to danger: a danger tree on this phone until a list asked after says otherwise', () => {
  it('stored: danger at once, and still danger until a list asked after; then the list says what it is, with who and when', async () => {
    const made = await started(setup({ withMarks: true }))
    const listed = await safeCrewTree(made)
    made.crew.askList()
    await settle()
    expect(await made.crew.changeCondition(listed().id, 'danger')).toEqual({ ok: true, stored: true })
    // The list in hand is older than the change: it says safe, and this phone says danger.
    expect(listed().condition!.state).toBe('safe')
    expect(made.crew.conditionShown(listed())).toBe('danger')
    expect(made.crew.shownAs(listed())).toBe('danger-tree')
    expect(made.crew.pendingChange(listed().id)).toMatchObject({ state: 'stored' })
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.pendingChange(listed().id)).toBeUndefined()
    expect(made.crew.conditionShown(listed())).toBe('danger')
    expect(conditionLine(listed().condition)).toMatch(/^Marked a danger tree again by You \(stand-in\)/)
  })

  it('a saved copy of the list (not from the server) never stands for a change: still danger; a server list asked after does, and an overruled change is said', async () => {
    const made = await started(setup({ withMarks: true }))
    const listed = await safeCrewTree(made)
    const id = listed().id
    await listJustRead(made)
    await made.crew.changeCondition(id, 'danger')
    // Pretend the crew's list still says safe (as an older copy would).
    made.standin.state.changes[id] = made.standin.state.changes[id].filter((c) => c.state === 'safe')
    made.standin.setMode('no-signal')
    // Its kept copy newer than the list held (it reached the server just after), so the page takes it: it still settles nothing.
    made.standin.state.reachedAt = new Date(Date.now() + 1).toISOString()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.list!.fromServer).toBe(false)
    expect(made.crew.conditionShown(listed())).toBe('danger')
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    // Stored, but the list asked after says otherwise: that stands, and it is said plainly until dismissed.
    expect(made.crew.pendingChange(id)).toMatchObject({ state: 'overruled' })
    expect(made.crew.conditionShown(listed())).toBe('safe')
    expect(pendingChangeWords('danger', 'overruled', false)).toMatch(/was stored, but a change made later stands/)
    await made.crew.dismissChange(made.crew.pendingChange(id)!.id)
    expect(made.crew.pendingChange(id)).toBeUndefined()
  })

  it('across a reopen: a stored change to danger stays danger until the new page’s first list from the server', async () => {
    const changes = memoryChangeStore()
    const first = await started(setup({ withMarks: true }, { changeStore: changes }))
    const listed = await safeCrewTree(first)
    const id = listed().id
    await listJustRead(first)
    await first.crew.changeCondition(id, 'danger')
    first.crew.stop()
    first.standin.state.changes[id] = first.standin.state.changes[id].filter((c) => c.state === 'safe')
    first.standin.setMode('no-signal')
    const again = await started(setup({}, { changeStore: changes }, [], first.standin))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = again.crew.state.list!.items.find((i) => i.id === id)!
    expect(tree.condition!.state).toBe('safe')
    expect(again.crew.conditionShown(tree)).toBe('danger')
  })

  it('a change the crew app refuses stays said, in its words, until the person dismisses it', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const made = await started(setup({ withMarks: true }))
    const listed = await safeCrewTree(made)
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'not-allowed'
    const draw = () =>
      root.render(createElement(CrewMarkSheet, { drawn: made.crew.state.drawnMarks.find((d) => d.item.id === listed().id)!, session: made.crew, onClose: () => {} }))
    made.crew.subscribe(() => draw())
    await act(async () => draw())
    await click(button('Mark it a danger tree again…'))
    await click(button('Danger tree again for everyone'))
    await flush()
    expect(text()).toContain('Not marked a danger tree again: the crew app refused it.')
    expect(text()).toContain('Stand-in refused: not-allowed.')
    await act(async () => void (await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)))
    expect(text()).toContain('Stand-in refused: not-allowed.')
    await click(button('Dismiss'))
    expect(text()).not.toContain('Stand-in refused')
    expect(made.crew.pendingChange(listed().id)).toBeUndefined()
  })
})

// ---- 3. A change not yet gone can be taken back ----

describe('a change not yet gone is taken back with one tap', () => {
  it('waiting for signal: Don’t send this change takes it off the crew app’s queue, and only then says so', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const made = await started(setup({ withMarks: true }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const drawn = made.crew.state.drawnMarks.find((d) => d.mark.type === 'danger-tree')!
    made.standin.setMode('no-signal')
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn, session: made.crew, onClose: () => {} })))
    await click(button('Mark it safe for the crew…'))
    await click(button('Mark safe for everyone'))
    await flush()
    expect(made.standin.state.queue).toHaveLength(1)
    // Said once, by the note.
    expect(text().split('Waiting for signal').length - 1).toBe(1)
    await click(button('Don’t send this change'))
    await flush()
    expect(made.standin.state.queue).toHaveLength(0)
    expect(text()).toContain('Taken back: nothing was changed for the crew.')
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.standin.state.changes).toEqual({})
  })

  it('after no answer, the words never say it is a danger tree to everyone (it may have been stored)', async () => {
    expect(pendingChangeWords('safe', 'sending', false)).not.toMatch(/danger tree to everyone/)
    expect(pendingChangeWords('safe', 'sending', false)).toMatch(/may or may not have gone/)
    expect(pendingChangeWords('safe', 'waiting', false)).toMatch(/Until it goes, it is a danger tree to everyone, here too/)
    const made = await started(setup({ withMarks: true }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const tree = made.crew.state.list!.items.find((i) => i.symbol === 'danger-tree')!
    made.standin.setMode('never-answers')
    const changing = made.crew.changeCondition(tree.id, 'safe')
    await vi.advanceTimersByTimeAsync(10_000)
    expect(await changing).toMatchObject({ ok: false })
    expect(made.crew.pendingChange(tree.id)).toMatchObject({ state: 'sending', unanswered: true })
  })
})

// ---- 4. How long a change waited ----

describe('how long a change waited: only a number the page can stand behind', () => {
  it('the steady count alone can stop while a phone sleeps: when it and the clock disagree, null', () => {
    const note = { id: 'c1', item: 't1', to: 'safe' as const, tappedAt: T0, mono: 0, page: 'p1', state: 'sending' as const }
    // Five minutes by the steady count, three hours by the clock: an old change claiming to be new. Not trusted.
    expect(waitedFor(note, { page: 'p1', mono: 300_000, clock: T0 + 3 * 3600_000 })).toBeNull()
    // Agreeing: the larger of the two, so a change never claims to be newer than it is.
    expect(waitedFor(note, { page: 'p1', mono: 300_000, clock: T0 + 300_500 })).toBe(300_500)
  })

  it('§16.9 says the number covers only the time before the page handed the change over; the script adds its own queue', () => {
    const doc = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
    const proposal = doc.slice(doc.indexOf('### 16.9')).replace(/\*\*/g, '').replace(/\s+/g, ' ')
    expect(proposal).toMatch(/only the time before the page handed the change to the script/)
    expect(proposal).toMatch(/the script adds the time the change spends in its own queue/i)
  })
})

// ---- 5. A shared danger tree given another type ----

describe('a shared danger tree given another type on the maker’s phone', () => {
  it('never takes it off or replaces it by itself; a safe tree is never sent as a mark', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    const [shared] = made.mine()
    const retyped = { ...d1, symbol: 'safe-tree' }
    made.crew.setFeatures([retyped], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.mine().map((i) => [i.id, props(i).type])).toEqual([[shared.id, 'danger-tree']])
    expect(made.calls('remove')).toBe(0)
    expect(made.crew.view(retyped)).toMatchObject({ kind: 'shared', stays: true, retyped: true })
    expect(MARK_TYPES).not.toContain('safe-tree')
    expect(markShareProblem(pin('s1', 'safe-tree'))?.message).toMatch(/A safe tree isn’t shared as a mark/)
    expect(await made.crew.share(pin('s2', 'safe-tree'))).toMatchObject({ ok: false })
    // Given a hotspot's type: the same.
    made.crew.setFeatures([{ ...d1, symbol: 'hotspot' }], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.mine().map((i) => props(i).type)).toEqual(['danger-tree'])
  })

  it('its sheet says the crew’s tree is unchanged and what the two real choices are', async () => {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const retyped = { ...d1, symbol: 'safe-tree' }
    made.crew.setFeatures([retyped], [])
    await act(async () =>
      root.render(createElement(CrewShareSection, { feature: retyped, view: made.crew.view(retyped), session: made.crew, status: made.crew.state.status })),
    )
    await flush()
    expect(text()).toContain('The crew’s list still has it as a danger tree where you shared it')
    expect(text()).toContain('For the crew, mark it safe or take it off for the crew below')
    expect(text()).not.toContain('the crew gets it as it is now when you close this sheet')
    expect(button('Mark it safe for the crew…')).toBeTruthy()
    expect(button('Take it off for the crew')).toBeTruthy()
  })

  it('moved: it goes as a new danger tree at the new place (a new item starts as danger), and the old one comes off', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    const [old] = made.mine()
    made.standin.crewMateMarks(old.id, 'safe', 'Person A (stand-in)')
    made.crew.setFeatures([{ ...d1, coordinates: [-120.5, 50.5] }], [])
    await goes()
    await settle()
    const [now] = made.mine()
    expect(made.mine()).toHaveLength(1)
    expect(now.id).not.toBe(old.id)
    expect(made.standin.state.changes[now.id]).toBeUndefined()
  })
})

// ---- 6. A run already going stops when the person stops it ----

describe('a run of batches ends when what it is for ends', () => {
  it('“Stop sharing these” during a run: no more batches go, and what the batch on its way took is stopped', async () => {
    const pins = Array.from({ length: 600 }, (_, i) => pin(`h${i}`))
    const made = await started(setup(), pins)
    const sizes = slowBatches(made.raw)
    const sharing = made.crew.shareKind('m:hotspot')
    await vi.advanceTimersByTimeAsync(10)
    expect(sizes).toEqual([100])
    const stopping = made.crew.stopKind('m:hotspot')
    await vi.advanceTimersByTimeAsync(10 * STATUS_EVERY_MS)
    await sharing
    expect(await stopping).toMatchObject({ stopped: 100 })
    expect(sizes).toEqual([100])
    expect(made.mine()).toHaveLength(0)
  })

  it('the deployment changes during a run: no batch after that goes (the one already handed over can’t be called back)', async () => {
    const pins = Array.from({ length: 300 }, (_, i) => pin(`h${i}`))
    const made = await started(setup(), pins)
    const sizes = slowBatches(made.raw)
    const sharing = made.crew.shareKind('m:hotspot')
    await vi.advanceTimersByTimeAsync(10)
    made.standin.changeCrewKey()
    await vi.advanceTimersByTimeAsync(10 * STATUS_EVERY_MS)
    await sharing
    expect(sizes).toEqual([100])
    expect(made.mine().length).toBeLessThanOrEqual(100)
  })

  it('a mark deleted before its batch goes is never sent', async () => {
    const pins = Array.from({ length: 250 }, (_, i) => pin(`h${i}`))
    const made = await started(setup(), pins)
    slowBatches(made.raw)
    const sharing = made.crew.shareKind('m:hotspot')
    await vi.advanceTimersByTimeAsync(10)
    made.crew.setFeatures(pins.slice(0, 100), [])
    await vi.advanceTimersByTimeAsync(10 * STATUS_EVERY_MS)
    await sharing
    expect(made.mine()).toHaveLength(100)
    expect([...made.store.records.values()].every((r) => Number(r.featureId.slice(1)) < 100)).toBe(true)
  })

  it('a switch-off the phone couldn’t save is said, and holds while the page is open', async () => {
    let failing = false
    const inner = memoryKindStore()
    const kinds: KindStore = {
      read: () => inner.read(),
      write: (s: KindSettings) => (failing ? Promise.reject(new Error('full (made up)')) : inner.write(s)),
    }
    const both = [pin('h1'), pin('h2')]
    const made = await started(setup({}, { kindStore: kinds }), both)
    await made.crew.shareKind('m:hotspot')
    failing = true
    expect(await made.crew.stopKind('m:hotspot')).toMatchObject({ unsaved: true })
    expect(made.crew.state.keptUnsaved).toBe(true)
    expect(made.crew.isKept('m:hotspot')).toBe(false)
    made.crew.setFeatures([...both, pin('h3')], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.mine()).toHaveLength(0)
  })

  it('“Don’t share this one” the phone couldn’t save still holds: the mark doesn’t go when its sheet closes', async () => {
    let failing = false
    const inner = memoryKindStore()
    const kinds: KindStore = { read: () => inner.read(), write: (s) => (failing ? Promise.reject(new Error('full (made up)')) : inner.write(s)) }
    const h1 = pin('h1')
    const made = await started(setup({}, { kindStore: kinds }), [h1])
    await made.crew.shareKind('m:hotspot')
    const h2 = pin('h2')
    made.crew.setFeatures([h1, h2], ['h2'])
    failing = true
    await made.crew.leaveOut('h2')
    made.crew.setFeatures([h1, h2], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.mine()).toHaveLength(1)
    expect(made.crew.state.keptUnsaved).toBe(true)
  })
})

// ---- 7. The deployment ----

describe('nothing goes by itself to another deployment than the one it is for', () => {
  it('a mark shared on one deployment, moved on another with every switch off: nothing is sent', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const before = made.calls('share') + made.calls('shareMany')
    made.crew.setFeatures([{ ...h1, coordinates: [-120.5, 50.5] }], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.calls('share') + made.calls('shareMany')).toBe(before)
  })

  it('a late list for the old deployment, after status() named the new one, never makes a kind kept again', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.shareKind('m:hotspot')
    const oldKey = made.standin.state.crewKey
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.isKept('m:hotspot')).toBe(false)
    const real = made.raw.list as () => Promise<Record<string, unknown>>
    made.raw.list = () => real().then((l) => ({ ...l, crewKey: oldKey }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.isKept('m:hotspot')).toBe(false)
    const before = made.calls('share') + made.calls('shareMany')
    made.crew.setFeatures([h1, pin('h2')], [])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    expect(made.calls('share') + made.calls('shareMany')).toBe(before)
  })
})

// ---- 8. The share screen after a deployment change ----

describe('the share screen on a new deployment', () => {
  it('counts only what is shared here; what is shared on another one is said as that, and can be shared here', async () => {
    const pins = [pin('h1'), pin('h2'), pin('h3')]
    const made = await started(setup(), pins)
    await made.crew.shareKind('m:hotspot')
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ sent: 3 })
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ sent: 0, elsewhere: 3 })
    expect(await made.crew.shareKind('m:hotspot')).toMatchObject({ ok: true, taken: 3 })
    expect(made.mine()).toHaveLength(3)
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ sent: 3, elsewhere: 0 })
  })

  it('tracks too: “Share 2 tracks…” on the new deployment, and the row says they’re shared on another one', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const tracks = [track('t1'), track('t2', -120.6)]
    const made = await started(setup(), tracks)
    await made.crew.shareKind('track')
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await flush()
    expect(text()).toContain('2 shared on another deployment, not this one')
    expect(button('Share 2 tracks…')).toBeTruthy()
  })

  it('a mark shared on another deployment: its sheet says so and offers to share it here, never a Stop that can’t reach it', async () => {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await act(async () =>
      root.render(createElement(CrewShareSection, { feature: h1, view: made.crew.view(h1), session: made.crew, status: made.crew.state.status })),
    )
    expect(text()).toContain('Shared on another deployment')
    expect(button('Share with this crew')).toBeTruthy()
    expect(button(/Stop sharing/)).toBeUndefined()
  })
})

// ---- 9. The maker's sheet says only what the crew's list says ----

describe('the maker’s danger tree: what the crew sees, only from the crew’s list', () => {
  async function part(feature: UserFeature, standin: StandinOptions = {}) {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const made = await started(setup(standin), [feature])
    const draw = () =>
      root.render(createElement(CrewShareSection, { feature, view: made.crew.view(feature), session: made.crew, status: made.crew.state.status }))
    made.crew.subscribe(() => draw())
    await act(async () => draw())
    await flush()
    return made
  }

  it('waiting to go: nothing is said of what the crew sees (the crew has nothing yet)', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await part(d1, { mode: 'no-signal' })
    await act(async () => void (await made.crew.share(d1)))
    await flush()
    expect(made.crew.view(d1)).toMatchObject({ state: 'waiting' })
    expect(text()).not.toMatch(/The crew sees it as/)
    expect(text()).not.toMatch(/The crew’s list .*has it as/)
  })

  it('sent and in the list: the list’s word, with the list’s time', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await part(d1)
    await act(async () => void (await made.crew.share(d1)))
    await act(async () => void (await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)))
    expect(text()).toMatch(/The crew’s list \(as of [^)]+\) has it as a danger tree\./)
  })

  it('a crew-mate’s tree changed back by this person: the old “Marked safe by” line never stands under “Danger tree”', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const made = await started(setup({ withMarks: true }))
    const listed = await safeCrewTree(made)
    made.standin.setMode('no-signal')
    await made.crew.changeCondition(listed().id, 'danger')
    const drawn = made.crew.state.drawnMarks.find((d) => d.item.id === listed().id)!
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn, session: made.crew, onClose: () => {} })))
    expect(text()).toContain('Danger tree')
    expect(text()).not.toContain('Marked safe by Person A')
    expect(host.querySelector('h2')!.textContent).not.toContain('marked safe')
  })
})

// ---- 10. "Sharing new … as you make them" only while they go ----

describe('a kind kept shared is said as going only while it goes', () => {
  it('the crew app can’t share now: the line says none goes, and why', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const made = await started(setup(), [pin('h1')])
    await made.crew.shareKind('m:hotspot')
    made.standin.setMode('not-on-a-crew')
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    await flush()
    expect(text()).not.toContain('Sharing new Hotspot marks as you make them')
    expect(text()).toMatch(/Your Hotspot marks are kept shared on this deployment, but none goes now: /)
  })

  it('held by something passing (unavailable): lifted by itself once the crew app says it can share, and what was held goes', async () => {
    const both = [pin('h1'), pin('h2')]
    const made = await started(setup(), both)
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'unavailable'
    await made.crew.shareKind('m:hotspot')
    expect(made.crew.state.keptHeld).toBeTruthy()
    made.standin.setMode('signal')
    made.crew.refresh('online')
    // After a passing refusal the first automatic try waits HOLD_WAIT_MIN_MS.
    await vi.advanceTimersByTimeAsync(HOLD_WAIT_MIN_MS + 3 * STATUS_EVERY_MS)
    expect(made.crew.state.keptHeld).toBeNull()
    expect(made.mine()).toHaveLength(2)
  })
})

// ---- The small ones ----

describe('the list, read as the script gives it', () => {
  const entry = (extra: Record<string, unknown>) =>
    readList({
      fromServer: true,
      crewKey: 'k',
      items: [{ id: 't1', kind: 'mark', type: 'danger-tree', by: { label: 'A', key: 'a' }, state: 'sent', canChange: true, ...extra }],
    }).items[0].condition!

  it('the standing change is the last one in the script’s order; safe only with it, never by a clock', () => {
    const at = (ms: number) => new Date(T0 + ms).toISOString()
    // Said safe, but the last change says danger: danger, whatever the times.
    expect(entry({ condition: 'safe', changes: [{ state: 'safe', by: { label: 'B' }, madeAt: at(9), storedAt: at(9) }, { state: 'danger', by: { label: 'C' }, madeAt: at(1), storedAt: at(1) }] }).state).toBe(
      'danger',
    )
    // Said safe with no change at all: danger.
    expect(entry({ condition: 'safe' }).state).toBe('danger')
    expect(entry({ condition: 'safe', changes: [] }).state).toBe('danger')
    // Said safe, last change safe: safe, with who and when.
    expect(entry({ condition: 'safe', changes: [{ state: 'danger', madeAt: at(9), storedAt: at(9) }, { state: 'safe', by: { label: 'B' }, madeAt: at(1), storedAt: at(1) }] })).toMatchObject({
      state: 'safe',
      by: 'B',
    })
  })

  it('a change with no name and no word that its maker left reads “no name given”, never “no longer on the crew”', () => {
    const c = entry({ condition: 'safe', changes: [{ state: 'safe', by: {}, madeAt: new Date(T0).toISOString(), storedAt: new Date(T0).toISOString() }] })
    expect(c.byLeft).toBeFalsy()
    expect(conditionLine(c)).toMatch(/^Marked safe by a crew-mate \(no name given\)/)
    // A name the crew app says is no longer available: also only "no name given" (someone who has only come off the crew keeps theirs).
    expect(conditionLine({ state: 'safe', byLeft: true, madeAt: T0, storedAt: T0 })).toMatch(/^Marked safe by a crew-mate \(no name given\)/)
  })

  it('a list longer than the page reads is said on screen', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const made = await started(setup())
    const real = made.raw.list as () => Promise<Record<string, unknown>>
    made.raw.list = () =>
      real().then((l) => ({
        ...l,
        items: Array.from({ length: 1001 }, (_, i) => ({ id: `x${i}`, kind: 'track', by: { label: 'A', key: 'a' }, state: 'sent', sharedAt: new Date(T0).toISOString() })),
      }))
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    expect(text()).toContain('The crew’s list is longer than this map reads at once')
  })
})

describe('the map', () => {
  it('more crew marks than are drawn: danger trees not marked safe are kept, never pushed out by newer hotspots', async () => {
    const made = await started(setup())
    const tree = made.standin.addCrewMark('Crew-mate T (stand-in)', 'danger-tree')
    vi.setSystemTime(T0 + 60_000)
    for (let i = 0; i < MAX_DRAWN_MARKS + 20; i++) made.standin.addCrewMark('Crew-mate H (stand-in)', 'hotspot')
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.crew.state.marksNotDrawn.overLimit).toBeGreaterThan(0)
    expect(made.crew.state.drawnMarks.some((d) => d.item.id === tree)).toBe(true)
  })

  it('the maker’s own danger tree marked safe by a crew-mate: shown beside their pin, the pin itself untouched', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    const [rec] = [...made.store.records.values()]
    made.standin.crewMateMarks(rec.id, 'safe', 'Crew-mate B (stand-in)')
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.ownSafe).toEqual([{ id: rec.id, position: d1.coordinates }])
    expect(d1.symbol).toBe('danger-tree')
    const layer = readFileSync(resolve(ROOT, 'src/map/crew-layer.ts'), 'utf8')
    expect(layer).toContain("'icon-image': 'sym-safe-tree'")
  })
})

describe('the screens', () => {
  it('Close stays at the top of the share screen, and its buttons are big enough to tap', () => {
    const css = readFileSync(resolve(ROOT, 'src/components/crew.css'), 'utf8')
    expect(css).toMatch(/\.sheet-wrap > \.tool-sheet\.crew-kinds \{\s*overflow: hidden;/)
    expect(css).toMatch(/\.crew-kinds \.btn,[\s\S]*?min-height: 44px;/)
    expect(css).toMatch(/\.crew-condition \.btn/)
  })
})

describe('§16 says what the code does', () => {
  const doc = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
  const s16 = doc.slice(doc.indexOf('## 16'))
  it('kinds come from status(), shareMany is named, a mark has four properties, nothing is kept of marks others took off', () => {
    const s161 = s16.slice(s16.indexOf('### 16.1'), s16.indexOf('### 16.2'))
    expect(s161).not.toMatch(/calls below, before its `load` event \(and, proposed in §16\.9, `kinds`\)/)
    expect(s161).toMatch(/`kinds` in `status\(\)`/)
    expect(s16.slice(0, s16.indexOf('### 16.1'))).toContain('shareMany')
    expect(s16).not.toMatch(/exactly the six properties/)
    expect(s16).not.toMatch(/someone else took off/)
    expect(s16).toMatch(/the last one stands/)
  })
  it('the public text keeps to what the page sees', () => {
    expect(s16).not.toMatch(/Whether that changes your privacy wording/)
    expect(s16).not.toMatch(/account/i)
    expect(readFileSync(resolve(ROOT, 'docs/symbols.md'), 'utf8')).toMatch(/\b67\b/)
  })
})

// Keep the type import used (a note's shape, for readers of these tests).
export type { ChangeNote }
