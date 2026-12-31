/**
 * Positions through the app's own Geolocation plugin, where the app has one
 * (Capacitor's, major 8: docs/crew-app-handoff.md §6), so the phone asks
 * with the app's own words and not the web view's.
 *
 * At start, and only where `Capacitor` offers a plugin registered as
 * `Geolocation` with every call the page uses, a stand-in takes the place of
 * `navigator.geolocation` (watchPosition, getCurrentPosition, clearWatch)
 * and answers the Permissions API's question about geolocation. So the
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

/** The plugin's documented words for location off on the phone, for an error that comes with no code. */
const LOCATION_OFF_WORDS = /location services are not enabled/i

function outcomeOf(err: unknown): Outcome {
  const e = err as { code?: unknown; message?: unknown } | null
  const code = typeof e?.code === 'string' ? e.code : ''
  if (REFUSED_CODES.has(code)) return 'refused'
  if (code === TIMEOUT_CODE) return 'timeout'
  if (!code && typeof e?.message === 'string' && LOCATION_OFF_WORDS.test(e.message)) return 'refused'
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

/** A number the phone has, or null: a negative course, speed or accuracy is the phone saying it has none. */
const known = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/**
 * A plugin fix in the web's shape, with null for what the phone doesn't have
 * (as the web gives it). The direction of travel is the course where the fix
 * has one at all (iOS: a standing phone's is -1, so none), never the way the
 * phone faces; otherwise the plugin's heading (Android: the bearing).
 */
function webPosition(p: AppPosition): GeolocationPosition {
  const c = p.coords
  const altitudeAccuracy = c.altitudeAccuracy == null ? null : known(c.altitudeAccuracy)
  const coords = {
    latitude: c.latitude,
    longitude: c.longitude,
    accuracy: c.accuracy,
    // An altitude whose accuracy is negative is not one (iOS).
    altitude: c.altitudeAccuracy != null && altitudeAccuracy == null ? null : (c.altitude ?? null),
    altitudeAccuracy,
    speed: known(c.speed),
    heading: typeof c.course === 'number' ? known(c.course) : known(c.heading),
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
  /** Which plugin watch is this page watch's now: a callback from an earlier one is not heard. */
  run: number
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

  private stopApp(w: Watch, id = w.appId): void {
    if (w.appId === id) w.appId = undefined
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
      await this.watchApp(w)
    } catch (err) {
      const outcome = outcomeOf(err)
      if (outcome === 'fault') return this.fallBack()
      if (!w.cleared && !this.onWeb) w.fail?.(outcome === 'refused' ? REFUSED() : TIMED_OUT())
    }
  }

  /** The plugin's watch for this page watch: one at a time, each heard only while it is the latest. */
  private async watchApp(w: Watch): Promise<void> {
    const run = ++w.run
    const id = await this.plugin.watchPosition(appOptions(w.options, true), (position, err) => {
      if (w.run === run) this.heard(w, position, err)
    })
    // Cleared, moved to the web, or started again (a plugin may call back before it answers),
    // while it was starting: cleared, and never taken for the current one.
    if (w.cleared || this.onWeb || w.run !== run) return this.stopApp(w, id)
    w.appId = id
  }

  /**
   * After "no fix in time" the plugin's watch is started again, the permission
   * already given: its documentation doesn't say whether a watch goes on after
   * reporting one. The old one is cleared first, so a page watch never has two.
   */
  private restart(w: Watch): void {
    if (w.cleared || this.onWeb) return
    this.stopApp(w)
    void this.watchApp(w).catch((err) => {
      if (outcomeOf(err) !== 'refused') return this.fallBack()
      if (!w.cleared && !this.onWeb) w.fail?.(REFUSED())
    })
  }

  private heard(w: Watch, position: AppPosition | null, err: unknown): void {
    if (w.cleared || this.onWeb) return
    if (position && err == null) return w.ok(webPosition(position))
    const outcome = outcomeOf(err)
    if (outcome === 'fault') return this.fallBack()
    w.fail?.(outcome === 'refused' ? REFUSED() : TIMED_OUT())
    if (outcome === 'timeout') this.restart(w)
  }

  watchPosition = (ok: PositionCallback, fail?: PositionErrorCallback | null, options?: PositionOptions): number => {
    const id = this.next++
    const w: Watch = { ok, fail, options, cleared: false, run: 0 }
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
