/**
 * What "Share with crew" sends for a mark (a pin), and the check a
 * crew-mate's mark gets before it is drawn: the second kind of item of the
 * join (docs/crew-app-handoff.md §16.9, a proposal until the crew app's
 * script takes it).
 *
 * The item is one GeoJSON Feature in WGS84: a Point, [lon, lat] rounded to 5
 * decimals (about a metre), and exactly three properties besides `v`: `kind`
 * ("mark"), `type` (one of MARK_TYPES) and `markedAt` (when it was made).
 * Nothing anyone typed: the mark's name and notes stay on its maker's phone
 * (decided 2026-12-29: no typed text in a first version). Not its photos,
 * attributes, layer, colour, icon link or height either. Each item is built
 * from these named fields alone, never passed through as a file brought it in.
 *
 * Pure: no DOM, no storage.
 */
import type { Position } from 'geojson'
import { sharedSymbolKey } from '../symbols'
import { FIELD_SYMBOLS, isImportedIcon, nwcgSymbol, symbolLabel } from '../symbol-set'
import type { UserFeature } from '../features'
import { field, isoTime, isRecord } from './untrusted'
import { AHEAD_MS, DECIMALS, EARLIEST_TIME, ITEM_ID_RE, ITEM_VERSION } from './item'

/**
 * Field symbols that are never sent as a mark. A safe tree: the crew sees one
 * only through a recorded change of a shared danger tree (condition.ts), with
 * who and when, which anyone on the crew can change back. A safe tree sent
 * as a mark would have none of that.
 */
export const NEVER_SENT_TYPES: readonly string[] = ['safe-tree']

/**
 * The mark types the join names (§16.9): the app's field symbols, by key,
 * but those never sent. Keys are forever (docs/symbols.md), so this list
 * only ever grows, and each new entry is a new entry in the join. A plain
 * pin isn't one: with no name or notes it would tell a crew-mate nothing.
 */
export const MARK_TYPES: readonly string[] = FIELD_SYMBOLS.map((s) => s.key).filter((k) => !NEVER_SENT_TYPES.includes(k))
const TYPE_SET: ReadonlySet<string> = new Set(MARK_TYPES)
export const isMarkType = (key: unknown): key is string => typeof key === 'string' && TYPE_SET.has(key)

/**
 * Types whose shared marks stay with the crew after their maker has deleted
 * them or left the crew, and whose condition anyone on the crew can change
 * (condition.ts; Nick, 2026-12-29: "danger trees stay", "anybody can change
 * it from a danger tree to a safe tree"). Only the maker takes one off.
 * Named in the join one by one: another type only when Nick names it.
 */
export const STAYING_TYPES: readonly string[] = ['danger-tree']
export const isStayingType = (type: string | undefined | null) => !!type && STAYING_TYPES.includes(type)

export interface CrewMarkProperties {
  kind: 'mark'
  /** One of MARK_TYPES. */
  type: string
  /** ISO time the mark was made on the person's phone. */
  markedAt: string
  v: typeof ITEM_VERSION
}

export interface CrewMarkFeature {
  type: 'Feature'
  geometry: { type: 'Point'; coordinates: [number, number] }
  properties: CrewMarkProperties
}

/** One item of the join, for a mark. */
export interface CrewMarkItem {
  id: string
  kind: 'mark'
  /** The phone's clock when it was shared, ISO. */
  madeAt: string
  /**
   * A moved or retyped mark: the id of the version it replaces, the sharer's
   * own item on that deployment. The crew app stores this one and takes that
   * one off together (§16.9); anything else named is refused. An id only.
   */
  replaces?: string
  geojson: CrewMarkFeature
}

export type MarkShareProblem = 'not-a-mark' | 'type' | 'picture' | 'times' | 'clock'

const round = (v: number) => Math.round(v * 10 ** DECIMALS) / 10 ** DECIMALS

/** A pin: one position. Lines and areas aren't marks. */
export function isMark(f: UserFeature): boolean {
  if (f.kind !== 'pin') return false
  const p = f.coordinates as Position
  return Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number'
}

/** The mark's type as the person sees it: its symbol, '' for a plain pin. Shared only when it is one of MARK_TYPES. */
export function markSymbol(f: UserFeature): string {
  return sharedSymbolKey(f)
}

const day = (ms: number) => new Date(ms).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })

/**
 * Why this pin can't be shared, in plain words, or null if it can. Asked
 * before anything is offered: a plain pin, a picture that came in a file,
 * a symbol the join doesn't name (an NWCG one, one from a newer version), a
 * position off the Earth, or a time the crew app would refuse.
 */
export function markShareProblem(f: UserFeature, now = Date.now()): { problem: MarkShareProblem; message: string } | null {
  if (!isMark(f)) return { problem: 'not-a-mark', message: 'Only a mark (a pin) can be shared as one.' }
  const [lon, lat] = f.coordinates as Position
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90)
    return { problem: 'not-a-mark', message: 'This pin’s position can’t be read, so it can’t be shared.' }
  if (isImportedIcon(f.symbol))
    return {
      problem: 'picture',
      message: 'This pin’s picture came in a file and is only on this phone, so it can’t be shared. Give it one of the app’s symbols to share it.',
    }
  const type = markSymbol(f)
  if (!type)
    return {
      problem: 'type',
      message: 'A plain pin can’t be shared: its name and notes stay on this phone, so the crew would see nothing but a dot. Give it a type to share it.',
    }
  if (type === 'safe-tree')
    return {
      problem: 'type',
      message:
        'A safe tree isn’t shared as a mark. The crew sees a safe tree when someone marks a shared danger tree safe for the crew, with who and when.',
    }
  if (!isMarkType(type))
    return {
      problem: 'type',
      message: `This pin’s symbol (${nwcgSymbol(type) ? symbolLabel(type) : 'one this version doesn’t share'}) isn’t one the crew app takes yet. Give it one of the field symbols to share it.`,
    }
  const at = f.createdAt
  if (!(typeof at === 'number' && Number.isFinite(at) && at >= EARLIEST_TIME))
    return { problem: 'times', message: 'This pin was made before 2020 by its time, so it can’t be shared. The phone’s clock may have been wrong.' }
  if (at > now + AHEAD_MS)
    return { problem: 'times', message: `This pin’s time is ${day(at)}, after today. The phone’s clock was probably wrong when it was made.` }
  return null
}

export type MarkBuildResult = { ok: true; item: CrewMarkItem; bytes: number } | { ok: false; problem: MarkShareProblem; message: string }

/** The item to send for this pin under `id` (a UUID the caller made): from its named fields alone. */
export function buildMarkItem(f: UserFeature, id: string, now: Date = new Date(), replaces?: string): MarkBuildResult {
  if (!ITEM_ID_RE.test(id)) throw new Error('A share id is 8 to 64 letters, digits, dashes or underscores')
  if (replaces !== undefined && (!ITEM_ID_RE.test(replaces) || replaces === id)) throw new Error('A version replaces another share id')
  if (!(now.getTime() >= EARLIEST_TIME))
    return {
      ok: false,
      problem: 'clock',
      message: `The phone’s clock says ${day(now.getTime())}, so nothing can be shared. Set the phone’s date and time, then share again.`,
    }
  const problem = markShareProblem(f, now.getTime())
  if (problem) return { ok: false, ...problem }
  const [lon, lat] = f.coordinates as Position
  const item: CrewMarkItem = {
    id,
    kind: 'mark',
    madeAt: now.toISOString(),
    ...(replaces ? { replaces } : {}),
    geojson: {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [round(lon), round(lat)] },
      properties: { kind: 'mark', type: markSymbol(f), markedAt: new Date(f.createdAt).toISOString(), v: ITEM_VERSION },
    },
  }
  return { ok: true, item, bytes: new TextEncoder().encode(JSON.stringify(item)).length }
}

/**
 * A short mark of the pin as the crew sees it: where it is (to the metre) and
 * its type. Its name and notes aren't in it: they never go, so changing them
 * changes nothing the crew has.
 */
export function markFingerprint(f: UserFeature): string {
  const p = f.coordinates as Position
  const text = [round(Number(p?.[0])), round(Number(p?.[1])), markSymbol(f)].join('\u0001')
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return `m${(h >>> 0).toString(16).padStart(8, '0')}`
}

// ---- A crew-mate's mark, from get() ----

/** A crew-mate's mark as we keep it to draw and show: clean copies, nothing of the original object. */
export interface CrewMarkShape {
  position: [number, number]
  /** One of MARK_TYPES, or '' for a type this page doesn't know (drawn as a plain dot). */
  type: string
  markedAt: number | null
}

/**
 * Check a crew-mate's mark as strictly as a file being imported, and copy out
 * what we show. Throws with the reason when it isn't one: a Feature whose
 * geometry is a Point at a real [lon, lat] (a height is allowed, not kept).
 * Anything else in it is never read.
 */
export function checkCrewMark(raw: unknown, now = Date.now()): CrewMarkShape {
  try {
    if (!isRecord(raw) || field(raw, 'type') !== 'Feature') throw new Error('not a GeoJSON Feature')
    const geometry = field(raw, 'geometry')
    if (field(geometry, 'type') !== 'Point') throw new Error('not a point')
    const c = field(geometry, 'coordinates')
    if (!Array.isArray(c) || (c.length !== 2 && c.length !== 3)) throw new Error('a position is not [longitude, latitude]')
    const lon = c[0]
    const lat = c[1]
    if (typeof lon !== 'number' || typeof lat !== 'number' || !Number.isFinite(lon) || !Number.isFinite(lat))
      throw new Error('a position is not numbers')
    if (lon < -180 || lon > 180 || lat < -90 || lat > 90) throw new Error('a position off the Earth')
    const props = field(raw, 'properties')
    const type = field(props, 'type')
    return { position: [lon, lat], type: isMarkType(type) ? type : '', markedAt: isoTime(field(props, 'markedAt'), now) }
  } catch (err) {
    let why = 'unreadable'
    try {
      // Our own reasons only: what a hostile object threw is not read.
      if (err instanceof Error && Object.getPrototypeOf(err) === Error.prototype) why = String(err.message).slice(0, 120)
    } catch {
      // keep 'unreadable'
    }
    throw new Error(`Not a mark that can be drawn: ${why}`)
  }
}
