// @vitest-environment jsdom
/**
 * In 3D, zoomed in close, there can be nothing of the ground drawn under the
 * crosshair: the readout says "Too close: zoom out", and crosshairGround gives
 * no position (src/map/ground-under-crosshair.ts, on MapLibre's own map in
 * test/terrain-crosshair.test.ts). Then nothing at the crosshair saves or
 * shows one: each tool refuses with the same words, or isn't offered. Mark is
 * test/use-mark.test.ts's; Pin at the crosshair test/pin-at-crosshair.test.ts's.
 * Here: Go to's "Go to the crosshair", a route's "＋ Crosshair", Project a
 * point's "Crosshair", and "View crosshair in Google Maps", each in the hook
 * the app uses, on a stand-in map.
 */
import 'fake-indexeddb/auto'
import { act, createElement, Fragment, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

/** Whether the crosshair has a position (false: too close), and where. */
const crosshair = vi.hoisted(() => ({ at: [-117.6, 51.3] as number[] | null }))
vi.mock('../src/map/ground-under-crosshair', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/map/ground-under-crosshair')>()),
  crosshairGround: () => crosshair.at,
}))
const opened = vi.hoisted(() => ({ at: [] as unknown[] }))
vi.mock('../src/lib/google-maps', () => ({ openInGoogleMaps: (at: unknown) => (opened.at.push(at), 'opened') }))

const { useNavTools } = await import('../src/hooks/useNavTools')
const { useGpsTools } = await import('../src/hooks/useGpsTools')
const { TOO_CLOSE_READOUT, TOO_CLOSE_SAID } = await import('../src/map/ground-under-crosshair')

/** Anything the hooks reach for on the map that the stand-in doesn't model: callable, with any property, doing nothing. */
const nothing: unknown = new Proxy(function () {}, { get: () => nothing, apply: () => undefined })
const map = new Proxy({ getBearing: () => 0, getLayer: () => undefined, queryRenderedFeatures: () => [] } as Record<string, unknown>, {
  get: (t, k: string) => (k in t ? t[k] : nothing),
})

let root: Root
let host: HTMLElement
const notify = vi.fn()
let nav: ReturnType<typeof useNavTools>
let gps: ReturnType<typeof useGpsTools>

function Harness() {
  nav = useNavTools({
    map: map as never,
    features: [],
    hiddenLayerIds: new Set(),
    createFeature: () => undefined,
    notify,
    onBeforeTool: () => {},
    onCloseFeature: () => {},
    onEnterCoordinates: () => {},
  })
  gps = useGpsTools({
    map: map as never,
    layers: [],
    features: [],
    ensureLayer: () => 'l',
    createPin() {},
    onPlotted() {},
    notify,
    onBeforeTool() {},
  })
  return createElement(Fragment, null, nav.view as ReactNode, gps.view as ReactNode)
}

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  notify.mockClear()
  opened.at = []
  crosshair.at = [-117.6, 51.3]
  act(() => root.render(createElement(Harness)))
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
})

/** The button whose words begin with `text` (after its icon). */
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => (b.textContent ?? '').replace(/^\W*/u, '').startsWith(text.replace(/^\W*/u, '')))
const click = (text: string) => act(() => void button(text)!.click())

describe('nothing of the ground under the crosshair (3D, zoomed in close): no tool saves or shows a position there', () => {
  it('Go to’s “Go to the crosshair” is not offered, and says why where its position would be', () => {
    act(() => nav.openHub())
    expect(button('Go to the crosshair')!.textContent).toMatch(/51°18\.000'N/)
    act(() => nav.openHub())
    crosshair.at = null
    act(() => root.render(createElement(Harness)))
    const row = button('Go to the crosshair')!
    expect(row.disabled).toBe(true)
    expect(row.textContent).toContain(TOO_CLOSE_READOUT)
    expect(row.textContent).not.toMatch(/°/)
  })

  it('a route’s “＋ Crosshair” adds no point, and says why', () => {
    act(() => nav.openHub())
    click('Plan a route')
    crosshair.at = null
    click('＋ Crosshair')
    expect(notify).toHaveBeenCalledWith(TOO_CLOSE_SAID, true)
    expect(host.querySelector('.route-panel, .nav-dock')?.textContent ?? '').not.toMatch(/°/)
    // With a position, it is added.
    crosshair.at = [-117.6, 51.3]
    notify.mockClear()
    click('＋ Crosshair')
    expect(notify).not.toHaveBeenCalledWith(TOO_CLOSE_SAID, true)
  })

  it('Project a point from the crosshair: not taken, and says why', () => {
    act(() => nav.openHub())
    click('Project a point')
    crosshair.at = null
    click('Crosshair')
    expect(notify).toHaveBeenCalledWith(TOO_CLOSE_SAID, true)
    expect(button('Crosshair')!.className).not.toContain('active')
  })

  it('“View crosshair in Google Maps” opens nothing, and says why', () => {
    crosshair.at = null
    act(() => gps.tools.find((t) => t.label === 'View crosshair in Google Maps')!.action())
    expect(opened.at).toEqual([])
    expect(notify).toHaveBeenCalledWith(TOO_CLOSE_SAID, true)
    // With a position, Google Maps opens there.
    crosshair.at = [-117.6, 51.3]
    act(() => gps.tools.find((t) => t.label === 'View crosshair in Google Maps')!.action())
    expect(opened.at).toEqual([[-117.6, 51.3]])
  })
})
