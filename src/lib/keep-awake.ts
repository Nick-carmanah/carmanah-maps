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
 * after the one before has answered. Whenever `keepAwake()` refuses or
 * throws, every holder falls back to its own web lock, quietly: recording,
 * navigation and a transfer never see an error from here.
 */
import { keepAwakePlugin, nativeCapacitor, type KeepAwakePlugin } from './storage/capacitor'

type Holder = { webLock: () => () => void; stopWeb?: () => void }

const holders = new Set<Holder>()
let app: KeepAwakePlugin | null = null
/** What the app's last answer to keepAwake() was; undefined while it is asked. */
let held: boolean | undefined
let calls: Promise<boolean> = Promise.resolve(true)

/** One call to the app, sent once the one before has answered: true if it answered without an error. */
function callApp(plugin: KeepAwakePlugin, method: 'keepAwake' | 'allowSleep'): Promise<boolean> {
  calls = calls.then(() => plugin[method]()).then(
    () => true,
    () => false,
  )
  return calls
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
  const cap = nativeCapacitor()
  const plugin = cap ? keepAwakePlugin(cap) : null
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
