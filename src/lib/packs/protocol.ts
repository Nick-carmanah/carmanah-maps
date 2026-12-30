import type { RequestParameters, ResourceType } from 'maplibre-gl'
import { fetchWithin, netError, netFailure, serverError, settleWithin, type NetFailure } from '../net'
import { getSharedCache, setSharedCache } from '../storage/shared-db'
import { takePrefetched } from '../tile-prefetch'
import { packRegistry, type PackRegistry } from './registry'
import type { PackSource } from './manifest'

/**
 * How the map reads offline packs: packs first, then the network.
 *
 * The style keeps its normal network URLs (OpenFreeMap's TileJSON and
 * tiles, AWS terrain), so everything else that reads them (elevation, the
 * PDF export) is unchanged. A `transformRequest` hook sends a tile to the
 * `carmanah-pack://` protocol when a pack may hold it, with the network URL
 * along as the fallback. The TileJSON always goes through the protocol:
 * without it the basemap can't start offline in the crew app, where there's
 * no service worker to keep a copy.
 */

export const PACK_PROTOCOL = 'carmanah-pack'
/** Same as src/map/basemap.ts (not imported: that pulls in the whole style). */
export const TILEJSON_URL = 'https://tiles.openfreemap.org/planet'
const TILEJSON_CACHE_KEY = 'openfreemap-tilejson'
/** Shorter than the app's usual time limit (src/lib/net.ts): a saved copy is
 * waiting, and the map can't start drawing until this is settled. */
const TILEJSON_TIMEOUT_MS = 4000

// With or without the weekly build version (the service worker's cache keys drop it).
const BASEMAP_TILE = /^https:\/\/tiles\.openfreemap\.org\/planet\/(?:[^/]+\/)?(\d+)\/(\d+)\/(\d+)\.pbf$/
const TERRAIN_TILE = /^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium\/(\d+)\/(\d+)\/(\d+)\.png$/
const PACK_URL = /^carmanah-pack:\/\/tile\/(basemap|terrain)\/(\d+)\/(\d+)\/(\d+)\?u=(.+)$/

/** Which pack source and tile a network tile URL is, or null. */
export function tileOfUrl(url: string): { source: PackSource; z: number; x: number; y: number } | null {
  const b = BASEMAP_TILE.exec(url)
  if (b) return { source: 'basemap', z: +b[1], x: +b[2], y: +b[3] }
  const t = TERRAIN_TILE.exec(url)
  if (t) return { source: 'terrain', z: +t[1], x: +t[2], y: +t[3] }
  return null
}

/**
 * MapLibre's transformRequest: send tiles a pack may hold, and the basemap
 * TileJSON, through the pack protocol. Before the pack list is read every
 * tile goes that way (the protocol waits for the list); after, only tiles
 * inside a pack's bounds do, so with no packs nothing changes.
 */
export function packTransformRequest(url: string, _type?: ResourceType, registry: PackRegistry = packRegistry): RequestParameters | undefined {
  if (url === TILEJSON_URL) return { url: `${PACK_PROTOCOL}://tilejson` }
  const tile = tileOfUrl(url)
  if (!tile) return undefined
  if (registry.ready && !registry.candidates(tile.source, tile.z, tile.x, tile.y).length) return undefined
  return { url: `${PACK_PROTOCOL}://tile/${tile.source}/${tile.z}/${tile.x}/${tile.y}?u=${encodeURIComponent(url)}` }
}

let lastTileJson: unknown

/** A TileJSON for offline starts, built from the newest pack's planet build. */
function tileJsonFromPacks(registry: PackRegistry): unknown {
  for (const pack of registry.packs) {
    const build = pack.files.find((f) => f.source === 'basemap')?.build
    if (build) {
      return {
        tilejson: '3.0.0',
        tiles: [`https://tiles.openfreemap.org/planet/${build}/{z}/{x}/{y}.pbf`],
        minzoom: 0,
        maxzoom: 14,
        attribution:
          '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> <a href="https://www.openmaptiles.org/" target="_blank">&copy; OpenMapTiles</a> <a href="https://www.openstreetmap.org/copyright" target="_blank">&copy; OpenStreetMap contributors</a>',
      }
    }
  }
  return null
}

export interface ProtocolDeps {
  registry: PackRegistry
  fetch: typeof fetch
  getCache: (key: string) => Promise<unknown>
  setCache: (key: string, value: unknown) => Promise<void>
}

const defaultDeps = (): ProtocolDeps => ({
  registry: packRegistry,
  fetch: (...args) => fetch(...args),
  getCache: getSharedCache,
  setCache: setSharedCache,
})

async function tileJson(abort: AbortController, deps: ProtocolDeps): Promise<unknown> {
  let failure: NetFailure = 'offline'
  try {
    // Strict: however busy the map server is with tiles, the saved copy is used after 4 s.
    const res = await fetchWithin(TILEJSON_URL, { signal: abort.signal }, { ms: TILEJSON_TIMEOUT_MS, strict: true, fetch: deps.fetch })
    if (res.ok) {
      const json = (await res.json()) as { tiles?: unknown }
      if (Array.isArray(json.tiles) && json.tiles.length) {
        lastTileJson = json
        void deps.setCache(TILEJSON_CACHE_KEY, json).catch(() => {})
        return json
      }
    }
  } catch (err) {
    // Offline, or no answer in time: use a saved copy.
    failure = netFailure(err) ?? 'offline'
  }
  if (abort.signal.aborted) throw new DOMException('aborted', 'AbortError')
  const saved = await savedTileJson(deps)
  if (saved) return saved
  // Says why (no signal, or one too weak to answer), for the map's "No map saved here".
  throw netError(failure, 'The basemap needs signal the first time (or an offline map)')
}

/** The basemap TileJSON without the network: the last one fetched, or one built from the packs. */
export async function savedTileJson(deps: ProtocolDeps = defaultDeps()): Promise<{ tiles?: string[] } | null> {
  const saved = lastTileJson ?? (await deps.getCache(TILEJSON_CACHE_KEY).catch(() => undefined))
  if (saved) return saved as { tiles?: string[] }
  await deps.registry.load()
  return tileJsonFromPacks(deps.registry) as { tiles?: string[] } | null
}

/**
 * How long the map waits for a tile from a saved area on the phone. A read
 * takes milliseconds, but one from storage that never ends (it has no limit
 * of its own) would leave the map blank with nothing said: past this, the
 * tile is looked for as if it weren't saved, on the network within the app's
 * limit, and failing there the map says so. Time the app spends asleep or
 * put away doesn't count (src/lib/net.ts, settleWithin).
 */
export const PACK_TILE_READ_MS = 10_000

/** The pack protocol: tiles from packs, then the network; the TileJSON with offline fallbacks. */
export async function handlePackRequest(
  params: { url: string },
  abort: AbortController,
  deps: ProtocolDeps = defaultDeps(),
): Promise<{ data: unknown }> {
  if (params.url === `${PACK_PROTOCOL}://tilejson`) return { data: await tileJson(abort, deps) }
  const m = PACK_URL.exec(params.url)
  if (!m) throw new Error(`bad pack URL: ${params.url}`)
  const [, source, z, x, y, encoded] = m
  // The fallback must be the same tile on its own server: the protocol never
  // fetches anything else, whatever URL it's handed.
  const fallback = decodeURIComponent(encoded)
  const own = tileOfUrl(fallback)
  if (!own || own.source !== source || own.z !== +z || own.x !== +x || own.y !== +y) {
    throw new Error(`bad pack tile fallback: ${fallback}`)
  }
  // A saved tile, if reading it ends in time: past that, as if it weren't saved.
  const data = await settleWithin(deps.registry.tile(source as PackSource, +z, +x, +y), PACK_TILE_READ_MS)
  if (data) return { data }
  // Fetched already, ahead of asking the map for it again (src/lib/tile-prefetch.ts).
  const ready = takePrefetched(fallback)
  if (ready) return { data: ready }
  // Not in a pack: the network, within the app's time limit (src/lib/net.ts).
  const res = await fetchWithin(fallback, { signal: abort.signal }, { fetch: deps.fetch })
  if (!res.ok) throw serverError(res, new URL(fallback).host)
  return { data: await res.arrayBuffer() }
}

/** A tile from the packs for a network tile URL, or null (no network). For elevation and the PDF export. */
export async function packTileForUrl(url: string, registry: PackRegistry = packRegistry): Promise<ArrayBuffer | null> {
  const tile = tileOfUrl(url)
  return tile ? registry.tile(tile.source, tile.z, tile.x, tile.y) : null
}

let registered = false

/**
 * Register the protocol with MapLibre and start reading the pack list. Call
 * before creating a map that uses packTransformRequest. Safe to call again.
 * MapLibre is passed in so this module stays loadable without it (tests).
 */
export function registerPackProtocol(maplibre: {
  addProtocol: (name: string, load: (params: RequestParameters, abort: AbortController) => Promise<{ data: unknown }>) => void
}): void {
  if (registered) return
  registered = true
  maplibre.addProtocol(PACK_PROTOCOL, (params, abort) => handlePackRequest(params, abort))
  void packRegistry.load()
}
