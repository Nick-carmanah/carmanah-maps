// @vitest-environment jsdom
/**
 * "No map saved here" (src/lib/no-map.ts, components/MapNotice.tsx): said on
 * the map when the view has no base map to draw, with a way to the nearest
 * saved area and to Offline maps; never while tiles are still loading, nor
 * over an imported map. And the quiet "not saved" line while there is signal.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NoMapCard, UnsavedHint } from '../src/components/MapNotice'
import {
  BasemapWatch,
  HINT_MIN_ZOOM,
  mapNotice,
  metresToBox,
  movedEnough,
  roughDistance,
  roundDistance,
  tileAt,
  unsavedHint,
  viewTiles,
  type NoticeInput,
  type SavedArea,
} from '../src/lib/no-map'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// A made-up fire area near Vanderhoof, saved from zoom 6 to 14.
const FIRE: SavedArea = { id: 'made-up-fire', name: 'Made-up fire', bbox: [-124.4, 53.9, -123.6, 54.3], minzoom: 6, maxzoom: 14 }
const INSIDE: [number, number] = [-124.0, 54.1]
const OUTSIDE: [number, number] = [-122.0, 54.1] // ~117 km east

/** The view around a point at a zoom, as MapView measures it. */
function view(center: [number, number], zoom: number) {
  const half = 360 / 2 ** zoom / 2
  return viewTiles({ west: center[0] - half, east: center[0] + half, south: center[1] - half / 2, north: center[1] + half / 2, center }, zoom)
}

const input = (over: Partial<NoticeInput>): NoticeInput => ({
  basemap: 'streets',
  cover: 'blank',
  center: OUTSIDE,
  zoom: 12,
  importedCovers: false,
  saved: [FIRE],
  why: 'offline',
  ...over,
})

describe('is the base map drawn in view?', () => {
  it('loading until its tiles have answered, drawn once one has loaded, blank when they failed', () => {
    const watch = new BasemapWatch()
    const v = view(OUTSIDE, 12)
    expect(v.z).toBe(12)
    expect(watch.cover(v)).toBe('loading')
    const [x, y] = v.tiles[0]
    watch.tileFailed(12, x, y, 'offline')
    expect(watch.cover(v)).toBe('blank')
    watch.tileLoaded(12, v.tiles[1][0], v.tiles[1][1])
    expect(watch.cover(v)).toBe('drawn')
  })

  it('a tile up to two zooms coarser the map still has counts as drawn (MapLibre draws it in place)', () => {
    const watch = new BasemapWatch()
    const v = view(INSIDE, 11)
    const [x, y] = tileAt(INSIDE[0], INSIDE[1], 9)
    watch.tileLoaded(9, x, y)
    for (const [tx, ty] of v.tiles) watch.tileFailed(11, tx, ty, 'offline')
    expect(watch.cover(v)).toBe('drawn')
  })

  it('a zoom-6 tile under a zoom-11 view is no map: a saved area’s whole zoom-6 tile reaches far past it', () => {
    const watch = new BasemapWatch()
    const v = view(OUTSIDE, 11)
    const [x, y] = tileAt(OUTSIDE[0], OUTSIDE[1], 6)
    watch.tileLoaded(6, x, y)
    for (const [tx, ty] of v.tiles) watch.tileFailed(11, tx, ty, 'offline')
    expect(watch.cover(v)).toBe('blank')
    // The same from what MapLibre says it is drawing.
    expect(watch.cover(v, [{ z: 6, x, y }])).toBe('blank')
  })

  it('goes by what MapLibre is drawing, when it can say: not tiles it has let go', () => {
    const watch = new BasemapWatch()
    const v = view(OUTSIDE, 12)
    const [x, y] = v.tiles[0]
    watch.tileLoaded(12, x, y) // seen once, since dropped by MapLibre
    watch.tileFailed(12, v.tiles[1][0], v.tiles[1][1], 'offline')
    expect(watch.cover(v)).toBe('drawn')
    expect(watch.cover(v, [])).toBe('blank')
    expect(watch.cover(v, [{ z: 12, x, y }])).toBe('drawn')
    // Zoomed out, children MapLibre keeps drawing count too.
    expect(watch.cover(view(OUTSIDE, 11), [{ z: 12, x, y }])).toBe('drawn')
  })

  it('a failed tile MapLibre is asking for again has nothing to draw yet', () => {
    const watch = new BasemapWatch()
    const v = view(OUTSIDE, 12)
    for (const [x, y] of v.tiles) watch.tileFailed(12, x, y, 'no-answer')
    const [x, y] = v.tiles[0]
    expect(watch.cover(v, [{ z: 12, x, y }])).toBe('blank')
    expect(watch.failedTiles()).toContainEqual({ z: 12, x, y })
  })

  it('past z14 the z14 tiles are drawn, enlarged', () => {
    expect(view(INSIDE, 17.4).z).toBe(14)
  })

  it('a base map that couldn’t start at all is blank everywhere, and says why', () => {
    const watch = new BasemapWatch()
    watch.sourceFailed('no-answer')
    expect(watch.cover(view(INSIDE, 12))).toBe('blank')
    expect(watch.why()).toBe('no-answer')
  })

  it('a tile that fails, then loads when signal is back, is drawn', () => {
    const watch = new BasemapWatch()
    const v = view(OUTSIDE, 12)
    for (const [x, y] of v.tiles) watch.tileFailed(12, x, y, 'no-answer')
    expect(watch.cover(v)).toBe('blank')
    watch.tileLoaded(12, v.tiles[0][0], v.tiles[0][1])
    expect(watch.cover(v)).toBe('drawn')
  })

  it('a view reaching the horizon is judged by its middle', () => {
    const wide = viewTiles({ west: -170, east: 170, south: -60, north: 70, center: INSIDE }, 12)
    expect(wide.tiles).toEqual([tileAt(INSIDE[0], INSIDE[1], 12)])
  })
})

describe('where the map is looking', () => {
  it('changes with a real move, not with a redraw in place (a GPS point, the blue dot)', () => {
    const here = { center: OUTSIDE, zoom: 12 }
    expect(movedEnough(here, { center: [OUTSIDE[0] + 0.00001, OUTSIDE[1]], zoom: 12 })).toBe(false)
    expect(movedEnough(here, { center: OUTSIDE, zoom: 12.01 })).toBe(false)
    expect(movedEnough(here, { center: [OUTSIDE[0] + 0.01, OUTSIDE[1]], zoom: 12 })).toBe(true)
    expect(movedEnough(here, { center: OUTSIDE, zoom: 12.5 })).toBe(true)
  })
})

describe('what the map says', () => {
  it('no signal, outside the saved area: no map saved here, with the nearest saved area', () => {
    const n = mapNotice(input({}))!
    expect(n.kind).toBe('no-map')
    expect(n.title).toBe('No map saved here')
    expect(n.text).toBe('No signal. Save an area when you have signal.')
    expect(n.kind === 'no-map' && n.nearest?.area.id).toBe('made-up-fire')
    expect(n.kind === 'no-map' && Math.round(n.nearest!.metres / 1000)).toBe(104)
  })

  it('the saved map still opening (the phone slow to read it): said as that, never "No map saved here" nor advice to save it; nothing once the map is drawn', () => {
    for (const cover of ['blank', 'loading'] as const) {
      const n = mapNotice(input({ cover, center: INSIDE, opening: 'map' }))!
      expect(n.kind).toBe('opening')
      expect(n.title).toBe('The saved map is still opening')
      expect(n.text).toBe('The phone is slow to read its saved maps. The map will show here as soon as they open.')
    }
    for (const opening of ['map', 'list'] as const) {
      expect(mapNotice(input({ cover: 'drawn', opening }))).toBeNull()
      expect(mapNotice(input({ basemap: 'satellite', opening }))).toBeNull()
      expect(mapNotice(input({ importedCovers: true, opening }))).toBeNull()
    }
  })

  it('while the list of saved maps is still being read, nothing is promised: whether one covers this place isn’t known yet', () => {
    for (const center of [INSIDE, OUTSIDE]) {
      const n = mapNotice(input({ cover: 'blank', center, opening: 'list' }))!
      expect(n.kind).toBe('opening')
      expect(n.title).toBe('Still looking through the saved maps')
      expect(n.text).toBe("The phone is slow to read its saved maps, so it can't say yet whether one covers this place. If one does, it will show here.")
      expect(n.text).not.toMatch(/No map|[Ss]ave an area|as soon as/)
    }
  })

  it('one weak bar that never answers says so', () => {
    expect(mapNotice(input({ why: 'no-answer' }))!.text).toBe('The signal is too weak to load the map. Save an area when you have signal.')
  })

  it('nothing saved on the phone at all', () => {
    const n = mapNotice(input({ saved: [] }))!
    expect(n.text).toBe('No signal. Nothing is saved on this phone yet. Save an area in Offline maps when you have signal.')
    expect(n.kind === 'no-map' && n.nearest).toBeNull()
  })

  it('zoomed out past what is saved: zoom in', () => {
    const n = mapNotice(input({ center: INSIDE, zoom: 5.3 }))!
    expect(n.kind).toBe('zoom-in')
    expect(n.title).toBe('Zoomed out past the saved map')
    expect(n.text).toBe('Made-up fire is saved from a closer zoom. Zoom in to see it.')
  })

  it('inside the saved box but not in the saved shape: show that area', () => {
    const n = mapNotice(input({ center: INSIDE, zoom: 12 }))!
    expect(n.kind === 'no-map' && n.nearest?.metres).toBe(0)
  })

  it('says nothing while tiles are still loading, or once the map is drawn', () => {
    expect(mapNotice(input({ cover: 'loading' }))).toBeNull()
    expect(mapNotice(input({ cover: 'drawn' }))).toBeNull()
  })

  it('says nothing over an imported map, or with an imported map open on its own', () => {
    expect(mapNotice(input({ importedCovers: true }))).toBeNull()
    expect(mapNotice(input({ basemap: 'none' }))).toBeNull()
  })

  it('says nothing while satellite is showing (it falls back to streets without signal)', () => {
    expect(mapNotice(input({ basemap: 'satellite' }))).toBeNull()
  })

  it('distances are rounded to what is worth saying', () => {
    expect(roundDistance(104_321)).toBe(104_000)
    expect(roundDistance(2_345)).toBe(2_300)
    expect(roundDistance(345)).toBe(350)
    expect(roughDistance('104.00 km')).toBe('104 km')
    expect(roughDistance('2.30 km')).toBe('2.3 km')
    expect(roughDistance('64.66 mi')).toBe('65 mi')
    expect(roughDistance('350 m')).toBe('350 m')
  })

  it('distance to a box is to its nearest edge', () => {
    expect(metresToBox(INSIDE, FIRE.bbox)).toBe(0)
    expect(metresToBox([-124, 54.4], FIRE.bbox)).toBeGreaterThan(11_000)
    expect(metresToBox([-124, 54.4], FIRE.bbox)).toBeLessThan(11_200)
  })
})

describe('the quiet line while there is signal', () => {
  const hint = (over: Partial<Parameters<typeof unsavedHint>[0]>) =>
    unsavedHint({ basemap: 'streets', cover: 'drawn', center: OUTSIDE, zoom: 12, importedCovers: false, saved: [FIRE], online: true, dismissed: false, ...over })

  it('close in, over a place that isn’t saved, with signal', () => {
    expect(hint({})).toBe(true)
    expect(hint({ basemap: 'satellite', cover: 'loading' })).toBe(true)
  })

  it('not over a saved area, not zoomed out, not without signal, not once closed', () => {
    expect(hint({ center: INSIDE })).toBe(false)
    expect(hint({ zoom: HINT_MIN_ZOOM - 0.5 })).toBe(false)
    expect(hint({ online: false })).toBe(false)
    expect(hint({ dismissed: true })).toBe(false)
    expect(hint({ importedCovers: true })).toBe(false)
    expect(hint({ basemap: 'none' })).toBe(false)
    expect(hint({ cover: 'blank' })).toBe(false)
  })
})

describe('on the map', () => {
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
  const click = (text: string) => {
    const b = [...host.querySelectorAll('button')].find((x) => x.textContent!.includes(text))
    expect(b, text).toBeTruthy()
    act(() => void b!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
  }

  it('no map saved here: go to the nearest saved area, or open Offline maps', () => {
    const h = { onShowArea: vi.fn(), onZoomIn: vi.fn(), onOffline: vi.fn() }
    act(() => root.render(createElement(NoMapCard, { notice: mapNotice(input({}))!, ...h })))
    expect(host.querySelector('[role=status]')!.textContent).toContain('No map saved here. No signal. Save an area when you have signal.')
    const go = [...host.querySelectorAll('button')].find((b) => b.textContent!.startsWith('Go to Made-up fire'))!
    // The distance, rounded to what is worth saying.
    expect(go.querySelector('small')!.textContent).toBe('104 km away')
    click('Go to Made-up fire')
    expect(h.onShowArea).toHaveBeenCalledWith(FIRE.bbox)
    click('Offline maps')
    expect(h.onOffline).toHaveBeenCalled()
    expect(host.textContent).not.toContain('Try again')
  })

  it('weak signal: Try again asks for the map again', () => {
    const h = { onShowArea: vi.fn(), onZoomIn: vi.fn(), onOffline: vi.fn(), onRetry: vi.fn() }
    act(() => root.render(createElement(NoMapCard, { notice: mapNotice(input({ why: 'no-answer' }))!, ...h })))
    click('Try again')
    expect(h.onRetry).toHaveBeenCalled()
  })

  it('zoomed out: Zoom in goes to where the saved map starts', () => {
    const h = { onShowArea: vi.fn(), onZoomIn: vi.fn(), onOffline: vi.fn() }
    act(() => root.render(createElement(NoMapCard, { notice: mapNotice(input({ center: INSIDE, zoom: 5 }))!, ...h })))
    click('Zoom in')
    expect(h.onZoomIn).toHaveBeenCalledWith(6)
  })

  it('one line while the track banner is up: the title and one way on, beside Offline maps', () => {
    const h = { onShowArea: vi.fn(), onZoomIn: vi.fn(), onOffline: vi.fn(), onRetry: vi.fn() }
    act(() => root.render(createElement(NoMapCard, { notice: mapNotice(input({ why: 'no-answer' }))!, ...h, short: true })))
    const card = host.querySelector('.map-notice')!
    expect(card.classList.contains('short')).toBe(true)
    expect(card.querySelector('.map-notice-text')!.textContent).toBe('No map here.')
    expect([...card.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Try again', 'Offline maps'])
    // Without a weak signal to try again, the way to the nearest saved area.
    act(() => root.render(createElement(NoMapCard, { notice: mapNotice(input({}))!, ...h, onRetry: undefined, short: true })))
    expect([...host.querySelectorAll('.map-notice button')].map((b) => b.textContent)).toEqual(['Go to Made-up fire104 km away', 'Offline maps'])
    act(() => root.render(createElement(NoMapCard, { notice: mapNotice(input({ center: INSIDE, zoom: 5 }))!, ...h, short: true })))
    expect(host.querySelector('.map-notice-text')!.textContent).toBe('Zoom in for the map.')
    expect([...host.querySelectorAll('.map-notice button')].map((b) => b.textContent)).toEqual(['Zoom in', 'Offline maps'])
  })

  it('the saved map still opening: the title and Offline maps, no Try again (it shows when it opens), and one line under the track banner', () => {
    const h = { onShowArea: vi.fn(), onZoomIn: vi.fn(), onOffline: vi.fn(), onRetry: vi.fn() }
    const notice = mapNotice(input({ center: INSIDE, opening: 'map' }))!
    act(() => root.render(createElement(NoMapCard, { notice, ...h })))
    expect(host.querySelector('[role=status]')!.textContent).toContain('The saved map is still opening.')
    expect([...host.querySelectorAll('.map-notice button')].map((b) => b.textContent)).toEqual(['Offline maps'])
    act(() => root.render(createElement(NoMapCard, { notice, ...h, short: true })))
    expect(host.querySelector('.map-notice-text')!.textContent).toBe('Saved map still opening.')
    // The list of saved maps still being read: the same, in its own words.
    const listing = mapNotice(input({ center: INSIDE, opening: 'list' }))!
    act(() => root.render(createElement(NoMapCard, { notice: listing, ...h })))
    expect(host.querySelector('[role=status]')!.textContent).toContain('Still looking through the saved maps.')
    expect([...host.querySelectorAll('.map-notice button')].map((b) => b.textContent)).toEqual(['Offline maps'])
    act(() => root.render(createElement(NoMapCard, { notice: listing, ...h, short: true })))
    expect(host.querySelector('.map-notice-text')!.textContent).toBe('Still looking through saved maps.')
  })

  it('the quiet line: Save it opens Offline maps, ✕ puts it away', () => {
    const h = { onSave: vi.fn(), onClose: vi.fn() }
    act(() => root.render(createElement(UnsavedHint, h)))
    expect(host.textContent).toContain("This view isn't saved for offline use.")
    click('Save it')
    expect(h.onSave).toHaveBeenCalled()
    click('✕')
    expect(h.onClose).toHaveBeenCalled()
  })
})
