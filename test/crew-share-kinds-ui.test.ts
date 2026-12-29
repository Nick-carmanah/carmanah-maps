// @vitest-environment jsdom
/**
 * Sharing by kind on the screen (docs/crew-app-handoff.md §16.9): the one
 * share screen, the plain words before a kind is kept shared, a mark's Crew
 * part, a crew-mate's mark, and the Crew layer's switch per kind. What the
 * rules do is in crew-share-kinds.test.ts.
 *
 * Against the stand-in (dev/crew-share-standin.ts) through the real wrapper.
 * Fake time; everything made up.
 */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Position } from 'geojson'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { wrapBridge } from '../src/lib/crew/bridge'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, type CrewSessionOptions } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')

const walk = (n: number, lon = -120.62): Position[] =>
  Array.from({ length: n }, (_, i) => [lon + i * 2e-5 + Math.sin(i / 7) * 3e-5, 50.41 + i * 1.5e-5])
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
    layerId: 'l',
    createdAt: T0 - 600_000,
    updatedAt: T0,
  }
}
let n = 0
const pin = (id: string, symbol = 'hotspot', extra: Partial<UserFeature> = {}): UserFeature => ({
  id,
  kind: 'pin',
  name: `Made-up ${id}`,
  notes: '',
  color: '#f97316',
  coordinates: [-120.61 + ++n * 0.001, 50.41],
  symbol,
  layerId: 'm',
  createdAt: T0 - 60_000,
  updatedAt: T0 - 60_000,
  ...extra,
})

let root: Root
let host: HTMLElement
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const buttons = (within: ParentNode = host) => [...within.querySelectorAll('button')]
const button = (text: string | RegExp, within: ParentNode = host) =>
  buttons(within).find((b) => (typeof text === 'string' ? b.textContent === text : text.test(b.textContent ?? '')))
const dialog = () => host.querySelectorAll('[role=dialog]')
const text = () => host.textContent ?? ''

beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  n = 0
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.useRealTimers()
})

async function session(features: UserFeature[], standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const target = new EventTarget()
  const s = createCrewStandin({ target, ...standin })
  let id = 0
  const crew = new CrewSession(wrapBridge(s.bridge, target)!, {
    store: memoryShareStore(),
    kindStore: memoryKindStore(),
    layerOn: true,
    newId: () => `00000000-0000-4000-8000-${String(++id).padStart(12, '0')}`,
    ...opts,
  })
  crew.setFeatures(features, [])
  await crew.start()
  await vi.advanceTimersByTimeAsync(0)
  const mine = () => s.state.items.filter((i) => i.by.key === s.state.me.key)
  return { crew, standin: s, mine }
}

async function kindsSheet(features: UserFeature[], standin: StandinOptions = {}, opts: Partial<CrewSessionOptions> = {}) {
  const { CrewKindsSheet } = await import('../src/components/CrewKinds')
  const made = await session(features, standin, opts)
  await act(async () => root.render(createElement(CrewKindsSheet, { session: made.crew, onClose: () => {} })))
  await flush()
  return made
}

describe('the one share screen', () => {
  it('lists only the kinds the person has, with counts: tracks, then each mark type; says what is sent, photos not', async () => {
    await kindsSheet([track('t1'), track('t2', -120.6), pin('h1'), pin('h2'), pin('d1', 'danger-tree'), { ...track('drawn'), times: undefined }])
    const rows = [...host.querySelectorAll('[data-crew-kind]')].map((r) => r.querySelector('.crew-kind-name')!.textContent)
    expect(rows).toEqual(['Tracks · 2', 'Hotspot · 2', 'Danger tree · 1'])
    expect(text()).toContain('Who will see it: everyone on K00000 (stand-in).')
    expect(text()).toContain('Tracks are never shared by themselves, and where you are now never is.')
    expect(text()).toContain('Not its photos.')
    expect(text()).toContain('Drawn lines and areas can’t be shared yet.')
    // No kind the person hasn't: no Pump site, no Structure.
    expect(text()).not.toMatch(/Pump site|Structure/)
  })

  it('a crew app that takes tracks only: tracks listed, and it says the marks can’t be shared from here', async () => {
    await kindsSheet([track('t1'), pin('h1')], { tracksOnly: true })
    expect([...host.querySelectorAll('[data-crew-kind]')].map((r) => r.getAttribute('data-crew-kind'))).toEqual(['track'])
    expect(text()).toContain('The crew app on this phone shares tracks only')
  })

  it('before a kind is kept shared, the plain words: now and each new one, from a file too, edits and deletes, where you stand, no signal; nothing sent until the button', async () => {
    const { mine } = await kindsSheet([pin('h1'), pin('h2')])
    await click(button('Keep Hotspot marks shared…'))
    await flush()
    const confirm = dialog()[1]
    expect(confirm.textContent).toContain('Keep your Hotspot marks shared?')
    expect(confirm.textContent).toContain(
      'This shares the 2 Hotspot marks on your map now, and each new Hotspot mark, whether you make it here or bring it in from a file, until you switch this off.',
    )
    expect(confirm.textContent).toContain('Not its photos.')
    expect(confirm.textContent).toContain('A change you make to a shared mark goes to the crew when you close its sheet. Deleting it stops sharing it.')
    expect(confirm.textContent).toContain('A mark made where you stand shows the crew where you were when you made it.')
    expect(confirm.textContent).toContain('With no signal they wait in the crew app')
    expect(mine()).toHaveLength(0)
    await click(button('Keep Hotspot marks shared', confirm))
    await flush()
    expect(mine()).toHaveLength(2)
    expect(text()).toContain('2 shared. Kept shared: new ones go too.')
  })

  it('with the rule off, the same screen offers what exists now, and says new ones aren’t shared by themselves', async () => {
    const { mine } = await kindsSheet([pin('h1'), pin('h2')], {}, { keepSharingNew: false })
    await click(button('Share 2 Hotspot marks…'))
    await flush()
    expect(dialog()[1].textContent).toContain('This shares the 2 Hotspot marks on your map now. New ones aren’t shared by themselves.')
    await click(button('Share Hotspot marks', dialog()[1]))
    await flush()
    expect(mine()).toHaveLength(2)
    expect(text()).toContain('Shared what there was. New Hotspot marks aren’t shared by themselves.')
  })

  it('all tracks: the finished tracks there are now, a recording never, said before anything is sent', async () => {
    const { mine } = await kindsSheet([track('t1'), track('t2', -120.6)])
    await click(button('Share 2 tracks…'))
    await flush()
    expect(dialog()[1].textContent).toContain(
      'This shares the 2 finished tracks on your map that aren’t shared yet. A track you’re recording isn’t, and a new track is shared only when you share it.',
    )
    expect(mine()).toHaveLength(0)
    await click(button('Share 2 tracks', dialog()[1]))
    await flush()
    expect(mine()).toHaveLength(2)
  })

  it('stopping a kind takes two taps, and says what it came to', async () => {
    const { crew, mine } = await kindsSheet([pin('h1'), pin('h2')])
    await act(async () => void (await crew.shareKind('m:hotspot')))
    await flush()
    const stop = () => host.querySelector('[aria-label="Stop sharing your Hotspot marks"], [aria-label="Tap again to stop sharing your Hotspot marks"]') as HTMLElement
    await click(stop())
    expect(mine()).toHaveLength(2)
    expect(stop().textContent).toBe('Tap again to stop')
    await click(stop())
    await flush()
    expect(mine()).toHaveLength(0)
    expect(text()).toContain('Stopped. The crew no longer gets these.')
  })
})

describe('a mark’s Crew part', () => {
  async function part(feature: UserFeature, standin: StandinOptions = {}, open: string[] = []) {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const made = await session([feature], standin)
    made.crew.setFeatures([feature], open)
    const draw = () =>
      root.render(createElement(CrewShareSection, { feature, view: made.crew.view(feature), session: made.crew, status: made.crew.state.status }))
    made.crew.subscribe(() => draw())
    await act(async () => draw())
    await flush()
    return made
  }

  it('Share with crew: the confirm says what is sent for a mark, photos not, and where you stand', async () => {
    const { mine } = await part(pin('h1'))
    expect(text()).toContain('Only what you choose to share, and never where you are now.')
    await click(button('Share with crew'))
    await flush()
    const confirm = host.querySelector('[role=dialog]')!
    expect(confirm.textContent).toContain('Share this mark with the crew?')
    expect(confirm.textContent).toContain('What is sent for a mark: where it is, its symbol, its name and notes, and when it was made. Not its photos.')
    expect(confirm.textContent).toContain('A mark made where you stand shows the crew where you were when you made it.')
    await click(button('Share with crew', confirm))
    await flush()
    expect(mine()).toHaveLength(1)
    expect(text()).toContain('Shared')
    expect(text()).toContain('Deleting it stops sharing it with the crew too.')
    expect(text()).not.toContain('If you delete this track')
  })

  it('its kind kept shared and its sheet open: "Shared when you close this", and Don’t share this one', async () => {
    const { crew, mine } = await part(pin('h1'), {}, ['h1'])
    await act(async () => void (await crew.shareKind('m:hotspot')))
    await flush()
    expect(mine()).toHaveLength(0)
    expect(text()).toContain('Shared when you close this')
    expect(text()).toContain('Your Hotspot marks are kept shared, so this one goes to the crew when you close this sheet.')
    await click(button('Don’t share this one'))
    await flush()
    crew.setFeatures([pin('h1')], [])
    await flush()
    expect(mine()).toHaveLength(0)
  })

  it('opens the one share screen from here: one link, never a button per kind', async () => {
    await part(pin('h1'))
    expect(buttons().filter((b) => /Share more with crew/.test(b.textContent ?? ''))).toHaveLength(1)
    expect(buttons().filter((b) => /Hotspot marks/.test(b.textContent ?? ''))).toHaveLength(0)
  })
})

describe('a crew-mate’s mark and the Crew layer', () => {
  it('a crew mark’s sheet: whose and when, their words only as text, read-only', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const drawn = {
      item: { id: 'x', kind: 'mark', symbol: 'hotspot', by: { label: 'Crew-mate A (made up)', key: 'a', me: false }, sharedAt: T0 - 60_000, madeAt: T0 - 60_000, state: 'sent' },
      mark: { position: [-120.5, 50.5] as [number, number], symbol: 'hotspot', name: '<b>Bold?</b>', notes: 'Line one\n<img src=x onerror=alert(1)>', markedAt: T0 - 120_000 },
      style: { color: '#ffd400', pattern: 0 as const },
    }
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn, onClose: () => {} })))
    expect(host.querySelector('h2')!.textContent).toBe('Crew-mate A (made up)’s Hotspot')
    expect(text()).toMatch(/Marked .*, shared /)
    expect(host.querySelector('.crew-mark-name')!.textContent).toBe('<b>Bold?</b>')
    expect(host.querySelector('.crew-mark-notes')!.textContent).toBe('Line one\n<img src=x onerror=alert(1)>')
    expect(host.querySelector('img, b, a')).toBeNull()
    expect(buttons().map((b) => b.textContent)).toEqual(['Close'])
    expect(text()).toContain('Read-only: it stays theirs.')
  })

  it('a switch per kind of crew mark there is, and none for kinds there aren’t; tracks keep theirs', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const { crew } = await session([], { withMarks: true })
    await act(async () => root.render(createElement(CrewLayerSection, { session: crew, onOpenTrack: () => {} })))
    await act(async () => void (await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)))
    const switches = [...host.querySelectorAll('input[type=checkbox]')].map((c) => c.getAttribute('aria-label'))
    expect(switches).toEqual(['Crew tracks on the map', 'Crew-mates’ Danger tree marks on the map', 'Crew-mates’ Hotspot marks on the map'])
    expect(text()).toContain('Crew: Hotspot')
    expect(text()).not.toContain('Crew: Pump site')
    const hotspots = host.querySelector('input[aria-label="Crew-mates’ Hotspot marks on the map"]') as HTMLInputElement
    await click(hotspots)
    await flush()
    expect(crew.state.marksOff.has('hotspot')).toBe(true)
    expect(crew.state.drawnMarks.map((d) => d.mark.symbol)).toEqual(['danger-tree'])
    expect(crew.state.layerOn).toBe(true)
    expect(button('Share with crew…')).toBeTruthy()
  })
})

describe('public wording', () => {
  it('the share screen and §16.9 say nothing of how the crew app signs in, and the proposal is called one', () => {
    const root = resolve(import.meta.dirname, '..')
    const doc = readFileSync(resolve(root, 'docs/crew-app-handoff.md'), 'utf8')
    const proposal = doc.slice(doc.indexOf('### 16.9'))
    for (const text of [readFileSync(resolve(root, 'src/components/CrewKinds.tsx'), 'utf8'), proposal]) {
      const flat = text.replace(/\s+/g, ' ')
      for (const fragment of [/signed req/i, /\ban hour\b/i, /sign-in/i, /\btoken/i, /reach the server until/i]) expect(flat).not.toMatch(fragment)
    }
    expect(proposal).toMatch(/a proposal/)
    expect(proposal).toContain('KEEP_SHARING_NEW_MARKS')
  })
})
