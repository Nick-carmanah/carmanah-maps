// @vitest-environment jsdom
/**
 * Crew sharing: follow-ups from #54 and #55 (2026-12-29), each against main
 * as #55 merged it (a50bff0):
 *
 *  - C1: a track shared on another deployment is never "the earlier version"
 *    here;
 *  - C2: after both danger-tree switches were off, the remembered trees are
 *    drawn as soon as the danger trees' run ends without a list;
 *  - C3: a tree retyped to a plain mark, never held as a tree, isn't drawn
 *    again from an older kept copy;
 *  - C4: marks whose notes were dropped because the deployment moved while
 *    they were kept go once the page is on their deployment again;
 *  - C5: the page's own late mismatch has the outcome of `crew-changed`;
 *  - C6: a plain Share of what is already shared on the deployment shown
 *    never doubles it there;
 *  - C7: the stand-in keeps items per deployment, and refuses an id taken
 *    for another; and the tests that were missing.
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
import { CrewSession, LIST_EVERY_MS, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')
const A = 'standin-key-1'
const B = 'standin-key-2'
const iso = (ms: number) => new Date(ms).toISOString()
const isDangerRun = (a: Record<string, unknown>) => Array.isArray(a.markTypes) && a.markTypes.length === 1 && a.markTypes[0] === 'danger-tree'
type Page = { asOf?: string; fromServer: boolean; crewKey?: string; items: Record<string, unknown>[]; next?: string }
type Answered = { danger: boolean; asOf: number; items: Record<string, unknown>[] }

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
  const realList = raw.list
  const answered: Answered[] = []
  let script: ((ask: Record<string, unknown>) => unknown) | null = null
  raw.list = (ask?: unknown) => {
    const a = (ask ?? {}) as Record<string, unknown>
    const answer = Promise.resolve(script ? script(a) : realList(ask)) as Promise<Page>
    return answer.then((page) => {
      if (a.next === undefined) answered.push({ danger: isDangerRun(a), asOf: Date.parse(page.asOf ?? ''), items: [...page.items] })
      else answered.at(-1)?.items.push(...page.items)
      return page
    })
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
  return {
    standin: s,
    raw,
    crew,
    store,
    written,
    lastRun: (danger: boolean) => answered.filter((r) => r.danger === danger).at(-1)!,
    listAs: (fn: ((ask: Record<string, unknown>) => unknown) | null) => void (script = fn),
    realList: (ask?: unknown) => realList(ask) as Promise<Page>,
  }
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
const walk = (n: number, lon = -120.62, lat = 50.41): Position[] => Array.from({ length: n }, (_, i) => [lon + i * 2e-5 + Math.sin(i / 9) * 3e-5, lat + i * 1.5e-5])
const track = (id: string, lon = -120.62): UserFeature => {
  const coordinates = walk(300, lon)
  return { id, kind: 'line', name: 'Made-up track', notes: '', color: '#38bdf8', coordinates, times: coordinates.map((_, i) => T0 - 3600_000 + i * 2000), layerId: 'tracks', createdAt: T0, updatedAt: T0 }
}
const markEntry = (id: string, type: string, replaces?: string) => ({
  id,
  kind: 'mark',
  type,
  geojson: { type: 'Feature', geometry: { type: 'Point', coordinates: [-120.61, 50.41] }, properties: { kind: 'mark', type, markedAt: iso(T0 - 60_000), v: 1 } },
  by: { label: 'Crew-mate Z (made up)', key: 'made-up-z', me: false },
  sharedAt: iso(T0 - 60_000),
  madeAt: iso(T0 - 60_000),
  state: 'sent',
  ...(replaces ? { replaces } : {}),
})
const again = (run: Answered, extra: unknown[] = []): Page => ({ asOf: iso(run.asOf), fromServer: false, crewKey: A, items: [...run.items, ...(extra as Record<string, unknown>[])] })
const sentFor = (made: ReturnType<typeof setup>, featureId: string) => [...made.store.records.values()].filter((r) => r.featureId === featureId && r.state === 'sent')
/** Notes kept slowly (the phone's store taking its time), while `slow` holds. */
const slowStore = (made: ReturnType<typeof setup>, ms: number, first?: () => void) => {
  const put = made.store.put
  const gate = { slow: true }
  made.store.put = async (r) => {
    if (gate.slow) {
      // The first note kept slowly: what happens meanwhile (the crew app moving, say).
      if (first) {
        const now = first
        first = undefined
        now()
      }
      await new Promise((done) => setTimeout(done, ms))
    }
    return put(r)
  }
  return gate
}

let root: Root
let host: HTMLElement
const text = () => host.textContent ?? ''
/** The last button with these words (the confirm's, where the sheet has one with the same words before it). */
const button = (label: string) => [...host.querySelectorAll('button')].filter((b) => b.textContent === label).at(-1)
async function section(made: ReturnType<typeof setup>, feature: UserFeature) {
  const { CrewShareSection } = await import('../src/components/CrewShare')
  const draw = () => root.render(createElement(CrewShareSection, { feature, view: made.crew.view(feature), session: made.crew, status: made.crew.state.status }))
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

describe('C1: a track shared on another deployment is never "the earlier version" here', () => {
  it('shared on A, then on B: on B no earlier version (no "Stop the earlier version"); back on A, B’s copy isn’t one either', async () => {
    const t = track('trk-1')
    const made = await started(setup(), [t])
    expect((await made.crew.share(t, undefined, undefined, A)).ok).toBe(true)
    await moveTo(made, B)
    expect((await made.crew.share(t, undefined, undefined, B)).ok).toBe(true)
    expect(made.crew.view(t)).toMatchObject({ kind: 'shared', older: [] })
    await section(made, t)
    expect(text()).not.toContain('earlier version')
    await moveTo(made, A)
    expect(made.crew.view(t)).toMatchObject({ kind: 'shared', older: [] })
  })
})

describe('C2: the remembered trees drawn when the danger trees’ run ends without a list', () => {
  it('both off, then Danger tree on; its danger trees’ run fails at once while the rest’s pages slowly: the tree is drawn before the rest ends', async () => {
    const made = setup({ withMarks: true, pageSize: 2 })
    for (let i = 0; i < 4; i++) made.standin.addCrewMark(`Crew-mate H${i} (stand-in)`, 'hotspot')
    await started(made)
    made.crew.setMarksShown('danger-tree', false)
    made.crew.setMarksShown('safe-tree', false)
    await askNow(made)
    let restEnded = false
    made.listAs(async (ask) => {
      if (isDangerRun(ask)) throw { code: 'unavailable', message: 'Stand-in: not had.' }
      await new Promise((done) => setTimeout(done, 8_000))
      const page = await made.realList(ask)
      // The rest's run ends with its last page (no `next`).
      if (!page.next) restEnded = true
      return page
    })
    made.crew.setMarksShown('danger-tree', true)
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS + 2_000)
    expect(made.crew.state.listAgainAt).toBeNull()
    expect(restEnded).toBe(false)
    expect(made.crew.state.drawnMarks.find((d) => d.item.id === 'standin-mark-2')?.shownAs).toBe('danger-tree')
  })
})

describe('C3: a tree retyped to a plain mark, never held as a tree, isn’t drawn again from an older kept copy', () => {
  it('a server run names it replaced by a plain mark; the kept copy of before (taken: it names more) still carries it as a tree: not drawn', async () => {
    const made = await started(setup())
    await askNow(made)
    const dangerThen = made.lastRun(true)
    const restThen = made.lastRun(false)
    made.crew.setMarksShown('hotspot', false)
    made.listAs(async (ask) => {
      const page = await made.realList(ask)
      return isDangerRun(ask) ? page : { ...page, items: [...page.items, markEntry('smoke-new-1', 'smoke', 'tree-old-1')] }
    })
    await askNow(made)
    expect(made.crew.state.list!.items.some((i) => i.id === 'smoke-new-1')).toBe(true)
    const tree = markEntry('tree-old-1', 'danger-tree')
    made.listAs((ask) => (isDangerRun(ask) ? again(dangerThen, [tree]) : again(restThen, [tree])))
    made.crew.setMarksShown('hotspot', true)
    await askNow(made)
    expect(made.crew.state.list!.fromServer).toBe(false)
    expect(made.crew.state.list!.items.some((i) => i.id === 'tree-old-1')).toBe(false)
  })
})

describe('C4: notes dropped because the deployment moved while they were kept', () => {
  it('a kind kept on A; new marks, the deployment moving while their notes are kept: none sent; back on A, they go, once', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    expect((await made.crew.shareKind('m:hotspot', A)).ok).toBe(true)
    // The crew app moves as the first of the new marks' notes is being kept (they are counted as tried by then).
    // (Slow enough for the page to learn of the move, at status()'s pace, before the batch would go.)
    const gate = slowStore(made, 6_000, () => made.standin.changeCrewKey())
    made.crew.setFeatures([h1, pin('h2'), pin('h3')], [])
    await vi.advanceTimersByTimeAsync(20_000)
    gate.slow = false
    expect(made.crew.deployment).toBe(B)
    expect(sentFor(made, 'h2')).toHaveLength(0)
    expect(made.written).toHaveLength(1)
    await moveTo(made, A)
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS * 2)
    expect(sentFor(made, 'h2')).toHaveLength(1)
    expect(sentFor(made, 'h3')).toHaveLength(1)
    const writes = made.written.length
    await vi.advanceTimersByTimeAsync(3 * LIST_EVERY_MS)
    expect(made.written.length).toBe(writes)
  })
})

describe('C5: the page’s own late mismatch has the outcome of crew-changed', () => {
  it('one item’s sheet: the deployment moving while the note is kept: nothing sent, the confirm stays open with the new crew', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await section(made, h1)
    await tap('Share with crew', 1_000)
    expect(text()).toContain('everyone on K00000')
    slowStore(made, 8_000)
    const b = button('Share with crew')!
    await act(async () => {
      b.click()
      await vi.advanceTimersByTimeAsync(500)
      made.standin.changeCrewKey()
      await vi.advanceTimersByTimeAsync(20_000)
    })
    expect(made.written).toHaveLength(0)
    expect(text()).toContain('Nothing was sent')
    expect(text()).toContain('everyone on K00001')
  })

  it('several tracks: the deployment moving while the first track’s note is kept: one outcome, the rest counted as not tried, none said refused', async () => {
    const made = await started(setup(), [track('t1', -120.62), track('t2', -120.6), track('t3', -120.58)])
    const gate = slowStore(made, 8_000)
    const sharing = made.crew.shareKind(TRACK_KIND, A)
    await vi.advanceTimersByTimeAsync(500)
    made.standin.changeCrewKey()
    await vi.advanceTimersByTimeAsync(20_000)
    gate.slow = false
    const out = await sharing
    expect(out.ok).toBe(false)
    expect(out.refused).toHaveLength(0)
    expect(out.notTried).toBe(3)
    expect(made.written).toHaveLength(0)
  })
})

describe('C6: a plain Share of what is already shared on the deployment shown never doubles it', () => {
  it('shared on B; on A its sheet offers "Share with this crew"; the confirm opened on A, B named again, two taps: no second copy on B', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    await moveTo(made, B)
    expect((await made.crew.share(h1, undefined, undefined, B)).ok).toBe(true)
    await moveTo(made, A)
    await section(made, h1)
    expect(text()).toContain('Shared on another deployment')
    await tap('Share with this crew', 1_000)
    expect(text()).toContain('everyone on K00000')
    await moveTo(made, B)
    await tap('Share with crew')
    expect(text()).toContain('everyone on K00001')
    await tap('Share with crew')
    expect(made.written.filter((i) => i.crewKey === B)).toHaveLength(1)
    expect([...made.store.records.values()].filter((r) => r.featureId === h1.id && r.crewKey === B)).toHaveLength(1)
  })
})

describe('C7: the stand-in keeps items per deployment', () => {
  it('after a quiet move, A’s items aren’t listed on B; an id taken for A written for B is refused, not answered as taken', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    expect((await made.crew.share(h1, undefined, undefined, A)).ok).toBe(true)
    const [rec] = [...made.store.records.values()]
    const item = made.written.at(-1)!
    made.standin.state.crewKey = B
    const list = (await made.realList({})) as Page
    expect(list.items.some((i) => i.id === rec.id || i.id === 'standin-mark-2')).toBe(false)
    await expect((made.raw.share as (i: unknown) => Promise<unknown>)({ ...item, crewKey: B })).rejects.toMatchObject({ code: 'not-valid' })
  })

  it('(was missing) the batch’s own branch with no deployment named: nothing sent, said so', async () => {
    const made = setup({}, { keepSharingNew: false })
    const status = made.raw.status
    made.raw.status = () => (status() as Promise<Record<string, unknown>>).then((a) => ({ ...a, crewKey: undefined }))
    const list = made.raw.list
    made.raw.list = (ask?: unknown) => (list(ask) as Promise<Record<string, unknown>>).then((p) => ({ ...p, crewKey: undefined }))
    await started(made, [pin('h1'), pin('h2')])
    const out = await made.crew.shareKind('m:hotspot')
    expect(out.ok).toBe(false)
    expect(out.message).toContain('hasn’t said which deployment you’re on, so nothing was sent.')
    expect(made.written).toHaveLength(0)
  })

  it('(was missing) queued for A: B’s list() doesn’t list it; back on A it is stored there and listed', async () => {
    const h1 = pin('h1')
    const made = await started(setup(), [h1])
    made.standin.setMode('no-signal')
    expect(await made.crew.share(h1, undefined, undefined, A)).toMatchObject({ ok: true, state: 'waiting' })
    const [rec] = [...made.store.records.values()]
    made.standin.state.crewKey = B
    made.standin.setMode('signal')
    made.standin.sendWaiting()
    expect(((await made.realList({})) as Page).items.some((i) => i.id === rec.id)).toBe(false)
    made.standin.state.crewKey = A
    made.standin.sendWaiting()
    expect(made.standin.state.items.some((i) => i.id === rec.id)).toBe(true)
    expect(((await made.realList({})) as Page).items.some((i) => i.id === rec.id)).toBe(true)
  })
})
