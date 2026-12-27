// @vitest-environment jsdom
/**
 * What the screens say about a share is true at every moment (review of PR
 * #44, 2026-12-27): the words fit the state, a person can always see and stop
 * what they shared, and the small things a crew member reads are right.
 * Against the stand-in (dev/crew-share-standin.ts). Everything made up.
 */
import 'fake-indexeddb/auto'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { Position } from 'geojson'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { CREW_CALL_MS, wrapBridge } from '../src/lib/crew/bridge'
import { CrewSession, LIST_EVERY_MS } from '../src/lib/crew/session'
import { memoryShareStore, type ShareRecord } from '../src/lib/crew/shares'
import { crewStyles } from '../src/lib/crew/styles'
import type { UserFeature } from '../src/lib/features'
import { crewGeoJSON } from '../src/map/crew-layer'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const ROOT = resolve(import.meta.dirname, '..')
const T0 = Date.parse('2026-08-02T18:00:00Z')

const walk = (n: number, lon = -120.62): Position[] =>
  Array.from({ length: n }, (_, i) => [lon + i * 2e-5 + Math.sin(i / 7) * 3e-5, 50.41 + i * 1.5e-5])
const track = (coordinates = walk(200)): UserFeature => ({
  id: 'trk-1',
  kind: 'line',
  name: 'Made-up',
  notes: '',
  color: '#38bdf8',
  coordinates,
  times: coordinates.map((_, i) => T0 - 600_000 + i * 3000),
  layerId: 'l',
  createdAt: T0,
  updatedAt: T0,
})

let root: Root
let host: HTMLElement
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const buttons = (within: ParentNode = host) => [...within.querySelectorAll('button')]
const button = (text: string, within: ParentNode = host) => buttons(within).find((b) => b.textContent === text)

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

async function session(options: StandinOptions = {}, initial: ShareRecord[] = []) {
  const target = new EventTarget()
  const standin = createCrewStandin({ target, ...options })
  const store = memoryShareStore(initial)
  let n = 0
  const s = new CrewSession(wrapBridge(standin.bridge, target)!, {
    store,
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  })
  await s.start()
  const raw = standin.bridge as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
  return { s, standin, store, raw }
}

/** A track's Crew part, drawn again whenever the session changes, as App does. */
async function sheet(options: StandinOptions = {}, feature = track()) {
  const { CrewShareSection } = await import('../src/components/CrewShare')
  const made = await session(options)
  let f = feature
  const draw = () =>
    root.render(createElement(CrewShareSection, { feature: f, view: made.s.view(f), session: made.s, status: made.s.state.status }))
  made.s.subscribe(() => draw())
  await act(async () => draw())
  await flush()
  return {
    ...made,
    setFeature: async (next: UserFeature) => {
      f = next
      await act(async () => draw())
    },
    share: async () => {
      await click(button('Share with crew'))
      await flush()
      await click(button('Share with crew', host.querySelector('[role=dialog]')!))
      await flush()
    },
  }
}

const text = () => host.textContent ?? ''

describe('4. the words fit the state', () => {
  it('"Shared <time>" only once sent; before that, when Share was tapped', async () => {
    const { standin, share } = await sheet({ mode: 'no-signal' })
    await share()
    expect(host.querySelector('.crew-state-word')?.textContent).toBe('Waiting for signal')
    expect(text()).toMatch(/You tapped Share at /)
    expect(text()).not.toMatch(/Shared \d/)
    standin.setMode('signal')
    standin.sendWaiting()
    await wait(LIST_EVERY_MS)
    expect(host.querySelector('.crew-state-word')?.textContent).toBe('Shared')
    expect(text()).toMatch(/Shared \d/)
  })

  it('while share() runs: "Sending…", and Cancel can’t be pressed (it would cancel nothing)', async () => {
    const { raw, standin } = await sheet()
    raw.share = () => new Promise(() => {})
    await click(button('Share with crew'))
    await flush()
    const dialog = host.querySelector('[role=dialog]')!
    await click(button('Share with crew', dialog))
    await flush()
    expect(button('Cancel', dialog)?.disabled).toBe(true)
    await wait(CREW_CALL_MS)
    void standin
    expect(host.querySelector('[role=dialog]')).toBeNull()
    expect(text()).toMatch(/Not confirmed/)
  })

  it('shows "Sending to the crew app" on the sheet while the call is on its way', async () => {
    const { raw, s } = await sheet()
    raw.share = () => new Promise(() => {})
    void s.share(track())
    await flush()
    expect(host.querySelector('.crew-state-word')?.textContent).toBe('Sending')
    expect(text()).not.toMatch(/didn’t answer/)
  })

  it('"the crew has it as it was then" only when it was sent', async () => {
    const { share, setFeature, standin } = await sheet({ mode: 'no-signal' })
    await share()
    await setFeature(track(walk(200, -120.6)))
    expect(text()).not.toMatch(/the crew has it as it was then/)
    standin.setMode('signal')
    standin.sendWaiting()
    await wait(LIST_EVERY_MS)
    expect(text()).toMatch(/the crew has it as it was then/)
  })

  it('who has it ("everyone on …") only when a fresh list from the server, for this deployment, has the share', async () => {
    const { share, standin, s } = await sheet()
    await share()
    await wait(LIST_EVERY_MS)
    expect(text()).toMatch(/Shared with the crew: everyone on K00000 \(stand-in\)/)
    standin.changeCrewKey()
    s.refresh('visible')
    await wait(1000)
    expect(text()).not.toMatch(/everyone on/)
  })

  it('an old result line doesn’t stay under a new state', async () => {
    const { share, s, store } = await sheet()
    await share()
    expect(text()).toMatch(/Your crew gets it next time/)
    const [rec] = [...store.records.values()]
    await act(async () => void (await s.stopSharing(rec.id)))
    await flush()
    expect(text()).not.toMatch(/Your crew gets it next time/)
  })

  it('a shared track says that deleting it here leaves it with the crew', async () => {
    const { share } = await sheet()
    await share()
    expect(text()).toMatch(/If you delete this track, the crew keeps it until you stop sharing it/)
  })
})

describe('6. "Shared by you" from the person’s own notes, with what Stop did', () => {
  it('rows from the notes with no list at all; each Stop names its track to a screen reader and says how it went', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const rec: ShareRecord = { id: '00000000-0000-4000-8000-00000000abcd', featureId: 'gone-track', sharedAt: T0 - 3600_000, state: 'sent', fingerprint: 'x' }
    const { s } = await session({ mode: 'never-answers' }, [rec])
    await act(async () => root.render(createElement(CrewLayerSection, { session: s, onOpenTrack: () => {} })))
    await flush()
    const stop = buttons().find((b) => /Stop sharing/.test(b.getAttribute('aria-label') ?? ''))
    expect(stop).toBeTruthy()
    expect(stop!.getAttribute('aria-label')).toMatch(/^Stop sharing your track, /)
    await click(stop)
    await click(buttons().find((b) => b.textContent === 'Tap again'))
    await wait(CREW_CALL_MS)
    expect(host.querySelector('.crew-mine')?.textContent).toMatch(/not confirmed/i)
  })
})

describe('follow-ups the person reads', () => {
  it('an empty list for want of a readable copy isn’t "No crew-mate has shared a track"', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const { s, raw } = await session()
    raw.list = () => Promise.resolve({ asOf: new Date(T0).toISOString(), fromServer: false, crewKey: 'k', items: [null, 'x', { id: 'no by' }] })
    await act(async () => root.render(createElement(CrewLayerSection, { session: s, onOpenTrack: () => {} })))
    await wait(LIST_EVERY_MS)
    expect(text()).not.toMatch(/No crew-mate has shared a track/)
    expect(text()).toMatch(/couldn’t be read/)
  })

  it('a list from the future (a phone clock behind) says its time, not "just now"', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const { s, raw } = await session()
    const list = raw.list
    raw.list = () => list().then((l) => ({ ...(l as object), asOf: new Date(T0 + 2 * 3600_000).toISOString() }))
    await act(async () => root.render(createElement(CrewLayerSection, { session: s, onOpenTrack: () => {} })))
    await wait(LIST_EVERY_MS)
    const asOf = host.querySelector('.crew-asof')!.textContent!
    expect(asOf).not.toMatch(/just now/)
    expect(asOf).toMatch(/as of /)
  })

  it('on the map, a crew-mate’s name reads "<name>’s track", and the start dot shows only where the name does', async () => {
    const style = crewStyles(['k']).get('k')!
    const fc = crewGeoJSON([
      {
        item: { id: 'a', kind: 'track', by: { label: 'SAFETY ZONE', key: 'k', me: false }, sharedAt: 0, madeAt: 0, state: 'sent' },
        track: { legs: [[[-120, 50], [-120.1, 50.1]]], positions: 2, startedAt: null, endedAt: null, lengthM: null },
        style,
      },
    ])
    expect(fc.features.map((f) => f.properties?.label)).toEqual(['SAFETY ZONE’s track', 'SAFETY ZONE’s track'])
    const { CREW_START_MIN_ZOOM, CREW_LABEL_MIN_ZOOM } = await import('../src/map/crew-layer')
    expect(CREW_START_MIN_ZOOM).toBe(CREW_LABEL_MIN_ZOOM)
  })
})

describe('9. public wording: what the page sees, nothing of how the crew app signs in', () => {
  it('no "signed request" or "an hour" in the hand-over’s §16 or the sharing code', () => {
    const doc = readFileSync(join(ROOT, 'docs/crew-app-handoff.md'), 'utf8')
    const section16 = doc.slice(doc.indexOf('## 16.'))
    const code = readdirSync(join(ROOT, 'src/lib/crew')).map((f) => readFileSync(join(ROOT, 'src/lib/crew', f), 'utf8'))
    for (const text of [section16, ...code]) expect(text).not.toMatch(/signed request|an hour without|about an hour/i)
  })
})
