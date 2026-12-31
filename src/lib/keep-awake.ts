/**
 * Holding the screen on. Four places do it, each with its own web lock code
 * (Screen Wake Lock), which it hands to holdScreen: Send and receive by QR
 * and track recording (src/hooks/useScreenAwake.ts), navigation's "Screen
 * on" (src/lib/nav-alerts.ts) and GPS averaging
 * (src/components/GpsAverageSheet.tsx).
 *
 * With no app plugin (the website, and a crew app without one), holdScreen
 * just runs that web lock code, at once: nothing changes.
 *
 * Where the crew app offers its keep-awake plugin (`CarmanahKeepAwake`,
 * docs/crew-app-handoff.md §6), the app holds the screen instead. Its calls
 * are not counted, so the page counts: `keepAwake()` when the first holder
 * starts, `allowSleep()` when the last one ends, and `keepAwake()` again
 * whenever the page comes back into view while one still holds (the app lets
 * the screen sleep when the map page is left). Calls go one at a time, each
 * after the one before has answered or run out of time (a late answer is
 * put right: see callApp). Whenever `keepAwake()` refuses, throws
 * or has not answered within APP_CALL_LIMIT_MS, every holder falls back to
 * its own web lock, quietly: recording, navigation and a transfer never see
 * an error from here. Anything that goes wrong finding the plugin means the
 * web lock too.
 */
import { keepAwakePlugin, nativeCapacitor, type KeepAwakePlugin } from './storage/capacitor'

type Holder = { webLock: () => () => void; stopWeb?: () => void }

const holders = new Set<Holder>()
let app: KeepAwakePlugin | null = null
/** What the app's last answer to keepAwake() was; undefined while it is asked. */
let held: boolean | undefined
let calls: Promise<boolean> = Promise.resolve(true)

/**
 * How long a call to the app may take, from when the page asks, before it
 * counts as refused. A plugin call on the phone answers in milliseconds;
 * the screen can go off 15 seconds after the last touch (Android's shortest
 * screen timeout; an iPhone's is 30 s), so a holder must be on the web's
 * lock well within that. The time runs from the asking, so a call that
 * waits behind an unanswered one still answers its holder within this.
 */
export const APP_CALL_LIMIT_MS = 5000

/**
 * One call to the app, sent once the one before has answered or run out of
 * time: true if it answered without an error in time. An answer after the
 * time ran out may have been carried out after calls sent later, so it is
 * put right: a late keepAwake() with nothing holding any more is followed
 * by an allowSleep(), and a late allowSleep() while something holds by a
 * keepAwake().
 */
function callApp(plugin: KeepAwakePlugin, method: 'keepAwake' | 'allowSleep'): Promise<boolean> {
  const sent = calls.then(() => plugin[method]())
  const answer = new Promise<boolean>((resolve) => {
    let late = false
    const limit = setTimeout(() => {
      late = true
      resolve(false)
    }, APP_CALL_LIMIT_MS)
    sent.then(
      (said) => {
        clearTimeout(limit)
        // `{ awake: false }` in answer to keepAwake(): the screen isn't held, as for a refusal.
        // Any other answer (`true`, or no `awake`) is held; allowSleep()'s isn't read.
        const refused = method === 'keepAwake' && (said as { awake?: unknown } | null | undefined)?.awake === false
        resolve(!refused)
        if (refused) return
        if (late && method === 'keepAwake' && !holders.size) void callApp(plugin, 'allowSleep')
        if (late && method === 'allowSleep' && holders.size) askApp(plugin)
      },
      () => {
        clearTimeout(limit)
        resolve(false)
      },
    )
  })
  calls = answer
  return answer
}

/** The app's keep-awake plugin, or null: none, or finding it went wrong. */
function findPlugin(): KeepAwakePlugin | null {
  try {
    const cap = nativeCapacitor()
    return cap ? keepAwakePlugin(cap) : null
  } catch {
    return null
  }
}

function toWeb(holder: Holder) {
  holder.stopWeb ??= holder.webLock()
}

function askApp(plugin: KeepAwakePlugin) {
  held = undefined
  void callApp(plugin, 'keepAwake').then((ok) => {
    held = ok
    if (!ok) for (const holder of holders) toWeb(holder)
  })
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && holders.size && app) askApp(app)
  })
}

/**
 * Hold the screen on until the returned function is called. `webLock` holds
 * it with the web's lock and returns how to let go; it runs at once where
 * the app has no keep-awake plugin, and later only if the plugin refuses.
 */
export function holdScreen(webLock: () => () => void): () => void {
  const plugin = findPlugin()
  if (!plugin) return webLock()
  const holder: Holder = { webLock }
  holders.add(holder)
  app = plugin
  if (holders.size === 1) askApp(plugin)
  else if (held === false) toWeb(holder)
  return () => {
    if (!holders.delete(holder)) return
    holder.stopWeb?.()
    if (!holders.size) void callApp(plugin, 'allowSleep')
  }
}
