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
import { avenzaIconSymbol } from './avenza-icons'
import { nwcgIconUrl } from './nwcg'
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
 * "wasp-nest" … Undefined if nothing matches.
 *
 * A field symbol's key, label or alias first, then an NWCG symbol's key, file
 * or label. Where a field symbol and an NWCG symbol share a name ("Bridge",
 * "Hazard", "Helispot"), the name means the field symbol; a file from this
 * app names an NWCG symbol by its key ("nwcg-bridge"), which only it has.
 */
export function symbolKeyFromName(name: string | undefined | null): string | undefined {
  if (!name) return undefined
  const base = decodeURIComponentSafe(name.split(/[\\/]/).pop() ?? '')
  return fieldSymbolFromName(base) ?? nwcgSymbolFromName(base)
}

/**
 * The symbol a GPX <sym> or a CSV "Symbol" cell names. One we know, by key or
 * by name; else text that is exactly the shape of a key (what this app
 * writes) is kept as a key from a newer version, to be drawn as a plain pin
 * until the app knows it. Anything else names no symbol of ours.
 */
export function symbolFromText(text: string | undefined | null): string | undefined {
  const t = text?.trim()
  if (!t) return undefined
  const known = symbolKeyFromName(t)
  if (known) return known
  return isSymbolKeyShaped(t) && !isImportedIcon(t) ? t : undefined
}

/**
 * The key a file names a pin's symbol by, where the file can only carry a
 * name (GPX, CSV): its own symbol, else the one standing in for its Avenza
 * icon. Empty for a plain pin and for a picture that only lives on this
 * phone ('icon-…').
 */
export function sharedSymbolKey(f: { kind: string; symbol?: string; iconHref?: string }): string {
  if (f.kind !== 'pin') return ''
  if (f.symbol) return isImportedIcon(f.symbol) ? '' : f.symbol
  return avenzaIconSymbol(f.iconHref) ?? ''
}

function decodeURIComponentSafe(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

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
  const base = (href.split(/[?#]/)[0].split('/').pop() ?? '').toLowerCase()
  for (const word of base.split(/[^a-z0-9]+/)) {
    if (COLOR_WORDS[word]) return COLOR_WORDS[word]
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
