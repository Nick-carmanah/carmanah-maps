// @vitest-environment jsdom
/**
 * With the phone on its side, the banners that hang from the top of the map
 * (the recording banner, the navigation panel) end short of the map's
 * right-hand buttons however many columns those take: the map is short, they
 * wrap into two or three, and the banners used to lie over the compass and
 * zoom. MapButtons sets the room the columns take on each banner, in the next
 * frame, and only where it costs that banner nothing it holds
 * (src/lib/rail-room.ts): where one would grow taller (a route button off the
 * screen, Stop below its fold) or spill sideways (a figure under End), it
 * keeps its width. The banners' CSS reads it on its side only, and adds the
 * notch itself. Upright (a second column is short, at the foot of the map:
 * no signal and no saved map puts the "No map saved here" card under it)
 * they keep their width. Boxes are fed in (jsdom lays nothing out); where
 * things sit is measured in headless Chrome (the pull request has the table).
 */
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MapButtons from '../src/components/MapButtons'
import { bannerShape, roomFits } from '../src/lib/rail-room'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
/** ResizeObservers the page made: `resized()` calls them all, as a change of size would. */
const watchers = new Set<() => void>()
const watched: Element[] = []
class Watcher {
  constructor(private readonly fn: () => void) {}
  observe(el: Element) {
    watchers.add(this.fn)
    watched.push(el)
  }
  unobserve() {}
  disconnect() {
    watchers.delete(this.fn)
  }
}
vi.stubGlobal('ResizeObserver', Watcher)
/** Frames, run when `frame()` says. */
const frames: FrameRequestCallback[] = []
vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
vi.stubGlobal('cancelAnimationFrame', () => {})
const frame = () =>
  act(async () => {
    await Promise.resolve() // MutationObservers first, as a browser runs them before the next frame
    frames.splice(0).forEach((fn) => fn(0))
  })
const resized = () => act(async () => watchers.forEach((fn) => fn()))

const boxes = new WeakMap<Element, { left: number; right: number }>()
const real = Element.prototype.getBoundingClientRect
let root: Root
let host: HTMLElement
beforeEach(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const b = boxes.get(this) ?? { left: 0, right: 0 }
    return { left: b.left, right: b.right, top: 0, bottom: 0, x: b.left, y: 0, width: b.right - b.left, height: 0, toJSON() {} } as DOMRect
  }
  host = document.body.appendChild(document.createElement('div'))
  host.className = 'map-container'
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  document.querySelectorAll('.track-chip, .nav-panel').forEach((b) => b.remove())
  Element.prototype.getBoundingClientRect = real
  frames.length = 0
})

/** The room a banner was given ('' for none). */
const room = (banner: Element) => (banner as HTMLElement).style.getPropertyValue('--map-rail-room')
const render = () =>
  act(async () =>
    root.render(createElement(MapButtons, { map: null, locate: 'off', onLocate() {}, onLayers() {}, compassSlot: null, footSlot: null })),
  )

/** Lay the right-hand buttons out in columns of `perColumn`, 44 px wide and 6 apart, ending 8 px (and a notch of `inset`) from an 800 px map's edge. */
function layOut(rail: Element, perColumn: number, inset = 0) {
  ;[...rail.children].forEach((child, i) => {
    const column = Math.floor(i / perColumn)
    const left = 800 - inset - 8 - 44 - column * 50
    Object.defineProperty(child, 'offsetWidth', { value: 44, configurable: true })
    Object.defineProperty(child, 'offsetLeft', { value: left, configurable: true })
    boxes.set(child, { left, right: left + 44 })
  })
}

/** A banner on the page whose contents are `tall` px high with the room and `plain` without. */
function banner(cls: string, shape: { plain: number; tall: number }) {
  const el = document.body.appendChild(document.createElement('div'))
  el.className = cls
  Object.defineProperty(el, 'offsetWidth', { value: 300, configurable: true })
  Object.defineProperty(el, 'scrollHeight', { get: () => (room(el) ? shape.tall : shape.plain), configurable: true })
  Object.defineProperty(el, 'scrollWidth', { value: 300, configurable: true })
  Object.defineProperty(el, 'clientWidth', { value: 300, configurable: true })
  return el
}

describe('the banners at the top of the map keep clear of every column of the map’s buttons', () => {
  it('MapButtons gives a banner the room the columns take, in the next frame, and none with one column', async () => {
    await render()
    const rail = host.querySelector('.map-rail.right')!
    // A recording banner that the room costs nothing.
    const chip = banner('track-chip', { plain: 120, tall: 120 })
    expect(rail.children.length).toBeGreaterThan(3)
    // Every button is watched, not only the rail: one that comes or goes can start or end a column.
    for (const child of rail.children) expect(watched).toContain(child)

    layOut(rail, 99)
    await resized()
    await frame()
    expect(room(chip)).toBe('')

    // Two columns: their width (94), 8 beside the edge and 8 before the banners. Not written in the
    // ResizeObserver's turn (the banners' own observers would miss the change that frame): in the next frame.
    layOut(rail, 3)
    await resized()
    expect(room(chip)).toBe('')
    await frame()
    expect(room(chip)).toBe('110px')
    expect(host.querySelector('.map-rails')!.classList.contains('wrapped')).toBe(true)
    // A notch on the right (the phone turned round): the same room; the CSS adds the notch.
    layOut(rail, 3, 40)
    await resized()
    await frame()
    expect(room(chip)).toBe('110px')

    // Three.
    layOut(rail, 2)
    await resized()
    await frame()
    expect(room(chip)).toBe('160px')

    // Back to one: the banners' own 72 px again.
    layOut(rail, 99)
    await resized()
    await frame()
    expect(room(chip)).toBe('')

    // Gone with the buttons.
    layOut(rail, 3)
    await resized()
    await frame()
    expect(room(chip)).toBe('110px')
    await act(async () => root.unmount())
    expect(room(chip)).toBe('')
    root = createRoot(host)
  })

  it('only where it costs a banner nothing: one that would grow taller or spill keeps its width, each on its own', async () => {
    await render()
    const rail = host.querySelector('.map-rail.right')!
    layOut(rail, 3)

    // The recording banner the same height either way: it takes the room.
    const chip = banner('track-chip', { plain: 120, tall: 120 })
    await resized()
    await frame()
    expect(room(chip)).toBe('110px')

    // The navigation panel comes, and would wrap a line taller with the room (its route
    // buttons pushed off a short screen): it keeps its width; the recording banner keeps the room.
    const panel = banner('nav-panel', { plain: 140, tall: 172 })
    await frame()
    expect(room(panel)).toBe('')
    expect(room(chip)).toBe('110px')

    // What is in the recording banner changes (a longer line), and now it would spill: weighed again.
    Object.defineProperty(chip, 'scrollWidth', { get: () => 300 + (room(chip) ? 24 : 0), configurable: true })
    chip.appendChild(document.createTextNode('Recording pauses while the phone is locked'))
    await frame()
    expect(room(chip)).toBe('')

    // Three columns, and the line fits again: the larger room; and none left behind when the buttons go.
    layOut(rail, 2)
    await resized()
    await frame()
    Object.defineProperty(chip, 'scrollWidth', { value: 300, configurable: true })
    chip.appendChild(document.createTextNode('.'))
    await frame()
    expect(room(chip)).toBe('160px')
    await act(async () => root.unmount())
    expect(room(chip)).toBe('')
    expect(room(panel)).toBe('')
    root = createRoot(host)
  })

  it('weighs a banner by its height and its sideways spill, a line cut with "…" left out', () => {
    expect(roomFits({ height: 120, spill: 0 }, { height: 120, spill: 0 })).toBe(true)
    expect(roomFits({ height: 120, spill: 0 }, { height: 120.4, spill: 0.4 })).toBe(true)
    expect(roomFits({ height: 120, spill: 0 }, { height: 148, spill: 0 })).toBe(false)
    expect(roomFits({ height: 120, spill: 0 }, { height: 120, spill: 18 })).toBe(false)
    // Spilling no further than it already did without the room is no worse.
    expect(roomFits({ height: 120, spill: 30 }, { height: 120, spill: 30 })).toBe(true)

    // A place's long name, cut with "…" (navigation.css .nav-target), is left out of the spill.
    const panel = document.body.appendChild(document.createElement('div'))
    const name = panel.appendChild(document.createElement('span'))
    name.style.textOverflow = 'ellipsis'
    const figure = panel.appendChild(document.createElement('span'))
    for (const [el, scroll, client] of [
      [panel, 300, 300],
      [name, 900, 200],
      [figure, 130, 110],
    ] as const) {
      Object.defineProperty(el, 'scrollWidth', { value: scroll })
      Object.defineProperty(el, 'clientWidth', { value: client })
    }
    Object.defineProperty(panel, 'scrollHeight', { value: 96 })
    expect(bannerShape(panel)).toEqual({ height: 96, spill: 20 })
    panel.remove()
  })

  it('upright, the banners keep their 72 px whatever the columns; on its side they end where the root says, the notch added', () => {
    const SIDE = '@media (orientation: landscape) and (min-width: 480px) {'
    for (const [file, selector] of [
      ['src/phone-ui.css', '.app .track-chip'],
      ['src/components/navigation.css', '.nav-panel'],
    ]) {
      const css = readFileSync(file, 'utf8')
      // Upright (and anywhere the media rule doesn't hold): as on main, the room not read.
      const base = css.slice(css.indexOf(`\n${selector} {`), css.indexOf('}', css.indexOf(`\n${selector} {`)))
      expect(base, selector).toContain('right: calc(72px + env(safe-area-inset-right));')
      expect(base, selector).not.toContain('--map-rail-room')
      // The one rule that reads it is on its side, right after.
      const side = css.indexOf(SIDE, css.indexOf(`\n${selector} {`))
      expect(side, `${file}: ${SIDE}`).toBeGreaterThan(-1)
      const rule = css.slice(side, css.indexOf('}', side))
      expect(rule).toContain(`${selector} {`)
      expect(rule).toContain('right: calc(var(--map-rail-room, 72px) + env(safe-area-inset-right));')
      // No floor of its own: min-width: min-content let a long place name widen the panel, End off the screen.
      expect(rule.slice(rule.indexOf(`${selector} {`))).not.toMatch(/min-width/)
    }
  })
})
