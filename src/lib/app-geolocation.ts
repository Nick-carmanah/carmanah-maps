/**
 * Positions through the app's own Geolocation plugin, where the app has one
 * (Capacitor's, major 8: docs/crew-app-handoff.md §6), so the phone asks
 * with the app's own words and not the web view's.
 *
 * At start, and only where `Capacitor` offers a plugin registered as
 * `Geolocation` with every call the page uses, a stand-in takes the place of
 * `navigator.geolocation` (watchPosition, getCurrentPosition, clearWatch)
 * and answers `navigator.permissions.query({ name: 'geolocation' })`. So the
 * page's one watcher (src/lib/position.ts), MapLibre's Locate control, and
 * every "is location allowed / refused?" check (src/lib/location-help.ts,
 * and MapLibre's own) use the plugin unchanged, and nothing calls the web
 * API while the plugin serves, so the phone never asks twice. Anywhere else
 * nothing is installed and the page is as it was.
 *
 * - **Asking:** only where the page would have asked the web API, which is
 *   on a tap that needs location or a carry-over that says why (#97's rule).
 *   The plugin is asked first whether location is allowed
 *   (`checkPermissions`, which never prompts), and if not decided, it asks
 *   (`requestPermissions`), with no time limit: the person may be reading
 *   the prompt.
 * - **Refused** by the person, or location off for the app or the phone: told
 *   to the page as the web tells it (code 1), and the web API is not asked
 *   behind their back.
 * - **No fix in time:** the web's "timeout" (code 3); the watch carries on.
 * - **Anything else** (an error from a call, a call that throws, a watch that
 *   won't start, a plugin gone): the web API takes over at once and quietly,
 *   for the rest of the visit, every watch running moving across, so a
 *   recording, navigation, armed fences and Mark keep getting fixes.
 */
import { geolocationPlugin, nativeCapacitor, type AppPermissionStatus, type AppPosition, type AppPositionOptions, type GeolocationPlugin } from './storage/capacitor'

/** The plugin's codes (major 8) for a refusal, or location off for the app or the phone. */
const REFUSED_CODES = new Set(['OS-PLUG-GLOC-0003', 'OS-PLUG-GLOC-0007', 'OS-PLUG-GLOC-0008', 'OS-PLUG-GLOC-0009', 'OS-PLUG-GLOC-0017'])
/** The plugin's code for "could not obtain location in time". */
const TIMEOUT_CODE = 'OS-PLUG-GLOC-0010'

/** A wait for a fix where the page sets none (the web's is endless; the plugin's must be a positive number). */
export const APP_FIX_WAIT_MS = 30_000
/** A watch's fixes about once a second, as the web gives them (the plugin's own default on Android is its timeout, 10 s). */
export const APP_WATCH_INTERVAL_MS = 1000

type Outcome = 'refused' | 'timeout' | 'fault'

function outcomeOf(err: unknown): Outcome {
  const e = err as { code?: unknown; message?: unknown } | null
  const code = typeof e?.code === 'string' ? e.code : ''
  if (REFUSED_CODES.has(code)) return 'refused'
  if (code === TIMEOUT_CODE) return 'timeout'
  return 'fault'
}

/** The web's state from the plugin's answer: either kind of location granted is allowed (precision is read from each fix). */
function stateOf(status: AppPermissionStatus): PermissionState {
  const kinds = [status.location, status.coarseLocation ?? status.location]
  if (kinds.includes('granted')) return 'granted'
  return kinds.every((k) => k === 'denied') ? 'denied' : 'prompt'
}

function webError(code: 1 | 2 | 3, message: string): GeolocationPositionError {
  return { code, message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError
}
const REFUSED = () => webError(1, 'User denied Geolocation')
const TIMED_OUT = () => webError(3, 'Timeout expired')

/** A plugin fix in the web's shape. The direction of travel is the course where the plugin has one. */
function webPosition(p: AppPosition): GeolocationPosition {
  const c = p.coords
  const course = typeof c.course === 'number' && c.course >= 0 ? c.course : null
  const coords = {
    latitude: c.latitude,
    longitude: c.longitude,
    accuracy: c.accuracy,
    altitude: c.altitude ?? null,
    altitudeAccuracy: c.altitudeAccuracy ?? null,
    speed: c.speed ?? null,
    heading: course ?? c.heading ?? null,
  }
  return { coords: { ...coords, toJSON: () => coords }, timestamp: p.timestamp, toJSON: () => ({ coords, timestamp: p.timestamp }) } as GeolocationPosition
}

function appOptions(o: PositionOptions | undefined, watch: boolean): AppPositionOptions {
  const timeout = typeof o?.timeout === 'number' && o.timeout > 0 && Number.isFinite(o.timeout) ? o.timeout : APP_FIX_WAIT_MS
  return {
    enableHighAccuracy: o?.enableHighAccuracy ?? false,
    timeout,
    maximumAge: o?.maximumAge ?? 0,
    ...(watch ? { interval: APP_WATCH_INTERVAL_MS, minimumUpdateInterval: APP_WATCH_INTERVAL_MS } : {}),
  }
}

function permissionStatus(state: PermissionState): PermissionStatus {
  return {
    name: 'geolocation',
    state,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false,
  } as unknown as PermissionStatus
}

interface Watch {
  ok: PositionCallback
  fail: PositionErrorCallback | null | undefined
  options: PositionOptions | undefined
  appId?: string
  webId?: number
  cleared: boolean
}

export class AppGeolocation {
  private readonly watches = new Map<number, Watch>()
  private next = 1
  /** The web API took over (for the rest of the visit). */
  onWeb = false

  constructor(
    private readonly plugin: GeolocationPlugin,
    private readonly web: Geolocation | undefined,
    private readonly webPermissions: Permissions | undefined,
  ) {}

  /** Allowed, or refused: asked where it isn't decided, on what needs a position now. */
  private async ask(): Promise<boolean> {
    let status = await this.plugin.checkPermissions()
    if (stateOf(status) === 'prompt') status = await this.plugin.requestPermissions()
    return stateOf(status) === 'granted'
  }

  /** The web API from now on, quietly; every watch running moves across. */
  private fallBack(): void {
    if (this.onWeb) return
    this.onWeb = true
    for (const w of this.watches.values()) {
      this.stopApp(w)
      if (!w.cleared) w.webId = this.web?.watchPosition(w.ok, w.fail ?? undefined, w.options)
    }
  }

  private stopApp(w: Watch): void {
    const id = w.appId
    w.appId = undefined
    if (id === undefined) return
    try {
      void Promise.resolve(this.plugin.clearWatch({ id })).catch(() => {})
    } catch {
      // The plugin is gone: nothing left to stop.
    }
  }

  private async startApp(w: Watch): Promise<void> {
    try {
      if (!(await this.ask())) {
        if (!w.cleared && !this.onWeb) w.fail?.(REFUSED())
        return
      }
      if (w.cleared || this.onWeb) return
      const id = await this.plugin.watchPosition(appOptions(w.options, true), (position, err) => this.heard(w, position, err))
      w.appId = id
      // Cleared, or moved to the web, while it was starting.
      if (w.cleared || this.onWeb) this.stopApp(w)
    } catch (err) {
      const outcome = outcomeOf(err)
      if (outcome === 'fault') return this.fallBack()
      if (!w.cleared && !this.onWeb) w.fail?.(outcome === 'refused' ? REFUSED() : TIMED_OUT())
    }
  }

  private heard(w: Watch, position: AppPosition | null, err: unknown): void {
    if (w.cleared || this.onWeb) return
    if (position && err == null) return w.ok(webPosition(position))
    const outcome = outcomeOf(err)
    if (outcome === 'fault') return this.fallBack()
    w.fail?.(outcome === 'refused' ? REFUSED() : TIMED_OUT())
  }

  watchPosition = (ok: PositionCallback, fail?: PositionErrorCallback | null, options?: PositionOptions): number => {
    const id = this.next++
    const w: Watch = { ok, fail, options, cleared: false }
    this.watches.set(id, w)
    if (this.onWeb) w.webId = this.web?.watchPosition(ok, fail ?? undefined, options)
    else void this.startApp(w)
    return id
  }

  clearWatch = (id: number): void => {
    const w = this.watches.get(id)
    if (!w) return
    this.watches.delete(id)
    w.cleared = true
    if (w.webId !== undefined) this.web?.clearWatch(w.webId)
    this.stopApp(w)
  }

  getCurrentPosition = (ok: PositionCallback, fail?: PositionErrorCallback | null, options?: PositionOptions): void => {
    const onWeb = () => this.web?.getCurrentPosition(ok, fail ?? undefined, options)
    if (this.onWeb) return void onWeb()
    void (async () => {
      try {
        if (!(await this.ask())) return void fail?.(REFUSED())
        if (this.onWeb) return void onWeb()
        ok(webPosition(await this.plugin.getCurrentPosition(appOptions(options, false))))
      } catch (err) {
        const outcome = outcomeOf(err)
        if (outcome !== 'fault') return void fail?.(outcome === 'refused' ? REFUSED() : TIMED_OUT())
        this.fallBack()
        onWeb()
      }
    })()
  }

  /** `navigator.permissions.query`: geolocation from the plugin (never a prompt); anything else, the web's. */
  query = async (descriptor: PermissionDescriptor): Promise<PermissionStatus> => {
    if (descriptor?.name === 'geolocation' && !this.onWeb) {
      try {
        return permissionStatus(stateOf(await this.plugin.checkPermissions()))
      } catch (err) {
        // Location off for the phone is a refusal; anything else, the web from now on.
        if (outcomeOf(err) === 'refused') return permissionStatus('denied')
        this.fallBack()
      }
    }
    if (!this.webPermissions) throw new TypeError('The Permissions API is not available')
    return this.webPermissions.query(descriptor)
  }
}

/**
 * Put the stand-in in place, once, before anything asks for a position (main.tsx),
 * and only where the app has the plugin with every call. Returns it, or null.
 */
export function installAppGeolocation(nav: Navigator = navigator): AppGeolocation | null {
  let plugin: GeolocationPlugin | null = null
  try {
    const cap = nativeCapacitor()
    plugin = cap ? geolocationPlugin(cap) : null
  } catch {
    return null
  }
  if (!plugin) return null
  const web = nav.geolocation
  const webPermissions = nav.permissions
  const stand = new AppGeolocation(plugin, web, webPermissions)
  try {
    Object.defineProperty(nav, 'permissions', { configurable: true, value: { query: stand.query } })
    try {
      Object.defineProperty(nav, 'geolocation', {
        configurable: true,
        value: { watchPosition: stand.watchPosition, clearWatch: stand.clearWatch, getCurrentPosition: stand.getCurrentPosition },
      })
    } catch (err) {
      Object.defineProperty(nav, 'permissions', { configurable: true, value: webPermissions })
      throw err
    }
  } catch {
    // Can't be put in place here: the web API, as without the plugin.
    return null
  }
  return stand
}
