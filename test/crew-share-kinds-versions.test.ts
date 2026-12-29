// @vitest-environment jsdom
/**
 * The versions of a shared mark (docs/crew-app-handoff.md §16.9, as the crew
 * app's side promised it, 2026-12-29): each new version names the newest
 * one the page handed over, sent or not, and the page never takes one back
 * as part of an edit; the crew has exactly one version, never two, never
 * none; `nothing-to-replace`; Stop as one `remove()`; and a change of a tree
 * that never follows to its new version. The stand-in plays the script.
 *
 * Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, STANDIN_MAX_MARKS, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge, forDeployment } from '../src/lib/crew/bridge'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { buildMarkItem } from '../src/lib/crew/mark-item'
import { memoryChangeStore } from '../src/lib/crew/condition'
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import { CHANGE_GONE, NOTHING_TO_REPLACE } from '../src/lib/crew/words'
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
let idN = 900
const item = (f: UserFeature, replaces?: string) => {
  const built = buildMarkItem(f, `00000000-0000-4000-8000-${String(++idN).padStart(12, '0')}`, new Date(T0), replaces)
  if (!built.ok) throw new Error(built.message)
  // A write names the deployment it is for (§16.9 item 10).
  return forDeployment(built.item, 'standin-key-1')
}

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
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

const coordsOf = (i: { geojson: unknown }) => (i.geojson as { geometry: { coordinates: number[] } }).geometry.coordinates

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)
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

describe('what the script promises (the stand-in plays it)', () => {
  it('`replaces` may name any earlier version: the swap takes out whichever is live', async () => {
    const made = await started(setup())
    const h = pin('h1')
    const v1 = item(h)
    await made.raw.share(v1)
    const v2 = item(moved(h, 1), v1.id)
    expect(await made.raw.share(v2)).toEqual({ id: v2.id, state: 'sent' })
    // Naming v1 after v2 went in still swaps v2 out.
    const v3 = item(moved(h, 2), v1.id)
    expect(await made.raw.share(v3)).toEqual({ id: v3.id, state: 'sent' })
    expect(made.mine().map((i) => i.id)).toEqual([v3.id])
  })

  it('a queued version refused: the one after it takes over what it named', async () => {
    const made = await started(setup())
    const h = pin('h1')
    const v1 = item(h)
    await made.raw.share(v1)
    made.standin.setMode('no-signal')
    const v2 = item(moved(h, 1), v1.id)
    await made.raw.share(v2)
    made.standin.state.queue[0].refused = { code: 'not-valid', message: 'Made up.' }
    const v3 = item(moved(h, 2), v2.id)
    await made.raw.share(v3)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(made.mine().map((i) => i.id)).toEqual([v3.id])
  })

  it('a swap is one in, one out: an edit of a shared mark is never refused as `full`', async () => {
    const made = await started(setup())
    const many = Array.from({ length: STANDIN_MAX_MARKS }, (_, i) => item(pin(`f${i}`)))
    for (const it of many) await made.raw.share(it)
    await expect(made.raw.share(item(pin('one-more')))).rejects.toMatchObject({ code: 'full' })
    const edit = item(moved(pin('f0'), 1), many[0].id)
    expect(await made.raw.share(edit)).toEqual({ id: edit.id, state: 'sent' })
  })
})

describe('the page: no take-back, one version, nothing-to-replace', () => {
  it('a lost answer, then a second edit: the crew has exactly the latest', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const real = made.raw.share
    made.raw.share = (it: unknown) => (void real(it), new Promise(() => {}))
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 10_000)
    made.raw.share = real
    made.crew.setFeatures([moved(h1, 2)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + LIST_EVERY_MS)
    expect(made.mine()).toHaveLength(1)
    expect(coordsOf(made.mine()[0])).toEqual(moved(h1, 2).coordinates)
    expect(made.calls('remove')).toBe(0)
  })

  it('`nothing-to-replace` at once: said in the page’s words, notes let go, and "Share it as it is now" is a plain share', async () => {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.clearMark(made.mine()[0].id)
    const m1 = moved(h1, 1)
    made.crew.setFeatures([m1], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.store.records.size).toBe(0)
    const draw = () => root.render(createElement(CrewShareSection, { feature: m1, view: made.crew.view(m1), session: made.crew, status: made.crew.state.status }))
    made.crew.subscribe(() => draw())
    await act(async () => draw())
    expect(text()).toContain(NOTHING_TO_REPLACE)
    let sent: Record<string, unknown> | undefined
    const real = made.raw.share
    made.raw.share = (it: unknown) => ((sent = it as Record<string, unknown>), real(it))
    await click(button('Share it as it is now'))
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
    await click([...host.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Share with crew'))
    await act(async () => void (await vi.advanceTimersByTimeAsync(0)))
    expect(sent).toBeTruthy()
    expect('replaces' in sent!).toBe(false)
    expect(made.mine()).toHaveLength(1)
  })

  it('`nothing-to-replace` after queuing: said, and the crew has none of it', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const [v1] = made.mine()
    made.standin.setMode('no-signal')
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    made.standin.clearMark(v1.id)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    expect(made.mine()).toHaveLength(0)
    expect(made.crew.view(moved(h1, 1))).toMatchObject({ kind: 'none', refused: NOTHING_TO_REPLACE, replaceGone: true })
  })
})

describe('Stop is one remove() on the newest', () => {
  it('a mark moved with no signal: one call takes off the live version and cancels the queued one', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    made.standin.setMode('no-signal')
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(await made.crew.stopMark('h1')).toMatchObject({ ok: true, waiting: 2 })
    expect(made.calls('remove')).toBe(1)
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(made.mine()).toHaveLength(0)
  })

  it('the newest answers `gone` (never there): the next older is asked; `gone` counts as done there', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await made.crew.share(h1)
    const real = made.raw.share
    // A version the script never took (its call never answered, nothing stored).
    made.raw.share = () => new Promise(() => {})
    made.crew.setFeatures([moved(h1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 10_000)
    made.raw.share = real
    expect(made.store.records.size).toBe(2)
    expect(await made.crew.stopMark('h1')).toMatchObject({ ok: true })
    expect(made.mine()).toHaveLength(0)
    expect(made.store.records.size).toBe(0)
  })
})

describe('a change never follows a tree to its new version', () => {
  it('a "safe" naming a tree since moved answers `gone`: said in the page’s words; the new tree is a danger tree with nothing safe drawn', async () => {
    const d1 = pin('d1', 'danger-tree')
    const made = await started(setup(), [d1])
    await made.crew.share(d1)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const old = made.crew.state.list!.items.find((i) => i.by.me && i.symbol === 'danger-tree')!
    made.crew.setFeatures([moved(d1, 1)], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.mine().map((i) => i.id)).not.toContain(old.id)
    expect(await made.crew.changeCondition(old.id, 'safe')).toMatchObject({ ok: false, code: 'gone' })
    expect(made.crew.pendingChange(old.id)).toMatchObject({ state: 'refused', refused: { message: CHANGE_GONE } })
    expect(CHANGE_GONE).toMatch(/moved, replaced or taken off .* the change wasn’t applied\. A tree moved is a danger tree at its new place until someone marks it\./)
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    const fresh = made.crew.state.list!.items.find((i) => i.by.me && i.symbol === 'danger-tree')!
    expect(fresh.condition!.state).toBe('danger')
    expect(made.standin.state.changes[fresh.id]).toBeUndefined()
    expect(made.crew.state.ownSafe).toEqual([])
  })
})

describe('§16.9', () => {
  const proposal = readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
    .slice(readFileSync(resolve(ROOT, 'docs/crew-app-handoff.md'), 'utf8').indexOf('### 16.9'))
    .replace(/\*\*/g, '')
    .replace(/\s+/g, ' ')
  it('says what the script promises the page', () => {
    expect(proposal).toContain('Once the newest version is stored, the crew has exactly that one; until then, the last stored one. Never two, never none.')
    expect(proposal).toMatch(/never calls `remove\(\)` as part of an edit/)
    expect(proposal).toMatch(/`nothing-to-replace`/)
    expect(proposal).toMatch(/never refused as `full`/)
    expect(proposal).toMatch(/remove\(id\)` on any version of a mark takes off whichever version is live/)
    expect(proposal).toMatch(/A change does not follow a mark's versions/)
  })
})
