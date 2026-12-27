/**
 * Which of the things under a tap on the map opens.
 *
 * The map lists everything drawn at the tapped point, top-most first. The
 * top-most one is not always the right one: an area covers whatever is inside
 * it, and a pin under it should still open. So the choice is by kind, in this
 * order, and within a kind the top-most wins:
 *
 *  1. one of the person's own pins (My Data),
 *  2. a built-in layer's pin (src/map/reference-layers.ts),
 *  3. a live fire's point,
 *  4. a heat detection (src/map/heat-layers.ts),
 *  5. one of the person's own lines or areas,
 *  6. a live fire's perimeter.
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
 * Heat marks are small, so a tap a little way off one opens it too, but only
 * when nothing is right under the finger (pickTap).
 */

/** 1 to 6 as above; null for a layer a tap doesn't open. */
export function tapRank(layerId: string): number | null {
  if (layerId.endsWith('-label')) return null
  if (layerId === 'uf-pts' || layerId === 'uf-sym') return 1
  if (layerId.startsWith('ref-')) return 2
  if (layerId === 'live-pts') return 3
  if (layerId === 'heat-pt' || layerId === 'heat-sq-fill') return 4
  if (layerId.startsWith('uf-')) return 5
  if (layerId.startsWith('live-')) return 6
  return null
}

/** What a tap on this layer opens. */
export type TapKind = 'feature' | 'heat' | 'live'

export function tapKind(layerId: string): TapKind | null {
  const rank = tapRank(layerId)
  if (rank === null) return null
  if (rank === 4) return 'heat'
  if (rank === 3 || rank === 6) return 'live'
  return 'feature'
}

/** Does a tap on this layer open a pin sheet (My Data or built-in)? Otherwise it's a live fire's popup or a heat detection. */
export function opensFeature(layerId: string): boolean {
  return tapKind(layerId) === 'feature'
}

/**
 * The hit a tap opens: what the map found right under the finger, by the
 * order above; only when nothing there opens, what was found near it (the
 * small heat marks, a finger's width around). So a heat mark beside the
 * finger never takes the tap from a line or an area right under it.
 * `near` is asked for only when it is needed.
 */
export function pickTap<T extends { layer: { id: string } }>(exact: readonly T[], near: () => readonly T[]): T | undefined {
  return pickTapTarget(exact) ?? pickTapTarget(near())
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
