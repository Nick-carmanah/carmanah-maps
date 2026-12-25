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
 * No imports, so features.ts and symbols.ts can both use it.
 */
export const AVENZA_ICON_SYMBOLS: Readonly<Record<string, string>> = {
  firstaid: 'medical',
}

const AVENZA_ICON_PATH = /^https?:\/\/[^/]*\bavenza\.com\/(?:.*\/)?pdfmaps_icons\/([^/?#]+)\.png(?:[?#].*)?$/i

/** Our symbol key for one of Avenza's built-in icon URLs, if we have one. */
export function avenzaIconSymbol(href: string | undefined | null): string | undefined {
  const name = AVENZA_ICON_PATH.exec(href?.trim() ?? '')?.[1]
  return name ? AVENZA_ICON_SYMBOLS[name.toLowerCase()] : undefined
}

/** The symbol a pin is drawn with: its own, else the one standing in for its
 * Avenza icon. Undefined = plain dot. */
export function displaySymbol(f: { kind: string; symbol?: string; iconHref?: string }): string | undefined {
  if (f.kind !== 'pin') return undefined
  return f.symbol || avenzaIconSymbol(f.iconHref)
}
