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
