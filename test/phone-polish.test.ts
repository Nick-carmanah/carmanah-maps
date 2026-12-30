// @vitest-environment jsdom
/**
 * Small things seen on phones (an Android emulator and an iPhone simulator):
 * nothing a finger is heading for moves when a note or a layer row comes or
 * goes. Where things sit is checked in pictures (docs/phone-ui/); here, what
 * puts them there.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LayerPanel from '../src/components/LayerPanel'
import MapButtons from '../src/components/MapButtons'
import { UnsavedHint } from '../src/components/MapNotice'
import { NOTE_KEEPS_OFF, noteMayShow, wordsSpill, type NotePlace, type ScreenBox } from '../src/lib/map-note'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
/** ResizeObservers the page made: `resized()` calls them all, as a change of size would. */
const watchers = new Set<() => void>()
class Watcher {
  constructor(private readonly fn: () => void) {}
  observe() {
    watchers.add(this.fn)
  }
  unobserve() {}
  disconnect() {
    watchers.delete(this.fn)
  }
}
vi.stubGlobal('ResizeObserver', Watcher)
const resized = () => act(async () => watchers.forEach((fn) => fn()))

let root: Root
let host: HTMLElement
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

describe('the "not saved" note on the map', () => {
  const buttons = (note: boolean) =>
    createElement(MapButtons, {
      map: null,
      locate: 'off',
      onLocate() {},
      onLayers() {},
      compassSlot: null,
      footSlot: null,
      note: note && createElement(UnsavedHint, { onSave() {}, onClose() {} }),
    })

  it('lies beside the buttons, over the scale bar, not under them: the buttons keep their places', async () => {
    await act(async () => root.render(buttons(false)))
    const rails = host.querySelector('.map-rails')!
    const shape = () => [...rails.children].map((c) => c.className)
    const without = shape()

    await act(async () => root.render(buttons(true)))
    const hint = host.querySelector('.map-hint')!
    // In the column beside the buttons, above the scale bar and credits…
    const slot = hint.parentElement!
    expect(slot.parentElement!.className).toBe('map-left')
    expect(slot.nextElementSibling!.className).toBe('map-foot')
    expect(slot.parentElement!.nextElementSibling!.className).toBe('map-rail right')
    // …so what sits beside the buttons is the same with it as without it.
    expect(shape()).toEqual(without)
    expect(host.querySelector('.map-rail.right .map-hint')).toBeNull()
  })

  // Boxes measured in headless Chrome at the sizes and states the reviews named
  // (CSS px): the map, the note, its words and buttons, and what else is on the
  // map near it. The crosshair is 44 px in the middle of the map.
  function box(left: number, top: number, right: number, bottom: number): ScreenBox {
    return { left, top, right, bottom }
  }
  const place = (map: ScreenBox, note: ScreenBox, parts: ScreenBox[] = [], others: ScreenBox[] = []): NotePlace => ({
    map,
    note,
    parts,
    others,
    wordsSpill: false,
  })
  const COORD_320 = box(8, 61, 312, 109)
  const MEASURED: { name: string; at: NotePlace; shows: boolean }[] = [
    { name: '844 × 390, a route list docked: at the crosshair', at: place(box(0, 53, 844, 222), box(8, 126, 580, 180)), shows: false },
    { name: '375 × 553, a route list docked: at the crosshair', at: place(box(0, 61, 375, 336), box(8, 202, 239, 294)), shows: false },
    { name: '320 × 568, a route list docked: at the crosshair', at: place(box(0, 61, 320, 315), box(8, 181, 184, 273)), shows: false },
    { name: '320 × 460, the credits open: at the crosshair', at: place(box(0, 53, 320, 395), box(8, 130, 184, 222)), shows: false },
    { name: '568 × 320, the credits open: at the crosshair', at: place(box(72, 53, 568, 320), box(80, 149, 458, 203)), shows: false },
    {
      // Clear of the crosshair, but over the coordinate bar, with its ✕ out of its box (under 3D).
      name: '320 × 460, a route list docked: over the coordinate bar, ✕ out of its box',
      at: place(
        box(0, 53, 320, 256),
        box(8, 62, 120, 188),
        [box(21, 68, 115, 136), box(21, 140, 92, 184), box(98, 140, 142, 184)],
        [COORD_320, box(128, 128, 184, 184)],
      ),
      shows: false,
    },
    {
      name: '320 × 460, recording: under the recording banner',
      at: place(
        box(0, 53, 320, 395),
        box(8, 261, 184, 353),
        [box(21, 266, 179, 300), box(58, 304, 129, 348), box(135, 304, 179, 348)],
        [COORD_320, box(256, 267, 312, 323), box(192, 267, 248, 323), box(8, 125, 248, 272)],
      ),
      shows: false,
    },
    {
      name: '640 × 360, navigating while recording: under the recording banner',
      at: place(
        box(72, 53, 640, 360),
        box(80, 260, 440, 314),
        [box(93, 270, 308, 304), box(314, 265, 385, 309), box(391, 265, 435, 309)],
        [box(126, 61, 586, 109), box(448, 292, 504, 348), box(80, 117, 568, 199), box(80, 205, 568, 292)],
      ),
      shows: false,
    },
    {
      // The note was up; then navigating, and the fix turned weak: the panel grew a line and
      // the banner below it moved down 18 px, the same size, over the note's words.
      name: '320 × 568, navigating while recording, a weak fix: the banner moved down over it',
      at: place(
        box(0, 61, 320, 503),
        box(8, 369, 248, 461),
        [box(21, 374, 243, 408), box(122, 412, 193, 456), box(199, 412, 243, 456)],
        [box(8, 69, 312, 117), box(256, 439, 312, 495), box(256, 375, 312, 431), box(256, 255, 312, 367), box(8, 125, 248, 225), box(8, 231, 248, 378)],
      ),
      shows: false,
    },
    {
      name: '320 × 568, Go to a position open with a position typed: over its buttons',
      at: place(
        box(0, 61, 320, 503),
        box(8, 369, 248, 461),
        [box(21, 374, 243, 408), box(122, 412, 193, 456), box(199, 412, 243, 456)],
        [box(8, 69, 312, 117), box(256, 439, 312, 495), box(256, 375, 312, 431), box(0, 0, 320, 430)],
      ),
      shows: false,
    },
    {
      name: '360 × 640, Go to a position open with a position typed: under it, clear',
      at: place(
        box(0, 61, 360, 575),
        box(8, 458, 288, 533),
        [box(21, 463, 283, 480), box(162, 484, 233, 528), box(239, 484, 283, 528)],
        [box(8, 69, 352, 117), box(296, 511, 352, 567), box(296, 447, 352, 503), box(0, 0, 360, 430)],
      ),
      shows: true,
    },
    {
      name: '640 × 360, recording: the banner above it, clear',
      at: place(
        box(72, 53, 640, 360),
        box(80, 260, 440, 314),
        [box(93, 270, 308, 304), box(314, 265, 385, 309), box(391, 265, 435, 309)],
        [box(126, 61, 586, 109), box(448, 292, 504, 348), box(80, 125, 568, 212)],
      ),
      shows: true,
    },
    {
      name: '320 × 460, nothing open',
      at: place(
        box(0, 53, 320, 395),
        box(8, 261, 184, 353),
        [box(21, 266, 179, 300), box(58, 304, 129, 348), box(135, 304, 179, 348)],
        [COORD_320, box(256, 267, 312, 323), box(192, 267, 248, 323)],
      ),
      shows: true,
    },
    { name: '375 × 553, nothing open', at: place(box(0, 61, 375, 488), box(8, 354, 239, 446)), shows: true },
    { name: '844 × 390, nothing open', at: place(box(72, 53, 844, 390), box(80, 290, 708, 344)), shows: true },
  ]

  it.each(MEASURED)('$name: shows only if all of it is on the map and usable', ({ at, shows }) => {
    expect(noteMayShow(at)).toBe(shows)
  })

  it('each rule on its own: the coordinate bar, a button out of its box, the map’s edge, the crosshair, a word', () => {
    const docked = MEASURED.find((m) => m.name.startsWith('320 × 460, a route list docked: over'))!.at
    // Without the coordinate bar it still waits: its ✕ is out of its box.
    expect(noteMayShow({ ...docked, others: [] })).toBe(false)
    // With its buttons inside it, still waits: over the coordinate bar.
    expect(noteMayShow({ ...docked, parts: [] })).toBe(false)
    expect(noteMayShow({ ...docked, parts: [], others: [] })).toBe(true)
    // Not wholly on the map (under the top bar): waits.
    expect(noteMayShow({ ...docked, parts: [], others: [], map: box(0, 100, 320, 256) })).toBe(false)
    // 8 px is as near the crosshair as it comes.
    const map = box(0, 0, 400, 400) // crosshair 178 to 222
    expect(noteMayShow(place(map, box(8, 229, 300, 280)))).toBe(false)
    expect(noteMayShow(place(map, box(8, 230, 300, 280)))).toBe(true)
    expect(noteMayShow(place(map, box(8, 180, 170, 230)))).toBe(true)
    // A word wider than its box.
    expect(noteMayShow({ ...place(map, box(8, 230, 300, 280)), wordsSpill: true })).toBe(false)
    expect(wordsSpill({ scrollWidth: 130, clientWidth: 112 })).toBe(true)
    expect(wordsSpill({ scrollWidth: 112, clientWidth: 112 })).toBe(false)
    expect(wordsSpill(null)).toBe(false)
  })

  it('keeps off the coordinate bar, the map’s buttons, the recording banner, the navigation panel and the search sheet', () => {
    for (const what of ['.coord-bar', '.map-rail.right > *', '.track-chip', '.nav-panel', '.coord-sheet']) expect(NOTE_KEEPS_OFF).toContain(what)
  })

  it('a waiting note is unseen: phone-ui.css hides it', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync('src/phone-ui.css', 'utf8')
    const at = css.indexOf('\n.map-note.waits {')
    expect(at).toBeGreaterThan(-1)
    expect(css.slice(at, css.indexOf('}', at))).toMatch(/visibility:\s*hidden/)
  })

  it('on the page: waits while something lifts it near the crosshair or lies over it (moved or not), says so, and comes back when it goes', async () => {
    const boxes = new Map<string, ScreenBox>()
    const real = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const b = [...boxes].find(([cls]) => this.classList.contains(cls))?.[1] ?? box(0, 0, 0, 0)
      return { ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON() {} } as DOMRect
    }
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0) as unknown as number)
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id))
    const waits: boolean[] = []
    try {
      const app = host.appendChild(document.createElement('div'))
      app.className = 'app'
      const stage = app.appendChild(document.createElement('div'))
      stage.className = 'map-stage'
      const stageRoot = createRoot(stage)
      const plain = place(box(0, 61, 375, 488), box(8, 354, 239, 446))
      const docked = place(box(0, 61, 375, 336), box(8, 202, 239, 294))
      boxes.set('map-stage', plain.map).set('map-note', plain.note)
      await act(async () =>
        stageRoot.render(createElement(MapButtons, { ...buttons(true).props, onNoteWaits: (w: boolean) => void waits.push(w) })),
      )
      const slot = () => stage.querySelector('.map-note')!
      expect(slot().classList.contains('waits')).toBe(false)
      expect(waits).toEqual([false])

      // A route list docks: the map shortens, the note is lifted to the crosshair.
      boxes.set('map-stage', docked.map).set('map-note', docked.note)
      await resized()
      expect(slot().classList.contains('waits')).toBe(true)
      expect(slot().getAttribute('aria-hidden')).toBe('true')
      expect(waits.at(-1)).toBe(true)
      // Still in its place (unseen), so nothing else moves.
      expect(slot().nextElementSibling!.className).toBe('map-foot')

      // The list goes: it shows again.
      boxes.set('map-stage', plain.map).set('map-note', plain.note)
      await resized()
      expect(slot().classList.contains('waits')).toBe(false)
      expect(waits.at(-1)).toBe(false)

      // The recording banner comes, over it: it waits, without anything changing size.
      const banner = app.appendChild(document.createElement('div'))
      banner.className = 'track-chip'
      boxes.set('track-chip', box(8, 300, 248, 380))
      await act(async () => void (await new Promise((r) => setTimeout(r, 20))))
      expect(slot().classList.contains('waits')).toBe(true)
      // It goes: back.
      banner.remove()
      boxes.delete('track-chip')
      await act(async () => void (await new Promise((r) => setTimeout(r, 20))))
      expect(slot().classList.contains('waits')).toBe(false)

      const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))
      const top = document.documentElement
      // The banner up and clear of it; then the navigation panel above grows (a line
      // for a weak fix) and the banner moves down over the note without changing size
      // (NavPanel.tsx moves it by a variable on the root). Nothing changed size and
      // nothing came or went, yet it waits at once.
      host.querySelector('.app')!.appendChild(banner)
      boxes.set('track-chip', box(8, 213, 248, 300))
      await settle()
      expect(slot().classList.contains('waits')).toBe(false)
      boxes.set('track-chip', box(8, 300, 248, 387))
      await act(async () => top.style.setProperty('--nav-panel-bottom', '306px'))
      expect(slot().classList.contains('waits')).toBe(true)
      expect(waits.at(-1)).toBe(true)
      // The panel shrinks again: the banner back up, the note back.
      boxes.set('track-chip', box(8, 213, 248, 300))
      await act(async () => top.style.setProperty('--nav-panel-bottom', '219px'))
      expect(slot().classList.contains('waits')).toBe(false)
      banner.remove()
      boxes.delete('track-chip')
      await settle()

      // "Go to a position" opens above it, clear; the keyboard goes down and the
      // sheet moves over it (src/lib/keyboard-fit.ts: the root's class): it waits.
      const sheet = host.querySelector('.app')!.appendChild(document.createElement('div'))
      sheet.className = 'coord-sheet'
      top.classList.add('keyboard-open')
      boxes.set('coord-sheet', box(0, 0, 375, 300))
      await settle()
      expect(slot().classList.contains('waits')).toBe(false)
      boxes.set('coord-sheet', box(0, 61, 375, 430))
      await act(async () => void top.classList.remove('keyboard-open'))
      expect(slot().classList.contains('waits')).toBe(true)
      sheet.remove()
      boxes.delete('coord-sheet')
      await settle()
      expect(slot().classList.contains('waits')).toBe(false)

      // A word too wide for its box: it waits.
      const text = stage.querySelector('.map-hint-text')!
      Object.defineProperty(text, 'scrollWidth', { value: 130, configurable: true })
      Object.defineProperty(text, 'clientWidth', { value: 112, configurable: true })
      await resized()
      expect(slot().classList.contains('waits')).toBe(true)
      await act(async () => stageRoot.unmount())
      // Gone with the note: nothing waits any more.
      expect(waits.at(-1)).toBe(false)
    } finally {
      Element.prototype.getBoundingClientRect = real
      document.documentElement.style.removeProperty('--nav-panel-bottom')
      document.documentElement.classList.remove('keyboard-open')
      vi.unstubAllGlobals()
      vi.stubGlobal('ResizeObserver', Watcher)
    }
  })
})

describe('the mark on More: the view isn’t saved and its note has no room', () => {
  it('a dot on More, its words in the button’s name, and under Offline maps; never with a download’s badge', async () => {
    const { default: ToolBar } = await import('../src/components/ToolBar')
    const { moreRows, UNSAVED_WORDS } = await import('../src/lib/toolbar')
    const bar = (unsaved: boolean, download = '') =>
      createElement(ToolBar, {
        measuring: false, track: 'idle', trackElapsed: '0:00', navigating: false, download, unsaved,
        onMark() {}, onMeasure() {}, onTrack() {}, onGoTo() {}, onMore() {},
      })
    const more = () => host.querySelector('[data-ctl=bar-more]')!
    await act(async () => root.render(bar(false)))
    const plain = more().getBoundingClientRect()
    expect(more().querySelector('.bar-mark')).toBeNull()
    expect(more().getAttribute('aria-label')).toBe('More tools')

    await act(async () => root.render(bar(true)))
    expect(more().querySelector('.bar-mark')).not.toBeNull()
    expect(more().getAttribute('aria-label')).toBe(`More tools. ${UNSAVED_WORDS}: Offline maps is here`)
    // Over the corner (absolute, toolbar.css): the button is the same size.
    expect(more().getBoundingClientRect()).toEqual(plain)

    // A download under way: its badge, not the dot.
    await act(async () => root.render(bar(true, '45%')))
    expect(more().querySelector('.bar-mark')).toBeNull()
    expect(more().querySelector('.bar-badge')!.textContent).toBe('45%')

    const offline = (unsaved: boolean, download = '') =>
      moreRows({ actions: new Proxy({}, { get: () => () => {} }) as never, gpsTools: [], download, unsaved }).find((r) => r.key === 'offline')!.note
    expect(offline(true)).toBe(UNSAVED_WORDS)
    expect(offline(false)).toBeUndefined()
    expect(offline(true, '45%')).toBe('Saving a map now: 45%')
  })

  it('the dot is drawn over the corner, so no button moves (toolbar.css)', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync('src/components/toolbar.css', 'utf8')
    const at = css.indexOf('\n.bar-mark {')
    expect(at).toBeGreaterThan(-1)
    expect(css.slice(at, css.indexOf('}', at))).toMatch(/position:\s*absolute/)
  })
})

describe('Layers: switching Live BC fires or Fire perimeters on or off moves no other row', () => {
  const onEarlierDay = vi.fn()
  const onToggleLivePerimeters = vi.fn()
  const panel = (liveEnabled: boolean, livePerimetersEnabled = true) =>
    createElement(LayerPanel, {
      currentMap: null,
      liveEnabled,
      liveFetchedAt: null,
      liveRefreshing: false,
      onToggleLive() {},
      onRefreshLive() {},
      livePerimetersEnabled,
      onToggleLivePerimeters,
      earlierDays: ['2026-12-27', '2026-12-26'],
      earlierDay: null,
      onEarlierDay,
      gridOn: false,
      onToggleGrid() {},
      basemap: 'streets',
      satelliteOk: true,
      onSetBasemap() {},
      onClose() {},
      myData: null,
      hasMyData: true,
    })
  const rows = () =>
    [...host.querySelectorAll('.layer-panel .layer-row')].map((r) => r.querySelector('.name')?.firstChild?.textContent?.trim())
  const perimeters = () =>
    [...host.querySelectorAll<HTMLInputElement>('.layer-row input')].find((i) => i.closest('.layer-row')!.textContent!.includes('Fire perimeters'))!
  /** The earlier days' buttons, newest first, as given. */
  const day = (n: number) => host.querySelectorAll<HTMLButtonElement>('.earlier-days button[aria-label^="Edge on "]')[n]
  /** A tap, as the browser gives it: none on a control that is disabled. */
  const click = (el: HTMLElement) => act(async () => el.click())

  beforeEach(() => vi.clearAllMocks())

  it('Live BC fires: the same rows, in the same order, off and on', async () => {
    await act(async () => root.render(panel(false)))
    const off = rows()
    expect(off).toContain('Fire perimeters')
    expect(off).toContain('Edge on an earlier day')
    await act(async () => root.render(panel(true)))
    expect(rows()).toEqual(off)
  })

  it('with the fires off, the rows under them are there but greyed and can’t be changed', async () => {
    await act(async () => root.render(panel(false)))
    expect(perimeters().disabled).toBe(true)
    expect(perimeters().closest('.layer-row')!.classList.contains('off')).toBe(true)
    expect(day(0).disabled).toBe(true)
    await click(perimeters())
    await click(day(0))
    expect(onToggleLivePerimeters).not.toHaveBeenCalled()
    expect(onEarlierDay).not.toHaveBeenCalled()
  })

  it('with the fires on, Fire perimeters switches and an earlier day can be picked (and only with the perimeters on)', async () => {
    await act(async () => root.render(panel(true)))
    expect(perimeters().disabled).toBe(false)
    expect(perimeters().closest('.layer-row')!.classList.contains('off')).toBe(false)
    await click(perimeters())
    expect(onToggleLivePerimeters).toHaveBeenCalledTimes(1)
    await click(day(1))
    expect(onEarlierDay).toHaveBeenCalledWith('2026-12-26')

    // Perimeters off: the earlier day's row stays, greyed.
    await act(async () => root.render(panel(true, false)))
    expect(rows()).toContain('Edge on an earlier day')
    expect(day(1).disabled).toBe(true)
    expect(day(1).closest('.layer-row')!.classList.contains('off')).toBe(true)
  })

  it('a day picked, then the fires off: the greyed row says nothing is drawn, not which edges are', async () => {
    const picked = { day: '2026-12-26', fetchedAt: Date.UTC(2026, 11, 26, 22) }
    const meta = () => host.querySelector('.earlier-row .meta')!.textContent!
    await act(async () => root.render(createElement(LayerPanel, { ...panel(true).props, earlierDay: picked })))
    expect(meta()).toMatch(/^Dashed: the edge on .*\. Solid: /)
    await act(async () => root.render(createElement(LayerPanel, { ...panel(false).props, earlierDay: picked })))
    expect(meta()).toMatch(/ picked: drawn with Live BC fires and Fire perimeters on\.$/)
    expect(meta()).not.toMatch(/Dashed|Solid/)
    await act(async () => root.render(panel(false)))
    expect(meta()).toBe('Drawn with Live BC fires and Fire perimeters on.')
  })
})

describe('Offline maps → Download an area', () => {
  it('says the second choice is an area the person drew, not where they are', async () => {
    const { DOWNLOAD_CHOICES } = await import('../src/components/OfflineMapsSheet')
    expect(DOWNLOAD_CHOICES.map(([, label]) => label)).toEqual(['A fire', 'A drawn area', 'This view'])
    expect(DOWNLOAD_CHOICES.find(([choice]) => choice === 'area')![1]).not.toMatch(/\bmy\b/i)
  })
})

describe('My Maps while a track is recording', () => {
  const myMaps = (track: { phase: 'recording' | 'paused' | 'review'; recovered?: boolean; distanceM: number } | null, onBackToTrack = vi.fn()) =>
    import('../src/components/MapsLibrary').then(({ default: MyMaps }) =>
      createElement(MyMaps, {
        ownerId: 'u1',
        maps: [],
        currentFolder: '',
        storageBackend: 'opfs',
        current: { kind: 'base' },
        basemap: 'streets',
        satelliteOk: true,
        onSetBasemap() {},
        onOpen() {},
        onImportFiles() {},
        onScanQr() {},
        onImportUrl() {},
        onUpdate() {},
        onRemove: async () => {},
        readOriginal: async () => null,
        onShare() {},
        onSharpen() {},
        onOfflineAreas() {},
        track,
        onBackToTrack,
      }),
    )
  const row = () => host.querySelector<HTMLButtonElement>('.my-maps-track')

  it('says so at the top, with how far it has gone, and one tap goes back to it', async () => {
    const back = vi.fn()
    const el = await myMaps({ phase: 'recording', distanceM: 1234 }, back)
    await act(async () => root.render(el))
    expect(row()!.textContent).toBe('Recording a track · 1.23 kmBack to it ›')
    expect(row()!.querySelector('.rec-dot')).not.toBeNull()
    // Under the header, above the list, so it is in view however far the list is scrolled.
    expect(row()!.previousElementSibling!.className).toBe('my-maps-header')
    await act(async () => row()!.click())
    expect(back).toHaveBeenCalledTimes(1)
  })

  it('a paused, unsaved or brought-back track is said too; with none, nothing', async () => {
    await act(async () => root.render(await myMaps({ phase: 'paused', distanceM: 40 })))
    expect(row()!.textContent).toMatch(/^Track paused · 40 m/)
    expect(row()!.querySelector('.rec-dot')).toBeNull()
    await act(async () => root.render(await myMaps({ phase: 'paused', recovered: true, distanceM: 40 })))
    expect(row()!.textContent).toMatch(/^Track not finished · 40 m/)
    await act(async () => root.render(await myMaps({ phase: 'review', distanceM: 40 })))
    expect(row()!.textContent).toMatch(/^Track stopped, not saved · 40 m/)
    await act(async () => root.render(await myMaps(null)))
    expect(row()).toBeNull()
  })
})

describe('the Mark sheet’s types', () => {
  it('show one scroll bar, the sheet’s own: the phone’s is hidden there', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync('src/components/toolbar.css', 'utf8')
    const rule = (selector: string) => {
      const at = css.indexOf(`\n${selector} {`)
      return at < 0 ? '' : css.slice(at, css.indexOf('}', at))
    }
    expect(rule('.mark-body')).toMatch(/scrollbar-width:\s*none/)
    expect(rule('.mark-body::-webkit-scrollbar')).toMatch(/display:\s*none/)
    // The sheet's own bar is still drawn.
    expect(rule('.mark-scrollbar')).toMatch(/position:\s*absolute/)
  })
})
