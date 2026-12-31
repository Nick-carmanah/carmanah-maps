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

function phone(permission: Permission | 'a query that never answers' | 'a query that throws at once') {
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: geo })
  const query = vi.fn(async ({ name }: { name: string }) => {
    if (permission === 'a query that fails') throw new TypeError(`'${name}' is not a valid permission name`)
    if (permission === 'a query that never answers') return new Promise<never>(() => {})
    return { name, state: permission }
  })
  if (permission === 'a query that throws at once') {
    query.mockImplementation(() => {
      throw new TypeError('Illegal invocation')
    })
  }
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: permission === 'no Permissions API' ? undefined : { query },
  })
}

function fix(lng: number, lat: number, timestamp = Date.now()) {
  const pos = {
    coords: { longitude: lng, latitude: lat, accuracy: 5, altitude: null, altitudeAccuracy: null, speed: null, heading: null },
    timestamp,
  } as unknown as GeolocationPosition
  for (const ok of fixes) ok(pos)
}

/** A mark with geofence alerts on, saved in an earlier visit. */
async function armedFence() {
  localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
  vi.resetModules()
  const store = await import('../src/lib/store')
  await store.saveFeature({
    id: 'fence-1', kind: 'pin', name: 'Made-up fence', notes: '', color: '#000000', coordinates: [-120.2, 50.5],
    layerId: 'made-up-layer', geofence: { enabled: true, radiusM: 100 }, createdAt: 1, updatedAt: 1,
  } as never)
}

beforeEach(async () => {
  geo.watchPosition.mockReset().mockImplementation((ok: PositionCallback) => {
    fixes.push(ok)
    return fixes.length
  })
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

    it('a permission query that never answers is taken as "can’t tell": a kept Nearest goes to By fire, nothing asked', async () => {
      const { PERMISSION_ANSWER_LIMIT_MS } = await import('../src/lib/location-help')
      phone('a query that never answers')
      const list = await myMaps(embedded, 'nearest')
      expect(list.sort()).toBe('Nearest')
      await act(async () => void (await new Promise((r) => setTimeout(r, PERMISSION_ANSWER_LIMIT_MS + 50))))
      expect(list.sort()).toBe('By fire')
      expect(list.folders()).toEqual(['Made-up fire A', 'Made-up fire B'])
      expect(asks()).toBe(0)
      await list.click('Nearest')
      expect(asks()).toBe(1)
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

    for (const permission of [...PERMISSIONS, 'a query that never answers'] as const) {
      const says = permission === 'prompt' || permission === 'no Permissions API' || permission.startsWith('a query')
      it(`a geofence armed in an earlier visit, location ${permission}: asks as the page opens${says ? ', saying why first' : ''}`, async () => {
        phone(permission)
        await armedFence()
        await startApp(embedded)
        if (permission === 'a query that never answers') await act(async () => void (await new Promise((r) => setTimeout(r, 1100))))
        await settle()
        expect(asks()).toBe(1)
        const { FENCE_ASK_NOTE } = await import('../src/hooks/useGeofences')
        expect(FENCE_ASK_NOTE).toBe('Geofence alerts are on: they need your location.')
        if (says) expect(document.querySelector('.toast')?.textContent).toBe(FENCE_ASK_NOTE)
        else expect(document.body.textContent).not.toContain(FENCE_ASK_NOTE)
      })
    }

    const navigation = (finished: boolean, route = false) =>
      localStorage.setItem(
        `carmanah-maps.${OWNER}.nav-session`,
        JSON.stringify({
          waypoints: route
            ? [
                { id: 'w0', name: 'Made-up start', position: [-120.21, 50.5] },
                { id: 'w1', name: 'Made-up point', position: [-120.2, 50.5] },
              ]
            : [{ id: 'w1', name: 'Made-up point', position: [-120.2, 50.5] }],
          index: route ? 1 : 0,
          finished,
          alerted: finished ? 'arrive' : 'none',
          startedAt: Date.now(),
        }),
      )
    /** The map screen, opened with the page (the navigation panel shows there). */
    const onTheMap = async () => {
      const { saveLastMap } = await import('../src/lib/library/viewer')
      saveLastMap(OWNER, { kind: 'base' })
    }

    for (const route of [false, true]) {
      it(`a ${route ? 'route' : 'single target'} that arrives in this visit goes on listening: walked on, Mark says where you are, and the panel follows as before`, async () => {
        phone('granted')
        localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
        navigation(false, route)
        await onTheMap()
        const page = await startApp(embedded)
        expect(asks()).toBe(1)
        // Walk in to the point, 20 m a step, 10 s apart: arrived.
        // Stamped so the last step is now (a course from old fixes is stale).
        const t0 = Date.now() - 30 * 10_000
        for (let i = 0; i <= 5; i++) await act(async () => fix(-120.2, 50.5 - (5 - i) * 0.00018, t0 + i * 10_000))
        await settle()
        expect(document.querySelector('.nav-panel.finished')?.textContent).toContain('Arrived')
        // Walk on about 450 m: the panel still has a direction and a speed, as before.
        for (let i = 1; i <= 25; i++) await act(async () => fix(-120.2, 50.5 + i * 0.00018, t0 + (5 + i) * 10_000))
        await settle()
        expect(document.querySelector('.nav-pointer')?.classList.contains('unknown')).toBe(false)
        expect(document.querySelector('.nav-sub')?.textContent).toMatch(/km\/h|mph/)
        // The panel's pointer still turns with the heading: here the course walked (north), as no compass is in the test.
        const { getHeading } = await import('../src/lib/compass')
        await act(async () => void (await new Promise((r) => setTimeout(r, 150)))) // the compass says it at most every 60 ms
        expect(getHeading().heading).not.toBeNull()
        expect(geo.clearWatch).not.toHaveBeenCalled()
        // Mark, with Locate off and nothing else listening: where you are, not the crosshair.
        // (Mark's own rule, as useMark asks it: the map here is a stand-in, which has no crosshair.)
        const position = await import('../src/lib/position')
        const mark = await import('../src/lib/mark')
        const placement = mark.placeMark({
          crosshair: [-125, 55],
          fix: position.lastFix(),
          ageMs: position.fixAgeMs(),
          location: mark.locationStatus('off', position.positionWatching(), position.positionDenied()),
        })
        expect(mark.markHeadline(placement, (m) => `${m} m`)).toBe('Marked where you are, ±5 m')
        expect(placement.position[1]).toBeCloseTo(50.5 + 25 * 0.00018, 6)
        expect(page.bar('mark')).toBeTruthy()
        if (!route) return
        // Back to the route's first point: distance and ETA at once, from the fixes it kept.
        await page.click('Back')
        const figures = document.querySelector('.nav-figures')?.textContent ?? ''
        expect(figures).toMatch(/ETA \d/)
        expect(figures).not.toContain('Waiting for GPS')
      })
    }

    it('a navigation under way when the app closed asks once as the page opens, and says why', async () => {
      phone('prompt')
      localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
      navigation(false)
      await startApp(embedded)
      expect(asks()).toBe(1)
      expect(document.querySelector('.toast')?.textContent).toContain('Still navigating to Made-up point')
    })

    for (const screen of ['My Maps', 'the map, with its panel'] as const) {
      it(`a navigation that had finished asks for nothing when brought back (opening on ${screen})`, async () => {
        phone('prompt')
        localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
        navigation(true)
        if (screen !== 'My Maps') await onTheMap()
        await startApp(embedded)
        await settle()
        if (screen !== 'My Maps') expect(document.querySelector('.nav-panel.finished')?.textContent).toContain('Arrived')
        expect(asks()).toBe(0)
      })
    }

    it('a finished route brought back: Back is a tap, and asks once', async () => {
      phone('prompt')
      localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
      navigation(true, true)
      await onTheMap()
      const page = await startApp(embedded)
      await settle()
      expect(asks()).toBe(0)
      const { getHeading } = await import('../src/lib/compass')
      // The panel's pointer isn't turned by the compass while nothing listens…
      expect(getHeading().compass).toBe('off')
      await page.click('Back')
      expect(asks()).toBe(1)
      // …and is again once Back has it listening (the compass reads "unavailable" in jsdom once started).
      expect(getHeading().compass).not.toBe('off')
    })

    it('a navigation under way, before its first position: the panel already listens, its pointer turned by the compass', async () => {
      phone('prompt')
      localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
      navigation(false)
      await onTheMap()
      await startApp(embedded)
      await settle()
      expect(fixes.length).toBeGreaterThan(0)
      expect(document.querySelector('.nav-figures')?.textContent).toContain('Waiting for GPS')
      const { getHeading } = await import('../src/lib/compass')
      expect(getHeading().compass).not.toBe('off')
    })

    it('a permission query that throws at once: the page opens as usual, nothing asked', async () => {
      phone('a query that throws at once')
      const page = await startApp(embedded)
      expect(page.button('Open the base map') ?? page.button('Base map')).toBeTruthy()
      expect(document.body.textContent).not.toMatch(/stopped working/i)
      expect(asks()).toBe(0)
    })

    it('a geofence and a navigation both from an earlier visit: navigation’s own note, and no second', async () => {
      phone('prompt')
      await armedFence()
      localStorage.setItem(
        `carmanah-maps.${OWNER}.nav-session`,
        JSON.stringify({ waypoints: [{ id: 'w1', name: 'Made-up point', position: [-120.2, 50.5] }], index: 0, finished: false, alerted: 'none', startedAt: Date.now() }),
      )
      await startApp(embedded)
      await settle()
      expect(asks()).toBe(1)
      expect(document.querySelector('.toast')?.textContent).toContain('Still navigating to Made-up point')
      const { FENCE_ASK_NOTE } = await import('../src/hooks/useGeofences')
      expect(document.body.textContent).not.toContain(FENCE_ASK_NOTE)
    })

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

// ---- Asking the Permissions API: one helper ----

describe('the Permissions API is asked through one helper only', () => {
  it('a query that throws at once, one that fails, none, one that never answers: "unknown", never thrown', async () => {
    const { locationPermission, locationAllowed } = await import('../src/lib/location-help')
    for (const permission of ['a query that throws at once', 'a query that fails', 'no Permissions API'] as const) {
      phone(permission)
      await expect(locationPermission(), permission).resolves.toBe('unknown')
      await expect(locationAllowed(), permission).resolves.toBe(false)
    }
    phone('granted')
    await expect(locationAllowed()).resolves.toBe(true)
  })

  it('nothing else in the page asks it', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const { join } = await import('node:path')
    const src = join(import.meta.dirname, '../src')
    const askers = readdirSync(src, { recursive: true })
      .map(String)
      .filter((f) => /\.tsx?$/.test(f))
      .filter((f) => /permissions\??\.\s*query\s*\(/.test(readFileSync(join(src, f), 'utf8')))
    expect(askers).toEqual(['lib/location-help.ts'])
  })
})

// ---- Geofence alerts' note, the hook on its own ----

describe('geofence alerts as the page opens (useGeofences)', () => {
  const mark = (armed: boolean) =>
    ({ id: 'm1', kind: 'pin', name: 'Made-up mark', coordinates: [-120.2, 50.5], geofence: { enabled: armed, radiusM: 100 } }) as never

  async function fences(permission: Permission) {
    phone(permission)
    vi.resetModules()
    const order: string[] = []
    geo.watchPosition.mockImplementation((ok: PositionCallback) => {
      order.push('ask')
      fixes.push(ok)
      return fixes.length
    })
    const { useGeofences } = await import('../src/hooks/useGeofences')
    const position = await import('../src/lib/position')
    const host = document.createElement('div')
    const root = createRoot(host)
    unmounts.push(async () => act(async () => root.unmount()))
    const Fences = ({ features }: { features: never[] }) => {
      useGeofences(features, (m) => order.push(`alert: ${m}`), (m) => order.push(`note: ${m}`))
      return null
    }
    const show = async (features: never[]) => {
      await act(async () => root.render(createElement(Fences, { features })))
      await settle()
    }
    return { order, show, position }
  }

  it('armed in an earlier visit: the note, then the ask; disarmed and armed again, no second note', async () => {
    const { order, show } = await fences('prompt')
    await show([])
    await show([mark(true)])
    expect(order).toEqual(['note: Geofence alerts are on: they need your location.', 'ask'])
    await show([mark(false)])
    await show([mark(true)])
    expect(order).toEqual(['note: Geofence alerts are on: they need your location.', 'ask', 'ask'])
  })

  it('disarmed before the phone has said whether location is allowed: nothing asked, no watch left on', async () => {
    const { order, show, position } = await fences('prompt')
    let answer: (state: string) => void = () => {}
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: () => new Promise((r) => (answer = (state) => r({ state }))) },
    })
    await show([mark(true)])
    await show([mark(false)])
    await act(async () => answer('prompt'))
    await settle()
    expect(order).toEqual([])
    expect(position.positionWatching()).toBe(false)
  })

  it('a tap starts the GPS while the answer is awaited: its prompt came first, so no note after it', async () => {
    const { order, show, position } = await fences('prompt')
    let answer: (state: string) => void = () => {}
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: () => new Promise((r) => (answer = (state) => r({ state }))) },
    })
    await show([mark(true)])
    const stop = position.subscribeFix(() => {})
    await act(async () => answer('prompt'))
    await settle()
    expect(order).toEqual(['ask'])
    stop()
  })

  it('armed by a tap in this visit: asks, with no note', async () => {
    const { order, show } = await fences('prompt')
    await show([])
    await show([mark(false)])
    await show([mark(true)])
    expect(order).toEqual(['ask'])
  })

  for (const permission of ['granted', 'denied'] as const) {
    it(`location ${permission}: no prompt can come, so no note`, async () => {
      const { order, show } = await fences(permission)
      await show([mark(true)])
      expect(order).toEqual(['ask'])
    })
  }

  it('something already listening to the GPS: the fences don’t ask, so no note', async () => {
    const { order, show, position } = await fences('prompt')
    const stop = position.subscribeFix(() => {})
    await show([mark(true)])
    expect(order).toEqual(['ask'])
    stop()
  })
})
