// @vitest-environment jsdom
/**
 * The note that says Go to's place is hidden behind nearer ground in 3D
 * (src/components/HiddenPlaceNote.tsx): it shows while the place is hidden
 * and goes when it shows or the map moves off it; Go to's ring isn't drawn
 * while the place is hidden or the camera too close to read; and it hangs
 * under the coordinate bar (and what else hangs there), on one line, clear
 * of the buttons and the crosshair, or waits unseen. How the place is seen
 * is src/map/hidden-place.ts's (on MapLibre's own map in
 * test/terrain-crosshair.test.ts), stood in for here; so are the boxes of
 * what is on the screen, laid out as a phone lays them out (jsdom has none),
 * and the width of the words, at 6.4 px a letter (as headless Chrome drew them).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Position } from 'geojson'
import type { PlaceSeen } from '../src/map/hidden-place'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
/** What each ResizeObserver watches, and who hears: the test says what changed size. */
const watching = new Map<Element, Set<() => void>>()
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(private readonly heard: () => void) {}
    observe(el: Element) {
      watching.set(el, (watching.get(el) ?? new Set()).add(this.heard))
    }
    unobserve() {}
    disconnect() {
      for (const heard of watching.values()) heard.delete(this.heard)
    }
  },
)
/** `el` changed size: those watching it hear. */
const resized = (el: Element) => act(() => [...(watching.get(el) ?? [])].forEach((heard) => heard()))

/** The place the note was asked to watch, and how to tell it how the place is seen. */
const watched = vi.hoisted(() => ({ place: null as Position | null, tell: null as null | ((s: PlaceSeen) => void), stops: 0 }))
vi.mock('../src/map/hidden-place', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/map/hidden-place')>()),
  watchPlace: (_map: unknown, place: Position, onSeen: (s: PlaceSeen) => void) => {
    watched.place = place
    watched.tell = onSeen
    return () => void watched.stops++
  },
}))

const { default: HiddenPlaceNote } = await import('../src/components/HiddenPlaceNote')
const { HIDDEN_PLACE_NOTE } = await import('../src/map/hidden-place')

type Box = { left: number; top: number; width: number; height: number }
const LETTER_PX = 6.4
/** The note's padding and border, each side. */
const NOTE_EDGE = { x: 11.5, y: 7.5 }

let boxes: Map<Element, Box>
let stage: HTMLElement
let root: Root
const ring = { visibility: [] as string[] }
/** What the note said of its waiting (onWaits). */
let waits: boolean[] = []
const map = {
  getLayer: (id: string) => (id === 'coord-marker' ? { id } : undefined),
  setLayoutProperty: (_id: string, _key: string, value: string) => void ring.visibility.push(value),
}

/** The note's box as a browser would lay it out: at its left and top, as wide as its words or its most. */
function noteLayout(note: HTMLElement): { note: Box; text: Box; spills: boolean } {
  const s = boxes.get(stage)!
  const line = [...note.querySelectorAll<HTMLElement>('.hidden-place-text')].find((t) => !t.hidden)
  const words = (line?.textContent ?? '').length * LETTER_PX
  const most = parseFloat(note.style.maxWidth || '1e9')
  const width = Math.min(most, words + 2 * NOTE_EDGE.x)
  const left = s.left + parseFloat(note.style.left || '0')
  const top = s.top + parseFloat(note.style.top || '0')
  const inner = width - 2 * NOTE_EDGE.x
  return {
    note: { left, top, width, height: 20 + 2 * NOTE_EDGE.y },
    text: { left: left + NOTE_EDGE.x, top: top + NOTE_EDGE.y, width: inner, height: 20 },
    spills: words > inner + 1,
  }
}

beforeEach(() => {
  boxes = new Map()
  ring.visibility = []
  waits = []
  watched.place = null
  watched.tell = null
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    let b = boxes.get(this)
    const note = this.closest('.hidden-place-note') as HTMLElement | null
    if (note) {
      const l = noteLayout(note)
      b = this === note ? l.note : l.text
    }
    b ??= { left: 0, top: 0, width: 0, height: 0 }
    return { ...b, x: b.left, y: b.top, right: b.left + b.width, bottom: b.top + b.height, toJSON() {} } as DOMRect
  })
  for (const key of ['scrollWidth', 'clientWidth'] as const) {
    vi.spyOn(HTMLElement.prototype, key, 'get').mockImplementation(function (this: HTMLElement) {
      const note = this.closest('.hidden-place-note') as HTMLElement | null
      if (!note || this === note) return 0
      const l = noteLayout(note)
      return key === 'clientWidth' ? l.text.width : l.spills ? l.text.width + 50 : l.text.width
    })
  }
})
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/**
 * A map screen: the map's box (`map`, on the page), the coordinate bar along
 * its top, the map's buttons in a column from its bottom right corner (each
 * 56 px, 8 apart, the top one at `buttonsTop`), and what else hangs under the
 * bar (`under`: the navigation panel's box; `banner`: the recording banner's),
 * and the boxes of anything else on it (`more`, by class).
 */
function screen({ map: m, buttonsTop, under, banner, more = {} }: { map: Box; buttonsTop: number; under?: Box; banner?: Box; more?: Record<string, Box> }) {
  const app = document.body.appendChild(document.createElement('div'))
  app.className = 'app'
  stage = app.appendChild(document.createElement('div'))
  stage.className = 'map-stage'
  boxes.set(stage, m)
  const bar = stage.appendChild(document.createElement('div'))
  bar.className = 'coord-bar'
  boxes.set(bar, { left: m.left + 8, top: m.top + 8, width: Math.min(460, m.width - 16), height: 48 })
  const rail = stage.appendChild(document.createElement('div'))
  rail.className = 'map-rail right'
  for (let y = buttonsTop; y + 56 <= m.top + m.height - 12; y += 64) {
    const b = rail.appendChild(document.createElement('button'))
    boxes.set(b, { left: m.left + m.width - 8 - 56, top: y, width: 56, height: 56 })
  }
  if (under) {
    const panel = app.appendChild(document.createElement('div'))
    panel.className = 'nav-panel'
    boxes.set(panel, under)
  }
  if (banner) app.append(bannerAt(banner))
  for (const [className, b] of Object.entries(more)) {
    const el = stage.appendChild(document.createElement('div'))
    el.className = className
    boxes.set(el, b)
  }
  const host = stage.appendChild(document.createElement('div'))
  root = createRoot(host)
  act(() => root.render(createElement(HiddenPlaceNote, { map: map as never, place: [-117.6, 51.3], ringLayer: 'coord-marker', onWaits: (w: boolean) => void waits.push(w) })))
}

/** The recording banner (App's, outside the map), at this box. */
function bannerAt(b: Box) {
  const chip = document.createElement('div')
  chip.className = 'track-chip'
  boxes.set(chip, b)
  return chip
}

const note = () => document.querySelector<HTMLElement>('.hidden-place-note')
const shownWords = () => [...note()!.querySelectorAll<HTMLElement>('.hidden-place-text')].find((t) => !t.hidden)?.textContent
const tell = (s: PlaceSeen) => act(() => watched.tell!(s))

describe('what it says, and when', () => {
  it('watches the place Go to sent the map to, and says nothing until it is seen to be hidden', () => {
    screen({ map: { left: 0, top: 53, width: 393, height: 700 }, buttonsTop: 400 })
    expect(watched.place).toEqual([-117.6, 51.3])
    expect(note()).toBeNull()
    tell('in-view')
    expect(note()).toBeNull()
  })

  it('hidden: the note, and no ring; in view: no note, the ring back; hidden again: back', () => {
    screen({ map: { left: 0, top: 53, width: 393, height: 700 }, buttonsTop: 400 })
    tell('hidden')
    expect(note()?.textContent).toContain(HIDDEN_PLACE_NOTE[0])
    expect(ring.visibility).toEqual(['none'])
    tell('in-view')
    expect(note()).toBeNull()
    expect(ring.visibility).toEqual(['none', 'visible'])
    tell('hidden')
    expect(note()).not.toBeNull()
    expect(ring.visibility.at(-1)).toBe('none')
  })

  it('too close to read (the readout says so): no note, and no ring', () => {
    screen({ map: { left: 0, top: 53, width: 393, height: 700 }, buttonsTop: 400 })
    tell('too-close')
    expect(note()).toBeNull()
    expect(ring.visibility).toEqual(['none'])
  })

  it('moved off it: no note, the ring drawn as ever', () => {
    screen({ map: { left: 0, top: 53, width: 393, height: 700 }, buttonsTop: 400 })
    tell('hidden')
    tell('moved-on')
    expect(note()).toBeNull()
    expect(ring.visibility.at(-1)).toBe('visible')
  })

  it('gone (a new place, or the map gone): its watch stopped, the ring drawn again', async () => {
    screen({ map: { left: 0, top: 53, width: 393, height: 700 }, buttonsTop: 400 })
    tell('hidden')
    const stops = watched.stops
    await act(async () => root.unmount())
    expect(watched.stops).toBe(stops + 1)
    expect(ring.visibility.at(-1)).toBe('visible')
    root = createRoot(stage.appendChild(document.createElement('div')))
  })
})

describe('where it goes', () => {
  it('a phone upright: under the coordinate bar, its words whole on one line', () => {
    screen({ map: { left: 0, top: 112, width: 393, height: 630 }, buttonsTop: 112 + 630 - 12 - 6 * 64 + 8 })
    tell('hidden')
    expect(note()!.classList.contains('waits')).toBe(false)
    expect(note()!.getAttribute('aria-hidden')).toBeNull()
    expect(shownWords()).toBe(HIDDEN_PLACE_NOTE[0])
    const b = note()!.getBoundingClientRect()
    expect(b.left).toBe(8)
    expect(b.top).toBe(112 + 8 + 48 + 8)
  })

  it('the smallest phone, a button beside its line: it ends before the button, in its shorter words', () => {
    screen({ map: { left: 0, top: 53, width: 320, height: 455 }, buttonsTop: 53 + 70 })
    tell('hidden')
    expect(note()!.classList.contains('waits')).toBe(false)
    expect(shownWords()).toBe(HIDDEN_PLACE_NOTE[1])
    const b = note()!.getBoundingClientRect()
    expect(b.right).toBeLessThanOrEqual(320 - 8 - 56 - 8)
  })

  it('the navigation panel under the coordinate bar: under the panel', () => {
    screen({ map: { left: 0, top: 112, width: 393, height: 630 }, buttonsTop: 500, under: { left: 8, top: 176, width: 313, height: 82 } })
    tell('hidden')
    expect(note()!.classList.contains('waits')).toBe(false)
    expect(note()!.getBoundingClientRect().top).toBe(176 + 82 + 8)
  })

  it('where it would cover the crosshair (a map with little height): it waits, unseen', () => {
    screen({ map: { left: 0, top: 53, width: 393, height: 150 }, buttonsTop: 2000 })
    tell('hidden')
    expect(note()!.classList.contains('waits')).toBe(true)
    expect(note()!.getAttribute('aria-hidden')).toBe('true')
  })

  it('where even its shorter words don’t fit beside the buttons: it waits, unseen', () => {
    screen({ map: { left: 0, top: 53, width: 240, height: 455 }, buttonsTop: 53 + 70 })
    tell('hidden')
    expect(note()!.classList.contains('waits')).toBe(true)
  })
})

describe('where it goes, as what is on the map changes', () => {
  const UPRIGHT = { left: 0, top: 112, width: 393, height: 630 }

  it('the recording banner under the coordinate bar: under the banner', () => {
    screen({ map: UPRIGHT, buttonsTop: 500, banner: { left: 8, top: 176, width: 300, height: 90 } })
    tell('hidden')
    expect(note()!.classList.contains('waits')).toBe(false)
    expect(note()!.getBoundingClientRect().top).toBe(176 + 90 + 8)
  })

  it('the navigation panel and the recording banner under it: under both', () => {
    screen({ map: UPRIGHT, buttonsTop: 500, under: { left: 8, top: 176, width: 313, height: 82 }, banner: { left: 8, top: 266, width: 300, height: 90 } })
    tell('hidden')
    expect(note()!.getBoundingClientRect().top).toBe(266 + 90 + 8)
  })

  it('over the map’s other note, or the scale bar and credits: it waits, unseen, and says so', () => {
    for (const className of ['map-note', 'map-foot']) {
      screen({ map: UPRIGHT, buttonsTop: 500, more: { [className]: { left: 8, top: 112 + 60, width: 300, height: 40 } } })
      tell('hidden')
      expect(note()!.classList.contains('waits'), className).toBe(true)
      expect(waits.at(-1), className).toBe(true)
      act(() => root.unmount())
      document.body.innerHTML = ''
    }
    screen({ map: UPRIGHT, buttonsTop: 500 })
  })

  it('the recording banner comes after it showed: it moves under it, before the next frame', async () => {
    screen({ map: UPRIGHT, buttonsTop: 500 })
    tell('hidden')
    expect(note()!.getBoundingClientRect().top).toBe(112 + 64)
    act(() => void document.querySelector('.app')!.append(bannerAt({ left: 8, top: 176, width: 300, height: 90 })))
    await act(async () => new Promise((r) => setTimeout(r, 50)))
    expect(note()!.getBoundingClientRect().top).toBe(176 + 90 + 8)
  })

  it('the map gets shorter (a list docked under it, the phone turned): placed again, waiting where it no longer fits', () => {
    screen({ map: UPRIGHT, buttonsTop: 500 })
    tell('hidden')
    expect(note()!.classList.contains('waits')).toBe(false)
    boxes.set(stage, { ...UPRIGHT, height: 150 })
    resized(stage)
    expect(note()!.classList.contains('waits')).toBe(true)
    boxes.set(stage, UPRIGHT)
    resized(stage)
    expect(note()!.classList.contains('waits')).toBe(false)
  })

  it('says when it waits and when it shows again, and that it no longer waits once it goes', () => {
    screen({ map: UPRIGHT, buttonsTop: 500 })
    tell('hidden')
    boxes.set(stage, { ...UPRIGHT, height: 150 })
    resized(stage)
    boxes.set(stage, UPRIGHT)
    resized(stage)
    boxes.set(stage, { ...UPRIGHT, height: 150 })
    resized(stage)
    tell('in-view')
    expect(waits).toEqual([false, true, false, true, false])
  })
})
