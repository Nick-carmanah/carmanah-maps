/**
 * What "Share with crew" sends for a mark (a pin), and the check a
 * crew-mate's mark gets before it is drawn: the second kind of item of the
 * join (docs/crew-app-handoff.md §16.9, a proposal until the crew app's
 * script takes it).
 *
 * The item is one GeoJSON Feature in WGS84: a Point, [lon, lat] rounded to 5
 * decimals (about a metre), and exactly six properties: `kind` ("mark"),
 * `symbol` (the mark's type: a symbol key, or "" for a plain pin), `name`,
 * `notes`, `markedAt` (when it was made) and `v`. Not its photos, its
 * attributes, its layer, its colour or a height: the person is told so.
 *
 * Name and notes are what the person typed, as plain text: no control
 * characters and none of the marks that turn text round or hide it, a name
 * on one line, notes with their line breaks. A name over NAME_MAX or notes
 * over NOTES_MAX characters isn't cut: the mark isn't shared, and its sheet
 * says why, so a crew-mate never reads half a note.
 *
 * Pure: no DOM, no storage.
 */
import type { Position } from 'geojson'
import { sharedSymbolKey } from '../symbols'
import { isImportedIcon, isSymbolKeyShaped } from '../symbol-set'
import type { UserFeature } from '../features'
import { cleanLines, cleanText, field, isoTime, isRecord } from './untrusted'
import { AHEAD_MS, DECIMALS, EARLIEST_TIME, ITEM_ID_RE, ITEM_VERSION } from './item'

/** Longest name and notes shared, in characters (as a person counts them). */
export const NAME_MAX = 120
export const NOTES_MAX = 2000
/** Most lines of notes a crew-mate's sheet shows. */
export const NOTES_MAX_LINES = 60

export interface CrewMarkProperties {
  kind: 'mark'
  /** A symbol key (src/lib/symbol-set, or an NWCG one), or '' for a plain pin. */
  symbol: string
  name: string
  notes: string
  /** ISO time the mark was made on the person's phone. */
  markedAt: string
  v: typeof ITEM_VERSION
}

export interface CrewMarkFeature {
  type: 'Feature'
  geometry: { type: 'Point'; coordinates: [number, number] }
  properties: CrewMarkProperties
}

/** One `share(item)` of the join, for a mark. */
export interface CrewMarkItem {
  id: string
  kind: 'mark'
  /** The phone's clock when it was shared, ISO. */
  madeAt: string
  geojson: CrewMarkFeature
}

export type MarkShareProblem = 'not-a-mark' | 'picture' | 'too-long' | 'times' | 'clock'

const round = (v: number) => Math.round(v * 10 ** DECIMALS) / 10 ** DECIMALS

/** Ignored when sent: controls (but a line break in notes) and the marks that turn text round or hide it. */
const INVISIBLE = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff\ufff9-\ufffb]/g

/** The name as sent: one line, spaces as one. */
export function plainName(text: string): string {
  return String(text ?? '')
    .replace(/\r\n?|[\n\u2028\u2029]/g, ' ')
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** The notes as sent: their line breaks kept (three or more in a row as two), trailing spaces gone. */
export function plainNotes(text: string): string {
  return String(text ?? '')
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(INVISIBLE, '')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

const chars = (s: string) => Array.from(s).length

/** A pin: one position. Lines and areas aren't marks. */
export function isMark(f: UserFeature): boolean {
  if (f.kind !== 'pin') return false
  const p = f.coordinates as Position
  return Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number'
}

/** The mark's type as it is shared and grouped: its symbol, or '' for a plain pin. */
export function markSymbol(f: UserFeature): string {
  return sharedSymbolKey(f)
}

const day = (ms: number) => new Date(ms).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' })

/**
 * Why this pin can't be shared, in plain words, or null if it can. Asked
 * before anything is offered: a pin whose picture came in a file (it lives
 * only on this phone), a position off the Earth, a name or notes too long,
 * or a time the crew app would refuse.
 */
export function markShareProblem(f: UserFeature, now = Date.now()): { problem: MarkShareProblem; message: string } | null {
  if (!isMark(f)) return { problem: 'not-a-mark', message: 'Only a mark (a pin) can be shared as one.' }
  const [lon, lat] = f.coordinates as Position
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180 || lon > 180 || lat < -90 || lat > 90)
    return { problem: 'not-a-mark', message: 'This pin’s position can’t be read, so it can’t be shared.' }
  if (isImportedIcon(f.symbol))
    return {
      problem: 'picture',
      message:
        'This pin’s picture came in a file and is only on this phone, so it can’t be shared yet. Give it one of the app’s symbols to share it.',
    }
  const symbol = markSymbol(f)
  if (symbol && !isSymbolKeyShaped(symbol)) return { problem: 'picture', message: 'This pin’s symbol can’t be shared.' }
  if (chars(plainName(f.name)) > NAME_MAX)
    return { problem: 'too-long', message: `This pin’s name is longer than ${NAME_MAX} characters, more than can be shared. Shorten it to share it.` }
  if (chars(plainNotes(f.notes)) > NOTES_MAX)
    return {
      problem: 'too-long',
      message: `This pin’s notes are longer than ${NOTES_MAX.toLocaleString('en-CA')} characters, more than can be shared. Shorten them to share it.`,
    }
  const at = f.createdAt
  if (!(typeof at === 'number' && Number.isFinite(at) && at >= EARLIEST_TIME))
    return { problem: 'times', message: 'This pin was made before 2020 by its time, so it can’t be shared. The phone’s clock may have been wrong.' }
  if (at > now + AHEAD_MS)
    return {
      problem: 'times',
      message: `This pin’s time is ${day(at)}, after today. The phone’s clock was probably wrong when it was made.`,
    }
  return null
}

export type MarkBuildResult = { ok: true; item: CrewMarkItem; bytes: number } | { ok: false; problem: MarkShareProblem; message: string }

/** The item to send for this pin under `id` (a UUID the caller made). */
export function buildMarkItem(f: UserFeature, id: string, now: Date = new Date()): MarkBuildResult {
  if (!ITEM_ID_RE.test(id)) throw new Error('A share id is 8 to 64 letters, digits, dashes or underscores')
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
    geojson: {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [round(lon), round(lat)] },
      properties: {
        kind: 'mark',
        symbol: markSymbol(f),
        name: plainName(f.name),
        notes: plainNotes(f.notes),
        markedAt: new Date(f.createdAt).toISOString(),
        v: ITEM_VERSION,
      },
    },
  }
  return { ok: true, item, bytes: new TextEncoder().encode(JSON.stringify(item)).length }
}

/**
 * A short mark of the pin as the crew would see it: where it is (to the
 * metre), its type, its name and notes. When it differs from the one kept at
 * sharing, the pin has changed since, and its change is shared as a new
 * version (session.ts, followEdits).
 */
export function markFingerprint(f: UserFeature): string {
  const p = f.coordinates as Position
  const text = [round(Number(p?.[0])), round(Number(p?.[1])), markSymbol(f), plainName(f.name), plainNotes(f.notes)].join('\u0001')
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
  /** A symbol key or '' (a plain pin). */
  symbol: string
  /** One line of plain text, or '' (shown as text, never markup). */
  name: string
  /** Plain text with line breaks, or ''. */
  notes: string
  markedAt: number | null
}

/**
 * Check a crew-mate's mark as strictly as a file being imported, and copy out
 * what we show. Throws with the reason when it isn't one: a Feature whose
 * geometry is a Point at a real [lon, lat]. A symbol that isn't the shape of
 * a key is a plain pin; words are cleaned and cut (untrusted.ts).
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
    const symbol = field(props, 'symbol')
    return {
      position: [lon, lat],
      symbol: typeof symbol === 'string' && isSymbolKeyShaped(symbol) ? symbol : '',
      name: cleanText(field(props, 'name'), NAME_MAX) ?? '',
      notes: cleanLines(field(props, 'notes'), NOTES_MAX, NOTES_MAX_LINES) ?? '',
      markedAt: isoTime(field(props, 'markedAt'), now),
    }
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
