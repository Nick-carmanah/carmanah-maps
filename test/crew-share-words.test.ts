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
    // For the deployment status() named (a list for another one is never shown for this one).
    const crewKey = s.state.status?.crewKey ?? 'k'
    raw.list = () => Promise.resolve({ asOf: new Date(T0).toISOString(), fromServer: false, crewKey, items: [null, 'x', { id: 'no by' }] })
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

describe('second review: what a person reads is only what is known', () => {
  it('2. deleting a track says only what is known, short enough to read', async () => {
    const { deletedShareWords } = await import('../src/lib/crew/words')
    const words = (states: Parameters<typeof deletedShareWords>[0]) => deletedShareWords(states) ?? ''
    expect(words(['sent'])).toMatch(/the crew still has it/i)
    for (const state of ['waiting', 'sending'] as const) {
      expect(words([state])).not.toMatch(/still has/i)
      expect(words([state])).toMatch(/still set to go to the crew, or may have gone/i)
    }
    for (const state of ['stopping', 'removing'] as const) expect(words([state])).toMatch(/may still have it/i)
    for (const states of [['sent'], ['waiting'], ['stopping'], ['sent', 'sent', 'waiting']] as const) {
      expect(words([...states])).toMatch(/Layers → Crew tracks/)
      expect(words([...states]).split(/\s+/).length).toBeLessThanOrEqual(20)
    }
    expect(words(['sent', 'sent'])).toMatch(/2 of these tracks/)
    expect(deletedShareWords([])).toBeNull()
  })

  it('a Stop on its way says "Stopping…", on the sheet and on the row; a share on its way says "Sending" on the row', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const { s, raw, store } = await session()
    await s.share(track())
    const [rec] = [...store.records.values()]
    raw.remove = () => new Promise(() => {})
    void s.stopSharing(rec.id)
    await flush()
    const view = s.view(track())
    if (view.kind !== 'shared') throw new Error('not shared')
    const { shareStateWord, myShareWord } = await import('../src/lib/crew/words')
    expect(shareStateWord(view)).toBe('Stopping…')
    await act(async () => root.render(createElement(CrewLayerSection, { session: s, onOpenTrack: () => {} })))
    expect(host.querySelector('.crew-mine')?.textContent).toMatch(/Stopping…/)
    expect(myShareWord('sending', true)).toBe('Sending')
    expect(myShareWord('sending', false)).toBe('Not confirmed')
  })

  it('"Shared by you": each row by its track’s name, two alike told apart, out-of-list said, Stop again in every stopping state, its result announced', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const records: ShareRecord[] = [
      { id: '00000000-0000-4000-8000-0000000000a1', featureId: 'trk-a', sharedAt: T0 - 60_000, state: 'sent', fingerprint: 'x', crewKey: 'standin-key-1' },
      { id: '00000000-0000-4000-8000-0000000000a2', featureId: 'gone-1', sharedAt: T0 - 120_000, state: 'sent', fingerprint: 'x', crewKey: 'standin-key-1' },
      // Being stopped, shared on another deployment: a list from this one proves nothing about it.
      { id: '00000000-0000-4000-8000-0000000000a3', featureId: 'gone-2', sharedAt: T0 - 120_000, state: 'removing', fingerprint: 'x', crewKey: 'standin-key-9' },
    ]
    const { s } = await session({ items: [] }, records)
    const names: Record<string, string> = { 'trk-a': 'Edge north' }
    await act(async () => root.render(createElement(CrewLayerSection, { session: s, onOpenTrack: () => {}, trackName: (id: string) => names[id] })))
    await wait(LIST_EVERY_MS)
    const rows = [...host.querySelectorAll('.crew-mine .layer-row')]
    expect(rows[0].textContent).toMatch(/^Edge north, /)
    const labels = rows.map((r) => r.querySelector('button')?.getAttribute('aria-label'))
    expect(new Set(labels).size).toBe(3)
    // The crew's list for this deployment, whole and fresh, lacks them all.
    for (const row of rows.slice(0, 2)) expect(row.textContent).toMatch(/Not in the crew’s list now/)
    expect(rows[2].querySelector('button')?.textContent).toBe('Stop again')
    expect(rows[2].textContent).toMatch(/Shared on another deployment/)
    for (const row of rows) expect(row.querySelector('[role=status]')).not.toBeNull()
  })

  it('"Not confirmed" says what the button says: Share this version when the track has changed', async () => {
    const { shareStateLine } = await import('../src/lib/crew/words')
    const record: ShareRecord = { id: 'a1b2c3d4e5', featureId: 'trk-1', sharedAt: T0, state: 'sending', fingerprint: 'x' }
    const view = { kind: 'shared' as const, record, state: 'sending' as const, changed: true, listed: null, busy: false, older: [] }
    expect(shareStateLine(view, null)).toMatch(/Share this version/)
    expect(shareStateLine(view, null)).not.toMatch(/Try again/)
    expect(shareStateLine({ ...view, changed: false }, null)).toMatch(/Try again/)
  })

  it('1. after a Stop from the track’s sheet, Layers says it was stopped, and no row says Shared', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const { s, store } = await session()
    s.setPanelOpen(true)
    await s.share(track())
    await wait(LIST_EVERY_MS)
    s.setPanelOpen(false)
    const [rec] = [...store.records.values()]
    await act(async () => void (await s.stopSharing(rec.id)))
    await act(async () => root.render(createElement(CrewLayerSection, { session: s, onOpenTrack: () => {} })))
    await flush()
    expect(host.querySelector('.crew-mine')?.textContent ?? '').not.toMatch(/Shared(?! by you)/)
    expect(host.textContent).toMatch(/Stopped sharing your track, /)
  })

  it('the map’s start dot and name show from zoom 11, where heat marks stop being round dots', async () => {
    const { CREW_START_MIN_ZOOM, CREW_LABEL_MIN_ZOOM } = await import('../src/map/crew-layer')
    expect(CREW_START_MIN_ZOOM).toBe(11)
    expect(CREW_LABEL_MIN_ZOOM).toBe(11)
  })
})

describe('9. public wording: what the page sees, nothing of how the crew app signs in', () => {
  it('§16, the sharing code and FEATURES.md say nothing of how the crew app signs in (whitespace collapsed)', () => {
    const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')
    const doc = read('docs/crew-app-handoff.md')
    const texts: [string, string][] = [
      ['§16', doc.slice(doc.indexOf('## 16.'))],
      ['FEATURES.md', read('FEATURES.md')],
      ...readdirSync(join(ROOT, 'src/lib/crew')).map((f): [string, string] => [f, read(`src/lib/crew/${f}`)]),
      ...['src/components/CrewShare.tsx', 'src/components/HomeLink.tsx', 'src/hooks/useCrew.ts', 'src/map/crew-layer.ts', 'build/crew-share-dev.ts', 'dev/crew-share-standin.ts'].map(
        (f): [string, string] => [f, read(f)],
      ),
    ]
    for (const [where, text] of texts) {
      const flat = text.replace(/\s+/g, ' ')
      for (const fragment of [/signed req/i, /\ban hour\b/i, /sign-in/i, /\btoken/i, /reach the server until/i]) expect(flat, `${where}: ${fragment}`).not.toMatch(fragment)
    }
  })
})
