import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import MapView from './map/MapView'
import LayerPanel from './components/LayerPanel'
import AboutSettings from './components/AboutSettings'
import DisplaySettings from './components/ThemeSetting'
import LayerTree from './components/LayerTree'
import LayerSheet from './components/LayerSheet'
import ExportSheet from './components/ExportSheet'
import QrScanner from './components/QrScanner'
import QrSendSheet from './components/QrSendSheet'
import SendAreaSheet from './components/SendAreaSheet'
import { printableLayers } from './map/print-render'
import FeatureSheet, { type PhotoThumb } from './components/FeatureSheet'
import ReferenceLayers from './components/ReferenceLayers'
import ReferencePinSheet from './components/ReferencePinSheet'
import HeatSheet from './components/HeatSheet'
import HeatLayerRow from './components/HeatLayerRow'
import { useHeatDetections } from './hooks/useHeatDetections'
import UnitsSettings from './components/UnitsSettings'
import MyMaps, { CurrentMapSection } from './components/MapsLibrary'
import { ImportChip, PagePicker } from './components/PagePicker'
import { buildExport, exportProblem, shareOrDownload, type ExportOptions } from './lib/export'
import { DEFAULT_LAYERS, featuresToGeoJSON, type UserFeature } from './lib/features'
import { fetchFileFromUrl, isPdfFile, linkSlow, parseImportedFile, withPdfName } from './lib/importers'
import { importAccept } from './lib/import-accept'
import {
  childLayers,
  DEFAULT_LAYER_COLOR,
  hiddenLayerIds,
  newLayer,
  renameAttribute,
  subtreeIds,
  type ImportResult,
  type Layer,
} from './lib/layers'
import { commitImport, deleteLayersAndFeatures, loadMyData } from './lib/mydata'
import { symbolPng } from './lib/symbols'
import { boundsOf } from './lib/geo'
import { legacyLiveFires, liveFiresNote, liveFiresNotSaved, liveFiresOf, liveFiresProblem } from './lib/livefires'
import { firesSource, type FiresData } from './lib/feeds/fires'
import { feedDayList, readFeedDay, type RefreshResult } from './lib/feeds/client'
import type { FiresHistory } from './lib/feeds/fires'
import { useFeed, type RefreshWhy } from './hooks/useFeed'
import { useFireAreaNotices, useHasFirePacks } from './hooks/useFireAreas'
import { pathLengthMeters, ringAreaSqMeters } from './lib/measure'
import {
  formatAltitude,
  formatArea,
  formatDistance,
  formatPace,
  formatSpeed,
} from './lib/units'
import { useUnitSettings } from './hooks/useUnitSettings'
import {
  formatDuration,
  trackSegmentStarts,
  trackStats,
  useTrackRecorder,
} from './hooks/useTrackRecorder'
import { keepLoneFixes } from './lib/track'
import { useGpsTools } from './hooks/useGpsTools'
import { conventionActive, buildConventionName, getProfile, saveProfile } from './lib/naming'
import { readMapsContext } from './lib/storage/owner'
import { BASE_MAP, importDestination } from './lib/library/viewer'
import { installFileReceiver } from './lib/receive-files'
import { FENCE_OFFER_MS, fencesOffText, fencesOnLabel } from './lib/fence-offer'
import { positionDenied } from './lib/position'
import { gpsErrorMessage } from './lib/location-help'
import { EMBEDDED } from './lib/embedded'
import { useNavTools } from './hooks/useNavTools'
import { useMark } from './hooks/useMark'
import { useDownloadStatus } from './hooks/useDownloadStatus'
import ToolBar, { BarSheet } from './components/ToolBar'
import {
  barSheetShown,
  MAP_SCREEN_LAYER,
  measureTap,
  MEASURE_LAYER,
  moreRows,
  trackRows,
  type BarRow,
} from './lib/toolbar'
import type { LocateState } from './map/locate'
import { useReferenceLayers } from './hooks/useReferenceLayers'
import { useCrew, type Crew } from './hooks/useCrew'
import { ImportAsks } from './lib/import-asks'

/** A note about tracks shared with the crew: up long enough to read. */
const CREW_TOAST_MS = 8000

/**
 * Shared marks just deleted from the person's map stop being shared too
 * (docs/crew-app-handoff.md §16.9): said at once, then what the stop came to,
 * only as far as it is known. `before`: what was said about deleted tracks,
 * kept in front.
 */
function stopDeletedMarks(crew: Crew | null, featureIds: string[], toast: (m: string, e?: boolean, ms?: number) => void, before: string | null): void {
  const session = crew?.session
  const ui = crew?.ui
  if (!session || !ui || !session.marksSharedOf(featureIds)) return
  const lead = before ? `${before} ` : ''
  toast(`${lead}Deleted. Asking the crew app about its shared marks…`, false, CREW_TOAST_MS)
  void session.deleted(featureIds).then((out) => {
    const words = ui.deletedMarkWords(out)
    if (words) toast(`${lead}${words}`, out.notConfirmed > 0, CREW_TOAST_MS)
  })
}
import { HomeLink } from './components/HomeLink'
import { CREW_PREFIX, crewShareId, isCrewId } from './lib/crew/ids'
import { boundsOfPositions } from './lib/geo'
import { copyToMyData, isReferenceId, type ReferenceFeature } from './lib/reference-layers'
import NavigationSettings from './components/NavigationSettings'
import { askFenceNotifications, fencesNotWorking, useGeofences } from './hooks/useGeofences'
import { useMapsLibrary } from './hooks/useMapsLibrary'
import { useMapViewer } from './hooks/useMapViewer'
import { useSatelliteSignal } from './hooks/useSatelliteSignal'
import { satelliteFallbackMessage, satelliteSignal } from './lib/satellite-signal'
import { netError } from './lib/net'
import { lowerFirst, plainError } from './lib/plain-errors'
import { versionLine } from './lib/build-info'
import { removeSavedSatelliteTiles } from './lib/mappacks'
import {
  deleteFeature,
  deletePhoto,
  deletePhotosForFeature,
  listPhotos,
  requestPersistentStorage,
  saveFeature,
  saveLayer,
  savePhoto,
  writeBatch,
} from './lib/store'
import { useBackLayer } from './hooks/useBackLayer'
import { newId } from './lib/compat'
import { installKeyboardFit } from './lib/keyboard-fit'
import { installTextScale } from './lib/text-scale'
import type { Position } from 'geojson'
import type { LngLatBoundsLike } from 'maplibre-gl'
// Last: it lays out what the parts above draw, for phones.
import './phone-ui.css'

const KIND_NOUN = { pin: 'pin', line: 'line', area: 'area' } as const

/** A save the phone refused, in plain words. Almost always a full phone. */
const couldNotSave = (what: string, keep = '') =>
  `Couldn't save the ${what}. ${keep}The phone may be out of space: free some, then try again.`

const LIVE_ENABLED_KEY = 'carmanah-live-enabled'
/** Which files the import picker offers. It differs on iPhone and Android, where
 * the plain extension list greys out map files (src/lib/import-accept.ts). */
const IMPORT_ACCEPT = importAccept({ userAgent: navigator.userAgent, maxTouchPoints: navigator.maxTouchPoints, embedded: EMBEDDED })

interface Toast {
  message: string
  isError: boolean
  /** One button in the note (the only one that has one: geofences an import switched off). */
  action?: { label: string; run: () => void }
}

export default function App() {
  const [scanning, setScanning] = useState(false)
  const [measuring, setMeasuring] = useState(false)
  const [liveEnabled, setLiveEnabled] = useState(
    () => localStorage.getItem(LIVE_ENABLED_KEY) === '1',
  )
  const [livePerimeters, setLivePerimeters] = useState(
    () => localStorage.getItem('carmanah-live-perims') !== '0',
  )
  const [userFeatures, setUserFeatures] = useState<UserFeature[]>([])
  const userFeaturesRef = useRef<UserFeature[]>([])
  userFeaturesRef.current = userFeatures
  const [layers, setLayers] = useState<Layer[]>([])
  const layersRef = useRef<Layer[]>([])
  layersRef.current = layers
  const hiddenLayers = useMemo(() => hiddenLayerIds(layers), [layers])
  const [editingLayerId, setEditingLayerId] = useState<string | null>(null)
  const [exportLayerIds, setExportLayerIds] = useState<string[] | null>(null)
  const [exporting, setExporting] = useState(false)
  /** Layers on their way to another phone as QR codes (Export → Send by QR). */
  const [qrSendFile, setQrSendFile] = useState<File | null>(null)
  const [pinMode, setPinMode] = useState(false)
  const [editingId, setEditingId] = useState<string | null>(null)
  // The feature whose sheet opens straight in the edit form: one the person
  // has just made, or one whose ✎ they tapped in Layers. A feature tapped on
  // the map opens to read (FeatureSheet).
  const openInEditId = useRef<string | null>(null)
  useEffect(() => {
    if (editingId !== openInEditId.current) openInEditId.current = null
  }, [editingId])
  const track = useTrackRecorder((m, e) => showToastRef.current(m, e))
  const showToastRef = useRef<(m: string, e?: boolean, ms?: number) => void>(() => {})
  /** Share with crew (useCrew below), for callbacks made before it. */
  const crewRef = useRef<Crew | null>(null)
  /** The imports' asks about sharing what they brought with the crew (lib/import-asks.ts): one at a time, each shown until answered. */
  const importAsks = useMemo(
    () =>
      new ImportAsks(
        () => crewRef.current?.whenReady() ?? Promise.resolve(null),
        // Said in the sharing code's own words (there is a session, so it is here).
        (n) => {
          const ui = crewRef.current?.ui
          if (ui) showToastRef.current(ui.unaskedWords(n), true, CREW_TOAST_MS)
        },
      ),
    [],
  )
  const shownAsk = useSyncExternalStore(importAsks.subscribe, importAsks.current)
  // Live BC fires: the "fires" daily feed (docs/daily-fire-data.md). It keeps
  // itself current while the layer is on, and while an offline map saved
  // from a fire needs today's perimeter to say whether the fire has outgrown it.
  const liveEnabledRef = useRef(liveEnabled)
  liveEnabledRef.current = liveEnabled
  const hasFirePacks = useHasFirePacks()
  const toldNotSaved = useRef(false)
  const onFiresResult = useCallback((r: RefreshResult<FiresData>, why: RefreshWhy) => {
    // A phone that won't keep them is said once, whenever: the fires shown go when the app closes.
    if (r.notSaved && !toldNotSaved.current) {
      toldNotSaved.current = true
      showToastRef.current(liveFiresNotSaved(r.copy?.data.points.features.length ?? 0), true)
      return
    }
    // Said out loud when asked for (↻), or on opening with the layer on, as before; otherwise quietly.
    if (why === 'auto' || (why === 'start' && !liveEnabledRef.current)) return
    if (r.status === 'kept') showToastRef.current(liveFiresProblem(r.problem, r.copy?.checkedAt ?? null), true)
    else showToastRef.current(`Live fires updated — ${r.copy?.data.points.features.length ?? 0} active fires in BC`)
  }, [])
  const fireFeed = useFeed(firesSource, {
    wanted: liveEnabled || hasFirePacks,
    // With the layer off (kept current only for saved fire maps), the automatic checks go to our own copy
    // only, never to BC Wildfire Service itself (docs/daily-fire-data.md §1, §9: Nick's to widen).
    direct: liveEnabled,
    legacy: legacyLiveFires,
    onResult: onFiresResult,
  })
  const liveData = useMemo(() => liveFiresOf(fireFeed.copy), [fireFeed.copy])
  useFireAreaNotices(liveData, (m) => showToastRef.current(m), fireFeed.refresh)
  // "Edge on an earlier day": the days kept (one a day, five days), and the one shown.
  const [fireDays, setFireDays] = useState<string[]>([])
  const [earlierEdge, setEarlierEdge] = useState<{ day: string; fetchedAt: number; data: FiresHistory } | null>(null)
  useEffect(() => {
    let live = true
    void feedDayList(firesSource).then((days) => {
      if (live) setFireDays(days.filter((d) => d !== fireFeed.copy?.day))
    })
    return () => {
      live = false
    }
  }, [fireFeed.copy, fireFeed.daysVersion])
  const showEarlierDay = useCallback(async (day: string | null) => {
    if (!day) return setEarlierEdge(null)
    const d = await readFeedDay(firesSource, day)
    if (d) setEarlierEdge(d)
    else showToastRef.current(`The fire edge for ${day} isn't on this phone any more.`, true)
  }, [])
  // A day dropped (past five days) stops being shown.
  useEffect(() => {
    if (earlierEdge && !fireDays.includes(earlierEdge.day)) setEarlierEdge(null)
  }, [fireDays, earlierEdge])
  const maps = useMapsLibrary((m, e) => showToastRef.current(m, e))
  const [photos, setPhotos] = useState<PhotoThumb[]>([])
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [profile, setProfile] = useState(getProfile)
  // Every number on screen follows these; re-render when one changes.
  useUnitSettings()
  const [gridOn, setGridOn] = useState(() => localStorage.getItem('carmanah-grid') === '1')
  // The tool bar under the map, and the two sheets it opens itself (Go to is navTools').
  const [barSheet, setBarSheet] = useState<'more' | 'track' | null>(null)
  const download = useDownloadStatus()
  // The view isn't saved and its note has no room on the map: More says so (ToolBar.tsx).
  const [unsavedMark, setUnsavedMark] = useState(false)
  // The Locate button's state (MapView's), for Mark; and a way to tap it from here.
  const [locate, setLocate] = useState<LocateState>('off')
  const [locateNonce, setLocateNonce] = useState(0)
  const [sendAreaOpen, setSendAreaOpen] = useState(false)
  const [mainMap, setMainMap] = useState<MlMap | null>(null)
  const [layersOpen, setLayersOpen] = useState(false)
  const [basemap, setBasemap] = useState<'streets' | 'satellite'>(
    () => (localStorage.getItem('carmanah-basemap') as 'streets' | 'satellite') || 'streets',
  )
  // Satellite is online only (Esri's terms): without signal the map shows
  // streets, which can be saved offline, instead of blank tiles.
  const satelliteOk = useSatelliteSignal(basemap === 'satellite')
  const shownBasemap = basemap === 'satellite' && !satelliteOk ? 'streets' : basemap
  const [searchNonce, setSearchNonce] = useState(0)
  // My Maps → Base map → Offline areas: opens the Offline maps sheet over the base map.
  const [offlineNonce, setOfflineNonce] = useState(0)
  useGeofences(
    userFeatures,
    (m) => showToastRef.current(`⚠️ ${m}`, true),
    (m) => showToastRef.current(m),
  )
  const [toast, setToast] = useState<Toast | null>(null)
  // Satellite heat detections (src/lib/heat): a layer under Live fires, the "heat" daily feed.
  const heat = useHeatDetections((m, e) => showToastRef.current(m, e))
  /** The heat detection whose details are open: its place in the set. */
  const [heatOpen, setHeatOpen] = useState<number | null>(null)
  // A new set, or the layer switched off: what was open is gone.
  useEffect(() => setHeatOpen(null), [heat.shown])
  const sendAreaLayers = useMemo(
    () =>
      sendAreaOpen
        ? printableLayers({
            layers,
            features: userFeatures,
            liveFires: liveEnabled ? liveData : null,
            showLivePerimeters: livePerimeters,
            // With when it was last checked: the credit's "as of".
            heat: heat.enabled ? heat.set : null,
            now: Date.now(),
          })
        : null,
    [sendAreaOpen, layers, userFeatures, liveEnabled, liveData, livePerimeters, heat.enabled, heat.set],
  )
  const [focusRequest, setFocusRequest] = useState<{
    id: string
    nonce: number
    bounds?: LngLatBoundsLike | null
    maxZoom?: number
    instant?: boolean
    keepFollowing?: boolean
  } | null>(null)
  // My Maps → pick a map → view only that map (Avenza's model).
  const fitMap = useCallback(
    (bounds: LngLatBoundsLike, maxZoom: number, asked = true) =>
      setFocusRequest({ id: '', nonce: Date.now(), bounds, maxZoom, instant: true, keepFollowing: !asked }),
    [],
  )
  const viewer = useMapViewer(maps, fitMap, (m, e) => showToastRef.current(m, e))
  const viewerRef = useRef(viewer)
  viewerRef.current = viewer
  // Anything that flies the map somewhere (an import, a feature) shows the map.
  const showViewer = viewer.showMap
  /** Back to My Maps. A pin or layer sheet left open belongs to the map: close it. */
  const showMyMaps = useCallback(() => {
    setEditingId(null)
    setEditingLayerId(null)
    viewerRef.current.showList()
  }, [])
  useEffect(() => {
    if (focusRequest && !focusRequest.instant) showViewer()
  }, [focusRequest, showViewer])
  const chooseBasemap = useCallback((b: 'streets' | 'satellite') => {
    setBasemap(b)
    localStorage.setItem('carmanah-basemap', b)
  }, [])
  const fileInputRef = useRef<HTMLInputElement>(null)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    requestPersistentStorage()
    let live = true
    let disconnect: (() => void) | undefined
    // Layers + features (the first run moves old data into layers).
    loadMyData()
      .then((data) => {
        setLayers(data.layers)
        setUserFeatures(data.features)
        // Deep link: maps.carmanahwildfire.com?kml=<url> imports on open, so a
        // fire QR scanned with the phone's native camera can land directly here.
        const kmlParam = new URLSearchParams(location.search).get('kml')
        if (kmlParam) {
          history.replaceState(history.state, '', location.pathname) // its state is Back's (back-stack.ts)
          if (data.layers.some((l) => l.source?.url === kmlParam)) return
          showToast('Downloading map…')
          fetchFileFromUrl(kmlParam, { onSlow: () => showToast(linkSlow(kmlParam)) })
            .then((file) => importFileRef.current(file, kmlParam))
            .catch((err) => showToast(plainError(err), true))
        }
      })
      .catch((err) => showToast(`Could not load your saved data: ${lowerFirst(plainError(err))}`, true))
      .finally(async () => {
        // Files another app handed over (lib/receive-files.ts) wait for the
        // saved layers (an import that landed first would be overwritten) and
        // for the map open last to be back, so they land on a settled app.
        await viewerRef.current.whenSettled()
        if (!live) return
        disconnect = installFileReceiver().connect({
          importFiles: (files) => handleFilesRef.current(files, true),
          notify: (m, e) => showToastRef.current(m, e),
        })
      })
    return () => {
      live = false
      disconnect?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  /** The note on screen now (state is a render behind). */
  const toastNow = useRef<Toast | null>(null)
  // Geofences an import switched off (lib/fence-offer.ts): offered until tapped, removed or turned
  // on, or the visit ends. The offer is put off by another note, or the page out of view, and
  // comes back after; once it has had its full time in view it waits for the next import.
  const fencesPending = useRef<string[]>([])
  const offerSeen = useRef(true)
  const offerHidden = useRef(false)
  const offerAgainRef = useRef<() => void>(() => {})
  const showToast = useCallback((message: string, isError = false, ms?: number, action?: Toast['action']) => {
    clearTimeout(toastTimer.current)
    const shown: Toast = { message, isError, ...(action ? { action } : {}) }
    toastNow.current = shown
    if (action) offerHidden.current = document.visibilityState === 'hidden'
    setToast(shown)
    toastTimer.current = setTimeout(() => {
      // Only the note on screen has a timer running: each note clears the one before's.
      toastNow.current = null
      setToast(null)
      if (action && !offerHidden.current && document.visibilityState === 'visible') offerSeen.current = true
      offerAgainRef.current()
    }, ms ?? (action ? FENCE_OFFER_MS : isError ? 6000 : 3500))
  }, [])
  showToastRef.current = showToast

  useEffect(() => {
    if (basemap === 'satellite' && !satelliteOk) showToast(satelliteFallbackMessage(satelliteSignal.why()))
  }, [basemap, satelliteOk, showToast])

  // Older versions kept satellite tiles offline; Esri's terms don't allow it.
  useEffect(() => {
    const timer = setTimeout(() => void removeSavedSatelliteTiles().catch(() => {}), 5000)
    return () => clearTimeout(timer)
  }, [])

  const refreshLiveFires = useCallback(() => void fireFeed.refresh('manual'), [fireFeed])

  const toggleLivePerimeters = useCallback(() => {
    setLivePerimeters((prev) => {
      localStorage.setItem('carmanah-live-perims', prev ? '0' : '1')
      return !prev
    })
  }, [])

  const toggleLive = useCallback(() => {
    setLiveEnabled((prev) => {
      const next = !prev
      localStorage.setItem(LIVE_ENABLED_KEY, next ? '1' : '0')
      // Switched on, it refreshes by itself (useFeed); with no signal and nothing saved, say so.
      if (next && !liveData && !navigator.onLine) showToast(liveFiresProblem(netError('offline', 'offline'), null), true)
      return next
    })
  }, [liveData, showToast])

  const focusOverlay = useCallback((id: string) => {
    setFocusRequest({ id, nonce: Date.now() })
  }, [])

  /** Fit the map to everything in a layer and its sublayers. */
  const focusLayer = useCallback((id: string) => {
    const ids = subtreeIds(layersRef.current, id)
    const feats = userFeaturesRef.current.filter((f) => ids.has(f.layerId))
    const bounds = feats.length ? boundsOf(featuresToGeoJSON(feats)) : null
    if (bounds) setFocusRequest({ id, nonce: Date.now(), bounds })
  }, [])

  /** The offer's button: turns on the alerts of every fence still pending. */
  const armFencesRef = useRef<() => void>(() => {})
  /** Marks imported since the last render (the marks' ref has them only after it). */
  const justImported = useRef(new Map<string, UserFeature>())
  useEffect(() => justImported.current.clear(), [userFeatures])
  /** The pending fences that are still there and still off. */
  const livePending = useCallback(() => {
    const off = (id: string) => {
      const f = userFeaturesRef.current.find((x) => x.id === id) ?? justImported.current.get(id)
      return !!f?.geofence && !f.geofence.enabled
    }
    return (fencesPending.current = fencesPending.current.filter(off))
  }, [])
  const offerAction = useCallback((count: number) => ({ label: fencesOnLabel(count), run: () => armFencesRef.current() }), [])

  /** Save an import (layers, features, photos, icons) and show it. */
  const handleImport = useCallback(
    /** `pick`: one of several files picked together, asked about with the rest once all are in. */
    async (result: ImportResult, pick?: { add(features: readonly UserFeature[]): void }) => {
      // New top-level layers go below the existing ones.
      let order = Math.max(-1, ...childLayers(layersRef.current, undefined).map((l) => l.order)) + 1
      for (const l of result.layers) if (!l.parentId) l.order = order++
      await commitImport(result)
      setLayers((prev) => [...prev, ...result.layers])
      setUserFeatures((prev) => [...prev, ...result.features])
      // Share with crew: nothing it brought goes by itself; where sharing is possible, it asks once, by kind (lib/import-asks.ts).
      if (pick) pick.add(result.features)
      else void importAsks.about(result.features)
      const feats = result.features
      const bounds = feats.length ? boundsOf(featuresToGeoJSON(feats)) : null
      if (bounds) {
        // The open map has to cover what is about to be fitted on screen: from
        // My Maps, or over a GeoPDF the new layers reach past, show the base map.
        // At launch (a ?kml= link) the map open last has to be back first.
        await viewerRef.current.whenSettled()
        if (importDestination(viewerRef.current, bounds) === 'base') viewerRef.current.open(BASE_MAP)
        setFocusRequest({ id: result.layers[0]?.id ?? '', nonce: Date.now(), bounds })
      }
      const extras = [
        result.photos.length && `${result.photos.length} photo${result.photos.length === 1 ? '' : 's'}`,
        result.layers.length > 1 && `${result.layers.length} layers`,
      ].filter(Boolean)
      const warn = result.warnings.length ? ` (${result.warnings.join('; ')})` : ''
      // Fences the file had on arrive off: the note says so and offers the tap that turns
      // them on, for every fence still pending (earlier imports' too).
      for (const f of result.features) justImported.current.set(f.id, f)
      const own = result.fencesSwitchedOff ?? []
      if (own.length) {
        fencesPending.current = [...fencesPending.current, ...own]
        offerSeen.current = false
      }
      const offered = offerSeen.current ? [] : livePending()
      const onlyOwn = offered.length === own.length
      showToast(
        `Added "${result.name}": ${feats.length} feature${feats.length === 1 ? '' : 's'}` +
          (extras.length ? `, ${extras.join(', ')}` : '') +
          ` — saved for offline use${warn}` +
          (offered.length ? `. ${fencesOffText(offered.length, onlyOwn)}` : ''),
        result.warnings.length > 0,
        undefined,
        offered.length ? offerAction(offered.length) : undefined,
      )
    },
    [showToast, importAsks, livePending, offerAction],
  )

  /** Resolves with whether a map was saved (the library has said why, if not). */
  const handlePdfImport = useCallback(
    async (file: File, show = false) => {
      const added = await maps.importPdf(file)
      // Imported from the open map (More → Import) or handed over by another
      // app (`show`): open it. Picked on My Maps, it's listed there.
      const last = added[added.length - 1]
      const view = viewerRef.current
      if (last && (show || view.screen === 'map')) view.open({ kind: 'map', id: last.id }, last)
      return added.length > 0
    },
    [maps],
  )

  /**
   * One picked, dropped or downloaded file: a GeoPDF goes to My Maps, anything
   * else to layers. A phone's picker lets any file through and names don't
   * always carry an extension, so a PDF is known by its content too.
   * `show`: a new GeoPDF is opened even when My Maps is showing.
   * Resolves with whether it was imported (a cancelled GeoPDF is not).
   */
  const importFile = useCallback(
    async (file: File, url?: string, show = false, pick?: { add(features: readonly UserFeature[]): void }) => {
      if (await isPdfFile(file)) return handlePdfImport(withPdfName(file), show)
      await handleImport(await parseImportedFile(file, url), pick)
      return true
    },
    [handleImport, handlePdfImport],
  )
  const importFileRef = useRef(importFile)
  importFileRef.current = importFile

  /** Import each file. Resolves with how each went, in order: null once imported, else why not. */
  const handleFiles = useCallback(
    async (files: FileList | File[] | null, show = false) => {
      const outcomes: (string | null)[] = []
      // The files of one pick are asked about together, once all are in (lib/import-asks.ts).
      const pick = importAsks.pick()
      for (const file of Array.from(files ?? [])) {
        try {
          outcomes.push((await importFile(file, undefined, show, pick)) ? null : "wasn't imported.")
        } catch (err) {
          // Which file, and why in plain words (a full phone, not "exceed its storage quota").
          const reason = plainError(err)
          showToast(`${file.name.trim()} wasn't imported. ${reason}`, true)
          outcomes.push(reason)
        }
      }
      void pick.done()
      return outcomes
    },
    [importFile, showToast, importAsks],
  )
  const handleFilesRef = useRef(handleFiles)
  handleFilesRef.current = handleFiles

  /** A link from a QR code or typed on My Maps: a GeoPDF goes to My Maps, anything else to layers. */
  const handleLinkImport = useCallback(
    async (text: string) => {
      if (!/^https?:\/\//i.test(text)) {
        showToast(`That isn't a web link (got: ${text.slice(0, 60)})`, true)
        return
      }
      showToast('Downloading map…')
      try {
        await importFile(await fetchFileFromUrl(text, { onSlow: () => showToast(linkSlow(text)) }), text)
      } catch (err) {
        showToast(plainError(err), true)
      }
    },
    [importFile, showToast],
  )

  const handleQrResult = useCallback(
    (text: string) => {
      setScanning(false)
      handleLinkImport(text)
    },
    [handleLinkImport],
  )

  // ---- Layers ----

  /** Id of the user's own top-level layer with this name (never an imported
   * one, so imports stay as they arrived); creates it if needed. */
  const ensureLayer = useCallback((name: string): string => {
    const existing = layersRef.current.find((l) => !l.parentId && !l.source && l.name === name)
    if (existing) return existing.id
    const roots = childLayers(layersRef.current, undefined)
    const layer = newLayer(name, { order: Math.max(-1, ...roots.map((l) => l.order)) + 1 })
    layersRef.current = [...layersRef.current, layer]
    setLayers(layersRef.current)
    saveLayer(layer).catch(() => showToastRef.current(couldNotSave(`layer “${name}”`), true))
    return layer.id
  }, [])

  /** Take away layers with nothing in them (ones Mark made for a pin that has moved on). */
  const removeEmptyLayers = useCallback((ids: string[]) => {
    const gone = new Set(ids)
    layersRef.current = layersRef.current.filter((l) => !gone.has(l.id))
    setLayers(layersRef.current)
    void deleteLayersAndFeatures(ids, [])
  }, [])

  const handleLayerChange = useCallback((layer: Layer) => {
    setLayers((prev) => prev.map((l) => (l.id === layer.id ? layer : l)))
    saveLayer(layer).catch(() => showToastRef.current(couldNotSave(`change to the layer “${layer.name}”`), true))
  }, [])

  const handleToggleLayer = useCallback(
    (id: string) => {
      const layer = layersRef.current.find((l) => l.id === id)
      if (layer) handleLayerChange({ ...layer, visible: !layer.visible, updatedAt: Date.now() })
    },
    [handleLayerChange],
  )

  const handleNewLayer = useCallback(() => {
    let n = 1
    while (layersRef.current.some((l) => l.name === `Layer ${n}`)) n++
    setEditingLayerId(ensureLayer(`Layer ${n}`))
  }, [ensureLayer])

  const handleRenameField = useCallback((layerId: string, from: string, to: string) => {
    const layer = layersRef.current.find((l) => l.id === layerId)
    if (!layer) return
    const next = {
      ...layer,
      schema: layer.schema.map((f) => (f.name === from ? { ...f, name: to } : f)),
      updatedAt: Date.now(),
    }
    const changed: UserFeature[] = []
    setUserFeatures((prev) =>
      prev.map((f) => {
        if (f.layerId !== layerId || !f.attributes?.some((a) => a.k === from)) return f
        const g = {
          ...f,
          // A field of the feature's own already called that becomes one with it.
          attributes: renameAttribute(f.attributes, from, to),
          updatedAt: Date.now(),
        }
        changed.push(g)
        return g
      }),
    )
    setLayers((prev) => prev.map((l) => (l.id === layerId ? next : l)))
    writeBatch({ layers: [next], features: changed }).catch(() =>
      showToastRef.current(couldNotSave(`renamed field “${to}”`), true),
    )
  }, [])

  const handleDeleteLayer = useCallback(
    async (id: string) => {
      const ids = subtreeIds(layersRef.current, id)
      const featureIds = userFeaturesRef.current.filter((f) => ids.has(f.layerId)).map((f) => f.id)
      try {
        await deleteLayersAndFeatures([...ids], featureIds)
      } catch {
        showToastRef.current("Couldn't delete the layer: the phone didn't take the change. Nothing was deleted. Try again.", true)
        return
      }
      const gone = new Set(featureIds)
      setLayers((prev) => prev.filter((l) => !ids.has(l.id)))
      setUserFeatures((prev) => prev.filter((f) => !gone.has(f.id)))
      setEditingLayerId(null)
      setEditingId((cur) => (cur && gone.has(cur) ? null : cur))
      // Tracks in it shared with the crew stay with the crew; its marks stop. Said as far as it is known.
      const crewNow = crewRef.current
      const said = crewNow?.ui && crewNow.session ? crewNow.ui.deletedShareWords(crewNow.session.sharesOf(featureIds)) : null
      if (said) showToastRef.current(said, false, CREW_TOAST_MS)
      stopDeletedMarks(crewNow, featureIds, showToastRef.current, said)
    },
    [],
  )

  // ---- User features (pins, drawn lines/areas) ----

  const createFeature = useCallback(
    async (
      kind: UserFeature['kind'],
      coordinates: Position | Position[],
      notes = '',
      opts: {
        label?: string
        color?: string
        layer?: string
        /** An existing layer to use instead of `layer` (by name). */
        layerId?: string | null
        times?: number[]
        segmentStarts?: number[]
        attributes?: { k: string; v: string }[]
        /** The caller says itself what a failed save means (it keeps what was to be saved). */
        quiet?: boolean
        /** Store it this way instead (a track: with its recording removed, in one go). */
        write?: (feature: UserFeature) => Promise<void>
      } = {},
    ): Promise<UserFeature | null> => {
      const layerId =
        opts.layerId && layersRef.current.some((l) => l.id === opts.layerId)
          ? opts.layerId
          : ensureLayer(opts.layer ?? DEFAULT_LAYERS[kind])
      const layer = layersRef.current.find((l) => l.id === layerId)
      const label = opts.label ?? { pin: 'Pin', line: 'Line', area: 'Area' }[kind]
      // Workshop naming convention (What_When_Where_Who) once a profile is set.
      let name: string
      if (conventionActive()) {
        const base = buildConventionName(label)
        const clashes = userFeatures.filter((f) => f.name.startsWith(base)).length
        name = clashes ? `${base}_${clashes + 1}` : base
      } else {
        name = `${label} ${userFeatures.filter((f) => f.name.startsWith(label)).length + 1}`
      }
      const feature: UserFeature = {
        id: newId(),
        kind,
        name,
        notes,
        color: opts.color ?? layer?.style.color ?? DEFAULT_LAYER_COLOR,
        coordinates,
        layerId,
        ...(kind !== 'pin' && layer?.style.width !== undefined ? { width: layer.style.width } : {}),
        ...(kind === 'pin' && layer?.style.symbol
          ? {
              symbol: layer.style.symbol,
              ...(layer.style.symbolIcon ? { symbolIcon: layer.style.symbolIcon } : {}),
            }
          : {}),
        times: opts.times,
        ...(opts.segmentStarts?.length ? { segmentStarts: opts.segmentStarts } : {}),
        ...(opts.attributes?.length ? { attributes: opts.attributes } : {}),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      }
      // Shown only once it is stored: a failed save says so (a full phone),
      // and never leaves something on screen that is gone after a restart.
      try {
        await (opts.write ?? saveFeature)(feature)
      } catch {
        if (!opts.quiet) showToastRef.current(couldNotSave(KIND_NOUN[kind]), true)
        return null
      }
      setUserFeatures((prev) => [...prev, feature])
      openInEditId.current = feature.id
      setEditingId(feature.id)
      return feature
    },
    [userFeatures, ensureLayer],
  )

  const handleDropPin = useCallback(
    (position: Position) => {
      setPinMode(false)
      createFeature('pin', position)
    },
    [createFeature],
  )

  const savingMeasure = useRef(false)
  const handleSaveMeasure = useCallback(
    async (kind: 'line' | 'area', points: Position[]) => {
      if (savingMeasure.current) return
      const stat =
        kind === 'line'
          ? formatDistance(pathLengthMeters(points))
          : formatArea(ringAreaSqMeters(points))
      // The drawing stays on the map until it is stored: leaving Measure clears it.
      savingMeasure.current = true
      const saved = await createFeature(kind, points, stat, { quiet: true })
      savingMeasure.current = false
      if (saved) setMeasuring(false)
      else showToast(couldNotSave(kind, "It's still on the map. "), true)
    },
    [createFeature, showToast],
  )

  // ---- Track ----

  /** A track being saved: its buttons wait. */
  const [trackSaving, setTrackSaving] = useState(false)
  const trackSavingRef = useRef(false)
  /**
   * Save the track (stopped first if it is running). It stays on screen, and
   * stored on the phone as it was recorded, until the save has worked: a
   * failed save says so and leaves it to try again.
   */
  const handleSaveTrack = useCallback(
    async (as: 'line' | 'area') => {
      if (trackSavingRef.current) return
      const finished = track.finish()
      if (!finished) return
      // A line: a fix kept on its own after a Pause is saved as a part of no length.
      const points = as === 'line' ? keepLoneFixes(finished) : finished
      const positions = points.map((p) => p.position)
      if (as === 'area' && positions.length < 3) {
        showToast('Need at least 3 points to make an area', true)
        return
      }
      const stats = trackStats(points)
      // A snapshot in the units chosen at save time (notes are the crew's text).
      const notes = [
        formatDistance(stats.distanceM),
        formatDuration(stats.durationMs),
        `avg ${formatSpeed(stats.avgSpeedKmh / 3.6)}`,
        formatPace(stats.durationMs, stats.distanceM),
        stats.elevGainM != null ? `+${formatAltitude(stats.elevGainM)} gain` : null,
        as === 'area' ? formatArea(ringAreaSqMeters(positions)) : null,
      ]
        .filter(Boolean)
        .join(' · ')
      trackSavingRef.current = true
      setTrackSaving(true)
      const saved = await createFeature(as, positions, notes, {
        label: 'Track',
        color: '#38bdf8',
        layer: as === 'area' ? 'Areas' : 'Tracks',
        times: as === 'line' ? points.map((p) => p.time) : undefined,
        // Pauses and breaks in the fixes stay gaps in the saved track.
        segmentStarts: as === 'line' ? trackSegmentStarts(points) : undefined,
        quiet: true,
        // Stored with the recording removed, in one transaction: never offered again once saved.
        write: track.save,
      })
      trackSavingRef.current = false
      setTrackSaving(false)
      // Not saved because of another window: the recorder has said why.
      if (!saved && !track.saveExplained())
        showToast(
          `Couldn't save the track. It's still here. The phone may be out of space: free some, then tap ${as === 'area' ? 'Save as area' : 'Save track'} again.`,
          true,
        )
    },
    [track, createFeature, showToast],
  )

  const gpsTools = useGpsTools({
    map: mainMap,
    layers,
    features: userFeatures,
    ensureLayer,
    createPin: (position, notes, opts) => createFeature('pin', position, notes, opts),
    onPlotted: (features) => {
      setUserFeatures((prev) => [...prev, ...features])
      const bounds = boundsOf(featuresToGeoJSON(features))
      if (bounds) setFocusRequest({ id: features[0].id, nonce: Date.now(), bounds })
    },
    notify: showToast,
    onBeforeTool: () => {
      setPinMode(false)
      setMeasuring(false)
    },
  })

  // Built-in layers (the medical centres…): read-only packs that ship with
  // the app. Never part of My Data (src/lib/reference-layers.ts).
  const reference = useReferenceLayers(mainMap, showToast)
  // Share with crew: only where the crew app's script is here (docs/crew-app-handoff.md §16).
  const crew = useCrew(mainMap)
  crewRef.current = crew
  const referencePack = reference.pack
  /** "Copy to my layers": an ordinary pin of the person's own, in a layer named after the pack's group. */
  const copyReferencePin = useCallback(
    async (pin: ReferenceFeature) => {
      const layerName = referencePack(pin.packId)?.group ?? DEFAULT_LAYERS.pin
      const copy = copyToMyData(pin, ensureLayer(layerName))
      try {
        await saveFeature(copy)
      } catch {
        showToast(couldNotSave('copy'), true)
        return
      }
      setUserFeatures((prev) => [...prev, copy])
      // Like any feature just made, the copy opens in the form: it is there to be changed.
      openInEditId.current = copy.id
      setEditingId(copy.id)
      showToast(`Copied to "${layerName}" in My data. This copy is yours to edit.`)
    },
    [referencePack, ensureLayer, showToast],
  )
  /** A built-in pin's sheet closes when its layer is switched off. */
  const closeReferencePin = () => setEditingId((cur) => (isReferenceId(cur) ? null : cur))

  // Navigation: go to, routes, project a point, compass (src/hooks/useNavTools.tsx).
  const navTools = useNavTools({
    map: mainMap,
    features: userFeatures,
    otherPin: (id) => {
      const pin = reference.feature(id)
      return pin && { name: pin.name, position: pin.coordinates }
    },
    hiddenLayerIds: hiddenLayers,
    createFeature: (kind, coordinates, notes, opts) => createFeature(kind, coordinates, notes, opts),
    notify: showToast,
    onBeforeTool: () => {
      setPinMode(false)
      setMeasuring(false)
    },
    onCloseFeature: () => setEditingId(null),
    onEnterCoordinates: () => setSearchNonce((n) => n + 1),
  })
  // The feature sheet's Navigate button keeps its old wiring.
  const setNavTargetId = navTools.goToFeature

  /**
   * Features whose last change the phone couldn't store. The change stays on
   * screen (the form keeps what was typed) and their sheet says so, with a
   * way to try again; any later change that is stored puts it right, since
   * each save writes the whole feature.
   */
  const [unsavedIds, setUnsavedIds] = useState<ReadonlySet<string>>(() => new Set())
  const unsavedRef = useRef<ReadonlySet<string>>(unsavedIds)
  /** The latest save of each feature: an older one finishing late doesn't decide. */
  const saveSeq = useRef(new Map<string, number>())
  const writeFeature = useCallback(async (feature: UserFeature): Promise<boolean> => {
    const seq = (saveSeq.current.get(feature.id) ?? 0) + 1
    saveSeq.current.set(feature.id, seq)
    let ok = true
    try {
      await saveFeature(feature)
    } catch {
      ok = false
    }
    if (saveSeq.current.get(feature.id) !== seq) return ok
    const was = unsavedRef.current.has(feature.id)
    if (ok === was) {
      const next = new Set(unsavedRef.current)
      if (ok) next.delete(feature.id)
      else next.add(feature.id)
      unsavedRef.current = next
      setUnsavedIds(next)
    }
    // Said once, not with every letter typed while the phone is full.
    if (!ok && !was) {
      const name = feature.name.trim()
      showToastRef.current(
        `Couldn't save the change to ${name ? `“${name}”` : `this ${KIND_NOUN[feature.kind]}`}. It's kept on screen for now. The phone may be out of space: free some, then tap Try again.`,
        true,
      )
    }
    return ok
  }, [])

  const handleFeatureChange = useCallback(
    (feature: UserFeature) => {
      setUserFeatures((prev) => prev.map((f) => (f.id === feature.id ? feature : f)))
      void writeFeature(feature)
    },
    [writeFeature],
  )

  // The offer's button: the tap that asks for notifications here (the fences' watch asks for
  // location as they come on). "On" only where an alert can come: with location refused, the
  // fences' own "not working" words.
  armFencesRef.current = () => {
    askFenceNotifications(true)
    const ids = new Set(livePending())
    const now = Date.now()
    for (const f of userFeaturesRef.current) {
      if (ids.has(f.id) && f.geofence) handleFeatureChange({ ...f, geofence: { ...f.geofence, enabled: true }, updatedAt: now })
    }
    fencesPending.current = []
    offerSeen.current = true
    if (positionDenied()) showToast(`⚠️ ${fencesNotWorking(gpsErrorMessage(1))}`, true)
    else showToast(ids.size === 1 ? 'Geofence alert on.' : 'Geofence alerts on.')
  }
  // The offer back on its own (after another note, or with the page in view again).
  offerAgainRef.current = () => {
    if (offerSeen.current || toastNow.current || document.visibilityState !== 'visible') return
    const ids = livePending()
    if (ids.length) showToast(fencesOffText(ids.length, false), false, undefined, offerAction(ids.length))
  }
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        if (toastNow.current?.action) offerHidden.current = true
      } else offerAgainRef.current()
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  /** Store a feature's latest state again (its sheet's Try again, and Done). */
  const saveFeatureAgain = useCallback(
    (id: string) => {
      const feature = userFeaturesRef.current.find((f) => f.id === id)
      return feature ? writeFeature(feature) : Promise.resolve(true)
    },
    [writeFeature],
  )

  /** Rejects if the phone didn't take it (Mark's Undo says so itself). */
  const handleFeatureDelete = useCallback(async (id: string) => {
    await deleteFeature(id)
    await deletePhotosForFeature(id)
    setUserFeatures((prev) => prev.filter((f) => f.id !== id))
    setEditingId(null)
  }, [])
  /** Delete from the feature's own sheet: a failure is said there, and the sheet stays. */
  const deleteFromSheet = useCallback(
    (id: string) => {
      // Shared with the crew: deleting it here leaves the crew's copy. Said as far as it is known, long enough to read.
      const said = crewRef.current?.ui && crewRef.current.session ? crewRef.current.ui.deletedShareWords(crewRef.current.session.sharesOf([id])) : null
      void handleFeatureDelete(id).then(
        () => {
          if (said) showToastRef.current(said, false, CREW_TOAST_MS)
          // A shared mark stops being shared with it.
          stopDeletedMarks(crewRef.current, [id], showToastRef.current, said)
        },
        () => showToastRef.current("Couldn't delete it: the phone didn't take the change. Try again.", true),
      )
    },
    [handleFeatureDelete],
  )

  // A crew-mate's track or mark whose sheet is open and that leaves the list (they stopped sharing, another deployment): the sheet closes, for good.
  const crewDrawn = crew.snap?.drawn
  const crewMarks = crew.snap?.drawnMarks
  useEffect(() => {
    if (
      isCrewId(editingId) &&
      !(crewDrawn ?? []).some((d) => `${CREW_PREFIX}${d.item.id}` === editingId) &&
      !(crewMarks ?? []).some((d) => `${CREW_PREFIX}${d.item.id}` === editingId)
    )
      setEditingId(null)
  }, [editingId, crewDrawn, crewMarks])

  /** Put away the sheets a tap on the tool bar can find open beside it (phone on its side). */
  const closeOtherSheets = useCallback(() => {
    setEditingId(null)
    setEditingLayerId(null)
    setHeatOpen(null)
    setSendAreaOpen(false)
  }, [])

  /**
   * Pins Mark's Undo is taking away: its sheet closes before the pin is
   * gone, and until it is, the pin isn't finished either (a kind kept shared
   * with the crew must never send it).
   */
  const [undoing, setUndoing] = useState<ReadonlySet<string>>(() => new Set())
  const undoMark = useCallback(
    async (id: string) => {
      setUndoing((prev) => new Set(prev).add(id))
      try {
        await handleFeatureDelete(id)
        stopDeletedMarks(crewRef.current, [id], showToastRef.current, null)
      } finally {
        setUndoing((prev) => {
          const next = new Set(prev)
          next.delete(id)
          return next
        })
      }
    },
    [handleFeatureDelete],
  )

  // Mark: one tap saves a pin, then asks what it is (src/hooks/useMark.tsx).
  const markTools = useMark({
    map: mainMap,
    locate,
    features: userFeatures,
    getLayers: () => layersRef.current,
    ensureLayer,
    addFeature: async (feature) => {
      await saveFeature(feature)
      setUserFeatures((prev) => [...prev, feature])
    },
    changeFeature: handleFeatureChange,
    removeFeature: undoMark,
    removeLayers: removeEmptyLayers,
    showLayer: (id) => {
      const layer = layersRef.current.find((l) => l.id === id)
      if (layer && !layer.visible) handleLayerChange({ ...layer, visible: true, updatedAt: Date.now() })
    },
    onEdit: (id) => {
      setEditingLayerId(null)
      openInEditId.current = id
      setEditingId(id)
    },
    onLocate: () => setLocateNonce((n) => n + 1),
    beforeMark: () => {
      closeOtherSheets()
      // The hook has asked every other sheet to close too (all that Back
      // would close, but the map itself and a drawing being measured: a
      // drawing is never put away by a tap on the bar).
      // "Tap the map to place a pin" has its pin now.
      setPinMode(false)
    },
    notify: showToast,
  })
  // Share with crew by kind: the person's things, and which are open in a
  // sheet (a mark of a kind kept shared goes once it is finished).
  const markingPinId = markTools.pinId
  const crewSession = crew.session
  useEffect(() => {
    crewSession?.setFeatures(userFeatures, [editingId, markingPinId, ...undoing].filter((id): id is string => !!id))
  }, [crewSession, userFeatures, editingId, markingPinId, undoing])

  // Its sheet makes way for whatever opens over the map (the hook hears each
  // one open) and for My Maps, which the map closes into.
  const closeMark = markTools.close
  useEffect(() => {
    if (viewer.screen === 'list') closeMark()
  }, [viewer.screen, closeMark])

  // Load photo thumbnails when the edit sheet opens; revoke URLs on close.
  useEffect(() => {
    if (!editingId) {
      setPhotos([])
      return
    }
    let urls: string[] = []
    listPhotos(editingId).then((stored) => {
      urls = stored.map((p) => URL.createObjectURL(p.blob))
      setPhotos(stored.map((p, i) => ({ id: p.id, url: urls[i] })))
    })
    return () => urls.forEach((u) => URL.revokeObjectURL(u))
  }, [editingId])

  const handleAddPhotos = useCallback(
    async (files: FileList) => {
      if (!editingId) return
      for (const file of Array.from(files)) {
        const photo = {
          id: newId(),
          featureId: editingId,
          blob: file,
          createdAt: Date.now(),
        }
        try {
          await savePhoto(photo)
        } catch {
          showToast(couldNotSave('photo'), true)
          return
        }
        setPhotos((prev) => [...prev, { id: photo.id, url: URL.createObjectURL(file) }])
      }
    },
    [editingId, showToast],
  )

  const handleDeletePhoto = useCallback(
    async (id: string) => {
      try {
        await deletePhoto(id)
      } catch {
        showToast("Couldn't delete the photo: the phone didn't take the change. Try again.", true)
        return
      }
      setPhotos((prev) => prev.filter((p) => p.id !== id))
    },
    [showToast],
  )

  const handleExport = useCallback(
    async (opts: ExportOptions, byQr = false) => {
      setExporting(true)
      try {
        const chosen = new Set(opts.layerIds)
        const scoped = userFeaturesRef.current.filter((f) => chosen.has(f.layerId))
        const photos = new Map<string, Blob[]>()
        if (opts.format === 'kmz' && opts.includePhotos) {
          for (const f of scoped) {
            const stored = await listPhotos(f.id)
            if (stored.length) photos.set(f.id, stored.map((p) => p.blob))
          }
        }
        const file = await buildExport(
          { layers: layersRef.current, features: userFeaturesRef.current, photos, symbolPng },
          opts,
        )
        if (byQr) {
          setExportLayerIds(null)
          setQrSendFile(new File([file.content], file.filename, { type: file.mime }))
          return
        }
        const how = await shareOrDownload(file.filename, file.mime, file.content)
        // The share sheet closed unused: Export stays open, to pick again.
        if (how === 'cancelled') return
        setExportLayerIds(null)
        showToast(how === 'shared' ? `Shared ${opts.docName}` : `Downloaded ${file.filename}`)
      } catch (err) {
        showToast(exportProblem(err), true)
      } finally {
        setExporting(false)
      }
    },
    [showToast],
  )

  /** One-tap share of a layer (and its sublayers) as KMZ with photos. */
  const handleShareLayer = useCallback(
    (id: string) => {
      const layer = layersRef.current.find((l) => l.id === id)
      if (!layer) return
      handleExport({
        format: 'kmz',
        layerIds: [...subtreeIds(layersRef.current, id)],
        includePhotos: true,
        tracksAsLines: false,
        docName: layer.name,
      })
    },
    [handleExport],
  )

  const handleToggleGrid = useCallback(() => {
    setGridOn((prev) => {
      localStorage.setItem('carmanah-grid', prev ? '0' : '1')
      return !prev
    })
  }, [])

  // Android's back button closes what is open, newest first, then goes from
  // the map to My Maps, then leaves. The tools and MapView add their own.
  // The map and a drawing give their names: Mark puts away everything else
  // that is open, and leaves these two.
  useBackLayer(viewer.screen === 'map', showMyMaps, MAP_SCREEN_LAYER)
  useBackLayer(measuring, () => setMeasuring(false), MEASURE_LAYER)
  useBackLayer(pinMode, () => setPinMode(false))
  // The bar's sheet that is on screen: the Track sheet is gone when its track
  // is (location refused before the first point), and gives up Back with it.
  // It doesn't come back by itself with the next track either.
  const shownBarSheet = barSheetShown(barSheet, track.phase)
  useBackLayer(shownBarSheet != null, () => setBarSheet(null))
  useEffect(() => {
    if (barSheet && !shownBarSheet) setBarSheet(null)
  }, [barSheet, shownBarSheet])
  useBackLayer(layersOpen, () => setLayersOpen(false))
  useBackLayer(sendAreaOpen, () => setSendAreaOpen(false))
  useBackLayer(editingId != null, () => setEditingId(null))
  useBackLayer(heatOpen != null, () => setHeatOpen(null))
  useBackLayer(editingLayerId != null, () => setEditingLayerId(null))
  useBackLayer(exportLayerIds != null, () => setExportLayerIds(null))
  useBackLayer(qrSendFile != null, () => setQrSendFile(null))
  useBackLayer(settingsOpen, () => setSettingsOpen(false))
  useBackLayer(scanning, () => setScanning(false))
  useBackLayer(maps.pendingPick != null, () => maps.pendingPick?.resolve(null))
  // The running track's numbers: on the tool bar, in its sheet and on the banner.
  // Kept as it records: the same cost at any length (lib/track.ts).
  const trackNow = track.stats
  // One time on screen for a running track (the bar, its sheet, the banner):
  // how long it has been recording. The time between its first and last point
  // stays at 0:00 until the phone moves. Once stopped, the time that is saved.
  const trackTimeMs = track.phase === 'review' ? trackNow.durationMs : track.recordedMs
  /** A tap on the tool bar puts away the pin or layer sheet it was showing beside (phone on its side). */
  const closeSheets = () => {
    closeOtherSheets()
    markTools.close()
  }
  /**
   * A tap on the bar, unless it is the second touch of a double tap on the
   * Mark sheet's Undo or Done: they were where the bar is now (Mark has the
   * same guard in its own action).
   */
  const onBar = (run: () => void) => () => {
    if (markTools.barTapMeant()) run()
  }
  /** A row of a bar sheet: the sheet closes, then the row does its job. */
  const closingFirst = (row: BarRow): BarRow => row.stayOpen ? row : ({
    ...row,
    action: () => {
      setBarSheet(null)
      setSendAreaOpen(false)
      row.action()
    },
  })
  // The tool bar makes way for a list docked under the map, for the Mark
  // sheet (which sits where the bar was, the map above it), and for framing
  // an area to send: that sheet's box is measured against the whole map
  // (toolbar.css).
  const barAway = navTools.docked || markTools.open || (sendAreaOpen && sendAreaLayers != null)
  /** Points in the drawing being measured (MapView's), so a tap on the bar can't throw them away. */
  const measurePointsRef = useRef(0)
  // The phone's keyboard mustn't cover the field being typed in.
  useEffect(() => installKeyboardFit(), [])
  useEffect(() => installTextScale(), [])

  return (
    <div
      className="app"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault()
        handleFiles(e.dataTransfer.files)
      }}
    >
      <header className="topbar">
        {/* In the crew app this page has no browser chrome, so it links back. */}
        {EMBEDDED && <HomeLink waiting={crew.appWaiting} />}
        <button className="btn maps-back" onClick={showMyMaps} aria-label="My Maps">
          ‹ Maps
        </button>
        <h1 className="map-title" title={viewer.title}>
          {viewer.title}
        </h1>
        <button className="btn primary" onClick={() => setScanning(true)} aria-label="Scan fire QR">
          Scan QR
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept={IMPORT_ACCEPT}
          multiple
          hidden
          onChange={(e) => {
            handleFiles(e.target.files)
            e.target.value = ''
          }}
        />
      </header>

      <div
        className={`map-container${navTools.docked ? ' docked' : ''}${markTools.open ? ' marking' : ''}${barAway ? ' bar-away' : ''}`}
      >
        <MapView
          mapLayers={viewer.layers}
          focusRequest={focusRequest}
          measureMode={measuring}
          onExitMeasure={() => setMeasuring(false)}
          onSaveMeasure={handleSaveMeasure}
          liveFires={liveEnabled ? liveData : null}
          showLivePerimeters={livePerimeters}
          earlierEdge={liveEnabled && livePerimeters && earlierEdge ? { day: earlierEdge.day, data: earlierEdge.data } : null}
          heat={heat.shown}
          heatNow={heat.now}
          onOpenHeat={(index) => {
            if (navTools.ownsMapTaps) return
            setEditingId(null)
            setEditingLayerId(null)
            setHeatOpen(index)
          }}
          userFeatures={userFeatures}
          hiddenLayerIds={hiddenLayers}
          showGrid={gridOn}
          trackPoints={track.points}
          trackBreaks={track.starts}
          trackVersion={track.version}
          navLine={navTools.navLine}
          pinMode={pinMode}
          onDropPin={handleDropPin}
          onEditFeature={(id) => {
            if (navTools.onFeatureTap(id)) return
            setEditingLayerId(null)
            setHeatOpen(null)
            setEditingId(id)
          }}
          onNotify={showToast}
          onMapReady={setMainMap}
          basemap={viewer.basemapShown ? shownBasemap : 'none'}
          openSearchNonce={searchNonce}
          openOfflineNonce={offlineNonce}
          locateNonce={locateNonce}
          onLocateState={setLocate}
          onMeasurePoints={(n) => {
            measurePointsRef.current = n
          }}
          onLayers={() => setLayersOpen(true)}
          onCancelPin={() => setPinMode(false)}
          onNavigateTo={navTools.goToPoint}
          quiet={sendAreaOpen || markTools.open}
          bannerUp={track.phase !== 'idle'}
          planningRoute={navTools.ownsMapTaps}
          onUnsavedMark={setUnsavedMark}
        />

        <ToolBar
          measuring={measuring}
          track={track.phase}
          trackElapsed={formatDuration(trackTimeMs)}
          navigating={navTools.navigating}
          download={download}
          unsaved={unsavedMark}
          // Mark puts the other sheets away itself, and only once it knows
          // the tap is a mark (not a double tap's second touch).
          onMark={markTools.mark}
          onMeasure={onBar(() => {
            const tap = measureTap(measuring, measurePointsRef.current)
            // A drawing with points is never thrown away by a tap on the bar:
            // its own bar has Save line, Save area and Done.
            if (tap === 'keep') {
              showToast('Still drawing. Save it, or tap Done to finish.')
              return
            }
            closeSheets()
            setPinMode(false)
            setMeasuring(tap === 'start')
          })}
          onTrack={onBar(() => {
            closeSheets()
            // One tap starts a track. A running one is never paused or
            // stopped by a single tap on the bar: that opens its controls.
            if (track.phase === 'idle') {
              track.start()
              showToast('Recording a track. Tap Track to pause or stop it.')
            } else setBarSheet('track')
          })}
          onGoTo={onBar(() => {
            closeSheets()
            navTools.openHub()
          })}
          onMore={onBar(() => {
            closeSheets()
            setBarSheet('more')
          })}
        />

        {layersOpen && (
          <div className="sheet-wrap">
            <div className="sheet-backdrop" onClick={() => setLayersOpen(false)} />
            <LayerPanel
              currentMap={
                <CurrentMapSection
                  map={viewer.current}
                  basemapAround={viewer.basemapAround}
                  onBasemapAround={viewer.setBasemapAround}
                  onUpdate={maps.updateMap}
                  onChangeMap={() => {
                    setLayersOpen(false)
                    showMyMaps()
                  }}
                />
              }
              liveEnabled={liveEnabled}
              liveFetchedAt={liveData?.fetchedAt ?? null}
              liveRefreshing={fireFeed.refreshing}
              liveNote={fireFeed.problem ? liveFiresNote(fireFeed.problem) : null}
              onToggleLive={toggleLive}
              onRefreshLive={refreshLiveFires}
              livePerimetersEnabled={livePerimeters}
              earlierDays={fireDays}
              earlierDay={earlierEdge}
              onEarlierDay={(day) => void showEarlierDay(day)}
              onToggleLivePerimeters={toggleLivePerimeters}
              heat={
                heat.configured && (
                  <HeatLayerRow
                    enabled={heat.enabled}
                    set={heat.set}
                    refreshing={heat.refreshing}
                    clockBehind={heat.clockBehind}
                    reading={heat.reading}
                    now={Date.now()}
                    onToggle={heat.toggle}
                    onRefresh={heat.refresh}
                  />
                )
              }
              gridOn={gridOn}
              onToggleGrid={handleToggleGrid}
              basemap={basemap}
              satelliteOk={satelliteOk}
              onSetBasemap={chooseBasemap}
              onClose={() => setLayersOpen(false)}
              builtIn={
                <ReferenceLayers
                  groups={reference.groups}
                  onToggleGroup={(name) => {
                    closeReferencePin()
                    reference.toggleGroup(name)
                  }}
                  onTogglePack={(id) => {
                    closeReferencePin()
                    reference.togglePack(id)
                  }}
                  onFocusPack={(id) => {
                    const bounds = reference.bounds(id)
                    if (!bounds) return
                    setLayersOpen(false)
                    setFocusRequest({ id: '', nonce: Date.now(), bounds })
                  }}
                  onSharePack={reference.share}
                  onShown={reference.retry}
                />
              }
              crew={
                crew.session &&
                crew.ui && (
                  <crew.ui.CrewLayerSection
                    session={crew.session}
                    trackName={(featureId) => userFeatures.find((f) => f.id === featureId)?.name}
                    onOpenTrack={(id) => {
                      setLayersOpen(false)
                      const shown = crew.snap?.drawn.find((d) => d.item.id === id)
                      const bounds = shown ? boundsOfPositions(shown.track.legs.flat()) : null
                      if (bounds) setFocusRequest({ id: '', nonce: Date.now(), bounds })
                      setEditingId(`${CREW_PREFIX}${id}`)
                    }}
                  />
                )
              }
              hasMyData={layers.length > 0}
              myData={
                layers.length > 0 && (
                  <LayerTree
                    layers={layers}
                    features={userFeatures}
                    hiddenLayerIds={hiddenLayers}
                    onToggleLayer={handleToggleLayer}
                    onEditLayer={(id) => {
                      setLayersOpen(false)
                      setEditingId(null)
                      setEditingLayerId(id)
                    }}
                    onShareLayer={handleShareLayer}
                    onFocusLayer={(id) => {
                      setLayersOpen(false)
                      focusLayer(id)
                    }}
                    onEditFeature={(id) => {
                      setLayersOpen(false)
                      setEditingLayerId(null)
                      openInEditId.current = id
                      setEditingId(id)
                    }}
                    onFocusFeature={(id) => {
                      setLayersOpen(false)
                      focusOverlay(id)
                    }}
                    onNewLayer={() => {
                      setLayersOpen(false)
                      setEditingId(null)
                      handleNewLayer()
                    }}
                    onExport={() => {
                      setLayersOpen(false)
                      setExportLayerIds(layers.filter((l) => !hiddenLayers.has(l.id)).map((l) => l.id))
                    }}
                  />
                )
              }
            />
          </div>
        )}

        {sendAreaOpen && sendAreaLayers && (
          <SendAreaSheet
            map={mainMap}
            layers={sendAreaLayers}
            basemap={basemap}
            onClose={() => setSendAreaOpen(false)}
            onNotify={showToast}
          />
        )}

        {viewer.screen === 'list' && (
          <MyMaps
            ownerId={maps.ownerId}
            maps={maps.maps}
            currentFolder={maps.defaultFolder}
            storageBackend={maps.storageBackend}
            current={viewer.choice}
            basemap={basemap}
            satelliteOk={satelliteOk}
            onSetBasemap={chooseBasemap}
            onOpen={viewer.open}
            myData={{ features: userFeatures.length, layers: layers.length }}
            onImportFiles={() => fileInputRef.current?.click()}
            onScanQr={() => setScanning(true)}
            onImportUrl={handleLinkImport}
            onUpdate={maps.updateMap}
            onRemove={maps.removeMap}
            readOriginal={maps.readOriginal}
            onShare={maps.shareFile}
            onSharpen={maps.sharpen}
            homeWaiting={crew.appWaiting}
            // A track records on behind this list: said at the top, one tap back to the map.
            track={track.phase === 'idle' ? null : { phase: track.phase, recovered: track.recovered, distanceM: trackNow.distanceM }}
            onBackToTrack={viewer.showMap}
            onOfflineAreas={() => {
              viewer.open({ kind: 'base' })
              setOfflineNonce((n) => n + 1)
            }}
          />
        )}

        {shownBarSheet === 'more' && (
          <BarSheet
            title="More tools"
            rows={moreRows({
              download,
              unsaved: unsavedMark,
              gpsTools: gpsTools.tools,
              actions: {
                pin: () => {
                  setMeasuring(false)
                  setPinMode(true)
                },
                offline: () => setOfflineNonce((n) => n + 1),
                import: () => fileInputRef.current?.click(),
                sendArea: () => {
                  setPinMode(false)
                  setMeasuring(false)
                  setSendAreaOpen(true)
                },
                settings: () => setSettingsOpen(true),
              },
            }).map(closingFirst)}
            onClose={() => setBarSheet(null)}
          />
        )}

        {shownBarSheet === 'track' && (
          <BarSheet
            title="Track"
            status={
              <>
                {track.phase === 'recording' && <span className="rec-dot" />}
                {track.phase === 'recording'
                  ? 'Recording'
                  : track.recovered
                    ? 'Not finished'
                    : track.phase === 'paused'
                      ? 'Paused'
                      : 'Stopped'}
                {' · '}
                {formatDistance(trackNow.distanceM)} · {formatDuration(trackTimeMs)}
              </>
            }
            rows={trackRows(
              track.phase,
              {
                start: track.start,
                pause: track.pause,
                resume: track.resume,
                stop: track.stop,
                saveLine: () => handleSaveTrack('line'),
                saveArea: () => handleSaveTrack('area'),
                discard: track.askDiscard,
              },
              track.points.length,
              { discardArmed: track.discardArmed, recovered: track.recovered, saving: trackSaving },
            ).map(closingFirst)}
            onClose={() => setBarSheet(null)}
          />
        )}

        {navTools.view}
        {/* In the map's frame, so that on its side it covers the bar's rail from top to bottom. */}
        {markTools.view}
      </div>

      {scanning && (
        <QrScanner
          onResult={handleQrResult}
          onFile={(file) => {
            // Sent from another phone's Send by QR screen: imported like a picked file.
            setScanning(false)
            handleFiles([file])
          }}
          onClose={() => setScanning(false)}
          onError={(m) => showToast(m, true)}
        />
      )}

      {track.phase !== 'idle' &&
        (() => {
          const stats = trackNow
          const recording = track.phase === 'recording'
          // Brought back after Maps closed: carry on, save or discard.
          const offered = track.recovered && track.phase === 'paused'
          return (
            <div className="track-chip">
              {track.recovered && (
                <div className="track-note">
                  {offered
                    ? `This track wasn't finished when Maps closed${startedLabel(track.startedAt)}. Carry on, save it or discard it.`
                    : `This track wasn't saved when Maps closed${startedLabel(track.startedAt)}. Save it or discard it.`}
                </div>
              )}
              <span className="readout">
                {recording && <span className="rec-dot" />}
                {track.phase === 'paused' && !offered && 'Paused · '}
                {formatDistance(stats.distanceM)} · {formatDuration(trackTimeMs)}
                {stats.avgSpeedKmh > 0 && ` · ${formatSpeed(stats.avgSpeedKmh / 3.6)}`}
                {track.phase === 'review' &&
                  formatPace(stats.durationMs, stats.distanceM) &&
                  ` · ${formatPace(stats.durationMs, stats.distanceM)}`}
                {stats.elevGainM != null && ` · +${formatAltitude(stats.elevGainM)}`}
              </span>
              {recording && (
                <button className="btn" onClick={track.pause}>
                  ⏸ Pause
                </button>
              )}
              {track.phase === 'paused' && (
                <button className="btn" onClick={track.resume} disabled={trackSaving}>
                  ▶ {offered ? 'Carry on' : 'Resume'}
                </button>
              )}
              {(recording || (track.phase === 'paused' && !offered)) && (
                <button className="btn" onClick={track.stop}>
                  ⏹ Stop
                </button>
              )}
              {(track.phase === 'review' || offered) && (
                <button className="btn" disabled={trackSaving} onClick={() => handleSaveTrack('line')}>
                  {trackSaving ? 'Saving…' : 'Save track'}
                </button>
              )}
              {track.phase === 'review' && (
                <button
                  className="btn"
                  disabled={trackSaving || track.points.length < 3}
                  onClick={() => handleSaveTrack('area')}
                >
                  Save as area
                </button>
              )}
              {(track.phase === 'review' || offered) && (
                // Two taps, like deleting a layer: the first only asks.
                <button
                  className={`btn${track.discardArmed ? ' danger' : ''}`}
                  disabled={trackSaving}
                  onClick={track.askDiscard}
                >
                  {track.discardArmed ? 'Tap again to discard' : 'Discard'}
                </button>
              )}
              {recording && (
                <div className="track-note">Recording pauses while the phone is locked or Maps is in the background.</div>
              )}
              {!track.journalOk && (
                <div className="track-note warn">
                  Not stored on the phone just now: closing Maps may lose some of this track. The phone may be out of
                  space.
                </div>
              )}
            </div>
          )
        })()}

      {heatOpen != null &&
        heat.shown?.detections[heatOpen] &&
        (() => {
          const set = heat.shown!
          const d = set.detections[heatOpen]
          const position = [d.lon, d.lat]
          return (
            <HeatSheet
              detection={d}
              index={heatOpen}
              source={set.source}
              now={heat.now}
              navigation={navTools.pointActions('Heat detection', position)}
              onNavigate={() => {
                setHeatOpen(null)
                navTools.goToPoint('Heat detection', position)
              }}
              onClose={() => setHeatOpen(null)}
            />
          )
        })()}

      {editingId &&
        (() => {
          if (isCrewId(editingId)) {
            const id = crewShareId(editingId)
            const drawn = crew.snap?.drawn.find((d) => d.item.id === id)
            if (drawn && crew.ui) return <crew.ui.CrewTrackSheet drawn={drawn} onClose={() => setEditingId(null)} />
            const mark = crew.snap?.drawnMarks.find((d) => d.item.id === id)
            return mark && crew.ui ? (
              <crew.ui.CrewMarkSheet
                drawn={mark}
                session={crew.session ?? undefined}
                onClose={() => setEditingId(null)}
              />
            ) : null
          }
          const builtIn = reference.feature(editingId)
          if (builtIn) {
            return (
              <ReferencePinSheet
                feature={builtIn}
                pack={reference.pack(builtIn.packId)}
                navigation={navTools.pointActions(builtIn.name, builtIn.coordinates)}
                onNavigate={() => {
                  setEditingId(null)
                  navTools.goToPoint(builtIn.name, builtIn.coordinates)
                }}
                onCopy={() => copyReferencePin(builtIn)}
                onClose={() => setEditingId(null)}
              />
            )
          }
          const feature = userFeatures.find((f) => f.id === editingId)
          return feature ? (
            <FeatureSheet
              feature={feature}
              layers={layers}
              startInEdit={openInEditId.current === feature.id}
              navigation={navTools.featureActions(feature)}
              onEnsureLayer={ensureLayer}
              photos={photos}
              onAddPhotos={handleAddPhotos}
              onDeletePhoto={handleDeletePhoto}
              onChange={handleFeatureChange}
              unsaved={unsavedIds.has(feature.id)}
              onSaveAgain={() => saveFeatureAgain(feature.id)}
              onDelete={deleteFromSheet}
              onNavigate={(id) => {
                setEditingId(null)
                setNavTargetId(id)
              }}
              onClose={() => setEditingId(null)}
              crew={(() => {
                const view = crew.viewFor(feature)
                return view && crew.session && crew.ui ? (
                  <crew.ui.CrewShareSection feature={feature} view={view} session={crew.session} status={crew.snap?.status ?? null} />
                ) : undefined
              })()}
            />
          ) : null
        })()}

      {editingLayerId &&
        (() => {
          const layer = layers.find((l) => l.id === editingLayerId)
          if (!layer) return null
          const ids = subtreeIds(layers, layer.id)
          return (
            <LayerSheet
              layer={layer}
              layers={layers}
              featureCount={userFeatures.filter((f) => ids.has(f.layerId)).length}
              ownFeatures={userFeatures.filter((f) => f.layerId === layer.id)}
              onChange={handleLayerChange}
              onRenameField={handleRenameField}
              onDelete={handleDeleteLayer}
              onClose={() => setEditingLayerId(null)}
            />
          )
        })()}

      {exportLayerIds && (
        <ExportSheet
          layers={layers}
          features={userFeatures}
          initialLayerIds={exportLayerIds}
          busy={exporting}
          onExport={handleExport}
          onSendByQr={(opts) => handleExport(opts, true)}
          onClose={() => setExportLayerIds(null)}
        />
      )}
      {qrSendFile && <QrSendSheet file={qrSendFile} onClose={() => setQrSendFile(null)} />}

      {settingsOpen && (
        <div className="feature-sheet settings-sheet">
          <div className="sheet-header">
            <span className="kind-icon">⚙</span>
            <span className="sheet-title">Profile and settings</span>
            <button className="btn" onClick={() => setSettingsOpen(false)}>
              Done
            </button>
          </div>
          <div className="sheet-scroll">
            <div className="settings-fields">
              <label>
                Callsign
                <input
                  value={profile.callsign}
                  placeholder="e.g. 2P14"
                  onChange={(e) => {
                    const next = { ...profile, callsign: e.target.value.trim() }
                    setProfile(next)
                    saveProfile(next)
                  }}
                />
              </label>
              <label>
                Fire number
                <input
                  value={profile.fireNumber}
                  placeholder="e.g. K61067"
                  onChange={(e) => {
                    const next = { ...profile, fireNumber: e.target.value.trim() }
                    setProfile(next)
                    saveProfile(next)
                  }}
                />
              </label>
            </div>
            <HandOffHint />
            <div className="settings-hint">
              {conventionActive()
                ? `New features will be auto-named like: ${buildConventionName('Edge')}`
                : 'Set a callsign and/or fire number to auto-name features the BCWS way (What_When_Where_Who).'}
            </div>
            <DisplaySettings />
            <UnitsSettings />
            <NavigationSettings />
            <AboutSettings />
            {/* Which build this phone has, for support (build/build-info.ts). */}
            <div className="settings-hint settings-version">{versionLine()}</div>
          </div>
        </div>
      )}

      {maps.pendingPick && (
        <PagePicker request={maps.pendingPick.request} onDone={maps.pendingPick.resolve} />
      )}
      {maps.importStatus && !maps.pendingPick && <ImportChip status={maps.importStatus} />}

      {gpsTools.view}

      {shownAsk && crew.session && crew.ui && (
        // Keyed by the ask: one that comes next is a new sheet, never this one changed under a finger.
        <crew.ui.CrewImportAskSheet
          key={shownAsk.n}
          session={crew.session}
          ask={shownAsk.ask}
          onDone={(said) => {
            importAsks.answered(shownAsk.n)
            if (said) showToast(said.text, said.error)
          }}
        />
      )}

      {toast && (
        <div
          className={`toast${toast.isError ? ' error' : ''}${toast.action ? ' has-action' : ''}`}
          role={toast.isError ? 'alert' : 'status'}
        >
          <span>{toast.message}</span>
          {toast.action && (
            <button type="button" className="btn toast-action" onClick={toast.action.run}>
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

/** " (started 14:32)", or " (started Tue 14:32)" on another day; "" if unknown. */
function startedLabel(at: number): string {
  if (!at) return ''
  const when = new Date(at)
  const time = when.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  const sameDay = when.toDateString() === new Date().toDateString()
  return ` (started ${sameDay ? '' : `${when.toLocaleDateString([], { weekday: 'short' })} `}${time})`
}

/** In the crew app: the call sign and fire number it handed over, which names use
 * instead of the fields above (src/lib/naming.ts, namingProfile). */
function HandOffHint() {
  const { callSign, fireNumber } = readMapsContext()
  if (!callSign && !fireNumber) return null
  const parts = [callSign && `call sign ${callSign}`, fireNumber && `fire ${fireNumber}`].filter(Boolean)
  return (
    <div className="settings-hint">
      From the crew app: {parts.join(', ')}. Names use these over the fields above.
    </div>
  )
}
