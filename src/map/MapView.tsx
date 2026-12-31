import { useCallback, useEffect, useRef, useState } from 'react'
import maplibregl, { Map as MlMap, Popup, type LngLatBoundsLike } from 'maplibre-gl'
import type { FeatureCollection, Position } from 'geojson'
import type { MapLayer } from '../hooks/useMapsLibrary'
import { bearingDeg, boundsOf, boundsOfPositions } from '../lib/geo'
import { pathLengthMeters, ringAreaSqMeters } from '../lib/measure'
import {
  formatArea,
  formatBearing,
  formatDistance,
  getUnitSettings,
  setUnitSettings,
} from '../lib/units'
import { useUnitSettings } from '../hooks/useUnitSettings'
import { UnitScaleControl } from './scale'
import { CompassControl } from './compass-control'
import { LIVE_FIRES_CREDIT, STATUS_COLORS, STATUS_FALLBACK_COLOR, type LiveFires } from '../lib/livefires'
import {
  DEFAULT_FILL_OPACITY,
  DEFAULT_LINE_WIDTH,
  featuresToGeoJSON,
  type UserFeature,
} from '../lib/features'
import { PIN_LABEL_OFFSET, serveSymbolImages } from './symbol-images'
import { fenceShapes } from '../lib/fences'
import { liveLineParts, liveSettledEnd } from '../lib/track'
import { buildGrid, gridSystemFor } from '../lib/grid'
import { COORD_FORMATS, FORMAT_LABELS, formatCoord } from '../lib/coords'
import { BASEMAP_LAYER_IDS, MAP_STYLE, TILEJSON_URL } from './basemap'
import { nativeCapacitor } from '../lib/storage/capacitor'
import { EMBEDDED } from '../lib/embedded'
import { satelliteSignal, setSatelliteKind } from '../lib/satellite-signal'
import {
  checkSentinelFile,
  initialSatelliteKind,
  SATELLITE_PMTILES_URL,
  satelliteSource,
  type SatelliteKind,
} from './satellite-source'
import { registerSatelliteProtocol } from './satellite-protocol'
import { fillInMapWorkers } from '../lib/old-safari'
import { pickTap, tapKind } from './tap-target'
import { nearTap, ownShapeOf } from './tap-near'
import { firePopupNode, liveFirePopupContent } from './fire-popup'
import type { HeatSet } from '../lib/heat/format'
import { addHeatLayers, setHeatData, updateHeatSquares } from './heat-layers'
import { contourMapDeps, stopContours, syncContours } from './contour-layers'
import { registerPackProtocol } from '../lib/packs/protocol'
import { mapTransformRequest, registerNetProtocol } from '../lib/outside-tiles'
import { netFailure } from '../lib/net'
import { packRegistry } from '../lib/packs/registry'
import { mapNotice, unsavedHint, type SavedArea } from '../lib/no-map'
import { keepMapPlace, readMapPlace } from '../lib/map-view'
import { useBasemapStatus, useShownAfter, type StatusMap } from '../hooks/useBasemapStatus'
import { NoMapCard, UnsavedHint } from '../components/MapNotice'
import { packDownloads, type SmallSources } from '../lib/packs/manager'
import { renamedMessage } from '../lib/packs/my-area'
import OfflineMapsSheet from '../components/OfflineMapsSheet'
import CoordSheet from '../components/CoordSheet'
import LocationHelp from '../components/LocationHelp'
import MapButtons from '../components/MapButtons'
import HiddenPlaceNote from '../components/HiddenPlaceNote'
import { Crosshair, SearchIcon } from '../components/icons'
import { useBackLayer } from '../hooks/useBackLayer'
import { searchPlaces } from '../lib/place-search'
import { fixFromPosition, noteFix, retryPosition } from '../lib/position'
import { locationPermission } from '../lib/location-help'
import { LOCATION_HELP_LAYER, locateCanTurnOn, showBounds, stopFollowing, watchLocate, type LocateState } from './locate'
import { GoToView } from './go-to-view'
import { keepMapFilled } from './map-size'
import { crosshairGround, keepCrosshairOnGround, TOO_CLOSE_READOUT, TOO_CLOSE_SAID, watchCrosshair } from './ground-under-crosshair'
import { HIDDEN_PLACE_SAID } from './hidden-place'
import { formatMB } from '../lib/packs/format'

/** Where a small area comes from when there's no hosted pack for it. */
const SMALL_SOURCES: SmallSources = {
  tileJsonUrl: TILEJSON_URL,
  terrainUrl: (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`,
}

/** What contour lines need of MapLibre and the page (src/map/contour-layers.ts). */
const CONTOUR_DEPS = contourMapDeps(maplibregl)

/** Running inside the crew app (packs on the phone's file system)? */
const hasNativeFiles = () => !!nativeCapacitor()

interface MapViewProps {
  /** Imported maps from the Maps library (GeoPDFs), oldest first. */
  mapLayers: MapLayer[]
  /** Map or feature id the map should fly to, or explicit bounds (a
   * layer's extent). Changes trigger a fit. Opening a map fits it at once
   * (`instant`) and as close as its detail allows (`maxZoom`). */
  focusRequest: {
    id: string
    nonce: number
    bounds?: LngLatBoundsLike | null
    maxZoom?: number
    instant?: boolean
    /** A fit the app makes by itself (a map reopened at launch): Locate goes on as it was. */
    keepFollowing?: boolean
  } | null
  measureMode: boolean
  onExitMeasure: () => void
  /** Save the current measurement sketch as a persistent line/area. */
  onSaveMeasure: (kind: 'line' | 'area', points: Position[]) => void
  /** Live BCWS fire data to display, or null when the layer is off. */
  liveFires: LiveFires | null
  /** Show/hide the BCWS perimeter polygons (points stay visible). */
  showLivePerimeters: boolean
  /** The fires' edge on an earlier day (YYYY-MM-DD), drawn dashed over today's, or null. */
  earlierEdge?: { day: string; data: FeatureCollection } | null
  /** Heat detections to draw, or null when the layer is off (src/map/heat-layers.ts). */
  heat?: HeatSet | null
  /** The clock heat detections are aged by. */
  heatNow?: number
  /** A heat detection was tapped: its place in the set. */
  onOpenHeat?: (index: number) => void
  userFeatures: UserFeature[]
  /** Ids of layers not drawn (hidden themselves or under a hidden parent). */
  hiddenLayerIds: Set<string>
  /** UTM grid overlay on/off. */
  showGrid: boolean
  /** Contour lines on/off (src/map/contour-layers.ts). */
  showContours?: boolean
  /** Live GPS track being recorded (empty when not recording). The recorder
   * adds to it in place, so `trackVersion` says when to look again. */
  trackPoints: readonly { position: Position }[]
  /** Where the live track starts a new segment (indexes into trackPoints:
   * after a pause or a break in the fixes): a gap is left there, not a
   * straight line. */
  trackBreaks?: readonly number[]
  /** Changes whenever the live track does. */
  trackVersion?: number
  /** Guidance line from current position to nav target, or null. */
  navLine: [Position, Position] | null
  /** When true, the next map tap drops a pin. */
  pinMode: boolean
  onDropPin: (position: Position) => void
  /** A feature was tapped: one of My Data's, or a built-in layer's pin (its id starts `ref:`). */
  onEditFeature: (id: string) => void
  onNotify: (message: string, isError?: boolean) => void
  /** Hands out the map instance once it exists (null after it's removed). */
  onMapReady?: (map: MlMap | null) => void
  /** The basemap to draw: streets whenever satellite has no signal, and
   * 'none' while a custom map is open on its own (a plain background around it). */
  basemap: Basemap
  /** Bump to open "Go to a position" (from the Go to sheet). */
  openSearchNonce: number
  /** Bump to open the Offline maps sheet (from More, or My Maps → Base map). */
  openOfflineNonce?: number
  /** Bump to turn location on, or show how if it is refused; never turns it off (from the Mark sheet). */
  locateNonce?: number
  /** The Locate button's state, as it changes. */
  onLocateState?: (state: LocateState) => void
  /** How many points the drawing being measured has, as it changes. */
  onMeasurePoints?: (count: number) => void
  onLayers: () => void
  onCancelPin: () => void
  /** Start navigating to a position typed in "Go to a position". */
  onNavigateTo: (name: string, position: Position) => void
  /** Something is open over the map (framing an area to send, the Mark sheet): hold the map's own notes. */
  quiet?: boolean
  /** The track banner is over the top of the map: keep the map's notes to one line. */
  bannerUp?: boolean
  /** A route is being planned: a tap adds a route point, and only heat is looked for beside the finger (tap-target.ts). */
  planningRoute?: boolean
  /** The view isn't saved and its note can't show (no room for it on the map): say it smaller (the mark on More). */
  onUnsavedMark: (on: boolean) => void
}

export default function MapView({
  mapLayers,
  focusRequest,
  measureMode,
  onExitMeasure,
  onSaveMeasure,
  liveFires,
  showLivePerimeters,
  earlierEdge = null,
  heat = null,
  heatNow = 0,
  onOpenHeat,
  userFeatures,
  hiddenLayerIds,
  showGrid,
  showContours = false,
  trackPoints,
  trackBreaks,
  trackVersion,
  navLine,
  pinMode,
  onDropPin,
  onEditFeature,
  onNotify,
  onMapReady,
  basemap,
  openSearchNonce,
  openOfflineNonce = 0,
  locateNonce = 0,
  onLocateState,
  onMeasurePoints,
  onLayers,
  onCancelPin,
  onNavigateTo,
  quiet = false,
  bannerUp = false,
  planningRoute = false,
  onUnsavedMark,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<MlMap | null>(null)
  const loadedRef = useRef(false)
  const mapLayersRef = useRef<MapLayer[]>(mapLayers)
  mapLayersRef.current = mapLayers
  const measureModeRef = useRef(measureMode)
  measureModeRef.current = measureMode
  const [measurePoints, setMeasurePoints] = useState<Position[]>([])
  const liveFiresRef = useRef<LiveFires | null>(liveFires)
  liveFiresRef.current = liveFires
  const earlierEdgeRef = useRef(earlierEdge)
  earlierEdgeRef.current = earlierEdge
  const liveTrackRef = useRef<LiveTrackDraw>({ points: trackPoints, breaks: trackBreaks ?? [], settled: null })
  liveTrackRef.current.points = trackPoints
  liveTrackRef.current.breaks = trackBreaks ?? []
  const showLivePerimetersRef = useRef(showLivePerimeters)
  showLivePerimetersRef.current = showLivePerimeters
  const heatRef = useRef<HeatSet | null>(heat)
  heatRef.current = heat
  const heatNowRef = useRef(heatNow)
  heatNowRef.current = heatNow
  const onOpenHeatRef = useRef(onOpenHeat)
  onOpenHeatRef.current = onOpenHeat
  const scaleRef = useRef<UnitScaleControl | null>(null)
  // Unit settings (More → Profile and settings); readouts re-render on change.
  const units = useUnitSettings()
  const coordFmt = units.coords

  // Keep the scale bar in the chosen units.
  useEffect(() => {
    scaleRef.current?.setUnit(units.distance)
  }, [units.distance])
  const userFeaturesRef = useRef<UserFeature[]>(userFeatures)
  userFeaturesRef.current = userFeatures
  const hiddenLayerIdsRef = useRef(hiddenLayerIds)
  hiddenLayerIdsRef.current = hiddenLayerIds
  const showGridRef = useRef(showGrid)
  showGridRef.current = showGrid
  const showContoursRef = useRef(showContours)
  showContoursRef.current = showContours
  const basemapRef = useRef(basemap)
  basemapRef.current = basemap
  const pinModeRef = useRef(pinMode)
  pinModeRef.current = pinMode
  const planningRouteRef = useRef(planningRoute)
  planningRouteRef.current = planningRoute
  const onDropPinRef = useRef(onDropPin)
  onDropPinRef.current = onDropPin
  const onEditFeatureRef = useRef(onEditFeature)
  onEditFeatureRef.current = onEditFeature
  const onMapReadyRef = useRef(onMapReady)
  onMapReadyRef.current = onMapReady
  const onNotifyRef = useRef(onNotify)
  onNotifyRef.current = onNotify
  // The buttons on the map (MapButtons): the compass, the scale bar and the
  // map credits are MapLibre controls, put in the places it leaves for them.
  const [readyMap, setReadyMap] = useState<MlMap | null>(null)
  const compassSlotRef = useRef<HTMLDivElement>(null)
  const footSlotRef = useRef<HTMLDivElement>(null)
  const geolocateRef = useRef<maplibregl.GeolocateControl | null>(null)
  const [locate, setLocate] = useState<LocateState>('off')
  const [locationHelp, setLocationHelp] = useState(false)
  // Offline maps (fire packs): the sheet. (Its progress shows on the tool bar: hooks/useDownloadStatus.ts.)
  const [offlineOpen, setOfflineOpen] = useState(false)

  // "No map saved here" and the quiet "not saved" line (src/lib/no-map.ts):
  // what the base map's tiles did, and what that means for the view.
  const basemapStatus = useBasemapStatus()
  const attachStatusRef = useRef(basemapStatus.attach)
  const [savedAreas, setSavedAreas] = useState<SavedArea[]>([])
  const [hintClosed, setHintClosed] = useState(false)
  // The map's credits opened in full (their "i"), which grow up from the map's foot.
  const [creditsOpen, setCreditsOpen] = useState(false)

  // The saved areas on this phone, for "Go to the nearest saved area".
  useEffect(() => {
    const read = () => setSavedAreas(savedAreasOf(packRegistry.packs))
    const unsubscribe = packRegistry.subscribe(read)
    void packRegistry.load().then(read)
    return () => {
      unsubscribe()
    }
  }, [])

  // Which satellite imagery the map uses: our Sentinel-2 file when it's
  // configured and there, else Esri online (src/map/satellite-source.ts).
  const satelliteKindRef = useRef<SatelliteKind>(initialSatelliteKind())
  // The imagery source failed to load without signal: load it again when
  // signal is back (MapLibre doesn't retry a failed source on its own).
  const satelliteReloadRef = useRef(false)

  // Basemap (streets ↔ satellite) — chosen in the layers sheet.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    if (basemap === 'satellite' && satelliteReloadRef.current) {
      satelliteReloadRef.current = false
      replaceSatelliteSource(map, satelliteKindRef.current)
    }
    showBasemap(map, basemap)
  }, [basemap])

  // Go to → "Find by coordinates or name" opens the coordinate sheet.
  useEffect(() => {
    if (openSearchNonce > 0) setSearchOpen(true)
  }, [openSearchNonce])

  // The map opens where this person last had it (lib/map-view.ts); the very first time, on Victoria.
  const [startPlace] = useState(readMapPlace)

  // Coordinate readout, and "Go to a position" behind it. The format is the
  // Coordinates unit setting (DDM default — the BCWS field standard).
  const [center, setCenter] = useState<Position>(startPlace.center)
  /** In 3D, the camera too close to the ground to read a position under the crosshair (ground-under-crosshair.ts). */
  const [tooClose, setTooClose] = useState(false)
  /** The last place Go to sent the map to: in 3D, a note says when nearer ground hides it (HiddenPlaceNote). */
  const [wentTo, setWentTo] = useState<Position | null>(null)
  /** It is hidden, and its note has no room on the map: a dot on the coordinate bar, and Go to's sheet says it. */
  const [wentToWaits, setWentToWaits] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)

  const cycleFormat = () => {
    const next = COORD_FORMATS[(COORD_FORMATS.indexOf(coordFmt) + 1) % COORD_FORMATS.length]
    setUnitSettings({ coords: next })
  }

  const search = useCallback(
    (text: string) => searchPlaces(text, userFeaturesRef.current, hiddenLayerIdsRef.current, liveFiresRef.current),
    [],
  )

  /** The ring on the last position gone to. */
  const markedRef = useRef<Position | null>(null)
  /** What Go to's sheet does to the map and to Locate: the view to go back to, following (go-to-view.ts). */
  const [goToView] = useState(() => new GoToView())

  const setMark = (position: Position | null) => {
    const source = mapRef.current?.getSource('coord-marker') as maplibregl.GeoJSONSource | undefined
    source?.setData(
      position
        ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: position } }
        : EMPTY_FC,
    )
  }

  /** Show a position in the part of the map below the sheet. */
  const previewPosition = (position: Position, sheetBottom: number) => {
    const map = mapRef.current
    if (!map) return
    setMark(position)
    goToView.preview(map, position, sheetBottom)
  }

  /** `ring`: mark it (a pin or a route's end marks itself). */
  const goTo = (position: Position, ring = true) => {
    markedRef.current = ring ? position : null
    setMark(markedRef.current)
    setWentTo(position)
    setSearchOpen(false)
    const map = mapRef.current
    if (map) goToView.goTo(map, position)
  }

  const closeSearch = () => {
    setSearchOpen(false)
    setMark(markedRef.current)
    const map = mapRef.current
    if (map) goToView.close(map)
  }

  const onLocate = () => {
    const map = mapRef.current
    if (map) goToView.tapLocate(map)
  }

  // The tool bar's Mark needs to know whether location is on, and can turn it on.
  const onLocateStateRef = useRef(onLocateState)
  onLocateStateRef.current = onLocateState
  useEffect(() => {
    onLocateStateRef.current?.(locate)
  }, [locate])
  // Turn location on, or show how. Never off: the Locate button's own tap
  // is a switch, and this must not be (Mark's "Turn on location").
  const locateRef = useRef(locate)
  locateRef.current = locate
  useEffect(() => {
    if (locateNonce > 0 && locateCanTurnOn(locateRef.current)) geolocateRef.current?.trigger()
  }, [locateNonce])

  // Android's back button closes these, not the page.
  useBackLayer(searchOpen, closeSearch)
  useBackLayer(offlineOpen, () => setOfflineOpen(false))
  useBackLayer(locationHelp, () => setLocationHelp(false), LOCATION_HELP_LAYER)

  // Location already refused: the button says so before it's tapped.
  useEffect(() => {
    let live = true
    // Through the one helper, so no answer (or a query that throws) can stop the page: found out on the first tap.
    void locationPermission().then((state) => live && state === 'denied' && setLocate('blocked'))
    return () => {
      live = false
    }
  }, [])

  useEffect(() => {
    if (openOfflineNonce > 0) setOfflineOpen(true)
  }, [openOfflineNonce])

  // Downloads carry on after the sheet closes: say when one finishes, and
  // pick up any the app was in the middle of when it last closed.
  useEffect(() => {
    packDownloads.setNotifier(
      (m, replaced) =>
        onNotifyRef.current(
          `Offline map ready: ${m.name} (${formatMB(m.bytes)})` +
            (replaced === 'removed' ? '. The map it updates is removed.' : replaced === 'kept' ? '. The map it updates stays too: the new one can’t hold all of it.' : ''),
        ),
      (name, message) => onNotifyRef.current(`${name}: ${message}`, true),
    )
    void packDownloads.resumeInterrupted(SMALL_SOURCES)
    // Old "My area" packs renamed as the list was first read: say so once.
    void packRegistry.load().then(() => {
      const said = renamedMessage(packRegistry.renamed)
      if (said) onNotifyRef.current(said)
    })
  }, [])

  useEffect(() => {
    if (!containerRef.current) return
    // Offline packs first, then the network (src/lib/packs/protocol.ts).
    fillInMapWorkers(maplibregl, (m) => onNotifyRef.current(m, true))
    registerPackProtocol(maplibregl)
    // Every other outside tile, within the app's time limit (src/lib/outside-tiles.ts).
    registerNetProtocol(maplibregl)
    // Our Sentinel-2 satellite file, when configured (src/map/satellite-source.ts).
    if (SATELLITE_PMTILES_URL) registerSatelliteProtocol()
    const map = new MlMap({
      container: containerRef.current,
      style: MAP_STYLE,
      transformRequest: mapTransformRequest,
      // Where it was. An import, a ?kml= link or a map reopened at launch moves it from there.
      center: startPlace.center,
      zoom: startPlace.zoom,
      maxPitch: 70,
      attributionControl: false,
    })
    mapRef.current = map
    // The canvas fills the map's box from the first moment (map-size.ts): the crosshair is its middle.
    const stopFilling = keepMapFilled(map)
    onMapReadyRef.current?.(map)
    // Dev console access (harmless in prod, handy for debugging in the field too)
    ;(window as unknown as Record<string, unknown>).__map = map
    map.on('error', (e) => {
      const sourceId = (e as { sourceId?: string }).sourceId
      // Why it failed, when it was the network (src/lib/net.ts).
      const failure = netFailure(e.error)
      if (sourceId === 'satellite') {
        // A satellite tile that didn't load: several in a row mean no
        // signal, and the map shows streets instead of blank tiles.
        if ('tile' in e && e.tile) satelliteSignal.tileFailed(failure)
        else void satelliteSourceFailed()
        return
      }
      console.error('[map error]', e.error?.message ?? e)
    })
    // The Sentinel-2 file couldn't be opened. Not uploaded yet (the server
    // answers with an error): use Esri online. No answer: no signal.
    const satelliteSourceFailed = async () => {
      const status = satelliteKindRef.current === 'sentinel' ? await checkSentinelFile() : 'unreachable'
      if (!loadedRef.current) await new Promise((resolve) => map.once('load', resolve))
      if (mapRef.current !== map) return
      if (status === 'missing') {
        satelliteKindRef.current = 'esri'
        setSatelliteKind('esri')
        replaceSatelliteSource(map, 'esri')
        showBasemap(map, basemapRef.current)
      } else {
        satelliteReloadRef.current = true
        satelliteSignal.sourceFailed()
      }
    }
    map.on('sourcedata', (e) => {
      if (e.sourceId === 'satellite' && e.tile) satelliteSignal.tileLoaded()
    })
    // What the base map's tiles do, for "No map saved here"; it also asks the
    // map to draw again after a tile fails (hooks/useBasemapStatus.ts).
    const detachStatus = attachStatusRef.current(map as unknown as StatusMap)

    // Pin symbols are drawn the first time a pin on the map needs one.
    serveSymbolImages(map)

    // Location: MapLibre's control does the work, our Locate button drives it,
    // and after the tap the map follows without changing its zoom (locate.ts).
    const geolocate = new maplibregl.GeolocateControl({
      positionOptions: { enableHighAccuracy: true, timeout: 20_000 },
      trackUserLocation: true,
    })
    geolocateRef.current = geolocate
    // The blue dot's positions are the freshest there are while only Locate is on (lib/position.ts).
    /** A position has come in this visit: a wait run out after it is "no position now", not "yet". */
    let hadFix = false
    geolocate.on('geolocate', (e) => {
      hadFix = true
      noteFix(fixFromPosition(e as unknown as GeolocationPosition))
    })
    let saidNoFix = false
    watchLocate(
      geolocate,
      map,
      (state) => {
        setLocate(state)
        if (state === 'waiting') saidNoFix = false
        if (state === 'following') retryPosition()
      },
      (code) => {
        if (code === 1) setLocationHelp(true)
        else if (!saidNoFix) {
          saidNoFix = true
          onNotifyRef.current(
            `No GPS position ${hadFix ? 'now' : 'yet'}. Still looking: step into the open, away from trees and walls.`,
            true,
          )
        }
      },
    )
    // Our compass replaces MapLibre's: north-up ↔ course-up, heading cone (compass-control.ts).
    const compass = new CompassControl(geolocate, (m, e) => onNotifyRef.current(m, e))
    compassSlotRef.current?.append(compass.onAdd(map))
    const scale = new UnitScaleControl(getUnitSettings().distance)
    scaleRef.current = scale
    const credits = new maplibregl.AttributionControl({ compact: true })
    const creditsBox = credits.onAdd(map)
    footSlotRef.current?.append(scale.onAdd(map), creditsBox)
    // Credits are shown in full at first, then fold into their "i".
    const foldCredits = setTimeout(() => creditsBox.classList.remove('maplibregl-compact-show'), 6000)
    // Whether they are open in full, for the "No map" note to step aside (below).
    const creditsShown = () => setCreditsOpen(creditsBox.classList.contains('maplibregl-compact-show'))
    const creditsWatch = new MutationObserver(creditsShown)
    creditsWatch.observe(creditsBox, { attributes: true, attributeFilter: ['class'] })
    creditsShown()
    setReadyMap(map)

    // Center readout for the coordinate bar: throttled while moving, then
    // exact once the map stops — the last throttled update can trail the
    // final position by metres, and crews read locations off the crosshair.
    // In 3D, the ground drawn under the crosshair, again as each frame is
    // drawn at rest (ground-under-crosshair.ts).
    const stopReadout = watchCrosshair(map, (at, sight) => {
      setCenter(at)
      setTooClose(sight.tooClose)
    })
    // …and kept, so a reload opens here (once it has settled, and when the page is hidden).
    const stopKeepingPlace = keepMapPlace(map)
    // In 3D, the readout and all that is done at the crosshair are the ground drawn under it.
    const stopGround = keepCrosshairOnGround(map)

    // UTM grid follows the view.
    map.on('moveend', () => updateGrid(map, showGridRef.current))
    // So do heat detections' squares, made only for what is in view.
    map.on('moveend', () => {
      if (heatRef.current) updateHeatSquares(map, heatRef.current, heatNowRef.current)
    })

    // Our layers go on as soon as the style is read, not at 'load': that
    // waits for every outside tile in view to answer, and on one weak bar
    // pins, tracks and live fires stayed off the map until they did.
    map.on('style.load', () => {
      loadedRef.current = true
      syncMapLayers(map, mapLayersRef.current)
      addGridLayers(map)
      addLiveFireLayers(map)
      addEarlierEdgeLayers(map)
      setEarlierEdge(map, earlierEdgeRef.current)
      addHeatLayers(map)
      syncContours(map, { on: showContoursRef.current, unit: getUnitSettings().altitude, basemap: basemapRef.current }, CONTOUR_DEPS)
      addUserFeatureLayers(map)
      addFenceLayers(map)
      addTrackLayers(map)
      drawLiveTrack(map, liveTrackRef.current)
      addNavLayers(map)
      addCoordMarkerLayer(map)
      addMeasureLayers(map)
      setLiveFireData(map, liveFiresRef.current)
      setHeatData(map, heatRef.current, heatNowRef.current)
      if (!showLivePerimetersRef.current || !liveFiresRef.current) {
        map.setLayoutProperty('live-perim-fill', 'visibility', 'none')
        map.setLayoutProperty('live-perim-line', 'visibility', 'none')
      }
      if (basemapRef.current !== 'streets') showBasemap(map, basemapRef.current)
      setUserFeatureData(map, userFeaturesRef.current, hiddenLayerIdsRef.current)
      ;(map.getSource('fences') as maplibregl.GeoJSONSource | undefined)?.setData(
        fenceShapes(
          userFeaturesRef.current.filter((f) => !hiddenLayerIdsRef.current.has(f.layerId)),
        ),
      )
      updateGrid(map, showGridRef.current)
    })

    // Tap priority: measuring > dropping a pin > opening what's under the tap.
    // Which of the things under it, or a finger's width from it, opens is
    // tap-target.ts's call: right under the finger, the person's own pin, a
    // built-in pin or crew mark, a fire's point, heat, their lines and areas,
    // a crew track, a live fire; beside it, heat, then (on the flat map) a
    // pin, then the nearest line (theirs or a crew-mate's track), looked for
    // by tap-near.ts.
    map.on('click', (e) => {
      if (measureModeRef.current) {
        setMeasurePoints((prev) => [...prev, [e.lngLat.lng, e.lngLat.lat]])
        return
      }
      if (pinModeRef.current) {
        onDropPinRef.current([e.lngLat.lng, e.lngLat.lat])
        return
      }
      // The person's lines and areas beside the finger are measured to their own shapes, not the map's tile pieces (tap-near.ts).
      const shapeOf = ownShapeOf(userFeaturesRef.current)
      const rendered = pickTap(map.queryRenderedFeatures(e.point), () => nearTap(map, e.point, { heatOnly: planningRouteRef.current, shapeOf }))
      if (!rendered) return
      const kind = tapKind(rendered.layer.id)
      if (kind === 'feature') {
        onEditFeatureRef.current(String(rendered.properties?.id))
        return
      }
      if (kind === 'heat') {
        const index = Number(rendered.properties?.i)
        if (Number.isInteger(index)) onOpenHeatRef.current?.(index)
        return
      }
      // Set as text, never as markup: src/map/fire-popup.ts.
      new Popup({ closeButton: true }).setLngLat(e.lngLat).setDOMContent(firePopupNode(liveFirePopupContent(rendered.properties ?? {}))).addTo(map)
    })

    return () => {
      loadedRef.current = false
      stopContours(map)
      detachStatus()
      onMapReadyRef.current?.(null)
      setReadyMap(null)
      clearTimeout(foldCredits)
      creditsWatch.disconnect()
      for (const control of [credits, scale, compass, geolocate]) control.onRemove()
      geolocateRef.current = null
      stopKeepingPlace()
      stopReadout()
      stopGround()
      stopFilling()
      map.remove()
      mapRef.current = null
      scaleRef.current = null
    }
  }, [])

  // Imported maps: add, remove, show/hide and fade as the library changes.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    syncMapLayers(map, mapLayers)
  }, [mapLayers])

  // Fly to a map, a feature, or explicit bounds on request.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !focusRequest) return
    const feature = userFeaturesRef.current.find((f) => f.id === focusRequest.id)
    const raster = mapLayersRef.current.find((r) => r.id === focusRequest.id)
    const bounds =
      focusRequest.bounds ??
      (raster
        ? boundsOfPositions(raster.corners)
        : feature
          ? boundsOf(featuresToGeoJSON([feature]))
          : null)
    if (bounds) {
      showBounds(
        map,
        bounds,
        {
          padding: focusRequest.instant ? 24 : 60,
          maxZoom: focusRequest.maxZoom ?? 14,
          duration: focusRequest.instant ? 0 : 800,
        },
        !focusRequest.keepFollowing,
      )
    }
  }, [focusRequest])

  // Measure mode: crosshair cursor, no double-click zoom, clear points on exit.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (measureMode) {
      map.getCanvas().style.cursor = 'crosshair'
      map.doubleClickZoom.disable()
    } else {
      map.getCanvas().style.cursor = ''
      map.doubleClickZoom.enable()
      setMeasurePoints([])
    }
  }, [measureMode])

  // The tool bar's Measure asks before it would throw a drawing away.
  const onMeasurePointsRef = useRef(onMeasurePoints)
  onMeasurePointsRef.current = onMeasurePoints
  useEffect(() => {
    onMeasurePointsRef.current?.(measurePoints.length)
  }, [measurePoints.length])

  // Push measurement geometry to the map.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    const source = map.getSource('measure') as maplibregl.GeoJSONSource | undefined
    source?.setData(measureFeatures(measurePoints))
  }, [measurePoints])

  // Push live fire data to the map.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    setLiveFireData(map, liveFires)
  }, [liveFires])

  // The edge on an earlier day, dashed, with its date along it.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    setEarlierEdge(map, earlierEdge)
  }, [earlierEdge])
  // Push heat detections to the map, aged as the clock moves.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    setHeatData(map, heat, heatNow)
  }, [heat, heatNow])

  // Toggle BCWS perimeter polygons independently of the fire points.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    // Hidden with no fires shown too, so their credit leaves the corner with them.
    const visibility = showLivePerimeters && liveFires ? 'visible' : 'none'
    for (const layerId of ['live-perim-fill', 'live-perim-line']) {
      if (map.getLayer(layerId)) map.setLayoutProperty(layerId, 'visibility', visibility)
    }
  }, [showLivePerimeters, liveFires])

  // Push user features (and their armed geofence outlines) to the map.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    setUserFeatureData(map, userFeatures, hiddenLayerIds)
    const fences = map.getSource('fences') as maplibregl.GeoJSONSource | undefined
    fences?.setData(fenceShapes(userFeatures.filter((f) => !hiddenLayerIds.has(f.layerId))))
  }, [userFeatures, hiddenLayerIds])

  // Contour lines: on the base map that is showing, in the Altitude setting's unit.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    syncContours(map, { on: showContours, unit: units.altitude, basemap }, CONTOUR_DEPS)
  }, [showContours, units.altitude, basemap])

  // Grid toggle, and UTM ↔ BC Albers grid with the coordinate setting.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    updateGrid(map, showGrid)
  }, [showGrid, coordFmt])

  // Push the in-progress GPS track to the map: the same cost at any length.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    drawLiveTrack(map, liveTrackRef.current)
  }, [trackPoints, trackBreaks, trackVersion])

  // Push the navigation guidance line to the map.
  useEffect(() => {
    const map = mapRef.current
    if (!map || !loadedRef.current) return
    const source = map.getSource('nav') as maplibregl.GeoJSONSource | undefined
    source?.setData(
      navLine
        ? {
            type: 'Feature',
            properties: {},
            geometry: { type: 'LineString', coordinates: navLine },
          }
        : EMPTY_FC,
    )
  }, [navLine])

  // Pin mode cursor.
  useEffect(() => {
    const map = mapRef.current
    if (!map) return
    if (pinMode) map.getCanvas().style.cursor = 'crosshair'
    else if (!measureModeRef.current) map.getCanvas().style.cursor = ''
  }, [pinMode])

  // What the map says about its base map: "No map saved here", or, with
  // signal, the quiet line that this view isn't saved (src/lib/no-map.ts).
  const { cover, look, online, why, down, opening } = basemapStatus
  const importedCovers = mapLayers.some((m) => m.visible && cornersHold(m.corners, look.center))
  const busy = quiet || pinMode || measureMode || offlineOpen
  const notice = busy
    ? null
    : mapNotice({ basemap, cover, center: look.center, zoom: look.zoom, importedCovers, saved: savedAreas, why, opening })
  const hintWanted =
    !busy &&
    !notice &&
    unsavedHint({ basemap, cover, center: look.center, zoom: look.zoom, importedCovers, saved: savedAreas, online: online && !down, dismissed: hintClosed })
  // It waits for the map to stay on a place a while, then stays while it applies.
  const hintShown = useShownAfter(hintWanted, look, HINT_AFTER_MS)
  // While the note waits for room, the mark on More says it instead; ✕ on the note puts both away.
  const [noteWaits, setNoteWaits] = useState(false)
  const unsavedMark = hintShown && noteWaits
  useEffect(() => onUnsavedMark(unsavedMark), [unsavedMark, onUnsavedMark])
  // Try again helps a weak signal, a server that failed, or a map that never started.
  const canRetry = down || why === 'no-answer' || why === 'server'

  const distanceM = pathLengthMeters(measurePoints)
  const areaM2 = ringAreaSqMeters(measurePoints)
  // Two points: also the bearing from the first to the second.
  const measureBearing =
    measurePoints.length === 2
      ? ` · ${formatBearing(bearingDeg(measurePoints[0], measurePoints[1]), measurePoints[0])}`
      : ''

  return (
    <>
      <div className="map-stage">
        <div ref={containerRef} className="map-view" />
        <Crosshair />
        {/* Not watched while Go to's sheet is open: its previews move the map off the place, and Close brings it back. */}
        <HiddenPlaceNote map={readyMap} place={searchOpen ? null : wentTo} ringLayer="coord-marker" onWaits={setWentToWaits} />
        {/* Everything on the map is laid out together (phone-ui.css), so
            nothing can sit on top of anything else. */}
        <div className="map-chrome">
          <div className="coord-bar">
            <button
              className="coord-main"
              onClick={() => setSearchOpen(true)}
              title="Go to a position or a name"
            >
              <SearchIcon />
              {wentToWaits && <span className="coord-mark" aria-hidden />}
              <span className="coord-text">{tooClose ? TOO_CLOSE_READOUT : formatCoord(center, coordFmt)}</span>
              {/* The dot's words, in the button's name (said with the position), not on screen. */}
              {wentToWaits && <span className="coord-mark-words">{` ${HIDDEN_PLACE_SAID}`}</span>}
            </button>
            <button
              className="coord-format"
              onClick={cycleFormat}
              aria-label={`Coordinates in ${FORMAT_LABELS[coordFmt]}. Tap for the next format`}
            >
              {FORMAT_LABELS[coordFmt]}
            </button>
          </div>
          <MapButtons
            map={readyMap}
            locate={locate}
            onLocate={onLocate}
            onLayers={onLayers}
            compassSlot={compassSlotRef}
            footSlot={footSlotRef}
            note={hintShown && <UnsavedHint onSave={() => setOfflineOpen(true)} onClose={() => setHintClosed(true)} />}
            onNoteWaits={setNoteWaits}
          />
          {/* With the track banner up on a small phone, the note leaves the map's
              buttons less room and the credits less width, so credits opened in
              full would reach up under the banner: the note steps aside until
              they fold. */}
          {notice && !(bannerUp && creditsOpen) && (
            <NoMapCard
              notice={notice}
              onShowArea={([w, s, e, n]) => {
                const map = mapRef.current
                if (!map) return
                stopFollowing(map)
                map.fitBounds([[w, s], [e, n]], { padding: 40, duration: 800 })
              }}
              onZoomIn={(z) => mapRef.current?.easeTo({ zoom: z + 0.5, duration: 600 })}
              onOffline={() => setOfflineOpen(true)}
              onRetry={canRetry ? basemapStatus.retry : undefined}
              retrying={basemapStatus.retrying}
              short={bannerUp}
            />
          )}
          {pinMode && (
            <div className="map-dock pin-chip">
              <span className="readout">Tap the map where the pin goes</span>
              <div className="dock-actions">
                <button className="btn" onClick={onCancelPin}>
                  Cancel
                </button>
                {/* Where the crosshair is now: the readout can be a frame behind (ground-under-crosshair.ts). */}
                <button
                  className="btn primary"
                  onClick={() => {
                    const at = mapRef.current ? crosshairGround(mapRef.current) : center
                    if (at) onDropPin(at)
                    else onNotify(TOO_CLOSE_SAID, true)
                  }}
                >
                  Pin at the crosshair
                </button>
              </div>
            </div>
          )}
          {measureMode && (
            <div className="map-dock measure-chip">
              <span className="readout">
                {measurePoints.length < 2
                  ? 'Tap the map to measure'
                  : `${formatDistance(distanceM)}${measureBearing}${measurePoints.length >= 3 ? ` · ${formatArea(areaM2)}` : ''}`}
              </span>
              <div className="dock-actions">
                <button
                  className="btn"
                  disabled={!measurePoints.length}
                  onClick={() => setMeasurePoints((prev) => prev.slice(0, -1))}
                >
                  Undo
                </button>
                {measurePoints.length >= 2 && (
                  <button className="btn" onClick={() => onSaveMeasure('line', measurePoints)}>
                    Save line
                  </button>
                )}
                {measurePoints.length >= 3 && (
                  <button className="btn" onClick={() => onSaveMeasure('area', measurePoints)}>
                    Save area
                  </button>
                )}
                <button className="btn" onClick={onExitMeasure}>
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
      {searchOpen && (
        <CoordSheet
          format={coordFmt}
          center={center}
          said={wentToWaits ? HIDDEN_PLACE_SAID : undefined}
          search={search}
          onPreview={previewPosition}
          onGo={(p) => goTo(p)}
          onDropPin={(p) => {
            goTo(p, false)
            onDropPin(p)
          }}
          onNavigate={(name, p) => {
            goTo(p, false)
            onNavigateTo(name, p)
          }}
          onClose={closeSearch}
        />
      )}
      {locationHelp && (
        <LocationHelp
          onRetry={() => {
            setLocationHelp(false)
            onLocate()
          }}
          onClose={() => setLocationHelp(false)}
        />
      )}
      {offlineOpen && (
        <OfflineMapsSheet
          map={mapRef.current}
          liveFires={liveFires}
          userFeatures={userFeatures}
          native={EMBEDDED || hasNativeFiles()}
          small={SMALL_SOURCES}
          onClose={() => setOfflineOpen(false)}
          onNotify={onNotify}
        />
      )}
    </>
  )
}

function measureFeatures(points: Position[]): FeatureCollection {
  const features: FeatureCollection['features'] = points.map((p) => ({
    type: 'Feature',
    properties: {},
    geometry: { type: 'Point', coordinates: p },
  }))
  if (points.length >= 2) {
    features.push({
      type: 'Feature',
      properties: {},
      geometry: { type: 'LineString', coordinates: points },
    })
  }
  if (points.length >= 3) {
    features.push({
      type: 'Feature',
      properties: {},
      geometry: { type: 'Polygon', coordinates: [[...points, points[0]]] },
    })
  }
  return { type: 'FeatureCollection', features }
}

const EMPTY_FC: FeatureCollection = { type: 'FeatureCollection', features: [] }

const STATUS_COLOR_EXPR = [
  'match',
  ['get', 'FIRE_STATUS'],
  ...Object.entries(STATUS_COLORS).flat(),
  STATUS_FALLBACK_COLOR,
] as unknown as maplibregl.ExpressionSpecification

function addLiveFireLayers(map: MlMap) {
  map.addSource('live-perimeters', { type: 'geojson', data: EMPTY_FC, attribution: LIVE_FIRES_CREDIT })
  map.addSource('live-points', { type: 'geojson', data: EMPTY_FC, attribution: LIVE_FIRES_CREDIT })

  map.addLayer({
    id: 'live-perim-fill',
    type: 'fill',
    source: 'live-perimeters',
    paint: { 'fill-color': STATUS_COLOR_EXPR, 'fill-opacity': 0.18 },
  })
  map.addLayer({
    id: 'live-perim-line',
    type: 'line',
    source: 'live-perimeters',
    paint: { 'line-color': STATUS_COLOR_EXPR, 'line-width': 1.5 },
  })
  map.addLayer({
    id: 'live-pts',
    type: 'circle',
    source: 'live-points',
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 5, 3.5, 10, 6],
      'circle-color': STATUS_COLOR_EXPR,
      'circle-stroke-width': 1.5,
      'circle-stroke-color': '#ffffff',
    },
  })
  map.addLayer({
    id: 'live-pts-label',
    type: 'symbol',
    source: 'live-points',
    minzoom: 8,
    layout: {
      'text-field': ['get', 'FIRE_NUMBER'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 11,
      'text-offset': [0, 1],
      'text-anchor': 'top',
      'text-optional': true,
    },
    paint: {
      'text-color': '#ffffff',
      'text-halo-color': '#000000',
      'text-halo-width': 1.5,
    },
  })
}

/**
 * An earlier day's fire edge: a dashed dark line on a light casing, so it
 * shows on light streets and dark satellite alike, over today's coloured
 * edge, with its date ("Dec 24") at the north and south tips of each part.
 * Map colours, like the fire status colours above, aren't part of the two
 * looks (src/theme.css).
 */
const EARLIER_CASING = '#ffffff'
const EARLIER_LINE = '#111111'

function addEarlierEdgeLayers(map: MlMap) {
  map.addSource('earlier-edge', { type: 'geojson', data: EMPTY_FC, attribution: LIVE_FIRES_CREDIT })
  const hidden = { visibility: 'none' as const }
  const edges = ['!=', ['geometry-type'], 'Point'] as maplibregl.FilterSpecification
  map.addLayer({ id: 'earlier-edge-casing', type: 'line', source: 'earlier-edge', filter: edges, layout: hidden, paint: { 'line-color': EARLIER_CASING, 'line-width': 4, 'line-opacity': 0.85 } })
  map.addLayer({
    id: 'earlier-edge-line',
    type: 'line',
    source: 'earlier-edge',
    filter: edges,
    layout: hidden,
    paint: { 'line-color': EARLIER_LINE, 'line-width': 2, 'line-dasharray': [2, 1.5] },
  })
  map.addLayer({
    id: 'earlier-edge-label',
    type: 'symbol',
    source: 'earlier-edge',
    filter: ['==', ['geometry-type'], 'Point'],
    layout: {
      ...hidden,
      'text-field': ['get', 'label'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 13,
      'text-anchor': ['get', 'anchor'],
      'text-offset': [0, 0],
      'text-padding': 0,
    },
    paint: { 'text-color': EARLIER_LINE, 'text-halo-color': EARLIER_CASING, 'text-halo-width': 2 },
  })
}

/** The edge's lines, and its date at the north and south tips of each part. */
function earlierEdgeFeatures(edge: { day: string; data: FeatureCollection }): FeatureCollection {
  const label = new Date(`${edge.day}T12:00:00Z`).toLocaleDateString('en-CA', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  const features: FeatureCollection['features'] = []
  for (const f of edge.data.features) {
    features.push(f)
    const g = f.geometry
    const polygons = g?.type === 'Polygon' ? [g.coordinates] : g?.type === 'MultiPolygon' ? g.coordinates : []
    for (const polygon of polygons) {
      const ring = polygon[0]
      if (!ring?.length) continue
      let north = ring[0]
      let south = ring[0]
      for (const p of ring) {
        if (p[1] > north[1]) north = p
        if (p[1] < south[1]) south = p
      }
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: north }, properties: { label, anchor: 'bottom' } })
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: south }, properties: { label, anchor: 'top' } })
    }
  }
  return { type: 'FeatureCollection', features }
}

function setEarlierEdge(map: MlMap, edge: { day: string; data: FeatureCollection } | null) {
  const source = map.getSource('earlier-edge') as maplibregl.GeoJSONSource | undefined
  source?.setData(edge ? earlierEdgeFeatures(edge) : EMPTY_FC)
  for (const id of ['earlier-edge-casing', 'earlier-edge-line', 'earlier-edge-label']) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', edge ? 'visible' : 'none')
  }
}

function setLiveFireData(map: MlMap, data: LiveFires | null) {
  const perims = map.getSource('live-perimeters') as maplibregl.GeoJSONSource | undefined
  const points = map.getSource('live-points') as maplibregl.GeoJSONSource | undefined
  perims?.setData(data?.perimeters ?? EMPTY_FC)
  points?.setData(data?.points ?? EMPTY_FC)
  // The map credits a source while a layer of it is shown: with live fires
  // off, hide the points so "BC Wildfire Service" isn't credited for nothing.
  // (The perimeters' visibility also follows their own switch, in MapView.)
  for (const layerId of ['live-pts', 'live-pts-label']) {
    if (map.getLayer(layerId)) map.setLayoutProperty(layerId, 'visibility', data ? 'visible' : 'none')
  }
}

function addUserFeatureLayers(map: MlMap) {
  map.addSource('user-features', { type: 'geojson', data: EMPTY_FC })
  map.addLayer({
    id: 'uf-fill',
    type: 'fill',
    source: 'user-features',
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: {
      'fill-color': ['coalesce', ['get', 'fill'], ['get', 'color']],
      'fill-opacity': ['coalesce', ['get', 'fillOpacity'], DEFAULT_FILL_OPACITY],
    },
  })
  map.addLayer({
    id: 'uf-line',
    type: 'line',
    source: 'user-features',
    filter: ['in', ['geometry-type'], ['literal', ['Polygon', 'LineString']]],
    paint: {
      'line-color': ['get', 'color'],
      'line-width': ['coalesce', ['get', 'width'], DEFAULT_LINE_WIDTH],
    },
  })
  // Plain dot for pins without a symbol…
  map.addLayer({
    id: 'uf-pts',
    type: 'circle',
    source: 'user-features',
    filter: [
      'all',
      ['==', ['geometry-type'], 'Point'],
      ['==', ['coalesce', ['get', 'symbol'], ''], ''],
    ],
    paint: {
      'circle-radius': 7,
      'circle-color': ['get', 'color'],
      'circle-stroke-width': 2,
      'circle-stroke-color': '#1a1a1a',
    },
  })
  // …its symbol for a pin that has one (the images: symbol-images.ts).
  map.addLayer({
    id: 'uf-sym',
    type: 'symbol',
    source: 'user-features',
    filter: [
      'all',
      ['==', ['geometry-type'], 'Point'],
      ['!=', ['coalesce', ['get', 'symbol'], ''], ''],
    ],
    layout: {
      'icon-image': ['concat', 'sym-', ['get', 'symbol']],
      'icon-size': 1,
      'icon-allow-overlap': true,
    },
  })
  map.addLayer({
    id: 'uf-label',
    type: 'symbol',
    source: 'user-features',
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 12,
      'text-offset': PIN_LABEL_OFFSET,
      'text-anchor': 'top',
      'text-optional': true,
    },
    paint: {
      'text-color': '#ffffff',
      'text-halo-color': '#000000',
      'text-halo-width': 1.5,
    },
  })
}

function setUserFeatureData(map: MlMap, features: UserFeature[], hiddenLayerIds: Set<string>) {
  const source = map.getSource('user-features') as maplibregl.GeoJSONSource | undefined
  source?.setData(featuresToGeoJSON(features.filter((f) => !hiddenLayerIds.has(f.layerId))))
}

/** Swap the satellite source (same place in the layer stack, same visibility). */
function replaceSatelliteSource(map: MlMap, kind: SatelliteKind) {
  const layers = map.getStyle().layers ?? []
  const beforeId = layers[layers.findIndex((l) => l.id === 'satellite') + 1]?.id
  const visibility = (map.getLayoutProperty('satellite', 'visibility') as 'visible' | 'none' | undefined) ?? 'none'
  map.removeLayer('satellite')
  map.removeSource('satellite')
  map.addSource('satellite', satelliteSource(kind))
  map.addLayer({ id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility } }, beforeId)
}

type Basemap = 'streets' | 'satellite' | 'none'

/** Plain light grey around a custom map shown on its own, as Avenza does. */
const NO_BASEMAP_COLOR = '#d6d6d1'
let streetsBackground: unknown

function showBasemap(map: MlMap, basemap: Basemap) {
  const streets = basemap === 'streets' ? 'visible' : 'none'
  for (const id of BASEMAP_LAYER_IDS) map.setLayoutProperty(id, 'visibility', streets)
  map.setLayoutProperty('satellite', 'visibility', basemap === 'satellite' ? 'visible' : 'none')
  map.setLayoutProperty('hillshade', 'visibility', basemap === 'none' ? 'none' : 'visible')
  // The style's background layer stays on as the plain ground under a custom map.
  const background = BASEMAP_LAYER_IDS[0]
  streetsBackground ??= map.getPaintProperty(background, 'background-color')
  if (basemap === 'none') {
    map.setLayoutProperty(background, 'visibility', 'visible')
    map.setPaintProperty(background, 'background-color', NO_BASEMAP_COLOR)
  } else {
    map.setPaintProperty(background, 'background-color', streetsBackground)
  }
}

/** Imported maps (GeoPDFs) render below everything else — a data underlay
 * the user's own markup and live layers sit on top of — but above the
 * basemap/terrain, so they go before the first layer this module adds after
 * the base style ('grid-lines' if present). Only visible maps are on the map
 * at all, so dozens of saved maps cost nothing until shown. */
function syncMapLayers(map: MlMap, layers: MapLayer[]) {
  const shown = layers.filter((l) => l.visible && (l.tiles || l.imageUrl))
  const wanted = new Set(shown.map((l) => `raster-${l.id}`))
  for (const layer of map.getStyle().layers ?? []) {
    if (layer.id.startsWith('raster-') && !wanted.has(layer.id)) {
      map.removeLayer(layer.id)
      map.removeSource(layer.id)
    }
  }
  // Top-most first, so each map can go straight under the one above it and
  // the stacking order (newest on top) survives hiding and showing.
  let above = map.getLayer('grid-lines') ? 'grid-lines' : undefined
  for (const l of [...shown].reverse()) {
    const id = `raster-${l.id}`
    // A map re-drawn as tiles (Sharpen) swaps its image source for a tile source.
    if (map.getSource(id) && map.getSource(id)!.type !== (l.tiles ? 'raster' : 'image')) {
      map.removeLayer(id)
      map.removeSource(id)
    }
    if (!map.getSource(id)) {
      if (l.tiles) {
        // Sharp tiles (PMTiles in the phone's storage, see tile-protocol.ts).
        map.addSource(id, {
          type: 'raster',
          tiles: [l.tiles.url],
          tileSize: 512,
          minzoom: l.tiles.minzoom,
          maxzoom: l.tiles.maxzoom,
          bounds: l.tiles.bounds,
        })
      } else {
        const coordinates = l.corners.map(([lng, lat]) => [lng, lat]) as [
          [number, number],
          [number, number],
          [number, number],
          [number, number],
        ]
        map.addSource(id, { type: 'image', url: l.imageUrl!, coordinates })
      }
      map.addLayer(
        {
          id,
          type: 'raster',
          source: id,
          paint: { 'raster-opacity': l.opacity, 'raster-fade-duration': 0 },
        },
        above,
      )
    } else if (map.getPaintProperty(id, 'raster-opacity') !== l.opacity) {
      map.setPaintProperty(id, 'raster-opacity', l.opacity)
    }
    above = id
  }
}

function addGridLayers(map: MlMap) {
  map.addSource('grid', { type: 'geojson', data: EMPTY_FC })
  map.addSource('grid-labels', { type: 'geojson', data: EMPTY_FC })
  map.addLayer({
    id: 'grid-lines',
    type: 'line',
    source: 'grid',
    paint: { 'line-color': '#374151', 'line-width': 0.8, 'line-opacity': 0.55 },
  })
  map.addLayer({
    id: 'grid-refs',
    type: 'symbol',
    source: 'grid-labels',
    layout: {
      'text-field': ['get', 'ref'],
      'text-font': ['Noto Sans Regular'],
      'text-size': 11,
      'text-allow-overlap': false,
    },
    paint: {
      'text-color': '#374151',
      'text-opacity': 0.75,
      'text-halo-color': '#ffffff',
      'text-halo-width': 1,
    },
  })
}

function updateGrid(map: MlMap, show: boolean) {
  const lines = map.getSource('grid') as maplibregl.GeoJSONSource | undefined
  const labels = map.getSource('grid-labels') as maplibregl.GeoJSONSource | undefined
  if (!lines || !labels) return
  if (!show) {
    lines.setData(EMPTY_FC)
    labels.setData(EMPTY_FC)
    return
  }
  const grid = buildGrid(map.getBounds(), map.getZoom(), gridSystemFor(getUnitSettings().coords))
  lines.setData(grid.lines)
  labels.setData(grid.labels)
}

function addFenceLayers(map: MlMap) {
  map.addSource('fences', { type: 'geojson', data: EMPTY_FC })
  map.addLayer({
    id: 'fence-line',
    type: 'line',
    source: 'fences',
    paint: {
      'line-color': '#fbbf24',
      'line-width': 2,
      'line-dasharray': [3, 2],
      'line-opacity': 0.9,
    },
  })
}

/**
 * The live track as the map last had it. It is drawn from two sources: one
 * for the settled part (everything up to a multiple of LIVE_CHUNK points,
 * lib/track.ts), sent again only when that grows or the track starts over,
 * and one for the rest, sent with every fix. So a fix never sends more than
 * LIVE_CHUNK points to the map, however long the track.
 */
interface LiveTrackDraw {
  points: readonly { position: Position }[]
  breaks: readonly number[]
  /** What the settled source holds: which track, up to which point, with which breaks. */
  settled: { points: readonly unknown[]; end: number; breaks: string } | null
}

function setLines(map: MlMap, sourceId: string, parts: Position[][]) {
  const source = map.getSource(sourceId) as maplibregl.GeoJSONSource | undefined
  source?.setData(
    parts.length ? { type: 'Feature', properties: {}, geometry: { type: 'MultiLineString', coordinates: parts } } : EMPTY_FC,
  )
}

function drawLiveTrack(map: MlMap, draw: LiveTrackDraw) {
  const { points, breaks } = draw
  const end = liveSettledEnd(points.length)
  // A lone fix joining the line before it takes back the last break (lib/track.ts):
  // that can be inside the settled part, so it is drawn again then too.
  const breakKey = `${breaks.length}:${breaks[breaks.length - 1] ?? -1}`
  if (draw.settled?.points !== points || draw.settled.end !== end || draw.settled.breaks !== breakKey) {
    draw.settled = { points, end, breaks: breakKey }
    setLines(map, 'track', liveLineParts(points, breaks, 0, end))
  }
  setLines(map, 'track-tail', liveLineParts(points, breaks, end, points.length - 1))
}

function addTrackLayers(map: MlMap) {
  map.addSource('track', { type: 'geojson', data: EMPTY_FC })
  map.addSource('track-tail', { type: 'geojson', data: EMPTY_FC })
  // Both casings under both lines, so the join between the parts doesn't show.
  for (const source of ['track', 'track-tail']) {
    map.addLayer({
      id: source === 'track' ? 'track-casing' : 'track-tail-casing',
      type: 'line',
      source,
      paint: { 'line-color': '#0c4a6e', 'line-width': 6, 'line-opacity': 0.7 },
    })
  }
  for (const source of ['track', 'track-tail']) {
    map.addLayer({
      id: source === 'track' ? 'track-line' : 'track-tail-line',
      type: 'line',
      source,
      paint: { 'line-color': '#38bdf8', 'line-width': 3 },
    })
  }
}

function addNavLayers(map: MlMap) {
  map.addSource('nav', { type: 'geojson', data: EMPTY_FC })
  map.addLayer({
    id: 'nav-line',
    type: 'line',
    source: 'nav',
    paint: {
      'line-color': '#4ade80',
      'line-width': 3,
      'line-dasharray': [1.5, 1.5],
    },
  })
}

function addCoordMarkerLayer(map: MlMap) {
  map.addSource('coord-marker', { type: 'geojson', data: EMPTY_FC })
  map.addLayer({
    id: 'coord-marker',
    type: 'circle',
    source: 'coord-marker',
    paint: {
      'circle-radius': 12,
      'circle-color': 'rgba(0,0,0,0)',
      'circle-stroke-width': 4,
      'circle-stroke-color': '#fb923c',
    },
  })
}

function addMeasureLayers(map: MlMap) {
  map.addSource('measure', {
    type: 'geojson',
    data: { type: 'FeatureCollection', features: [] },
  })
  map.addLayer({
    id: 'measure-fill',
    type: 'fill',
    source: 'measure',
    filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'fill-color': '#facc15', 'fill-opacity': 0.15 },
  })
  map.addLayer({
    id: 'measure-line',
    type: 'line',
    source: 'measure',
    filter: ['==', ['geometry-type'], 'LineString'],
    paint: { 'line-color': '#facc15', 'line-width': 2.5, 'line-dasharray': [2, 1] },
  })
  map.addLayer({
    id: 'measure-pts',
    type: 'circle',
    source: 'measure',
    filter: ['==', ['geometry-type'], 'Point'],
    paint: {
      'circle-radius': 5,
      'circle-color': '#facc15',
      'circle-stroke-width': 2,
      'circle-stroke-color': '#1a1a1a',
    },
  })
}

/** The quiet "not saved" line waits for the map to stay still this long. */
const HINT_AFTER_MS = 4000

/** The phone's saved areas, as "No map saved here" needs them: those with a base map. */
function savedAreasOf(packs: typeof packRegistry.packs): SavedArea[] {
  return packs.flatMap((pack) => {
    const basemap = pack.files.find((f) => f.source === 'basemap')
    return basemap
      ? [{ id: pack.id, name: pack.name, bbox: pack.bbox, minzoom: basemap.minzoom, maxzoom: basemap.maxzoom }]
      : []
  })
}

/** Is a point inside an imported map's corners (their bounding box)? */
function cornersHold(corners: MapLayer['corners'], [lng, lat]: [number, number]): boolean {
  const lngs = corners.map((c) => c[0])
  const lats = corners.map((c) => c[1])
  return lng >= Math.min(...lngs) && lng <= Math.max(...lngs) && lat >= Math.min(...lats) && lat <= Math.max(...lats)
}
