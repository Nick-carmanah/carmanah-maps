import { useCallback, useEffect, useRef, useState } from 'react'
import { heardFromLately, netFailure, type NetFailure } from '../lib/net'
import { BasemapWatch, movedEnough, tileInView, viewTiles, type MapCover, type Tile } from '../lib/no-map'
import { TILEJSON_URL } from '../lib/packs/protocol'
import { prefetchTile } from '../lib/tile-prefetch'

/**
 * What the map knows about its base map, for "No map saved here" and the
 * quiet "not saved" line (src/lib/no-map.ts says what to show). It watches the
 * map's own events:
 *
 * - Tiles that load and fail, for the streets map (and for terrain, to ask
 *   for it again). After a failure it asks the map to draw again: MapLibre
 *   fires `load` and `idle` only when it draws, and a tile that failed
 *   changes nothing on screen.
 * - "No map" is said only once every streets tile in view has answered;
 *   moving to a view whose tiles are still on their way takes it back until
 *   they have; a drawn map takes it back at once.
 * - Try again asks only for the tiles that failed, each fetched first, away
 *   from the map, and hands the map only those that came (from memory: see
 *   src/lib/tile-prefetch.ts), so a retry that fails takes nothing off the
 *   screen; or it starts the streets map again if it never started. Signal
 *   coming back (the phone's `online`) does the same, and so does a tile
 *   arriving over the network from a server whose other tiles had failed
 *   (at most every 10 s, one batch at a time).
 * - Where the map is looking changes only when it really moves, not each
 *   time it draws.
 *
 * `attach` takes a MapLibre map; the fields below are all this needs of it
 * (tests pass a stand-in).
 */
export interface StatusMap {
  on(type: string, listener: (e: never) => void): unknown
  off(type: string, listener: (e: never) => void): unknown
  getBounds(): { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number }
  getCenter(): { lng: number; lat: number }
  getZoom(): number
  isSourceLoaded(id: string): boolean
  refreshTiles(sourceId: string, tileIds?: Tile[]): void
  triggerRepaint(): void
  getSource(id: string): unknown
}

export interface BasemapStatus {
  /** Start watching a map, as soon as it is made (so no early failure is missed); returns how to stop. */
  attach: (map: StatusMap) => () => void
  cover: MapCover
  /** Where the map is looking, as of when it last settled after a real move. */
  look: { center: [number, number]; zoom: number }
  /** The phone says it is online. */
  online: boolean
  /** Why the streets map failed last, when it did. */
  why: NetFailure | null
  /** The streets map couldn't start at all (nothing to draw anywhere). */
  down: boolean
  /** Ask again for what failed; does nothing while a try is under way. */
  retry: () => void
  /** A try is under way (until something answers, or ~12 s). */
  retrying: boolean
}

const BASEMAP = 'openmaptiles'
const TERRAIN = 'terrain'
/** The servers each comes from (src/map/basemap.ts), to tell a tile from the network from one from a saved area. */
const SERVER: Record<string, string> = { [BASEMAP]: 'tiles.openfreemap.org', [TERRAIN]: 's3.amazonaws.com' }
/** A try counts as under way at most this long. */
const RETRY_SHOWN_MS = 12_000
/** After a tile arrives from a server whose other tiles failed: wait for the rest of the batch, then ask again. */
const HEARD_RETRY_MS = 1500
/** At most this often. */
const HEARD_RETRY_GAP_MS = 10_000
/** Tiles asked for again in one go, at most. */
const RETRY_MAX_TILES = 24

type TileEvent = { sourceId?: string; tile?: { tileID?: { canonical?: Tile } }; error?: unknown }
type TileManagerLike = { getRenderableIds(): string[]; getTileByID(id: string): { tileID?: { canonical?: Tile } } | undefined }

/** The streets tiles MapLibre is drawing right now, or null where it can't say. */
export function drawnTiles(map: unknown): Tile[] | null {
  const tm = (map as { style?: { tileManagers?: Record<string, TileManagerLike> } }).style?.tileManagers?.[BASEMAP]
  if (!tm || typeof tm.getRenderableIds !== 'function' || typeof tm.getTileByID !== 'function') return null
  try {
    return tm.getRenderableIds().flatMap((id) => {
      const c = tm.getTileByID(id)?.tileID?.canonical
      return c ? [{ z: c.z, x: c.x, y: c.y }] : []
    })
  } catch {
    return null
  }
}

/** The URL template a source's tiles come from (MapLibre keeps it on the source). */
function tileTemplate(map: StatusMap, source: string): string | null {
  const tiles = (map.getSource(source) as { tiles?: unknown } | undefined)?.tiles
  return Array.isArray(tiles) && typeof tiles[0] === 'string' ? tiles[0] : null
}
const tileUrl = (template: string, t: Tile) =>
  template.replace('{z}', String(t.z)).replace('{x}', String(t.x)).replace('{y}', String(t.y))

const at = (e: TileEvent): Tile | undefined => e.tile?.tileID?.canonical
const tileKey = (t: Tile) => `${t.z}/${t.x}/${t.y}`

export function useBasemapStatus(): BasemapStatus {
  const watchRef = useRef(new BasemapWatch())
  const [cover, setCover] = useState<MapCover>('loading')
  const [look, setLook] = useState<{ center: [number, number]; zoom: number }>({ center: [-123.37, 48.43], zoom: 6 })
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false)
  const [down, setDown] = useState(false)
  const [why, setWhy] = useState<NetFailure | null>(null)
  const [retrying, setRetrying] = useState(false)
  const retryRef = useRef<() => void>(() => {})

  const attach = useCallback((map: StatusMap) => {
    const watch = (watchRef.current = new BasemapWatch())
    const failedTerrain = new Map<string, Tile>()
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const later = (fn: () => void, ms: number) => {
      const t = setTimeout(() => {
        timers.delete(t)
        fn()
      }, ms)
      timers.add(t)
      return t
    }

    const viewNow = () => {
      const b = map.getBounds()
      const c = map.getCenter()
      return viewTiles({ west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth(), center: [c.lng, c.lat] }, map.getZoom())
    }
    const settled = () => {
      try {
        return map.isSourceLoaded(BASEMAP)
      } catch {
        return false
      }
    }
    const coverNow = () => watch.cover(viewNow(), drawnTiles(map))
    /** Where the map is looking, when it has really moved (the note's nearest area and distance go by it). */
    const lookNow = () => {
      const c = map.getCenter()
      const next = { center: [c.lng, c.lat] as [number, number], zoom: map.getZoom() }
      setLook((prev) => (movedEnough(prev, next) ? next : prev))
    }
    /** After tiles answered: "no map" once every one in view has. */
    const settle = () => {
      const now = coverNow()
      lookNow()
      if (now === 'drawn') setCover('drawn')
      else if (watch.isDown() || settled()) setCover(now)
      setDown(watch.isDown())
      setWhy(watch.why())
    }
    /** After a move: what was said was about another view. */
    const settleMoved = () => {
      const now = coverNow()
      lookNow()
      setCover(now === 'drawn' || watch.isDown() || settled() ? now : 'loading')
    }
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const settleSoon = () => {
      clearTimeout(settleTimer)
      timers.delete(settleTimer!)
      settleTimer = later(settle, 150)
    }
    let retryShown: ReturnType<typeof setTimeout> | undefined
    const tryDone = () => {
      clearTimeout(retryShown)
      setRetrying(false)
    }

    /**
     * Ask again for what failed: the streets map from the start if it never
     * started, else only tiles that failed, each fetched first, away from the
     * map (src/lib/tile-prefetch.ts). MapLibre hides what it draws in a
     * failed tile's place (a coarser tile) while it waits for it again, so
     * only a tile that came is handed to it, from memory: a retry that fails
     * takes nothing off the screen. One batch at a time.
     */
    let asking: Promise<void> | null = null
    const askAgain = (): Promise<void> => {
      if (asking) return asking
      const streets = watch.isDown() ? [] : inView(watch.failedTiles())
      if (watch.isDown()) {
        const source = map.getSource(BASEMAP) as { setUrl?: (url: string) => unknown } | undefined
        source?.setUrl?.(TILEJSON_URL)
      }
      const terrain = inView([...failedTerrain.values()], 1, 12)
      asking = Promise.all([fetchFirst(BASEMAP, streets), fetchFirst(TERRAIN, terrain)])
        .then(() => {})
        .finally(() => (asking = null))
      return asking
    }
    /** Fetch these tiles first; hand the map the ones that came. */
    const fetchFirst = async (source: string, tiles: Tile[]) => {
      const template = tileTemplate(map, source)
      if (!template || !tiles.length) return
      const came = await Promise.all(tiles.slice(0, RETRY_MAX_TILES).map(async (t) => ((await prefetchTile(tileUrl(template, t))) ? t : null)))
      if (detached) return
      refresh(source, came.filter((t): t is Tile => t !== null))
    }
    /** Those of these tiles under the view (MapLibre would skip the rest anyway). */
    const inView = (tiles: Tile[], zoomOffset = 0, maxZoom?: number) => {
      const b = map.getBounds()
      const c = map.getCenter()
      const view = viewTiles(
        { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth(), center: [c.lng, c.lat] },
        map.getZoom() + zoomOffset,
        maxZoom,
      )
      return tiles.filter((t) => tileInView(t, view))
    }
    const refresh = (source: string, tiles: Tile[]) => {
      if (!tiles.length) return
      try {
        map.refreshTiles(source, tiles)
      } catch {
        // Not there (yet): nothing to ask for.
      }
    }
    let detached = false
    retryRef.current = () => {
      setRetrying(true)
      clearTimeout(retryShown)
      retryShown = later(() => setRetrying(false), RETRY_SHOWN_MS)
      // Done when the batch is: nothing came, or what came is on its way to the map.
      void askAgain().then(() => !watch.isDown() && !detached && tryDone())
    }

    // A tile came from a server whose other tiles had failed: it answers
    // again, so ask for those once the batch has come in. (Not for a tile
    // from a saved area: that says nothing about the server.)
    let lastHeardRetry = -Infinity
    const heardAgain = (source: string, pending: () => boolean) => {
      if (!pending() || !heardFromLately(SERVER[source], HEARD_RETRY_MS)) return
      const now = performance.now()
      if (now - lastHeardRetry < HEARD_RETRY_GAP_MS) return
      lastHeardRetry = now
      later(() => void askAgain(), HEARD_RETRY_MS)
    }

    const onError = (e: TileEvent) => {
      const source = e.sourceId
      const failure = netFailure(e.error)
      const tile = at(e)
      if (source === BASEMAP) {
        if (tile) watch.tileFailed(tile.z, tile.x, tile.y, failure)
        else watch.sourceFailed(failure ?? 'offline')
        tryDone()
        settleSoon()
      } else if (source === TERRAIN && tile) {
        failedTerrain.set(tileKey(tile), tile)
      }
      // MapLibre draws again (and so fires 'load' and 'idle') only when
      // something changed on screen, which a failed tile doesn't.
      if (source) map.triggerRepaint()
    }
    const onData = (e: TileEvent) => {
      const tile = at(e)
      if (!tile) return
      if (e.sourceId === BASEMAP) {
        const hadFailures = watch.failedTiles().length > 0
        watch.tileLoaded(tile.z, tile.x, tile.y)
        tryDone()
        settleSoon()
        if (hadFailures) heardAgain(BASEMAP, () => watch.failedTiles().length > 0)
      } else if (e.sourceId === TERRAIN) {
        failedTerrain.delete(tileKey(tile))
        heardAgain(TERRAIN, () => failedTerrain.size > 0)
      }
    }
    const onIdle = () => settle()
    const onOnline = () => {
      setOnline(true)
      void askAgain()
    }
    const onOffline = () => setOnline(false)

    map.on('error', onError)
    map.on('sourcedata', onData)
    map.on('idle', onIdle)
    map.on('moveend', settleMoved)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      map.off('error', onError)
      map.off('sourcedata', onData)
      map.off('idle', onIdle)
      map.off('moveend', settleMoved)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      detached = true
      clearTimeout(retryShown)
      for (const t of timers) clearTimeout(t)
      retryRef.current = () => {}
    }
  }, [])

  const retry = useCallback(() => {
    if (!retrying) retryRef.current()
  }, [retrying])

  return { attach, cover, look, online, why: online ? why : 'offline', down, retry, retrying }
}

/**
 * True once `wanted` has held for `ms` with `place` unchanged, and while it
 * still holds: the "not saved" line waits for the map to stay on a place,
 * then stays until it no longer applies.
 */
export function useShownAfter(wanted: boolean, place: unknown, ms: number): boolean {
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (!wanted) {
      setShown(false)
      return
    }
    if (shown) return
    const timer = setTimeout(() => setShown(true), ms)
    return () => clearTimeout(timer)
  }, [wanted, shown, place, ms])
  return wanted && shown
}
