/**
 * Android's back button and gesture close what is open (a sheet, a tool, then
 * the map) instead of leaving the page.
 *
 * Every open layer owns one entry in the browser's history. Back removes the
 * newest entry, and the layer it belonged to is closed. A layer closed any
 * other way takes its entry with it. Swiping back on an iPhone is the same
 * thing, and with nothing open Back leaves the page as it always did.
 *
 * This is plain web history, so it works in a browser and in a Capacitor web
 * view, whose own back handling goes back in the page's history while it can.
 * Entries are only added after a tap opened something: Chrome skips the ones
 * a page adds by itself.
 */

/** The parts of `window` used here, so tests can stand in for it. */
export interface HistoryHost {
  history: Pick<History, 'state' | 'pushState' | 'go'>
  addEventListener(type: 'popstate', listener: (e: { state: unknown }) => void): void
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
}

interface OpenLayer {
  close: () => void
}

const KEY = 'carmanahOpen'
/** The browser answers history.go() with popstate; don't wait for ever if it doesn't. */
const GO_TIMEOUT_MS = 1000

function depthOf(state: unknown): number {
  const n = state && typeof state === 'object' ? (state as Record<string, unknown>)[KEY] : 0
  return typeof n === 'number' && n > 0 ? n : 0
}

export class BackStack {
  private layers: OpenLayer[] = []
  /** Entries of ours in the history, up to where it is now. */
  private depth: number
  /** Our own history.go() is on its way. */
  private going: unknown = null
  private planned = false

  constructor(private readonly host: HistoryHost) {
    // After a reload the entries are still there, with nothing open.
    this.depth = depthOf(host.history.state)
    host.addEventListener('popstate', (e) => this.onPop(e.state))
    if (this.depth) this.plan()
  }

  /** Something opened. Returns what to call when it closes, however it does. */
  open(close: () => void): () => void {
    const layer: OpenLayer = { close }
    this.layers.push(layer)
    this.plan()
    return () => {
      const i = this.layers.indexOf(layer)
      if (i < 0) return // closed by Back
      this.layers.splice(i, 1)
      this.plan()
    }
  }

  /** Match the history once this tap's changes are in: one sheet replacing another changes nothing. */
  private plan() {
    if (this.planned) return
    this.planned = true
    this.host.setTimeout(() => {
      this.planned = false
      this.settle()
    }, 0)
  }

  private settle() {
    if (this.going != null) return // onPop carries on
    const { history } = this.host
    try {
      while (this.depth < this.layers.length) {
        history.pushState({ ...(history.state as object | null), [KEY]: this.depth + 1 }, '')
        this.depth++
      }
    } catch {
      return // Safari limits how fast a page may add entries: Back then closes one less
    }
    if (this.depth > this.layers.length) {
      this.going = this.host.setTimeout(() => this.arrived(history.state), GO_TIMEOUT_MS)
      history.go(this.layers.length - this.depth)
    }
  }

  private arrived(state: unknown) {
    this.host.clearTimeout(this.going)
    this.going = null
    this.depth = depthOf(state)
    this.plan()
  }

  private onPop(state: unknown) {
    if (this.going != null) {
      this.arrived(state)
      return
    }
    this.depth = depthOf(state)
    while (this.layers.length > this.depth) this.layers.pop()!.close()
    // Forward was pressed: there is nothing to reopen, so go back again.
    if (this.layers.length < this.depth) this.plan()
  }
}
