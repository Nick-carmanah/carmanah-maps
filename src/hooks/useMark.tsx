import { useCallback, useEffect, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import type { Position } from 'geojson'
import MarkSheet from '../components/MarkSheet'
import type { UserFeature } from '../lib/features'
import type { Layer } from '../lib/layers'
import { LOCATION_HELP_LAYER, type LocateState } from '../map/locate'
import {
  emptyLayersToDrop,
  lastTypeStored,
  locationStatus,
  markedPin,
  markHeadline,
  markOffer,
  markSubline,
  markTypes,
  placeMark,
  PLAIN_PIN,
  readLastType,
  restoreLastType,
  retypedPin,
  tapIsMeant,
  writeLastType,
  type MarkOffer,
  type MarkPlacement,
  type MarkType,
} from '../lib/mark'
import { MAP_SCREEN_LAYER, MEASURE_LAYER } from '../lib/toolbar'
import { buildConventionName, conventionActive } from '../lib/naming'
import { pathLengthMeters } from '../lib/measure'
import { fixAgeMs, lastFix, positionDenied, positionWatching } from '../lib/position'
import { deletePhoto, savePhoto } from '../lib/store'
import { newId } from '../lib/compat'
import { formatDistance } from '../lib/units'
import { closeLayers, useBackLayer, useLayerOpens } from './useBackLayer'
import { useNow } from './useGpsFix'
import { useUnitSettings } from './useUnitSettings'
import { lowerFirst, plainError } from '../lib/plain-errors'
import { crosshairGround, TOO_CLOSE_SAID } from '../map/ground-under-crosshair'

export interface MarkDeps {
  map: MlMap | null
  /** The Locate button's state. */
  locate: LocateState
  features: UserFeature[]
  /** The layers as they are this instant (one made a moment ago included). */
  getLayers: () => Layer[]
  /** Id of the user's top-level layer with this name, made if needed. */
  ensureLayer: (name: string) => string
  /** Put a new feature in My data and in storage. */
  addFeature: (feature: UserFeature) => Promise<void>
  changeFeature: (feature: UserFeature) => void
  /** Take a feature away, with its photos. */
  removeFeature: (id: string) => Promise<void>
  removeLayers: (ids: string[]) => void
  /** Draw a hidden layer again. */
  showLayer: (id: string) => void
  /** Open the full pin form. */
  onEdit: (id: string) => void
  /** Turn location on, or show how when it is refused. Never turns it off. */
  onLocate: () => void
  /**
   * A pin is about to be marked, and every sheet that was open has been asked
   * to close: end what else the mark replaces (pin mode). Not called for a
   * tap that marks nothing.
   */
  beforeMark?: () => void
  notify: (message: string, isError?: boolean) => void
}

interface Marking {
  /** The pin just saved. */
  id: string
  placement: MarkPlacement
  /** Its type now ('' = a plain pin). */
  type: string
  how: 'new' | 'chosen' | 'remembered'
  /** The type that was remembered before this mark, as stored: Undo puts it back. */
  lastTypeBefore: string | null
}

/** The Mark sheet's back layer (hooks/useBackLayer.ts). */
const MARK_LAYER = 'mark'

/**
 * What a mark leaves open, of all that Android's Back would close: the map
 * screen itself, a drawing being measured (a tap on the bar never puts one
 * away), this sheet and the steps for turning location on. Everything else
 * is a sheet over the map, and makes way.
 */
const STAYS_OPEN: (string | undefined)[] = [MAP_SCREEN_LAYER, MEASURE_LAYER, MARK_LAYER, LOCATION_HELP_LAYER]
const staysOpen = (kind?: string) => STAYS_OPEN.includes(kind)

/**
 * A pin filed in a hidden layer is saved and not drawn. With one tap and no
 * form, nothing would say so: the layer is shown again, and that is said.
 */
function showItsLayer(d: MarkDeps, layerId: string) {
  // (Mark's layers are top-level ones: none is hidden by a parent.)
  const layer = d.getLayers().find((l) => l.id === layerId)
  if (!layer || layer.visible) return
  d.showLayer(layerId)
  d.notify(`“${layer.name}” was hidden. It is shown again so you can see the pin.`)
}

const convention = () => (conventionActive() ? buildConventionName : undefined)

function crosshairNow(map: MlMap | null): Position | null {
  return map ? crosshairGround(map) : null
}

/**
 * Where a pin marked this instant would go. Null with no map yet, and where
 * it would go to the crosshair while nothing of the ground under it can be
 * given (3D, zoomed in close): a good fix still marks where you are.
 */
function placeNow(d: MarkDeps): MarkPlacement | null {
  if (!d.map) return null
  const crosshair = crosshairNow(d.map)
  const placement = placeMark({
    crosshair: crosshair ?? NO_CROSSHAIR,
    fix: lastFix(),
    ageMs: fixAgeMs(),
    location: locationStatus(d.locate, positionWatching(), positionDenied()),
  })
  return crosshair || placement.at === 'gps' ? placement : null
}

/** Stands in for a crosshair with no position: placeMark only carries it into a placement at the crosshair, which is not used. */
const NO_CROSSHAIR: Position = [Number.NaN, Number.NaN]

/**
 * How far the crosshair is from the pin now. Nothing while the map follows
 * the phone: the crosshair is the blue dot then, though the map may be a
 * step behind on its way there.
 */
function crosshairAwayM(d: MarkDeps, pin: UserFeature): number {
  const crosshair = crosshairNow(d.map)
  if (!crosshair || d.locate === 'following') return 0
  return pathLengthMeters([crosshair, (pin.coordinates as Position).slice(0, 2)])
}

/** What the sheet can still do about where the pin is, this instant. */
function offerNow(d: MarkDeps, marking: Marking, pin: UserFeature) {
  const live = placeNow(d)
  return live ? { live, offer: markOffer(marking.placement, live, crosshairAwayM(d, pin)) } : null
}

/**
 * The sheet, looking again each second at what it can offer (a position may
 * come in, or the map be moved, while it is open). The tick is in here so
 * that only the sheet is drawn again, not the whole app.
 */
function LiveMarkSheet({
  depsRef,
  marking,
  pin,
  photos,
  handlers,
}: {
  depsRef: MutableRefObject<MarkDeps>
  marking: Marking
  pin: UserFeature
  photos: { id: string; url: string }[]
  handlers: {
    onType: (type: MarkType) => void
    onOffer: (shown: MarkOffer) => void
    onUndo: () => void
    onPhotos: (files: FileList) => void
    onEdit: () => void
    onDone: () => void
    meant: () => boolean
  }
}) {
  useUnitSettings() // the headline's distance follows the unit settings
  useNow(true, 1000)
  const types = markTypes()
  const type = types.find((t) => t.key === marking.type) ?? PLAIN_PIN
  return (
    <MarkSheet
      headline={markHeadline(marking.placement, formatDistance)}
      subline={markSubline(pin, type, marking.how)}
      types={types}
      current={marking.type}
      offer={offerNow(depsRef.current, marking, pin)?.offer ?? null}
      photos={photos}
      {...handlers}
    />
  )
}

/**
 * Mark: one tap on the bar saves a pin, then the sheet asks what it is
 * (lib/mark.ts has the rules). Returns the button's action and the sheet, so
 * App only lists them.
 *
 * Mark never moves the map. The sheet takes the bottom of the screen and the
 * map is drawn in the part above it (toolbar.css), so a pin marked at the
 * crosshair is still under the crosshair, and the coordinate bar still reads
 * the pin's position, while the sheet is open and after it closes.
 */
export function useMark(deps: MarkDeps): {
  mark: () => void
  view: ReactNode
  /** The sheet is up. */
  open: boolean
  /** Put the sheet away; the pin stays. */
  close: () => void
  /**
   * Is a tap on the bar a choice? Not for a moment after Undo or Done: they
   * were where the bar is now, and a double tap's second touch lands on it.
   */
  barTapMeant: () => boolean
  /** The pin the sheet is open on, still being made; null with no sheet. */
  pinId: string | null
} {
  const depsRef = useRef(deps)
  depsRef.current = deps
  const [marking, setMarkingState] = useState<Marking | null>(null)
  const markingRef = useRef<Marking | null>(null)
  const setMarking = useCallback((next: Marking | null) => {
    markingRef.current = next
    setMarkingState(next)
  }, [])
  const [photos, setPhotos] = useState<{ id: string; url: string }[]>([])
  const busyRef = useRef(false)
  /** When the last pin was saved and its sheet opened (lib/mark.ts, MARK_SETTLE_MS). */
  const markedAtRef = useRef(0)
  const meant = useCallback(() => tapIsMeant(markedAtRef.current, Date.now()), [])
  /**
   * When Undo or Done last put the sheet away under the finger. The bar comes
   * back in the sheet's place, with Mark where Undo was: for MARK_SETTLE_MS a
   * tap on it is the second touch of a double tap, not a new mark.
   */
  const closedAtRef = useRef(0)
  const barTapMeant = useCallback(() => tapIsMeant(closedAtRef.current, Date.now()), [])
  /** Pins undone while a photo for them was still being saved. */
  const undoneRef = useRef(new Set<string>())
  /** Layers Mark made, and the pin each was made for. */
  const madeForRef = useRef(new Map<string, string>())
  /** The pin being saved right now and the layer it goes in: `features` doesn't have it yet. */
  const arrivingRef = useRef<{ layerId: string; pinId: string } | null>(null)

  const close = useCallback(() => setMarking(null), [setMarking])
  // Android's back button means Done: the pin is saved already.
  useBackLayer(marking != null, close, MARK_LAYER)
  // Whatever else opens over the map (the search sheet, the scanner, Layers,
  // a pin's own sheet: each is a back layer) puts this sheet away; the pin is
  // saved already. Not the steps for turning location on: this sheet opens
  // those itself, and is still wanted afterwards.
  useLayerOpens(marking != null, (kind) => {
    if (kind !== MARK_LAYER && kind !== LOCATION_HELP_LAYER) close()
  })

  // The thumbnails belong to one mark.
  const markingId = marking?.id ?? null
  useEffect(() => {
    if (!markingId) return
    return () =>
      setPhotos((prev) => {
        prev.forEach((p) => URL.revokeObjectURL(p.url))
        return []
      })
  }, [markingId])

  // The pin was deleted from somewhere else (its layer, say): nothing left to
  // ask about, and the sheet's place (the bar, Back) is given up.
  const pin = marking ? deps.features.find((f) => f.id === marking.id) : undefined
  const seenRef = useRef<string | null>(null)
  useEffect(() => {
    if (!marking) {
      seenRef.current = null
    } else if (pin) {
      seenRef.current = marking.id
    } else if (seenRef.current === marking.id) {
      setMarking(null)
    }
  }, [marking, pin, setMarking])

  // A layer Mark made for a pin goes again when that pin leaves it and
  // nothing else is in it: another type chosen (here, or later in the pin's
  // own form), the pin undone or deleted. Trying the buttons leaves no empty
  // layers behind.
  const features = deps.features
  useEffect(() => {
    // The pin that was being saved is here: it counts like any other from now on.
    const arriving = arrivingRef.current
    if (arriving && features.some((f) => f.id === arriving.pinId)) arrivingRef.current = null
    const made = madeForRef.current
    if (!made.size) return
    const left: string[] = []
    for (const [layerId, pinId] of [...made]) {
      if (features.some((f) => f.id === pinId && f.layerId === layerId)) continue
      // Its pin has left, but the next one is on its way in (Undo, then Mark
      // again at once): the layer is that pin's now, not an empty one.
      const next = arrivingRef.current
      if (next && next.layerId === layerId) {
        made.set(layerId, next.pinId)
        continue
      }
      made.delete(layerId)
      left.push(layerId)
    }
    const d = depsRef.current
    const drop = emptyLayersToDrop(left, d.getLayers(), features)
    if (drop.length) d.removeLayers(drop)
  }, [features])

  const mark = useCallback(async () => {
    const d = depsRef.current
    const now = Date.now()
    // A double tap is one mark: its second touch saves no second pin on the
    // same spot, and touches nothing that is open either. Nor does the
    // second touch of a double tap on Undo or Done, which lands here.
    if (busyRef.current || !tapIsMeant(markedAtRef.current, now) || !tapIsMeant(closedAtRef.current, now)) return
    if (!placeNow(d)) {
      // No map yet, or a pin for the crosshair with (in 3D, zoomed in close) nothing of the ground under it: no pin.
      d.notify(d.map ? TOO_CLOSE_SAID : 'The map is still loading. Try again in a moment.', true)
      return
    }
    busyRef.current = true
    // Whatever is open over the map makes way first: with two sheets up
    // there is no map left to see the pin on. (The sheet hears of what opens
    // after it; this is for what was open before.)
    closeLayers(staysOpen)
    d.beforeMark?.()
    const lastTypeBefore = lastTypeStored()
    const before = new Set(d.getLayers().map((l) => l.id))
    let layerId: string | null = null
    const pinId = newId()
    try {
      // Read only now: the search sheet puts the map back where it was as it
      // closes, and the pin goes under the crosshair as it is left.
      const placement = placeNow(d)
      if (!placement) return
      // A row of the same thing: the next one starts as the last type chosen.
      const type = markTypes().find((t) => t.key === readLastType(now)) ?? PLAIN_PIN
      layerId = d.ensureLayer(type.layer)
      const feature = markedPin({
        id: pinId,
        position: placement.position,
        type,
        layer: d.getLayers().find((l) => l.id === layerId),
        layerId,
        taken: d.features.map((f) => f.name),
        convention: convention(),
        now,
      })
      arrivingRef.current = { layerId, pinId }
      await d.addFeature(feature)
      showItsLayer(d, layerId)
      if (!before.has(layerId)) madeForRef.current.set(layerId, feature.id)
      if (type.key) writeLastType(type.key, now)
      markedAtRef.current = Date.now()
      setMarking({
        id: feature.id,
        placement,
        type: type.key,
        how: type.key ? 'remembered' : 'new',
        lastTypeBefore,
      })
    } catch (err) {
      // Nothing was saved: a layer made for it, or kept for it, doesn't stay behind.
      if (arrivingRef.current?.pinId === pinId) arrivingRef.current = null
      const keptFor = !!layerId && madeForRef.current.get(layerId) === pinId
      if (layerId && keptFor) madeForRef.current.delete(layerId)
      if (layerId && (keptFor || !before.has(layerId))) {
        const drop = emptyLayersToDrop([layerId], d.getLayers(), depsRef.current.features)
        if (drop.length) d.removeLayers(drop)
      }
      d.notify(`Could not save the pin: ${lowerFirst(plainError(err))}`, true)
    } finally {
      busyRef.current = false
    }
  }, [setMarking])

  const choose = useCallback(
    (type: MarkType) => {
      const d = depsRef.current
      const m = markingRef.current
      const current = m && d.features.find((f) => f.id === m.id)
      if (!m || !current) return
      const now = Date.now()
      writeLastType(type.key, now)
      if (type.key === m.type) {
        setMarking({ ...m, how: 'chosen' })
        return
      }
      const before = new Set(d.getLayers().map((l) => l.id))
      const next = retypedPin(current, type, {
        getLayers: d.getLayers,
        layerFor: d.ensureLayer,
        taken: d.features.filter((f) => f.id !== current.id).map((f) => f.name),
        convention: convention(),
        now,
      })
      if (!before.has(next.layerId)) madeForRef.current.set(next.layerId, next.id)
      d.changeFeature(next)
      showItsLayer(d, next.layerId)
      setMarking({ ...m, type: type.key, how: 'chosen' })
    },
    [setMarking],
  )

  const undo = useCallback(async () => {
    const d = depsRef.current
    const m = markingRef.current
    if (!m) return
    undoneRef.current.add(m.id)
    closedAtRef.current = Date.now()
    setMarking(null)
    // The mark that is taken back doesn't choose the next one's type.
    restoreLastType(m.lastTypeBefore)
    try {
      await d.removeFeature(m.id)
      d.notify('Undone: that pin is gone.')
    } catch (err) {
      d.notify(`Could not undo: ${lowerFirst(plainError(err))}`, true)
    }
  }, [setMarking])

  const addPhotos = useCallback(async (files: FileList) => {
    const m = markingRef.current
    if (!m) return
    for (const file of Array.from(files)) {
      const photo = { id: newId(), featureId: m.id, blob: file, createdAt: Date.now() }
      try {
        await savePhoto(photo)
      } catch (err) {
        depsRef.current.notify(`Could not save the photo: ${lowerFirst(plainError(err))}`, true)
        continue
      }
      // Undone while the photo was being saved: it goes with its pin.
      if (undoneRef.current.has(m.id)) await deletePhoto(photo.id).catch(() => {})
      else if (markingRef.current?.id === m.id)
        setPhotos((prev) => [...prev, { id: photo.id, url: URL.createObjectURL(file) }])
    }
  }, [])

  const edit = useCallback(() => {
    const m = markingRef.current
    if (!m) return
    setMarking(null)
    depsRef.current.onEdit(m.id)
  }, [setMarking])

  const done = useCallback(() => {
    closedAtRef.current = Date.now()
    setMarking(null)
  }, [setMarking])

  const takeOffer = useCallback((shown: MarkOffer) => {
    const d = depsRef.current
    const m = markingRef.current
    const current = m && d.features.find((f) => f.id === m.id)
    if (!m || !current) return
    const now = offerNow(d, m, current)
    // The button is drawn once a second. What it said may no longer be
    // possible (the position has gone old): a tap that does nothing looks
    // like a broken button, so say why.
    if (!now || now.offer !== shown) {
      d.notify(
        shown === 'move-to-gps'
          ? 'The phone has no good position right now. The pin stays where it is.'
          : 'That changed as you tapped. The pin stays where it is.',
      )
      return
    }
    const moveTo = (position: Position, placement: MarkPlacement) => {
      d.changeFeature({ ...current, coordinates: position, updatedAt: Date.now() })
      setMarking({ ...m, placement: { ...placement, position, moved: true } })
    }
    // The crosshair as it is now: the map has not been moved by Mark, only by hand.
    const crosshair = crosshairNow(d.map)
    if (now.offer === 'turn-on' || now.offer === 'how-to') d.onLocate()
    else if (now.offer === 'move-to-gps') moveTo(now.live.position, now.live)
    else if (now.offer === 'move-to-crosshair' && crosshair)
      moveTo(crosshair, { ...now.live, at: 'crosshair', reason: 'off' })
  }, [setMarking])

  const view =
    marking && pin ? (
      <LiveMarkSheet
        // A new mark is a new sheet: its types start from the top, or at the type it was given.
        key={marking.id}
        depsRef={depsRef}
        marking={marking}
        pin={pin}
        photos={photos}
        handlers={{
          onType: choose,
          onOffer: takeOffer,
          onUndo: undo,
          onPhotos: addPhotos,
          onEdit: edit,
          onDone: done,
          meant,
        }}
      />
    ) : null
  /** The pin the sheet is open on: it isn't finished yet (a kind kept shared waits for it, src/lib/crew/kinds.ts). */
  const pinId = marking?.id ?? null
  return { mark, view, open: view != null, close, barTapMeant, pinId }
}
