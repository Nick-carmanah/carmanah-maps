// @vitest-environment jsdom
/**
 * Holding the screen on (src/lib/keep-awake.ts) in the four places that do
 * it: Send and receive by QR and track recording (src/hooks/useScreenAwake.ts),
 * navigation's "Screen on" (src/lib/nav-alerts.ts) and GPS averaging
 * (src/components/GpsAverageSheet.tsx).
 *
 * With no app plugin (the website, and the crew app until it offers one)
 * each place asks the web's Screen Wake Lock exactly as before: the first
 * test counts the requests at each moment. With the crew app's keep-awake
 * plugin (CarmanahKeepAwake, docs/crew-app-handoff.md §6), the app holds the
 * screen: asked once for however many holders, let go after the last, asked
 * again when the page is back in view, and the web lock used quietly
 * whenever the plugin is missing a call or refuses. The plugin here is made
 * up, on a made-up `window.Capacitor`.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GpsAverageSheet from '../src/components/GpsAverageSheet'
import { useScreenAwake } from '../src/hooks/useScreenAwake'
import { APP_CALL_LIMIT_MS, holdScreen } from '../src/lib/keep-awake'
import { keepScreenOn } from '../src/lib/nav-alerts'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

// ---- The web's Screen Wake Lock, as a browser runs it ----

type Sentinel = { release: () => Promise<void>; addEventListener: (type: string, f: () => void) => void }

/** Grants every request (or refuses, if told), and drops every lock when the page is hidden, as browsers do. */
const web = {
  requests: 0,
  refuse: false,
  /** When set, a request is granted only once this resolves. */
  slow: null as Promise<void> | null,
  held: new Set<Sentinel>(),
  request: vi.fn(async (): Promise<Sentinel> => {
    web.requests++
    if (web.refuse) throw new DOMException('Refused', 'NotAllowedError')
    if (web.slow) await web.slow
    const listeners: (() => void)[] = []
    const sentinel: Sentinel = {
      release: async () => {
        if (!web.held.delete(sentinel)) return
        for (const f of listeners) f()
      },
      addEventListener: (type, f) => {
        if (type === 'release') listeners.push(f)
      },
    }
    web.held.add(sentinel)
    return sentinel
  }),
}

let visibility: DocumentVisibilityState = 'visible'

async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) {
      if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0)
      else await new Promise((r) => setTimeout(r, 0))
    }
  })
}

/** Time passes (with the clock faked). */
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
  await settle()
}

async function pageGoes(state: DocumentVisibilityState) {
  visibility = state
  if (state === 'hidden') for (const s of [...web.held]) await s.release()
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await settle()
}

// ---- The four places, rendered as the app renders them ----

function Awake({ on }: { on: boolean }) {
  useScreenAwake(on)
  return null
}

const roots: Root[] = []
function mount(): { root: Root; el: HTMLElement } {
  const el = document.createElement('div')
  document.body.append(el)
  const root = createRoot(el)
  roots.push(root)
  return { root, el }
}

/** Send or receive by QR, or a track recording: useScreenAwake, on or off. */
async function awake() {
  const { root } = mount()
  const set = async (on: boolean) => {
    await act(async () => root.render(createElement(Awake, { on })))
    await settle()
  }
  return { set, unmount: () => act(async () => root.unmount()) }
}

/** The GPS averaging sheet, and its buttons. */
async function gpsSheet() {
  const { root, el } = mount()
  await act(async () =>
    root.render(createElement(GpsAverageSheet, { map: null, layers: [], onSave: () => {}, onClose: () => {} })),
  )
  const click = async (name: RegExp) => {
    const button = [...el.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''))
    if (!button) throw new Error(`no button ${name}`)
    await act(async () => button.click())
    await settle()
  }
  return { click, unmount: () => act(async () => root.unmount()) }
}

async function navigating(on: boolean) {
  keepScreenOn(on)
  await settle()
}

beforeEach(() => {
  web.requests = 0
  web.refuse = false
  web.slow = null
  web.held.clear()
  web.request.mockClear()
  visibility = 'visible'
  Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: web.request } })
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility })
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => visibility === 'hidden' })
  Object.defineProperty(navigator, 'geolocation', {
    configurable: true,
    value: { watchPosition: vi.fn(() => 1), clearWatch: vi.fn(), getCurrentPosition: vi.fn() },
  })
})

afterEach(async () => {
  keepScreenOn(false)
  for (const root of roots.splice(0)) await act(async () => root.unmount())
  document.body.replaceChildren()
  await settle()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('with no app plugin: the web lock, exactly as before', () => {
  it('asks the web at the same moments in all four places, and lets go where it did', async () => {
    // Send or receive by QR, or recording: asked at once, again at every return to view.
    const qr = await awake()
    await qr.set(true)
    expect(web.requests).toBe(1)
    expect(web.held.size).toBe(1)
    await pageGoes('hidden')
    expect(web.requests).toBe(1)
    await pageGoes('visible')
    expect(web.requests).toBe(2)
    expect(web.held.size).toBe(1)
    await qr.set(false)
    expect(web.held.size).toBe(0)
    await pageGoes('hidden')
    await pageGoes('visible')
    expect(web.requests).toBe(2)
    await qr.unmount()

    // Navigation's "Screen on": the same.
    web.requests = 0
    await navigating(true)
    expect(web.requests).toBe(1)
    expect(web.held.size).toBe(1)
    await pageGoes('hidden')
    await pageGoes('visible')
    expect(web.requests).toBe(2)
    expect(web.held.size).toBe(1)
    await navigating(false)
    expect(web.held.size).toBe(0)
    await pageGoes('hidden')
    await pageGoes('visible')
    expect(web.requests).toBe(2)

    // GPS averaging: asked at each start, not again on return to view; let go at the stop.
    web.requests = 0
    const gps = await gpsSheet()
    expect(web.requests).toBe(0)
    await gps.click(/^Start averaging$/)
    expect(web.requests).toBe(1)
    expect(web.held.size).toBe(1)
    await gps.click(/^Stop/)
    expect(web.held.size).toBe(0)
    await gps.click(/^Average again$/)
    expect(web.requests).toBe(2)
    await pageGoes('hidden')
    await pageGoes('visible')
    expect(web.requests).toBe(2)
    await gps.unmount()

    // Two at once: each asks for its own, as before.
    web.requests = 0
    const recording = await awake()
    await recording.set(true)
    await navigating(true)
    expect(web.requests).toBe(2)
    await pageGoes('hidden')
    await pageGoes('visible')
    expect(web.requests).toBe(4)
    await recording.set(false)
    await navigating(false)
    expect(web.held.size).toBe(0)
    await recording.unmount()
  })

  it('says nothing when the web refuses, in any of them', async () => {
    web.refuse = true
    const qr = await awake()
    await qr.set(true)
    await navigating(true)
    const gps = await gpsSheet()
    await gps.click(/^Start averaging$/)
    expect(web.requests).toBe(3)
    await qr.set(false)
    await navigating(false)
    await gps.unmount()
  })
})

describe('GPS averaging, with no app plugin', () => {
  it('lets go when the sheet closes mid-run', async () => {
    const gps = await gpsSheet()
    await gps.click(/^Start averaging$/)
    expect(web.held.size).toBe(1)
    await gps.unmount()
    expect(web.held.size).toBe(0)
  })

  it('lets go of a lock the web grants only after the stop', async () => {
    let grant = () => {}
    web.slow = new Promise<void>((r) => (grant = r))
    const gps = await gpsSheet()
    await gps.click(/^Start averaging$/)
    await gps.click(/^Stop/)
    grant()
    await settle()
    expect(web.requests).toBe(1)
    expect(web.held.size).toBe(0)
    await gps.unmount()
  })
})

// ---- The crew app's keep-awake plugin (made up) ----

type AppCall = 'keepAwake' | 'allowSleep'

/** What the made-up app was asked, in order. */
const asked: AppCall[] = []
/** A call's answer, as the app may give it (`{ awake }`, or nothing). */
type Answer = { awake?: boolean } | void
const plugin = {
  keepAwake: vi.fn(async (): Promise<Answer> => {
    asked.push('keepAwake')
    return undefined
  }),
  allowSleep: vi.fn(async (): Promise<Answer> => {
    asked.push('allowSleep')
    return undefined
  }),
}

/** A made-up crew app: `window.Capacitor`, with whatever plugin (or none) and more given. */
function inApp(keepAwake: Record<string, unknown> | null, more: Record<string, unknown> = {}) {
  vi.stubGlobal('Capacitor', {
    isNativePlatform: () => true,
    convertFileSrc: (uri: string) => uri,
    Plugins: keepAwake ? { CarmanahKeepAwake: keepAwake } : {},
    ...more,
  })
}

describe('with the crew app’s keep-awake plugin', () => {
  beforeEach(() => {
    asked.length = 0
    plugin.keepAwake.mockReset().mockImplementation(async () => {
      asked.push('keepAwake')
    })
    plugin.allowSleep.mockReset().mockImplementation(async () => {
      asked.push('allowSleep')
    })
    inApp(plugin)
  })

  it('one holder: the app holds the screen, then lets it sleep; the web is never asked', async () => {
    const recording = await awake()
    await recording.set(true)
    expect(asked).toEqual(['keepAwake'])
    await recording.set(false)
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
    expect(web.requests).toBe(0)
  })

  it('in each of the four places', async () => {
    const qr = await awake()
    await qr.set(true)
    await qr.set(false)
    await navigating(true)
    await navigating(false)
    const gps = await gpsSheet()
    await gps.click(/^Start averaging$/)
    await gps.click(/^Stop/)
    expect(asked).toEqual(['keepAwake', 'allowSleep', 'keepAwake', 'allowSleep', 'keepAwake', 'allowSleep'])
    expect(web.requests).toBe(0)
    await gps.unmount()
  })

  it('several at once: asked once, let go only after the last, exactly once', async () => {
    const recording = await awake()
    await recording.set(true)
    await navigating(true)
    const gps = await gpsSheet()
    await gps.click(/^Start averaging$/)
    expect(asked).toEqual(['keepAwake'])
    await recording.set(false)
    await gps.click(/^Stop/)
    expect(asked).toEqual(['keepAwake'])
    await navigating(false)
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
    expect(web.requests).toBe(0)
    await gps.unmount()
  })

  it('navigation’s "Screen on" asked twice is still one holder', async () => {
    await navigating(true)
    await navigating(true)
    await navigating(false)
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
  })

  it('a holder let go twice lets the screen sleep once', async () => {
    const letGo = holdScreen(() => () => {})
    await settle()
    letGo()
    letGo()
    await settle()
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
  })

  it('a holder that ends while the page is hidden lets the screen sleep, and nothing is asked on return', async () => {
    const recording = await awake()
    await recording.set(true)
    await pageGoes('hidden')
    await recording.set(false)
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
    await pageGoes('visible')
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
  })

  it('asks again each time the page is back in view while something holds', async () => {
    const recording = await awake()
    await recording.set(true)
    await pageGoes('hidden')
    expect(asked).toEqual(['keepAwake'])
    await pageGoes('visible')
    await pageGoes('hidden')
    await pageGoes('visible')
    expect(asked).toEqual(['keepAwake', 'keepAwake', 'keepAwake'])
    await recording.set(false)
    expect(asked).toEqual(['keepAwake', 'keepAwake', 'keepAwake', 'allowSleep'])
    expect(web.requests).toBe(0)
  })

  it('sends each call only after the one before has answered', async () => {
    let answer = () => {}
    plugin.keepAwake.mockImplementationOnce(
      () => new Promise<void>((r) => (answer = () => (asked.push('keepAwake'), r()))),
    )
    const recording = await awake()
    await recording.set(true)
    await recording.set(false)
    expect(plugin.allowSleep).not.toHaveBeenCalled()
    answer()
    await settle()
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
  })

  for (const [how, refuse] of [
    ['refuses', () => Promise.reject(new Error('Not now'))],
    ['throws', () => {
      throw new Error('Broken')
    }],
    ['answers { awake: false }', async () => ({ awake: false })],
  ] as const) {
    it(`keepAwake() ${how}: every holder uses the web lock, quietly, and lets go of it`, async () => {
      plugin.keepAwake.mockImplementation(refuse)
      const recording = await awake()
      await recording.set(true)
      expect(web.requests).toBe(1)
      // One that starts after the refusal goes straight to the web.
      await navigating(true)
      expect(web.requests).toBe(2)
      expect(web.held.size).toBe(2)
      // Back in view: the app is asked again; each holder asks the web again itself, once.
      await pageGoes('hidden')
      await pageGoes('visible')
      expect(plugin.keepAwake).toHaveBeenCalledTimes(2)
      expect(web.requests).toBe(4)
      await recording.set(false)
      await navigating(false)
      expect(web.held.size).toBe(0)
    })
  }

  for (const [how, answer] of [
    ['{ awake: true }', { awake: true }],
    ['with no awake', {}],
    ['nothing', undefined],
  ] as const) {
    it(`keepAwake() answers ${how}: held by the app, the web never asked`, async () => {
      plugin.keepAwake.mockImplementation(async () => {
        asked.push('keepAwake')
        return answer
      })
      const recording = await awake()
      await recording.set(true)
      await navigating(true)
      expect(asked).toEqual(['keepAwake'])
      expect(web.requests).toBe(0)
      await recording.set(false)
      await navigating(false)
    })
  }

  it('allowSleep()’s answer is not read: { awake: true } from it changes nothing', async () => {
    plugin.allowSleep.mockImplementation(async () => {
      asked.push('allowSleep')
      return { awake: true }
    })
    const qr = await awake()
    await qr.set(true)
    await qr.set(false)
    const recording = await awake()
    await recording.set(true)
    expect(asked).toEqual(['keepAwake', 'allowSleep', 'keepAwake'])
    expect(web.requests).toBe(0)
    await recording.set(false)
  })

  it('keepAwake() refuses once: the next holder asks the app again', async () => {
    plugin.keepAwake.mockRejectedValueOnce(new Error('Not now'))
    const qr = await awake()
    await qr.set(true)
    await qr.set(false)
    expect(web.requests).toBe(1)
    // Two start together: the second waits for the app's new answer, not the old refusal.
    const webLock = vi.fn(() => () => {})
    const letGoA = holdScreen(webLock)
    const letGoB = holdScreen(webLock)
    await settle()
    expect(plugin.keepAwake).toHaveBeenCalledTimes(2)
    expect(webLock).not.toHaveBeenCalled()
    letGoA()
    letGoB()
    await settle()
    expect(web.requests).toBe(1)
  })

  it('allowSleep() refuses: nothing is said, and the next holder is served as before', async () => {
    plugin.allowSleep.mockRejectedValue(new Error('Not now'))
    const qr = await awake()
    await qr.set(true)
    await qr.set(false)
    await qr.set(true)
    expect(plugin.keepAwake).toHaveBeenCalledTimes(2)
    expect(web.requests).toBe(0)
  })

  it('keepAwake absent: the web lock, at once, as with no plugin', async () => {
    inApp({ allowSleep: plugin.allowSleep })
    await navigating(true)
    expect(web.requests).toBe(1)
    await navigating(false)
    expect(plugin.allowSleep).not.toHaveBeenCalled()
  })

  it('allowSleep missing: the app is never asked, since it could not let the screen sleep again', async () => {
    inApp({ keepAwake: plugin.keepAwake })
    const recording = await awake()
    await recording.set(true)
    expect(web.requests).toBe(1)
    await recording.set(false)
    expect(plugin.keepAwake).not.toHaveBeenCalled()
    expect(web.held.size).toBe(0)
  })

  it('reads the app’s own list of the plugin’s calls, where a registered plugin answers any name', async () => {
    const sent: string[] = []
    const registerPlugin = () =>
      new Proxy({}, { get: (_target, name) => async () => void sent.push(String(name)) })
    // The list has only keepAwake: as if allowSleep were missing.
    inApp(null, { PluginHeaders: [{ name: 'CarmanahKeepAwake', methods: [{ name: 'keepAwake' }] }], registerPlugin })
    await navigating(true)
    await navigating(false)
    expect(sent).toEqual([])
    expect(web.requests).toBe(1)
    // Both on the list: the app is used.
    inApp(null, {
      PluginHeaders: [{ name: 'CarmanahKeepAwake', methods: [{ name: 'keepAwake' }, { name: 'allowSleep' }] }],
      registerPlugin,
    })
    await navigating(true)
    await navigating(false)
    expect(sent).toEqual(['keepAwake', 'allowSleep'])
    expect(web.requests).toBe(1)
  })

  it('GPS averaging closed mid-run lets the screen sleep', async () => {
    const gps = await gpsSheet()
    await gps.click(/^Start averaging$/)
    await gps.unmount()
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
  })

  it('finding the plugin goes wrong: the web lock, and nothing thrown into the caller', async () => {
    vi.stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      convertFileSrc: (u: string) => u,
      get Plugins(): never {
        throw new Error('Plugins broke')
      },
    })
    const recording = await awake()
    await recording.set(true)
    expect(web.requests).toBe(1)
    await recording.set(false)
    inApp(null, {
      PluginHeaders: [{ name: 'CarmanahKeepAwake', methods: [{ name: 'keepAwake' }, { name: 'allowSleep' }] }],
      registerPlugin: () => {
        throw new Error('registerPlugin broke')
      },
    })
    const gps = await gpsSheet()
    await gps.click(/^Start averaging$/)
    expect(web.requests).toBe(2)
    await gps.unmount()
    expect(web.held.size).toBe(0)
  })

  it('outside a native app (the website), the plugin is not looked for', async () => {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => false, convertFileSrc: (u: string) => u, Plugins: { CarmanahKeepAwake: plugin } })
    await navigating(true)
    await navigating(false)
    expect(asked).toEqual([])
    expect(web.requests).toBe(1)
  })
})

describe('a call the app does not answer in time', () => {
  /** A call that answers only when told to (or never). */
  function unanswered(name: AppCall) {
    const answers: { ok: () => void; no: () => void }[] = []
    plugin[name].mockImplementationOnce(
      () =>
        new Promise<void>((resolve, reject) => {
          answers.push({
            ok: () => {
              asked.push(name)
              resolve()
            },
            no: () => reject(new Error('Too late')),
          })
        }),
    )
    return answers
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    asked.length = 0
    plugin.keepAwake.mockReset().mockImplementation(async () => {
      asked.push('keepAwake')
    })
    plugin.allowSleep.mockReset().mockImplementation(async () => {
      asked.push('allowSleep')
    })
    inApp(plugin)
  })

  it('is a few seconds, well within the shortest time a screen goes off', () => {
    expect(APP_CALL_LIMIT_MS).toBe(5000)
  })

  it('leaves no timer behind once the app answers', async () => {
    const recording = await awake()
    await recording.set(true)
    await recording.set(false)
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
    expect(vi.getTimerCount()).toBe(0)
    // Nor once it refuses.
    plugin.keepAwake.mockRejectedValueOnce(new Error('Not now'))
    await recording.set(true)
    expect(web.requests).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    await recording.set(false)
  })

  it('an allowSleep() that answers late, with nothing holding, starts nothing more', async () => {
    const late = unanswered('allowSleep')
    const qr = await awake()
    await qr.set(true)
    await qr.set(false)
    await wait(APP_CALL_LIMIT_MS)
    late[0].ok()
    await settle()
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
    expect(plugin.allowSleep).toHaveBeenCalledTimes(1)
  })

  it('keepAwake() never answers: holders fall back to the web, and the next calls still go', async () => {
    plugin.keepAwake.mockImplementation(() => new Promise<void>(() => {}))
    const recording = await awake()
    await recording.set(true)
    await wait(APP_CALL_LIMIT_MS - 1)
    expect(web.requests).toBe(0)
    await wait(1)
    expect(web.requests).toBe(1)
    // A later holder goes straight to the web.
    await navigating(true)
    expect(web.requests).toBe(2)
    // Back in view: the app is asked again at once, not behind the unanswered call.
    await pageGoes('hidden')
    await pageGoes('visible')
    expect(plugin.keepAwake).toHaveBeenCalledTimes(2)
    await recording.set(false)
    await navigating(false)
    expect(web.held.size).toBe(0)
    // The last holder's allowSleep() is sent once the call before it is out of time.
    await wait(APP_CALL_LIMIT_MS)
    expect(plugin.allowSleep).toHaveBeenCalledTimes(1)
  })

  it('allowSleep() never answers, once: the next holder is still held, by the app', async () => {
    unanswered('allowSleep')
    const qr = await awake()
    await qr.set(true)
    await qr.set(false)
    expect(plugin.allowSleep).toHaveBeenCalledTimes(1)
    const recording = await awake()
    await recording.set(true)
    expect(plugin.keepAwake).toHaveBeenCalledTimes(1)
    await wait(APP_CALL_LIMIT_MS)
    expect(asked).toEqual(['keepAwake', 'keepAwake'])
    expect(web.requests).toBe(0)
    await recording.set(false)
    expect(asked).toEqual(['keepAwake', 'keepAwake', 'allowSleep'])
  })

  it('an allowSleep() carried out after a keepAwake() sent later: the app is asked again to hold the screen', async () => {
    const late = unanswered('allowSleep')
    // At 0 s the QR screen opens and closes; its allowSleep() is not answered.
    const qr = await awake()
    await qr.set(true)
    await qr.set(false)
    // At 4 s recording starts; its keepAwake() waits behind that call.
    await wait(APP_CALL_LIMIT_MS - 1000)
    const recording = await awake()
    await recording.set(true)
    expect(plugin.keepAwake).toHaveBeenCalledTimes(1)
    // At 5 s the allowSleep() runs out: the keepAwake() goes, and answers at once.
    await wait(1000)
    expect(asked).toEqual(['keepAwake', 'keepAwake'])
    // At 5.5 s the old allowSleep() is carried out after all.
    await wait(500)
    late[0].ok()
    await settle()
    // The last call the app carried out holds the screen, and the web is never asked.
    expect(asked).toEqual(['keepAwake', 'keepAwake', 'allowSleep', 'keepAwake'])
    expect(web.requests).toBe(0)
    await recording.set(false)
    expect(asked).toEqual(['keepAwake', 'keepAwake', 'allowSleep', 'keepAwake', 'allowSleep'])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('an allowSleep() answered slowly but in time: the waiting keepAwake() goes after it, once', async () => {
    const slow = unanswered('allowSleep')
    const qr = await awake()
    await qr.set(true)
    await qr.set(false)
    await wait(2000)
    const recording = await awake()
    await recording.set(true)
    await wait(APP_CALL_LIMIT_MS - 2000 - 1)
    slow[0].ok()
    await settle()
    expect(asked).toEqual(['keepAwake', 'allowSleep', 'keepAwake'])
    expect(plugin.keepAwake).toHaveBeenCalledTimes(2)
    await recording.set(false)
    expect(asked).toEqual(['keepAwake', 'allowSleep', 'keepAwake', 'allowSleep'])
  })

  it('a call waiting behind an unanswered one still answers its holder within the limit', async () => {
    unanswered('allowSleep')
    plugin.keepAwake.mockImplementation(async () => {
      asked.push('keepAwake')
    })
    const qr = await awake()
    await qr.set(true)
    await qr.set(false)
    await wait(APP_CALL_LIMIT_MS - 1000)
    // Asked 4 s into the unanswered call: sent when that one runs out, answered at once.
    plugin.keepAwake.mockImplementationOnce(() => new Promise<void>(() => {}))
    const recording = await awake()
    await recording.set(true)
    await wait(1000)
    expect(plugin.keepAwake).toHaveBeenCalledTimes(2)
    expect(web.requests).toBe(0)
    // That one never answers either: the web lock, 5 s after asking, not later.
    await wait(APP_CALL_LIMIT_MS - 1000 - 1)
    expect(web.requests).toBe(0)
    await wait(1)
    expect(web.requests).toBe(1)
    await recording.set(false)
  })

  it('an answer after the fallback, while something still holds: no error, nothing let go twice', async () => {
    const late = unanswered('keepAwake')
    const recording = await awake()
    await recording.set(true)
    await wait(APP_CALL_LIMIT_MS)
    expect(web.held.size).toBe(1)
    late[0].ok()
    await settle()
    expect(asked).toEqual(['keepAwake'])
    expect(web.held.size).toBe(1)
    await recording.set(false)
    expect(web.held.size).toBe(0)
    expect(asked).toEqual(['keepAwake', 'allowSleep'])
  })

  it('an answer after the last holder ended: the app is told again to let the screen sleep', async () => {
    const late = unanswered('keepAwake')
    const recording = await awake()
    await recording.set(true)
    await wait(APP_CALL_LIMIT_MS)
    await recording.set(false)
    expect(asked).toEqual(['allowSleep'])
    late[0].ok()
    await settle()
    expect(asked).toEqual(['allowSleep', 'keepAwake', 'allowSleep'])
    expect(web.held.size).toBe(0)
  })

  it('a late { awake: false }, after the fallback, changes nothing more', async () => {
    let late: (v: Answer) => void = () => {}
    plugin.keepAwake.mockImplementationOnce(() => new Promise<Answer>((r) => (late = r)))
    const recording = await awake()
    await recording.set(true)
    await wait(APP_CALL_LIMIT_MS)
    expect(web.requests).toBe(1)
    await recording.set(false)
    expect(web.held.size).toBe(0)
    await wait(APP_CALL_LIMIT_MS)
    const allowed = plugin.allowSleep.mock.calls.length
    // Not held after all: nothing to let go of, so no allowSleep() after it (as a late "held" would get).
    late({ awake: false })
    await settle()
    expect(plugin.allowSleep.mock.calls.length).toBe(allowed)
    expect(web.requests).toBe(1)
  })

  it('a refusal after the fallback changes nothing', async () => {
    const late = unanswered('keepAwake')
    const recording = await awake()
    await recording.set(true)
    await wait(APP_CALL_LIMIT_MS)
    late[0].no()
    await settle()
    expect(web.requests).toBe(1)
    await recording.set(false)
    expect(asked).toEqual(['allowSleep'])
  })
})
