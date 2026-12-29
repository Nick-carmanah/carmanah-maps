// @vitest-environment jsdom
/**
 * PR #50's fourth review (2026-12-29), each point against the reviewed head
 * (e44fb72): this file uses only what was there then, so each test fails
 * there on its own point.
 *
 *  - T1: "brought in" is a rule for marks: a track from a file is shared
 *    exactly as any finished track is, by the Tracks row's own Share;
 *  - a list() answer naming another deployment counts as being told of a
 *    change: no tap relies on a status() answer from before it;
 *  - a kind switched on whose deployment moves while its notes are kept
 *    says how many weren't sent, and why;
 *  - "the crew app didn't answer" only when it truly didn't, counting only
 *    marks that could have been asked about, also for an ask that waited;
 *  - "It is still shared on another deployment" for a single mark.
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
import { memoryKindStore } from '../src/lib/crew/kinds'
import { CrewSession, STATUS_EVERY_MS, LIST_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore, type ShareStore } from '../src/lib/crew/shares'
import { kindOutcomeWords } from '../src/lib/crew/words'
import type { UserFeature } from '../src/lib/features'
import { ImportAsks } from '../src/lib/import-asks'
import { parseImportedFile } from '../src/lib/importers'
import { commitImport } from '../src/lib/mydata'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')
const iso = (ms: number) => new Date(ms).toISOString()

let fileN = 0
/** A made-up GPX from another app: a recorded track with times, and waypoints. */
async function importGpx(opts: { track?: boolean; syms?: string[] }): Promise<UserFeature[]> {
  fileN++
  const base = 50.0 + fileN * 0.01
  const trk = opts.track
    ? `<trk><name>Made-up walk ${fileN}</name><trkseg>${Array.from(
        { length: 40 },
        (_, i) => `<trkpt lat="${base + i * 0.0002}" lon="${-120.7 + i * 0.0003}"><time>${iso(T0 - 3_600_000 + i * 30_000)}</time></trkpt>`,
      ).join('')}</trkseg></trk>`
    : ''
  const wpts = (opts.syms ?? [])
    .map((sym, i) => `<wpt lat="${base + 0.005 + i * 0.0001}" lon="${-120.6 - i * 0.0001}"><name>Made-up ${i + 1}</name><sym>${sym}</sym></wpt>`)
    .join('')
  const result = await parseImportedFile(
    new File([`<?xml version="1.0"?><gpx version="1.1" creator="Made-up app" xmlns="http://www.topografix.com/GPX/1/1">${wpts}${trk}</gpx>`], `r4-${fileN}.gpx`),
  )
  await commitImport(result)
  return result.features
}

/** A track recorded on this phone. */
const ownTrack = (id: string): UserFeature => {
  const coordinates = Array.from({ length: 40 }, (_, i) => [-120.65 + i * 0.0003, 50.3 + i * 0.0002])
  return {
    id,
    kind: 'line',
    name: `Made-up track ${id}`,
    notes: '',
    color: '#38bdf8',
    coordinates,
    times: coordinates.map((_, i) => T0 - 1_800_000 + i * 30_000),
    layerId: 'tracks',
    createdAt: T0 - 1_800_000,
    updatedAt: T0 - 600_000,
  }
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

async function started(features: UserFeature[], standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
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
  const shares = () => s.calls.filter((c) => c === 'shareMany' || c === 'share').length
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  return { crew, standin: s, shares, mine }
}

let root: Root
let host: HTMLElement
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)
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

async function shareScreen(made: Awaited<ReturnType<typeof started>>) {
  const { CrewKindsSheet } = await import('../src/components/CrewKinds')
  await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
  await flush()
}

describe('T1: a track from a file is shared as any finished track is', () => {
  it('only a track from a file: the Tracks row offers "Share 1 track…", its confirm says 1, the tap sends 1', async () => {
    const brought = await importGpx({ track: true })
    expect(brought.filter((f) => f.kind === 'line')).toHaveLength(1)
    const made = await started(brought)
    await shareScreen(made)
    expect(rowText('track')).not.toContain('imported')
    expect(rowText('track')).not.toContain('brought in')
    await click(button('Share 1 track…'))
    await flush()
    expect(text()).toContain('Share 1 track with the crew?')
    expect(text()).toContain('This shares the 1 finished track on your map that isn’t shared yet.')
    const before = made.shares()
    await click(button('Share 1 track'))
    await wait(STATUS_EVERY_MS)
    expect(made.shares()).toBe(before + 1)
    expect(made.mine()).toHaveLength(1)
  })

  it('one made here and one from a file: "Share 2 tracks…", the confirm says 2, the tap sends 2', async () => {
    const brought = await importGpx({ track: true })
    const made = await started([ownTrack('t-own'), ...brought])
    await shareScreen(made)
    await click(button('Share 2 tracks…'))
    await flush()
    expect(text()).toContain('Share 2 tracks with the crew?')
    expect(text()).toContain('This shares the 2 finished tracks on your map that aren’t shared yet.')
    await click(button('Share 2 tracks'))
    await wait(STATUS_EVERY_MS)
    expect(made.mine()).toHaveLength(2)
  })

  it('a file with a track and two hotspots: the ask speaks of the two marks only; the track is under Tracks', async () => {
    const brought = await importGpx({ track: true, syms: ['hotspot', 'hotspot'] })
    const made = await started(brought)
    const ask = (await made.crew.importAsk(brought))!
    expect(ask.kinds).toEqual([{ kind: 'm:hotspot', count: 2 }])
    expect(ask.ids).toHaveLength(2)
    await shareScreen(made)
    expect(button('Share 1 track…')).toBeTruthy()
    expect(rowText('m:hotspot')).toContain('2 imported, not shared')
  })
})

describe('the small ones', () => {
  it('a list() answer naming another deployment (no change event): a tap after it waits for a status() answer asked after, and sends nothing', async () => {
    const { CrewImportAskSheet } = await import('../src/components/CrewKinds')
    const brought = await importGpx({ syms: ['hotspot'] })
    const made = await started(brought)
    const ask = (await made.crew.importAsk(brought))!
    await act(async () => root.render(createElement(CrewImportAskSheet, { session: made.crew, ask, onDone: () => {} })))
    await flush()
    await wait(LIST_EVERY_MS)
    // A status() answer just now (still the first deployment), so the next one waits for its pace.
    await act(async () => void (await made.crew.status()))
    // The crew app moves, quietly: only a list answer names the new deployment, inside status()'s pace.
    made.standin.state.crewKey = 'standin-key-2'
    made.crew.askList()
    await wait(200)
    const before = made.shares()
    await click(button('Share it'))
    await wait(STATUS_EVERY_MS)
    expect(made.shares()).toBe(before)
    expect(text()).toContain('Nothing was sent')
  })

  it('a kind switched on whose deployment moves while its notes are kept: how many weren’t sent, and why', async () => {
    const inner = memoryShareStore()
    let onPut: (() => Promise<void>) | null = null
    const store: ShareStore = {
      list: () => inner.list(),
      drop: (id) => inner.drop(id),
      put: async (r) => {
        await inner.put(r)
        const once = onPut
        onPut = null
        if (once) await once()
      },
    }
    const made = await started([own('h1'), own('h2'), own('h3')], {}, { store })
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    onPut = async () => {
      made.standin.changeCrewKey()
      await new Promise((r) => setTimeout(r, 6_000))
    }
    const sharing = made.crew.shareKind('m:hotspot', 'standin-key-1' as never)
    await vi.advanceTimersByTimeAsync(20_000)
    const out = await sharing
    expect(made.shares()).toBe(0)
    expect(kindOutcomeWords(out)).toMatch(/^3 not tried: your deployment changed/)
  })

  it('"didn’t answer" not said when the crew app answered (it can’t share, or takes tracks only), even after a change event', async () => {
    for (const standin of [{ mode: 'not-on-a-crew' as const }, { tracksOnly: true }]) {
      const brought = await importGpx({ syms: ['hotspot'] })
      const made = await started(brought, standin)
      const missed = vi.fn()
      const asks = new ImportAsks(async () => made.crew, missed)
      made.crew.refresh('change')
      await asks.about(brought)
      expect(missed).not.toHaveBeenCalled()
    }
  })

  it('with no answer at all, only marks that could have been asked about are counted', async () => {
    const brought = await importGpx({ syms: ['hotspot', 'water-source'] })
    const made = await started(brought, { markTypes: ['hotspot', 'danger-tree'] })
    const missed = vi.fn()
    const asks = new ImportAsks(async () => made.crew, missed)
    made.standin.setMode('never-answers')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    made.crew.refresh('change')
    const asking = asks.about(brought)
    await vi.advanceTimersByTimeAsync(30_000)
    await asking
    expect(missed).toHaveBeenCalledWith(1)
  })

  it('an ask that waited its turn, the crew app not answering as it comes to the front: said, not dropped without a word', async () => {
    const made = await started([])
    const missed = vi.fn()
    const asks = new ImportAsks(async () => made.crew, missed)
    const first = await importGpx({ syms: ['hotspot'] })
    const second = await importGpx({ syms: ['hotspot', 'hotspot'] })
    made.crew.setFeatures([...first, ...second], [])
    await asks.about(first)
    await asks.about(second)
    const head = asks.current()!
    made.standin.setMode('never-answers')
    await vi.advanceTimersByTimeAsync(2 * STATUS_EVERY_MS)
    asks.answered(head.n)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(asks.current()).toBeNull()
    expect(missed).toHaveBeenCalledWith(2)
  })

  it('one brought in, still shared on another deployment: "It is still shared on another deployment"', async () => {
    const brought = await importGpx({ syms: ['hotspot'] })
    const made = await started(brought)
    expect(await made.crew.shareImported({ ids: brought.map((f) => f.id) })).toMatchObject({ taken: 1 })
    made.standin.changeCrewKey()
    made.crew.refresh('change')
    await vi.advanceTimersByTimeAsync(STATUS_EVERY_MS)
    await shareScreen(made)
    await click(button('Share the one brought in…'))
    await flush()
    expect(text()).toContain('It is still shared on another deployment; this shares it with this crew too.')
    expect(text()).not.toContain('One of them is')
  })
})
