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
  /** To tell whether satellite is showing (only then are its tiles asked for again). */
  getLayoutProperty?(layer: string, name: string): unknown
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
const SATELLITE = 'satellite'
/** Each source's tiles, as MapLibre asks for them: zooms above the map's, and the last zoom there is. */
const TILE_ZOOMS: Record<string, [number, number]> = { [BASEMAP]: [0, 14], [TERRAIN]: [1, 12], [SATELLITE]: [1, 19] }
/** A try counts as under way at most this long. */
const RETRY_SHOWN_MS = 12_000
/** After a tile arrives from a server whose other tiles failed: wait for the rest of the batch, then ask again. */
const HEARD_RETRY_MS = 1500
/** At most this often. */
const HEARD_RETRY_GAP_MS = 10_000
/** Tiles asked for again in one go, at most, per source. */
const RETRY_MAX_TILES = 12
/** Of those, fetched at the same time: one bar carries only a few at once. */
const RETRY_AT_ONCE = 4
/** Rounds of asking again on their own, while each brings some tiles but not all. */
const RETRY_ROUNDS = 5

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

const hostOf = (url: string) => {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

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
    // Terrain and satellite tiles that failed (streets ones are the watcher's).
    const failedBy: Record<string, Map<string, Tile>> = { [TERRAIN]: new Map(), [SATELLITE]: new Map() }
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
     * started, else only tiles that failed and are in view, each fetched first,
     * away from the map (src/lib/tile-prefetch.ts). MapLibre hides what it
     * draws in a failed tile's place (a coarser tile) while it waits for it
     * again, so only a tile that came is handed to it, from memory: a retry
     * that fails takes nothing off the screen. One batch at a time, a few
     * tiles at once (one bar carries only so much), dropped when the map moves
     * (MapLibre asks for the new view itself). If a batch brings some tiles
     * but not all, another follows 10 s later, a few rounds at most.
     */
    let asking: Promise<boolean> | null = null
    let batch: AbortController | null = null
    let rounds = 0
    const failedIn = (source: string): Tile[] => {
      const all = source === BASEMAP ? watch.failedTiles() : [...failedBy[source].values()]
      const [offset, maxZoom] = TILE_ZOOMS[source]
      return inView(all, offset, maxZoom)
    }
    const askAgain = (): Promise<boolean> => {
      if (asking) return asking
      if (watch.isDown()) {
        const source = map.getSource(BASEMAP) as { setUrl?: (url: string) => unknown } | undefined
        source?.setUrl?.(TILEJSON_URL)
      }
      const controller = (batch = new AbortController())
      const sources = [watch.isDown() ? null : BASEMAP, TERRAIN, satelliteShowing() ? SATELLITE : null].filter((x): x is string => !!x)
      asking = Promise.all(sources.map((source) => fetchFirst(source, failedIn(source), controller.signal)))
        .then((results) => {
          const came = results.reduce((n, r) => n + r.came, 0)
          const left = results.reduce((n, r) => n + r.left, 0)
          // Some came, some not: the server answers, but slowly. Again in a while.
          if (came > 0 && left > 0 && rounds < RETRY_ROUNDS && !controller.signal.aborted) {
            rounds++
            later(() => void askAgain(), HEARD_RETRY_GAP_MS)
          }
          return came > 0
        })
        .finally(() => {
          asking = null
          if (batch === controller) batch = null
        })
      return asking
    }
    const satelliteShowing = () => {
      try {
        return map.getLayoutProperty?.(SATELLITE, 'visibility') === 'visible'
      } catch {
        return false
      }
    }
    /** Fetch these tiles first, a few at a time; hand the map each one that came, as it comes. */
    const fetchFirst = async (source: string, tiles: Tile[], signal: AbortSignal) => {
      const template = tileTemplate(map, source)
      if (!template || !tiles.length) return { came: 0, left: 0 }
      const todo = tiles.slice(0, RETRY_MAX_TILES)
      let came = 0
      let next = 0
      const worker = async () => {
        while (next < todo.length && !signal.aborted) {
          const t = todo[next++]
          if ((await prefetchTile(tileUrl(template, t), undefined, signal)) && !detached && !signal.aborted) {
            came++
            refresh(source, [t])
          }
        }
      }
      await Promise.all(Array.from({ length: RETRY_AT_ONCE }, worker))
      return { came, left: todo.length - came }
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
      rounds = 0
      // Done when the batch is: nothing came, or what came is on its way to the map.
      void askAgain().then(() => !watch.isDown() && !detached && tryDone())
    }
    // The map moves: what was being asked for is another view's.
    const onMoveStart = () => batch?.abort()

    // A tile came from a server whose other tiles had failed: it answers
    // again, so ask for those once the batch has come in. (Not for a tile
    // from a saved area or the website's cache: that says nothing about the server.)
    let lastHeardRetry = -Infinity
    const heardAgain = (source: string, pending: () => boolean) => {
      const template = tileTemplate(map, source)
      const host = template ? hostOf(template) : ''
      if (!pending() || !host || !heardFromLately(host, HEARD_RETRY_MS)) return
      const now = performance.now()
      if (now - lastHeardRetry < HEARD_RETRY_GAP_MS) return
      lastHeardRetry = now
      rounds = 0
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
      } else if ((source === TERRAIN || source === SATELLITE) && tile) {
        failedBy[source].set(tileKey(tile), tile)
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
      } else if (e.sourceId === TERRAIN || e.sourceId === SATELLITE) {
        const failed = failedBy[e.sourceId]
        failed.delete(tileKey(tile))
        heardAgain(e.sourceId, () => failed.size > 0)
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
    map.on('movestart', onMoveStart)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      map.off('error', onError)
      map.off('sourcedata', onData)
      map.off('idle', onIdle)
      map.off('moveend', settleMoved)
      map.off('movestart', onMoveStart)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      detached = true
      batch?.abort()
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
