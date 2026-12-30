import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { heardFromLately, lastResumed, netFailure, type NetFailure } from '../lib/net'
import { BasemapWatch, movedEnough, tileAt, tileInView, viewTiles, type MapCover, type StillOpening, type Tile } from '../lib/no-map'
import { savedReads, TILEJSON_URL } from '../lib/packs/protocol'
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
 * - "No map" is said only once every streets tile in view has answered, as
 *   MapLibre holds them (one it has let go of and asks for again hasn't,
 *   whatever happened to it before); moving to a view whose tiles are still
 *   on their way takes it back until they have; a drawn map takes it back at
 *   once. The view's own tiles: not the coarser ones MapLibre asks for at
 *   each move to draw in place of those that failed (Locate following moves
 *   the map at every fix, and each of those waits out its own limit).
 *   MapLibre takes up a new view's tiles when it next draws, a frame after a
 *   move without animation has ended, so after every move it is asked again
 *   once it has drawn. Where MapLibre's list can't be read, its own word
 *   that every tile it holds has answered (which, after any tile fails, it
 *   gives until it next asks for a tile).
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
  /**
   * A read of the streets map from the saved areas on the phone has been
   * under way 10 s or more with the app in front: the saved map is still
   * opening ('map'), or the list of saved areas is still being read
   * ('list'). It is never failed for taking long
   * (src/lib/packs/protocol.ts, SavedReads): it is drawn when it comes, and
   * this goes once the map has looked at what it brought.
   */
  opening: StillOpening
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
/** Times one tile is asked for again on its own (Try again and signal back always ask). */
const RETRY_ROUNDS = 5
/**
 * A tile still on its way after this long doesn't hold the note back. Tiles
 * from the network fail at the app's own limit (8 s without an answer), but
 * a read from a saved area waits on the phone's storage with none, and one
 * that never ends would otherwise keep "No map" from ever being said.
 */
const STUCK_MS = 20_000
/** A saved-area read under way this long, with the app in front, has the map say the saved map is still opening. */
const OPENING_NOTE_MS = 10_000
/**
 * Once the reads have ended, "still opening" stays until the map has looked
 * at what they brought (the next look after a streets tile answers, or after
 * a move), or this long at most.
 */
const OPENING_HOLD_MS = 2_000
/** The page is put away (hidden), though it may still be running. */
const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

type TileEvent = { sourceId?: string; sourceDataType?: string; tile?: { tileID?: { canonical?: Tile } }; error?: unknown }
/** A tile as MapLibre holds it: its state, the server's tile (`canonical`), and the zoom it is drawn for (`overscaledZ`). */
type HeldTile = { state?: string; tileID?: { canonical?: Tile; overscaledZ?: number } }
type TileManagerLike = { getRenderableIds?(): string[]; getIds?(): string[]; getTileByID?(id: string): HeldTile | undefined }

/**
 * The tiles MapLibre holds for a source (`getIds`, in any state) or is
 * drawing (`getRenderableIds`), or null where it can't say: no such list,
 * or reading it throws (looking it up on the map included).
 */
function tilesOf(map: unknown, source: string, list: 'getIds' | 'getRenderableIds'): HeldTile[] | null {
  try {
    const tm = (map as { style?: { tileManagers?: Record<string, TileManagerLike> } }).style?.tileManagers?.[source]
    if (!tm || typeof tm[list] !== 'function' || typeof tm.getTileByID !== 'function') return null
    const ids = list === 'getIds' ? tm.getIds!() : tm.getRenderableIds!()
    return ids.flatMap((id) => {
      const t = tm.getTileByID!(id)
      return t ? [t] : []
    })
  } catch {
    return null
  }
}

const canonicalOf = (t: HeldTile): Tile | null => {
  const c = t.tileID?.canonical
  return c ? { z: c.z, x: c.x, y: c.y } : null
}

/**
 * The streets tiles MapLibre is drawing right now, or null where it can't
 * say; each with whether it has loaded: 'loaded' now, or one `loaded` heard
 * load before (MapLibre's own tile objects). MapLibre also draws a tile it is
 * loading again ('expired', 'reloading'), which may be a failed one with
 * nothing in it.
 */
export function drawnTiles(map: unknown, loaded?: WeakSet<object>): (Tile & { hasLoaded: boolean })[] | null {
  return (
    tilesOf(map, BASEMAP, 'getRenderableIds')?.flatMap((t) => {
      const c = canonicalOf(t)
      return c ? [{ ...c, hasLoaded: t.state === 'loaded' || !!loaded?.has(t) }] : []
    }) ?? null
  )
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

/**
 * Every tile MapLibre holds for a source, in any state (it holds only what
 * the view needs), by the server's tile (`z/x/y`, which several of its tiles
 * can share): failed when any of them is. Null where it can't say.
 */
function heldTiles(map: unknown, source: string): Map<string, { tile: Tile; failed: boolean }> | null {
  const tiles = tilesOf(map, source, 'getIds')
  if (!tiles) return null
  const held = new Map<string, { tile: Tile; failed: boolean }>()
  for (const t of tiles) {
    const c = canonicalOf(t)
    if (!c) continue
    const k = tileKey(c)
    held.set(k, { tile: c, failed: !!held.get(k)?.failed || t.state === 'errored' })
  }
  return held
}

/** One of the view's own streets tiles, as MapLibre holds it. */
export interface OwnTile {
  tile: Tile
  /** MapLibre's id for it without the wrap: the zoom it is drawn for, then the server's tile. */
  key: string
  /** Still on its way ('loading'). */
  waiting: boolean
  /**
   * When it was first seen on its way, as `firstSeen` was told (the newest
   * copy's): each tile MapLibre asks for afresh is a new object, so one let go
   * of and asked for again starts afresh, whatever was heard in between.
   */
  since?: number
  /** No map from it: failed, or in a state that holds no data and isn't on its way (one MapLibre may add or rename later included). */
  failed: boolean
}

/** States in which a tile holds data MapLibre can draw (being loaded again included). */
const HOLDS_DATA = new Set(['loaded', 'reloading', 'expired'])

/** The tile drawn one zoom less in a tile's place, as MapLibre's `OverscaledTileID.scaledTo` (past the server's last zoom, the same server tile). */
function parentOf(oz: number, t: Tile): [number, Tile] {
  return oz > t.z ? [oz - 1, t] : [t.z - 1, { z: t.z - 1, x: t.x >> 1, y: t.y >> 1 }]
}

/**
 * The view's own streets tiles, as MapLibre holds them: each tile it holds
 * that isn't drawn in place of another it holds (not an ancestor of one: the
 * coarser tile drawn while a tile is on its way or has failed). They can be at
 * several zooms: in 3D (terrain, or tilted past 60°) MapLibre picks a zoom for
 * each tile by its distance, and zoomed out it keeps the finer tiles already
 * drawn until the new ones come. Only 'loading' is on its way, so a state
 * MapLibre may add or rename later can't keep "No map" from being said. Null
 * where it can't say.
 */
function ownTiles(map: unknown, firstSeen?: WeakMap<object, number>, now = 0): OwnTile[] | null {
  const tiles = tilesOf(map, BASEMAP, 'getIds')
  if (!tiles) return null
  const own = new Map<string, OwnTile>()
  const drawnInPlace = new Set<string>()
  for (const t of tiles) {
    const c = canonicalOf(t)
    if (!c) continue
    const oz = t.tileID?.overscaledZ ?? c.z
    const key = `${oz}/${tileKey(c)}`
    const was = own.get(key)
    const waiting = t.state === 'loading'
    // MapLibre's tile objects: a tile is 'loading' only until its first answer.
    if (waiting && firstSeen && !firstSeen.has(t)) firstSeen.set(t, now)
    const seen = waiting ? firstSeen?.get(t) : undefined
    const since = seen === undefined ? was?.since : Math.max(seen, was?.since ?? seen)
    own.set(key, {
      tile: c,
      key,
      waiting: !!was?.waiting || waiting,
      since,
      failed: !!was?.failed || (!waiting && !HOLDS_DATA.has(t.state ?? '')),
    })
    for (let [z, p] = parentOf(oz, c); z >= 0 && p.z >= 0; [z, p] = parentOf(z, p)) {
      const k = `${z}/${tileKey(p)}`
      if (drawnInPlace.has(k)) break
      drawnInPlace.add(k)
    }
  }
  return [...own.values()].filter((t) => !drawnInPlace.has(t.key))
}

/** The own tile under a point, if MapLibre holds one (own tiles don't overlap). */
function ownTileAt(own: OwnTile[], lng: number, lat: number): OwnTile | undefined {
  return own.find((t) => {
    const [x, y] = tileAt(lng, lat, t.tile.z)
    return x === t.tile.x && y === t.tile.y
  })
}

/** The failed tiles MapLibre holds for a source (it holds only what the view needs), or null where it can't say. */
export function heldFailedTiles(map: unknown, source: string): Tile[] | null {
  const held = heldTiles(map, source)
  return held ? [...held.values()].filter((h) => h.failed).map((h) => h.tile) : null
}

const at = (e: TileEvent): Tile | undefined => e.tile?.tileID?.canonical
const tileKey = (t: Tile) => `${t.z}/${t.x}/${t.y}`

/**
 * Is the base map drawn in the view, kept outside React's state so that a
 * change reaches the screen in the map's own frame. MapLibre's events come
 * from outside React, which shows a state change made there only in a later
 * task: on a busy phone the note could stay over a map that had moved on. A
 * store read with useSyncExternalStore is shown before the frame is painted.
 */
class CoverStore {
  private value: MapCover = 'loading'
  private listeners = new Set<() => void>()
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  get = () => this.value
  set = (next: MapCover) => {
    if (next === this.value) return
    this.value = next
    for (const listener of [...this.listeners]) listener()
  }
}

export function useBasemapStatus(): BasemapStatus {
  const watchRef = useRef(new BasemapWatch())
  const coverStore = useRef<CoverStore | null>(null)
  coverStore.current ??= new CoverStore()
  const { subscribe, get: getCover, set: setCover } = coverStore.current
  const cover = useSyncExternalStore(subscribe, getCover)
  const [look, setLook] = useState<{ center: [number, number]; zoom: number }>({ center: [-123.37, 48.43], zoom: 6 })
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine !== false)
  const [down, setDown] = useState(false)
  const [why, setWhy] = useState<NetFailure | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [opening, setOpening] = useState<StillOpening>(null)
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
    /** "Still opening" as said now, and the hold before it goes (see lookAtReads). */
    let shownOpening: StillOpening = null
    let openingEnds: ReturnType<typeof setTimeout> | undefined
    /**
     * Since a saved-area read last started or ended: has a streets tile
     * answered (or the map gone idle), and has the map looked at the view
     * again after that (or after a move)?
     */
    let tileSinceReads = false
    let lookedSinceReads = false
    const sayOpening = (next: StillOpening) => {
      clearTimeout(openingEnds)
      timers.delete(openingEnds!)
      openingEnds = undefined
      shownOpening = next
      setOpening(next)
    }
    /** The map has looked at the view again: a note whose reads have ended goes now. */
    const openingLooked = () => {
      lookedSinceReads = true
      if (openingEnds !== undefined) sayOpening(null)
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
    /** Where the map is looking, when it has really moved (the note's nearest area and distance go by it). */
    const lookNow = () => {
      const c = map.getCenter()
      const next = { center: [c.lng, c.lat] as [number, number], zoom: map.getZoom() }
      setLook((prev) => (movedEnough(prev, next) ? next : prev))
    }
    /**
     * Has MapLibre drawn since the map last moved (or its style or the
     * streets map's description changed)? It takes up the tiles of a new
     * view as it draws, so between `moveend` and its next frame its list is
     * still of the view before (a move without animation, such as Locate
     * following, closing Go to, or any move with Reduce Motion, ends a whole
     * frame before it).
     */
    let drawnSinceMove = true
    /** When each of MapLibre's streets tiles was first seen on its way (a tile asked for afresh is a new one). */
    const firstSeen = new WeakMap<object, number>()
    /** Streets tiles heard to load (the `sourcedata` event carries MapLibre's tile). */
    const loaded = new WeakSet<object>()
    let stuckTimer: ReturnType<typeof setTimeout> | undefined
    /**
     * Has every own tile (see ownTiles) had its answer, as MapLibre holds
     * them: loaded (or holding data it can draw), or failed? One it has let
     * go of and is asking for again hasn't, whatever happened to it before.
     * One on its way for 20 s or more (STUCK_MS) no longer holds the note
     * back.
     *
     * Once MapLibre has drawn the view (`current`), it holds only what that
     * view needs: every own tile counts, at whatever zoom. Before that, right
     * after a move, its list is still of the view before: false if one of its
     * own tiles in view is on its way, else 'later' (decide once it has
     * drawn; until then the screen still shows the view before). 'none': it
     * has drawn and holds no streets tiles (streets hidden, or the map not
     * started). Null where its list can't be read.
     */
    const viewAnswered = (view: ReturnType<typeof viewNow>, own: OwnTile[] | null, current: boolean): boolean | 'later' | 'none' | null => {
      if (!own) return null
      const now = performance.now()
      const counted = current ? own : own.filter((t) => tileInView(t.tile, view))
      const onTheirWay = counted
        .filter((t) => t.waiting)
        .map((t) => t.since ?? now)
        .filter((since) => now - since < STUCK_MS)
      // Look again once the first of them has waited too long: nothing else may happen meanwhile.
      clearTimeout(stuckTimer)
      timers.delete(stuckTimer!)
      if (onTheirWay.length) {
        stuckTimer = later(settle, Math.min(...onTheirWay) + STUCK_MS - now)
        return false
      }
      if (!current) return 'later'
      return own.length ? true : 'none'
    }
    /**
     * Has every streets tile in view answered? MapLibre's list of what it
     * holds decides; only where that can't be read (or holds no streets
     * tiles), its own word that every tile it holds has answered
     * (`isSourceLoaded`, which after any tile fails says so until it next
     * asks for a tile, others still on their way or not). `drawing`: MapLibre
     * has just drawn the view a move ended on, and where its list can't be
     * read, its own word was already taken at the move: left as it was.
     */
    const answered = (view: ReturnType<typeof viewNow>, own: OwnTile[] | null, drawing = false): boolean | 'later' => {
      if (watch.isDown()) return true
      const ok = viewAnswered(view, own, drawnSinceMove)
      if (ok === 'none') return settled()
      if (ok !== null) return ok
      return drawing ? 'later' : settled()
    }
    /** The view's own tiles, noting when each on its way was first seen so. */
    const ownNow = () => ownTiles(map, firstSeen, performance.now())
    /** Is the base map drawn in the view: what is drawn, and the own tiles that failed, at any zoom. */
    const coverOf = (view: ReturnType<typeof viewNow>, own: OwnTile[] | null) =>
      watch.cover(view, drawnTiles(map, loaded), own && own.filter((t) => t.failed).map((t) => t.tile))
    /** After tiles answered: "no map" once every one in view has. */
    const settle = () => {
      const view = viewNow()
      const own = ownNow()
      const now = coverOf(view, own)
      lookNow()
      if (now === 'drawn') setCover('drawn')
      else if (answered(view, own) === true) setCover(now)
      setDown(watch.isDown())
      setWhy(watch.why())
      if (tileSinceReads) openingLooked()
    }
    /** After a move, and again once MapLibre has drawn where it ended: what was said was about another view. */
    const settleMoved = (drawing = false) => {
      settleMovedCover(drawing)
      openingLooked()
    }
    const settleMovedCover = (drawing: boolean) => {
      const view = viewNow()
      const own = ownNow()
      const now = coverOf(view, own)
      lookNow()
      if (now === 'drawn') return setCover('drawn')
      // "No map" stays through a move while the ground at the view's centre is
      // a tile that failed: Locate following moves the map at every fix, and a
      // tile asked for at the edges (new ground, or in 3D far ground at
      // another zoom) doesn't make "no map here" untrue.
      const c = map.getCenter()
      if (getCover() === 'blank' && now === 'blank' && own && ownTileAt(own, c.lng, c.lat)?.failed) return
      const ok = answered(view, own, drawing)
      if (ok !== 'later') setCover(ok ? now : 'loading')
    }
    /** MapLibre has drawn: look again. */
    const onRender = () => {
      map.off('render', onRender)
      drawnSinceMove = true
      settleMoved(true)
    }
    /** MapLibre will take up other tiles as it next draws: look again then. */
    const lookAgainOnceDrawn = () => {
      if (drawnSinceMove) map.on('render', onRender)
      drawnSinceMove = false
    }
    const onMoveEnd = () => {
      lookAgainOnceDrawn()
      settleMoved()
    }
    /** The style changed (streets shown again after satellite, say): it asks for the tiles it now needs as it draws. */
    const onStyleData = () => lookAgainOnceDrawn()
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    const settleSoon = () => {
      clearTimeout(settleTimer)
      timers.delete(settleTimer!)
      settleTimer = later(settle, 150)
    }
    let retryShown: ReturnType<typeof setTimeout> | undefined
    const showTrying = () => {
      setRetrying(true)
      clearTimeout(retryShown)
      retryShown = later(() => setRetrying(false), RETRY_SHOWN_MS)
    }
    const tryDone = () => {
      // A round asked for while another ran is still to come: still trying.
      if (manualAfter) return
      clearTimeout(retryShown)
      setRetrying(false)
    }

    /**
     * Ask again for what failed: the streets map from the start if it never
     * started, else the failed tiles MapLibre holds in view, each fetched first,
     * away from the map (src/lib/tile-prefetch.ts). MapLibre hides what it
     * draws in a failed tile's place (a coarser tile) while it waits for it
     * again, so only a tile that came is handed to it, from memory: a retry
     * that fails takes nothing off the screen. MapLibre never asks again for
     * a failed tile it still holds, however the map moves, so moving doesn't
     * stop a retry: each tile is checked just before it is fetched, and one
     * MapLibre has let go of is skipped.
     *
     * One batch at a time, 12 tiles per source at most, 4 at once (one bar
     * carries only so much), the least tried first, then the finest (the
     * view's own before the coarser ones MapLibre also holds). On their own
     * (a tile arriving from a server, a round that brought some) each tile is
     * tried 5 times at most, counted until it loads or MapLibre lets it go
     * (a tile being loaded again keeps its count); Try
     * again and signal back always ask and use none of those. A batch that
     * brings some but not all is followed by another 10 s later, while tiles
     * have tries left. Try again (or signal back) while a batch runs gets a
     * round of its own when that one ends, for the view as it is then.
     */
    let asking: Promise<boolean> | null = null
    let batch: AbortController | null = null
    let followUp = false
    /** A round asked for while another ran, to run when it ends. */
    let manualAfter: Promise<boolean> | null = null
    let tappedMeanwhile = false
    /** Tries on the app's own per tile, `${source}/${z}/${x}/${y}`, until it loads or MapLibre lets it go. */
    const tries = new Map<string, number>()
    const triesOf = (source: string, t: Tile) => tries.get(`${source}/${tileKey(t)}`) ?? 0
    /** The failed tiles to ask for, for a source: those MapLibre holds (it holds only what the view needs). */
    const failedIn = (source: string): Tile[] => {
      const all = heldTiles(map, source)
      const held = all ? [...all.values()].filter((h) => h.failed).map((h) => h.tile) : null
      const [offset, maxZoom] = TILE_ZOOMS[source]
      let failed: Tile[]
      if (held) {
        // What MapLibre no longer holds is out of the view: forget it.
        if (source !== BASEMAP) {
          const keep = new Set(held.map(tileKey))
          for (const k of [...failedBy[source].keys()]) if (!keep.has(k)) failedBy[source].delete(k)
        }
        failed = held
      } else {
        // MapLibre can't say: the failed tiles at the zoom it asks for now, in view.
        const recorded = source === BASEMAP ? watch.failedTiles() : [...failedBy[source].values()]
        const view = viewNowAt(offset, maxZoom)
        failed = recorded.filter((t) => t.z === view.z && tileInView(t, view))
      }
      // A tile's count goes when it loads (onData), or once MapLibre holds it
      // no more in any state (it left the view), so one back in view later gets
      // a fresh five. A tile being loaded again (refreshTiles makes a failed
      // one 'expired' at once) keeps its count, or a tile that comes but can't
      // be drawn would be asked for without end.
      const prefix = `${source}/`
      const view = all ? null : viewNowAt(offset, maxZoom)
      for (const k of [...tries.keys()]) {
        if (!k.startsWith(prefix)) continue
        const key = k.slice(prefix.length)
        const [z, x, y] = key.split('/').map(Number)
        if (all ? !all.has(key) : !tileInView({ z, x, y }, view!)) tries.delete(k)
      }
      return failed
    }
    const askAgain = (manual = false): Promise<boolean> => {
      if (asking) {
        if (!manual) return asking
        // Asked for while a round runs: one of its own when that one ends, for the view as it is then.
        manualAfter ??= asking.then(() => {
          manualAfter = null
          if (detached) return false
          if (tappedMeanwhile) showTrying()
          tappedMeanwhile = false
          return askAgain(true)
        })
        return manualAfter
      }
      if (watch.isDown()) {
        const source = map.getSource(BASEMAP) as { setUrl?: (url: string) => unknown } | undefined
        source?.setUrl?.(TILEJSON_URL)
      }
      const controller = (batch = new AbortController())
      const sources = [watch.isDown() ? null : BASEMAP, TERRAIN, satelliteShowing() ? SATELLITE : null].filter((x): x is string => !!x)
      asking = Promise.all(sources.map((source) => fetchFirst(source, manual, controller.signal)))
        .then((results) => {
          const came = results.reduce((n, r) => n + r.came, 0)
          const left = results.reduce((n, r) => n + r.left, 0)
          // Some came, some not: the server answers, but slowly. Again in a while.
          if (came > 0 && left > 0 && !followUp && !detached) {
            followUp = true
            later(() => {
              followUp = false
              void askAgain()
            }, HEARD_RETRY_GAP_MS)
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
    /** The failed tiles a batch may ask for: on its own, only those with tries left; the least tried, then the finest, first. */
    const toAsk = (source: string, manual: boolean) =>
      failedIn(source)
        .filter((t) => manual || triesOf(source, t) < RETRY_ROUNDS)
        .sort((a, b) => triesOf(source, a) - triesOf(source, b) || b.z - a.z)
    /** Fetch failed tiles first, a few at a time; hand the map each one that came, as it comes. */
    const fetchFirst = async (source: string, manual: boolean, signal: AbortSignal) => {
      const template = tileTemplate(map, source)
      const all = template ? toAsk(source, manual) : []
      if (!template || !all.length) return { came: 0, left: 0 }
      const todo = all.slice(0, RETRY_MAX_TILES)
      let came = 0
      let next = 0
      const worker = async () => {
        while (next < todo.length && !signal.aborted && !detached) {
          const t = todo[next++]
          // Still one MapLibre holds as failed (the map may have moved on)?
          if (!failedIn(source).some((f) => f.z === t.z && f.x === t.x && f.y === t.y)) continue
          // Only the app's own tries count towards its five.
          if (!manual) tries.set(`${source}/${tileKey(t)}`, triesOf(source, t) + 1)
          if ((await prefetchTile(tileUrl(template, t), undefined, signal)) && !detached && !signal.aborted) {
            came++
            refresh(source, [t])
          }
        }
      }
      await Promise.all(Array.from({ length: RETRY_AT_ONCE }, worker))
      // Left: every failed tile still with tries, the ones past the first 12 included.
      return { came, left: toAsk(source, false).length }
    }
    /** The view's tiles at a source's zoom. */
    const viewNowAt = (zoomOffset = 0, maxZoom?: number) => {
      const b = map.getBounds()
      const c = map.getCenter()
      return viewTiles(
        { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth(), center: [c.lng, c.lat] },
        map.getZoom() + zoomOffset,
        maxZoom,
      )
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
      showTrying()
      if (asking) tappedMeanwhile = true
      // Done when the round is (the one asked for, after any running): nothing came, or what came is on its way to the map.
      void askAgain(true).then(() => !watch.isDown() && !detached && tryDone())
    }

    // A tile came from a server whose other tiles had failed: it answers
    // again, so ask for those once the batch has come in. (Not for a tile
    // from a saved area or the website's cache: that says nothing about the
    // server.) A tile a retry brought doesn't start more than its batch does.
    let lastHeardRetry = -Infinity
    const heardAgain = (source: string, pending: () => boolean) => {
      const template = tileTemplate(map, source)
      const host = template ? hostOf(template) : ''
      if (!pending() || !host || !heardFromLately(host, HEARD_RETRY_MS) || asking || followUp) return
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
        tileSinceReads = true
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
      // The streets map's description came after it failed to start: it has
      // started, and asks for the view's tiles as it next draws.
      if (e.sourceId === BASEMAP && e.sourceDataType === 'metadata' && watch.isDown()) {
        watch.sourceStarted()
        setDown(false)
        tryDone()
        lookAgainOnceDrawn()
        settleMoved()
        return
      }
      // MapLibre's own tile object: it has data, now and when it is later loaded again.
      if (e.sourceId === BASEMAP && e.tile && typeof e.tile === 'object') loaded.add(e.tile)
      const tile = at(e)
      if (!tile) return
      tries.delete(`${e.sourceId}/${tileKey(tile)}`)
      if (e.sourceId === BASEMAP) {
        tileSinceReads = true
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
    const onIdle = () => {
      // Every tile has answered and the map is drawn.
      tileSinceReads = true
      settle()
    }
    const onOnline = () => {
      setOnline(true)
      // Signal back: everything failed is worth asking for again.
      void askAgain(true)
    }
    const onOffline = () => setOnline(false)

    map.on('error', onError)
    map.on('sourcedata', onData)
    map.on('idle', onIdle)
    // Saved-area reads: "still opening" once one has been under way 10 s with
    // the app in front. Time put away doesn't count towards it: never put up
    // while the page is hidden (it can keep running then), and coming back to
    // the front starts the 10 s again; once up, it stays while a read lasts.
    // Looked at afresh each time, so a read that has ended counts as ended,
    // however late a timer runs; and a task after the reads change, once
    // what changed with them (the list of saved areas read, the read then
    // ended with nothing) has all happened.
    let openingTimer: ReturnType<typeof setTimeout> | undefined
    const lookAtReads = () => {
      clearTimeout(openingTimer)
      timers.delete(openingTimer!)
      const oldest = savedReads.oldest()
      if (oldest !== null) {
        const from = shownOpening ? oldest : Math.max(oldest, lastResumed())
        const left = from + OPENING_NOTE_MS - performance.now()
        if (left > 0) openingTimer = later(lookAtReads, left)
        else if (shownOpening || !hidden()) return sayOpening(savedReads.listing() ? 'list' : 'map')
        // Put away: looked at again on coming back.
        else return
      }
      // No read under way long enough: the note goes once the map has looked
      // at what the reads brought (else "No map saved here" can show for the
      // moment before the tile they brought is drawn).
      if (!shownOpening || openingEnds !== undefined) return
      if (lookedSinceReads) sayOpening(null)
      else openingEnds = later(() => sayOpening(null), OPENING_HOLD_MS)
    }
    let lookSoon: ReturnType<typeof setTimeout> | undefined
    const onReads = () => {
      tileSinceReads = lookedSinceReads = false
      lookSoon ??= later(() => {
        lookSoon = undefined
        lookAtReads()
      }, 0)
    }
    const onVisibility = () => lookAtReads()
    const stopHearingReads = savedReads.subscribe(onReads)
    lookAtReads()

    map.on('moveend', onMoveEnd)
    map.on('styledata', onStyleData)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      map.off('error', onError)
      map.off('sourcedata', onData)
      map.off('idle', onIdle)
      map.off('moveend', onMoveEnd)
      stopHearingReads()
      map.off('styledata', onStyleData)
      map.off('render', onRender)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
      document.removeEventListener('visibilitychange', onVisibility)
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

  return { attach, cover, look, online, why: online ? why : 'offline', down, retry, retrying, opening }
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
