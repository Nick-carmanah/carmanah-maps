/**
 * Avenza Maps' built-in pin icons that we draw as one of our own symbols.
 *
 * An Avenza export names its built-in icons by remote URL
 * (http://download.avenza.com/images/pdfmaps_icons/<Name>.png). We never
 * fetch those (offline first), so without this table such a pin is a plain
 * dot. The pin keeps its `iconHref` and gets no `symbol`: the alias is only
 * how it is drawn, so an untouched pin still exports Avenza's own href and
 * Avenza shows its own icon again. A symbol picked in the pin sheet replaces
 * it as usual.
 *
 * Add names as real exports show them (file name without ".png", lower
 * case). Don't guess: a wrong match draws the wrong symbol on a fire map.
 * The colour pins (red_pin.png …) need no entry; their colour word already
 * colours the dot (symbols.ts, colorFromIconName).
 *
 * Imports only the symbol list (which imports nothing of the app's), so
 * features.ts and symbols.ts can both use it.
 */
import { own } from './own'
import { isDrawableSymbol, isImportedIcon } from './symbol-set'

/** Read with `own` only: the name comes from a file (see own.ts). */
export const AVENZA_ICON_SYMBOLS: Readonly<Record<string, string>> = {
  firstaid: 'medical',
}

const AVENZA_ICON_PATH = /^https?:\/\/[^/]*\bavenza\.com\/(?:.*\/)?pdfmaps_icons\/([^/?#]+)\.png(?:[?#].*)?$/i

/** Our symbol key for one of Avenza's built-in icon URLs, if we have one. */
export function avenzaIconSymbol(href: string | undefined | null): string | undefined {
  if (typeof href !== 'string') return undefined
  const name = AVENZA_ICON_PATH.exec(href.trim())?.[1]
  return name ? own(AVENZA_ICON_SYMBOLS, name.toLowerCase()) : undefined
}

/**
 * The symbol a pin is drawn with. Undefined = a plain pin in the pin's colour.
 *
 * - Its own symbol, when this version of the app can draw it.
 * - A symbol this version doesn't know (a key from a newer version, which the
 *   pin keeps so it is there again after an update and goes out again in a
 *   file): the picture that came with it (`symbolIcon`), else a plain pin.
 *   Never nothing: a pin is not hidden for want of a picture.
 * - No symbol: the one standing in for its Avenza icon, if there is one.
 *
 * Always text or undefined, whatever the pin holds: this is what the lists,
 * the pin sheet and the map draw from, and a value from a file that isn't
 * text must not reach them.
 */
export function displaySymbol(f: {
  kind: string
  symbol?: string
  symbolIcon?: string
  iconHref?: string
}): string | undefined {
  if (f.kind !== 'pin') return undefined
  if (typeof f.symbol === 'string' && f.symbol) {
    if (isDrawableSymbol(f.symbol)) return f.symbol
    return isImportedIcon(f.symbolIcon) ? f.symbolIcon : undefined
  }
  return avenzaIconSymbol(f.iconHref)
}
