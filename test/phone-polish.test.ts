// @vitest-environment jsdom
/**
 * Small things seen on phones (an Android emulator and an iPhone simulator):
 * nothing a finger is heading for moves when a note or a layer row comes or
 * goes. Where things sit is checked in pictures (docs/phone-ui/); here, what
 * puts them there.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LayerPanel from '../src/components/LayerPanel'
import MapButtons from '../src/components/MapButtons'
import { UnsavedHint } from '../src/components/MapNotice'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })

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
    expect(hint.parentElement!.className).toBe('map-left')
    expect(hint.nextElementSibling!.className).toBe('map-foot')
    expect(hint.parentElement!.nextElementSibling!.className).toBe('map-rail right')
    // …so what sits beside the buttons is the same with it as without it.
    expect(shape()).toEqual(without)
    expect(host.querySelector('.map-rail.right .map-hint')).toBeNull()
  })
})

describe('Layers: switching a layer on or off moves no other row', () => {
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
})

describe('Offline maps → Download an area', () => {
  it('says the second choice is an area the person drew, not where they are', async () => {
    const { DOWNLOAD_CHOICES } = await import('../src/components/OfflineMapsSheet')
    expect(DOWNLOAD_CHOICES.map(([, label]) => label)).toEqual(['A fire', 'A drawn area', 'This view'])
    expect(DOWNLOAD_CHOICES.find(([choice]) => choice === 'area')![1]).not.toMatch(/\bmy\b/i)
  })
})
