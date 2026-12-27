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
 *  3. one of the person's own lines or areas,
 *  4. a crew-mate's shared track (src/map/crew-layer.ts),
 *  5. a live fire: its point or its perimeter.
 *
 * So a built-in pin opens when it lies inside a drawn area, under a line or
 * inside a fire perimeter, and the person's own pin on the same spot still
 * wins. Names (layers ending `-label`) never count: their hit boxes are large
 * and invisible, and would steal taps. Anything else on the map (the base
 * map, opened GeoPDFs, the grid, tracks) is not something a tap opens.
 */

/** 1 to 5 as above; null for a layer a tap doesn't open. */
export function tapRank(layerId: string): number | null {
  if (layerId.endsWith('-label')) return null
  if (layerId === 'uf-pts' || layerId === 'uf-sym') return 1
  if (layerId.startsWith('ref-')) return 2
  if (layerId.startsWith('uf-')) return 3
  if (layerId.startsWith('crew-')) return 4
  if (layerId.startsWith('live-')) return 5
  return null
}

/** Does a tap on this layer open a sheet (My Data, built-in, a crew track)? Otherwise it's a live-fire popup. */
export function opensFeature(layerId: string): boolean {
  const rank = tapRank(layerId)
  return rank !== null && rank <= 4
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
