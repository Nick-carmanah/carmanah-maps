/**
 * Where a quiet note on the map (the "not saved" line, components/MapNotice.tsx)
 * may show. It lies beside the map's buttons, over the scale bar
 * (components/MapButtons.tsx), so its coming and going moves no button; but
 * what is under it can lift it (a list docked under the map shortens the map,
 * the map credits open above the scale bar, a phone on its side has little
 * height), and other things lie on the map too (the coordinate bar, the
 * recording banner, the navigation panel, the search sheet, the map's
 * buttons), some of which move without changing size. It shows only
 * where all of it is on the map and can be used: clear of the crosshair, the
 * mark everything is placed by; its words and buttons whole inside it; and
 * over or under nothing else on the map. Otherwise it waits, and a mark on
 * More says the view isn't saved (ToolBar.tsx). Plain sums, so they are
 * tested without a browser (test/phone-polish.test.ts).
 */

/** The crosshair's box (phone-ui.css `.center-crosshair`), in the middle of the map. */
export const CROSSHAIR_PX = 44
/** How near the note may come to it. */
export const CROSSHAIR_CLEAR_PX = 8

/** A box on screen, as getBoundingClientRect gives it. */
export interface ScreenBox {
  left: number
  top: number
  right: number
  bottom: number
}

/** What the note's place is checked against. */
export interface NotePlace {
  note: ScreenBox
  /** The map's own box: the note must lie wholly inside it (not under the top bar or a docked list). */
  map: ScreenBox
  /** The note's words and buttons: each wholly inside the note. */
  parts: ScreenBox[]
  /** Everything else on the map it must not lie over or under (coordinate bar, buttons, banner, navigation panel, search sheet). */
  others: ScreenBox[]
  /** A word wider than its box. */
  wordsSpill: boolean
}

/** Rounding in a browser's boxes: half a pixel either way is the same place. */
const SLACK = 0.5

const inside = (a: ScreenBox, b: ScreenBox) =>
  a.left >= b.left - SLACK && a.right <= b.right + SLACK && a.top >= b.top - SLACK && a.bottom <= b.bottom + SLACK
const overlap = (a: ScreenBox, b: ScreenBox) =>
  a.left < b.right - SLACK && b.left < a.right - SLACK && a.top < b.bottom - SLACK && b.top < a.bottom - SLACK
const empty = (a: ScreenBox) => a.right - a.left <= 0 || a.bottom - a.top <= 0

/** May the note show here: all of it on the map and usable? */
export function noteMayShow({ note, map, parts, others, wordsSpill }: NotePlace): boolean {
  if (wordsSpill || empty(note) || !inside(note, map)) return false
  if (parts.some((p) => !empty(p) && !inside(p, note))) return false
  const x = (map.left + map.right) / 2
  const y = (map.top + map.bottom) / 2
  const reach = CROSSHAIR_PX / 2 + CROSSHAIR_CLEAR_PX
  if (overlap(note, { left: x - reach, right: x + reach, top: y - reach, bottom: y + reach })) return false
  return !others.some((o) => !empty(o) && overlap(note, o))
}

/** Does a word stick out of its line: text wider than the box it is in. */
export function wordsSpill(text: { scrollWidth: number; clientWidth: number } | null): boolean {
  return !!text && text.scrollWidth > text.clientWidth + 1
}

/**
 * What else lies on the map, that the note must keep off: the coordinate
 * bar, the map's right-hand buttons, the recording banner, the navigation
 * panel, and "Go to a position" (the search sheet, which opens down over the
 * map from the top). (The top bar and a docked list are outside the map's box.)
 */
export const NOTE_KEEPS_OFF = '.coord-bar, .map-rail.right > *, .track-chip, .nav-panel, .coord-sheet'
