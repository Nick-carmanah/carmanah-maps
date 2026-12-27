import { fireAreaState, type FireAreaState, type FiresNow } from './follow.ts'
import { packRegistry, type PackRegistry } from './registry'
import type { PackManifest } from './manifest'

/**
 * Where each offline map saved from a fire stands against the latest fire
 * data (./follow.ts): covered, grown past the map, out, or not known. The
 * app hands it the fires as they update; it works the states out again then,
 * and when the list of maps changes. The Offline maps sheet reads it.
 */
export class FireAreaWatch {
  private fires: FiresNow | null = null
  states = new Map<string, FireAreaState>()
  /** When the fire data these states come from was last confirmed current, or null for none. */
  asOf: number | null = null
  /** A check is running ("Check now" in Offline maps). */
  checking = false
  private checker: (() => Promise<void>) | null = null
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
    this.asOf = fires?.checkedAt ?? null
    this.later()
  }

  /** How "Check now" asks for the fire data (set by the app: a refresh asked for, so BC Wildfire Service may be asked). */
  setCheck(check: (() => Promise<void>) | null): void {
    this.checker = check
    this.changed()
  }

  get canCheck(): boolean {
    return !!this.checker
  }

  /** Check the fire data now, asked for by the person. */
  async check(): Promise<void> {
    if (!this.checker || this.checking) return
    this.checking = true
    this.changed()
    try {
      await this.checker()
    } finally {
      this.checking = false
      this.changed()
    }
  }

  private changed(): void {
    this.version++
    for (const fn of this.listeners) fn()
  }

  /** Off the moment's work: a big fire's comparison takes a fraction of a second. */
  private later(): void {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.update(), 0)
  }

  update(): void {
    const next = new Map<string, FireAreaState>()
    const now = this.now()
    // A map an update of the same fire names, kept beside it (the update couldn't hold all of it).
    const keptBy = new Map<string, PackManifest>()
    for (const p of this.registry.packs) if (p.replaces && p.fireNumber) keptBy.set(p.replaces, p)
    for (const pack of this.registry.packs) {
      try {
        const by = keptBy.get(pack.id)
        if (by && pack.fireNumber && by.fireNumber?.trim().toUpperCase() === pack.fireNumber.trim().toUpperCase()) {
          next.set(pack.id, { kind: 'kept', fireNumber: pack.fireNumber, bytes: pack.bytes, byName: by.name, byCreated: by.created, asOf: this.fires?.checkedAt ?? null })
          continue
        }
        const s = fireAreaState(pack, this.fires, now)
        if (s) next.set(pack.id, s)
      } catch (err) {
        console.warn(`Offline map ${pack.id} not compared with its fire:`, err)
      }
    }
    this.states = next
    this.changed()
  }

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  snapshot = (): number => this.version
}

export const fireAreaWatch = new FireAreaWatch()
