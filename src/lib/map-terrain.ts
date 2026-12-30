/**
 * The terrain tiles the map itself loads, seen as they pass through the
 * app's own tile protocols: every terrain tile MapLibre asks for goes through
 * one of them (src/lib/packs/protocol.ts for a place an offline area may
 * hold, src/lib/outside-tiles.ts for the rest). Contour lines are made from
 * these (src/lib/contours/client.ts), so they draw exactly where the map has
 * terrain, from the zoom it chose, and never ask for a terrain tile of their
 * own.
 *
 * One watcher at a time (the contour client, while the switch is on). With
 * nobody watching, a terrain tile goes through as before: nothing is copied,
 * kept or told.
 */

export interface TerrainTileId {
  z: number
  x: number
  y: number
}

export interface MapTerrainWatcher {
  /** The map asked for this terrain tile. */
  asked(tile: TerrainTileId): void
  /** It came: the PNG, a copy of the watcher's own. */
  got(tile: TerrainTileId, png: ArrayBuffer): void
  /** It didn't (no signal and not saved, a server error, or the map stopped waiting for it). */
  lost(tile: TerrainTileId): void
}

let watcher: MapTerrainWatcher | null = null

/** Hear the terrain tiles the map loads, until the function returned is called. */
export function watchMapTerrain(w: MapTerrainWatcher): () => void {
  watcher = w
  return () => {
    if (watcher === w) watcher = null
  }
}

/** Is anyone watching (tests: nobody is, while the switch is off)? */
export const mapTerrainWatched = () => watcher !== null

/** For the protocols: load a terrain tile the map asked for, telling the watcher, if there is one. */
export async function seeMapTerrain(tile: TerrainTileId, load: () => Promise<ArrayBuffer>): Promise<ArrayBuffer> {
  const w = watcher
  if (!w) return load()
  w.asked(tile)
  let data: ArrayBuffer
  try {
    data = await load()
  } catch (why) {
    w.lost(tile)
    throw why
  }
  // A copy: MapLibre may hand the original to its own worker, which empties it on the way.
  w.got(tile, data.slice(0))
  return data
}
