// @vitest-environment jsdom
/**
 * The page asks for location only after a tap that needs it, in the crew
 * app's build and on the website. It may start location by itself only
 * where the Permissions API already answers "granted"; where it can't tell
 * (no Permissions API, as in Safari before 16, or a query that fails) it
 * waits for the tap.
 *
 * navigator.geolocation and navigator.permissions are made up and count
 * every ask. The map is stood in for: MapLibre's Locate control asks only
 * once it is tapped (src/map/locate.ts). Maps and names are invented.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../src/map/MapView', () => ({ default: () => null }))

beforeAll(() => {
  // App reloads the page in places; jsdom can't, so a stand-in that doesn't.
  const real = window.location
  const stand = { reload: () => {}, toString: () => real.href }
  for (const key of ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const) {
    Object.defineProperty(stand, key, { get: () => real[key] })
  }
  vi.stubGlobal('location', stand)
})

const BUILDS = [
  ['the crew app’s build', true],
  ['the website', false],
] as const

const PERMISSIONS = ['prompt', 'granted', 'denied', 'no Permissions API', 'a query that fails'] as const
type Permission = (typeof PERMISSIONS)[number]

const OWNER = 'u-test-1'

// ---- The phone's location, made up: every ask counted ----

const fixes: PositionCallback[] = []
const geo = {
  watchPosition: vi.fn((ok: PositionCallback) => {
    fixes.push(ok)
    return fixes.length
  }),
  getCurrentPosition: vi.fn(),
  clearWatch: vi.fn(),
}
/** How many times the page has asked for a position (each can put up a prompt). */
const asks = () => geo.watchPosition.mock.calls.length + geo.getCurrentPosition.mock.calls.length

function phone(permission: Permission) {
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: geo })
  const query = vi.fn(async ({ name }: { name: string }) => {
    if (permission === 'a query that fails') throw new TypeError(`'${name}' is not a valid permission name`)
    return { name, state: permission }
  })
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: permission === 'no Permissions API' ? undefined : { query },
  })
}

function fix(lng: number, lat: number) {
  const pos = {
    coords: { longitude: lng, latitude: lat, accuracy: 5, altitude: null, altitudeAccuracy: null, speed: null, heading: null },
    timestamp: Date.now(),
  } as unknown as GeolocationPosition
  for (const ok of fixes) ok(pos)
}

beforeEach(async () => {
  geo.watchPosition.mockClear()
  geo.getCurrentPosition.mockClear()
  geo.clearWatch.mockClear()
  fixes.length = 0
  localStorage.clear()
  for (const d of await indexedDB.databases()) if (d.name) indexedDB.deleteDatabase(d.name)
  URL.createObjectURL = vi.fn(() => 'blob:fake')
  URL.revokeObjectURL = vi.fn()
})

const unmounts: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u().catch(() => {})
  vi.doUnmock('../src/lib/embedded')
})

/** A new page load, as the given build. */
async function load(embedded: boolean) {
  vi.resetModules()
  vi.doMock('../src/lib/embedded', () => ({ EMBEDDED: embedded }))
}

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))))

function screen(host: HTMLElement) {
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined
  return {
    button,
    click: async (text: string) => {
      const el = button(text)
      expect(el, `"${text}" on screen`).toBeTruthy()
      await act(async () => el!.click())
      await settle()
    },
    /** The sort buttons shown chosen (one, always). */
    sort: () => [...host.querySelectorAll('.my-maps-tools .seg .selected')].map((b) => b.textContent).join(' and '),
    folders: () => [...host.querySelectorAll('.maps-folder-name')].map((e) => e.textContent),
  }
}

// ---- My Maps on its own ----

const map = (id: string, name: string, folder: string, west: number, south: number) => ({
  id,
  name,
  folder,
  addedAt: 1,
  corners: [
    [west, south + 0.1],
    [west + 0.1, south + 0.1],
    [west + 0.1, south],
    [west, south],
  ],
  visible: true,
  opacity: 1,
  raster: { kind: 'tiles', minzoom: 10, maxzoom: 16, bounds: [west, south, west + 0.1, south + 0.1] },
  storedBytes: 0,
})
const MAPS = [map('far', 'Made-up far map', 'Made-up fire A', -127, 55), map('near', 'Made-up near map', 'Made-up fire B', -120, 50)]

/** My Maps as it first shows, with `saved` the sort chosen in an earlier visit. */
async function myMaps(embedded: boolean, saved: 'folders' | 'nearest' = 'folders') {
  await load(embedded)
  const { saveMapsSort } = await import('../src/lib/library/viewer')
  saveMapsSort(OWNER, saved)
  const { default: MyMaps } = await import('../src/components/MapsLibrary')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root: Root = createRoot(host)
  unmounts.push(async () => {
    await act(async () => root.unmount())
    host.remove()
  })
  const props = {
    ownerId: OWNER,
    maps: MAPS,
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
    track: null,
    onBackToTrack() {},
  }
  await act(async () => root.render(createElement(MyMaps, props as never)))
  await settle()
  return screen(host)
}

for (const [build, embedded] of BUILDS) {
  describe(`My Maps, in ${build}`, () => {
    for (const permission of PERMISSIONS) {
      const allowed = permission === 'granted'

      it(`location ${permission}: ${allowed ? 'starts by itself' : 'nothing asked'} as it opens; Nearest asks`, async () => {
        phone(permission)
        const list = await myMaps(embedded)
        expect(asks()).toBe(allowed ? 1 : 0)
        expect(list.sort()).toBe('By fire')
        await list.click('Nearest')
        expect(asks()).toBe(1)
        expect(list.sort()).toBe('Nearest')
      })

      it(`location ${permission}: "Where am I?" asks`, async () => {
        phone(permission)
        const list = await myMaps(embedded)
        if (allowed) return expect(asks()).toBe(1)
        expect(asks()).toBe(0)
        await list.click('📍 Where am I?')
        expect(asks()).toBe(1)
      })

      it(`location ${permission}: Nearest kept from an earlier visit ${allowed ? 'is shown, and asks' : 'asks nothing; by fire until a tap'}`, async () => {
        phone(permission)
        const list = await myMaps(embedded, 'nearest')
        expect(asks()).toBe(allowed ? 1 : 0)
        if (allowed) {
          expect(list.sort()).toBe('Nearest')
          await act(async () => fix(-119.95, 50.05))
          expect(list.button('Made-up near map')).toBeTruthy()
          return
        }
        expect(list.sort()).toBe('By fire')
        expect(list.folders()).toEqual(['Made-up fire A', 'Made-up fire B'])
        await list.click('Nearest')
        expect(asks()).toBe(1)
        expect(list.sort()).toBe('Nearest')
        // Still the person's choice: the next visit is offered it again.
        const { readMapsSort } = await import('../src/lib/library/viewer')
        expect(readMapsSort(OWNER)).toBe('nearest')
      })
    }

    it('Nearest kept from an earlier visit stays while the phone is asked whether location is allowed', async () => {
      phone('prompt')
      let answer: (state: string) => void = () => {}
      Object.defineProperty(navigator, 'permissions', {
        configurable: true,
        value: { query: () => new Promise((r) => (answer = (state) => r({ state }))) },
      })
      const list = await myMaps(embedded, 'nearest')
      // A phone that allows it goes straight on to Nearest, with no flick to By fire on the way.
      expect(list.sort()).toBe('Nearest')
      expect(asks()).toBe(0)
      await act(async () => answer('prompt'))
      await settle()
      expect(list.sort()).toBe('By fire')
      expect(asks()).toBe(0)
    })

    it('a position this visit already has sorts Nearest without asking', async () => {
      phone('prompt')
      await load(embedded)
      const { noteFix } = await import('../src/lib/position')
      noteFix({ lng: -119.95, lat: 50.05, accuracy: 5, altitude: null, altitudeAccuracy: null, speed: null, heading: null, time: Date.now() })
      const { saveMapsSort } = await import('../src/lib/library/viewer')
      saveMapsSort(OWNER, 'nearest')
      const { default: MyMaps } = await import('../src/components/MapsLibrary')
      const host = document.createElement('div')
      document.body.appendChild(host)
      const root = createRoot(host)
      unmounts.push(async () => {
        await act(async () => root.unmount())
        host.remove()
      })
      await act(async () =>
        root.render(
          createElement(MyMaps, {
            ownerId: OWNER,
            maps: MAPS,
            currentFolder: '',
            current: { kind: 'base' },
            track: null,
          } as never),
        ),
      )
      await settle()
      expect(asks()).toBe(0)
      expect(screen(host).sort()).toBe('Nearest')
      const rows = [...host.querySelectorAll('.map-row .map-name, .map-row .name')].map((e) => e.textContent)
      expect(rows.join(' ').indexOf('Made-up near map')).toBeLessThan(rows.join(' ').indexOf('Made-up far map'))
    })
  })
}

// ---- The whole page ----

/** The app as it starts (a page load), with nothing from an earlier visit unless set before. */
async function startApp(embedded: boolean) {
  localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
  await load(embedded)
  const { default: App } = await import('../src/App')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  unmounts.push(async () => {
    await act(async () => root.unmount())
    host.remove()
  })
  await act(async () => root.render(createElement(App)))
  await settle()
  await settle()
  return {
    ...screen(host),
    bar: (id: string) => host.querySelector<HTMLButtonElement>(`[data-ctl=bar-${id}]`),
    close: async () => {
      await act(async () => void window.dispatchEvent(new Event('pagehide')))
      await act(async () => root.unmount())
      host.remove()
      unmounts.pop()
    },
  }
}

for (const [build, embedded] of BUILDS) {
  describe(`the page opening, in ${build}`, () => {
    for (const permission of PERMISSIONS) {
      const allowed = permission === 'granted'
      it(`location ${permission}: ${allowed ? 'the list starts it by itself' : 'nothing asks for it'}`, async () => {
        phone(permission)
        await startApp(embedded)
        expect(asks()).toBe(allowed ? 1 : 0)
      })
    }

    it('a recording under way when the app closed comes back paused, and asks only once Carry on is tapped', async () => {
      phone('prompt')
      let page = await startApp(embedded)
      await act(async () => page.bar('track')!.click())
      await settle()
      expect(asks()).toBe(1)
      for (let i = 0; i < 4; i++) await act(async () => fix(-120.25, 50.5 + i * 0.0001))
      await settle()
      await page.close()
      await settle()

      geo.watchPosition.mockClear()
      page = await startApp(embedded)
      expect(page.button('Carry on'), 'the track is offered back').toBeTruthy()
      expect(asks()).toBe(0)
      await page.click('Carry on')
      expect(asks()).toBe(1)
    })
  })
}
