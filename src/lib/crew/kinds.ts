/**
 * Sharing by kind (docs/crew-app-handoff.md §16.9): what kind each of the
 * person's things is for sharing, in what order the share screen lists them,
 * and the one rule that keeps a kind of mark shared as a layer.
 *
 * The kinds: "track" (a saved, finished track), and one per mark type the
 * join names (mark-item.ts MARK_TYPES: "m:hotspot", "m:danger-tree", …).
 * Plain pins, other symbols, drawn lines and areas aren't a kind: they can't
 * be shared.
 *
 * Sharing one item is the building block (session.ts, share). "All of a
 * kind" is that, for each item of the kind the person has at the tap. On top
 * of it, one rule (keptShared below): a kind of mark the person switches on
 * stays shared on that deployment, so each new mark of that kind is shared
 * too, until the person switches it off or their deployment changes (another
 * crewKey). It is off to start. Tracks never: "all tracks" is the finished
 * tracks the person has at the tap, and a track being recorded is not a
 * saved track at all.
 *
 * Pure but for the person's own stored setting (ownerKindStore).
 */
import { MARK_TYPE_KEYS } from '../mark'
import { symbolLabel } from '../symbol-set'
import type { UserFeature } from '../features'
import { getCached, setCached } from '../store'
import { isShareableTrack } from './item'
import { isMark, isMarkType, markSymbol } from './mark-item'
import type { ShareRecord } from './shares'
import { field, isRecord, listOf } from './untrusted'

/**
 * Does switching a kind of mark on keep sharing the new ones? Yes: Nick,
 * 2026-12-29, "new hotspots go automatically", danger trees the same way.
 * The one place this rule is turned: false would make a kind share only what
 * exists at the tap, like tracks.
 */
export const KEEP_SHARING_NEW_MARKS = true

export const TRACK_KIND = 'track'
const MARK_PREFIX = 'm:'

/** The kind of a mark of this type: "m:<symbol>", "m:" for a plain pin. */
export const markKind = (symbol: string) => `${MARK_PREFIX}${symbol}`
export const isMarkKind = (kind: string) => kind.startsWith(MARK_PREFIX)
/** The symbol of a mark kind ('' for a plain pin). */
export const kindSymbol = (kind: string) => (isMarkKind(kind) ? kind.slice(MARK_PREFIX.length) : '')

/** What kind of thing this is for sharing, or null when it can't be shared as any (a drawn line, an area, a plain pin, a symbol the join doesn't name). */
export function kindOf(f: UserFeature): string | null {
  if (isShareableTrack(f)) return TRACK_KIND
  if (isMark(f) && isMarkType(markSymbol(f))) return markKind(markSymbol(f))
  return null
}

/** "Tracks", "Hotspot", "Danger tree", "Pin": what the share screen calls a kind. */
export function kindLabel(kind: string): string {
  if (kind === TRACK_KIND) return 'Tracks'
  const symbol = kindSymbol(kind)
  return symbol ? symbolLabel(symbol) : 'Pin'
}

/** The kind inside a sentence: "tracks", "Hotspot marks", "plain pins". */
export function kindWords(kind: string): string {
  if (kind === TRACK_KIND) return 'tracks'
  const symbol = kindSymbol(kind)
  return symbol ? `${symbolLabel(symbol)} marks` : 'plain pins'
}

/** One of a kind inside a sentence: "track", "Hotspot mark", "pin". */
export function kindWord(kind: string): string {
  if (kind === TRACK_KIND) return 'track'
  const symbol = kindSymbol(kind)
  return symbol ? `${symbolLabel(symbol)} mark` : 'pin'
}

/** Tracks first, then the Mark sheet's types in its order, then every other symbol by its name. */
export function sortKinds(kinds: Iterable<string>): string[] {
  const markOrder = new Map(MARK_TYPE_KEYS.map((key, i) => [markKind(key), i]))
  const rank = (kind: string) => (kind === TRACK_KIND ? -1 : (markOrder.get(kind) ?? Infinity))
  return [...new Set(kinds)].sort((a, b) => rank(a) - rank(b) || kindLabel(a).localeCompare(kindLabel(b)) || (a < b ? -1 : 1))
}

// ---- Kept shared: the person's choice per kind of mark ----

/** A kind of mark kept shared: on which deployment, since when, and the marks of it the person stopped one by one since. */
export interface KeptKind {
  /** The crew app's crewKey when it was switched on: it holds on that deployment only. */
  crewKey: string
  since: number
  /** Marks (feature ids) the person stopped sharing on their own sheet, or that someone took off: not shared again by the rule. */
  except: string[]
}

/** One of the person's marks someone else took off for the crew: who (if the app said) and when. */
export interface TakenOffNote {
  by?: string
  at: number | null
}

export interface KindSettings {
  /** By mark kind ("m:hotspot"). */
  kept: Record<string, KeptKind>
  /** By feature id: the person's marks someone else took off, said on their sheet until shared again. */
  takenOff?: Record<string, TakenOffNote>
}

export const KIND_SETTINGS_KEY = 'crew-kinds'
export const NO_KINDS: KindSettings = { kept: {} }

/** A stored setting, or null if it isn't one (a damaged one is never trusted: nothing is kept shared). */
export function readKindSettings(raw: unknown): KindSettings | null {
  if (raw === undefined || raw === null) return { kept: {}, takenOff: {} }
  if (!isRecord(raw) || field(raw, 'v') !== 1) return null
  const kept = field(raw, 'kept')
  if (!isRecord(kept)) return null
  const out: Record<string, KeptKind> = Object.create(null) as Record<string, KeptKind>
  for (const kind of Object.keys(kept)) {
    if (!isMarkKind(kind)) continue
    const entry = field(kept, kind)
    const since = field(entry, 'since')
    const crewKey = field(entry, 'crewKey')
    const except = listOf(field(entry, 'except'), 10_000)
    // One without its deployment (an earlier build's): not kept.
    if (typeof crewKey !== 'string' || !crewKey) continue
    if (typeof since !== 'number' || !Number.isFinite(since) || !except) return null
    out[kind] = { crewKey, since, except: except.items.filter((id): id is string => typeof id === 'string') }
  }
  const takenOff: Record<string, TakenOffNote> = Object.create(null) as Record<string, TakenOffNote>
  const off = field(raw, 'takenOff')
  if (isRecord(off))
    for (const id of Object.keys(off)) {
      const note = field(off, id)
      const by = field(note, 'by')
      const at = field(note, 'at')
      takenOff[id] = { ...(typeof by === 'string' && by ? { by: by.slice(0, 48) } : {}), at: typeof at === 'number' && Number.isFinite(at) ? at : null }
    }
  return { kept: out, takenOff }
}

export interface KindStore {
  read(): Promise<KindSettings>
  write(settings: KindSettings): Promise<void>
}

/** The page owner's own (store.ts: their database, so it goes with them). */
export const ownerKindStore: KindStore = {
  async read() {
    const settings = readKindSettings(await getCached(KIND_SETTINGS_KEY))
    if (!settings) throw new Error('unreadable')
    return settings
  },
  write: (settings) => setCached(KIND_SETTINGS_KEY, { v: 1, kept: settings.kept, takenOff: settings.takenOff ?? {} }),
}

/** For tests and for a page whose database can't be opened. */
export function memoryKindStore(initial: KindSettings = { kept: {} }): KindStore & { settings: KindSettings } {
  const store = {
    settings: JSON.parse(JSON.stringify(initial)) as KindSettings,
    read: async () => JSON.parse(JSON.stringify(store.settings)) as KindSettings,
    write: async (s: KindSettings) => void (store.settings = JSON.parse(JSON.stringify(s)) as KindSettings),
  }
  return store
}

/**
 * The rule, all of it: the marks to share now because their kind is kept
 * shared. Each mark of a kind kept shared that has no share note at all (not
 * shared, nor being stopped), wasn't stopped one by one since, isn't open in
 * a sheet (a mark is shared once the person has finished making or changing
 * it), can be shared, and wasn't already tried in this version on this page
 * (a refusal is said once, never sent again by itself).
 *
 * Off (`keepSharingNew` false): nothing, ever.
 */
export function keptShared(input: {
  keepSharingNew: boolean
  /** The deployment shown now: a kind kept on another one is over. */
  crewKey: string | undefined
  settings: KindSettings
  features: readonly UserFeature[]
  records: readonly ShareRecord[]
  /** Features open in a sheet now (the Mark sheet, the pin's sheet). */
  open: ReadonlySet<string>
  /** Why a mark can't be shared, or null. */
  problem: (f: UserFeature) => string | null
  /** Tried on this page: feature id → the version tried. */
  tried: ReadonlyMap<string, string>
  fingerprint: (f: UserFeature) => string
}): UserFeature[] {
  if (!input.keepSharingNew || !input.crewKey) return []
  const noted = new Set(input.records.map((r) => r.featureId))
  const out: UserFeature[] = []
  for (const f of input.features) {
    const kind = kindOf(f)
    if (!kind || !isMarkKind(kind)) continue
    const kept = input.settings.kept[kind]
    // Switched on for another deployment: over. A mark made now stays on the phone, unshared.
    if (!kept || kept.crewKey !== input.crewKey || kept.except.includes(f.id)) continue
    if (noted.has(f.id) || input.open.has(f.id)) continue
    if (input.tried.get(f.id) === input.fingerprint(f)) continue
    if (input.problem(f)) continue
    out.push(f)
  }
  return out
}
