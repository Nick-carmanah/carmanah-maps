// @vitest-environment jsdom
/** Mark, wired: one tap saves, the sheet asks, Done and Back keep the pin, Undo takes it and its photos back. */
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { act, createElement, Fragment, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useBackLayer } from '../src/hooks/useBackLayer'
import { useMark } from '../src/hooks/useMark'
import { MARK_MAX_AGE_MS, MARK_SETTLE_MS, MARK_STILL_MS, MARK_TYPE_KEYS, markTypes } from '../src/lib/mark'
import { MAP_SCREEN_LAYER, MEASURE_LAYER } from '../src/lib/toolbar'
import type { UserFeature } from '../src/lib/features'
import { newLayer, type Layer } from '../src/lib/layers'
import { lastFix, noteFix, positionDenied, subscribeFix } from '../src/lib/position'
import { deleteFeature, deletePhotosForFeature, listFeatures, listPhotos, saveFeature } from '../src/lib/store'
import type { LocateState } from '../src/map/locate'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

/** In 3D, zoomed in close: nothing of the ground drawn under the crosshair (src/map/ground-under-crosshair.ts). */
const crosshairState = vi.hoisted(() => ({ tooClose: false }))
vi.mock('../src/map/ground-under-crosshair', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/map/ground-under-crosshair')>()
  return { ...real, crosshairGround: (map: Parameters<typeof real.crosshairGround>[0]) => (crosshairState.tooClose ? null : real.crosshairGround(map)) }
})

const CENTRE = { lng: -123.5, lat: 48.5 }
/** Where the map is looking: the crosshair. A test moves it as a finger would. */
let centre = { ...CENTRE }
/** Everything that moves a map. Mark must call none of them; if it did, the crosshair would leave the pin. */
const nudge = () => void (centre = { lng: centre.lng + 0.002, lat: centre.lat - 0.002 })
const moves = {
  easeTo: vi.fn(nudge),
  panBy: vi.fn(nudge),
  panTo: vi.fn(nudge),
  flyTo: vi.fn(nudge),
  jumpTo: vi.fn(nudge),
  setCenter: vi.fn(nudge),
  fitBounds: vi.fn(nudge),
  setPadding: vi.fn(nudge),
}
const fakeMap = {
  getCenter: () => centre,
  getContainer: () => document.body,
  // The middle of a 360 × 520 map: where a pin marked at the crosshair is drawn.
  project: () => ({ x: 180, y: 260 }),
  ...moves,
}
const mapMoved = () => Object.values(moves).reduce((n, fn) => n + fn.mock.calls.length, 0)

const onEdit = vi.fn()
const onLocate = vi.fn()
const beforeMark = vi.fn()
const notify = vi.fn()
const otherClosed = vi.fn()
let api: ReturnType<typeof useMark>
let state: { features: UserFeature[]; layers: Layer[] }
/** What the rest of the app does to the data while the sheet is open. */
let app: {
  setFeatures: (next: (prev: UserFeature[]) => UserFeature[]) => void
  ensureLayer: (name: string) => string
  failSave: Error | null
  /** A save that is written but has not reached the app's list yet waits for this. */
  holdSave: Promise<void> | null
}
/** How often the component that uses the hook (App) was drawn. */
let renders = 0

/** Something else that opens over the map and takes Android's Back: a sheet, the scanner. */
function Other({ kind }: { kind?: string }) {
  useBackLayer(true, otherClosed, kind)
  return null
}

/** As App wires it: features and layers in state and in storage. */
function Harness({ locate, startLayers, others }: { locate: LocateState; startLayers: Layer[]; others: (string | undefined)[] }) {
  renders++
  const [features, setFeatures] = useState<UserFeature[]>([])
  const [layers, setLayers] = useState<Layer[]>(startLayers)
  const layersRef = useRef(layers)
  const put = (next: Layer[]) => {
    layersRef.current = next
    setLayers(next)
  }
  const ensureLayer = (name: string) => {
    const found = layersRef.current.find((l) => l.name === name && !l.parentId)
    if (found) return found.id
    const made = newLayer(name)
    put([...layersRef.current, made])
    return made.id
  }
  state = { features, layers }
  app = { setFeatures, ensureLayer, failSave: app?.failSave ?? null, holdSave: app?.holdSave ?? null }
  api = useMark({
    map: fakeMap as never,
    locate,
    features,
    getLayers: () => layersRef.current,
    ensureLayer,
    addFeature: async (f) => {
      if (app.failSave) throw app.failSave
      await saveFeature(f)
      if (app.holdSave) await app.holdSave
      setFeatures((prev) => [...prev, f])
    },
    changeFeature: (f) => {
      void saveFeature(f)
      setFeatures((prev) => prev.map((x) => (x.id === f.id ? f : x)))
    },
    removeFeature: async (id) => {
      await deleteFeature(id)
      await deletePhotosForFeature(id)
      setFeatures((prev) => prev.filter((f) => f.id !== id))
    },
    removeLayers: (ids) => put(layersRef.current.filter((l) => !ids.includes(l.id))),
    showLayer: (id) => put(layersRef.current.map((l) => (l.id === id ? { ...l, visible: true } : l))),
    onEdit,
    onLocate,
    beforeMark,
    notify,
  })
  return createElement(Fragment, null, api.view, ...others.map((kind, i) => createElement(Other, { key: i, kind })))
}

let root: Root
let host: HTMLElement
const show = (locate: LocateState = 'off', startLayers: Layer[] = [], others: (string | undefined)[] = []) =>
  act(() => root.render(createElement(Harness, { locate, startLayers, others })))
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))
// The clock the app reads, which a test can move on: for a moment after a
// mark the sheet's buttons do nothing (MARK_SETTLE_MS, a double tap's tail).
const realNow = Date.now.bind(Date)
let skew = 0
/** Tap Mark and nothing else: the sheet has only just opened. */
const markOnly = async () => {
  await act(async () => void api.mark())
  await settle()
}
/** Tap Mark, and let the moment pass in which taps on the sheet are held back. */
const mark = async () => {
  await markOnly()
  skew += MARK_SETTLE_MS
}
const click = async (sel: string) => {
  await act(async () => void document.querySelector(sel)!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  await settle()
  // Undo and Done put the sheet away under the finger: for a moment after,
  // a tap on the bar is held back too. Let it pass, as a person would.
  if (/data-act=(undo|done)/.test(sel)) skew += MARK_SETTLE_MS
}
const text = (sel: string) => document.querySelector(sel)?.textContent ?? null
const sheet = () => document.querySelector('.mark-sheet')
const back = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 10))
    const moved = new Promise((r) => window.addEventListener('popstate', r, { once: true }))
    history.back()
    await moved
  })
const addPhotos = async (n: number) => {
  const input = document.querySelector<HTMLInputElement>('.mark-sheet input[type=file]')!
  const files = Array.from({ length: n }, (_, i) => new File([new Uint8Array([1, 2, 3])], `p${i}.jpg`, { type: 'image/jpeg' }))
  Object.defineProperty(input, 'files', { configurable: true, value: files })
  await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
  await settle()
}
/** A position reaches the app now (from the map's Locate), stamped `stampedAgoMs` ago by the GPS. */
const fixArrives = (lng = -123.4, lat = 48.4, stampedAgoMs = 0, accuracy = 6) =>
  noteFix({ lng, lat, accuracy, altitude: 300, altitudeAccuracy: 5, speed: null, heading: null, time: Date.now() - stampedAgoMs })
/** The form, or anything else in the app, changes a pin. */
const changeElsewhere = (id: string, change: (f: UserFeature) => UserFeature) =>
  act(async () => app.setFeatures((prev) => prev.map((f) => (f.id === id ? change(f) : f))))

const geo = { watchPosition: vi.fn(), getCurrentPosition: vi.fn(), clearWatch: vi.fn() }

beforeEach(async () => {
  vi.clearAllMocks()
  skew = 0
  renders = 0
  centre = { ...CENTRE }
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + skew)
  localStorage.clear()
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')))
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: geo })
  URL.createObjectURL = () => 'blob:test'
  URL.revokeObjectURL = () => {}
  for (const f of await listFeatures()) {
    await deleteFeature(f.id)
    await deletePhotosForFeature(f.id)
  }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  if (app) app.failSave = null
  if (app) app.holdSave = null
  await act(async () => root.unmount())
  await new Promise((r) => setTimeout(r, 50))
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('a double tap on Mark', () => {
  // A clock that only the test moves, so "a moment" is exact.
  let clock = 0
  const pass = (ms: number) => void (clock += ms)
  beforeEach(() => {
    clock = realNow()
    vi.mocked(Date.now).mockImplementation(() => clock)
  })

  it('is one pin, and its second touch (on Undo, where Mark was) does not take the pin away', async () => {
    show('off')
    await markOnly()
    expect(state.features).toHaveLength(1)
    // The sheet has only just opened under the finger: these taps are not choices.
    await click('.mark-sheet [data-act=undo]')
    expect(state.features).toHaveLength(1)
    expect(sheet()).not.toBeNull()
    await click('.mark-sheet [data-type=hotspot]')
    expect(state.features[0].symbol).toBeUndefined()
    await click('.mark-sheet [data-act=edit]')
    expect(onEdit).not.toHaveBeenCalled()
    // Nor is a second tap on Mark a second pin on the same spot.
    await markOnly()
    expect(state.features).toHaveLength(1)
    expect(notify).not.toHaveBeenCalled()
    expect(await listFeatures()).toHaveLength(1)
  })

  it('its second touch puts nothing away: the guard is tested before anything else is done', async () => {
    show('off')
    await markOnly()
    expect(beforeMark).toHaveBeenCalledTimes(1) // the mark itself: other sheets make way
    const first = state.features[0].id
    await markOnly()
    await markOnly()
    expect(beforeMark).toHaveBeenCalledTimes(1)
    // The sheet for the pin that was marked is still up, and still about that pin.
    expect(sheet()).not.toBeNull()
    pass(MARK_SETTLE_MS)
    await click('.mark-sheet [data-type=hotspot]')
    expect(state.features).toHaveLength(1)
    expect(state.features[0]).toMatchObject({ id: first, symbol: 'hotspot' })
    // A mark that is meant puts the other sheets away again.
    await markOnly()
    expect(beforeMark).toHaveBeenCalledTimes(2)
    expect(state.features).toHaveLength(2)
  })

  it('App gives the bar Mark\u2019s own action, so nothing of App\u2019s runs before the guard', () => {
    const appSource = readFileSync('src/App.tsx', 'utf8')
    expect(appSource).toMatch(/onMark=\{markTools\.mark\}/)
    expect(appSource).toMatch(/beforeMark: \(\) => \{\s*closeOtherSheets\(\)/)
  })

  it('never holds back Done or Back, and lets every button work once the moment has passed', async () => {
    show('off')
    await markOnly()
    await click('.mark-sheet [data-act=done]')
    expect(sheet()).toBeNull()
    expect(state.features).toHaveLength(1)

    // A second Mark so soon after the first is still the same double tap.
    pass(MARK_SETTLE_MS - 1)
    await markOnly()
    expect(state.features).toHaveLength(1)
    pass(1)
    await markOnly()
    expect(state.features).toHaveLength(2)
    pass(MARK_SETTLE_MS - 1)
    await click('.mark-sheet [data-act=undo]')
    expect(state.features).toHaveLength(2)
    pass(1)
    await click('.mark-sheet [data-type=hotspot]')
    expect(state.features[1].symbol).toBe('hotspot')
    await click('.mark-sheet [data-act=undo]')
    expect(state.features).toHaveLength(1)
    expect(sheet()).toBeNull()
  })
})

describe('a double tap on Undo or Done', () => {
  // Undo is where Mark is once the sheet has gone, and Done where Go to or
  // More is: the second touch of a double tap lands on the bar.
  let clock = 0
  const pass = (ms: number) => void (clock += ms)
  beforeEach(() => {
    clock = realNow()
    vi.mocked(Date.now).mockImplementation(() => clock)
  })

  it('on Undo is one Undo: its second touch, on Mark, saves no new pin', async () => {
    show('off')
    await markOnly()
    pass(MARK_SETTLE_MS)
    await click('.mark-sheet [data-act=undo]')
    expect(state.features).toHaveLength(0)
    expect(sheet()).toBeNull()
    // The second touch.
    await markOnly()
    expect(state.features).toHaveLength(0)
    expect(sheet()).toBeNull()
    expect(beforeMark).toHaveBeenCalledTimes(1)
    expect(await listFeatures()).toHaveLength(0)
    expect(notify.mock.calls).toEqual([['Undone: that pin is gone.']])
    // Still the same double tap just before the moment is over; a Mark that is meant just after.
    pass(MARK_SETTLE_MS - 1)
    await markOnly()
    expect(state.features).toHaveLength(0)
    pass(1)
    await markOnly()
    expect(state.features).toHaveLength(1)
    expect(sheet()).not.toBeNull()
  })

  it('on Done: the bar holds its other buttons back for the same moment', async () => {
    show('off')
    await markOnly()
    expect(api.barTapMeant()).toBe(true) // nothing has closed under a finger yet
    await click('.mark-sheet [data-act=done]')
    expect(sheet()).toBeNull()
    expect(api.barTapMeant()).toBe(false)
    pass(MARK_SETTLE_MS - 1)
    expect(api.barTapMeant()).toBe(false)
    pass(1)
    expect(api.barTapMeant()).toBe(true)
    // And after Undo.
    await markOnly()
    pass(MARK_SETTLE_MS)
    await click('.mark-sheet [data-act=undo]')
    expect(api.barTapMeant()).toBe(false)
    pass(MARK_SETTLE_MS)
    expect(api.barTapMeant()).toBe(true)
  })

  it('Android Back, or the sheet making way for another, holds nothing back: no finger was on it', async () => {
    show('off')
    await markOnly()
    pass(MARK_SETTLE_MS)
    await back()
    expect(sheet()).toBeNull()
    expect(api.barTapMeant()).toBe(true)
    await markOnly()
    expect(state.features).toHaveLength(2)
    pass(MARK_SETTLE_MS)
    await act(async () => api.close())
    expect(api.barTapMeant()).toBe(true)
  })

  it('a clock set back does not lock the bar', async () => {
    show('off')
    await markOnly()
    await click('.mark-sheet [data-act=done]')
    pass(-60_000)
    expect(api.barTapMeant()).toBe(true)
  })

  it('App asks before Measure, Track, Go to and More act, and Mark asks itself', () => {
    const appSource = readFileSync('src/App.tsx', 'utf8')
    expect(appSource).toMatch(/const onBar = \(run: \(\) => void\) => \(\) => \{\s*if \(markTools\.barTapMeant\(\)\) run\(\)\s*\}/)
    for (const button of ['onMeasure', 'onTrack', 'onGoTo', 'onMore']) expect(appSource, button).toContain(`${button}={onBar(() => {`)
    expect(appSource).toMatch(/onMark=\{markTools\.mark\}/)
  })
})

describe('one tap', () => {
  it('nothing of the ground under the crosshair, and a good fix (6 m, fresh): marks where you are, as ever', async () => {
    crosshairState.tooClose = true
    try {
      fixArrives()
      show('following')
      await mark()
      expect(state.features).toHaveLength(1)
      expect(state.features[0].coordinates).toEqual([-123.4, 48.4])
      expect(text('.mark-where')).toBe('Marked where you are, ±6 m')
      expect(notify).not.toHaveBeenCalled()
      // Nothing offers to move it to the crosshair, which has no position.
      expect(document.querySelector('.mark-offer')).toBeNull()
    } finally {
      crosshairState.tooClose = false
    }
  })

  it('nothing of the ground under the crosshair, and a fix not good enough (60 m): the pin would go to the crosshair: no pin, and it says why', async () => {
    crosshairState.tooClose = true
    try {
      fixArrives(-123.4, 48.4, 0, 60)
      show('following')
      await mark()
      expect(state.features).toHaveLength(0)
      expect(await listFeatures()).toHaveLength(0)
      expect(notify).toHaveBeenCalledWith('Too close to the ground to tell where the crosshair is: zoom out.', true)
    } finally {
      crosshairState.tooClose = false
    }
  })

  it('nothing of the ground drawn under the crosshair (3D, zoomed in close): no pin, and it says why, as every tool at the crosshair does', async () => {
    crosshairState.tooClose = true
    try {
      show('off')
      await mark()
      expect(state.features).toHaveLength(0)
      expect(await listFeatures()).toHaveLength(0)
      expect(sheet()).toBeNull()
      expect(notify).toHaveBeenCalledWith('Too close to the ground to tell where the crosshair is: zoom out.', true)
    } finally {
      crosshairState.tooClose = false
    }
  })

  it('saves a pin at the crosshair when location is off, says so, and asks nothing of the phone', async () => {
    show('off')
    expect(sheet()).toBeNull()
    await mark()
    expect(state.features).toHaveLength(1)
    expect(state.features[0]).toMatchObject({ kind: 'pin', name: 'Pin 1', coordinates: [-123.5, 48.5] })
    expect((await listFeatures()).map((f) => f.name)).toEqual(['Pin 1']) // in storage before anything is asked
    expect(text('.mark-where')).toBe('Marked at the crosshair: location is off')
    expect(text('.mark-sub span')).toBe('Saved already. What is it?')
    expect(text('.mark-offer')).toBe('Turn on location')
    expect(geo.watchPosition).not.toHaveBeenCalled()
    expect(geo.getCurrentPosition).not.toHaveBeenCalled()
  })

  it('marks the phone’s position when location is on and the fix is fresh and good', async () => {
    fixArrives()
    show('following')
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.4, 48.4])
    expect(text('.mark-where')).toMatch(/^Marked where you are, ±/)
    expect(document.querySelector('.mark-offer')).toBeNull()
    expect(mapMoved()).toBe(0) // following: the map is left to follow
    expect(geo.watchPosition).not.toHaveBeenCalled()
    expect(geo.getCurrentPosition).not.toHaveBeenCalled()
  })

  it('the same fix with location blocked is not used', async () => {
    fixArrives()
    show('blocked')
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.5, 48.5])
    expect(text('.mark-where')).toBe('Marked at the crosshair: location is blocked')
    expect(text('.mark-offer')).toBe('How to turn it on')
    await click('.mark-offer')
    expect(onLocate).toHaveBeenCalledTimes(1)
    expect(sheet()).not.toBeNull()
  })

  it('the eighteen big buttons each show a symbol picture and a label, the six that always showed first', async () => {
    show()
    await mark()
    const buttons = [...document.querySelectorAll('.mark-type')]
    expect(buttons.map((b) => b.querySelector('.mark-type-label')!.textContent)).toEqual([
      ...['Hotspot', 'Hazard', 'Danger tree', 'Pump site', 'Structure', 'Pin'],
      ...['Cell signal', 'Staging', 'Radio tower', 'Camp', 'Bridge', 'Culvert'],
      ...['Helispot', 'Command post', 'Medical', 'Mobile weather unit', 'Rain gauge', 'Safety zone'],
    ])
    expect(buttons.map((b) => b.getAttribute('data-type'))).toEqual(MARK_TYPE_KEYS.map((key) => key || 'pin'))
    for (const b of buttons) expect(b.querySelector('.symbol-picture .symbol-icon > svg'), b.textContent!).not.toBeNull()
    // Water source left the sheet (it is still in the symbol picker).
    expect(document.querySelector('.mark-type[data-type=water]')).toBeNull()
  })

  it('Undo, Photo, Edit and Done are a foot under the part that scrolls, never inside it', async () => {
    show()
    await mark()
    // toolbar.css scrolls .mark-body, which holds more types than fit; the
    // row of actions has to stay whole under it, and so do the photos just added.
    const body = sheet()!.querySelector('.mark-body')!
    const bar = sheet()!.querySelector('.mark-scrollbar')!
    const foot = sheet()!.querySelector('.mark-actions')!
    expect([...sheet()!.children]).toEqual([body, bar, foot])
    expect([...foot.querySelectorAll('button')].map((b) => b.getAttribute('data-act'))).toEqual(['undo', 'photo', 'edit', 'done'])
    expect(body.querySelectorAll('.mark-type')).toHaveLength(18)
    expect(body.querySelector('[data-act]')).toBeNull()
    // Where the pin went is the first thing in the part that scrolls, and a child of it:
    // toolbar.css keeps it at the top (position: sticky), which only works one level down.
    expect([...body.children].map((c) => c.className)).toEqual(['mark-where', 'mark-sub', 'mark-types'])
    const css = readFileSync('src/components/toolbar.css', 'utf8')
    const where = /\n\.mark-where \{([^}]*)\}/.exec(css)![1]
    expect(where).toMatch(/position: sticky;\s*top: 0;/)
    // Solid: --bg-sheet is a little see-through in Dark, and what is scrolled under would show.
    expect(where).toMatch(/background: var\(--bg\);/)
    // The scroll bar is a picture of where the types are, not a control: nothing to focus or to read out.
    expect(bar.getAttribute('aria-hidden')).toBe('true')
    expect(bar.querySelector('button, [tabindex]')).toBeNull()
    await addPhotos(1)
    const photos = sheet()!.querySelector('.mark-photos')!
    expect([...sheet()!.children]).toEqual([body, bar, photos, foot])
  })
})

describe('more types than fit: a drag to scroll them never chooses one', () => {
  const body = () => sheet()!.querySelector<HTMLElement>('.mark-body')!
  const type = (key: string) => document.querySelector<HTMLElement>(`.mark-type[data-type=${key}]`)!
  /** A finger goes down on a type… */
  const down = (el: Element, x: number, y: number) =>
    act(async () => void el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientX: x, clientY: y })))
  /** …and the browser reports a click there (detail 1: a finger or a mouse, not a keyboard). */
  const up = async (el: Element, x: number, y: number) => {
    await act(async () => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 1, clientX: x, clientY: y })))
    await settle()
  }
  const scrollTo = (top: number) =>
    act(async () => {
      body().scrollTop = top
      body().dispatchEvent(new Event('scroll'))
    })

  it('a tap chooses: down and up in the same place', async () => {
    show()
    await mark()
    await down(type('bridge'), 60, 400)
    await up(type('bridge'), 62, 403)
    expect(state.features[0]).toMatchObject({ name: 'Bridge 1', symbol: 'bridge' })
  })

  it('the types moved under the finger: nothing is chosen, the pin stays as it was', async () => {
    show()
    await mark()
    await down(type('bridge'), 60, 400)
    await scrollTo(120)
    // Some browsers still send a click when the finger comes up where it went down.
    await up(type('bridge'), 60, 400)
    expect(state.features[0].name).toBe('Pin 1')
    expect(state.features[0].symbol).toBeUndefined()
    expect(state.layers.map((l) => l.name)).toEqual(['Placemarks'])
  })

  it('the finger wandered: nothing is chosen', async () => {
    show()
    await mark()
    await down(type('bridge'), 60, 400)
    await up(type('bridge'), 60, 340)
    expect(state.features[0].name).toBe('Pin 1')
  })

  it('a touch that stops the types still moving from a flick chooses nothing; the next tap does', async () => {
    show()
    await mark()
    await scrollTo(200) // still rolling
    await down(type('camp'), 60, 400)
    await up(type('camp'), 60, 400)
    expect(state.features[0].name).toBe('Pin 1')
    // At rest: a tap is a tap again.
    await act(async () => void (await new Promise((r) => setTimeout(r, MARK_STILL_MS + 30))))
    await down(type('camp'), 60, 400)
    await up(type('camp'), 60, 400)
    expect(state.features[0]).toMatchObject({ name: 'Camp 1', symbol: 'camp' })
  })

  it('one drag does not spoil the next tap', async () => {
    show()
    await mark()
    await down(type('culvert'), 60, 400)
    await up(type('culvert'), 60, 300)
    expect(state.features[0].name).toBe('Pin 1')
    await down(type('culvert'), 60, 300)
    await up(type('culvert'), 60, 300)
    expect(state.features[0]).toMatchObject({ name: 'Culvert 1', symbol: 'culvert' })
  })

  it('a press from a keyboard or a switch (no finger went down) chooses', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=medical]')
    expect(state.features[0]).toMatchObject({ name: 'Medical 1', symbol: 'medical' })
  })

  it('the hold after Mark applies to every type, also one from under the fold', async () => {
    show()
    await markOnly()
    for (const key of ['hotspot', 'pin', 'cell-signal', 'safety-zone']) {
      await down(type(key), 60, 400)
      await up(type(key), 60, 400)
    }
    expect(state.features[0].name).toBe('Pin 1')
    expect(state.features[0].symbol).toBeUndefined()
    skew += MARK_SETTLE_MS
    await down(type('safety-zone'), 60, 400)
    await up(type('safety-zone'), 60, 400)
    expect(state.features[0]).toMatchObject({ name: 'Safety zone 1', symbol: 'safety-zone' })
  })
})

describe('each of the new types files its pin and can be taken back', () => {
  const NEW_TYPES: [key: string, name: string, layer: string][] = [
    ['pump', 'Pump site 1', 'Water & pumps'],
    ['cell-signal', 'Cell signal 1', 'Communications & weather'],
    ['staging', 'Staging 1', 'Operations'],
    ['radio-tower', 'Radio tower 1', 'Communications & weather'],
    ['camp', 'Camp 1', 'Operations'],
    ['bridge', 'Bridge 1', 'Access'],
    ['culvert', 'Culvert 1', 'Access'],
    ['helispot', 'Helispot 1', 'Operations'],
    ['command-post', 'Command post 1', 'Operations'],
    ['medical', 'Medical 1', 'Safety'],
    ['weather-unit', 'Mobile weather unit 1', 'Communications & weather'],
    ['rain-gauge', 'Rain gauge 1', 'Communications & weather'],
    ['safety-zone', 'Safety zone 1', 'Safety'],
  ]
  it('covers every type on the sheet that is not one of the old five or the plain pin', () => {
    expect(NEW_TYPES.map(([key]) => key).sort()).toEqual(MARK_TYPE_KEYS.filter((k) => k && !['hotspot', 'hazard', 'danger-tree', 'structure'].includes(k)).sort())
  })

  for (const [key, name, layerName] of NEW_TYPES) {
    it(`${name}, in ${layerName}; Undo takes the pin and the layer made for it`, async () => {
      const mine = newLayer('Division A')
      show('off', [mine])
      await mark()
      await click(`.mark-type[data-type=${key}]`)
      expect(state.features[0]).toMatchObject({ name, symbol: key })
      expect(state.layers.find((l) => l.id === state.features[0].layerId)!.name).toBe(layerName)
      expect(state.layers.map((l) => l.name).sort()).toEqual(['Division A', layerName].sort())
      expect(document.querySelector(`.mark-type[data-type=${key}]`)!.getAttribute('aria-pressed')).toBe('true')
      await click('.mark-sheet [data-act=undo]')
      expect(state.features).toEqual([])
      expect(await listFeatures()).toEqual([])
      expect(state.layers.map((l) => l.name)).toEqual(['Division A'])
    })
  }

  it('another type chosen instead: the layer made for the first goes, the one for the second stays', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=bridge]')
    expect(state.layers.map((l) => l.name).sort()).toEqual(['Access'])
    await click('.mark-type[data-type=rain-gauge]')
    expect(state.features[0]).toMatchObject({ name: 'Rain gauge 1', symbol: 'rain-gauge' })
    expect(state.layers.map((l) => l.name)).toEqual(['Communications & weather'])
    await click('.mark-type[data-type=pin]')
    expect(state.features[0].symbol).toBeUndefined()
    expect(state.layers.map((l) => l.name)).toEqual(['Placemarks'])
  })

  it('two types that share a layer: changing between them keeps it; a layer with another pin in it stays on Undo', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=camp]')
    await click('.mark-type[data-type=staging]')
    expect(state.layers.map((l) => l.name)).toEqual(['Operations'])
    await click('.mark-sheet [data-act=done]')
    await mark() // Staging 2, like the last one
    expect(state.features.map((f) => f.name)).toEqual(['Staging 1', 'Staging 2'])
    await click('.mark-sheet [data-act=undo]')
    expect(state.features.map((f) => f.name)).toEqual(['Staging 1'])
    expect(state.layers.map((l) => l.name)).toEqual(['Operations'])
  })

  it('a type from under the fold is used for the next mark, and its button is the yellow one as the sheet opens', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=helispot]')
    await click('.mark-sheet [data-act=done]')
    await mark()
    expect(state.features.map((f) => f.name)).toEqual(['Helispot 1', 'Helispot 2'])
    expect(text('.mark-sub span')).toBe('Saved as Helispot 2, like the last one.')
    expect([...document.querySelectorAll('.mark-type[aria-pressed=true]')].map((b) => b.getAttribute('data-type'))).toEqual(['helispot'])
  })

  it('Water source remembered by a phone from before it left the sheet: the next mark is a plain pin', async () => {
    // The record that version wrote, word for word, under the person's key (guest here).
    localStorage.setItem('carmanah-maps.guest.mark-last', JSON.stringify({ key: 'water', at: Date.now() - 60_000 }))
    show()
    await mark()
    expect(state.features[0].name).toBe('Pin 1')
    expect(state.features[0].symbol).toBeUndefined()
    expect(text('.mark-sub span')).toBe('Saved already. What is it?')
    expect(state.layers.map((l) => l.name)).toEqual(['Placemarks'])
    expect(document.querySelector('.mark-type[aria-pressed=true]')!.getAttribute('data-type')).toBe('pin')
  })
})

describe('Done, Back and doing nothing leave a saved pin', () => {
  it('Done closes the sheet and keeps the pin', async () => {
    show()
    await mark()
    await click('.mark-sheet [data-act=done]')
    expect(sheet()).toBeNull()
    expect(state.features).toHaveLength(1)
    expect(await listFeatures()).toHaveLength(1)
  })

  it('Android Back means Done, not Undo', async () => {
    show()
    await mark()
    await back()
    expect(sheet()).toBeNull()
    expect(state.features).toHaveLength(1)
    expect(await listFeatures()).toHaveLength(1)
  })

  it('the page going away with the sheet open loses nothing', async () => {
    show()
    await mark()
    await act(async () => root.unmount())
    expect((await listFeatures()).map((f) => f.name)).toEqual(['Pin 1'])
    root = createRoot(host)
  })
})

describe('What is it?', () => {
  it('a type sets the symbol, the name and the layer, and the sheet stays for a photo', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=hotspot]')
    expect(state.features[0]).toMatchObject({ name: 'Hotspot 1', symbol: 'hotspot' })
    expect(state.layers.map((l) => l.name)).toEqual(['Hotspots']) // the Placemarks layer made a moment ago is gone again
    expect(state.features[0].layerId).toBe(state.layers[0].id)
    expect(text('.mark-sub span')).toBe('Saved as Hotspot 1.')
    expect(document.querySelector('.mark-type[data-type=hotspot]')!.getAttribute('aria-pressed')).toBe('true')
    expect(sheet()).not.toBeNull()
    expect((await listFeatures())[0]).toMatchObject({ name: 'Hotspot 1', symbol: 'hotspot' })
  })

  it('a layer that was there before is never removed, however empty it ends up', async () => {
    const placemarks = newLayer('Placemarks')
    show('off', [placemarks])
    await mark()
    await click('.mark-type[data-type=hazard]')
    expect(state.layers.map((l) => l.name).sort()).toEqual(['Hazards', 'Placemarks'])
  })

  it('a row of the same thing is two taps each: the next mark starts as the last type', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=hotspot]')
    await click('.mark-sheet [data-act=done]')
    await mark()
    expect(state.features.map((f) => f.name)).toEqual(['Hotspot 1', 'Hotspot 2'])
    expect(state.features[1].symbol).toBe('hotspot')
    expect(text('.mark-sub span')).toBe('Saved as Hotspot 2, like the last one.')
    await click('.mark-sheet [data-act=done]')
    expect(state.layers.map((l) => l.name)).toEqual(['Hotspots'])
  })

  it('the remembered type can be changed, and Pin ends the row', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=hotspot]')
    await click('.mark-sheet [data-act=done]')
    await mark()
    await click('.mark-type[data-type=pin]')
    expect(state.features[1]).toMatchObject({ name: 'Pin 1' })
    expect(state.features[1].symbol).toBeUndefined()
    await click('.mark-sheet [data-act=done]')
    await mark()
    expect(state.features[2].name).toBe('Pin 2')
    expect(text('.mark-sub span')).toBe('Saved already. What is it?')
  })

  it('Edit opens the full form on this pin and puts the sheet away', async () => {
    show()
    await mark()
    await click('.mark-sheet [data-act=edit]')
    expect(onEdit).toHaveBeenCalledWith(state.features[0].id)
    expect(sheet()).toBeNull()
    expect(state.features).toHaveLength(1)
  })
})

describe('Undo', () => {
  it('removes the pin just saved, from the map and from storage, and says so', async () => {
    show()
    await mark()
    await click('.mark-sheet [data-act=undo]')
    expect(sheet()).toBeNull()
    expect(state.features).toEqual([])
    expect(await listFeatures()).toEqual([])
    expect(notify).toHaveBeenCalledWith('Undone: that pin is gone.')
  })

  it('takes the layer made for it too, and only that one', async () => {
    const mine = newLayer('Division A')
    show('off', [mine])
    await mark()
    await click('.mark-type[data-type=pump]')
    expect(state.layers.map((l) => l.name).sort()).toEqual(['Division A', 'Water & pumps'])
    await click('.mark-sheet [data-act=undo]')
    expect(state.layers.map((l) => l.name)).toEqual(['Division A'])
  })

  it('only the pin just marked: earlier ones stay', async () => {
    show()
    await mark()
    await click('.mark-sheet [data-act=done]')
    await mark()
    await click('.mark-sheet [data-act=undo]')
    expect(state.features.map((f) => f.name)).toEqual(['Pin 1'])
    expect(state.layers.map((l) => l.name)).toEqual(['Placemarks'])
  })

  it('takes the photos added to it', async () => {
    show()
    await mark()
    const id = state.features[0].id
    await addPhotos(2)
    expect(document.querySelectorAll('.mark-photos img').length).toBe(2)
    expect(await listPhotos(id)).toHaveLength(2)
    await click('.mark-sheet [data-act=undo]')
    expect(await listPhotos(id)).toEqual([])
    expect(await listFeatures()).toEqual([])
  })

  it('photos stay with a pin that is kept', async () => {
    show()
    await mark()
    const id = state.features[0].id
    await addPhotos(1)
    await click('.mark-sheet [data-act=done]')
    expect(await listPhotos(id)).toHaveLength(1)
  })
})

describe('the sheet and the rest of the app', () => {
  it('a second Mark while the sheet is open saves a second pin and asks about that one', async () => {
    show()
    await mark()
    await mark()
    expect(state.features.map((f) => f.name)).toEqual(['Pin 1', 'Pin 2'])
    await click('.mark-type[data-type=hazard]')
    expect(state.features.map((f) => f.name)).toEqual(['Pin 1', 'Hazard 1'])
  })

  it('the pin deleted from somewhere else: the sheet is over, and gives up Back and its place', async () => {
    // Something that was open before Mark (as the map screen is): Back comes to it next.
    show('off', [], ['map'])
    await mark()
    const pin = state.features[0]
    // As App does when the pin's layer is deleted with what is in it.
    await act(async () => {
      await deleteFeature(pin.id)
      app.setFeatures((prev) => prev.filter((f) => f.id !== pin.id))
    })
    await settle()
    expect(sheet()).toBeNull()
    expect(api.open).toBe(false)
    // Back is not swallowed by a sheet that is no longer there.
    await back()
    expect(otherClosed).toHaveBeenCalledTimes(1)
    // And a pin with that id coming back (data loaded again) does not bring the sheet back.
    await act(async () => app.setFeatures((prev) => [...prev, pin]))
    await settle()
    expect(sheet()).toBeNull()
    expect(api.open).toBe(false)
  })

  it('close() puts the sheet away and keeps the pin (another sheet opening)', async () => {
    show()
    await mark()
    expect(api.open).toBe(true)
    await act(async () => api.close())
    expect(sheet()).toBeNull()
    expect(api.open).toBe(false)
    expect(state.features).toHaveLength(1)
  })
})

// What these can show is that Mark asks the map to go nowhere. That the sheet
// then covers none of the map (it stands under it, or beside it) is layout,
// and is measured in a browser: docs/tool-bar-and-mark.md, "Mark never moves the map".
describe('Mark calls nothing that moves the map', () => {
  const frames = () => act(async () => void (await new Promise((r) => setTimeout(r, 80))))

  it('a mark at the crosshair, then Done: no such call, and the crosshair still reads the pin’s position', async () => {
    show('off')
    await mark()
    await frames()
    expect(mapMoved()).toBe(0)
    expect(state.features[0].coordinates).toEqual([centre.lng, centre.lat])
    expect(centre).toEqual(CENTRE)
    await click('.mark-sheet [data-act=done]')
    await frames()
    // Sheet closed: the crosshair, and so the coordinate bar, still read the pin's position.
    expect(mapMoved()).toBe(0)
    expect([centre.lng, centre.lat]).toEqual(state.features[0].coordinates)
  })

  it('Mark, Done, Mark again without touching the map: both pins on the same spot', async () => {
    show('off')
    await mark()
    await frames()
    await click('.mark-sheet [data-act=done]')
    await mark()
    await frames()
    expect(state.features).toHaveLength(2)
    expect(state.features[1].coordinates).toEqual(state.features[0].coordinates)
  })

  it('nor for a mark where you are with the map looking somewhere else, nor for choosing a type, a move or Undo', async () => {
    fixArrives(-123.4, 48.4)
    show('showing')
    await mark()
    await frames()
    await click('.mark-type[data-type=hotspot]')
    await frames()
    expect(text('.mark-offer')).toBe('Move it to the crosshair')
    await click('.mark-offer')
    await frames()
    await click('.mark-sheet [data-act=undo]')
    await frames()
    expect(mapMoved()).toBe(0)
  })
})

describe('"Move it to the crosshair" means the crosshair as it is now', () => {
  it('the map dragged while the sheet is open: the pin goes to where the crosshair has been put', async () => {
    fixArrives(-123.4, 48.4)
    show('showing')
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.4, 48.4])
    expect(text('.mark-offer')).toBe('Move it to the crosshair')
    centre = { lng: -123.52, lat: 48.53 } // a finger drags the map
    await click('.mark-offer')
    expect(state.features[0].coordinates).toEqual([-123.52, 48.53])
    expect(text('.mark-where')).toBe('Moved to the crosshair')
    // And back again, if that was a mistake.
    expect(text('.mark-offer')).toBe('Move it to where you are')
  })

  it('an offer that can no longer be kept says why: the button is only drawn once a second', async () => {
    fixArrives(-123.4, 48.4)
    show('showing')
    await mark()
    centre = { lng: -123.52, lat: 48.53 }
    await click('.mark-offer')
    expect(text('.mark-offer')).toBe('Move it to where you are')
    // The position goes old before the sheet has looked again.
    skew += MARK_MAX_AGE_MS + 1000
    notify.mockClear()
    await click('.mark-offer')
    expect(state.features[0].coordinates).toEqual([-123.52, 48.53])
    expect(notify.mock.calls).toEqual([['The phone has no good position right now. The pin stays where it is.']])
    expect(sheet()).not.toBeNull()
  })

  it('offered only while the crosshair is somewhere else, looked at again each second', async () => {
    fixArrives(-123.4, 48.4)
    centre = { lng: -123.4, lat: 48.4 }
    show('showing')
    await mark()
    expect(document.querySelector('.mark-offer')).toBeNull() // the crosshair is on the pin
    centre = { lng: -123.45, lat: 48.45 }
    await act(async () => void (await new Promise((r) => setTimeout(r, 1100))))
    expect(text('.mark-offer')).toBe('Move it to the crosshair')
  })

  it('not offered while the map follows the phone: the crosshair is the blue dot', async () => {
    fixArrives(-123.4, 48.4)
    show('following') // the map is still on its way to the phone
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.4, 48.4])
    expect(document.querySelector('.mark-offer')).toBeNull()
  })
})

describe('how old a position is', () => {
  it('a fix that has just come in is used, though the GPS stamped it an hour ago (its clock, not the phone’s)', async () => {
    fixArrives(-123.41, 48.41, 3_600_000)
    show('following')
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.41, 48.41])
    expect(text('.mark-where')).toMatch(/^Marked where you are, ±/)
  })

  it('and so is one the GPS stamped an hour ahead', async () => {
    fixArrives(-123.42, 48.42, -3_600_000)
    show('following')
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.42, 48.42])
  })

  it('the phone unlocked after a walk hands over where it was locked: that is old, not "where you are"', async () => {
    fixArrives(-123.45, 48.45)
    const whereItWasLocked = lastFix()!
    skew += 300_000
    noteFix(whereItWasLocked) // the same reading again: it has only just arrived, and is five minutes old
    show('showing')
    await mark()
    expect(state.features[0].coordinates).toEqual([CENTRE.lng, CENTRE.lat])
    expect(text('.mark-where')).toBe('Marked at the crosshair: the last GPS position is 5 min old')
  })

  it('and the first real one after it is used', async () => {
    fixArrives(-123.45, 48.45)
    const whereItWasLocked = lastFix()!
    skew += 300_000
    noteFix(whereItWasLocked)
    fixArrives(-123.47, 48.47)
    show('showing')
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.47, 48.47])
  })

  it('one that came in a while ago is old, whatever its stamp says', async () => {
    fixArrives(-123.43, 48.43, -3_600_000)
    skew += MARK_MAX_AGE_MS + 5000
    show('showing')
    await mark()
    expect(state.features[0].coordinates).toEqual([CENTRE.lng, CENTRE.lat])
    expect(text('.mark-where')).toBe('Marked at the crosshair: the last GPS position is 20 s old')
  })
})

describe('location refused once, working now', () => {
  /** A tool (a track) asks for the position and the phone says no. */
  const refuse = () => {
    let fail!: PositionErrorCallback
    geo.watchPosition.mockImplementation((_ok: PositionCallback, onError: PositionErrorCallback) => {
      fail = onError
      return 1
    })
    const stop = subscribeFix(() => {}, () => {})
    fail({ code: 1 } as GeolocationPositionError)
    stop()
    expect(positionDenied()).toBe(true)
  }

  it('a live Locate with a fresh position wins: the pin goes where you are, and nothing says "blocked"', async () => {
    refuse()
    fixArrives(-123.44, 48.44) // allowed from the Locate button since
    show('following')
    await mark()
    expect(state.features[0].coordinates).toEqual([-123.44, 48.44])
    expect(text('.mark-where')).toMatch(/^Marked where you are, ±/)
    expect(document.querySelector('.mark-offer')).toBeNull()
    expect(onLocate).not.toHaveBeenCalled()
  })

  it('any position coming in clears "refused"', async () => {
    refuse()
    fixArrives()
    expect(positionDenied()).toBe(false)
    show('off')
    await mark()
    expect(text('.mark-where')).toBe('Marked at the crosshair: location is off')
    expect(text('.mark-offer')).toBe('Turn on location')
  })

  it('refused at the Locate button, allowed in the phone’s settings since, and a track is recording: the pin goes where you are', async () => {
    let fixed!: PositionCallback
    geo.watchPosition.mockImplementation((ok: PositionCallback) => {
      fixed = ok
      return 1
    })
    const stop = subscribeFix(() => {})
    fixed({ coords: { longitude: -123.46, latitude: 48.46, accuracy: 6 }, timestamp: Date.now() } as GeolocationPosition)
    show('blocked') // what the Locate button was told, before the phone's settings were changed
    await mark()
    stop()
    expect(state.features[0].coordinates).toEqual([-123.46, 48.46])
    expect(text('.mark-where')).toMatch(/^Marked where you are, ±/)
  })

  it('still refused and nothing live: blocked, and the button shows how to turn it on', async () => {
    refuse()
    show('off')
    await mark()
    expect(text('.mark-where')).toBe('Marked at the crosshair: location is blocked')
    expect(text('.mark-offer')).toBe('How to turn it on')
  })
})

describe('the sheet makes way for whatever opens over the map', () => {
  it('the search sheet, the scanner, any sheet: Mark’s sheet goes, the pin stays', async () => {
    for (const kind of ['search', undefined]) {
      show('off')
      await mark()
      expect(sheet()).not.toBeNull()
      show('off', [], [kind])
      await settle()
      expect(sheet(), String(kind)).toBeNull()
      expect(api.open).toBe(false)
      show('off')
      await settle()
    }
    expect(state.features).toHaveLength(2)
    expect(otherClosed).not.toHaveBeenCalled() // the other sheet was not closed for it
  })

  it('not for the steps to turn location on, which the sheet opens itself', async () => {
    show('blocked')
    await mark()
    await click('.mark-offer')
    expect(onLocate).toHaveBeenCalledTimes(1)
    show('blocked', [], ['location-help'])
    await settle()
    expect(sheet()).not.toBeNull()
    show('blocked')
    await settle()
    expect(sheet()).not.toBeNull()
  })

  it('the map screen under it stays as it was, and Back still closes the sheet first', async () => {
    show('off', [], [MAP_SCREEN_LAYER])
    await mark()
    expect(sheet()).not.toBeNull()
    await back()
    expect(sheet()).toBeNull()
    expect(otherClosed).not.toHaveBeenCalled()
  })
})

describe('what is already open over the map makes way for a mark', () => {
  it('a sheet open before the tap is put away, and the crosshair is read after it has gone', async () => {
    // As the search sheet does: closing it puts the map back where it was before the search.
    otherClosed.mockImplementationOnce(() => void (centre = { lng: -123.9, lat: 48.9 }))
    show('off', [], ['search'])
    await settle()
    await mark()
    expect(otherClosed).toHaveBeenCalledTimes(1)
    expect(state.features[0].coordinates.slice(0, 2)).toEqual([-123.9, 48.9])
    expect(sheet()).not.toBeNull()
    // Mark moved nothing itself: the crosshair is where the search left it, on the pin.
    expect(mapMoved()).toBe(0)
  })

  it('every sheet, named or not (GPS info, Offline maps, a pin), newest first', async () => {
    const order: string[] = []
    otherClosed.mockImplementation(() => void order.push(`closed with ${state.features.length} pins`))
    try {
      show('off', [], [undefined, 'search', undefined])
      await settle()
      await mark()
      expect(otherClosed).toHaveBeenCalledTimes(3)
      expect(order).toEqual(Array(3).fill('closed with 0 pins')) // before the pin is saved
    } finally {
      otherClosed.mockReset()
    }
  })

  it('the map itself, a drawing being measured and the steps for turning location on stay', async () => {
    show('off', [], [MAP_SCREEN_LAYER, MEASURE_LAYER, 'location-help'])
    await settle()
    await mark()
    expect(state.features).toHaveLength(1)
    expect(otherClosed).not.toHaveBeenCalled()
  })

  it('a tap that marks nothing (a double tap’s second touch) puts nothing away', async () => {
    show('off')
    await markOnly()
    show('off', [], [undefined])
    await settle()
    await markOnly()
    expect(state.features).toHaveLength(1)
    expect(otherClosed).not.toHaveBeenCalled()
  })

  it('App gives the map screen and measuring their names, and no other layer either name', () => {
    const appSource = readFileSync('src/App.tsx', 'utf8')
    expect(appSource).toContain("useBackLayer(viewer.screen === 'map', showMyMaps, MAP_SCREEN_LAYER)")
    expect(appSource).toContain('useBackLayer(measuring, () => setMeasuring(false), MEASURE_LAYER)')
    const named = readFileSync('src/hooks/useMark.tsx', 'utf8').match(/const STAYS_OPEN[^=]*= \[([^\]]*)\]/)![1]
    expect(named).toBe('MAP_SCREEN_LAYER, MEASURE_LAYER, MARK_LAYER, LOCATION_HELP_LAYER')
  })
})

describe('a pin filed in a hidden layer', () => {
  const hidden = (name: string): Layer => ({ ...newLayer(name), visible: false })
  const hotspots = markTypes().find((t) => t.key === 'hotspot')!.layer

  it('Mark into a hidden layer: the layer is shown again, and that is said', async () => {
    show('off', [hidden('Placemarks')])
    await mark()
    expect(state.features).toHaveLength(1)
    expect(state.layers.map((l) => [l.name, l.visible])).toEqual([['Placemarks', true]])
    expect(notify.mock.calls).toEqual([['“Placemarks” was hidden. It is shown again so you can see the pin.']])
  })

  it('a type that moves the pin into a hidden layer does the same', async () => {
    show('off', [hidden(hotspots)])
    await mark()
    expect(notify).not.toHaveBeenCalled()
    await click('.mark-sheet [data-type=hotspot]')
    const layer = state.layers.find((l) => l.name === hotspots)!
    expect(state.features[0].layerId).toBe(layer.id)
    expect(layer.visible).toBe(true)
    expect(notify.mock.calls).toEqual([[`“${hotspots}” was hidden. It is shown again so you can see the pin.`]])
  })

  it('a layer that is showing: nothing is said, and no other hidden layer is touched', async () => {
    show('off', [newLayer('Placemarks'), hidden(hotspots)])
    await mark()
    expect(notify).not.toHaveBeenCalled()
    expect(state.layers.find((l) => l.name === hotspots)!.visible).toBe(false)
  })

  it('a save that fails shows nothing again', async () => {
    show('off', [hidden('Placemarks')])
    app.failSave = new Error('no room')
    await markOnly()
    expect(state.layers.map((l) => l.visible)).toEqual([false])
    expect(notify.mock.calls).toEqual([['Could not save the pin: no room.', true]])
  })
})

describe('layers Mark made are not left behind empty', () => {
  it('the pin’s symbol changed later in its own form: the layer Mark made for it goes', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=hotspot]')
    expect(state.layers.map((l) => l.name)).toEqual(['Hotspots'])
    await click('.mark-sheet [data-act=edit]')
    expect(sheet()).toBeNull()
    // The form: Power line is filed under Hazards.
    const hazards = await act(async () => app.ensureLayer('Hazards'))
    await changeElsewhere(state.features[0].id, (f) => ({ ...f, symbol: 'hazard', layerId: hazards as unknown as string }))
    await settle()
    expect(state.layers.map((l) => l.name)).toEqual(['Hazards'])
  })

  it('not while another pin is in it, and never afterwards', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=hotspot]')
    await click('.mark-sheet [data-act=done]')
    await mark() // Hotspot 2, like the last one, in the same layer
    await click('.mark-sheet [data-act=done]')
    const [one, two] = state.features
    const hazards = await act(async () => app.ensureLayer('Hazards'))
    await changeElsewhere(one.id, (f) => ({ ...f, layerId: hazards as unknown as string }))
    await settle()
    expect(state.layers.map((l) => l.name).sort()).toEqual(['Hazards', 'Hotspots'])
    // Now it is someone's layer with a history: emptied later, it stays.
    await changeElsewhere(two.id, (f) => ({ ...f, layerId: hazards as unknown as string }))
    await settle()
    expect(state.layers.map((l) => l.name).sort()).toEqual(['Hazards', 'Hotspots'])
  })

  it('a pin deleted from its own sheet later takes the layer made for it', async () => {
    show()
    await mark()
    await click('.mark-sheet [data-act=done]')
    expect(state.layers.map((l) => l.name)).toEqual(['Placemarks'])
    const id = state.features[0].id
    await act(async () => app.setFeatures((prev) => prev.filter((f) => f.id !== id)))
    await settle()
    expect(state.layers).toEqual([])
  })

  it('a save that fails leaves no layer, no pin and no sheet, and says so', async () => {
    const mine = newLayer('Division A')
    show('off', [mine])
    app.failSave = new Error('the phone is full')
    await markOnly()
    expect(notify).toHaveBeenCalledWith('Could not save the pin: the phone is full.', true)
    expect(state.features).toEqual([])
    expect(state.layers.map((l) => l.name)).toEqual(['Division A'])
    expect(sheet()).toBeNull()
    // And the next one works.
    app.failSave = null
    skew += MARK_SETTLE_MS
    await mark()
    expect(state.features.map((f) => f.name)).toEqual(['Pin 1'])
  })

  describe('Undo, then Mark again before the first pin has quite gone', () => {
    /** Pin 1 made Placemarks; pin 2 is written but not in the app's list yet; pin 1 leaves. */
    const secondOnItsWay = async () => {
      show()
      await mark()
      const first = state.features[0]
      let land!: () => void
      let fail!: (err: Error) => void
      app.holdSave = new Promise<void>((ok, no) => {
        land = ok
        fail = no
      })
      app.holdSave.catch(() => {})
      skew += MARK_SETTLE_MS
      await markOnly()
      expect(state.features).toEqual([first])
      await act(async () => app.setFeatures((prev) => prev.filter((f) => f.id !== first.id)))
      await settle()
      return { land, fail }
    }

    it('the layer the second pin is going into is not taken from under it', async () => {
      const { land } = await secondOnItsWay()
      expect(state.layers.map((l) => l.name)).toEqual(['Placemarks'])
      await act(async () => land())
      await settle()
      expect(state.features.map((f) => f.layerId)).toEqual([state.layers[0].id])
      // It is that pin's layer now: undone, the layer goes with it.
      skew += MARK_SETTLE_MS
      await click('.mark-sheet [data-act=undo]')
      expect(state.features).toEqual([])
      expect(state.layers).toEqual([])
    })

    it('and if that save then fails, the layer is not left behind empty', async () => {
      const { fail } = await secondOnItsWay()
      await act(async () => fail(new Error('the phone is full')))
      await settle()
      expect(notify).toHaveBeenCalledWith('Could not save the pin: the phone is full.', true)
      expect(state.features).toEqual([])
      expect(state.layers).toEqual([])
    })
  })

  it('a save that fails into a layer that was there before leaves that layer alone', async () => {
    const placemarks = newLayer('Placemarks')
    show('off', [placemarks])
    app.failSave = new Error('no room')
    await markOnly()
    expect(state.layers.map((l) => l.name)).toEqual(['Placemarks'])
  })
})

describe('Undo and the type that is remembered', () => {
  it('the mark taken back does not choose the next one’s type: what was remembered before it is', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=hotspot]')
    await click('.mark-sheet [data-act=done]')
    await mark() // Hotspot 2, like the last one
    await click('.mark-type[data-type=hazard]')
    await click('.mark-sheet [data-act=undo]')
    await mark()
    expect(state.features.map((f) => f.name)).toEqual(['Hotspot 1', 'Hotspot 2'])
    expect(state.features[1].symbol).toBe('hotspot')
  })

  it('nothing was remembered before it: the next one is a plain pin', async () => {
    show()
    await mark()
    await click('.mark-type[data-type=pump]')
    await click('.mark-sheet [data-act=undo]')
    await mark()
    expect(state.features.map((f) => f.name)).toEqual(['Pin 1'])
    expect(state.features[0].symbol).toBeUndefined()
    expect(text('.mark-sub span')).toBe('Saved already. What is it?')
  })
})

describe('the sheet looks again each second without drawing the whole app again', () => {
  it('a position comes in while it is open: the offer appears, and App was not drawn for it', async () => {
    fixArrives(-123.4, 48.4)
    skew += 60_000 // that was a minute ago
    show('showing')
    await mark()
    expect(text('.mark-where')).toMatch(/^Marked at the crosshair: the last GPS position is/)
    expect(document.querySelector('.mark-offer')).toBeNull()
    const drawn = renders
    fixArrives(-123.4, 48.4)
    await act(async () => void (await new Promise((r) => setTimeout(r, 2200))))
    expect(text('.mark-offer')).toBe('Move it to where you are')
    expect(renders).toBe(drawn)
  })
})
