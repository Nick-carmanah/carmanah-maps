import { symbolLabel } from './symbol-set'

/**
 * What to tell the person about the map just made, or null when it came out
 * whole: map tiles that didn't load, and pin symbols that couldn't be drawn.
 * Said in the sheet for as long as the finished map is shown, and as a notice.
 */
export function areaMapProblems(result: {
  /** Tiles were missing in a way the person wasn't already warned about. */
  tilesMissing: boolean
  symbolsNotDrawn: readonly string[]
}): string | null {
  const parts: string[] = []
  if (result.tilesMissing) parts.push("some map tiles didn't load, so parts of it may be blank or less detailed")
  const names = [...new Set(result.symbolsNotDrawn.map((key) => symbolLabel(key) || 'a symbol'))]
  if (names.length) {
    const listed = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '')
    parts.push(
      names.length === 1
        ? `one symbol couldn't be drawn (${listed}), so pins with it show as plain grey pins. Making the map again may fix it`
        : `${names.length} symbols couldn't be drawn (${listed}), so pins with them show as plain grey pins. Making the map again may fix it`,
    )
  }
  return parts.length ? `Map made, but ${parts.join('. Also, ')}.` : null
}
