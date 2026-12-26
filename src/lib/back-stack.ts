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
 *
 * Each entry is numbered in its state. Code that changes the address with
 * history.replaceState should pass history.state on; if some doesn't, the
 * entry has no number and counts as one step from the last one.
 */

/** The parts of `window` used here, so tests can stand in for it. */
export interface HistoryHost {
  history: Pick<History, 'state' | 'pushState' | 'replaceState' | 'go'>
  addEventListener(type: 'popstate', listener: (e: { state: unknown }) => void): void
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(id: unknown): void
}

interface OpenLayer {
  close: () => void
  kind?: string
}

const KEY = 'carmanahOpen'
/** The browser answers history.go() with popstate; don't wait for ever if it doesn't. */
const GO_TIMEOUT_MS = 1000

/** The entry's number, or null if it isn't one of ours (any more). */
function depthOf(state: unknown): number | null {
  const n = state && typeof state === 'object' ? (state as Record<string, unknown>)[KEY] : null
  return typeof n === 'number' && n >= 0 ? n : null
}

export class BackStack {
  private layers: OpenLayer[] = []
  private watchers = new Set<(kind?: string) => void>()
  /** Entries of ours in the history, up to where it is now. */
  private depth: number
  /** Our own history.go() is on its way. */
  private going: unknown = null
  private goingTo = 0
  private planned = false

  constructor(private readonly host: HistoryHost) {
    // After a reload the entries are still there, with nothing open.
    const depth = depthOf(host.history.state)
    this.depth = depth ?? 0
    if (depth === null) this.number()
    host.addEventListener('popstate', (e) => this.onPop(e.state))
    if (this.depth) this.plan()
  }

  /**
   * Something opened. Returns what to call when it closes, however it does.
   * `kind` names it for anyone watching what opens.
   */
  open(close: () => void, kind?: string): () => void {
    const layer: OpenLayer = { close, kind }
    this.layers.push(layer)
    for (const tell of [...this.watchers]) tell(kind)
    this.plan()
    return () => {
      const i = this.layers.indexOf(layer)
      if (i < 0) return // closed by Back
      this.layers.splice(i, 1)
      this.plan()
    }
  }

  /**
   * Hear of every layer as it opens: for a sheet that makes way for whatever
   * opens after it. Returns how to stop listening.
   */
  watch(tell: (kind?: string) => void): () => void {
    this.watchers.add(tell)
    return () => void this.watchers.delete(tell)
  }

  /**
   * Ask everything that is open to close, newest first, but what `keep` says
   * to leave (each is asked by the kind it gave, if it gave one). Each goes
   * as it would for its own Close button, and takes its entry with it.
   */
  closeAll(keep: (kind?: string) => boolean): void {
    for (const layer of [...this.layers].reverse()) if (!keep(layer.kind)) layer.close()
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
      this.goingTo = this.layers.length
      this.going = this.host.setTimeout(() => this.arrived(history.state), GO_TIMEOUT_MS)
      history.go(this.layers.length - this.depth)
    }
  }

  /** Write the number on the entry we are at. */
  private number() {
    const { history } = this.host
    try {
      history.replaceState({ ...(history.state as object | null), [KEY]: this.depth }, '')
    } catch {
      // Safari's limit again: the next Back counts as one step
    }
  }

  /** Now at the entry with this state; `expected` if its number is gone. */
  private landed(state: unknown, expected: number) {
    const depth = depthOf(state)
    this.depth = depth ?? expected
    if (depth === null) this.number()
  }

  private arrived(state: unknown) {
    this.host.clearTimeout(this.going)
    this.going = null
    this.landed(state, this.goingTo)
    this.plan()
  }

  private onPop(state: unknown) {
    if (this.going != null) {
      this.arrived(state)
      return
    }
    this.landed(state, Math.max(0, this.depth - 1))
    while (this.layers.length > this.depth) this.layers.pop()!.close()
    // Forward was pressed: there is nothing to reopen, so go back again.
    if (this.layers.length < this.depth) this.plan()
  }
}
