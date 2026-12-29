// @vitest-environment jsdom
/**
 * PR #55's review (2026-12-29), against its reviewed head (aded246):
 *
 *  - G1: a share is noted for the deployment its write named, whatever the
 *    page knows when the answer comes;
 *  - G2: a confirm open across a deployment change never dead-ends: a Try
 *    again or "Share this version" made for another deployment goes as a new
 *    share to the one shown, nothing of the other copy named or taken off;
 *  - G3, G4: marks of a kind kept shared, and a followed edit, not taken
 *    because of `crew-changed`, go once the page is on their deployment
 *    again, and none is said refused;
 *  - G5: several tracks at once: `crew-changed` stops the rest, one outcome;
 *  - G7: the stand-in's queue goes only to the deployment it was taken for;
 *  - G8: with no deployment named (a share, a batch, a change), and with a
 *    script silent from the start, nothing is written and it is said so.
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
import { memoryKindStore, TRACK_KIND } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, NO_DEPLOYMENT_YET, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')
const A = 'standin-key-1'
const B = 'standin-key-2'

function setup(standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}, shared?: ReturnType<typeof createCrewStandin>, target = new EventTarget()) {
  const s = shared ?? createCrewStandin({ target, withMarks: true, ...standin })
  const raw = s.bridge as unknown as Record<string, (...a: unknown[]) => unknown>
  const written: { call: string; items: Record<string, unknown>[] }[] = []
  const removed: unknown[] = []
  if (!shared) {
    for (const call of ['share', 'shareMany'] as const) {
      const real = raw[call]
      if (!real) continue
      raw[call] = (arg: unknown) => {
        written.push({ call, items: (Array.isArray(arg) ? arg : [arg]) as Record<string, unknown>[] })
        return real(arg)
      }
    }
    const realRemove = raw.remove
    raw.remove = (id: unknown) => (removed.push(id), realRemove(id))
  }
  let n = shared ? 500 : 0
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
  return { standin: s, raw, crew, store, written, removed, target }
}

async function started(made: ReturnType<typeof setup>, features: UserFeature[] = []) {
  made.crew.setFeatures(features, [])
  await made.crew.start()
  await vi.advanceTimersByTimeAsync(5_000)
  return made
}

let pinN = 0
const pin = (id: string, symbol = 'hotspot', moved = 0): UserFeature => {
  pinN++
  return {
    id,
    kind: 'pin',
    name: `Made-up ${symbol} ${id}`,
    notes: '',
    color: '#f97316',
    coordinates: [-120.61 + pinN * 0.0007 + moved * 0.001, 50.412 + pinN * 0.0003],
    symbol,
    layerId: 'marks',
    createdAt: T0 - 60_000 + pinN,
    updatedAt: T0 - 60_000,
  }
}
const walk = (n: number, lon = -120.62, lat = 50.41): Position[] => Array.from({ length: n }, (_, i) => [lon + i * 2e-5 + Math.sin(i / 9) * 3e-5, lat + i * 1.5e-5])
const track = (id = 'trk-1', n = 400, lon = -120.62): UserFeature => {
  const coordinates = walk(n, lon)
  return {
    id,
    kind: 'line',
    name: 'Made-up track',
    notes: 'not for the crew',
    color: '#38bdf8',
    coordinates,
    times: coordinates.map((_, i) => T0 - 3600_000 + i * 2000),
    layerId: 'tracks',
    createdAt: T0,
    updatedAt: T0,
  }
}
/** The crew app moves to another deployment without the page being told (no change event yet). */
const movesQuietly = (made: ReturnType<typeof setup>) => void (made.standin.state.crewKey = B)
/** The next call of this kind moves the crew app quietly first (after the page's own checks). */
const movesAtNext = (made: ReturnType<typeof setup>, call: 'share' | 'shareMany') => {
  const passOn = made.raw[call]
  let once = true
  made.raw[call] = (arg: unknown) => {
    if (once) {
      once = false
      movesQuietly(made)
    }
    return passOn(arg)
  }
}
const itemsWritten = (made: ReturnType<typeof setup>) => made.written.flatMap((w) => w.items)

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === label)
async function section(made: ReturnType<typeof setup>, feature: () => UserFeature) {
  const { CrewShareSection } = await import('../src/components/CrewShare')
  const draw = () =>
    root.render(createElement(CrewShareSection, { feature: feature(), view: made.crew.view(feature()), session: made.crew, status: made.crew.state.status }))
  made.crew.subscribe(() => draw())
  await act(async () => draw())
}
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

describe('G1: a share is noted for the deployment its write named', () => {
  it('a write naming A, its answer held while the deployment becomes B, then sent: the note names A; on B it reads as shared on another deployment', async () => {
    const feature = pin('h1')
    const made = await started(setup(), [feature])
    const passOn = made.raw.share
    made.raw.share = (item: unknown) => (passOn(item) as Promise<unknown>).then((answer) => new Promise((done) => setTimeout(() => done(answer), 8_000)))
    const sharing = made.crew.share(feature, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(1_000)
    made.standin.changeCrewKey()
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)
    expect(made.crew.deployment).toBe(B)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await sharing).toMatchObject({ ok: true, state: 'sent' })
    expect([...made.store.records.values()].find((r) => r.featureId === feature.id)!.crewKey).toBe(A)
    expect(made.crew.mine().find((m) => m.featureId === feature.id)).toMatchObject({ elsewhere: true })
  })
})

describe('G2: a confirm open across a deployment change never dead-ends', () => {
  it('"Try again" opened on A, the deployment B: one tap shows B’s crew, the next shares, as a new share to B; the one for A is kept', async () => {
    const feature = pin('h1')
    const made = await started(setup(), [feature])
    // The first try gets no answer: not confirmed, with Try again.
    const passOn = made.raw.share
    let silent = true
    made.raw.share = (item: unknown) => (silent ? new Promise(() => {}) : passOn(item))
    const first = made.crew.share(feature, undefined, undefined, A)
    await vi.advanceTimersByTimeAsync(11_000)
    expect(await first).toMatchObject({ ok: true, state: 'sending' })
    silent = false
    await section(made, () => feature)
    await tap('Try again', 1_000)
    expect(text()).toContain('everyone on K00000')
    made.standin.changeCrewKey()
    await act(async () => void (await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)))
    await tap('Share with crew')
    expect(text()).toContain('Nothing was sent')
    expect(text()).toContain('everyone on K00001')
    await tap('Share with crew')
    expect(button('Share with crew')).toBeUndefined()
    const toB = itemsWritten(made).filter((i) => i.crewKey === B)
    expect(toB).toHaveLength(1)
    const recs = [...made.store.records.values()].filter((r) => r.featureId === feature.id)
    expect(recs.map((r) => r.crewKey).sort()).toEqual([A, B])
    expect(recs.find((r) => r.crewKey === B)!.state).toBe('sent')
  })

  it('"Share this version" of a track opened on A, tapped on B: a plain share to B, and nothing of A’s copy taken off', async () => {
    let current = track('trk-1')
    const made = await started(setup(), [current])
    expect((await made.crew.share(current, undefined, undefined, A)).ok).toBe(true)
    // Changed since: a new end to the track.
    current = { ...track('trk-1', 420), id: 'trk-1' }
    made.crew.setFeatures([current], [])
    await section(made, () => current)
    await tap('Share this version', 1_000)
    made.standin.changeCrewKey()
    await act(async () => void (await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 1_000)))
    await tap('Share with crew')
    expect(text()).toContain('everyone on K00001')
    await tap('Share with crew')
    expect(button('Share with crew')).toBeUndefined()
    expect(itemsWritten(made).filter((i) => i.crewKey === B)).toHaveLength(1)
    expect(made.removed).toHaveLength(0)
    expect([...made.store.records.values()].filter((r) => r.featureId === current.id).map((r) => r.crewKey).sort()).toEqual([A, B])
  })
})

describe('G3, G4: not taken because of crew-changed, they go once on their deployment again', () => {
  it('a kind kept shared on A, its batch refused crew-changed; B named, then A again: they go, once, and none was said refused', async () => {
    const made = await started(setup(), [pin('h1')])
    expect((await made.crew.shareKind('m:hotspot', A)).ok).toBe(true)
    movesAtNext(made, 'shareMany')
    made.crew.setFeatures([pin('h1'), pin('h2'), pin('h3')], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS * 3)
    expect(made.crew.deployment).toBe(B)
    expect(made.crew.state.autoRefused.size).toBe(0)
    expect([...made.store.records.values()].filter((r) => r.featureId !== 'h1')).toHaveLength(0)
    // Back on A.
    made.standin.state.crewKey = A
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS * 3)
    expect(made.crew.deployment).toBe(A)
    const goneAfter = itemsWritten(made).filter((i) => i.crewKey === A && i.kind === 'mark')
    expect([...made.store.records.values()].filter((r) => r.featureId !== 'h1' && r.state === 'sent')).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(itemsWritten(made).filter((i) => i.crewKey === A && i.kind === 'mark')).toHaveLength(goneAfter.length)
  })

  it('a followed edit refused crew-changed: not said refused, and it follows once the page is on its deployment again', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    expect((await made.crew.share(h1, undefined, undefined, A)).ok).toBe(true)
    movesAtNext(made, 'share')
    const [lon, lat] = h1.coordinates as [number, number]
    const edited = { ...h1, coordinates: [lon + 0.002, lat] as [number, number] }
    made.crew.setFeatures([edited], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS * 3)
    expect(made.crew.deployment).toBe(B)
    expect(made.crew.state.autoRefused.has(h1.id)).toBe(false)
    made.standin.state.crewKey = A
    made.standin.setMode('signal')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS * 3)
    // The edit went once on A, as a new version naming the one before; the crew has that one only (the old note goes).
    const first = [...made.written][0].items[0].id
    const edits = itemsWritten(made).filter((i) => i.replaces === first)
    expect(edits.map((i) => i.crewKey)).toEqual([A, A])
    const [kept] = [...made.store.records.values()].filter((r) => r.featureId === h1.id)
    expect(kept).toMatchObject({ state: 'sent', replaces: first, crewKey: A })
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(itemsWritten(made).filter((i) => i.replaces === first)).toHaveLength(2)
  })
})

describe('G5: several tracks at once', () => {
  it('crew-changed on the first stops the rest: one outcome said, the rest counted as not tried, no refusal each', async () => {
    const made = await started(setup(), [track('t1', 300, -120.62), track('t2', 300, -120.6), track('t3', 300, -120.58)])
    movesAtNext(made, 'share')
    const out = await made.crew.shareKind(TRACK_KIND, A)
    expect(out.ok).toBe(false)
    expect(out.refused).toHaveLength(0)
    expect(out.notTried).toBe(3)
    expect(made.written).toHaveLength(1)
  })
})

describe('G7: the stand-in’s queue goes only to the deployment it was taken for', () => {
  it('queued with no signal for A; the deployment B, signal back: not in B’s list, still waiting for A', async () => {
    const feature = pin('h1')
    const made = await started(setup(), [feature])
    made.standin.setMode('no-signal')
    expect(await made.crew.share(feature, undefined, undefined, A)).toMatchObject({ ok: true, state: 'waiting' })
    const [rec] = [...made.store.records.values()]
    // What the stand-in keeps of it: never the field.
    for (const q of made.standin.state.queue) if (q.item) expect('crewKey' in q.item).toBe(false)
    made.standin.changeCrewKey()
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(made.standin.state.items.some((i) => i.id === rec.id)).toBe(false)
    expect(made.standin.state.queue.some((q) => q.id === rec.id)).toBe(true)
  })
})

describe('G8: no deployment named, nothing written', () => {
  /** A script whose status() and list() name no deployment. */
  const unnamed = (made: ReturnType<typeof setup>) => {
    const status = made.raw.status
    const list = made.raw.list
    made.raw.status = () => (status() as Promise<Record<string, unknown>>).then((a) => ({ ...a, crewKey: undefined }))
    made.raw.list = (ask?: unknown) => (list(ask) as Promise<Record<string, unknown>>).then((p) => ({ ...p, crewKey: undefined }))
  }

  it('a share, a batch and a change: nothing sent, said so, and the item still there to share later', async () => {
    const made = setup()
    unnamed(made)
    await started(made, [pin('h1'), pin('h2')])
    expect(made.crew.deployment).toBeUndefined()
    expect(await made.crew.share(pin('h1'))).toEqual({ ok: false, message: NO_DEPLOYMENT_YET })
    const kind = await made.crew.shareKind('m:hotspot')
    expect(kind.ok).toBe(false)
    expect(kind.message).toMatch(/hasn’t said which deployment you’re on/)
    // A crew-mate's danger tree, in a list naming no deployment.
    await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)
    expect(made.crew.state.list!.items.some((i) => i.id === 'standin-mark-2')).toBe(true)
    expect(await made.crew.changeCondition('standin-mark-2', 'safe')).toMatchObject({ ok: false, message: NO_DEPLOYMENT_YET })
    expect(made.written).toHaveLength(0)
    expect(made.crew.view(pin('h1'))).toMatchObject({ kind: 'none' })
    expect(made.store.records.size).toBe(0)
  })

  it('a script silent from the start: a share (a track) sends nothing, and says so', async () => {
    const made = setup({ mode: 'never-answers' })
    made.crew.setFeatures([track('t1')], [])
    void made.crew.start()
    const sharing = made.crew.share(track('t1'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await sharing).toEqual({ ok: false, message: NO_DEPLOYMENT_YET })
    expect(made.written).toHaveLength(0)
  })
})
