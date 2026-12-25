// @vitest-environment jsdom
/** "Go to a position" (src/components/CoordSheet.tsx): typed or pasted, and a doubtful UTM zone. */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Position } from 'geojson'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CoordSheet from '../src/components/CoordSheet'
import { fromUtm, type CoordFormat } from '../src/lib/coords'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const onGo = vi.fn<(p: Position) => void>()
const onPreview = vi.fn()

function show(format: CoordFormat = 'ddm', center: Position = [-122.3, 49.1]) {
  act(() =>
    root.render(
      createElement(CoordSheet, {
        format, center, onPreview, onGo,
        search: (t: string) => (t === 'camp' ? [{ name: 'Camp', detail: 'pin', position: [-122, 49] }] : []),
        onDropPin() {}, onNavigate() {}, onClose() {},
      }),
    ),
  )
}

const top = () => host.querySelector<HTMLInputElement>('.coord-paste input')!
const box = (label: string) => host.querySelector<HTMLInputElement>(`.coord-boxes input[aria-label="${label}"]`)!
const boxes = () => [...host.querySelectorAll<HTMLInputElement>('.coord-boxes input')].map((i) => i.value).join(' ')
const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === text)!
const text = (sel: string) => host.querySelector(sel)?.textContent ?? ''

const put = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
const type = (el: HTMLInputElement, chars: string) => {
  for (const c of chars) put(el, el.value + c)
}
const enter = (el: HTMLInputElement) =>
  act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
const paste = (el: HTMLInputElement, data: string) =>
  act(() => {
    const e = new Event('paste', { bubbles: true, cancelable: true })
    Object.assign(e, { clipboardData: { getData: () => data } })
    el.dispatchEvent(e)
  })

beforeEach(() => {
  vi.useFakeTimers()
  localStorage.clear()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const PLACE = '49 02.536 122 17.908'
const near = (p: Position, lng: number, lat: number) => {
  expect(p[0]).toBeCloseTo(lng, 4)
  expect(p[1]).toBeCloseTo(lat, 4)
}

describe('the top box', () => {
  it('leaves typing alone until Enter, then reads the whole position', () => {
    show()
    act(() => top().focus())
    type(top(), PLACE)
    act(() => void vi.runAllTimers())
    expect(top().value).toBe(PLACE)
    expect(document.activeElement).toBe(top())
    expect(boxes().trim()).toBe('')
    expect(onPreview).not.toHaveBeenCalled()
    enter(top())
    expect(boxes()).toBe('49 02 536 122 17 908')
    expect(text('.coord-status')).toContain('read as West')
  })

  it('Go takes a typed position too', () => {
    show()
    type(top(), PLACE)
    act(() => button('Go to').click())
    near(onGo.mock.calls[0][0], -122.29847, 49.04227)
  })

  it('half a position is shown with its warning, not gone to', () => {
    show()
    type(top(), '49 0')
    act(() => button('Go to').click())
    expect(onGo).not.toHaveBeenCalled()
    expect(text('.coord-status')).toContain('outside BC')
  })

  it('a paste is read at once', () => {
    show()
    paste(top(), '49 02.536N, 122 17.908W')
    expect(boxes()).toBe('49 02 536 122 17 908')
  })

  it('a name on Enter; something else says so', () => {
    show()
    type(top(), 'camp')
    enter(top())
    expect(text('.coord-status')).toContain('Camp')
    type(top(), 'nowhere')
    enter(top())
    expect(text('.coord-status')).toContain('not a position')
    act(() => button('Go to').click())
    expect(onGo).not.toHaveBeenCalled() // the boxes still hold Camp, but that isn't what was asked for
  })
})

describe('UTM zone', () => {
  it('says the zone is from the map, warns when far, and changes it in one tap', () => {
    show('utm', [-120.2, 50.7])
    expect(text('.from-map')).toBe('Zone 10 is from the map: check it')
    // 50.6°N 119.8°W, which is in zone 11.
    type(box('Easting'), '301838')
    expect(host.querySelector('.coord-warning')).toBeNull()
    type(box('Northing'), '5608997')
    expect(text('.coord-warning')).toMatch(/Far from here \(39\d.* km\): check the zone\. In zone 11 the same numbers are \d+.* km away/)
    act(() => button('Use 11').click())
    expect(host.querySelector('.coord-warning')).toBeNull()
    expect(host.querySelector('.from-map')).toBeNull()
    act(() => button('Go to').click())
    const [lng, lat] = fromUtm({ zone: 11, band: 'U', easting: 301838, northing: 5608997 })
    near(onGo.mock.calls[0][0], lng, lat)
  })
})
