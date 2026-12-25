/**
 * Built-in (reference) layers: packs of pins that ship with the app, work
 * offline from the first launch, can be switched on and off, and can't be
 * edited. The first set is the medical centres, one pack per fire centre.
 *
 * A pack is a plain KML file (an Avenza Maps export, unchanged) listed in a
 * small index file. Both are static files under public/reference/, so the
 * service worker (website) or the crew app's bundle (store app) serves them
 * with no signal. A build can also have no packs at all: then everything
 * here works and shows nothing. Folder layout, index format and how to add a
 * pack: docs/built-in-layers.md. Which index files a build has is decided at
 * build time (build/reference.ts).
 *
 * Built-in features are never part of My Data. They live in memory only: this
 * module has no way to write to the phone's storage except the on/off
 * choices, and their ids and layer ids start with `ref:`, which no layer or
 * feature of the user's ever does, so nothing that works by layer id (export,
 * delete, the layer list) can pick them up. "Copy to my layers" makes a new,
 * ordinary feature (copyToMyData).
 */
import type { Position } from 'geojson'
import { FIRE_SYMBOLS, type UserFeature } from './features'
import { parseKmlBytes } from './kml'
import { NWCG_SYMBOLS } from './nwcg'
import { readOwnerPref, writeOwnerPref } from './storage/prefs'

/** Folder the index and pack files are served from, under the app's base path. */
export const REFERENCE_FOLDER = 'reference/'
export const REFERENCE_INDEX_VERSION = 1

/** Start of every built-in feature id and layer id. */
export const REFERENCE_PREFIX = 'ref:'

/** Group for a pack whose index entry names none. */
export const DEFAULT_GROUP = 'Other'

/** One pack, as its index entry describes it. */
export interface ReferencePack {
  /** Unique across every index: lower-case letters, digits and `-`. */
  id: string
  /** The pack's row in the Layers panel, e.g. "Cariboo Fire Centre". */
  title: string
  /** Packs with the same group share one master row, e.g. "Medical centres". */
  group: string
  /** File name, in the same folder as the index that lists it. */
  file: string
  /** Where the app fetches the file. */
  url: string
  /** Pin symbol for every pin in the pack (a symbol key, see features.ts and nwcg.ts). */
  symbol?: string
  /** When the information was last checked: YYYY, YYYY-MM or YYYY-MM-DD. */
  asOf?: string
  /** Who compiled it, shown under the pack's name. */
  credit?: string
  /** How many pins the file holds, so the count shows before the pack is loaded. */
  pins?: number
}

export interface ReferenceGroup {
  name: string
  packs: ReferencePack[]
}

/** A built-in pin: shaped like a My Data pin so the map, the pin sheet and
 * navigation can show it, but never stored. */
export type ReferenceFeature = UserFeature & {
  kind: 'pin'
  coordinates: Position
  /** The pack it belongs to. */
  packId: string
}

// ---------- Ids ----------

export const referenceLayerId = (packId: string) => `${REFERENCE_PREFIX}${packId}`

export function isReferenceId(id: string | null | undefined): boolean {
  return !!id && id.startsWith(REFERENCE_PREFIX)
}

/** The pack a built-in feature id belongs to (`ref:<pack>:<n>`), or null. */
export function referencePackId(featureId: string): string | null {
  if (!isReferenceId(featureId)) return null
  const rest = featureId.slice(REFERENCE_PREFIX.length)
  const at = rest.lastIndexOf(':')
  return at > 0 ? rest.slice(0, at) : null
}

// ---------- The index ----------

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
/** A plain file name: no folders, nothing a URL or a file system could read as one. */
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,120}\.kml$/i
const AS_OF_RE = /^\d{4}(-(0[1-9]|1[0-2])(-(0[1-9]|[12]\d|3[01]))?)?$/

export function isKnownSymbol(key: string): boolean {
  return !!FIRE_SYMBOLS[key] || NWCG_SYMBOLS.some((s) => s.key === key)
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/**
 * Read one index file's content. `folderUrl` is the folder the index is in
 * (ending in `/`); pack files are fetched from there. Never throws: entries
 * that can't be used are left out and explained in `problems`.
 */
export function parseReferenceIndex(
  raw: unknown,
  folderUrl: string,
): { packs: ReferencePack[]; problems: string[] } {
  const problems: string[] = []
  const data = raw as { version?: unknown; packs?: unknown } | null
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.packs)) {
    return { packs: [], problems: ['not a built-in layers index (expected { "version": 1, "packs": [...] })'] }
  }
  if (data.version !== REFERENCE_INDEX_VERSION) {
    return { packs: [], problems: [`index version ${JSON.stringify(data.version)} is not ${REFERENCE_INDEX_VERSION}`] }
  }
  const packs: ReferencePack[] = []
  data.packs.forEach((entry: unknown, i: number) => {
    const e = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>
    const where = `pack ${i + 1}${typeof e.id === 'string' ? ` ("${e.id}")` : ''}`
    const id = typeof e.id === 'string' ? e.id : ''
    const title = text(e.title, 80)
    const file = typeof e.file === 'string' ? e.file : ''
    if (!ID_RE.test(id)) return problems.push(`${where}: "id" must be lower-case letters, digits and "-"`)
    if (!title) return problems.push(`${where}: "title" is missing`)
    if (!FILE_RE.test(file)) return problems.push(`${where}: "file" must be the name of a .kml file in the same folder`)
    if (packs.some((p) => p.id === id)) return problems.push(`${where}: listed twice`)
    const pack: ReferencePack = {
      id,
      title,
      group: text(e.group, 60) || DEFAULT_GROUP,
      file,
      url: folderUrl + encodeURIComponent(file),
    }
    if (e.symbol !== undefined) {
      if (typeof e.symbol === 'string' && isKnownSymbol(e.symbol)) pack.symbol = e.symbol
      else problems.push(`${where}: unknown "symbol" ${JSON.stringify(e.symbol)} (its pins show as dots)`)
    }
    if (e.asOf !== undefined) {
      if (typeof e.asOf === 'string' && AS_OF_RE.test(e.asOf)) pack.asOf = e.asOf
      else problems.push(`${where}: "asOf" must be YYYY, YYYY-MM or YYYY-MM-DD`)
    }
    const credit = text(e.credit, 200)
    if (credit) pack.credit = credit
    if (e.pins !== undefined) {
      if (typeof e.pins === 'number' && Number.isInteger(e.pins) && e.pins >= 0) pack.pins = e.pins
      else problems.push(`${where}: "pins" must be a whole number`)
    }
    packs.push(pack)
  })
  return { packs, problems }
}

/**
 * One list from several indexes (the committed one, then the local one, then
 * the sample). A pack listed again later replaces the earlier one in place,
 * so a local copy of a pack stands in for the committed one.
 */
export function mergeReferencePacks(lists: ReferencePack[][]): ReferencePack[] {
  const out: ReferencePack[] = []
  for (const pack of lists.flat()) {
    const at = out.findIndex((p) => p.id === pack.id)
    if (at >= 0) out[at] = pack
    else out.push(pack)
  }
  return out
}

/** Packs by group, groups in first-seen order. */
export function groupReferencePacks(packs: ReferencePack[]): ReferenceGroup[] {
  const groups: ReferenceGroup[] = []
  for (const pack of packs) {
    let group = groups.find((g) => g.name === pack.group)
    if (!group) groups.push((group = { name: pack.group, packs: [] }))
    group.packs.push(pack)
  }
  return groups
}

// ---------- Loading ----------

export interface ReferenceSource {
  /** The app's base path, ending in `/` (import.meta.env.BASE_URL). */
  baseUrl: string
  /** Index files this build has, relative to the reference folder, in merge order. */
  indexes: string[]
  fetch?: typeof fetch
  /** The clock, in milliseconds (Date.now unless a test passes its own). */
  now?: () => number
}

/**
 * After a read that left an index file unread, the next read is at least this
 * much later: calls in between get the last answer. So nothing that calls
 * `loadIndex` often (a panel opening, the page coming back into view) can
 * turn a missing file into a stream of requests.
 */
export const INDEX_RETRY_GAP_MS = 5_000

/** Turn what the KML reader found into built-in pins. Lines and areas are left out. */
export function toReferenceFeatures(pack: ReferencePack, features: UserFeature[]): ReferenceFeature[] {
  const layerId = referenceLayerId(pack.id)
  return features
    .filter((f) => f.kind === 'pin')
    .map((f, i) => {
      const { geofence: _fence, ...rest } = f
      void _fence
      return {
        ...rest,
        kind: 'pin' as const,
        coordinates: f.coordinates as Position,
        id: `${layerId}:${i}`,
        layerId,
        packId: pack.id,
        name: f.name.trim(),
        symbol: pack.symbol ?? f.symbol ?? '',
      }
    })
}

/**
 * The built-in packs of this build. Each index file is read once, and each
 * pack is fetched and parsed the first time it's asked for (the first time
 * it's switched on); both are then kept in memory.
 *
 * Nothing that failed is kept. An index file that couldn't be read (no
 * signal and no saved copy, say) is read again by a later `loadIndex`, and a
 * pack that failed to load is tried again the next time it's asked for: a
 * page can stay open for days, and must not need a reload to get its packs.
 */
export class ReferenceLibrary {
  /** Index files read so far, by path, with what in them couldn't be used. */
  private readonly indexFiles = new Map<string, { packs: ReferencePack[]; problems: string[] }>()
  /** Index files the last read couldn't get, by path, with why. */
  private readonly unread = new Map<string, string>()
  private index: Promise<ReferencePack[]> | undefined
  private indexPending = false
  /** When the last read of the index files ended. */
  private indexReadAt = 0
  private readonly loaded = new Map<string, Promise<ReferenceFeature[]>>()

  constructor(private readonly source: ReferenceSource) {}

  private get(url: string): Promise<Response> {
    return (this.source.fetch ?? fetch)(url)
  }

  private now(): number {
    return (this.source.now ?? Date.now)()
  }

  /** What couldn't be used, for the console: an index file that couldn't be read, or bad entries in one. */
  get problems(): string[] {
    return this.source.indexes.flatMap((path) => {
      const why = this.unread.get(path)
      if (why !== undefined) return [`${path}: could not be read (${why})`]
      return (this.indexFiles.get(path)?.problems ?? []).map((p) => `${path}: ${p}`)
    })
  }

  /** True when the last read left an index file unread: a later `loadIndex` reads it again. */
  get indexIncomplete(): boolean {
    return this.unread.size > 0
  }

  /**
   * Every pack this build has. Never rejects: an index file that can't be
   * read adds no packs this time.
   *
   * Asks for nothing when every index file has been read, when a read is
   * under way, or when a read that left a file unread ended less than
   * INDEX_RETRY_GAP_MS ago: those calls get the last answer. Otherwise the
   * unread files, and only those, are asked for again.
   */
  loadIndex(): Promise<ReferencePack[]> {
    const settled = !this.unread.size || this.now() - this.indexReadAt < INDEX_RETRY_GAP_MS
    if (this.index && (this.indexPending || settled)) return this.index
    this.indexPending = true
    this.index = Promise.all(this.source.indexes.map((path) => this.readIndexFile(path)))
      .then(mergeReferencePacks)
      .finally(() => {
        this.indexPending = false
        this.indexReadAt = this.now()
      })
    return this.index
  }

  private async readIndexFile(path: string): Promise<ReferencePack[]> {
    const have = this.indexFiles.get(path)
    if (have) return have.packs
    const url = this.source.baseUrl + REFERENCE_FOLDER + path
    try {
      const res = await this.get(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const read = parseReferenceIndex(await res.json(), url.slice(0, url.lastIndexOf('/') + 1))
      this.indexFiles.set(path, read)
      this.unread.delete(path)
      return read.packs
    } catch (err) {
      this.unread.set(path, (err as Error).message)
      return []
    }
  }

  /** The original file, byte for byte (for sharing it on). */
  async fetchFile(pack: ReferencePack): Promise<Blob> {
    const res = await this.get(pack.url)
    if (!res.ok) throw new Error(`Could not read ${pack.file} (HTTP ${res.status})`)
    return res.blob()
  }

  /** The pack's pins. Fetched and parsed on the first call only. */
  loadPack(pack: ReferencePack): Promise<ReferenceFeature[]> {
    let pending = this.loaded.get(pack.id)
    if (!pending) {
      pending = this.fetchFile(pack)
        .then(async (blob) => {
          const result = parseKmlBytes(new Uint8Array(await blob.arrayBuffer()), {
            fileName: pack.file,
            format: 'kml',
          })
          const pins = toReferenceFeatures(pack, result.features)
          if (!pins.length) throw new Error(`${pack.file} has no placemarks`)
          return pins
        })
        .catch((err) => {
          this.loaded.delete(pack.id)
          throw err
        })
      this.loaded.set(pack.id, pending)
    }
    return pending
  }
}

let shared: ReferenceLibrary | undefined

/** This build's packs (build/reference.ts sets which index files there are). */
export function referenceLibrary(): ReferenceLibrary {
  shared ??= new ReferenceLibrary({
    baseUrl: import.meta.env.BASE_URL,
    indexes: typeof __REFERENCE_INDEXES__ === 'undefined' ? [] : __REFERENCE_INDEXES__,
  })
  return shared
}

// ---------- On and off, per person ----------

/**
 * Built-in layers are on unless switched off, so only the packs someone
 * switched OFF are saved (`carmanah-maps.<ownerId>.reference-layers`, with
 * the other per-person settings). A pack added in a later release is on for
 * everyone; ids of packs that no longer exist are harmless.
 */
const PREF = 'reference-layers'
const MAX_OFF = 500

export function sanitizeReferenceOff(raw: unknown): Set<string> {
  const off = (raw as { off?: unknown } | null)?.off
  if (!Array.isArray(off)) return new Set()
  return new Set(off.filter((id): id is string => typeof id === 'string' && ID_RE.test(id)).slice(0, MAX_OFF))
}

/** Ids of the packs this page's person has switched off. */
export function loadReferenceOff(): Set<string> {
  const stored = readOwnerPref(PREF)
  if (!stored) return new Set()
  try {
    return sanitizeReferenceOff(JSON.parse(stored))
  } catch {
    return new Set()
  }
}

export function saveReferenceOff(off: ReadonlySet<string>): void {
  writeOwnerPref(PREF, JSON.stringify({ off: [...off].sort() }))
}

export type GroupState = 'on' | 'off' | 'mixed'

export function groupState(off: ReadonlySet<string>, packIds: string[]): GroupState {
  const hidden = packIds.filter((id) => off.has(id)).length
  return hidden === 0 ? 'on' : hidden === packIds.length ? 'off' : 'mixed'
}

export function togglePackOff(off: ReadonlySet<string>, packId: string): Set<string> {
  const next = new Set(off)
  if (!next.delete(packId)) next.add(packId)
  return next
}

/** The group's master checkbox: everything on, unless everything already is: then off. */
export function toggleGroupOff(off: ReadonlySet<string>, packIds: string[]): Set<string> {
  const next = new Set(off)
  if (groupState(off, packIds) === 'on') for (const id of packIds) next.add(id)
  else for (const id of packIds) next.delete(id)
  return next
}

// ---------- What the pin sheet says ----------

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

/** "2024-10" → "October 2024"; "2024-10-02" → "2 October 2024"; "2024" → "2024". */
export function asOfLabel(asOf: string | undefined): string {
  if (!asOf || !AS_OF_RE.test(asOf)) return ''
  const [year, month, day] = asOf.split('-')
  if (!month) return year
  const name = MONTHS[Number(month) - 1]
  return day ? `${Number(day)} ${name} ${year}` : `${name} ${year}`
}

/** The line every built-in pin's details carry. */
export function referenceNotice(pack: ReferencePack | undefined): string {
  const asOf = asOfLabel(pack?.asOf)
  return ['Built-in layer', asOf && `information as of ${asOf}`, 'confirm before relying on it']
    .filter(Boolean)
    .join(' · ')
}

/** Avenza's place-search bookkeeping: an id that means nothing to a reader. */
const HIDDEN_FIELDS = new Set(['PlaceId'])

/** The extra fields a built-in pin's details list: those that have a value. */
export function referenceFields(feature: UserFeature): { k: string; v: string }[] {
  return (feature.attributes ?? []).filter((a) => a.v.trim() !== '' && !HIDDEN_FIELDS.has(a.k))
}

/**
 * "Copy to my layers": a new, ordinary pin for `layerId` (one of the
 * person's own layers) with the built-in pin's name, place, notes, fields
 * and symbol. The copy shares nothing with the original.
 */
export function copyToMyData(feature: ReferenceFeature, layerId: string, now = Date.now()): UserFeature {
  const { packId: _pack, ...rest } = feature
  void _pack
  return {
    ...rest,
    id: crypto.randomUUID(),
    layerId,
    coordinates: [...feature.coordinates],
    ...(feature.attributes ? { attributes: feature.attributes.map((a) => ({ ...a })) } : {}),
    createdAt: now,
    updatedAt: now,
  }
}
