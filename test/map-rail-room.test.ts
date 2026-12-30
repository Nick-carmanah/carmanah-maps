// @vitest-environment jsdom
/**
 * With the phone on its side, the banners that hang from the top of the map
 * (the recording banner, the navigation panel) end short of the map's
 * right-hand buttons however many columns those take: the map is short, they
 * wrap into two or three, and the banners used to lie over the compass and
 * zoom. MapButtons sets the room the columns take on the root; the banners'
 * CSS reads it on its side only, and adds the notch itself. Upright (a
 * second column is short, at the foot of the map: no signal and no saved
 * map puts the "No map saved here" card under it) they keep their width.
 * Boxes are fed in (jsdom lays nothing out); where things sit is measured in
 * headless Chrome (the pull request has the table).
 */
import { readFileSync } from 'node:fs'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import MapButtons from '../src/components/MapButtons'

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
  Element.prototype.getBoundingClientRect = real
  document.documentElement.style.removeProperty('--map-rail-room')
})

const room = () => document.documentElement.style.getPropertyValue('--map-rail-room')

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

describe('the banners at the top of the map keep clear of every column of the map’s buttons', () => {
  it('MapButtons sets the room the columns take on the root, and leaves it unset with one column', async () => {
    boxes.set(host, { left: 0, right: 800 })
    await act(async () =>
      root.render(createElement(MapButtons, { map: null, locate: 'off', onLocate() {}, onLayers() {}, compassSlot: null, footSlot: null })),
    )
    const rail = host.querySelector('.map-rail.right')!
    expect(rail.children.length).toBeGreaterThan(3)
    // Every button is watched, not only the rail: one that comes or goes can start or end a column.
    for (const child of rail.children) expect(watched).toContain(child)

    layOut(rail, 99)
    await resized()
    expect(room()).toBe('')

    // Two columns: their width (94), 8 beside the edge and 8 before the banners.
    layOut(rail, 3)
    await resized()
    expect(room()).toBe('110px')
    expect(host.querySelector('.map-rails')!.classList.contains('wrapped')).toBe(true)
    // A notch on the right (the phone turned round): the same room; the CSS adds the notch.
    layOut(rail, 3, 40)
    await resized()
    expect(room()).toBe('110px')

    // Three.
    layOut(rail, 2)
    await resized()
    expect(room()).toBe('160px')

    // Back to one: the banners' own 72 px again.
    layOut(rail, 99)
    await resized()
    expect(room()).toBe('')

    // Gone with the buttons.
    layOut(rail, 3)
    await resized()
    expect(room()).toBe('110px')
    await act(async () => root.unmount())
    expect(room()).toBe('')
    root = createRoot(host)
  })

  it('upright, the banners keep their 72 px whatever the columns; on its side they end where the root says, the notch added', () => {
    const SIDE = '@media (orientation: landscape) and (min-width: 480px) {'
    for (const [file, selector] of [
      ['src/phone-ui.css', '.app .track-chip'],
      ['src/components/navigation.css', '.nav-panel'],
    ]) {
      const css = readFileSync(file, 'utf8')
      // Upright (and anywhere the media rule doesn't hold): as on main, the variable not read.
      const base = css.slice(css.indexOf(`\n${selector} {`), css.indexOf('}', css.indexOf(`\n${selector} {`)))
      expect(base, selector).toContain('right: calc(72px + env(safe-area-inset-right));')
      expect(base, selector).not.toContain('--map-rail-room')
      // The one rule that reads it is on its side, right after.
      const side = css.indexOf(SIDE, css.indexOf(`\n${selector} {`))
      expect(side, `${file}: ${SIDE}`).toBeGreaterThan(-1)
      const rule = css.slice(side, css.indexOf('}', side))
      expect(rule).toContain(`${selector} {`)
      expect(rule).toContain('right: calc(var(--map-rail-room, 72px) + env(safe-area-inset-right));')
      expect(css.split('--map-rail-room').length - 1, file).toBe(selector === '.app .track-chip' ? 2 : 1)
      // The navigation panel never narrower than its figures, End and route buttons need (they slid under End).
      if (selector === '.nav-panel') expect(rule).toContain('min-width: min-content;')
    }
  })
})
