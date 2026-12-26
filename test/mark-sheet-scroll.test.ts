// @vitest-environment jsdom
/**
 * The Mark sheet fits its own height to the types (six and the top of the
 * next row), and fits again when what it says changes. Fitting lifts the
 * height for a moment to measure, and a browser that lays the list out
 * taller pulls a list scrolled to its end back up. So the place the types
 * were scrolled to is put back: a tap on a type in the last row must not
 * move the list under the finger, and a remembered type from the last row
 * must still be in view once the sheet has opened.
 *
 * jsdom lays nothing out, so the layout here is a stand-in with the one
 * property that matters: a scroll position can't be past the end.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MarkSheet from '../src/components/MarkSheet'
import { markTypes } from '../src/lib/mark'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** The stylesheet's own limit on the part that scrolls, on a phone where the fitted height is less (375×667). */
const CAP = 330
/** The line about where the pin went. */
const HEAD = 24
const ROW_TOP = 60
const ROW = 69
const GAP = 8
const PER_ROW = 3
const TYPES = markTypes()
const ROWS = Math.ceil(TYPES.length / PER_ROW)
/** Where what scrolls ends. */
const END = ROW_TOP + ROWS * ROW + (ROWS - 1) * GAP
/** The screen above the bar's place, and what the sheet has besides the part that scrolls. */
const FRAME = 606
const REST = 70

const isBody = (el: Element) => el.classList.contains('mark-body')
const scrolled = new WeakMap<Element, number>()
const heightOf = (body: HTMLElement) => (body.style.maxHeight ? parseFloat(body.style.maxHeight) : CAP)
/** As a browser does when it lays the list out: no further than the end. */
const clamp = (body: HTMLElement) => {
  const top = Math.max(0, Math.min(scrolled.get(body) ?? 0, END - heightOf(body)))
  scrolled.set(body, top)
  return top
}

const own = <K extends string>(proto: object, key: K) => Object.getOwnPropertyDescriptor(proto, key)
const saved: [object, string, PropertyDescriptor | undefined][] = []
const stub = (proto: object, key: string, descriptor: PropertyDescriptor) => {
  saved.push([proto, key, own(proto, key)])
  Object.defineProperty(proto, key, { configurable: true, ...descriptor })
}

let root: Root
let host: HTMLElement
const body = () => host.querySelector<HTMLElement>('.mark-body')!
const chosen = () => host.querySelector<HTMLElement>('.mark-type[aria-pressed="true"]')!
/** Whole, under the line that stays and over the foot of the part that scrolls. */
const inView = (el: HTMLElement) => {
  const r = el.getBoundingClientRect()
  return r.top >= HEAD && r.bottom <= heightOf(body())
}
const show = (current: string, subline: string) =>
  act(async () =>
    root.render(
      createElement(MarkSheet, {
        headline: 'Marked at the crosshair: location is off',
        subline,
        types: TYPES,
        current,
        offer: null,
        photos: [],
        onType: vi.fn(),
        onOffer: vi.fn(),
        onUndo: vi.fn(),
        onPhotos: vi.fn(),
        onEdit: vi.fn(),
        onDone: vi.fn(),
      }),
    ),
  )

beforeEach(() => {
  stub(Element.prototype, 'clientHeight', {
    get(this: HTMLElement) {
      if (!isBody(this)) return this.classList.contains('frame') ? FRAME : 0
      clamp(this) // laid out: a list scrolled past its end comes back
      return heightOf(this)
    },
  })
  stub(Element.prototype, 'scrollHeight', {
    get(this: HTMLElement) {
      return isBody(this) ? END : 0
    },
  })
  stub(Element.prototype, 'scrollTop', {
    get(this: HTMLElement) {
      return isBody(this) ? clamp(this) : 0
    },
    set(this: HTMLElement, top: number) {
      scrolled.set(this, top)
      if (isBody(this)) clamp(this)
    },
  })
  stub(HTMLElement.prototype, 'offsetHeight', {
    get(this: HTMLElement) {
      if (isBody(this)) return heightOf(this)
      if (this.classList.contains('mark-sheet')) return heightOf(this.querySelector<HTMLElement>('.mark-body')!) + REST
      return this.classList.contains('mark-where') ? HEAD : 0
    },
  })
  stub(Element.prototype, 'getBoundingClientRect', {
    value(this: HTMLElement) {
      const box = (top: number, height: number) => ({ top, bottom: top + height, height, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) })
      if (!this.classList.contains('mark-type')) return box(0, 0)
      const at = [...this.parentElement!.children].indexOf(this)
      const scroller = this.closest<HTMLElement>('.mark-body')!
      return box(ROW_TOP + Math.floor(at / PER_ROW) * (ROW + GAP) - clamp(scroller), ROW)
    },
  })
  host = document.createElement('div')
  host.className = 'frame'
  // Upright: the map over the sheet. (On its side they stand in a row, and the sheet is as tall as the screen.)
  host.style.display = 'flex'
  host.style.flexDirection = 'column'
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  for (const [proto, key, was] of saved.splice(0).reverse()) {
    if (was) Object.defineProperty(proto, key, was)
    else delete (proto as Record<string, unknown>)[key]
  }
})

describe('the Mark sheet fits its height again without moving the types', () => {
  it('the stand-in is a phone where the fitted height is under the stylesheet’s limit', async () => {
    await show('', 'Saved already. What is it?')
    const fitted = heightOf(body())
    expect(body().style.maxHeight).not.toBe('')
    expect(fitted).toBeLessThan(CAP)
    // The six whole, and part of the third row.
    expect(fitted).toBeGreaterThan(ROW_TOP + 2 * ROW + GAP)
    expect(fitted).toBeLessThan(ROW_TOP + 3 * ROW + 2 * GAP)
  })

  it('a type in the last row is chosen with the types scrolled to their end: they stay there', async () => {
    await show('', 'Saved already. What is it?')
    const end = END - heightOf(body())
    body().scrollTop = end
    expect(body().scrollTop).toBe(end)
    // The tap: the pin has that type now, and the sheet says so, which fits its height again.
    await show('safety-zone', 'Saved as Safety zone 1.')
    expect(chosen().dataset.type).toBe('safety-zone')
    expect(body().scrollTop).toBe(end)
    expect(inView(chosen())).toBe(true)
  })

  it('scrolled part of the way: the same place after a fit', async () => {
    await show('', 'Saved already. What is it?')
    body().scrollTop = 120
    await show('bridge', 'Saved as Bridge 1.')
    expect(body().scrollTop).toBe(120)
  })

  it('a remembered type from the last row is in view as the sheet opens, and after the screen has settled', async () => {
    await show('safety-zone', 'Saved as Safety zone 2, like the last one.')
    const end = END - heightOf(body())
    expect(body().scrollTop).toBe(end)
    expect(inView(chosen())).toBe(true)
    // What a phone does next: the sheet is measured once more (its size is watched; the bars settle).
    await act(async () => void window.dispatchEvent(new Event('resize')))
    expect(body().scrollTop).toBe(end)
    expect(inView(chosen())).toBe(true)
  })

  it('the first six as it opens: not scrolled at all', async () => {
    await show('hotspot', 'Saved as Hotspot 2, like the last one.')
    expect(body().scrollTop).toBe(0)
    await act(async () => void window.dispatchEvent(new Event('resize')))
    expect(body().scrollTop).toBe(0)
  })
})
