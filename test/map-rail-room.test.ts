// @vitest-environment jsdom
/**
 * With the phone on its side, the banners that hang from the top of the map
 * (the recording banner, the navigation panel) end short of the map's
 * right-hand buttons however many columns those take: the map is short, they
 * wrap into two or three, and the banners used to lie over the compass and
 * zoom. MapButtons sets the room the columns take on each banner, in the next
 * frame, and only where it costs that banner nothing it holds
 * (src/lib/rail-room.ts): where one would grow taller (a route button off the
 * screen, Stop below its fold), spill sideways (a figure under End), or, one
 * that already scrolls, leave something lower below its fold (Resume on the
 * row it doesn't show), it keeps its width. The banners' CSS reads it on its side only, and adds the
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
/** ResizeObservers the page made, by what each watches: `resized()` calls them all, `resized(el)` those watching `el`. */
const observed = new Map<Element, Set<() => void>>()
const watched: Element[] = []
class Watcher {
  constructor(private readonly fn: () => void) {}
  observe(el: Element) {
    if (!observed.has(el)) observed.set(el, new Set())
    observed.get(el)!.add(this.fn)
    watched.push(el)
  }
  unobserve() {}
  disconnect() {
    for (const fns of observed.values()) fns.delete(this.fn)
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
const resized = (...only: Element[]) =>
  act(async () => {
    const fns = new Set<() => void>()
    for (const [el, set] of observed) if (!only.length || only.includes(el)) set.forEach((fn) => fns.add(fn))
    fns.forEach((fn) => fn())
  })

/** Boxes fed in: left and right, and where an element's foot is (as the room puts it: `bottom()`), else 0. */
const boxes = new WeakMap<Element, { left: number; right: number; bottom?: () => number }>()
const real = Element.prototype.getBoundingClientRect
let root: Root
let host: HTMLElement
beforeEach(() => {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const b = boxes.get(this) ?? { left: 0, right: 0 }
    const bottom = b.bottom?.() ?? 0
    return { left: b.left, right: b.right, top: 0, bottom, x: b.left, y: 0, width: b.right - b.left, height: bottom, toJSON() {} } as DOMRect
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

/** A banner on the page: its contents `tall` px high with the room (while `grows()` says so) and `plain` without. */
function banner(cls: string, shape: { plain: number; tall: number; grows?: () => boolean }) {
  const el = document.body.appendChild(document.createElement('div'))
  el.className = cls
  const grows = shape.grows ?? (() => true)
  Object.defineProperty(el, 'offsetWidth', { value: 300, configurable: true })
  Object.defineProperty(el, 'scrollHeight', { get: () => (room(el) && grows() ? shape.tall : shape.plain), configurable: true })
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
    // Nothing is left watching the page: a resize after it would give the banner the room again.
    expect(observed.get(document.body)?.size ?? 0).toBe(0)
    await resized(document.body)
    await frame()
    expect(room(chip)).toBe('')
    root = createRoot(host)
  })

  it('only where it costs a banner nothing, each on its own; one that gave it up keeps main’s width until the page changes', async () => {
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

    // What is in the recording banner changes (a longer line), and now it would spill: it gives the room up.
    let spills = true
    Object.defineProperty(chip, 'scrollWidth', { get: () => 300 + (room(chip) && spills ? 24 : 0), configurable: true })
    chip.appendChild(document.createTextNode('Recording pauses while the phone is locked'))
    await frame()
    expect(room(chip)).toBe('')

    // One way: the line shortens again, and it would fit, but a change of what is in it
    // never gives the room back (no banner snapping wider and narrower as figures change).
    spills = false
    chip.appendChild(document.createTextNode('.'))
    await frame()
    expect(room(chip)).toBe('')
    // Nor do the buttons resizing with their room unchanged (a label's text arriving).
    await resized(rail, ...rail.children)
    await frame()
    expect(room(chip)).toBe('')

    // The page changes size (only its width: the buttons as they were): weighed afresh.
    await resized(document.body)
    await frame()
    expect(room(chip)).toBe('110px')
    expect(room(panel)).toBe('')

    // So do the columns.
    layOut(rail, 2)
    await resized()
    await frame()
    expect(room(chip)).toBe('160px')
    await act(async () => root.unmount())
    expect(room(chip)).toBe('')
    expect(room(panel)).toBe('')
    root = createRoot(host)
  })

  it('a change of the columns starts afresh: one that gave up three columns’ room may take two’s', async () => {
    await render()
    const rail = host.querySelector('.map-rail.right')!
    layOut(rail, 2)
    // A line taller with three columns' room (160 px), not with two's (110).
    const panel = banner('nav-panel', { plain: 140, tall: 172 })
    Object.defineProperty(panel, 'scrollHeight', { get: () => (room(panel) === '160px' ? 172 : 140), configurable: true })
    await resized()
    await frame()
    expect(room(panel)).toBe('')
    // Only the buttons resized (the page as it was).
    layOut(rail, 3)
    await resized(rail, ...rail.children)
    await frame()
    expect(room(panel)).toBe('110px')
  })

  it('a change of width alone is weighed again, across 480 px both ways', async () => {
    await render()
    const rail = host.querySelector('.map-rail.right')!
    layOut(rail, 3)
    // Under 480 px the CSS doesn't read the room, so it costs nothing there; at 480 and over it would
    // push the paused banner's Stop below its fold.
    let wide = false
    const chip = banner('track-chip', { plain: 120, tall: 160, grows: () => wide })
    await resized()
    await frame()
    expect(room(chip)).toBe('110px')
    // Wider than 480 with the buttons unchanged: only the page resized.
    wide = true
    await resized(document.body)
    await frame()
    expect(room(chip)).toBe('')
    // And back under 480: afresh, it costs nothing again.
    wide = false
    await resized(document.body)
    await frame()
    expect(room(chip)).toBe('110px')
    wide = true
    await resized(document.body)
    await frame()
    expect(room(chip)).toBe('')
  })

  it('the root’s text size and look start afresh; anything else there only weighs again what holds the room', async () => {
    const top = document.documentElement
    try {
      await render()
      const rail = host.querySelector('.map-rail.right')!
      layOut(rail, 3)
      // Taller with the room until `fits` says otherwise (as a smaller text size or another look would).
      let fits = false
      const chip = banner('track-chip', { plain: 120, tall: 150, grows: () => !fits })
      await resized()
      await frame()
      expect(room(chip)).toBe('')
      // It would fit now, but what changes on the root is the navigation panel's foot (a variable
      // there): not afresh, so it stays given up.
      fits = true
      top.style.setProperty('--nav-panel-bottom', '220px')
      await frame()
      expect(room(chip)).toBe('')
      // The text size changes: afresh, and it fits.
      top.style.setProperty('--text-scale', '0.9')
      await frame()
      expect(room(chip)).toBe('110px')
      // It no longer would; a change of size gives it up again.
      fits = false
      await resized(document.body)
      await frame()
      expect(room(chip)).toBe('')
      // The look changes (Sunlight's edges are thicker), and only that: afresh.
      fits = true
      top.setAttribute('data-theme', 'sunlight')
      await frame()
      expect(room(chip)).toBe('110px')
      // And the keyboard's classes.
      fits = false
      await resized(document.body)
      await frame()
      fits = true
      top.classList.add('keyboard-open')
      await frame()
      expect(room(chip)).toBe('110px')
      // The navigation panel's foot moves, and with the room the banner would now be taller: weighed
      // again, it gives the room up.
      fits = false
      top.style.setProperty('--nav-panel-bottom', '240px')
      await frame()
      expect(room(chip)).toBe('')
      // And once more, with the look as it was since the keyboard came: not afresh, so it stays given up.
      fits = true
      top.style.setProperty('--nav-panel-bottom', '260px')
      await frame()
      expect(room(chip)).toBe('')
    } finally {
      for (const name of ['--nav-panel-bottom', '--text-scale']) top.style.removeProperty(name)
      top.removeAttribute('data-theme')
      top.classList.remove('keyboard-open')
    }
  })

  it('the buttons resizing with their room unchanged weigh the banners again, not afresh', async () => {
    await render()
    const rail = host.querySelector('.map-rail.right')!
    layOut(rail, 3)
    let grows = false
    const chip = banner('track-chip', { plain: 120, tall: 150, grows: () => grows })
    await resized()
    await frame()
    expect(room(chip)).toBe('110px')
    // Something the banner's own watchers don't see (its font arriving) and the buttons resize, their
    // room as it was: weighed again, the banner would be taller with it, so it gives it up.
    grows = true
    await resized(rail, ...rail.children)
    await frame()
    expect(room(chip)).toBe('')
  })

  it('a banner that already scrolls takes the room only where nothing in it ends lower below its fold', async () => {
    await render()
    const rail = host.querySelector('.map-rail.right')!
    layOut(rail, 3)
    // Paused, large text, a short screen: the recording banner's contents are 200 px either way, 120 of them shown.
    const chip = banner('track-chip', { plain: 200, tall: 200 })
    chip.style.overflowY = 'auto'
    Object.defineProperty(chip, 'clientHeight', { value: 120, configurable: true })
    const resume = chip.appendChild(document.createElement('button'))
    const stop = chip.appendChild(document.createElement('button'))
    // Stop is 30 px below the fold either way; Resume on the row the banner shows, until `drops`.
    let drops = false
    boxes.set(resume, { left: 0, right: 80, bottom: () => (room(chip) && drops ? 150 : 110) })
    boxes.set(stop, { left: 0, right: 80, bottom: () => 150 })
    await resized()
    await frame()
    expect(room(chip)).toBe('110px')
    // What is in it changes, and with the room Resume would drop to the row below the fold, though the
    // banner is no taller: it gives the room up.
    drops = true
    chip.appendChild(document.createTextNode(' '))
    await frame()
    expect(room(chip)).toBe('')
  })

  it('weighing it leaves a banner the person had scrolled where they left it', async () => {
    await render()
    const rail = host.querySelector('.map-rail.right')!
    layOut(rail, 3)
    // Paused while navigating, large text, a short screen (Chrome, 560x250): the recording banner shows
    // 21 px of contents 112 px tall, 90 with the room, where Resume would end 61 px below the fold
    // against 31: it keeps main's width.
    const chip = banner('track-chip', { plain: 112, tall: 90 })
    chip.style.overflowY = 'auto'
    Object.defineProperty(chip, 'clientHeight', { value: 21, configurable: true })
    // The browser holds the scroll within the contents as they are now, whenever it is read or set.
    let scrolled = 0
    const most = () => chip.scrollHeight - 21
    Object.defineProperty(chip, 'scrollTop', {
      get: () => (scrolled = Math.min(scrolled, most())),
      set: (px: number) => void (scrolled = Math.max(0, Math.min(px, most()))),
      configurable: true,
    })
    const resume = chip.appendChild(document.createElement('button'))
    const stop = chip.appendChild(document.createElement('button'))
    boxes.set(resume, { left: 0, right: 80, bottom: () => (room(chip) ? 82 : 52) - scrolled })
    boxes.set(stop, { left: 0, right: 80, bottom: () => (room(chip) ? 82 : 104) - scrolled })
    await resized()
    await frame()
    expect(room(chip)).toBe('')
    // Scrolled to its foot to reach Resume and Stop; then the page resizes, or the keyboard goes, and
    // the banner is weighed afresh: with the room on for a moment its scroll stopped 22 px short.
    chip.scrollTop = 1000
    expect(chip.scrollTop).toBe(91)
    await resized(document.body)
    await frame()
    expect(room(chip)).toBe('')
    expect(chip.scrollTop).toBe(91)
  })

  it('each part counts on its own, however deep: a figure ending lower inside a row End holds is no less', async () => {
    await render()
    const rail = host.querySelector('.map-rail.right')!
    layOut(rail, 3)
    // The navigation panel on a route, nested as NavPanel.tsx draws it, with the keyboard up leaving 110 px.
    const panel = banner('nav-panel', { plain: 140, tall: 140 })
    panel.style.overflowY = 'visible'
    const part = (parent: Element, cls: string, tag = 'div') =>
      parent.appendChild(Object.assign(document.createElement(tag), { className: cls }))
    const main = part(panel, 'nav-main')
    const figures = part(main, 'nav-figures')
    const distance = part(figures, 'nav-big', 'span')
    const eta = part(figures, 'nav-mid', 'span')
    eta.textContent = 'ETA 4 min'
    const end = part(main, 'btn nav-end', 'button')
    const sub = part(panel, 'nav-sub')
    const buttons = part(panel, 'nav-buttons')
    const route = [0, 1, 2].map(() => part(buttons, 'btn', 'button'))
    // With the room the ETA wraps under the distance, ending 8 px below the screen's foot where it showed
    // whole; End keeps its row's foot (9 px below either way), so the row, the panel and its height are
    // as they were, and only the ETA itself says the room costs something.
    let wraps = false
    const lower = (px: number) => () => (room(panel) && wraps ? px + 10 : px)
    for (const [el, bottom] of [
      [main, () => 119],
      [figures, lower(108)],
      [distance, () => 100],
      [eta, lower(108)],
      [end, () => 119],
      [sub, () => 140],
      [buttons, () => 190],
      ...route.map((b) => [b, () => 190] as const),
    ] as const)
      boxes.set(el, { left: 0, right: 80, bottom })
    const tall = Object.getOwnPropertyDescriptor(window, 'innerHeight')!
    try {
      Object.defineProperty(window, 'innerHeight', { value: 110, configurable: true })
      await resized()
      await frame()
      expect(room(panel)).toBe('110px')
      // The ETA's figure changes, and with the room it would now wrap: the panel gives the room up.
      wraps = true
      eta.firstChild!.textContent = 'ETA 12 min'
      await frame()
      expect(room(panel)).toBe('')
    } finally {
      Object.defineProperty(window, 'innerHeight', tall)
    }
  })

  it('weighs a banner by its height, its sideways spill and how far each part ends below the fold, a line cut with "…" left out', () => {
    const shape = (height: number, spill: number, under: number[] = [0, 0]) => ({ height, spill, under })
    expect(roomFits(shape(120, 0), shape(120, 0))).toBe(true)
    expect(roomFits(shape(120, 0), shape(120.4, 0.4, [0, 0.4]))).toBe(true)
    expect(roomFits(shape(120, 0), shape(148, 0))).toBe(false)
    expect(roomFits(shape(120, 0), shape(120, 18))).toBe(false)
    // Spilling no further than it already did without the room is no worse.
    expect(roomFits(shape(120, 30), shape(120, 30))).toBe(true)
    // A part that showed whole and now is cut by the fold (Resume, 20 px), or that was 30 px below it and is now 60.
    expect(roomFits(shape(200, 0, [0, 0]), shape(200, 0, [0, 20]))).toBe(false)
    expect(roomFits(shape(200, 0, [0, 30]), shape(200, 0, [0, 60]))).toBe(false)
    // As far below as before, or less, is no worse.
    expect(roomFits(shape(200, 0, [0, 30]), shape(200, 0, [0, 30]))).toBe(true)
    expect(roomFits(shape(200, 0, [10, 30]), shape(190, 0, [0, 0]))).toBe(true)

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
    expect(bannerShape(panel)).toEqual({ height: 96, spill: 20, under: [0, 0] })
    panel.remove()

    // The fold: the foot of what a banner that scrolls shows, from its top (a part scrolled away counted
    // where it would be at the top), or of the screen, whichever is higher.
    const chip = document.body.appendChild(document.createElement('div'))
    chip.style.overflowY = 'auto'
    const parts = [0, 1, 2].map(() => chip.appendChild(document.createElement('button')))
    const foot = [110, 140, 175]
    let scrolled = 0
    boxes.set(chip, { left: 0, right: 300, bottom: () => 100 })
    parts.forEach((part, i) => boxes.set(part, { left: 0, right: 80, bottom: () => foot[i] - scrolled }))
    Object.defineProperty(chip, 'clientTop', { value: 1 })
    Object.defineProperty(chip, 'clientHeight', { value: 120 })
    Object.defineProperty(chip, 'scrollTop', { get: () => scrolled })
    expect(bannerShape(chip).under).toEqual([0, 19, 54])
    scrolled = 30
    expect(bannerShape(chip).under).toEqual([0, 19, 54])
    // A short screen's foot comes first; one that doesn't scroll has only the screen's.
    const tall = Object.getOwnPropertyDescriptor(window, 'innerHeight')!
    try {
      Object.defineProperty(window, 'innerHeight', { value: 112, configurable: true })
      scrolled = 0
      expect(bannerShape(chip).under).toEqual([0, 28, 63])
      chip.style.overflowY = 'visible'
      expect(bannerShape(chip).under).toEqual([0, 28, 63])
      Object.defineProperty(window, 'innerHeight', { value: 768, configurable: true })
      expect(bannerShape(chip).under).toEqual([0, 0, 0])
    } finally {
      Object.defineProperty(window, 'innerHeight', tall)
    }
    chip.remove()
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
