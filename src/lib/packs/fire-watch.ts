import { fireAreaState, sameFire, type FireAreaState, type FiresNow, type ReplacedRecord } from './follow.ts'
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
    private registry: Pick<PackRegistry, 'packs' | 'subscribe'> & Partial<Pick<PackRegistry, 'records'>> = packRegistry,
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
    const keeper = keepers(this.registry.packs, this.registry.records ?? new Map())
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
 * The map a map is kept beside, or null: the newest map of the fire's line
 * of updates, which follows the fire now. Only when an update on the phone
 * recorded that its line keeps this very map (follow.ts replaced.json: the
 * map it kept, and those carried on from the maps it replaced, by id and
 * date), of the same fire: ids come back (a name handed out again after the
 * map it named went, a ready-made pack downloaded again), so being named
 * proves nothing. That update may itself be kept beside a newer one, and so
 * on: the map is kept beside the last. It is compared with its fire like any
 * other only once no map on the phone comes from the update that kept it.
 * A record of an earlier version, or one that can't be read, names only the
 * map that update replaced, if no newer than the update.
 */
export function keepers(packs: PackManifest[], records: ReadonlyMap<string, Pick<ReplacedRecord, 'outcome' | 'beside'>>): (pack: PackManifest) => PackManifest | null {
  const newestFirst = [...packs].sort((a, b) => b.created.localeCompare(a.created))
  const holds = (h: PackManifest, pack: PackManifest): boolean => {
    if (h.id === pack.id || !h.fireNumber || !sameFire(h.fireNumber, pack.fireNumber!)) return false
    const r = records.get(h.id)
    if (!r) return false
    if (r.beside) return r.beside.some((k) => k.id === pack.id && k.created === pack.created)
    return r.outcome !== 'removed' && h.replaces === pack.id && pack.created <= h.created
  }
  const keeper = (pack: PackManifest, seen: Set<string>): PackManifest | null => {
    if (!pack.fireNumber || seen.has(pack.id)) return null
    const next = new Set(seen).add(pack.id)
    for (const h of newestFirst) {
      if (next.has(h.id) || !holds(h, pack)) continue
      // A holder that is itself kept beside a newer map: that one follows the fire.
      return keeper(h, next) ?? h
    }
    return null
  }
  return (pack) => keeper(pack, new Set())
}

export const fireAreaWatch = new FireAreaWatch()
