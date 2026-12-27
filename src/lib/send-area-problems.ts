import type { TileCheck } from '../map/print-render'
import type { NetFailure } from './net'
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

/**
 * Did tiles fail in a way the person wasn't warned about before the map was
 * made? Streets and terrain are counted apart: a known terrain outage
 * (hill shading) doesn't hide streets that dropped part way, nor the other
 * way round.
 */
export function tilesFailedUnwarned(
  result: { incomplete: boolean; failedBySource: { basemap: number; terrain: number } },
  check: Pick<TileCheck, 'offline' | 'terrainWhy'>,
): boolean {
  return (
    result.incomplete ||
    (result.failedBySource.basemap > 0 && !check.offline) ||
    (result.failedBySource.terrain > 0 && !check.terrainWhy && !check.offline)
  )
}

/** "No signal", or the weak-bar case, as the start of a sentence. */
function noSignal(why: NetFailure | null): string {
  if (why === 'no-answer') return 'the signal is too weak to download it'
  if (why === 'server') return "the map server isn't working right now"
  return 'there is no signal'
}

/**
 * What the Send this area sheet says about the tiles under the box, and
 * whether "Create map" is switched off (`block`) because the map could only
 * come out blank. Each says what the person can do next.
 */
export function tileNote(t: TileCheck | null): { text: string; warn: boolean; block?: boolean } | null {
  if (!t) return null
  if (!t.tilesUrl) {
    if (t.offline && t.why === 'server') {
      return { text: "the map server isn't working right now, and no map is saved on this phone. Try again later.", warn: true, block: true }
    }
    return {
      text: `no map is saved on this phone yet, and ${noSignal(t.why)}. Save this area in More → Offline maps when you have signal, then make the map.`,
      warn: true,
      block: true,
    }
  }
  // Terrain has its own server: down while streets work, the map comes out without hill shading.
  const hills = t.terrainWhy ? `hill shading won't be on it: ${terrainDown(t.terrainWhy)}` : null
  if (t.notSaved === null) return hills && !t.offline ? { text: hills, warn: true } : null
  if (t.offline) {
    if (t.basemapBlank !== null && t.basemapBlank >= t.basemapTotal) {
      const next =
        t.why === 'server'
          ? 'Try again later, or move the box onto a saved area.'
          : 'Save it in More → Offline maps when you have signal, or move the box onto a saved area.'
      return {
        text: `none of this area is saved on this phone, and ${noSignal(t.why)}, so the map would be blank. ${next}`,
        warn: true,
        block: true,
      }
    }
    if (t.basemapBlank) {
      const pct = Math.max(1, Math.round((t.basemapBlank / t.basemapTotal) * 100))
      return { text: `about ${pct}% of this area isn't saved on this phone and will be blank`, warn: true }
    }
    return { text: t.coarser ? 'no signal: parts drawn from less detailed saved tiles' : 'no signal: this area is saved', warn: false }
  }
  const download = t.notSaved > 0 ? `${t.notSaved} map tiles will download` : null
  if (hills) return { text: download ? `${download}, but ${hills}` : hills, warn: true }
  return download ? { text: download, warn: false } : null
}

/**
 * On the finished map: made without hill shading, when terrain's server
 * wasn't answering. (For the whole page, even where some terrain is saved:
 * the hidden map then leaves hill shading out rather than wait for it.)
 */
export function madeWithoutHills(t: Pick<TileCheck, 'offline' | 'terrainWhy'>): string | null {
  return t.terrainWhy && !t.offline ? `This map has no hill shading: ${terrainDown(t.terrainWhy)}.` : null
}

function terrainDown(why: NetFailure): string {
  if (why === 'no-answer') return "its server isn't answering"
  if (why === 'server') return "its server isn't working right now"
  return "its server can't be reached"
}
