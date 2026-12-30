// @vitest-environment jsdom
/**
 * The banners that hang from the top of the map (the recording banner, the
 * navigation panel) end short of the map's right-hand buttons however many
 * columns those take: on a short map, on its side, they wrap into two or
 * three, and the banners used to lie over the compass and zoom. MapButtons
 * sets the room the columns take on the root; the banners' CSS reads it.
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

/** Lay the right-hand buttons out in columns of `perColumn`, 44 px wide and 6 apart, ending 8 px from an 800 px map's edge. */
function layOut(rail: Element, perColumn: number) {
  ;[...rail.children].forEach((child, i) => {
    const column = Math.floor(i / perColumn)
    const left = 800 - 8 - 44 - column * 50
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

    // Two columns: the banners end 8 px short of the inner one (800 - 698 + 8).
    layOut(rail, 3)
    await resized()
    expect(room()).toBe('110px')
    expect(host.querySelector('.map-rails')!.classList.contains('wrapped')).toBe(true)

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

  it('the recording banner and the navigation panel end where the root says, or 72 px in', () => {
    const rule = (file: string, selector: string) => {
      const css = readFileSync(file, 'utf8')
      const at = css.indexOf(`\n${selector} {`)
      expect(at, selector).toBeGreaterThan(-1)
      return css.slice(at, css.indexOf('}', at))
    }
    const right = 'right: var(--map-rail-room, calc(72px + env(safe-area-inset-right)));'
    expect(rule('src/phone-ui.css', '.app .track-chip')).toContain(right)
    expect(rule('src/components/navigation.css', '.nav-panel')).toContain(right)
  })
})
