// @vitest-environment jsdom
/**
 * Sharing by kind on the screen (docs/crew-app-handoff.md §16.9): the one
 * share screen, the plain words before a kind is kept shared, a mark's Crew
 * part, a crew-mate's mark (taking a danger tree off for the crew), and the
 * Crew layer's switch per kind. What the rules do is in
 * crew-share-kinds.test.ts.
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
import { NO_NAME_LABEL, wrapBridge } from '../src/lib/crew/bridge'
import { memoryKindStore } from '../src/lib/crew/kinds'
import { CrewSession, LIST_EVERY_MS, type CrewSessionOptions, type DrawnMark } from '../src/lib/crew/session'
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
  notes: 'Widowmaker over the trail',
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
  it('lists only the kinds the person has, with counts; says what a mark sends: its name and notes stay on this phone', async () => {
    await kindsSheet([track('t1'), track('t2', -120.6), pin('h1'), pin('h2'), pin('d1', 'danger-tree'), pin('p1', ''), { ...track('drawn'), times: undefined }])
    const rows = [...host.querySelectorAll('[data-crew-kind]')].map((r) => r.querySelector('.crew-kind-name')!.textContent)
    expect(rows).toEqual(['Tracks · 2', 'Hotspot · 2', 'Danger tree · 1'])
    expect(text()).toContain('Who will see it: everyone on K00000 (stand-in).')
    expect(text()).toContain('Tracks are never shared by themselves, and where you are now never is.')
    expect(text()).toContain('What the crew gets of a mark: its type, where it is and when it was made. Its name and notes stay on this phone, and so do its photos.')
    expect(text()).toContain('1 plain pin isn’t listed')
    expect(text()).toContain('Drawn lines and areas can’t be shared yet.')
    expect(text()).not.toMatch(/Pump site|Structure/)
  })

  it('a crew app that takes tracks only: tracks listed, and it says the marks can’t be shared from here', async () => {
    await kindsSheet([track('t1'), pin('h1')], { tracksOnly: true })
    expect([...host.querySelectorAll('[data-crew-kind]')].map((r) => r.getAttribute('data-crew-kind'))).toEqual(['track'])
    expect(text()).toContain('The crew app on this phone shares tracks only')
  })

  it('before a kind is kept shared, the plain words: on this deployment, new ones too, nothing typed, where you stand; nothing sent until the button', async () => {
    const { mine } = await kindsSheet([pin('h1'), pin('h2')])
    await click(button('Keep Hotspot marks shared…'))
    await flush()
    const confirm = dialog()[1]
    expect(confirm.textContent).toContain('Keep your Hotspot marks shared?')
    expect(confirm.textContent).toContain(
      'This shares the 2 Hotspot marks on your map now, and each new Hotspot mark you make here, on this deployment, until you switch it off. It ends by itself when your deployment changes.',
    )
    expect(confirm.textContent).toContain('Its name and notes stay on this phone')
    expect(confirm.textContent).toContain('A new name or note stays on this phone.')
    expect(confirm.textContent).toContain('Deleting it here stops sharing it.')
    expect(confirm.textContent).toContain('A mark made where you stand shows the crew where you were when you made it.')
    expect(confirm.textContent).toContain('With no signal they wait in the crew app')
    expect(mine()).toHaveLength(0)
    await click(button('Keep Hotspot marks shared', confirm))
    await flush()
    expect(mine()).toHaveLength(2)
    // The row says it once: how many, and that new ones go (not said again below it).
    expect(text()).toContain('2 shared. Sharing new Hotspot marks as you make them, on this deployment.')
    expect(text().split('as you make them').length - 1).toBe(1)
  })

  it('danger trees: the words say they stay with the crew, and that a mark isn’t an assessment', async () => {
    await kindsSheet([pin('d1', 'danger-tree')])
    await click(button('Keep Danger tree marks shared…'))
    await flush()
    const confirm = dialog()[1]
    expect(confirm.textContent).toContain(
      'Once the crew app has them, Danger tree marks aren’t taken off when you delete yours here or leave the crew, nor when your account is deleted: then they’re shown without your name. Anyone on the crew can mark one safe; only its maker takes one off.',
    )
    expect(confirm.textContent).toContain('It isn’t a danger tree assessment: use the crew app’s assessment form for that.')
    expect(confirm.textContent).not.toContain('Deleting it here stops sharing it.')
  })

  it('stopping danger trees stops new ones only, and says the shared ones stay', async () => {
    const { crew, mine } = await kindsSheet([pin('d1', 'danger-tree')])
    await act(async () => void (await crew.shareKind('m:danger-tree')))
    await flush()
    expect(text()).toContain('Once the crew app has them, Danger tree marks aren’t taken off when you delete yours here')
    const stop = () => host.querySelector('[aria-label="Stop sharing your Danger tree marks"], [aria-label="Tap again to stop sharing your Danger tree marks"]') as HTMLElement
    expect(stop().textContent).toBe('Stop sharing new ones')
    await click(stop())
    await click(stop())
    await flush()
    expect(mine()).toHaveLength(1)
    expect(text()).toContain(
      'New Danger tree marks won’t be shared. The 1 shared stay with the crew, even after your account is deleted, then without your name: anyone on it can mark one safe',
    )
  })

  it('a kind kept on another deployment reads as ended', async () => {
    const kinds = memoryKindStore({ kept: { 'm:hotspot': { crewKey: 'another-deployment', since: T0 - 1000, except: [] } } })
    await kindsSheet([pin('h1')], {}, { kindStore: kinds })
    expect(text()).toContain('Kept shared on another deployment, so that ended: new ones aren’t shared now.')
    expect(button('Keep Hotspot marks shared…')).toBeTruthy()
  })

  it('with the rule off, the same screen offers what exists now, and says new ones aren’t shared by themselves', async () => {
    const { mine } = await kindsSheet([pin('h1'), pin('h2')], {}, { keepSharingNew: false })
    await click(button('Share 2 Hotspot marks…'))
    await flush()
    expect(dialog()[1].textContent).toContain('This shares the 2 Hotspot marks on your map now. New ones aren’t shared by themselves.')
    await click(button('Share Hotspot marks', dialog()[1]))
    await flush()
    expect(mine()).toHaveLength(2)
    expect(text()).toContain('2 shared. New Hotspot marks aren’t shared by themselves.')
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

  it('before the first share it says the name and notes stay on this phone; the confirm says so too, and where you stand', async () => {
    const { mine } = await part(pin('h1'))
    expect(text()).toContain('Its name and notes stay on this phone')
    await click(button('Share with crew'))
    await flush()
    const confirm = host.querySelector('[role=dialog]')!
    expect(confirm.textContent).toContain('Share this mark with the crew?')
    expect(confirm.textContent).toContain('What the crew gets of a mark: its type, where it is and when it was made. Its name and notes stay on this phone')
    expect(confirm.textContent).toContain('A mark made where you stand shows the crew where you were when you made it.')
    await click(button('Share with crew', confirm))
    await flush()
    expect(mine()).toHaveLength(1)
    expect(JSON.stringify(mine())).not.toContain('Widowmaker')
    expect(text()).toContain('The crew gets its type, place and time; its name and notes stay on this phone.')
    expect(text()).toContain('Deleting it stops sharing it with the crew too.')
  })

  it('a shared danger tree: it stays with the crew, anyone can mark it safe, the maker’s button takes it off for everyone, and it isn’t an assessment', async () => {
    const { crew } = await part(pin('d1', 'danger-tree'))
    await act(async () => void (await crew.share(pin('d1', 'danger-tree'))))
    await flush()
    expect(text()).toContain('aren’t taken off when you delete yours here or leave the crew, nor when your account is deleted: then they’re shown without your name. Anyone on the crew can mark one safe')
    expect(text()).toContain('It isn’t a danger tree assessment')
    expect(text()).not.toContain('Deleting it stops sharing it with the crew too.')
    expect(button('Take it off for the crew')).toBeTruthy()
  })

  it('its kind kept shared and its sheet open: "Shared when you close this", and Don’t share this one', async () => {
    const { crew, mine } = await part(pin('h1'), {}, ['h1'])
    await act(async () => void (await crew.shareKind('m:hotspot')))
    await flush()
    expect(mine()).toHaveLength(0)
    expect(text()).toContain('Shared when you close this')
    expect(text()).toContain('Your Hotspot marks are kept shared on this deployment, so this one goes to the crew when you close this sheet.')
    await click(button('Don’t share this one'))
    await flush()
    crew.setFeatures([pin('h1')], [])
    await flush()
    expect(mine()).toHaveLength(0)
  })

  it('someone on the crew marked it safe: its Crew part says what the crew sees, by whom and when, never "assessed"', async () => {
    const f = pin('d1', 'danger-tree')
    const { crew, standin } = await part(f)
    await act(async () => void (await crew.share(f)))
    const id = standin.state.items.find((i) => i.by.key === standin.state.me.key)!.id
    standin.crewMateMarks(id, 'safe', 'Crew-mate B (stand-in)')
    await act(async () => void (await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)))
    await flush()
    // What the crew sees, from the crew's list only, with the list's time.
    expect(text()).toMatch(/The crew’s list \(as of [^)]+\) has it as a safe tree\./)
    expect(text()).toContain('Marked safe by Crew-mate B (stand-in)')
    expect(text()).toContain('Marked safe on the map isn’t a danger tree assessment.')
    expect(text()).not.toMatch(/assessed/i)
    expect(button('Mark it a danger tree again…')).toBeTruthy()
  })

  it('opens the one share screen from here: one link, never a button per kind', async () => {
    await part(pin('h1'))
    expect(buttons().filter((b) => /Share more with crew/.test(b.textContent ?? ''))).toHaveLength(1)
    expect(buttons().filter((b) => /Hotspot marks/.test(b.textContent ?? ''))).toHaveLength(0)
  })
})

describe('a crew-mate’s mark and the Crew layer', () => {
  const drawnOf = (symbol: string, canChange: boolean, by: DrawnMark['item']['by'] = { label: 'Crew-mate A (made up)', key: 'a', me: false }): DrawnMark => ({
    item: {
      id: 'standin-mark-2',
      kind: 'mark',
      symbol,
      ...(symbol === 'danger-tree' ? { canChange, condition: { state: 'danger' as const, madeAt: null, storedAt: null } } : {}),
      by,
      sharedAt: T0 - 60_000,
      madeAt: T0 - 60_000,
      state: 'sent',
    },
    mark: { position: [-120.5, 50.5], type: symbol, markedAt: T0 - 120_000 },
    style: { color: '#ffd400', pattern: 0 },
    shownAs: symbol,
  })

  const drawOfNoChange = () => drawnOf('danger-tree', false)

  it('a crew hotspot’s sheet: its type, who and when; nothing typed; nothing to change', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const { crew } = await session([], { withMarks: true })
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn: drawnOf('hotspot', false), session: crew, onClose: () => {} })))
    expect(host.querySelector('h2')!.textContent).toBe('Crew-mate A (made up)’s Hotspot')
    expect(text()).toMatch(/Marked .*, shared /)
    expect(text()).toContain('Only its type, place and time are shared: what its maker wrote stays on their phone.')
    expect(buttons().map((b) => b.textContent)).toEqual(['Close'])
    expect(text()).toContain('Read-only: it stays theirs.')
  })

  it('a crew danger tree: marked safe for everyone, asked once, said only as far as it is known; who and when afterwards', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const { crew, standin } = await session([], { withMarks: true })
    await act(async () => void (await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)))
    const drawn = () => crew.state.drawnMarks.find((d) => d.mark.type === 'danger-tree')!
    const draw = () => root.render(createElement(CrewMarkSheet, { drawn: drawn(), session: crew, onClose: () => {} }))
    await act(async () => draw())
    expect(text()).toContain('Danger tree')
    expect(text()).toContain('It isn’t a danger tree assessment')
    // A list was just asked for: the next one is a minute away, as on a phone.
    crew.askList()
    await flush()
    await click(button('Mark it safe for the crew…'))
    expect(text()).toContain('Mark this danger tree safe for everyone on the crew? Every crew-mate’s map will show it as a safe tree, marked safe by you, with the time.')
    expect(standin.state.changes).toEqual({})
    await click(button('Mark safe for everyone'))
    await flush()
    expect(text()).toContain('Marked safe for the crew. Maps show it as a safe tree once the crew’s list comes in.')
    // Until the list says so: still a danger tree here, and nothing more to tap (no second change).
    await act(async () => draw())
    expect(button('Mark it safe for the crew…')).toBeUndefined()
    expect(host.querySelector('h2')!.textContent).not.toContain('marked safe')
    await act(async () => void (await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)))
    await act(async () => draw())
    expect(text()).not.toContain('once the crew’s list comes in')
    expect(host.querySelector('h2')!.textContent).toBe('Crew-mate A (stand-in)’s Danger tree, marked safe')
    expect(text()).toContain('Marked safe by You (stand-in)')
    expect(text()).toContain('Marked safe on the map isn’t a danger tree assessment.')
    expect(button('Mark it a danger tree again…')).toBeTruthy()
  })

  it('with no signal: the tree still reads as a danger tree, and the sheet says the change is waiting to go', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const { crew, standin } = await session([], { withMarks: true })
    await act(async () => void (await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)))
    const drawn = crew.state.drawnMarks.find((d) => d.mark.type === 'danger-tree')!
    standin.setMode('no-signal')
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn, session: crew, onClose: () => {} })))
    await click(button('Mark it safe for the crew…'))
    await click(button('Mark safe for everyone'))
    await flush()
    expect(text()).toContain('Waiting for signal. Until it goes, it is a danger tree to everyone, here too.')
    expect(host.querySelector('h2')!.textContent).not.toContain('marked safe')
  })

  it('not offered where the crew app says this person may not change it', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    const { crew } = await session([], { withMarks: true })
    await act(async () => root.render(createElement(CrewMarkSheet, { drawn: drawOfNoChange(), session: crew, onClose: () => {} })))
    expect(button('Mark it safe for the crew…')).toBeUndefined()
    expect(text()).toContain('Read-only: it stays theirs.')
  })

  it('a mark that came with no name: titled “no name given”, never empty, "undefined" or "no longer on the crew"', async () => {
    const { CrewMarkSheet } = await import('../src/components/CrewKinds')
    await act(async () =>
      root.render(
        createElement(CrewMarkSheet, { drawn: drawnOf('danger-tree', true, { label: NO_NAME_LABEL, key: '~left', me: false, left: true, noName: true }), onClose: () => {} }),
      ),
    )
    expect(host.querySelector('h2')!.textContent).toBe('Danger tree, shared by a crew-mate (no name given)')
    expect(text()).not.toMatch(/no longer on the crew/)
    expect(text()).not.toMatch(/undefined/)
  })

  it('a switch per kind of crew mark there is, on your map only; a kept kind is said while it is on', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const { crew } = await session([pin('h1')], { withMarks: true })
    await act(async () => void (await crew.shareKind('m:hotspot')))
    await act(async () => root.render(createElement(CrewLayerSection, { session: crew, onOpenTrack: () => {} })))
    await act(async () => void (await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)))
    const switches = [...host.querySelectorAll('input[type=checkbox]')].map((c) => c.getAttribute('aria-label'))
    expect(switches).toEqual(['Crew tracks on the map', 'Crew-mates’ Danger tree marks on your map', 'Crew-mates’ Hotspot marks on your map'])
    // A safe tree gets its own switch once there is one, so safe trees can be hidden and danger trees kept.
    expect(text()).toContain('Sharing new Hotspot marks as you make them, on this deployment.')
    expect(text()).not.toContain('Crew: Pump site')
    const hotspots = host.querySelector('input[aria-label="Crew-mates’ Hotspot marks on your map"]') as HTMLInputElement
    await click(hotspots)
    await flush()
    expect(crew.state.marksOff.has('hotspot')).toBe(true)
    expect(text()).toContain('hidden on your map only')
    expect(crew.state.drawnMarks.map((d) => d.mark.type)).toEqual(['danger-tree'])
    expect(crew.state.layerOn).toBe(true)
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
