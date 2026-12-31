// @vitest-environment jsdom
/**
 * A geofence that comes in from a file or a link arrives with its alerts
 * off, whatever the road and whatever the file says: nothing that comes in
 * switches on location or notifications by itself. The note that confirms
 * the import says so, and its one button turns on the alerts the file had
 * on; that tap is what asks, once. What is already on the phone is left as
 * it is. The whole app in jsdom, both builds, the map stood in for;
 * navigator.geolocation, navigator.permissions ("prompt") and Notification
 * are made up and count every ask. Files, names and places are invented.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

/** What the app last handed the map (a tap on a mark is its onEditFeature). */
const shared = vi.hoisted(() => ({ map: null as null | Record<string, unknown> }))
vi.mock('../src/map/MapView', () => ({
  default: (props: Record<string, unknown>) => {
    shared.map = props
    return null
  },
}))

beforeAll(() => {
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
/** A person of their own for each test: an earlier page's open database can't be cleared under it. */
let OWNER = 'u-test-0'
let people = 0
const LINK = 'https://fire-maps.example/made-up-fences.kml'

// ---- Made-up files, as this app's own export writes fences ----

const fenceKml = (fences: { name: string; on: boolean }[], plain = 1) => `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:carmanah="https://carmanahwildfire.com/ns/maps/1">
<Document><name>Made-up fences</name>
<ExtendedData>
${fences.map((f, i) => `  <carmanah:feature ref="f${i}" fence="150" fenceOn="${f.on ? 1 : 0}"/>`).join('\n')}
</ExtendedData>
${fences.map((f, i) => `<Placemark id="f${i}"><name>${f.name}</name><Point><coordinates>${-120.2 + i * 0.01},50.5,0</coordinates></Point></Placemark>`).join('\n')}
${Array.from({ length: plain }, (_, i) => `<Placemark><name>Made-up plain pin ${i + 1}</name><Point><coordinates>-120.3,50.6,0</coordinates></Point></Placemark>`).join('\n')}
</Document></kml>`
const ONE_FENCE = fenceKml([{ name: 'Made-up fenced pin', on: true }])
const file = (text: string, name = 'made-up-fences.kml') => new File([text], name, { type: 'application/vnd.google-earth.kml+xml' })

// ---- The phone: location, permissions, notifications ----

const geo = { watchPosition: vi.fn(() => 1), getCurrentPosition: vi.fn(), clearWatch: vi.fn() }
const asks = () => geo.watchPosition.mock.calls.length + geo.getCurrentPosition.mock.calls.length
const requestPermission = vi.fn(async () => 'default' as NotificationPermission)

beforeEach(async () => {
  // The notes' timers jumped ahead where a test says so; otherwise time runs as usual.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
  visibility = 'visible'
  OWNER = `u-test-${++people}`
  geo.watchPosition.mockReset().mockImplementation(() => 1)
  geo.getCurrentPosition.mockClear()
  requestPermission.mockClear()
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: geo })
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: async () => ({ state: 'prompt' }) } })
  vi.stubGlobal('Notification', Object.assign(function Notification() {}, { permission: 'default', requestPermission }))
  // The link answers with the file (a body jsdom's File can read); anything else, 404.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      String(input) === LINK
        ? ({
            ok: true,
            status: 200,
            headers: new Headers({ 'content-type': 'application/vnd.google-earth.kml+xml' }),
            body: null,
            blob: async () => new Blob([ONE_FENCE], { type: 'application/vnd.google-earth.kml+xml' }),
          } as unknown as Response)
        : new Response('', { status: 404 }),
    ),
  )
  URL.createObjectURL = vi.fn(() => 'blob:fake')
  URL.revokeObjectURL = vi.fn()
  localStorage.clear()
  history.replaceState(null, '', '/')
  // No databases deleted: each test is a person of its own, and a delete an earlier page's
  // open database blocks would hold up the next page's opening of the same one.
})

const unmounts: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u().catch(() => {})
  vi.useRealTimers()
  // The page's Back entries unwind (history.go) a moment after it goes: let them, so the
  // next test's address (a ?kml= link) isn't stepped back over.
  await new Promise((r) => setTimeout(r, 150))
  vi.doUnmock('../src/lib/embedded')
  history.replaceState(null, '', '/')
})

const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 40))))

let visibility: DocumentVisibilityState = 'visible'
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
/** The page out of view, or back in view. */
async function screen(state: DocumentVisibilityState) {
  visibility = state
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
  await settle()
}

/** The app as it starts (a page load), as the given build; `before` stores what an earlier visit left. */
async function startApp(embedded: boolean, before?: () => Promise<void>) {
  localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
  vi.resetModules()
  vi.doMock('../src/lib/embedded', () => ({ EMBEDDED: embedded }))
  await before?.()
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
  const button = (text: string) =>
    [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined
  return {
    host,
    button,
    note: () => host.querySelector('.toast')?.textContent ?? '',
    noteButton: () => host.querySelector<HTMLButtonElement>('.toast .toast-action'),
    /** Wait for the import's note (or anything matching). */
    until: async (pattern: RegExp) => {
      for (let i = 0; i < 100 && !pattern.test(host.querySelector('.toast')?.textContent ?? ''); i++) await settle()
      expect(host.querySelector('.toast')?.textContent ?? '').toMatch(pattern)
    },
    click: async (el: HTMLElement | null | undefined) => {
      expect(el, 'on screen').toBeTruthy()
      await act(async () => el!.click())
      await settle()
    },
    pick: async (files: File[]) => {
      const input = host.querySelector<HTMLInputElement>('input[type=file]')!
      Object.defineProperty(input, 'files', { configurable: true, value: files })
      await act(async () => void input.dispatchEvent(new Event('change', { bubbles: true })))
    },
  }
}
type Page = Awaited<ReturnType<typeof startApp>>

/** The marks as stored on the phone. */
async function stored() {
  const store = await import('../src/lib/store')
  return store.listFeatures()
}

/** Every road a file or link comes in by. Each starts the app and brings ONE_FENCE in. */
const ROADS: Record<string, (embedded: boolean) => Promise<Page>> = {
  'a picked file (My Maps + → Files, More → Import)': async (embedded) => {
    const page = await startApp(embedded)
    await page.pick([file(ONE_FENCE)])
    return page
  },
  'a dropped file': async (embedded) => {
    const page = await startApp(embedded)
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [file(ONE_FENCE)] } })
    await act(async () => void page.host.querySelector('.app')!.dispatchEvent(drop))
    return page
  },
  'a file another app hands over (window.carmanahMaps.importFiles)': async (embedded) => {
    const page = await startApp(embedded)
    await act(async () => void window.carmanahMaps!.importFiles([{ name: 'made-up-fences.kml', bytes: new TextEncoder().encode(ONE_FENCE) }]))
    return page
  },
  'a ?kml= link': async (embedded) => {
    history.replaceState(null, '', `/?kml=${encodeURIComponent(LINK)}`)
    return startApp(embedded)
  },
  'a link typed in My Maps (+ → From a link; a fire QR code takes the same way)': async (embedded) => {
    const page = await startApp(embedded)
    await page.click(page.host.querySelector<HTMLButtonElement>('[aria-label="Import a map"]'))
    await page.click(page.button('From a link'))
    const input = page.host.querySelector<HTMLInputElement>('input[aria-label="Map link"]')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, LINK)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => void input.form!.requestSubmit())
    return page
  },
}

for (const [build, embedded] of BUILDS) {
  describe(`a geofence that comes in, in ${build}`, () => {
    for (const [road, bringIn] of Object.entries(ROADS)) {
      it(`${road}: arrives off, asks nothing; the note says so, and its tap turns it on and asks once`, async () => {
        const page = await bringIn(embedded)
        await page.until(/Added "Made-up fences"/)
        expect(page.note()).toBe('Added "Made-up fences": 2 features — saved for offline use. Its geofence alert is off.Turn on alert')
        // Nothing asked: no location, no notifications.
        expect(asks()).toBe(0)
        expect(requestPermission).not.toHaveBeenCalled()
        const [fenced] = (await stored()).filter((f) => f.geofence)
        expect(fenced.geofence).toEqual({ enabled: false, radiusM: 150 })
        // The tap: on, and the one ask of each.
        await page.click(page.noteButton())
        await settle()
        expect((await stored()).find((f) => f.id === fenced.id)!.geofence).toEqual({ enabled: true, radiusM: 150 })
        expect(asks()).toBe(1)
        expect(requestPermission).toHaveBeenCalledTimes(1)
        expect(page.note()).toBe('Geofence alert on.')
      })
    }

    it('several fences: the note counts them, and the tap turns on only those the file had on', async () => {
      const page = await startApp(embedded)
      await page.pick([
        file(fenceKml([
          { name: 'Made-up fence A', on: true },
          { name: 'Made-up fence B', on: true },
          { name: 'Made-up fence C, off in the file', on: false },
        ])),
      ])
      await page.until(/Added/)
      expect(page.note()).toBe('Added "Made-up fences": 4 features — saved for offline use. Its 2 geofence alerts are off.Turn on alerts')
      expect(asks()).toBe(0)
      await page.click(page.noteButton())
      await settle()
      const fences = Object.fromEntries((await stored()).filter((f) => f.geofence).map((f) => [f.name, f.geofence!.enabled]))
      expect(fences).toEqual({ 'Made-up fence A': true, 'Made-up fence B': true, 'Made-up fence C, off in the file': false })
      expect(asks()).toBe(1)
      expect(requestPermission).toHaveBeenCalledTimes(1)
      expect(page.note()).toBe('Geofence alerts on.')
    })

    it('an import with no fence, or only fences the file had off, says nothing new and offers nothing', async () => {
      const page = await startApp(embedded)
      await page.pick([file(fenceKml([], 2), 'made-up-plain.kml')])
      await page.until(/Added/)
      expect(page.note()).toBe('Added "Made-up fences": 2 features — saved for offline use')
      expect(page.noteButton()).toBeNull()
      await page.pick([file(fenceKml([{ name: 'Made-up fence, off in the file', on: false }]), 'made-up-off.kml')])
      await settle()
      await page.until(/Added/)
      expect(page.note()).not.toMatch(/geofence/i)
      expect(page.noteButton()).toBeNull()
      expect(asks()).toBe(0)
      expect(requestPermission).not.toHaveBeenCalled()
    })

    it('a later message takes the offer’s place for its own time; then the offer comes back', async () => {
      const page = await startApp(embedded)
      await page.pick([file(ONE_FENCE), new File(['not a map'], 'made-up-notes.txt', { type: 'text/plain' })])
      for (let i = 0; i < 100 && !/wasn't imported/.test(page.note()); i++) await settle()
      // The bad file's message, whole and as it looks (an error), for its own 6 s.
      expect(page.note()).toMatch(/^made-up-notes\.txt wasn't imported\./)
      expect(page.host.querySelector('.toast')!.className).toContain('error')
      expect(page.noteButton()).toBeNull()
      await act(async () => void vi.advanceTimersByTime(6_000))
      await settle()
      expect(page.note()).toBe('A geofence alert you brought in is off.Turn on alert')
      expect(page.host.querySelector('.toast')!.className).not.toContain('error')
      expect(asks()).toBe(0)
      await page.click(page.noteButton())
      await settle()
      expect((await stored()).find((f) => f.geofence)!.geofence!.enabled).toBe(true)
      expect(asks()).toBe(1)
    })

    it('separate imports add up: the second note counts both, and its tap turns both on', async () => {
      const page = await startApp(embedded)
      await page.pick([file(fenceKml([{ name: 'Made-up fence One', on: true }]), 'one.kml')])
      await page.until(/Its geofence alert is off/)
      await page.pick([file(fenceKml([{ name: 'Made-up fence Two', on: true }]), 'two.kml')])
      for (let i = 0; i < 100 && !/2 geofence alerts/.test(page.note()); i++) await settle()
      expect(page.note()).toBe('Added "Made-up fences": 2 features — saved for offline use. 2 geofence alerts you brought in are off.Turn on alerts')
      await page.click(page.noteButton())
      await settle()
      const fences = Object.fromEntries((await stored()).filter((f) => f.geofence).map((f) => [f.name, f.geofence!.enabled]))
      expect(fences).toEqual({ 'Made-up fence One': true, 'Made-up fence Two': true })
      expect(page.note()).toBe('Geofence alerts on.')
    })

    it('the page out of view while the offer is up: it comes back when the page is in view again', async () => {
      const page = await startApp(embedded)
      await page.pick([file(ONE_FENCE)])
      await page.until(/Its geofence alert is off/)
      await screen('hidden')
      await act(async () => void vi.advanceTimersByTime(12_000))
      await settle()
      expect(page.note()).toBe('')
      await screen('visible')
      expect(page.note()).toBe('A geofence alert you brought in is off.Turn on alert')
    })

    it('the page out of view for part of the offer’s time: it doesn’t count as seen, and comes back after', async () => {
      const page = await startApp(embedded)
      await page.pick([file(ONE_FENCE)])
      await page.until(/Its geofence alert is off/)
      await screen('hidden')
      await act(async () => void vi.advanceTimersByTime(3_000))
      await screen('visible')
      // Still up, for the rest of its time…
      expect(page.note()).toContain('Its geofence alert is off.')
      await act(async () => void vi.advanceTimersByTime(9_000))
      await settle()
      // …then back, since 3 s of it were out of view.
      expect(page.note()).toBe('A geofence alert you brought in is off.Turn on alert')
    })

    it('a pending fence turned on in its own sheet drops out: the next import counts only its own', async () => {
      const page = await startApp(embedded)
      await page.pick([file(fenceKml([{ name: 'Made-up fence One', on: true }]), 'one.kml')])
      await page.until(/Its geofence alert is off/)
      const one = (await stored()).find((f) => f.name === 'Made-up fence One')!
      // A tap on the mark: its sheet says the fence is off; Edit, then its own switch.
      await act(async () => (shared.map!.onEditFeature as (id: string) => void)(one.id))
      await settle()
      expect(page.host.textContent).toContain('🔕 Geofence alerts off')
      await page.click([...page.host.querySelectorAll('.sheet-header button')].find((b) => b.textContent?.trim() === '✎ Edit') as HTMLElement)
      const label = [...page.host.querySelectorAll('label')].find((l) => l.textContent?.includes('Geofence alerts (entry/exit)'))!
      await act(async () => label.querySelector('input')!.click())
      await settle()
      expect((await stored()).find((f) => f.id === one.id)!.geofence!.enabled).toBe(true)
      await page.pick([file(fenceKml([{ name: 'Made-up fence Two', on: true }]), 'two.kml')])
      for (let i = 0; i < 100 && !/Added "Made-up fences".*Two|Its geofence alert is off|2 geofence alerts/.test(page.note()); i++) await settle()
      await settle()
      expect(page.note()).toBe('Added "Made-up fences": 2 features — saved for offline use. Its geofence alert is off.Turn on alert')
    })

    it('an offer that has had its time in view waits: it doesn’t come back by itself, but the next import counts it', async () => {
      const page = await startApp(embedded)
      await page.pick([file(fenceKml([{ name: 'Made-up fence One', on: true }]), 'one.kml')])
      await page.until(/Its geofence alert is off/)
      await act(async () => void vi.advanceTimersByTime(12_000))
      await settle()
      expect(page.note()).toBe('')
      await act(async () => void vi.advanceTimersByTime(20_000))
      await settle()
      expect(page.note()).toBe('')
      // Its mark says so, lastingly.
      await page.pick([file(fenceKml([{ name: 'Made-up fence Two', on: true }]), 'two.kml')])
      for (let i = 0; i < 100 && !/2 geofence alerts/.test(page.note()); i++) await settle()
      expect(page.note()).toContain('2 geofence alerts you brought in are off.')
    })

    it('location refused: the tap says the alerts are not working, never "on"', async () => {
      // A fence already armed here, whose watch the phone refused as the page opened.
      geo.watchPosition.mockImplementation(((_ok: PositionCallback, fail?: PositionErrorCallback) => {
        fail?.({ code: 1, message: 'User denied Geolocation', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError)
        return 1
      }) as never)
      const page = await startApp(embedded, async () => {
        const store = await import('../src/lib/store')
        await store.saveFeature({
          id: 'mine-1', kind: 'pin', name: 'Made-up armed fence', notes: '', color: '#000000', coordinates: [-120.25, 50.55],
          layerId: 'made-up-layer', geofence: { enabled: true, radiusM: 150 }, createdAt: 1, updatedAt: 1,
        } as never)
      })
      await page.pick([file(ONE_FENCE)])
      await page.until(/Its geofence alert is off/)
      await page.click(page.noteButton())
      await settle()
      expect(page.note()).toBe('⚠️ Geofence alerts are not working. GPS: location is turned off for this app. Tap Locate on the map to see how to turn it on.')
      expect(page.host.querySelector('.toast')!.className).toContain('error')
    })

    it('the tap asks for notifications while undecided, even after the page’s opening asked once', async () => {
      const page = await startApp(embedded, async () => {
        const store = await import('../src/lib/store')
        await store.saveFeature({
          id: 'mine-1', kind: 'pin', name: 'Made-up armed fence', notes: '', color: '#000000', coordinates: [-120.25, 50.55],
          layerId: 'made-up-layer', geofence: { enabled: true, radiusM: 150 }, createdAt: 1, updatedAt: 1,
        } as never)
      })
      await settle()
      expect(requestPermission).toHaveBeenCalledTimes(1)
      await page.pick([file(ONE_FENCE)])
      await page.until(/Its geofence alert is off/)
      await page.click(page.noteButton())
      expect(requestPermission).toHaveBeenCalledTimes(2)
    })

    it('a fence with no fenceOn (older files) counts as on, and is offered', async () => {
      const page = await startApp(embedded)
      await page.pick([file(ONE_FENCE.replace(' fenceOn="1"', ''))])
      await page.until(/Added/)
      expect(page.note()).toContain('Its geofence alert is off.')
    })

    it('fence files picked together: the last note counts every fence, and its tap turns them all on', async () => {
      const page = await startApp(embedded)
      await page.pick([
        file(fenceKml([{ name: 'Made-up fence A', on: true }]), 'made-up-a.kml'),
        file(fenceKml([{ name: 'Made-up fence B', on: true }]), 'made-up-b.kml'),
      ])
      for (let i = 0; i < 100 && !/2 geofence alerts/.test(page.note()); i++) await settle()
      expect(page.note()).toBe('Added "Made-up fences": 2 features — saved for offline use. 2 geofence alerts you brought in are off.Turn on alerts')
      await page.click(page.noteButton())
      await settle()
      const fences = Object.fromEntries((await stored()).filter((f) => f.geofence).map((f) => [f.name, f.geofence!.enabled]))
      expect(fences).toEqual({ 'Made-up fence A': true, 'Made-up fence B': true })
      expect(asks()).toBe(1)
    })

    it('the ask for notifications comes from the tap itself, the note still on screen', async () => {
      const page = await startApp(embedded)
      const onScreen: string[] = []
      requestPermission.mockImplementation(async () => {
        onScreen.push(page.note())
        return 'default'
      })
      await page.pick([file(ONE_FENCE)])
      await page.until(/Added/)
      await page.click(page.noteButton())
      await settle()
      expect(onScreen).toEqual(['Added "Made-up fences": 2 features — saved for offline use. Its geofence alert is off.Turn on alert'])
    })

    it('a mark already on the phone is left as it is: its own fence stays armed; the copy that comes in arrives off', async () => {
      // An armed fence saved here before (it asks as the page opens: the person armed it).
      localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
      vi.resetModules()
      const store = await import('../src/lib/store')
      await store.saveFeature({
        id: 'mine-1', kind: 'pin', name: 'Made-up fenced pin', notes: '', color: '#000000', coordinates: [-120.2, 50.5],
        layerId: 'made-up-layer', geofence: { enabled: true, radiusM: 150 }, createdAt: 1, updatedAt: 1,
      } as never)
      const page = await startApp(embedded)
      const atOpen = asks()
      // The same mark again, from this app's own export of it: a copy, in a layer of its own.
      await page.pick([file(ONE_FENCE)])
      await page.until(/Added/)
      expect(page.note()).toContain('Its geofence alert is off.')
      const marks = await stored()
      expect(marks.find((f) => f.id === 'mine-1')!.geofence).toEqual({ enabled: true, radiusM: 150 })
      const copy = marks.find((f) => f.id !== 'mine-1' && f.name === 'Made-up fenced pin')!
      expect(copy.geofence).toEqual({ enabled: false, radiusM: 150 })
      // The import asked for nothing more than the page's opening already had.
      expect(asks()).toBe(atOpen)
    })
  })
}

describe('a mark’s sheet', () => {
  it('says a fence is off, lastingly, where it would say on; a mark with no fence says neither', async () => {
    const { default: FeatureReadView } = await import('../src/components/FeatureReadView')
    const host = document.createElement('div')
    const root = createRoot(host)
    const shown = async (geofence?: { enabled: boolean; radiusM: number }) => {
      const feature = { id: 'm1', kind: 'pin', name: 'Made-up mark', notes: '', color: '#000000', coordinates: [-120.2, 50.5], layerId: 'l1', createdAt: 1, updatedAt: 1, ...(geofence ? { geofence } : {}) }
      await act(async () => root.render(createElement(FeatureReadView, { feature: feature as never, photos: [], onClose() {} })))
      return [...host.querySelectorAll('.sheet-stat')].map((e) => e.textContent).filter((t) => /Geofence/.test(t ?? ''))
    }
    expect(await shown({ enabled: false, radiusM: 150 })).toEqual(['🔕 Geofence alerts off'])
    expect(await shown({ enabled: true, radiusM: 150 })).toEqual(['🔔 Geofence alerts on'])
    expect(await shown()).toEqual([])
    await act(async () => root.unmount())
  })
})

describe('the note with a button', () => {
  it('takes taps (other notes let them through to the map), and its button is one a glove can hit', async () => {
    const { readFileSync } = await import('node:fs')
    const css = readFileSync('src/phone-ui.css', 'utf8')
    const rule = (selector: string) => css.match(new RegExp(`\\n${selector.replace(/\./g, '\\.')} \\{([^}]*)\\}`))?.[1] ?? ''
    expect(rule('.toast')).toContain('pointer-events: none')
    // A long name with no spaces wraps instead of running the note off a 375 px screen.
    expect(rule('.toast')).toContain('overflow-wrap: anywhere')
    expect(rule('.toast.has-action')).toContain('pointer-events: auto')
    expect(rule('.toast-action')).toContain('min-height: 44px')
  })
})

describe('the note’s words', () => {
  it('one and several, of this import or of files imported together; the button', async () => {
    const { fencesOffText, fencesOnLabel, FENCE_OFFER_MS } = await import('../src/lib/fence-offer')
    expect(fencesOffText(1, true)).toBe('Its geofence alert is off.')
    expect(fencesOffText(3, true)).toBe('Its 3 geofence alerts are off.')
    expect(fencesOffText(1, false)).toBe('A geofence alert you brought in is off.')
    expect(fencesOffText(3, false)).toBe('3 geofence alerts you brought in are off.')
    expect([fencesOnLabel(1), fencesOnLabel(2)]).toEqual(['Turn on alert', 'Turn on alerts'])
    // Long enough to read and reach for; a plain note stays 3.5 s.
    expect(FENCE_OFFER_MS).toBe(12_000)
  })
})
