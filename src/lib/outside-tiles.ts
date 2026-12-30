import type { RequestParameters, ResourceType } from 'maplibre-gl'
import { fetchWithin, netError, serverError } from './net'
import { seeMapTerrain } from './map-terrain'
import { packTransformRequest, tileOfUrl } from './packs/protocol'
import { takePrefetched } from './tile-prefetch'

/**
 * Map tiles from outside servers, with the app's one time limit
 * (src/lib/net.ts). MapLibre fetches tiles itself and would wait for a
 * connection that never answers for ever: the map stayed blank, or satellite
 * showed as chosen over nothing, and nothing was said. Every tile from an
 * outside server now goes through the `carmanah-net://` protocol, which gives
 * up after about 8 s with an error saying why; the map then knows there is no
 * map here (MapView's "No map saved here") or that satellite has no signal.
 *
 * Tiles an offline pack may hold go through the pack protocol instead
 * (src/lib/packs/protocol.ts), which falls back to the network with the same
 * limit. This one only ever fetches the tile it names, from the hosts below:
 * whatever URL it's handed, it fetches nothing else.
 */

export const NET_PROTOCOL = 'carmanah-net'
const NET_URL = /^carmanah-net:\/\/tile\?u=(.+)$/

/** Esri World Imagery tiles (src/map/satellite-source.ts): online only. */
const ESRI_TILE = /^https:\/\/server\.arcgisonline\.com\/ArcGIS\/rest\/services\/World_Imagery\/MapServer\/tile\/\d+\/\d+\/\d+$/

/** Is this a tile from one of the outside servers the map draws from? */
export function isOutsideTile(url: string): boolean {
  return tileOfUrl(url) !== null || ESRI_TILE.test(url)
}

/** Send outside tiles through the time-limited protocol (none else). */
export function netTransformRequest(url: string): RequestParameters | undefined {
  return isOutsideTile(url) ? { url: `${NET_PROTOCOL}://tile?u=${encodeURIComponent(url)}` } : undefined
}

/**
 * MapLibre's transformRequest for every map in the app: a tile an offline
 * pack may hold goes to the pack protocol, any other outside tile to the
 * time-limited one, and everything else (the app's own files) as it is.
 */
export function mapTransformRequest(url: string, type?: ResourceType): RequestParameters | undefined {
  return packTransformRequest(url, type) ?? netTransformRequest(url)
}

export interface NetTileDeps {
  fetch: typeof fetch
}

const defaultDeps = (): NetTileDeps => ({ fetch: (...args) => fetch(...args) })

/** The protocol: the one tile it names, from its own server, within the time limit. */
export async function handleNetRequest(
  params: { url: string },
  abort: AbortController,
  deps: NetTileDeps = defaultDeps(),
): Promise<{ data: ArrayBuffer }> {
  const m = NET_URL.exec(params.url)
  const target = m ? safeDecode(m[1]) : null
  if (!target || !isOutsideTile(target)) throw new Error(`bad outside tile: ${params.url}`)
  const load = async (): Promise<ArrayBuffer> => {
    // Fetched already, ahead of asking the map for it again (src/lib/tile-prefetch.ts).
    const ready = takePrefetched(target)
    if (ready) return ready
    const res = await fetchWithin(target, { signal: abort.signal }, { fetch: deps.fetch })
    if (!res.ok) throw serverError(res, new URL(target).host)
    try {
      return await res.arrayBuffer()
    } catch (err) {
      // A NetError from the clock, or the caller cancelling: pass it on as it is.
      if ((err as { failure?: unknown }).failure || (err as Error).name === 'AbortError') throw err
      throw netError('offline', 'The connection dropped')
    }
  }
  // The map's terrain is what contour lines are made from (src/lib/map-terrain.ts).
  const tile = tileOfUrl(target)
  return { data: tile?.source === 'terrain' ? await seeMapTerrain(tile, load) : await load() }
}

function safeDecode(s: string): string | null {
  try {
    return decodeURIComponent(s)
  } catch {
    return null
  }
}

let registered = false

/** Register the protocol with MapLibre (passed in so tests can load this without it). Safe to call again. */
export function registerNetProtocol(maplibre: {
  addProtocol: (name: string, load: (params: RequestParameters, abort: AbortController) => Promise<{ data: unknown }>) => void
}): void {
  if (registered) return
  registered = true
  maplibre.addProtocol(NET_PROTOCOL, (params, abort) => handleNetRequest(params, abort))
}
