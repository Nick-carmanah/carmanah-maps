/**
 * Positions come from the app's own Geolocation plugin where the app has one
 * (Capacitor's, major 8: docs/crew-app-handoff.md §6).
 *
 * At start, and only where `Capacitor` offers a plugin registered as
 * `Geolocation` with every call the page uses, a stand-in takes the place of
 * `navigator.geolocation` (watchPosition, getCurrentPosition, clearWatch)
 * and answers the Permissions API's question about geolocation. So the
 * page's one watcher (src/lib/position.ts), MapLibre's Locate control, and
 * every "is location allowed / refused?" check (src/lib/location-help.ts,
 * and MapLibre's own) use the plugin unchanged, and nothing calls the web
 * API while the plugin serves. Anywhere else nothing is installed and the
 * page is as it was.
 *
 * - **Asking:** only where the page would have asked the web API, which is
 *   on a tap that needs location or a carry-over that says why (#97's rule):
 *   `checkPermissions` (never prompts; at most APP_CHECK_LIMIT_MS), and if
 *   undecided, `requestPermissions` with no time limit, as the person may be
 *   reading the prompt.
 * - **Refused**, or location off for the app or the phone: the web's code 1,
 *   said as today, and the web API is not asked behind the person's back.
 * - **No fix in time** (0010) or **no position** (0002): the web's codes 3
 *   and 2, said once until a fix comes. The page watch goes on, and the
 *   plugin's watch is started again after APP_RESTART_AFTER_MS (iOS ends its
 *   watches after a timeout). So is a plugin watch that has said nothing for
 *   its timeout and APP_QUIET_EXTRA_MS more while the page is in view.
 * - **Anything else** (a rejection with another code or none, a call that
 *   throws or doesn't answer): the web API takes over at once and quietly,
 *   for the rest of the visit, every watch running moving across.
 */
import { geolocationPlugin, nativeCapacitor, type AppPermissionStatus, type AppPosition, type AppPositionOptions, type GeolocationPlugin } from './storage/capacitor'

/** The plugin's codes (major 8) for a refusal, or location off for the app or the phone. */
const REFUSED_CODES = new Set(['OS-PLUG-GLOC-0003', 'OS-PLUG-GLOC-0007', 'OS-PLUG-GLOC-0008', 'OS-PLUG-GLOC-0009', 'OS-PLUG-GLOC-0017'])
/** "Could not obtain location in time." */
const TIMEOUT_CODE = 'OS-PLUG-GLOC-0010'
/** "There was an error trying to obtain the location." (the plugin keeps the watch). */
const NO_POSITION_CODE = 'OS-PLUG-GLOC-0002'
/** The plugin's documented words for location off on the phone, for an error that comes with no code. */
const LOCATION_OFF_WORDS = /location services are not enabled/i

/** A wait for a fix where the page sets none (the web's is endless; the plugin's must be a positive number). */
export const APP_FIX_WAIT_MS = 30_000
/** A watch's fixes about once a second, as the web gives them (the plugin's own default on Android is its timeout, 10 s). */
export const APP_WATCH_INTERVAL_MS = 1000
/** How long after "no fix in time" or "no position" the plugin's watch is started again (never at once: no spinning). */
export const APP_RESTART_AFTER_MS = 2000
/** A plugin watch silent for its timeout and this long is taken as a "no fix in time" it never told. */
export const APP_QUIET_EXTRA_MS = 15_000
/** `checkPermissions` answers at once; one that doesn't by then is a fault. */
export const APP_CHECK_LIMIT_MS = 5000
/** A quiet timer firing this much later than due was stopped with the script (a locked phone): not silence in view. */
export const APP_LATE_SLACK_MS = 1000

const pageHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

type Outcome = 'refused' | 'timeout' | 'no-position' | 'fault'

function outcomeOf(err: unknown): Outcome {
  const e = err as { code?: unknown; message?: unknown } | null
  const code = typeof e?.code === 'string' ? e.code : ''
  if (REFUSED_CODES.has(code)) return 'refused'
  if (code === TIMEOUT_CODE) return 'timeout'
  if (code === NO_POSITION_CODE) return 'no-position'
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
/** The web's error for an outcome other than a fault. */
const errorFor = (outcome: Exclude<Outcome, 'fault'>) =>
  outcome === 'refused' ? REFUSED() : outcome === 'timeout' ? webError(3, 'Timeout expired') : webError(2, 'Position unavailable')

/** A number the phone has, or null: below 0 is the phone saying it has none. */
const known = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)

/**
 * A plugin fix in the web's shape, with null for what the phone doesn't have,
 * as the web gives it. The direction of travel: on iOS only `course` (its
 * `heading` is the compass), elsewhere `course`, else `heading`.
 */
function webPosition(p: AppPosition, ios: boolean): GeolocationPosition {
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
    heading: ios ? known(c.course) : (known(c.course) ?? known(c.heading)),
  }
  return { coords: { ...coords, toJSON: () => coords }, timestamp: p.timestamp, toJSON: () => ({ coords, timestamp: p.timestamp }) } as GeolocationPosition
}

function appOptions(o: PositionOptions | undefined, watch: boolean): AppPositionOptions & { timeout: number } {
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

/** The promise, or a fault (no code) if it hasn't answered within `ms`. */
function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const limit = setTimeout(() => reject(new Error('No answer in time')), ms)
    promise.then(
      (v) => (clearTimeout(limit), resolve(v)),
      (e) => (clearTimeout(limit), reject(e)),
    )
  })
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
  /** The plugin's watch is to be started again (APP_RESTART_AFTER_MS). */
  again?: ReturnType<typeof setTimeout>
  /** Nothing heard from the plugin's watch for its timeout and APP_QUIET_EXTRA_MS, in view. */
  quiet?: ReturnType<typeof setTimeout>
  /** When `quiet` is due (Date.now), to tell a timer that fires late after the script was stopped. */
  dueAt?: number
  /** The silence net applies: its plugin watch is running or starting (not refused, waiting, cleared or on the web). */
  listening?: boolean
  /** "No fix in time" or "no position" has been said, and no fix has come since: not said again. */
  toldNoFix?: boolean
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
    /** iOS (or a platform the page can't tell): `heading` is the compass, never the direction of travel. */
    private readonly ios: boolean,
  ) {
    // Out of view no silence is counted; back in view each watch listening gets it afresh.
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', this.onVisibility)
  }

  private onVisibility = (): void => {
    for (const w of this.watches.values()) {
      if (pageHidden()) {
        clearTimeout(w.quiet)
        w.quiet = undefined
      } else if (w.listening && !w.cleared && !this.onWeb && !w.again) this.listenFor(w)
    }
  }

  /** Allowed, or refused: asked where it isn't decided, on what needs a position now. */
  private async ask(): Promise<boolean> {
    let status = await within(Promise.resolve().then(() => this.plugin.checkPermissions()), APP_CHECK_LIMIT_MS)
    if (stateOf(status) === 'prompt') status = await this.plugin.requestPermissions()
    return stateOf(status) === 'granted'
  }

  private stopTimers(w: Watch): void {
    clearTimeout(w.again)
    clearTimeout(w.quiet)
    w.again = w.quiet = undefined
    w.listening = false
  }

  /** The web API from now on, quietly; every watch running moves across. */
  private fallBack(): void {
    if (this.onWeb) return
    this.onWeb = true
    for (const w of this.watches.values()) {
      this.stopTimers(w)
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

  /** An answer that isn't a fix, from a watch or from starting one. */
  private failed(w: Watch, err: unknown): void {
    const outcome = outcomeOf(err)
    if (outcome === 'fault') return this.fallBack()
    if (w.cleared || this.onWeb) return
    if (outcome === 'refused') {
      // Always said; no silence counted after it.
      clearTimeout(w.quiet)
      w.quiet = undefined
      w.listening = false
      return void w.fail?.(REFUSED())
    }
    // "No fix in time" or "no position": said once until a fix comes; the restarts go on.
    if (!w.toldNoFix) {
      w.toldNoFix = true
      w.fail?.(errorFor(outcome))
    }
    this.startAgain(w)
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
      this.failed(w, err)
    }
  }

  /** The plugin's watch for this page watch: one at a time, each heard only while it is the latest. */
  private async watchApp(w: Watch): Promise<void> {
    const run = ++w.run
    this.listenFor(w)
    const id = await this.plugin.watchPosition(appOptions(w.options, true), (position, err) => {
      if (w.run === run) this.heard(w, position, err)
    })
    // Cleared, moved to the web, or started again (a plugin may call back before it answers),
    // while it was starting: cleared, and never taken for the current one.
    if (w.cleared || this.onWeb || w.run !== run) return this.stopApp(w, id)
    w.appId = id
  }

  /**
   * Silent for its timeout and APP_QUIET_EXTRA_MS, in view: as a "no fix in
   * time" it never told (iOS ends every watch on one's timeout). Out of view
   * nothing is counted; a timer that fires out of view, or late because the
   * script was stopped, sets itself afresh and says nothing.
   */
  private listenFor(w: Watch): void {
    clearTimeout(w.quiet)
    w.quiet = undefined
    w.listening = true
    if (pageHidden()) return
    const quietMs = appOptions(w.options, true).timeout + APP_QUIET_EXTRA_MS
    w.dueAt = Date.now() + quietMs
    w.quiet = setTimeout(() => {
      w.quiet = undefined
      if (pageHidden() || Date.now() - (w.dueAt ?? 0) > APP_LATE_SLACK_MS) return this.listenFor(w)
      this.failed(w, { code: TIMEOUT_CODE })
    }, quietMs)
  }

  /**
   * The plugin's watch started again, APP_RESTART_AFTER_MS after "no fix in
   * time" or "no position": iOS ends its watches after a timeout, and an
   * answer at once can't spin. The permission isn't asked again. Nothing for
   * a page watch cleared, or moved to the web, meanwhile.
   */
  private startAgain(w: Watch): void {
    if (w.again || w.cleared || this.onWeb) return
    w.run++ // the old watch is no longer heard
    this.stopApp(w)
    clearTimeout(w.quiet)
    w.quiet = undefined
    w.listening = false
    w.again = setTimeout(() => {
      w.again = undefined
      if (w.cleared || this.onWeb) return
      this.watchApp(w).catch((err) => this.failed(w, err))
    }, APP_RESTART_AFTER_MS)
  }

  private heard(w: Watch, position: AppPosition | null, err: unknown): void {
    if (w.cleared || this.onWeb) return
    this.listenFor(w)
    if (position && err == null) {
      w.toldNoFix = false
      return w.ok(webPosition(position, this.ios))
    }
    this.failed(w, err)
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
    this.stopTimers(w)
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
        ok(webPosition(await this.plugin.getCurrentPosition(appOptions(options, false)), this.ios))
      } catch (err) {
        const outcome = outcomeOf(err)
        if (outcome !== 'fault') return void fail?.(errorFor(outcome))
        this.fallBack()
        onWeb()
      }
    })()
  }

  /** `navigator.permissions.query`: geolocation from the plugin (never a prompt); anything else, the web's. */
  query = async (descriptor: PermissionDescriptor): Promise<PermissionStatus> => {
    if (descriptor?.name === 'geolocation' && !this.onWeb) {
      try {
        const status = await within(Promise.resolve().then(() => this.plugin.checkPermissions()), APP_CHECK_LIMIT_MS)
        return permissionStatus(stateOf(status))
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

/** iOS, or a platform the page can't tell (taken as iOS: no compass value as the direction of travel). */
function isIos(cap: { getPlatform?(): string }): boolean {
  try {
    return cap.getPlatform?.() !== 'android'
  } catch {
    return true
  }
}

/**
 * Put the stand-in in place, once, before anything asks for a position (main.tsx),
 * and only where the app has the plugin with every call. Returns it, or null.
 */
export function installAppGeolocation(nav: Navigator = navigator): AppGeolocation | null {
  let plugin: GeolocationPlugin | null = null
  let ios = true
  try {
    const cap = nativeCapacitor()
    plugin = cap ? geolocationPlugin(cap) : null
    if (cap) ios = isIos(cap)
  } catch {
    return null
  }
  if (!plugin) return null
  const web = nav.geolocation
  const webPermissions = nav.permissions
  const stand = new AppGeolocation(plugin, web, webPermissions, ios)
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
