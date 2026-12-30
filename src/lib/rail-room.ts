/**
 * The banners that hang from the top of the map, the recording banner and
 * the navigation panel, with the phone on its side: the map's buttons wrap
 * into two or more columns there, and the banners may end before all of them
 * (MapButtons.tsx sets the room, --map-rail-room; phone-ui.css and
 * navigation.css read it, each banner its own). Never at the cost of what a
 * banner holds: if the room would make one taller (a figure, a route button,
 * Pause or Stop pushed down), make anything in it spill sideways (a figure
 * under End, a route button out of the panel), or leave any part of it
 * ending lower below its fold than it did without (a banner that already
 * scrolls can keep its height while Resume drops to a row it doesn't show;
 * the fold is where the banner stops showing its contents, or the screen's
 * foot), that banner keeps the width it had without it, over the buttons as
 * before.
 * A place's name may be cut shorter (it ends with "…" anyway). One way: a
 * banner that gave the room up keeps that width until the page's size, the
 * columns, the text size or the look change, so it doesn't snap back and
 * forth as its figures change (MapButtons.tsx). Plain sums, so they are
 * tested without a browser (test/map-rail-room.test.ts).
 */

/** The banners. */
export const BANNERS = '.track-chip, .nav-panel'

/** What the room is weighed by: how tall a banner's contents are, how far any of them spills sideways, and how far each part ends below the fold. */
export interface BannerShape {
  height: number
  spill: number
  /** For each part of the banner, in the page's order, how far it ends below the fold (0 where all of it shows). */
  under: number[]
}

/** A browser's sums round to half a pixel either way. */
const SLACK = 0.5

/** May a banner take the room: no taller with it, spilling no further, and no part of it ending lower below the fold? */
export function roomFits(without: BannerShape, within: BannerShape): boolean {
  return (
    within.height <= without.height + SLACK &&
    within.spill <= without.spill + SLACK &&
    within.under.every((px, i) => px <= (without.under[i] ?? 0) + SLACK)
  )
}

/**
 * A banner's shape on the page: its contents' height (a part scrolled away included), every
 * sideways spill in it but a line cut with "…" on purpose, and how far each part ends below the
 * fold: the foot of what the banner shows when scrolled to its top (where it scrolls), or of the
 * screen, whichever is higher.
 */
export function bannerShape(banner: Element): BannerShape {
  let spill = 0
  const walk = (el: Element) => {
    if (el !== banner && getComputedStyle(el).textOverflow === 'ellipsis') return
    spill += Math.max(0, el.scrollWidth - el.clientWidth)
    for (const child of el.children) walk(child)
  }
  walk(banner)
  const box = banner.getBoundingClientRect()
  const scrolls = getComputedStyle(banner).overflowY !== 'visible'
  const screen = banner.ownerDocument.defaultView?.innerHeight ?? Infinity
  const fold = Math.min(scrolls ? box.top + banner.clientTop + banner.clientHeight : Infinity, screen)
  // Where each part would be with the banner scrolled to its top.
  const under = [...banner.querySelectorAll('*')].map((el) => {
    const part = el.getBoundingClientRect()
    return part.width || part.height ? Math.max(0, part.bottom + banner.scrollTop - fold) : 0
  })
  return { height: banner.scrollHeight, spill, under }
}
