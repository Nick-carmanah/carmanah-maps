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
import { noteMayShow, wordsSpill, type ScreenBox } from '../src/lib/map-note'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
/** ResizeObservers the page made: `resized()` calls them all, as a change of size would. */
const watchers = new Set<() => void>()
vi.stubGlobal(
  'ResizeObserver',
  class {
    constructor(private readonly fn: () => void) {}
    observe() {
      watchers.add(this.fn)
    }
    unobserve() {}
    disconnect() {
      watchers.delete(this.fn)
    }
  },
)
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

  // Boxes measured in headless Chrome at the sizes and states the review named
  // (the map's box, the note's box; crosshair 44 px in the middle of the map).
  const MEASURED: { name: string; map: ScreenBox; note: ScreenBox; clear: boolean }[] = [
    { name: '844 × 390, a route list docked', map: box(0, 53, 844, 222), note: box(8, 126, 580, 180), clear: false },
    { name: '375 × 553, a route list docked', map: box(0, 61, 375, 336), note: box(8, 202, 239, 294), clear: false },
    { name: '320 × 568, a route list docked', map: box(0, 61, 320, 315), note: box(8, 181, 184, 273), clear: false },
    { name: '320 × 460, the credits open', map: box(0, 53, 320, 395), note: box(8, 130, 184, 222), clear: false },
    { name: '568 × 320, the credits open', map: box(72, 53, 568, 320), note: box(80, 149, 458, 203), clear: false },
    { name: '375 × 553, nothing open', map: box(0, 61, 375, 488), note: box(8, 354, 239, 446), clear: true },
    { name: '844 × 390, nothing open', map: box(72, 53, 844, 390), note: box(80, 290, 708, 344), clear: true },
  ]
  function box(left: number, top: number, right: number, bottom: number): ScreenBox {
    return { left, top, right, bottom }
  }

  it.each(MEASURED)('$name: shown only when clear of the crosshair', ({ map, note, clear }) => {
    expect(noteMayShow(note, map, false)).toBe(clear)
  })

  it('a word wider than its box: the note waits, wherever it is', () => {
    const { map, note } = MEASURED.find((m) => m.clear)!
    expect(noteMayShow(note, map, true)).toBe(false)
    expect(wordsSpill({ scrollWidth: 130, clientWidth: 112 })).toBe(true)
    expect(wordsSpill({ scrollWidth: 112, clientWidth: 112 })).toBe(false)
    expect(wordsSpill(null)).toBe(false)
  })

  it('8 px is as near as it comes: 7 px below the crosshair waits, 8 px shows', () => {
    const map = box(0, 0, 400, 400) // crosshair 178 to 222
    expect(noteMayShow(box(8, 229, 300, 280), map, false)).toBe(false)
    expect(noteMayShow(box(8, 230, 300, 280), map, false)).toBe(true)
    // Beside it, at the same height, 8 px off: shows.
    expect(noteMayShow(box(8, 180, 170, 230), map, false)).toBe(true)
  })

  it('on the page: waits while a docked list or open credits lift it near the crosshair, and comes back when they go', async () => {
    const boxes = new Map<string, ScreenBox>()
    const real = Element.prototype.getBoundingClientRect
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const b = [...boxes].find(([cls]) => this.classList.contains(cls))?.[1] ?? box(0, 0, 0, 0)
      return { ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON() {} } as DOMRect
    }
    try {
      const plain = MEASURED.find((m) => m.name === '375 × 553, nothing open')!
      const docked = MEASURED.find((m) => m.name === '375 × 553, a route list docked')!
      const stage = host.appendChild(document.createElement('div'))
      stage.className = 'map-stage'
      const stageRoot = createRoot(stage)
      boxes.set('map-stage', plain.map).set('map-note', plain.note)
      await act(async () => stageRoot.render(buttons(true)))
      const slot = () => stage.querySelector('.map-note')!
      expect(slot().classList.contains('waits')).toBe(false)

      // A route list docks: the map shortens, the note is lifted to the crosshair.
      boxes.set('map-stage', docked.map).set('map-note', docked.note)
      await resized()
      expect(slot().classList.contains('waits')).toBe(true)
      expect(slot().getAttribute('aria-hidden')).toBe('true')
      // Still in its place (unseen), so nothing else moves.
      expect(slot().nextElementSibling!.className).toBe('map-foot')

      // The list goes: it shows again.
      boxes.set('map-stage', plain.map).set('map-note', plain.note)
      await resized()
      expect(slot().classList.contains('waits')).toBe(false)

      // A word too wide for its box: it waits.
      const text = stage.querySelector('.map-hint-text')!
      Object.defineProperty(text, 'scrollWidth', { value: 130, configurable: true })
      Object.defineProperty(text, 'clientWidth', { value: 112, configurable: true })
      await resized()
      expect(slot().classList.contains('waits')).toBe(true)
      await act(async () => stageRoot.unmount())
    } finally {
      Element.prototype.getBoundingClientRect = real
    }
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
