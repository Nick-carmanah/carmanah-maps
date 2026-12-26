/**
 * Pin symbols across import/export: matching a name from a file (an icon's
 * file name, a GPX <sym>, a CSV cell) to one of our symbol keys, the name a
 * file gets for a pin's symbol, and PNGs to embed in a KMZ.
 *
 * Symbol keys (UserFeature.symbol): a field symbol key (symbol-set), an NWCG
 * key ('nwcg-…'), 'icon-<id>' for an icon image restored from an imported
 * KMZ, or a key from a newer version of the app, kept as it is.
 * docs/symbols.md says how each file format carries one.
 */
import { avenzaIconSymbol, displaySymbol } from './avenza-icons'
import { nwcgIconUrl } from './nwcg'
import { own } from './own'
import { getIcon } from './store'
import {
  fieldSymbolFromName,
  ICON_PREFIX,
  isFieldSymbol,
  isImportedIcon,
  isSymbolKeyShaped,
  nwcgSymbol,
  nwcgSymbolFromName,
} from './symbol-set'
import { symbolCanvas, SYMBOL_BOX } from './symbol-set/draw'

export { ICON_PREFIX, isImportedIcon, symbolLabel } from './symbol-set'

/**
 * Match an icon file name or a symbol's name to one of our symbol keys:
 * "files/helispot.png", "nwcg-drop-point", "Drop Point.png", "Aerial Hazard",
 * "wasp-nest" … Undefined if nothing matches, and for anything that isn't
 * text (a GeoJSON property can be a number or an object).
 *
 * A field symbol's key, label or alias first, then an NWCG symbol's key, file
 * or label. Where a field symbol and an NWCG symbol share a name ("Bridge",
 * "Hazard", "Helispot"), the name means the field symbol; a file from this
 * app names an NWCG symbol by its key ("nwcg-bridge"), which only it has.
 */
export function symbolKeyFromName(name: unknown): string | undefined {
  if (typeof name !== 'string' || !name) return undefined
  const base = decodeURIComponentSafe(name.split(/[\\/]/).pop() ?? '')
  return fieldSymbolFromName(base) ?? nwcgSymbolFromName(base)
}

/**
 * The symbol a GPX <sym> or a CSV "Symbol" cell names.
 *
 * One of ours, by key or by name, whoever wrote the file. Text that names
 * none of ours is only kept when `fromThisApp` says the file was written by
 * this app and the text is exactly the shape of a key: then it is a key from
 * a newer version, drawn as a plain pin until the app knows it. In anyone
 * else's file such text is their own word ("campsite", "tree", "12") and
 * names no symbol: kept, it would be passed on in every export and turn into
 * a picture the day a release happened to add a key of that name.
 *
 * How a file shows it is ours: a GPX by its `creator` (isOwnGpxCreator), a
 * CSV by its header row (isOwnCsvHeader). KML and KMZ name a key only in
 * this app's own metadata (kml.ts), so they need no such test.
 */
export function symbolFromText(text: unknown, fromThisApp = false): string | undefined {
  const t = typeof text === 'string' ? text.trim() : ''
  if (!t) return undefined
  const known = symbolKeyFromName(t)
  if (known) return known
  return fromThisApp && isSymbolKeyShaped(t) && !isImportedIcon(t) ? t : undefined
}

/** What this app writes as a GPX file's `creator` (export.ts). */
export const GPX_CREATOR = 'Carmanah Maps'

/** Was a GPX with this `creator` written by this app? Its name, or its name and a version after it. */
export function isOwnGpxCreator(creator: string | null | undefined): boolean {
  const c = typeof creator === 'string' ? creator.trim() : ''
  return c === GPX_CREATOR || c.startsWith(`${GPX_CREATOR} `)
}

/** The columns every CSV from this app starts with, in this order and spelling (export.ts). */
export const CSV_COLUMNS: readonly string[] = [
  'Name',
  'Latitude',
  'Longitude',
  'Altitude',
  'Description',
  'Layer',
  'Symbol',
  'Color',
  'Created',
]

/**
 * Was a CSV with this header row written by this app? A CSV has no place to
 * say who made it, so the header is the evidence: ours starts with exactly
 * these nine columns. A sheet someone typed, or another app's export, with a
 * "Symbol" or "Icon" column of its own does not.
 */
export function isOwnCsvHeader(headers: readonly string[]): boolean {
  return CSV_COLUMNS.every((column, i) => headers[i] === column)
}

/**
 * The key a file names a pin's symbol by, where the file can only carry a
 * name (GPX, CSV): its own symbol, else the one standing in for its Avenza
 * icon. Empty for a plain pin and for a picture that only lives on this
 * phone ('icon-…').
 */
export function sharedSymbolKey(f: { kind: string; symbol?: string; iconHref?: string }): string {
  if (f.kind !== 'pin') return ''
  if (typeof f.symbol === 'string' && f.symbol) return isImportedIcon(f.symbol) ? '' : f.symbol
  return avenzaIconSymbol(f.iconHref) ?? ''
}

/**
 * What changes on a pin when a symbol is chosen for it in the pin sheet:
 * `key`, or '' for a plain pin.
 *
 * - A symbol: it replaces whatever the pin had. The picture kept for a key
 *   from a newer version (`symbolIcon`) and the icon link the pin came with
 *   (`iconHref`) both go: the choice is the pin's symbol now, in every file.
 * - A plain pin: the symbol and its picture go. If the pin was showing a
 *   symbol, its icon link goes too, or the link would make it that symbol
 *   again (an Avenza built-in icon here, any icon named like a symbol when
 *   the file is next read). A pin that was already plain keeps its link.
 */
export function symbolChoicePatch(
  pin: { kind: string; symbol?: string; symbolIcon?: string; iconHref?: string },
  key: string,
): { symbol: string; symbolIcon: undefined; iconHref?: undefined } {
  if (key) return { symbol: key, symbolIcon: undefined, iconHref: undefined }
  return { symbol: '', symbolIcon: undefined, ...(displaySymbol(pin) ? { iconHref: undefined } : {}) }
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Read with `own` only: the word comes from a file name (see own.ts). */
const COLOR_WORDS: Record<string, string> = {
  red: '#e11d1d',
  orange: '#f97316',
  yellow: '#facc15',
  ylw: '#facc15',
  green: '#22c55e',
  grn: '#22c55e',
  blue: '#3b82f6',
  blu: '#3b82f6',
  ltblu: '#38bdf8',
  purple: '#a855f7',
  purple2: '#a855f7',
  pink: '#ec4899',
  white: '#ffffff',
  wht: '#ffffff',
  black: '#111111',
  grey: '#6b7280',
  gray: '#6b7280',
  brown: '#78350f',
}

/** Colour named in a remote pin icon's file name ("red_pin.png",
 * "pin-yellow-inground.png", Google's "ylw-pushpin.png"…), if any. */
export function colorFromIconName(href: string): string | undefined {
  if (typeof href !== 'string') return undefined
  const base = (href.split(/[?#]/)[0].split('/').pop() ?? '').toLowerCase()
  for (const word of base.split(/[^a-z0-9]+/)) {
    const color = own(COLOR_WORDS, word)
    if (color) return color
  }
  return undefined
}

/** 32 px white disc with a dark ring: the KMZ icon for a plain-dot pin. KML
 * IconStyle <color> tints it to the pin's colour (white × colour = colour). */
const DOT_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAABEklEQVR42u2XwQ2FIAyGHcGzE3h0BC9O4CKOwALmjcQI7uACjNDXEjCN0QYVUw42+ROjhX62BbECgEpT1Qdwxblpmg5lUBblUBDkwj161mUHwEn7EAASRb79YwCcpEb99gGGYYBpmmCeZy+6pnsHIDS2vgUQgi9xsrZtfbB1XeHM6Bn5kC+DWCSIpODjOIqBj0BoTArEGcCWdkrvXaOxvBxJAKHhtjd/artM9CkANtb8StqlcrCesCJAWOfemZopl9FcLAudBGCiY46351lgAEYCsHGd5za2T1gJwD3t/IQV4SSA7PU/6oOiAdRLoN6E6stQdyNS34qL+Bipf46LOJCoH8mKOJQWcSwv5sfk+zd8U39y1LLmYuBDZwAAAABJRU5ErkJggg=='

export function dotPng(): Uint8Array {
  const bin = atob(DOT_PNG_BASE64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

/** Side of the PNG a KMZ carries for a field symbol, in pixels (the NWCG icons' size). */
export const SYMBOL_PNG_SIZE = 64

/** PNG for a pin symbol, or null for a plain pin and for a key this version
 * has no picture for. Works offline: field symbols are drawn, NWCG icons are
 * precached app files, imported icons come from IndexedDB. */
export async function symbolPng(symbol: string | undefined): Promise<Blob | null> {
  if (!symbol) return null
  if (isFieldSymbol(symbol)) {
    const canvas = symbolCanvas(symbol, SYMBOL_PNG_SIZE / SYMBOL_BOX)
    if (!canvas) return null
    return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/png'))
  }
  const nwcg = nwcgSymbol(symbol)
  if (nwcg) {
    try {
      const res = await fetch(nwcgIconUrl(nwcg.file))
      return res.ok ? await res.blob() : null
    } catch {
      return null
    }
  }
  if (isImportedIcon(symbol)) {
    return (await getIcon(symbol.slice(ICON_PREFIX.length)))?.blob ?? null
  }
  return null
}
