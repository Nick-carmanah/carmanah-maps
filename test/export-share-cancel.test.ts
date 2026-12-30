// @vitest-environment jsdom
/**
 * Export, the whole app in jsdom (the map stood in): closing the phone's
 * share sheet unused leaves the Export sheet open, to pick again; a share
 * or a download closes it. Seen on Android: cancelling the share sheet also
 * closed Export. The layer and pin are made up.
 */
import 'fake-indexeddb/auto'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

beforeAll(() => {
  const real = window.location
  const stand = { reload: () => {}, toString: () => real.href }
  for (const key of ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const) {
    Object.defineProperty(stand, key, { get: () => real[key] })
  }
  vi.stubGlobal('location', stand)
})

const shared = vi.hoisted(() => ({ map: null as null | Record<string, unknown> }))

vi.mock('../src/map/MapView', () => ({
  default: (props: Record<string, unknown>) => {
    shared.map = props
    return null
  },
}))

const domError = (name: string, message: string) => Object.assign(new Error(message), { name })
let shareResult: Error | null = null
const share = vi.fn(async () => {
  if (shareResult) throw shareResult
})
let downloads: string[] = []

beforeEach(async () => {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { watchPosition: () => 1, clearWatch: () => {}, getCurrentPosition: () => {} },
  })
  Object.assign(navigator, { share, canShare: () => true })
  share.mockClear()
  shareResult = null
  downloads = []
  URL.createObjectURL = vi.fn(() => 'blob:fake')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (this.download) downloads.push(this.download)
  })
  localStorage.clear()
  for (const d of await indexedDB.databases()) if (d.name) indexedDB.deleteDatabase(d.name)
})

const pages: { unmount: () => Promise<void> }[] = []
afterEach(async () => {
  for (const p of pages.splice(0)) await p.unmount().catch(() => {})
  vi.restoreAllMocks()
})

/** One start of the app (a page load). */
async function startApp() {
  localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: 'u-test-1' }))
  vi.resetModules()
  const React = await import('react')
  const { createRoot } = await import('react-dom/client')
  const { default: App } = await import('../src/App')
  const store = await import('../src/lib/store')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  const act = React.act
  await act(async () => root.render(React.createElement(App)))
  const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))))
  const page = {
    host,
    store,
    settle,
    button: (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text)),
    click: async (el: HTMLElement | undefined | null) => {
      expect(el, 'button on screen').toBeTruthy()
      await act(async () => el!.click())
      await settle()
      await settle()
    },
    exportSheet: () => host.querySelector('.export-sheet'),
    toast: () => host.querySelector('.toast')?.textContent ?? '',
    unmount: async () => {
      await act(async () => root.unmount())
      host.remove()
    },
  }
  pages.push(page)
  await settle()
  await settle()
  return page
}

describe('Export and the share sheet', () => {
  it('closing the share sheet unused leaves Export open; a share closes it', async () => {
    const page = await exportOpenPage()
    shareResult = domError('AbortError', 'Abort due to cancellation of share.')
    await page.click(page.button('Share 1 feature as KMZ'))
    expect(share).toHaveBeenCalledTimes(1)
    expect(page.exportSheet(), 'Export still open').not.toBeNull()
    expect(downloads).toEqual([])
    expect(page.toast()).not.toContain('Downloaded')

    shareResult = null
    await page.click(page.button('Share 1 feature as KMZ'))
    expect(share).toHaveBeenCalledTimes(2)
    expect(page.exportSheet()).toBeNull()
    expect(page.toast()).toContain('Shared')
  })

  it('a share the phone refuses downloads instead, and closes Export', async () => {
    const page = await exportOpenPage()
    shareResult = domError('NotAllowedError', 'Permission denied')
    await page.click(page.button('Share 1 feature as KMZ'))
    expect(downloads).toHaveLength(1)
    expect(page.exportSheet()).toBeNull()
    expect(page.toast()).toContain('Downloaded')
  })
})

describe('Export’s other ways out', () => {
  it('Send by QR: Export closes and the QR sheet opens', async () => {
    const page = await exportOpenPage()
    await page.click(page.button('Send by QR'))
    expect(page.exportSheet()).toBeNull()
    expect(page.host.querySelector('.qr-send')).not.toBeNull()
    expect(share).not.toHaveBeenCalled()
  })

  it('a share that fails outright: Export stays open with the error said, and its button works again', async () => {
    const page = await exportOpenPage()
    Object.assign(navigator, { canShare: () => false }) // straight to the download, which fails
    URL.createObjectURL = vi.fn(() => {
      throw new Error('This phone has no room for the file')
    })
    await page.click(page.button('Share 1 feature as KMZ'))
    expect(page.exportSheet(), 'Export still open').not.toBeNull()
    expect(page.toast()).toContain('Export failed')
    const again = page.button('Share 1 feature as KMZ')
    expect(again, 'the button is back, not "Preparing…"').toBeTruthy()
    expect(again!.disabled).toBe(false)
  })
})

/** The app with one layer holding one pin, and Export open from Layers. */
async function exportOpenPage() {
  const first = await startApp()
  const { newLayer } = await import('../src/lib/layers')
  const layer = newLayer('Test layer')
  await first.store.saveLayer(layer)
  await first.store.saveFeature({
    id: 'test-pin',
    kind: 'pin',
    name: 'Test pin',
    notes: '',
    color: layer.style.color,
    coordinates: [-120.25, 50.5],
    layerId: layer.id,
    createdAt: 1,
    updatedAt: 1,
  } as never)
  await first.unmount()
  pages.splice(pages.indexOf(first), 1)
  const page = await startApp()
  const { act } = await import('react')
  await act(async () => (shared.map!.onLayers as () => void)())
  await page.settle()
  await page.click(page.button('Export…'))
  expect(page.exportSheet(), 'Export open').not.toBeNull()
  return page
}
