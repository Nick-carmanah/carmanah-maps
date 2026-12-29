// @vitest-environment jsdom
/**
 * PR #50's review (2026-12-29), each point against the reviewed head
 * (36767cb): this file uses only what was there then, so each test fails
 * there on its own point.
 *
 *  - I1: the person's own Share of marks brought in goes whatever hold
 *    stands for what goes by itself, and a run that stops part way says how
 *    many weren't tried and why;
 *  - I2: a Share tapped on a confirm goes only to the deployment that
 *    confirm showed, at the tap and before each later batch;
 *  - I4(b): the old-data rule runs once, so a mark made here is never taken
 *    for one brought in;
 *  - a mark brought in and still shared on another deployment is counted as
 *    that, not as "imported, not shared";
 *  - Layers → Crew says what goes by itself as it is.
 *
 * Against the stand-in through the real wrapper, the real import and the
 * real database. Everything made up.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryKindStore, type KindSettings } from '../src/lib/crew/kinds'
import { CrewSession, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import { kindOutcomeWords } from '../src/lib/crew/words'
import type { UserFeature } from '../src/lib/features'
import { parseImportedFile } from '../src/lib/importers'
import { commitImport, loadMyData } from '../src/lib/mydata'
import { listFeatures, saveFeature, setCached } from '../src/lib/store'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')

let fileN = 0
async function importGpx(syms: string[]): Promise<UserFeature[]> {
  fileN++
  const wpts = syms
    .map((sym, i) => `<wpt lat="${50.2 + fileN * 0.01 + i * 0.0001}" lon="${-120.6 - i * 0.0001}"><name>Made-up ${i + 1}</name><sym>${sym}</sym></wpt>`)
    .join('')
  const result = await parseImportedFile(
    new File([`<?xml version="1.0"?><gpx version="1.1" creator="Made-up app" xmlns="http://www.topografix.com/GPX/1/1">${wpts}</gpx>`], `fix-${fileN}.gpx`),
  )
  await commitImport(result)
  return result.features
}

let pinN = 0
const own = (id: string, symbol = 'hotspot'): UserFeature => ({
  id,
  kind: 'pin',
  name: `Made-up own ${id}`,
  notes: '',
  color: '#f97316',
  coordinates: [-120.5 + ++pinN * 0.0007, 50.41],
  symbol,
  layerId: 'own-marks',
  createdAt: T0 - 60_000 + pinN,
  updatedAt: T0 - 60_000,
})

const KEPT = (...kinds: string[]): KindSettings => ({
  kept: Object.fromEntries(kinds.map((k) => [k, { crewKey: 'standin-key-1', since: T0 - 1000, except: [] }])),
})

async function started(
  features: UserFeature[],
  standin: StandinOptions = {},
  opts: Partial<CrewSessionOptions> = {},
  before: (s: ReturnType<typeof createCrewStandin>) => void = () => {},
) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  before(s)
  let n = 0
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store: memoryShareStore(),
    kindStore: memoryKindStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
    ...opts,
  })
  crew.setFeatures(features, [])
  await crew.start()
  await vi.advanceTimersByTimeAsync(0)
  const many = () => s.calls.filter((c) => c === 'shareMany').length
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  return { crew, standin: s, many, mine }
}

let root: Root
let host: HTMLElement
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)
const text = () => host.textContent ?? ''

beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  pinN = 0
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('I1: the person’s own Share goes whatever holds what goes by itself, and a run that stops says why', () => {
  it('a hold from a mark made here refused `unavailable`; back to signal, Share of the one brought in makes the call and shares it', async () => {
    const brought = await importGpx(['danger-tree'])
    const made = await started(brought, {}, { kindStore: memoryKindStore(KEPT('m:hotspot')) })
    made.standin.setMode('refuse')
    made.standin.state.refuseCode = 'unavailable'
    made.crew.setFeatures([...brought, own('h-own')], [])
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.state.keptHeld).toBeTruthy()
    made.standin.setMode('signal')
    const before = made.many()
    const out = await made.crew.shareImported({ ids: brought.map((f) => f.id) })
    expect(made.many()).toBe(before + 1)
    expect(out).toMatchObject({ ok: true, taken: 1 })
    expect(kindOutcomeWords(out)).toBe('1 shared.')
    expect(made.crew.kindSummary('m:danger-tree')).toMatchObject({ sent: 1, imported: 0 })
  })

  it('250 brought in, `full` on the first batch: the outcome accounts for all 250, and says the rest weren’t tried and why', async () => {
    const brought = await importGpx(Array.from({ length: 250 }, () => 'hotspot'))
    const made = await started(brought, { mode: 'refuse', refuseCode: 'full' })
    const out = await made.crew.shareImported({ ids: brought.map((f) => f.id) })
    expect(made.many()).toBe(1)
    const said = out as typeof out & { notTried?: number }
    expect(out.taken + out.waiting + out.notConfirmed + out.refused.length + (said.notTried ?? 0)).toBe(250)
    expect(out.refused).toHaveLength(100)
    expect(said.notTried).toBe(150)
    expect(kindOutcomeWords(out)).toMatch(/^100 not shared: Stand-in refused: full\. 150 not tried: Stand-in refused: full\.$/)
  })

  it('a kind’s own Share (the rule off) during a hold: tried, and shared', async () => {
    const made = await started([own('h1'), own('h2')], { mode: 'refuse', refuseCode: 'unavailable' }, { keepSharingNew: false })
    expect((await made.crew.shareKind('m:hotspot')).ok).toBe(false)
    expect(made.crew.state.keptHeld).toBeTruthy()
    made.standin.setMode('signal')
    expect(await made.crew.shareKind('m:hotspot')).toMatchObject({ ok: true, taken: 2 })
  })
})

describe('I2: a Share tapped on a confirm goes only to the deployment that confirm showed', () => {
  it('the import’s ask open on one deployment; the crew app moves to another; Share: nothing sent, and the sheet names the new crew; Share again goes there', async () => {
    const { CrewImportAskSheet } = await import('../src/components/CrewKinds')
    const brought = await importGpx(['hotspot', 'hotspot'])
    const made = await started(brought)
    const ask = (await made.crew.importAsk(brought))!
    const done = vi.fn()
    await act(async () => root.render(createElement(CrewImportAskSheet, { session: made.crew, ask, onDone: done })))
    await flush()
    expect(text()).toContain('Who will see it: everyone on K00000 (stand-in).')
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    const before = made.many()
    await click(button('Share 2'))
    // The tap waits for a status() answer asked after the change (at the pace).
    await act(async () => void (await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)))
    expect(made.many()).toBe(before)
    expect(done).not.toHaveBeenCalled()
    expect(text()).toContain('Who will see it: everyone on K00001 (stand-in).')
    expect(text()).toContain('Nothing was sent')
    await click(button('Share 2'))
    await flush()
    expect(made.many()).toBe(before + 1)
    expect(made.mine()).toHaveLength(2)
    expect(done).toHaveBeenCalledWith({ text: '2 shared.', error: false })
  })

  it('a deployment change between batches: none of the rest goes to the new one, and the outcome says why', async () => {
    const brought = await importGpx(Array.from({ length: 101 }, () => 'hotspot'))
    const made = await started(brought, {}, {}, (s) => {
      const bridge = s.bridge as unknown as { shareMany: (items: unknown) => Promise<unknown> }
      const first = bridge.shareMany
      let calls = 0
      bridge.shareMany = (items: unknown) => {
        const answer = first(items)
        if (++calls === 1) void Promise.resolve(answer).then(() => s.changeCrewKey())
        return answer
      }
    })
    const ask = (await made.crew.importAsk(brought))!
    expect(ask.status.crewKey).toBe('standin-key-1')
    const sharing = made.crew.shareImported({ ids: ask.ids, crewKey: 'standin-key-1' } as Parameters<CrewSession['shareImported']>[0])
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    const out = await sharing
    expect(made.many()).toBe(1)
    expect(made.standin.state.crewKey).toBe('standin-key-2')
    expect(made.mine()).toHaveLength(0)
    expect(out).toMatchObject({ ok: false, taken: 100, notTried: 1 })
    expect(kindOutcomeWords(out)).toMatch(/^100 shared\. 1 not tried: the crew app now names another deployment/)
  })
})

describe('I4(b): the old-data rule runs once, on the first load of this build', () => {
  it('a mark made here at 9:00, a file imported at 10:00, the mark moved into its layer, a restart: still the person’s own, and it goes with its kind', async () => {
    // A phone that has had its first load on this build (the rule ran then, over nothing of this).
    await setCached('arrived:v1', false)
    await loadMyData()
    const made9 = { ...own('made-at-9'), createdAt: T0 - 3600_000, updatedAt: T0 - 3600_000 }
    await saveFeature(made9)
    const [brought] = await importGpx(['hotspot'])
    await saveFeature({ ...made9, layerId: brought.layerId, updatedAt: T0 + 1 })
    const back = (await loadMyData()).features.find((f) => f.id === 'made-at-9')!
    expect(back.importedAt).toBeUndefined()
    expect((await listFeatures()).find((f) => f.id === 'made-at-9')!.importedAt).toBeUndefined()
    const s = await started([back], {}, { kindStore: memoryKindStore(KEPT('m:hotspot')) })
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(s.mine()).toHaveLength(1)
  })
})

describe('the share screen’s count, and the Crew layer’s line', () => {
  it('a mark brought in and still shared on another deployment counts as that, not as "imported, not shared"', async () => {
    const brought = await importGpx(['hotspot'])
    const made = await started(brought)
    expect(await made.crew.shareImported({ ids: brought.map((f) => f.id) })).toMatchObject({ taken: 1 })
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    expect(made.crew.kindSummary('m:hotspot')).toMatchObject({ elsewhere: 1, imported: 0 })
    expect(made.crew.view(brought[0])).toMatchObject({ kind: 'shared', elsewhere: true })
  })

  it('Layers → Crew says what goes by itself as it is, never "Nothing is shared by itself" where marks can go by themselves', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const made = await started([own('h1')])
    await act(async () => root.render(createElement(CrewLayerSection, { session: made.crew, onOpenTrack: () => {} })))
    await flush()
    expect(text()).not.toContain('Nothing is shared by itself')
    expect(text()).toContain('tracks never go by themselves; a kind of mark you keep shared sends each new one you make here; marks you bring in go only when you share them')
  })
})
