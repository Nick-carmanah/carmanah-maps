/**
 * Which of the things under a tap on the map opens.
 *
 * The map lists everything drawn at the tapped point, top-most first. The
 * top-most one is not always the right one: an area covers whatever is inside
 * it, and a pin under it should still open. So the choice is by kind, in this
 * order, and within a kind the top-most wins:
 *
 *  1. one of the person's own pins (My Data),
 *  2. a built-in layer's pin (src/map/reference-layers.ts), or a crew-mate's
 *     shared mark (src/map/crew-layer.ts, read-only): both are pins someone
 *     else made, drawn just under the person's own,
 *  3. a live fire's point,
 *  4. a heat detection (src/map/heat-layers.ts),
 *  5. one of the person's own lines or areas,
 *  6. a crew-mate's shared track (src/map/crew-layer.ts), read-only,
 *  7. a live fire's perimeter.
 *
 * So a built-in pin opens when it lies inside a drawn area, under a line or
 * inside a fire perimeter, and the person's own pin on the same spot still
 * wins. The same goes for the small marks, a fire's point and a heat
 * detection: crews draw areas around fires, and what is inside them has to
 * open. A fire's point wins over the heat around it. Names (layers ending
 * `-label`) never count: their hit boxes are large and invisible, and would
 * steal taps. Anything else on the map (the base map, opened GeoPDFs, the
 * grid, tracks) is not something a tap opens.
 *
 * Heat marks are small (3 to 6 px across zoomed out), so a tap a finger's
 * width off one opens it too (pickTap), unless something under the finger
 * is itself something a finger aims at: one of the person's own lines (a
 * saved track included) or the drawn edge of one of their areas, one of their
 * pins, a built-in pin, or a fire's point. The inside of one of their areas
 * and a fire's perimeter, inside or on its edge, don't count: most heat lies
 * inside exactly those, so there the heat mark beside the finger opens. A tap
 * right on a heat mark goes by the order above.
 */

/** 1 to 7 as above; null for a layer a tap doesn't open. */
export function tapRank(layerId: string): number | null {
  if (layerId.endsWith('-label')) return null
  // The small safe tree beside the person's own pin only says what the crew's list says: a tap opens the pin under it.
  if (layerId === 'crew-own-safe') return null
  if (layerId === 'uf-pts' || layerId === 'uf-sym') return 1
  if (layerId.startsWith('ref-') || layerId.startsWith('crew-mark-')) return 2
  if (layerId === 'live-pts') return 3
  if (layerId === 'heat-pt' || layerId === 'heat-sq-fill') return 4
  if (layerId.startsWith('uf-')) return 5
  if (layerId.startsWith('crew-')) return 6
  if (layerId.startsWith('live-')) return 7
  return null
}

/** What a tap on this layer opens. A crew track opens as a sheet, like a feature (its id starts `crew:`). */
export type TapKind = 'feature' | 'heat' | 'live'

export function tapKind(layerId: string): TapKind | null {
  const rank = tapRank(layerId)
  if (rank === null) return null
  if (rank === 4) return 'heat'
  if (rank === 3 || rank === 7) return 'live'
  return 'feature'
}

/** Does a tap on this layer open a sheet (My Data, built-in, a crew track)? Otherwise it's a live fire's popup or a heat detection. */
export function opensFeature(layerId: string): boolean {
  return tapKind(layerId) === 'feature'
}

/**
 * Under the finger, these give way to a heat mark beside it: the inside of
 * one of the person's own areas, a fire's perimeter (inside or edge), and
 * the wide unseen band around a crew-mate's track (`crew-hit`, under the
 * track's own lines, so a finger on the line itself finds the line). A tap
 * on an area's drawn edge finds its line (`uf-line`) first, which doesn't.
 */
const CREW_NEAR_LAYER = 'crew-hit'

const GIVES_WAY_TO_NEAR_HEAT = (layerId: string) =>
  layerId === 'uf-fill' || layerId.startsWith('live-perim') || layerId === CREW_NEAR_LAYER

/**
 * The hit a tap opens: what the map found right under the finger, by the
 * order above, unless that is nothing, or only a big fill (the inside of one
 * of the person's areas, a fire's perimeter): then a heat mark found near the
 * finger (`near`, a finger's width around) opens, if there is one. `near` is
 * asked for only when it is needed.
 */
export function pickTap<T extends { layer: { id: string } }>(exact: readonly T[], near: () => readonly T[]): T | undefined {
  const under = pickTapTarget(exact)
  if (under && !GIVES_WAY_TO_NEAR_HEAT(under.layer.id)) return under
  return pickTapTarget(near()) ?? under
}

/** The hit a tap opens, from what the map found at the point (top-most first). */
export function pickTapTarget<T extends { layer: { id: string } }>(hits: readonly T[]): T | undefined {
  let best: T | undefined
  let bestRank = Infinity
  for (const hit of hits) {
    const rank = tapRank(hit.layer.id)
    if (rank !== null && rank < bestRank) {
      best = hit
      bestRank = rank
    }
  }
  return best
}
