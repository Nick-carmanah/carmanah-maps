// @vitest-environment jsdom
/** Back inside a pin's sheet: from the form to the read view, and out of a photo, one step at a time. */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FeatureSheet from '../src/components/FeatureSheet'
import { useBackLayer } from '../src/hooks/useBackLayer'
import type { UserFeature } from '../src/lib/features'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const pin: UserFeature = {
  id: 'p1', kind: 'pin', name: 'Camp', notes: 'Call 250-555-0142', color: '#e11d1d', layerId: 'l1',
  coordinates: [-123.4, 48.45, 212], createdAt: 0, updatedAt: 0,
}
const onClose = vi.fn()
const onDeletePhoto = vi.fn()

/** As App does it: the open sheet has its own step. */
function Sheet({ startInEdit }: { startInEdit?: boolean }) {
  useBackLayer(true, onClose)
  return createElement(FeatureSheet, {
    feature: pin, layers: [], photos: [{ id: 'ph1', url: 'blob:x' }], startInEdit, onClose, onDeletePhoto,
    onEnsureLayer: () => 'l1', onChange() {}, onDelete() {}, onAddPhotos() {},
  })
}

let root: Root
let host: HTMLElement
const show = (startInEdit = false) => act(() => root.render(createElement(Sheet, { startInEdit })))
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent!.includes(text))
const back = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 10)) // a step is added just after the tap (BackStack.plan)
    const moved = new Promise((r) => window.addEventListener('popstate', r, { once: true }))
    history.back()
    await moved
  })
const form = () => !!host.querySelector('.feature-edit')
const photo = () => !!document.querySelector('.photo-viewer')

beforeEach(() => {
  vi.stubGlobal('fetch', () => Promise.reject(new Error('offline')))
  vi.clearAllMocks()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  // The sheet's own step leaves the history a moment later.
  await new Promise((r) => setTimeout(r, 50))
  host.remove()
  vi.unstubAllGlobals()
})

describe('Back in a pin’s sheet', () => {
  it('form → read view → closed', async () => {
    show()
    click(button('Edit'))
    expect(form()).toBe(true)
    await back()
    expect(form()).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    await back()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('a photo closes before the sheet it is in', async () => {
    show()
    click(host.querySelector('.photo-thumb img'))
    expect(photo()).toBe(true)
    expect(host.querySelector('.photo-viewer')).toBeNull() // over the page, not held inside the sheet
    await back()
    expect(photo()).toBe(false)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('the photo has a Close button', () => {
    show()
    click(host.querySelector('.photo-thumb img'))
    click(document.querySelector('.photo-viewer .btn'))
    expect(photo()).toBe(false)
  })

  it('a pin just made opens in the form: Back closes it', async () => {
    show(true)
    expect(form()).toBe(true)
    await back()
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

it('deleting a photo takes two taps', () => {
  show(true)
  const x = () => host.querySelector('.photo-thumb button')
  click(x())
  expect(onDeletePhoto).not.toHaveBeenCalled()
  expect(x()!.textContent).toBe('Delete?')
  click(x())
  expect(onDeletePhoto).toHaveBeenCalledWith('ph1')
})
