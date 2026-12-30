/**
 * The banners that hang from the top of the map, the recording banner and
 * the navigation panel, with the phone on its side: the map's buttons wrap
 * into two or more columns there, and the banners may end before all of them
 * (MapButtons.tsx sets the room, --map-rail-room; phone-ui.css and
 * navigation.css read it, each banner its own). Never at the cost of what a
 * banner holds: if the room would make one taller (a figure, a route button,
 * Pause or Stop pushed down, off the screen or below the banner's fold) or
 * make anything in it spill sideways (a figure under End, a route button out
 * of the panel), that banner keeps the width it had without it, over the
 * buttons as before.
 * A place's name may be cut shorter (it ends with "…" anyway). One way: a
 * banner that gave the room up keeps that width until the page's size, the
 * columns, the text size or the look change, so it doesn't snap back and
 * forth as its figures change (MapButtons.tsx). Plain sums, so they are
 * tested without a browser (test/map-rail-room.test.ts).
 */

/** The banners. */
export const BANNERS = '.track-chip, .nav-panel'

/** What the room is weighed by: how tall a banner's contents are, and how far any of them spills sideways. */
export interface BannerShape {
  height: number
  spill: number
}

/** A browser's sums round to half a pixel either way. */
const SLACK = 0.5

/** May a banner take the room: no taller with it, and spilling no further? */
export function roomFits(without: BannerShape, within: BannerShape): boolean {
  return within.height <= without.height + SLACK && within.spill <= without.spill + SLACK
}

/** A banner's shape on the page: its contents' height (a part scrolled away included) and every sideways spill in it, but a line cut with "…" on purpose. */
export function bannerShape(banner: Element): BannerShape {
  let spill = 0
  const walk = (el: Element) => {
    if (el !== banner && getComputedStyle(el).textOverflow === 'ellipsis') return
    spill += Math.max(0, el.scrollWidth - el.clientWidth)
    for (const child of el.children) walk(child)
  }
  walk(banner)
  return { height: banner.scrollHeight, spill }
}
