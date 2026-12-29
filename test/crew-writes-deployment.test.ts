// @vitest-environment jsdom
/**
 * Writes name their deployment (§16.9 item 10, agreed 2026-12-29): every
 * write (a share, a batch, a danger tree's change) carries the `crewKey` the
 * person's confirm showed; the script refuses one with none as `not-valid`,
 * a batch naming different ones as `not-valid` whole, and one for another
 * deployment than it holds as `crew-changed` (nothing kept, nothing sent, a
 * change event following if none was fired), and takes the field off before
 * keeping anything. The page takes `crew-changed` as a refusal of the whole
 * call, never a hold that tries again by itself.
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
const KEY = 'standin-key-1'

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, withMarks: true, ...standin })
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => unknown>
  /** Every item the page wrote, by call. */
  const written: { call: string; items: Record<string, unknown>[] }[] = []
  for (const call of ['share', 'shareMany'] as const) {
    const real = raw[call]
    if (!real) continue
    raw[call] = (arg: unknown) => {
      written.push({ call, items: (Array.isArray(arg) ? arg : [arg]) as Record<string, unknown>[] })
      return real(arg)
    }
  }
  let events = 0
  target.addEventListener('carmanahcrewchange', () => void events++)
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
  return { standin: s, raw, crew, store, written, events: () => events }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = []) {
  made.crew.setFeatures(features, [])
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(5_000)
  return made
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
/** The crew app moves to another deployment without the page being told (no change event yet). */
const movesQuietly = (made: ReturnType<typeof setup>) => void (made.standin.state.crewKey = 'standin-key-2')

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''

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

describe('every write names its deployment, and the script keeps none of it', () => {
  it('a share, a batch of a kind and a danger tree’s change: each item carries the crewKey shown; nothing stored or listed carries it', async () => {
    const tree = pin('my-tree', 'danger-tree')
    const made = await started(setup(), [pin('h1'), pin('h2'), pin('h3'), tree])
    expect((await made.crew.share(pin('h1'), undefined, undefined, KEY)).ok).toBe(true)
    const kind = await made.crew.shareKind('m:hotspot', KEY)
    expect(kind.ok).toBe(true)
    expect((await made.crew.share(tree, undefined, undefined, KEY)).ok).toBe(true)
    const treeId = made.crew.state.records.find((r) => r.featureId === tree.id)!.id
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect((await made.crew.changeCondition(treeId, 'safe')).ok).toBe(true)
    const items = made.written.flatMap((w) => w.items)
    expect(made.written.map((w) => w.call)).toContain('shareMany')
    expect(items.some((i) => i.kind === 'change')).toBe(true)
    expect(items.length).toBeGreaterThanOrEqual(4)
    for (const i of items) expect(i.crewKey).toBe(KEY)
    // Taken off before anything is kept or sent as content: what the stand-in keeps, items and changes alike, never has it.
    for (const i of made.standin.state.items) expect('crewKey' in i).toBe(false)
    for (const list of Object.values(made.standin.state.changes)) for (const c of list) expect('crewKey' in c).toBe(false)
  })
})

describe('the stand-in plays what the script promises', () => {
  it('a write naming none (or not a text): not valid; a batch naming two: not valid whole, nothing kept; another deployment: crew-changed whole, nothing kept, and a change event follows', async () => {
    const made = await started(setup())
    const share = made.raw.share as (i: unknown) => Promise<unknown>
    const shareMany = made.raw.shareMany as (i: unknown) => Promise<unknown>
    const before = made.standin.state.items.length
    const item = (id: string, crewKey?: unknown) => ({
      id,
      kind: 'track',
      ...(crewKey !== undefined ? { crewKey } : {}),
      madeAt: '2026-08-02T18:00:00.000Z',
      geojson: {
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: [[-120.5, 50.5], [-120.49, 50.51]] },
        properties: { kind: 'track', startedAt: '2026-08-02T15:00:00.000Z', endedAt: '2026-08-02T16:00:00.000Z', lengthM: 1300, pointCount: 2, v: 1 },
      },
    })
    await expect(share(item('7d0c1b4e-2f5a-4c39-9a51-3e8f6b2d1c04'))).rejects.toMatchObject({ code: 'not-valid' })
    await expect(share(item('7d0c1b4e-2f5a-4c39-9a51-3e8f6b2d1c05', 7))).rejects.toMatchObject({ code: 'not-valid' })
    await expect(shareMany([item('7d0c1b4e-2f5a-4c39-9a51-3e8f6b2d1c06', KEY), item('7d0c1b4e-2f5a-4c39-9a51-3e8f6b2d1c07', 'standin-key-9')])).rejects.toMatchObject({
      code: 'not-valid',
    })
    expect(made.standin.state.items).toHaveLength(before)
    const events = made.events()
    movesQuietly(made)
    await expect(shareMany([item('7d0c1b4e-2f5a-4c39-9a51-3e8f6b2d1c08', KEY), item('7d0c1b4e-2f5a-4c39-9a51-3e8f6b2d1c09', KEY)])).rejects.toMatchObject({ code: 'crew-changed' })
    await expect(share(item('7d0c1b4e-2f5a-4c39-9a51-3e8f6b2d1c10', KEY))).rejects.toMatchObject({ code: 'crew-changed' })
    expect(made.standin.state.items).toHaveLength(before)
    expect(made.standin.state.queue).toHaveLength(0)
    // The page hadn't been told of the move: an event follows (once).
    expect(made.events()).toBe(events + 1)
  })
})

describe('the page takes crew-changed as a refusal of the whole call, never a hold', () => {
  it('a tap: nothing noted as shared, no "sending" left, the confirm stays open showing who would get it now; nothing tried again by itself', async () => {
    const made = await started(setup())
    const feature = pin('h1')
    made.crew.setFeatures([feature], [])
    const { CrewShareConfirm } = await import('../src/components/CrewShare')
    let closed = false
    let outcome: unknown
    await act(async () =>
      root.render(
        createElement(CrewShareConfirm, {
          session: made.crew,
          title: 'Share this mark with the crew?',
          onCancel: () => void (closed = true),
          onShare: async (crewKey: string | null) => {
            const out = await made.crew.share(feature, undefined, undefined, crewKey)
            outcome = out
            if (!out.ok && out.code === 'crew-changed') return out
            closed = true
          },
        }),
      ),
    )
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)))
    expect(text()).toContain('everyone on K00000')
    movesQuietly(made)
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Share with crew')!
    await act(async () => {
      button.click()
      await vi.advanceTimersByTimeAsync(12_000)
    })
    expect(outcome).toMatchObject({ ok: false, code: 'crew-changed' })
    expect(closed).toBe(false)
    expect(text()).toContain('Nothing was sent: the crew app’s answer changed since this opened.')
    expect(text()).toContain('everyone on K00001')
    expect(made.store.records.size).toBe(0)
    expect(made.crew.view(feature)).toMatchObject({ kind: 'none' })
    // Not a hold: no write again by itself.
    const writes = made.written.length
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.written.length).toBe(writes)
  })

  it('a batch of a kind kept shared: none kept, nothing more sent, said as the deployment having changed; not tried again by itself, and no mark said refused', async () => {
    const made = await started(setup(), [pin('h1'), pin('h2'), pin('h3')])
    // The crew app moves after the page's own check, as the batch goes out (the page's check before it can't see it).
    const passOn = made.raw.shareMany
    made.raw.shareMany = (items: unknown) => (movesQuietly(made), passOn(items))
    const out = await made.crew.shareKind('m:hotspot', KEY)
    expect(out.ok).toBe(false)
    expect(out.refused).toHaveLength(0)
    expect(made.store.records.size).toBe(0)
    expect(made.crew.state.autoRefused.size).toBe(0)
    const writes = made.written.length
    expect(writes).toBe(1)
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.written.length).toBe(writes)
    // The event that followed: the page knows the deployment now.
    expect(made.crew.deployment).toBe('standin-key-2')
  })

  it('a danger tree’s change: refused, said until read; not tried again by itself', async () => {
    const tree = pin('my-tree', 'danger-tree')
    const made = await started(setup(), [tree])
    expect((await made.crew.share(tree, undefined, undefined, KEY)).ok).toBe(true)
    const treeId = made.crew.state.records.find((r) => r.featureId === tree.id)!.id
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    movesQuietly(made)
    const out = await made.crew.changeCondition(treeId, 'safe')
    expect(out).toMatchObject({ ok: false, code: 'crew-changed' })
    expect(made.crew.pendingChange(treeId)).toMatchObject({ state: 'refused' })
    const writes = made.written.length
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.written.length).toBe(writes)
  })
})

describe('a script that doesn’t take crewKey on writes yet', () => {
  it('the page still sends the field (the script ignores it), and the tap’s own check keeps a tap after a change event from reaching the new deployment', async () => {
    const made = await started(setup({ ignoresCrewKey: true }))
    const feature = pin('h1')
    made.crew.setFeatures([feature], [])
    const { CrewShareConfirm } = await import('../src/components/CrewShare')
    await act(async () =>
      root.render(
        createElement(CrewShareConfirm, {
          session: made.crew,
          title: 'Share this mark with the crew?',
          onCancel: () => {},
          onShare: async (crewKey: string | null) => void (await made.crew.share(feature, undefined, undefined, crewKey)),
        }),
      ),
    )
    await act(async () => void (await vi.advanceTimersByTimeAsync(1_000)))
    // The crew app moves, and says so; the tap comes before the page has asked again.
    made.standin.changeCrewKey()
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Share with crew')!
    await act(async () => {
      button.click()
      await vi.advanceTimersByTimeAsync(12_000)
    })
    expect(made.written).toHaveLength(0)
    expect(text()).toContain('Nothing was sent')
    // Shared with the confirm asked again: sent, naming the new deployment; the script took the field off.
    await act(async () => {
      ;[...host.querySelectorAll('button')].find((b) => b.textContent === 'Share with crew')!.click()
      await vi.advanceTimersByTimeAsync(12_000)
    })
    expect(made.written.flatMap((w) => w.items).map((i) => i.crewKey)).toEqual(['standin-key-2'])
    for (const i of made.standin.state.items) expect('crewKey' in i).toBe(false)
  })
})
