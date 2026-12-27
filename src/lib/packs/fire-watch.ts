import { fireAreaState, sameFire, type FireAreaState, type FiresNow } from './follow.ts'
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
    private registry: Pick<PackRegistry, 'packs' | 'subscribe'> & Partial<Pick<PackRegistry, 'outcomes'>> = packRegistry,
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
    const keeper = keepers(this.registry.packs, this.registry.outcomes ?? new Map())
    for (const pack of this.registry.packs) {
      try {
        const by = keeper(pack)
        if (by && pack.fireNumber) {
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

/**
 * The update a map is kept beside, or null. Only when an update on the phone
 * recorded that it kept this very map (follow.ts replaced.json), of the same
 * fire, and the map is not newer than that update: ids come back (a name
 * handed out again after the map it named went, a ready-made pack downloaded
 * again), so being named proves nothing. And only while that update still
 * follows the fire: once it is itself kept beside an update of its own (or
 * gone), the map is compared with its fire like any other again.
 */
export function keepers(packs: PackManifest[], outcomes: ReadonlyMap<string, 'removed' | 'kept'>): (pack: PackManifest) => PackManifest | null {
  const naming = new Map<string, PackManifest[]>()
  for (const p of packs) if (p.replaces) naming.set(p.replaces, [...(naming.get(p.replaces) ?? []), p])
  const found = new Map<string, PackManifest | null>()
  const keeper = (pack: PackManifest, seen: Set<string>): PackManifest | null => {
    if (found.has(pack.id)) return found.get(pack.id)!
    if (seen.has(pack.id) || !pack.fireNumber) return null
    seen.add(pack.id)
    let by: PackManifest | null = null
    for (const u of naming.get(pack.id) ?? []) {
      if (u.id === pack.id || !sameFire(u.fireNumber, pack.fireNumber) || outcomes.get(u.id) !== 'kept' || pack.created > u.created) continue
      if (keeper(u, seen)) continue
      by = u
      break
    }
    found.set(pack.id, by)
    return by
  }
  return (pack) => keeper(pack, new Set())
}

export const fireAreaWatch = new FireAreaWatch()
