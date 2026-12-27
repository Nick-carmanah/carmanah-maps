// @vitest-environment jsdom
/**
 * "Share with crew" on the page: when the crew app's script is loaded (and
 * when it never is), what a saved track's sheet says, the Crew layer's rows,
 * and the count on ‹ Home. Against the stand-in (dev/crew-share-standin.ts).
 * docs/crew-app-handoff.md §16.
 */
import 'fake-indexeddb/auto'
import type { Position } from 'geojson'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createCrewStandin, type StandinOptions } from '../dev/crew-share-standin'
import { CREW_CALL_MS, CREW_LOAD_MS, CREW_SCRIPT, wrapBridge } from '../src/lib/crew/bridge'
import { CrewSession, FULL_WAY_OUT, LIST_EVERY_MS } from '../src/lib/crew/session'
import { memoryShareStore } from '../src/lib/crew/shares'
import type { UserFeature } from '../src/lib/features'
import { memoryStorage } from './helpers/mock-capacitor'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-08-02T18:00:00Z')
let storage = memoryStorage()

beforeEach(() => {
  storage = memoryStorage()
  vi.stubGlobal('localStorage', storage)
  for (const s of document.querySelectorAll('script')) s.remove()
  delete (window as unknown as Record<string, unknown>).carmanahCrew
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

/** A fresh page: the modules again, as the owner is read once per page. */
async function page(handOff: Record<string, unknown> | null) {
  vi.resetModules()
  vi.stubGlobal('localStorage', storage)
  if (handOff) storage.setItem('carmanah.mapsContext.v1', JSON.stringify(handOff))
  else storage.removeItem('carmanah.mapsContext.v1')
  return await import('../src/lib/crew/bridge')
}

describe('when the page loads /crew-share.js, and when it never does', () => {
  const embedded = { embedded: true, dev: false }

  it('only in the crew app’s build, for someone signed in, when the hand-off says "crewShare": 1', async () => {
    const yes = { ownerId: 'u1', crewShare: 1 }
    expect((await page(yes)).crewShareWanted(embedded)).toBe(true)
    // The website (the public test site): never, whatever is in localStorage.
    expect((await page(yes)).crewShareWanted({ embedded: false, dev: false })).toBe(false)
    // A guest, an older crew app that doesn't say so, or anything but the number 1.
    for (const handOff of [null, { crewShare: 1 }, { ownerId: 'guest', crewShare: 1 }, { ownerId: 'u1' }, { ownerId: 'u1', crewShare: 2 }, { ownerId: 'u1', crewShare: true }, { ownerId: 'u1', crewShare: '1' }, { ownerId: '../x', crewShare: 1 }]) {
      expect((await page(handOff)).crewShareWanted(embedded), JSON.stringify(handOff)).toBe(false)
    }
  })

  it('adds one plain script, /crew-share.js, after the page has started, never a blocking tag', async () => {
    vi.useFakeTimers()
    const { loadCrewScript } = await page({ ownerId: 'u1', crewShare: 1 })
    const loading = loadCrewScript()
    const scripts = [...document.querySelectorAll('script')]
    expect(scripts).toHaveLength(1)
    expect(scripts[0].getAttribute('src')).toBe(CREW_SCRIPT)
    expect(CREW_SCRIPT).toBe('/crew-share.js')
    expect(scripts[0].async).toBe(true)
    // It defines the bridge, and loads.
    ;(window as unknown as Record<string, unknown>).carmanahCrew = createCrewStandin({ target: window }).bridge
    scripts[0].dispatchEvent(new Event('load'))
    expect(await loading).not.toBeNull()
  })

  it('missing, failed, defining nothing usable, or too slow: no sharing for the life of the page', async () => {
    vi.useFakeTimers()
    const { loadCrewScript } = await page({ ownerId: 'u1', crewShare: 1 })

    const failed = loadCrewScript()
    document.querySelector('script')!.dispatchEvent(new Event('error'))
    expect(await failed).toBeNull()

    for (const defined of [undefined, { version: 2 }, 'carmanahCrew', { version: 1, status: () => {} }]) {
      for (const s of document.querySelectorAll('script')) s.remove()
      ;(window as unknown as Record<string, unknown>).carmanahCrew = defined
      const loading = loadCrewScript()
      document.querySelector('script')!.dispatchEvent(new Event('load'))
      expect(await loading).toBeNull()
    }

    for (const s of document.querySelectorAll('script')) s.remove()
    let out: unknown = 'waiting'
    void loadCrewScript().then((b) => (out = b))
    await vi.advanceTimersByTimeAsync(CREW_LOAD_MS - 1)
    expect(out).toBe('waiting')
    await vi.advanceTimersByTimeAsync(1)
    expect(out).toBeNull()
    // Arriving late changes nothing.
    ;(window as unknown as Record<string, unknown>).carmanahCrew = createCrewStandin({ target: window }).bridge
    document.querySelector('script')!.dispatchEvent(new Event('load'))
    await vi.advanceTimersByTimeAsync(0)
    expect(out).toBeNull()
  })

  it('no hand-off, a guest, or no "crewShare": the page never even asks for the script', async () => {
    for (const handOff of [null, { ownerId: 'guest', crewShare: 1 }, { ownerId: 'u1' }]) {
      const { crewBridge } = await page(handOff)
      expect(await crewBridge()).toBeNull()
      expect(document.querySelectorAll('script')).toHaveLength(0)
    }
  })

  it('loads it once per page, and keeps it', async () => {
    vi.useFakeTimers()
    const { crewBridge } = await page({ ownerId: 'u1', crewShare: 1 })
    const a = crewBridge()
    const b = crewBridge()
    expect(a).toBe(b)
    expect(document.querySelectorAll('script')).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------

let root: Root
let host: HTMLElement
const render = async (el: ReturnType<typeof createElement>) => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await act(async () => root.render(el))
}
const unmount = async () => {
  await act(async () => root.unmount())
  host.remove()
}
const click = (el: Element | null | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const buttonNamed = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)
const flush = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)))

const track = (): UserFeature => {
  const coordinates: Position[] = Array.from({ length: 200 }, (_, i) => [-120.62 + i * 2e-5, 50.41 + Math.sin(i / 7) * 3e-5])
  return { id: 'trk-1', kind: 'line', name: 'Made-up', notes: '', color: '#38bdf8', coordinates, times: coordinates.map((_, i) => T0 - 600_000 + i * 3000), layerId: 'l', createdAt: T0, updatedAt: T0 }
}

async function session(options: StandinOptions = {}) {
  const target = new EventTarget()
  const standin = createCrewStandin({ target, ...options })
  const s = new CrewSession(wrapBridge(standin.bridge, target)!, { store: memoryShareStore(), layerOn: true, newId: () => crypto.randomUUID() })
  await s.start()
  return { s, standin }
}

describe('a saved track’s sheet', () => {
  beforeEach(() => vi.useFakeTimers({ now: T0 }))

  async function sheet(options: StandinOptions = {}) {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const { s, standin } = await session(options)
    const f = track()
    const draw = () => root.render(createElement(CrewShareSection, { feature: f, view: s.view(f), session: s, status: s.state.status }))
    await render(createElement('div'))
    await act(async () => draw())
    s.subscribe(() => draw())
    await flush()
    return { s, standin, f }
  }

  it('offers Share with crew; the next sheet says who will see it and what is sent, before anything is', async () => {
    const { standin } = await sheet()
    expect(host.textContent).toContain('Only what you choose to share')
    await click(buttonNamed('Share with crew'))
    await flush()
    const dialog = host.querySelector('[role=dialog]')!
    expect(dialog.textContent).toContain('Who will see it: everyone on K00000 (stand-in).')
    expect(dialog.textContent).toContain('What is sent: the line, its start and end time and its length. Not its name, notes or photos.')
    expect(dialog.textContent).toMatch(/until you next open Home/)
    expect(standin.calls).not.toContain('share')
    await click([...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Share with crew'))
    await flush()
    expect(standin.calls).toContain('share')
    expect(host.querySelector('[role=dialog]')).toBeNull()
    expect(host.querySelector('.crew-state-word')?.textContent).toBe('Shared')
    expect(buttonNamed('Stop sharing')).toBeTruthy()
    await unmount()
  })

  it('with no signal it says "Waiting for signal", plainly, and nothing looks broken', async () => {
    await sheet({ mode: 'no-signal' })
    await click(buttonNamed('Share with crew'))
    await flush()
    await click([...host.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Share with crew'))
    await flush()
    expect(host.querySelector('.crew-state-word')?.textContent).toBe('Waiting for signal')
    expect(host.textContent).toMatch(/sends it when it has signal/)
    expect(host.querySelector('.crew-message.error')).toBeNull()
    await unmount()
  })

  it('a track the crew app would refuse (times before 2020) says why, and offers no button', async () => {
    const { CrewShareSection } = await import('../src/components/CrewShare')
    const { s, standin } = await session()
    const f = track()
    const old = { ...f, times: f.times!.map((t) => t - 8 * 365 * 24 * 3600_000) }
    await render(createElement(CrewShareSection, { feature: old, view: s.view(old), session: s, status: s.state.status }))
    expect(buttonNamed('Share with crew')).toBeUndefined()
    expect(host.querySelector('.crew-cannot')?.textContent).toMatch(/This track can’t be shared: its times start on .*2018/)
    expect(standin.calls).not.toContain('share')
    await unmount()
  })

  it('Stop sharing takes two taps', async () => {
    const { standin } = await sheet()
    await click(buttonNamed('Share with crew'))
    await flush()
    await click([...host.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Share with crew'))
    await flush()
    await click(buttonNamed('Stop sharing'))
    expect(standin.calls).not.toContain('remove')
    await click(buttonNamed('Tap again to stop sharing'))
    await flush()
    expect(standin.calls).toContain('remove')
    expect(buttonNamed('Share with crew')).toBeTruthy()
    await unmount()
  })

  it('not on a crew: the confirm sheet gives the app’s reason and has no Share button', async () => {
    await sheet({ mode: 'not-on-a-crew' })
    await click(buttonNamed('Share with crew'))
    await flush()
    const dialog = host.querySelector('[role=dialog]')!
    expect(dialog.textContent).toContain('You aren’t on a deployment right now (stand-in).')
    expect([...dialog.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Cancel'])
    await unmount()
  })

  it('the app not answering: said after 10 s, with Try again; nothing hangs', async () => {
    await sheet({ mode: 'never-answers' })
    await click(buttonNamed('Share with crew'))
    await act(async () => void (await vi.advanceTimersByTimeAsync(CREW_CALL_MS)))
    const dialog = host.querySelector('[role=dialog]')!
    expect(dialog.textContent).toContain('isn’t answering right now')
    expect([...dialog.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Try again', 'Cancel'])
    await unmount()
  })

  it('the app’s words are shown as text, never as markup', async () => {
    const { standin } = await sheet()
    standin.state.mode = 'refuse'
    const bridge = standin.bridge as unknown as Record<string, unknown>
    bridge.share = () => Promise.reject({ code: 'full', message: '<img src=x onerror="window.hurt=1"> Full <b>now</b>' })
    await click(buttonNamed('Share with crew'))
    await flush()
    await click([...host.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Share with crew'))
    await flush()
    const msg = host.querySelector('.crew-message.error')!
    // "full" also says how to make room (the crew app's limit of shares per person).
    expect(msg.textContent).toBe(`<img src=x onerror="window.hurt=1"> Full <b>now</b> ${FULL_WAY_OUT}`)
    expect(host.querySelector('img, b')).toBeNull()
    expect((window as unknown as Record<string, unknown>).hurt).toBeUndefined()
    await unmount()
  })
})

describe('the Crew layer under Layers', () => {
  beforeEach(() => vi.useFakeTimers({ now: T0 }))

  it('names each track "<who>’s track, <time>", always says how old the list is, and the app’s note beside it', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const reached = new Date(T0 - 3 * 3600_000).toISOString()
    const { s } = await session({ mode: 'no-signal', reachedAt: reached })
    await render(createElement(CrewLayerSection, { session: s, onOpenTrack: () => {} }))
    await act(async () => void (await vi.advanceTimersByTimeAsync(LIST_EVERY_MS)))
    const asOf = host.querySelector('.crew-asof')!.textContent!
    expect(asOf).toMatch(/copy on this phone, as of .* \(3 h ago\)/)
    expect(asOf).toMatch(/open Home with signal/)
    const rows = [...host.querySelectorAll('.crew-track-row')].map((r) => r.textContent)
    expect(rows).toHaveLength(3)
    for (const row of rows) expect(row).toMatch(/^Crew-mate [ABC] \(stand-in\)’s track, /)
    // Each row has the person's line, colour and pattern: never colour alone (the name is beside it).
    expect(host.querySelectorAll('.crew-track-row svg.crew-swatch')).toHaveLength(3)
    await unmount()
  })

  it('hostile names are text, short and clean', async () => {
    const { CrewLayerSection } = await import('../src/components/CrewShare')
    const { s } = await session({ mode: 'hostile' })
    await render(createElement(CrewLayerSection, { session: s, onOpenTrack: () => {} }))
    await act(async () => void (await vi.advanceTimersByTimeAsync(LIST_EVERY_MS * 2)))
    expect(host.querySelector('img')).toBeNull()
    for (const row of host.querySelectorAll('.crew-track-row .name')) {
      expect(row.textContent!.length).toBeLessThan(48 + 40)
      expect(row.textContent).not.toMatch(/[\u0000-\u001f\u202a-\u202e]/)
    }
    await unmount()
  })
})

describe('‹ Home', () => {
  it('has no count when nothing waits, and a small one with words for a screen reader when something does', async () => {
    const { HomeLink } = await import('../src/components/HomeLink')
    await render(createElement(HomeLink, { waiting: 0 }))
    const link = host.querySelector('a')!
    expect(link.getAttribute('href')).toBe('/')
    expect(link.querySelector('.home-count')).toBeNull()
    expect(link.getAttribute('aria-label')).toBe('Back to the crew app')
    await act(async () => root.render(createElement(HomeLink, { waiting: 2 })))
    expect(link.querySelector('.home-count')!.textContent).toBe('2')
    expect(link.getAttribute('aria-label')).toBe('Back to the crew app. 2 things saved there not sent yet.')
    await act(async () => root.render(createElement(HomeLink, { waiting: 1 })))
    expect(link.getAttribute('aria-label')).toMatch(/1 thing saved/)
    await act(async () => root.render(createElement(HomeLink, { waiting: 250 })))
    expect(link.querySelector('.home-count')!.textContent).toBe('99+')
    await unmount()
  })
})

describe('no bridge: no button, no layer, no count', () => {
  it('useCrew stays off without the hand-off, for a guest, and when the script never comes', async () => {
    vi.useFakeTimers()
    for (const handOff of [null, { ownerId: 'guest', crewShare: 1 }, { ownerId: 'u1' }, { ownerId: 'u1', crewShare: 1 }]) {
      vi.resetModules()
      vi.stubGlobal('localStorage', storage)
      if (handOff) storage.setItem('carmanah.mapsContext.v1', JSON.stringify(handOff))
      else storage.removeItem('carmanah.mapsContext.v1')
      const { useCrew } = await import('../src/hooks/useCrew')
      let seen: { on: boolean; appWaiting: number } | null = null
      const Probe = () => {
        const crew = useCrew(null)
        seen = { on: crew.on, appWaiting: crew.appWaiting }
        return null
      }
      await render(createElement(Probe))
      await act(async () => void (await vi.advanceTimersByTimeAsync(CREW_LOAD_MS + 1)))
      expect(seen).toEqual({ on: false, appWaiting: 0 })
      await unmount()
      for (const s of document.querySelectorAll('script')) s.remove()
    }
  })
})
