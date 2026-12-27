import { fireAreaState, type FireAreaState, type FiresNow } from './follow.ts'
import { packRegistry, type PackRegistry } from './registry'

/**
 * Where each offline map saved from a fire stands against the latest fire
 * data (./follow.ts): covered, grown past the map, out, or not known. The
 * app hands it the fires as they update; it works the states out again then,
 * and when the list of maps changes. The Offline maps sheet reads it.
 */
export class FireAreaWatch {
  private fires: FiresNow | null = null
  states = new Map<string, FireAreaState>()
  version = 0
  private listeners = new Set<() => void>()
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(
    private registry: Pick<PackRegistry, 'packs' | 'subscribe'> = packRegistry,
    private now: () => number = Date.now,
  ) {
    registry.subscribe(() => this.later())
  }

  setFires(fires: FiresNow | null): void {
    if (fires === this.fires) return
    this.fires = fires
    this.later()
  }

  /** Off the moment's work: a big fire's comparison takes a fraction of a second. */
  private later(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.update(), 0)
  }

  update(): void {
    const next = new Map<string, FireAreaState>()
    const now = this.now()
    for (const pack of this.registry.packs) {
      try {
        const s = fireAreaState(pack, this.fires, now)
        if (s) next.set(pack.id, s)
      } catch (err) {
        console.warn(`Offline map ${pack.id} not compared with its fire:`, err)
      }
    }
    this.states = next
    this.version++
    for (const fn of this.listeners) fn()
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  snapshot = (): number => this.version
}

export const fireAreaWatch = new FireAreaWatch()
