// @vitest-environment jsdom
/**
 * PR #50's third review (2026-12-29), each point against the reviewed head
 * (a900485): this file uses only what was there then, so each test fails
 * there on its own point.
 *
 *  - R1: no tap relies on a status() answer from before a change the page
 *    was told of, and the pinned deployment is compared again just before a
 *    batch goes, after its notes are kept;
 *  - R2: a confirm never counts a mark its Share won't send; a mark brought
 *    in and still shared on another deployment is shared here by "Share the
 *    N brought in…";
 *  - R3: whenever nothing was sent for a reason, the words say the reason;
 *  - and the small ones: the real reason before a later batch, a kept kind's
 *    run cut by a deployment change, no Share without a deployment named, a
 *    single share pinned, an ask that waited counted again, an import the
 *    crew app didn't answer for said.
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
import { memoryKindStore, type KindStore } from '../src/lib/crew/kinds'
import { CrewSession, STATUS_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore, type ShareStore } from '../src/lib/crew/shares'
import { kindOutcomeWords } from '../src/lib/crew/words'
import type { UserFeature } from '../src/lib/features'
import { ImportAsks } from '../src/lib/import-asks'
import { parseImportedFile } from '../src/lib/importers'
import { commitImport } from '../src/lib/mydata'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')

let fileN = 0
async function importGpx(syms: string[]): Promise<UserFeature[]> {
  fileN++
  const wpts = syms
    .map((sym, i) => `<wpt lat="${50.1 + fileN * 0.01 + i * 0.0001}" lon="${-120.6 - i * 0.0001}"><name>Made-up ${i + 1}</name><sym>${sym}</sym></wpt>`)
    .join('')
  const result = await parseImportedFile(
    new File([`<?xml version="1.0"?><gpx version="1.1" creator="Made-up app" xmlns="http://www.topografix.com/GPX/1/1">${wpts}</gpx>`], `r3-${fileN}.gpx`),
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
  const shares = () => s.calls.filter((c) => c === 'shareMany' || c === 'share').length
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  return { crew, standin: s, many, shares, mine }
}

let root: Root
let host: HTMLElement
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const button = (text: string | RegExp) =>
  [...host.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent === text : text.test(b.textContent ?? '')))
const text = () => host.textContent ?? ''
const rowText = (kind: string) => host.querySelector(`[data-crew-kind="${kind}"]`)?.textContent ?? ''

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

describe('R1: no tap relies on an answer from before a change, and the pin is compared just before a batch goes', () => {
  it('the ask opened at 0 s on one deployment, the change event at 1 s, Share at 3 s: nothing sent, the sheet names the new crew and asks again', async () => {
    const { CrewImportAskSheet } = await import('../src/components/CrewKinds')
    const brought = await importGpx(['hotspot', 'hotspot'])
    const made = await started(brought)
    const ask = (await made.crew.importAsk(brought))!
    const done = vi.fn()
    await act(async () => root.render(createElement(CrewImportAskSheet, { session: made.crew, ask, onDone: done })))
    await flush()
    expect(text()).toContain('Who will see it: everyone on K00000 (stand-in).')
    await wait(1_000)
    made.standin.changeCrewKey()
    await wait(2_000)
    const before = made.shares()
    await click(button('Share 2'))
    await wait(STATUS_EVERY_MS)
    expect(made.shares()).toBe(before)
    expect(done).not.toHaveBeenCalled()
    expect(text()).toContain('Who will see it: everyone on K00001 (stand-in).')
    expect(text()).toContain('Nothing was sent')
    expect(button('Share 2')).toBeTruthy()
  })

  it('an answer naming another deployment lands while a batch’s notes are being kept: nothing sent, no note left, and said how many weren’t tried and why', async () => {
    const inner = memoryShareStore()
    let changeOnce: (() => Promise<void>) | null = null
    const store: ShareStore = {
      list: () => inner.list(),
      drop: (id) => inner.drop(id),
      put: async (r) => {
        await inner.put(r)
        const change = changeOnce
        changeOnce = null
        if (change) await change()
      },
    }
    const brought = await importGpx(['hotspot', 'hotspot', 'hotspot'])
    const made = await started(brought, {}, { store })
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    changeOnce = async () => {
      // The crew app moves, and its answer naming the new deployment comes in, while the notes are being kept.
      made.standin.changeCrewKey()
      await new Promise((r) => setTimeout(r, 0))
    }
    const before = made.shares()
    const sharing = made.crew.shareImported({ ids: brought.map((f) => f.id), crewKey: 'standin-key-1' })
    await vi.advanceTimersByTimeAsync(100)
    const out = await sharing
    expect(made.shares()).toBe(before)
    expect([...inner.records.values()].filter((r) => r.state === 'sending')).toHaveLength(0)
    expect(inner.records.size).toBe(0)
    expect(kindOutcomeWords(out)).toMatch(/^3 not tried: the crew app now names another deployment/)
  })

  it('a single share pinned to the deployment its confirm showed: another one known by then, nothing sent', async () => {
    const made = await started([own('h1')])
    const before = made.shares()
    const out = await made.crew.share(own('h1'), undefined, undefined, 'standin-key-other' as never)
    expect(out.ok).toBe(false)
    expect(made.shares()).toBe(before)
  })
})

describe('R2: a confirm never counts a mark its Share won’t send', () => {
  it('3 brought in shared nowhere, 1 shared on another deployment: the kind’s confirm promises none of them, its result isn’t "Nothing new"; "Share the 4 brought in…" says the one and shares all 4 here', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const brought = await importGpx(['hotspot', 'hotspot', 'hotspot', 'hotspot'])
    const made = await started(brought)
    expect(await made.crew.shareImported({ ids: [brought[0].id] })).toMatchObject({ taken: 1 })
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await flush()
    expect(rowText('m:hotspot')).toContain('3 imported, not shared')
    expect(rowText('m:hotspot')).toContain('1 shared on another deployment, not this one')
    expect(button('Share the 4 brought in…')).toBeTruthy()

    await click(button('Keep Hotspot marks shared…'))
    await flush()
    expect(text()).not.toMatch(/This shares the 1 Hotspot mark/)
    expect(text()).toContain('This shares your Hotspot marks, and each new Hotspot mark you make here')
    expect(text()).toContain('The 4 you brought in')
    const before = made.shares()
    await click(button('Keep Hotspot marks shared'))
    // The tap waits for an answer asked after the change events the stand-in sent (at the pace).
    await wait(STATUS_EVERY_MS)
    expect(made.shares()).toBe(before)
    expect(rowText('m:hotspot')).not.toContain('Nothing new to share')
    expect(rowText('m:hotspot')).toContain('None to send now.')

    await click(button('Share the 4 brought in…'))
    await flush()
    expect(text()).toContain('Share 4 Hotspot marks you brought in?')
    expect(text()).toContain('One of them is still shared on another deployment; this shares it with this crew too.')
    await click(button('Share 4 Hotspot marks'))
    await wait(STATUS_EVERY_MS)
    expect(made.mine()).toHaveLength(4)
    expect(rowText('m:hotspot')).toContain('4 shared.')
  })
})

describe('R3: when nothing is sent for a reason, the words say the reason', () => {
  const failingKinds = (read: boolean, write: boolean): KindStore => ({
    read: async () => {
      if (!read) throw new Error('unreadable')
      return { kept: {} }
    },
    write: async () => {
      if (!write) throw new Error('full')
    },
  })
  const unreadableStore: ShareStore = {
    list: async () => {
      throw new Error('unreadable')
    },
    put: async () => {},
    drop: async () => {},
  }

  it('sharing what was brought in: notes unreadable; a script that takes tracks only; another deployment', async () => {
    const brought = await importGpx(['hotspot'])
    const a = await started(brought, {}, { store: unreadableStore })
    expect(kindOutcomeWords(await a.crew.shareImported({ ids: brought.map((f) => f.id) }))).toBe(
      'The phone can’t read what you’ve shared just now, so nothing new is shared. Try again in a moment.',
    )
    const b = await started(brought, { tracksOnly: true })
    expect(kindOutcomeWords(await b.crew.shareImported({ ids: brought.map((f) => f.id) }))).toBe('The crew app on this phone shares tracks only.')
    const c = await started(brought)
    expect(kindOutcomeWords(await c.crew.shareImported({ ids: brought.map((f) => f.id), crewKey: 'standin-key-9' }))).toMatch(
      /another deployment/,
    )
  })

  it('a kind’s own Share: notes unreadable; another deployment; no deployment named yet; a type not taken; kinds unreadable; the setting not kept', async () => {
    const h = [own('h1')]
    const said = async (made: Awaited<ReturnType<typeof started>>, crewKey?: string) =>
      kindOutcomeWords(await made.crew.shareKind('m:hotspot', crewKey as never))
    expect(await said(await started(h, {}, { store: unreadableStore }))).toBe(
      'The phone can’t read what you’ve shared just now, so nothing new is shared. Try again in a moment.',
    )
    expect(await said(await started(h), 'standin-key-9')).toMatch(/another deployment/)
    expect(await said(await started(h, {}, {}, (s) => void (s.state.crewKey = '')))).toBe(
      'The crew app hasn’t said which deployment you’re on yet. Try again in a moment.',
    )
    expect(await said(await started(h, { markTypes: ['danger-tree'] }))).toBe('The crew app on this phone doesn’t take Hotspot marks yet.')
    expect(await said(await started(h, {}, { kindStore: failingKinds(false, true) }))).toBe(
      'The phone can’t read which kinds you keep shared just now. Try again in a moment.',
    )
    expect(await said(await started(h, {}, { kindStore: failingKinds(true, false) }))).toBe(
      'The phone couldn’t keep this setting, so nothing was shared. It may be out of space.',
    )
  })

  it('on screen: "Keep … shared" with the setting not kept says so on the row, not "Nothing new to share"', async () => {
    const { CrewKindsSheet } = await import('../src/components/CrewKinds')
    const made = await started([own('h1')], {}, { kindStore: failingKinds(true, false) })
    await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
    await flush()
    await click(button('Keep Hotspot marks shared…'))
    await flush()
    await click(button('Keep Hotspot marks shared'))
    await flush()
    expect(rowText('m:hotspot')).toContain('The phone couldn’t keep this setting, so nothing was shared. It may be out of space.')
    expect(rowText('m:hotspot')).not.toContain('Nothing new to share')
  })
})

describe('the small ones', () => {
  it('before a later batch the crew app can’t share: said as that, not as another deployment', async () => {
    const brought = await importGpx(Array.from({ length: 101 }, () => 'hotspot'))
    const made = await started(brought, {}, {}, (s) => {
      const bridge = s.bridge as unknown as { shareMany: (items: unknown) => Promise<unknown> }
      const first = bridge.shareMany
      let calls = 0
      bridge.shareMany = (items: unknown) => {
        const answer = first(items)
        if (++calls === 1) void Promise.resolve(answer).then(() => s.setMode('not-on-a-crew'))
        return answer
      }
    })
    const sharing = made.crew.shareImported({ ids: brought.map((f) => f.id), crewKey: 'standin-key-1' })
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    const out = await sharing
    expect(kindOutcomeWords(out)).toBe('100 shared. 1 not tried: you aren’t on a deployment right now (stand-in).')
  })

  it('a kind kept shared over more than one batch, the deployment changing after the first: the rest is said, not dropped', async () => {
    const mineHere = Array.from({ length: 150 }, (_, i) => own(`h${i}`))
    const made = await started(mineHere, {}, {}, (s) => {
      const bridge = s.bridge as unknown as { shareMany: (items: unknown) => Promise<unknown> }
      const first = bridge.shareMany
      let calls = 0
      bridge.shareMany = (items: unknown) => {
        const answer = first(items)
        if (++calls === 1) void Promise.resolve(answer).then(() => s.changeCrewKey())
        return answer
      }
    })
    const sharing = made.crew.shareKind('m:hotspot', 'standin-key-1' as never)
    await vi.advanceTimersByTimeAsync(3 * STATUS_EVERY_MS)
    const out = await sharing
    expect(kindOutcomeWords(out)).toBe(
      '100 shared. 50 not tried: your deployment changed, so the rest weren’t shared: a kind kept shared holds on the deployment you switched it on for.',
    )
  })

  it('a confirm whose crew app named no deployment offers no Share', async () => {
    const { CrewShareConfirm } = await import('../src/components/CrewShare')
    const made = await started([own('h1')], {}, {}, (s) => void (s.state.crewKey = ''))
    await act(async () =>
      root.render(createElement(CrewShareConfirm, { session: made.crew, title: 'Share this mark with the crew?', onShare: async () => {}, onCancel: () => {} })),
    )
    await flush()
    expect(text()).toContain('The crew app hasn’t said which deployment you’re on yet')
    expect(button('Share with crew')).toBeUndefined()
  })

  it('an ask that waited its turn is counted again: what was shared meanwhile goes; with nothing left it isn’t shown', async () => {
    const made = await started([])
    const asks = new ImportAsks(async () => made.crew)
    const first = await importGpx(['hotspot'])
    const second = await importGpx(['hotspot', 'hotspot'])
    const third = await importGpx(['hotspot'])
    made.crew.setFeatures([...first, ...second, ...third], [])
    await asks.about(first)
    await asks.about(second)
    await asks.about(third)
    const head = asks.current()!
    // Meanwhile: one of the second's shared from its sheet, and all of the third's.
    await made.crew.shareImported({ ids: [second[0].id, third[0].id] })
    asks.answered(head.n)
    await vi.advanceTimersByTimeAsync(0)
    const next = asks.current()!
    expect(next.ask.ids).toEqual([second[1].id])
    expect(next.ask.kinds).toEqual([{ kind: 'm:hotspot', count: 1 }])
    asks.answered(next.n)
    await vi.advanceTimersByTimeAsync(0)
    expect(asks.current()).toBeNull()
  })

  it('the crew app not answering as an import finishes: said, with how to share them', async () => {
    const made = await started([])
    const missed = vi.fn()
    const asks = new ImportAsks(async () => made.crew, missed)
    const brought = await importGpx(['hotspot', 'hotspot'])
    made.crew.setFeatures(brought, [])
    made.standin.setMode('never-answers')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    made.crew.refresh('change')
    const asking = asks.about(brought)
    await vi.advanceTimersByTimeAsync(30_000)
    await asking
    expect(asks.current()).toBeNull()
    expect(missed).toHaveBeenCalledWith(2)
  })
})
