/**
 * Where a quiet note on the map (the "not saved" line, components/MapNotice.tsx)
 * may show. It lies beside the map's buttons, over the scale bar
 * (components/MapButtons.tsx), so its coming and going moves no button; but
 * what is under it can lift it: a list docked under the map (Plan a route,
 * Project a point) shortens the map, the map credits open above the scale
 * bar, a phone on its side has little height. Whatever lifted it, it waits
 * while it would come near the crosshair, the mark everything is placed by,
 * or while its words don't fit it (a word wider than its box, on a very
 * narrow strip beside the buttons). Plain sums, so they are tested without a
 * browser (test/phone-polish.test.ts).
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

/** May the note show: clear of the crosshair in the middle of `map`, and its words inside it? */
export function noteMayShow(note: ScreenBox, map: ScreenBox, wordsSpill: boolean): boolean {
  if (wordsSpill) return false
  const x = (map.left + map.right) / 2
  const y = (map.top + map.bottom) / 2
  const reach = CROSSHAIR_PX / 2 + CROSSHAIR_CLEAR_PX
  const near = note.left < x + reach && note.right > x - reach && note.top < y + reach && note.bottom > y - reach
  return !near
}

/** Does a word stick out of its line: text wider than the box it is in. */
export function wordsSpill(text: { scrollWidth: number; clientWidth: number } | null): boolean {
  return !!text && text.scrollWidth > text.clientWidth + 1
}
