// @vitest-environment jsdom
/**
 * Positions through the app's Geolocation plugin where the app has one
 * (src/lib/app-geolocation.ts), against a stand-in plugin shaped as
 * Capacitor's own (major 8) is documented: the page's one watcher and every
 * permission check use it, nothing calls the web API while it serves, a
 * refusal is said as today, and anything else hands over to the web API at
 * once with the fixes going on. Without the plugin nothing changes. The web
 * API is made up too, and every call to it is counted. Places are invented.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('../src/map/MapView', () => ({ default: () => null }))

beforeAll(() => {
  const real = window.location
  const stand = { reload: () => {}, toString: () => real.href }
  for (const key of ['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash'] as const) {
    Object.defineProperty(stand, key, { get: () => real[key] })
  }
  vi.stubGlobal('location', stand)
})

type State = 'granted' | 'prompt' | 'denied'
const CALLS = ['checkPermissions', 'requestPermissions', 'getCurrentPosition', 'watchPosition', 'clearWatch'] as const

// ---- The web API, made up: every call counted ----

const webFixes: PositionCallback[] = []
const web = {
  watchPosition: vi.fn((ok: PositionCallback) => {
    webFixes.push(ok)
    return webFixes.length
  }),
  getCurrentPosition: vi.fn(),
  clearWatch: vi.fn(),
}
const webQuery = vi.fn(async ({ name }: { name: string }) => ({ name, state: 'prompt' }))
const webCalls = () => web.watchPosition.mock.calls.length + web.getCurrentPosition.mock.calls.length
const webFix = (lng: number, lat: number) =>
  webFixes.forEach((ok) => ok({ coords: { longitude: lng, latitude: lat, accuracy: 6, altitude: null, altitudeAccuracy: null, speed: null, heading: null }, timestamp: Date.now() } as unknown as GeolocationPosition))

// ---- The app's plugin, made up ----

function makePlugin(start: State, answer: State = 'granted') {
  let state: State = start
  const watches = new Map<string, (p: unknown, err?: unknown) => void>()
  let n = 0
  const plugin = {
    checkPermissions: vi.fn(async () => ({ location: state, coarseLocation: state })),
    requestPermissions: vi.fn(async () => {
      state = answer
      return { location: state, coarseLocation: state }
    }),
    getCurrentPosition: vi.fn(async () => ({ timestamp: Date.now(), coords: { latitude: 50.5, longitude: -120.2, accuracy: 4 } })),
    watchPosition: vi.fn(async (_options: unknown, cb: (p: unknown, err?: unknown) => void) => {
      const id = `w${++n}`
      watches.set(id, cb)
      return id
    }),
    clearWatch: vi.fn(async ({ id }: { id: string }) => void watches.delete(id)),
  }
  return {
    plugin,
    watches,
    /** A fix from the plugin to every watch, `north` metres up from a made-up point. */
    fix: (north = 0, extra: Record<string, unknown> = {}, time = Date.now()) =>
      [...watches.values()].forEach((cb) =>
        cb({ timestamp: time, coords: { latitude: 50.5 + north / 111_195, longitude: -120.2, accuracy: 5, altitude: 300, altitudeAccuracy: 3, speed: 1.2, heading: 90, course: 10, ...extra } }),
      ),
    fail: (err: unknown) => [...watches.values()].forEach((cb) => cb(null, err)),
  }
}
type Made = ReturnType<typeof makePlugin>

/** The app's Capacitor, made up, with the plugin (and its list of calls) as given. */
function inApp(plugin: Record<string, unknown>, calls: readonly string[] = CALLS, platform?: string) {
  ;(window as unknown as Record<string, unknown>).Capacitor = {
    isNativePlatform: () => true,
    ...(platform ? { getPlatform: () => platform } : {}),
    convertFileSrc: (s: string) => s,
    Plugins: { Geolocation: plugin },
    PluginHeaders: [{ name: 'Geolocation', methods: calls.map((name) => ({ name })) }],
  }
}

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))))

let visibility: DocumentVisibilityState = 'visible'
Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
/** The page out of view (a locked phone, the app in the background), or back. */
const pageGoes = async (state: DocumentVisibilityState) => {
  visibility = state
  await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
}

beforeEach(() => {
  visibility = 'visible'
  for (const f of [web.watchPosition, web.getCurrentPosition, web.clearWatch, webQuery]) f.mockClear()
  webFixes.length = 0
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: web })
  Object.defineProperty(navigator, 'permissions', { configurable: true, value: { query: webQuery } })
  delete (window as unknown as Record<string, unknown>).Capacitor
})

/** A page load: fresh modules, the stand-in put in place as main.tsx does. */
async function pageWith(made: Made | null, platform?: string) {
  vi.resetModules()
  if (made) inApp(made.plugin, CALLS, platform)
  const { installAppGeolocation } = await import('../src/lib/app-geolocation')
  const installed = installAppGeolocation()
  const position = await import('../src/lib/position')
  const help = await import('../src/lib/location-help')
  return { installed, position, help }
}

describe('where the app has no Geolocation plugin, nothing changes', () => {
  it('no Capacitor, one that isn’t native, a plugin without every call, or one the app doesn’t list: not put in place', async () => {
    expect((await pageWith(null)).installed).toBeNull()
    for (const setup of [
      () => ((window as unknown as Record<string, unknown>).Capacitor = { isNativePlatform: () => false, convertFileSrc: (s: string) => s, Plugins: { Geolocation: makePlugin('granted').plugin } }),
      () => inApp(makePlugin('granted').plugin, CALLS.filter((c) => c !== 'clearWatch')),
      () => inApp({ ...makePlugin('granted').plugin, requestPermissions: undefined }),
      () => {
        inApp(makePlugin('granted').plugin)
        ;((window as unknown as { Capacitor: { PluginHeaders: unknown[] } }).Capacitor).PluginHeaders = [{ name: 'Filesystem', methods: [] }]
      },
    ]) {
      vi.resetModules()
      setup()
      const { installAppGeolocation } = await import('../src/lib/app-geolocation')
      expect(installAppGeolocation()).toBeNull()
      expect(navigator.geolocation).toBe(web)
      expect(navigator.permissions.query).toBe(webQuery)
      delete (window as unknown as Record<string, unknown>).Capacitor
    }
  })
})

describe('with the app’s plugin: one source of positions', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true }))
  afterEach(() => void vi.useRealTimers())
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms))

  it('location allowed: one plugin watch for every subscriber, fixes as the web gives them, cleared with the last; the web never called', async () => {
    const made = makePlugin('granted')
    const { installed, position } = await pageWith(made)
    expect(installed).not.toBeNull()
    const a: unknown[] = []
    const b: unknown[] = []
    const stopA = position.subscribeFix((f) => a.push(f))
    const stopB = position.subscribeFix((f) => b.push(f))
    await flush()
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
    expect(made.plugin.watchPosition.mock.calls[0][0]).toEqual({ enableHighAccuracy: true, timeout: 30_000, maximumAge: 0, interval: 1000, minimumUpdateInterval: 1000 })
    expect(made.plugin.requestPermissions).not.toHaveBeenCalled()
    made.fix(0)
    expect(a).toEqual([expect.objectContaining({ lng: -120.2, lat: 50.5, accuracy: 5, altitude: 300, speed: 1.2, heading: 10 })])
    expect(b).toHaveLength(1)
    stopA()
    expect(made.plugin.clearWatch).not.toHaveBeenCalled()
    stopB()
    await flush()
    expect(made.plugin.clearWatch).toHaveBeenCalledWith({ id: 'w1' })
    expect(webCalls()).toBe(0)
  })

  it('not decided yet: the plugin asks (no time limit) when something needs a position, then watches', async () => {
    const made = makePlugin('prompt', 'granted')
    let answer: () => void = () => {}
    made.plugin.requestPermissions.mockImplementationOnce(
      () => new Promise((r) => (answer = () => r({ location: 'granted', coarseLocation: 'granted' }))),
    )
    const { position } = await pageWith(made)
    const fixes: unknown[] = []
    position.subscribeFix((f) => fixes.push(f))
    await flush()
    expect(made.plugin.requestPermissions).toHaveBeenCalledTimes(1)
    // The person takes their time over the prompt: nothing gives up meanwhile.
    await act(async () => void (await new Promise((r) => setTimeout(r, 1200))))
    expect(made.plugin.watchPosition).not.toHaveBeenCalled()
    await act(async () => answer())
    await flush()
    made.fix(0)
    expect(fixes).toHaveLength(1)
    expect(webCalls()).toBe(0)
  })

  for (const [how, setup] of [
    ['refused at the prompt', (m: Made) => m],
    ['location off on the phone (checkPermissions throws OS-PLUG-GLOC-0007)', (m: Made) => (m.plugin.checkPermissions.mockRejectedValue(Object.assign(new Error('Location services are not enabled.'), { code: 'OS-PLUG-GLOC-0007' })), m)],
    ['refused while watching (OS-PLUG-GLOC-0003)', (m: Made) => m],
  ] as const) {
    it(`${how}: said as today, and the web API is not asked behind the person’s back`, async () => {
      const made = setup(how.startsWith('refused while') ? makePlugin('granted') : makePlugin('prompt', 'denied'))
      const { position } = await pageWith(made)
      const errors: string[] = []
      position.subscribeFix(() => {}, (m) => errors.push(m))
      await flush()
      if (how.startsWith('refused while')) {
        made.fail(Object.assign(new Error('Location permission request was denied.'), { code: 'OS-PLUG-GLOC-0003' }))
        await flush()
      }
      expect(errors).toEqual(['location is turned off for this app. Tap Locate on the map to see how to turn it on.'])
      expect(position.positionDenied()).toBe(true)
      expect(webCalls()).toBe(0)
    })
  }

  it('no fix in time (OS-PLUG-GLOC-0010): "no fix yet", the watch carries on, the web is not asked', async () => {
    const made = makePlugin('granted')
    const { position } = await pageWith(made)
    const errors: string[] = []
    const fixes: unknown[] = []
    position.subscribeFix((f) => fixes.push(f), (m) => errors.push(m))
    await flush()
    made.fail(Object.assign(new Error('Could not obtain location in time.'), { code: 'OS-PLUG-GLOC-0010' }))
    expect(errors).toEqual(['no fix yet. Step into the open, away from trees and walls.'])
    await wait(2000)
    await flush()
    made.fix(0)
    expect(fixes).toHaveLength(1)
    expect(webCalls()).toBe(0)
  })

  const TIMEOUT = () => Object.assign(new Error('Could not obtain location in time. Try with a higher timeout.'), { code: 'OS-PLUG-GLOC-0010' })

  for (const kind of ['keeps calling back after it', 'is dead after it'] as const) {
    it(`no fix in time, from a plugin watch that ${kind}: started again once, the permission not asked again, and the fixes go on`, async () => {
      const made = makePlugin('granted')
      const { position } = await pageWith(made)
      const fixes: { lat: number }[] = []
      const errors: string[] = []
      position.subscribeFix((f) => fixes.push(f), (m) => errors.push(m))
      await flush()
      const [options, firstCallback] = made.plugin.watchPosition.mock.calls[0]
      firstCallback(null, TIMEOUT())
      // A dead watch never calls again, cleared or not.
      if (kind === 'is dead after it') made.watches.delete('w1')
      await flush()
      expect(errors).toEqual(['no fix yet. Step into the open, away from trees and walls.'])
      expect(made.plugin.clearWatch).toHaveBeenCalledWith({ id: 'w1' })
      // Started again 2 s on, not at once.
      expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
      await wait(2000)
      await flush()
      expect(made.plugin.watchPosition).toHaveBeenCalledTimes(2)
      expect(made.plugin.watchPosition.mock.calls[1][0]).toEqual(options)
      expect(made.plugin.checkPermissions).toHaveBeenCalledTimes(1)
      expect([...made.watches.keys()]).toEqual(['w2'])
      made.fix(30)
      expect(fixes).toHaveLength(1)
      expect(fixes[0].lat).toBeCloseTo(50.5 + 30 / 111_195, 8)
      expect(webCalls()).toBe(0)
    })
  }

  it('one "no fix in time" sent to every watch the plugin has (iOS ends them all): both page watches come back, with exactly two plugin watches', async () => {
    const made = makePlugin('granted')
    const { position } = await pageWith(made)
    const shared: unknown[] = []
    const locate: unknown[] = []
    // The page's shared watch (30 s) and Locate's own (20 s).
    position.subscribeFix((f) => shared.push(f), () => {})
    navigator.geolocation.watchPosition((p) => locate.push(p), () => {}, { enableHighAccuracy: true, timeout: 20_000 })
    await flush()
    expect(made.watches.size).toBe(2)
    // Locate's timeout: the plugin tells every watch, then ends them all.
    made.fail(TIMEOUT())
    made.watches.clear()
    await wait(2000)
    await flush()
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(4)
    expect(made.watches.size).toBe(2)
    made.fix(0)
    expect([shared.length, locate.length]).toEqual([1, 1])
    expect(webCalls()).toBe(0)
  })

  it('a cleared plugin watch that still calls back is not heard: one fix each time, from the new watch', async () => {
    const made = makePlugin('granted')
    // Its clear never takes: the old watch goes on calling back.
    made.plugin.clearWatch.mockImplementation(async () => {})
    const { position } = await pageWith(made)
    const fixes: unknown[] = []
    position.subscribeFix((f) => fixes.push(f))
    await flush()
    made.plugin.watchPosition.mock.calls[0][1](null, TIMEOUT())
    await wait(2000)
    await flush()
    expect(made.watches.size).toBe(2)
    made.fix(10)
    expect(fixes).toHaveLength(1)
  })

  it('a plugin that calls back "no fix in time" before its watch has even answered: one watch left, the old one cleared', async () => {
    const made = makePlugin('granted')
    const first = made.plugin.watchPosition.getMockImplementation()!
    let answerFirst: () => void = () => {}
    made.plugin.watchPosition.mockImplementationOnce(async (options, cb) => {
      cb(null, TIMEOUT())
      // The restart answers first; this one only after.
      await new Promise<void>((r) => (answerFirst = r))
      return first(options, cb)
    })
    const { position } = await pageWith(made)
    const fixes: unknown[] = []
    position.subscribeFix((f) => fixes.push(f))
    await flush()
    await wait(2000)
    await flush()
    await act(async () => answerFirst())
    await flush()
    // The late first watch is cleared; the restarted one is the page's.
    expect(made.watches.size).toBe(1)
    made.fix(0)
    expect(fixes).toHaveLength(1)
    position.subscribeFix(() => {})()
    expect(made.watches.size).toBe(1)
  })

  it('no fix in time for a watch the page then clears: not started again', async () => {
    const made = makePlugin('granted')
    await pageWith(made)
    let id = 0
    id = navigator.geolocation.watchPosition(() => {}, () => navigator.geolocation.clearWatch(id))
    await flush()
    made.plugin.watchPosition.mock.calls[0][1](null, TIMEOUT())
    await flush()
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
    expect(made.watches.size).toBe(0)
  })

  for (const platform of ['ios', 'android', undefined] as const) {
    it(`a standing phone’s fix (${platform ?? 'a platform the page can’t read, taken as iOS'}): none for what it hasn’t; the way it goes, never the way it faces`, async () => {
      const made = makePlugin('granted')
      const { position } = await pageWith(made, platform)
      const fixes: { speed: number | null; heading: number | null; altitude: number | null; time: number }[] = []
      position.subscribeFix((f) => fixes.push(f))
      await flush()
      // Standing: course and speed -1, the compass's heading given.
      made.fix(0, { course: -1, speed: -1, heading: 270 })
      // Moving: a course of its own.
      made.fix(0, { course: 12, heading: 270 })
      // No course: on iOS the heading is the compass (no direction); elsewhere it is the bearing.
      made.fix(0, { course: null, heading: 45 })
      made.fix(0, { course: undefined, heading: -1 })
      // An altitude whose accuracy is negative is not one.
      made.fix(0, { altitudeAccuracy: -1, altitude: 0 }, 1_700_000_000_123)
      const ios = platform !== 'android'
      // Android: the heading (null where it has none) when the course isn't 0 or more.
      expect(fixes.map((f) => [f.speed, f.heading])).toEqual([[null, ios ? null : 270], [1.2, 12], [1.2, ios ? null : 45], [1.2, null], [1.2, 10]])
      expect(fixes[4].altitude).toBeNull()
      expect(fixes[0].altitude).toBe(300)
      // The fix's own time stamp, as the plugin gives it.
      expect(fixes[4].time).toBe(1_700_000_000_123)
    })
  }

  for (const [call, start] of [['checkPermissions', 'granted'], ['requestPermissions', 'prompt']] as const) {
    for (const [how, err, refused] of [
      ['with OS-PLUG-GLOC-0007', Object.assign(new Error('Location services are not enabled.'), { code: 'OS-PLUG-GLOC-0007' }), true],
      ['with the documented words and no code', new Error('Location services are not enabled.'), true],
      ['with other words and no code', new Error('Something went wrong.'), false],
    ] as const) {
      it(`${call} throws ${how}: ${refused ? 'location off, said as today, the web not asked' : 'the web API takes over'}`, async () => {
        const made = makePlugin(start)
        made.plugin[call].mockRejectedValue(err)
        const { position } = await pageWith(made)
        const errors: string[] = []
        position.subscribeFix(() => {}, (m) => errors.push(m))
        await flush()
        if (refused) {
          expect(errors).toEqual(['location is turned off for this app. Tap Locate on the map to see how to turn it on.'])
          expect(webCalls()).toBe(0)
        } else {
          expect(errors).toEqual([])
          expect(web.watchPosition).toHaveBeenCalledTimes(1)
        }
      })
    }
  }

  const NO_POSITION = () => Object.assign(new Error('There was en error trying to obtain the location.'), { code: 'OS-PLUG-GLOC-0002' })

  it('"no position" (OS-PLUG-GLOC-0002) from a watch: the web’s code 2, the page watch kept, the plugin’s started again 2 s on; never the web', async () => {
    const made = makePlugin('granted')
    const { position } = await pageWith(made)
    const fixes: unknown[] = []
    const errors: string[] = []
    position.subscribeFix((f) => fixes.push(f), (m) => errors.push(m))
    await flush()
    made.fix(0)
    made.fail(NO_POSITION())
    await flush()
    expect(errors).toEqual(['no fix yet. Step into the open, away from trees and walls.'])
    expect(position.positionDenied()).toBe(false)
    await wait(2000)
    await flush()
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(2)
    made.fix(10)
    expect(fixes).toHaveLength(2)
    expect(webCalls()).toBe(0)
  })

  it('a plugin that answers "no fix in time" at once, every time, never spins: one start every 2 s', async () => {
    const made = makePlugin('granted')
    made.plugin.watchPosition.mockImplementation(async (_o, cb) => {
      cb(null, TIMEOUT())
      return `w${made.plugin.watchPosition.mock.calls.length}`
    })
    const { position } = await pageWith(made)
    position.subscribeFix(() => {})
    await flush()
    await wait(10_000)
    await flush()
    expect(made.plugin.watchPosition.mock.calls.length).toBeGreaterThanOrEqual(5)
    expect(made.plugin.watchPosition.mock.calls.length).toBeLessThanOrEqual(7)
    expect(webCalls()).toBe(0)
  })

  for (const [err, code] of [[() => TIMEOUT(), 3], [() => NO_POSITION(), 2]] as const) {
    it(`one fix that fails with code ${code === 3 ? 'OS-PLUG-GLOC-0010' : 'OS-PLUG-GLOC-0002'}: the web’s code ${code}, and nothing moves to the web`, async () => {
      const made = makePlugin('granted')
      made.plugin.getCurrentPosition.mockRejectedValueOnce(err())
      await pageWith(made)
      const got = await new Promise<GeolocationPositionError>((_ok, fail) => navigator.geolocation.getCurrentPosition(() => {}, fail)).catch((e) => e)
      expect(got.code).toBe(code)
      expect(webCalls()).toBe(0)
      navigator.geolocation.watchPosition(() => {})
      await flush()
      expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
    })
  }

  it('checkPermissions that never answers, asked for a watch: after 5 s a fault, and the web takes over with the fixes going on', async () => {
    const made = makePlugin('granted')
    made.plugin.checkPermissions.mockImplementation(() => new Promise(() => {}))
    const { position } = await pageWith(made)
    const fixes: unknown[] = []
    position.subscribeFix((f) => fixes.push(f))
    await flush()
    await wait(4900)
    expect(web.watchPosition).not.toHaveBeenCalled()
    await wait(100)
    await flush()
    expect(web.watchPosition).toHaveBeenCalledTimes(1)
    webFix(-120.2, 50.5)
    expect(fixes).toHaveLength(1)
  })

  it('checkPermissions that never answers, asked by a check: "can’t tell" at 1 s; at 5 s the web answers instead', async () => {
    const made = makePlugin('granted')
    made.plugin.checkPermissions.mockImplementation(() => new Promise(() => {}))
    const { help } = await pageWith(made)
    const state = help.locationPermission()
    await wait(1000)
    expect(await state).toBe('unknown')
    const later = navigator.permissions.query({ name: 'geolocation' })
    await wait(5000)
    expect((await later).state).toBe('prompt')
    expect(webQuery).toHaveBeenCalledWith({ name: 'geolocation' })
  })

  it('a fix from the plugin after the page cleared its watch is not heard', async () => {
    const made = makePlugin('granted')
    made.plugin.clearWatch.mockImplementation(async () => {}) // its clear never takes
    await pageWith(made)
    const fixes: unknown[] = []
    const id = navigator.geolocation.watchPosition((p) => fixes.push(p))
    await flush()
    navigator.geolocation.clearWatch(id)
    made.fix(0)
    expect(fixes).toHaveLength(0)
  })

  it('during the 2 s before a restart, the old plugin watch is not heard; after it, the new one once', async () => {
    const made = makePlugin('granted')
    made.plugin.clearWatch.mockImplementation(async () => {}) // the old watch goes on
    await pageWith(made)
    const fixes: unknown[] = []
    navigator.geolocation.watchPosition((p) => fixes.push(p), () => {})
    await flush()
    made.fail(TIMEOUT())
    made.fix(0)
    expect(fixes).toHaveLength(0)
    await wait(2000)
    await flush()
    made.fix(10)
    expect(fixes).toHaveLength(1)
  })

  it('a refusal from a watch is not followed by a restart, even where the page keeps its watch', async () => {
    const made = makePlugin('granted')
    await pageWith(made)
    const codes: number[] = []
    navigator.geolocation.watchPosition(() => {}, (e) => codes.push(e.code))
    await flush()
    made.fail(Object.assign(new Error('Location permission request was denied.'), { code: 'OS-PLUG-GLOC-0003' }))
    await wait(3000)
    await flush()
    expect(codes).toEqual([1])
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
  })

  for (const kind of ['gives an id and never calls back', 'stops calling back after some fixes, with no error'] as const) {
    it(`a plugin watch that ${kind}: after its timeout and 15 s, a "no fix in time", and started again`, async () => {
      const made = makePlugin('granted')
      const { position } = await pageWith(made)
      const errors: string[] = []
      const fixes: unknown[] = []
      position.subscribeFix((f) => fixes.push(f), (m) => errors.push(m))
      await flush()
      // Fixes 20 s apart (each puts the silence off), then none.
      if (kind !== 'gives an id and never calls back') {
        for (let i = 0; i < 3; i++) {
          made.fix(i * 10)
          await wait(20_000)
        }
        // 60 s since the start, but the last fix was 20 s ago: nothing said.
        expect(errors).toEqual([])
        await wait(24_000)
      } else await wait(44_000)
      // Silent: nothing until 45 s after the last word from it.
      expect(errors).toEqual([])
      await wait(1000)
      expect(errors).toEqual(['no fix yet. Step into the open, away from trees and walls.'])
      expect(made.plugin.clearWatch).toHaveBeenCalledWith({ id: 'w1' })
      await wait(2000)
      await flush()
      expect(made.plugin.watchPosition).toHaveBeenCalledTimes(2)
      made.fix(50)
      expect(fixes.length).toBeGreaterThan(kind === 'gives an id and never calls back' ? 0 : 3)
      expect(webCalls()).toBe(0)
    })
  }

  const NO_FIX = 'no fix yet. Step into the open, away from trees and walls.'

  it('the silence net, out of view: nothing counted while hidden (110 s); back in view, counted afresh from then', async () => {
    const made = makePlugin('granted')
    const { position } = await pageWith(made)
    const errors: string[] = []
    position.subscribeFix(() => {}, (m) => errors.push(m))
    await flush()
    await pageGoes('hidden')
    await wait(110_000)
    expect(errors).toEqual([])
    await pageGoes('visible')
    await wait(44_000)
    expect(errors).toEqual([])
    // Still a net in view: silent for its full time since the return, it says so, and starts it again.
    await wait(1000)
    expect(errors).toEqual([NO_FIX])
    await wait(2000)
    await flush()
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(2)
  })

  it('the silence net, out of view with no event to say so (some web views): the timer says nothing then', async () => {
    const made = makePlugin('granted')
    const { position } = await pageWith(made)
    const errors: string[] = []
    position.subscribeFix(() => {}, (m) => errors.push(m))
    await flush()
    visibility = 'hidden'
    await wait(90_000)
    expect(errors).toEqual([])
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
  })

  it('the silence net, the script stopped 60 s (a locked phone) and woken: the late timer says nothing, and counts afresh', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], shouldAdvanceTime: true })
    const made = makePlugin('granted')
    const { position } = await pageWith(made)
    const errors: string[] = []
    position.subscribeFix(() => {}, (m) => errors.push(m))
    await flush()
    await wait(30_000)
    // The script stops: the clock goes on 60 s, no timer runs; on waking, the one due fires late.
    vi.setSystemTime(Date.now() + 60_000)
    await wait(15_000)
    expect(errors).toEqual([])
    // Counted afresh from waking: silent for the full time in view, then said.
    await wait(44_000)
    expect(errors).toEqual([])
    await wait(1000)
    expect(errors).toEqual([NO_FIX])
  })

  it('"no fix in time" is said once to each page watch until a fix comes; the restarts go on; then said again', async () => {
    const made = makePlugin('granted')
    const { position } = await pageWith(made)
    const shared: string[] = []
    const locate: number[] = []
    position.subscribeFix(() => {}, (m) => shared.push(m))
    navigator.geolocation.watchPosition(() => {}, (e) => locate.push(e.code), { enableHighAccuracy: true, timeout: 20_000 })
    await flush()
    for (let round = 0; round < 3; round++) {
      made.fail(round === 1 ? NO_POSITION() : TIMEOUT())
      await wait(2000)
      await flush()
    }
    expect(shared).toEqual([NO_FIX])
    expect(locate).toEqual([3])
    // Restarted every time underneath: two plugin watches, each started 1 + 3 times.
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(8)
    expect(made.watches.size).toBe(2)
    // A fix, then another timeout: said again.
    made.fix(0)
    made.fail(TIMEOUT())
    await flush()
    expect(shared).toEqual([NO_FIX, NO_FIX])
    expect(locate).toEqual([3, 3])
    // A refusal is always said.
    await wait(2000)
    await flush()
    made.fail(Object.assign(new Error('Location permission request was denied.'), { code: 'OS-PLUG-GLOC-0003' }))
    expect(locate).toEqual([3, 3, 1])
  })

  it('a refused watch gets no silence net: nothing said or started 45 s on', async () => {
    const made = makePlugin('granted')
    await pageWith(made)
    const codes: number[] = []
    navigator.geolocation.watchPosition(() => {}, (e) => codes.push(e.code))
    await flush()
    made.fail(Object.assign(new Error('Location permission request was denied.'), { code: 'OS-PLUG-GLOC-0003' }))
    await wait(60_000)
    await flush()
    expect(codes).toEqual([1])
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
    // Nor after the page comes back into view.
    await pageGoes('hidden')
    await pageGoes('visible')
    await wait(60_000)
    expect(codes).toEqual([1])
  })

  for (const code of ['OS-PLUG-GLOC-0003', 'OS-PLUG-GLOC-0007', 'OS-PLUG-GLOC-0008', 'OS-PLUG-GLOC-0009', 'OS-PLUG-GLOC-0017']) {
    it(`${code} from a watch: a refusal, said as today; not started again; the web not asked`, async () => {
      const made = makePlugin('granted')
      const { position } = await pageWith(made)
      const errors: string[] = []
      position.subscribeFix(() => {}, (m) => errors.push(m))
      await flush()
      made.fail(Object.assign(new Error('Refused.'), { code }))
      await wait(3000)
      await flush()
      expect(errors).toEqual(['location is turned off for this app. Tap Locate on the map to see how to turn it on.'])
      expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
      expect(webCalls()).toBe(0)
    })
  }

  for (const how of ['cleared', 'moved to the web'] as const) {
    it(`a watch ${how} while the plugin’s is still starting: that one is cleared when it answers`, async () => {
      const made = makePlugin('granted')
      const real = made.plugin.watchPosition.getMockImplementation()!
      let answer: () => void = () => {}
      made.plugin.watchPosition.mockImplementationOnce(async (o, cb) => {
        await new Promise<void>((r) => (answer = r))
        return real(o, cb)
      })
      await pageWith(made)
      const id = navigator.geolocation.watchPosition(() => {})
      await flush()
      if (how === 'cleared') navigator.geolocation.clearWatch(id)
      else {
        // Another call's fault moves the page to the web.
        made.plugin.getCurrentPosition.mockRejectedValueOnce(new Error('UNIMPLEMENTED'))
        navigator.geolocation.getCurrentPosition(() => {})
        await flush()
        expect(web.watchPosition).toHaveBeenCalledTimes(1)
      }
      await act(async () => answer())
      await flush()
      expect(made.plugin.clearWatch).toHaveBeenCalledWith({ id: 'w1' })
      expect(made.watches.size).toBe(0)
    })
  }

  it('after the web takes over: a late plugin fix is not heard; a clear stops the web watch', async () => {
    const made = makePlugin('granted')
    made.plugin.clearWatch.mockImplementation(async () => {}) // its clear never takes
    await pageWith(made)
    const fixes: unknown[] = []
    const id = navigator.geolocation.watchPosition((p) => fixes.push(p))
    await flush()
    made.fail(new Error('UNIMPLEMENTED'))
    await flush()
    expect(web.watchPosition).toHaveBeenCalledTimes(1)
    made.fix(0)
    expect(fixes).toHaveLength(0)
    navigator.geolocation.clearWatch(id)
    expect(web.clearWatch).toHaveBeenCalledWith(1)
  })

  it('after a clear: a plugin fix is not heard, and a restart waiting is dropped', async () => {
    const made = makePlugin('granted')
    made.plugin.clearWatch.mockImplementation(async () => {})
    await pageWith(made)
    const fixes: unknown[] = []
    const id = navigator.geolocation.watchPosition((p) => fixes.push(p), () => {})
    await flush()
    made.fail(TIMEOUT())
    navigator.geolocation.clearWatch(id)
    made.fix(0)
    await wait(3000)
    await flush()
    expect(fixes).toHaveLength(0)
    expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
  })

  it('GPS info with a standing phone: no speed shown where the phone has none (not "-3.6 km/h")', async () => {
    const made = makePlugin('granted')
    await pageWith(made)
    const { default: GpsInfoPanel } = await import('../src/components/GpsInfoPanel')
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => root.render(createElement(GpsInfoPanel, { onClose() {}, onNotify() {} } as never)))
    await flush()
    await act(async () => made.fix(0, { speed: -1, course: -1 }))
    await flush()
    expect(host.textContent).toContain("50°30")
    expect(host.textContent).not.toMatch(/-\s?\d+(\.\d+)?\s?(km\/h|mph|m\/s)/)
    await act(async () => root.unmount())
    host.remove()
  })

  const FAULTS: [string, (m: Made) => void, boolean][] = [
    ['the watch won’t start (an error from watchPosition, a code that isn’t a refusal, a timeout or "no position")', (m) => m.plugin.watchPosition.mockRejectedValueOnce(Object.assign(new Error('Google Play Services error.'), { code: 'OS-PLUG-GLOC-0015' })), false],
    ['an error from the plugin while watching', () => {}, true],
    ['the permission check fails (not a refusal)', (m) => m.plugin.checkPermissions.mockRejectedValueOnce(new Error('UNIMPLEMENTED')), false],
    ['the plugin has gone (its calls throw)', (m) => {
      for (const c of CALLS) m.plugin[c].mockImplementation(() => { throw new TypeError('Geolocation.watchPosition is not a function') })
    }, false],
  ]
  for (const [how, breakIt, midway] of FAULTS) {
    it(`${how}: the web API takes over at once and quietly, and the fixes go on`, async () => {
      const made = makePlugin('granted')
      if (!midway) breakIt(made)
      const { position } = await pageWith(made)
      const fixes: { lat: number }[] = []
      const errors: string[] = []
      position.subscribeFix((f) => fixes.push(f), (m) => errors.push(m))
      await flush()
      if (midway) {
        made.fix(0)
        made.fail(Object.assign(new Error('Google Play Services error.'), { code: 'OS-PLUG-GLOC-0015' }))
        await flush()
        expect(made.plugin.clearWatch).toHaveBeenCalledWith({ id: 'w1' })
      }
      expect(web.watchPosition).toHaveBeenCalledTimes(1)
      webFix(-120.21, 50.51)
      expect(fixes.at(-1)).toMatchObject({ lat: 50.51 })
      expect(errors).toEqual([])
      // From now on, the web: a new subscriber shares its one watch, and Locate's own watch goes to the web.
      position.subscribeFix(() => {})
      expect(web.watchPosition).toHaveBeenCalledTimes(1)
      const pluginWatches = made.plugin.watchPosition.mock.calls.length
      navigator.geolocation.watchPosition(() => {})
      await flush()
      expect(web.watchPosition).toHaveBeenCalledTimes(2)
      expect(made.plugin.watchPosition.mock.calls.length).toBe(pluginWatches)
    })
  }

  it('the permission checks read the plugin, which never prompts: allowed, refused, undecided, approximate only', async () => {
    for (const [plugin, want] of [
      [{ location: 'granted', coarseLocation: 'granted' }, 'granted'],
      [{ location: 'denied', coarseLocation: 'granted' }, 'granted'],
      [{ location: 'denied', coarseLocation: 'denied' }, 'denied'],
      [{ location: 'prompt-with-rationale', coarseLocation: 'prompt' }, 'prompt'],
    ] as const) {
      const made = makePlugin('prompt')
      made.plugin.checkPermissions.mockResolvedValue(plugin as never)
      const { help } = await pageWith(made)
      expect(await help.locationPermission()).toBe(want)
      expect(await help.locationAllowed()).toBe(want === 'granted')
      expect(made.plugin.requestPermissions).not.toHaveBeenCalled()
      expect(webQuery).not.toHaveBeenCalled()
    }
    // Location off on the phone: refused, not "can't tell".
    const off = makePlugin('granted')
    off.plugin.checkPermissions.mockRejectedValue(Object.assign(new Error('Location services are not enabled.'), { code: 'OS-PLUG-GLOC-0007' }))
    expect(await (await pageWith(off)).help.locationPermission()).toBe('denied')
    // Any other permission: the web's own answer.
    await navigator.permissions.query({ name: 'notifications' as PermissionName })
    expect(webQuery).toHaveBeenCalledWith({ name: 'notifications' })
  })

  it('Locate’s own calls: one fix through the plugin; a later watch’s timeout of 0 never reaches it', async () => {
    const made = makePlugin('granted')
    await pageWith(made)
    const got = await new Promise<GeolocationPosition>((ok) => navigator.geolocation.getCurrentPosition(ok))
    expect(got.coords.latitude).toBe(50.5)
    navigator.geolocation.watchPosition(() => {}, null, { maximumAge: 600_000, timeout: 0 })
    await flush()
    expect(made.plugin.watchPosition.mock.calls[0][0]).toMatchObject({ timeout: 30_000, maximumAge: 600_000 })
    expect(webCalls()).toBe(0)
  })

  it('a watch cleared while the plugin is still being asked leaves none running', async () => {
    const made = makePlugin('prompt', 'granted')
    let answer: () => void = () => {}
    made.plugin.requestPermissions.mockImplementationOnce(() => new Promise((r) => (answer = () => r({ location: 'granted', coarseLocation: 'granted' }))))
    await pageWith(made)
    const id = navigator.geolocation.watchPosition(() => {})
    await flush()
    navigator.geolocation.clearWatch(id)
    await act(async () => answer())
    await flush()
    expect(made.plugin.watchPosition).not.toHaveBeenCalled()
    expect(made.watches.size).toBe(0)
  })
})

// ---- The whole page, both builds ----

const BUILDS = [
  ['the crew app’s build', true],
  ['the website', false],
] as const
let OWNER = 'u-geo-0'
let people = 0
const unmounts: (() => Promise<void>)[] = []
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u().catch(() => {})
  await new Promise((r) => setTimeout(r, 150)) // the page's Back entries unwind after it goes
  vi.doUnmock('../src/lib/embedded')
  history.replaceState(null, '', '/')
})

async function startApp(embedded: boolean, made: Made, before?: () => Promise<void>) {
  OWNER = `u-geo-${++people}`
  localStorage.clear()
  localStorage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: OWNER }))
  URL.createObjectURL = vi.fn(() => 'blob:fake')
  URL.revokeObjectURL = vi.fn()
  vi.resetModules()
  vi.doMock('../src/lib/embedded', () => ({ EMBEDDED: embedded }))
  inApp(made.plugin)
  await before?.()
  const { installAppGeolocation } = await import('../src/lib/app-geolocation')
  expect(installAppGeolocation()).not.toBeNull()
  const { default: App } = await import('../src/App')
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  unmounts.push(async () => {
    await act(async () => root.unmount())
    host.remove()
  })
  await act(async () => root.render(createElement(App)))
  await flush()
  await flush()
  return {
    host,
    bar: (id: string) => host.querySelector<HTMLButtonElement>(`[data-ctl=bar-${id}]`)!,
    toast: () => host.querySelector('.toast')?.textContent ?? '',
    click: async (el: HTMLElement | null) => {
      await act(async () => el!.click())
      await flush()
    },
  }
}
const planCalls = (m: Made) => m.plugin.watchPosition.mock.calls.length + m.plugin.getCurrentPosition.mock.calls.length

for (const [build, embedded] of BUILDS) {
  describe(`the whole page with the app’s plugin, in ${build}`, () => {
    for (const state of ['prompt', 'granted', 'denied'] as const) {
      it(`location ${state}: as the page opens, ${state === 'granted' ? 'My Maps watches through the plugin' : 'nothing asks'}; the web never called`, async () => {
        const made = makePlugin(state)
        await startApp(embedded, made)
        expect(planCalls(made)).toBe(state === 'granted' ? 1 : 0)
        expect(made.plugin.requestPermissions).not.toHaveBeenCalled()
        expect(webCalls()).toBe(0)
      })
    }

    it('a recording: the tap asks through the plugin, the track grows from its fixes, and on through the web when the plugin fails', async () => {
      const made = makePlugin('prompt', 'granted')
      const page = await startApp(embedded, made)
      await page.click(page.bar('track'))
      await flush()
      expect(made.plugin.requestPermissions).toHaveBeenCalledTimes(1)
      expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
      const t0 = Date.now()
      for (let i = 0; i < 4; i++) await act(async () => made.fix(i * 20, {}, t0 + i * 1000))
      await flush()
      const chip = () => page.host.querySelector('.track-chip')?.textContent ?? ''
      expect(chip()).toMatch(/60 m/)
      expect(webCalls()).toBe(0)
      // The plugin fails: the web takes over, and the same recording goes on.
      await act(async () => made.fail(Object.assign(new Error('Location settings error.'), { code: 'OS-PLUG-GLOC-0016' })))
      await flush()
      expect(web.watchPosition).toHaveBeenCalledTimes(1)
      for (let i = 4; i < 7; i++) await act(async () => webFix(-120.2, 50.5 + (i * 20) / 111_195))
      await flush()
      expect(chip()).toMatch(/12\d m/)
    })

    it('a navigation that arrives in this visit: through the plugin, it keeps listening, and Mark says where you are', async () => {
      const made = makePlugin('granted')
      const page = await startApp(embedded, made, async () => {
        localStorage.setItem(
          `carmanah-maps.${OWNER}.nav-session`,
          JSON.stringify({ waypoints: [{ id: 'w1', name: 'Made-up point', position: [-120.2, 50.5] }], index: 0, finished: false, alerted: 'none', startedAt: Date.now() }),
        )
        const { saveLastMap } = await import('../src/lib/library/viewer')
        saveLastMap(OWNER, { kind: 'base' })
      })
      const t0 = Date.now() - 30 * 10_000
      for (let i = 0; i <= 5; i++) await act(async () => made.fix(-(5 - i) * 20, {}, t0 + i * 10_000))
      await flush()
      expect(page.host.querySelector('.nav-panel.finished')?.textContent).toContain('Arrived')
      for (let i = 1; i <= 25; i++) await act(async () => made.fix(i * 20, {}, t0 + (5 + i) * 10_000))
      await flush()
      expect(made.plugin.clearWatch).not.toHaveBeenCalled()
      const position = await import('../src/lib/position')
      const mark = await import('../src/lib/mark')
      const placement = mark.placeMark({
        crosshair: [-125, 55],
        fix: position.lastFix(),
        ageMs: position.fixAgeMs(),
        location: mark.locationStatus('off', position.positionWatching(), position.positionDenied()),
      })
      expect(mark.markHeadline(placement, (m) => `${m} m`)).toBe('Marked where you are, ±5 m')
      expect(webCalls()).toBe(0)
    })

    it('an armed fence from an earlier visit: says why, asks through the plugin, and alerts on crossing it', async () => {
      const made = makePlugin('prompt', 'granted')
      const page = await startApp(embedded, made, async () => {
        const store = await import('../src/lib/store')
        await store.saveFeature({
          id: 'fence-1', kind: 'pin', name: 'Made-up fence', notes: '', color: '#000000', coordinates: [-120.2, 50.5],
          layerId: 'made-up-layer', geofence: { enabled: true, radiusM: 100 }, createdAt: 1, updatedAt: 1,
        } as never)
      })
      await flush()
      expect(page.toast()).toContain('Geofence alerts are on: they need your location.')
      expect(made.plugin.requestPermissions).toHaveBeenCalledTimes(1)
      expect(made.plugin.watchPosition).toHaveBeenCalledTimes(1)
      await act(async () => made.fix(500))
      await act(async () => made.fix(0))
      await flush()
      expect(page.toast()).toContain('Entered Made-up fence')
      await act(async () => made.fix(500))
      await flush()
      expect(page.toast()).toContain('LEFT Made-up fence')
      expect(webCalls()).toBe(0)
    })
  })
}
