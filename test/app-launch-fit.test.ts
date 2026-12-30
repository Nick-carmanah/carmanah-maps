// @vitest-environment jsdom
/**
 * The map reopened at launch, the whole app in jsdom (the map stood in):
 * the app fits it by itself, so the focus request MapView gets leaves
 * Locate as it was (keepFollowing); a map the person opens from My Maps is
 * asked for. The map and its extent are made up.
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

beforeEach(async () => {
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { watchPosition: () => 1, clearWatch: () => {}, getCurrentPosition: () => {} },
  })
  URL.createObjectURL = vi.fn(() => 'blob:fake')
  URL.revokeObjectURL = vi.fn()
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

describe('the focus request for a map reopened at launch', () => {
  it('leaves Locate as it was; a map opened from My Maps is asked for', async () => {
    const first = await startApp()
    const { MapsLibrary } = await import('../src/lib/library/library')
    const { saveLastMap } = await import('../src/lib/library/viewer')
    const library = await MapsLibrary.open('u-test-1')
    const map = (id: string, name: string, west: number) => ({
      id,
      name,
      folder: '',
      addedAt: 1,
      corners: [
        [west, 50.7],
        [west + 0.1, 50.7],
        [west + 0.1, 50.6],
        [west, 50.6],
      ],
      visible: true,
      opacity: 1,
      raster: { kind: 'tiles', minzoom: 10, maxzoom: 16, bounds: [west, 50.6, west + 0.1, 50.7] },
      storedBytes: 0,
    })
    await library.put(map('m1', 'Test map one', -120.4) as never)
    await library.put(map('m2', 'Test map two', -119.4) as never)
    saveLastMap('u-test-1', { kind: 'map', id: 'm1' })
    await first.unmount()
    pages.splice(pages.indexOf(first), 1)

    const page = await startApp()
    await page.settle()
    await page.settle()
    const launch = shared.map!.focusRequest as { keepFollowing?: boolean; bounds?: unknown } | null
    expect(launch, 'the reopened map is fitted').not.toBeNull()
    expect(launch!.keepFollowing).toBe(true)

    // My Maps, then the other map: asked for.
    await page.click(page.button('‹ Maps'))
    await page.click(page.button('Test map two'))
    const opened = shared.map!.focusRequest as { keepFollowing?: boolean } | null
    expect(opened).not.toBe(launch)
    expect(opened!.keepFollowing).toBe(false)
  })
})
