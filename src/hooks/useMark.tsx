import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import type { Position } from 'geojson'
import MarkSheet from '../components/MarkSheet'
import type { UserFeature } from '../lib/features'
import type { Layer } from '../lib/layers'
import type { LocateState } from '../map/locate'
import {
  emptyLayersToDrop,
  locationStatus,
  markedPin,
  markHeadline,
  markOffer,
  markSubline,
  markTypes,
  offsetIntoView,
  placeMark,
  PLAIN_PIN,
  readLastType,
  retypedPin,
  writeLastType,
  type MarkPlacement,
  type MarkType,
  tapIsMeant,
} from '../lib/mark'
import { buildConventionName, conventionActive } from '../lib/naming'
import { pathLengthMeters } from '../lib/measure'
import { lastFix, positionDenied, positionWatching } from '../lib/position'
import { deletePhoto, savePhoto } from '../lib/store'
import { newId } from '../lib/compat'
import { formatDistance } from '../lib/units'
import { useBackLayer } from './useBackLayer'
import { useNow } from './useGpsFix'
import { useUnitSettings } from './useUnitSettings'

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
  /** Open the full pin form. */
  onEdit: (id: string) => void
  /** What a tap on the Locate button does: turn location on, or show how. */
  onLocate: () => void
  notify: (message: string, isError?: boolean) => void
}

interface Marking {
  /** The pin just saved. */
  id: string
  placement: MarkPlacement
  /** Its type now ('' = a plain pin). */
  type: string
  how: 'new' | 'chosen' | 'remembered'
  /** Layers made for this pin, so they don't stay behind empty. */
  madeLayers: string[]
  /** Where the crosshair was when Mark was tapped (the map may have been moved to show the pin since). */
  crosshair: Position
}

const convention = () => (conventionActive() ? buildConventionName : undefined)

/** How far the crosshair was from where the pin went. */
const crosshairAway = (m: Marking) => pathLengthMeters([m.crosshair, m.placement.position])

function crosshairNow(map: MlMap | null): Position | null {
  const c = map?.getCenter()
  return c ? [c.lng, c.lat] : null
}

/**
 * Mark: one tap on the bar saves a pin, then the sheet asks what it is
 * (lib/mark.ts has the rules). Returns the button's action and the sheet, so
 * App only lists them.
 */
export function useMark(deps: MarkDeps): {
  mark: () => void
  view: ReactNode
  open: boolean
  /** Put the sheet away; the pin stays. */
  close: () => void
} {
  const depsRef = useRef(deps)
  depsRef.current = deps
  useUnitSettings() // the headline's distance follows the unit settings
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
  /** Pins undone while a photo for them was still being saved. */
  const undoneRef = useRef(new Set<string>())

  const sheetRef = useRef<HTMLDivElement>(null)
  const close = useCallback(() => setMarking(null), [setMarking])
  // Android's back button means Done: the pin is saved already.
  useBackLayer(marking != null, close)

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

  // The pin was deleted from somewhere else (its layer, say): nothing left to ask about.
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

  // The pin just marked is shown: when the sheet covers it, or it is off the
  // screen (marked where you are with the map looking elsewhere), the map
  // moves to put it in the part left clear. Not while the map is following
  // you: then the pin is the blue dot, and moving the map would stop that.
  const pinAt = pin ? (pin.coordinates as Position).slice(0, 2).join(',') : ''
  useEffect(() => {
    if (!markingId || !pinAt) return
    const frame = requestAnimationFrame(() => {
      const { map, locate } = depsRef.current
      const sheet = sheetRef.current
      if (!map || !sheet || locate === 'following') return
      const [lng, lat] = pinAt.split(',').map(Number)
      const box = map.getContainer().getBoundingClientRect()
      const s = sheet.getBoundingClientRect()
      // What is at the top of the map: the pin isn't put under it either.
      let top = 0
      const clearFrom = s.right - box.left < box.width - 80 ? s.right : box.left // beside the sheet, or above it
      for (const el of document.querySelectorAll('.coord-bar, .nav-panel, .track-chip')) {
        const r = el.getBoundingClientRect()
        if (r.height && r.right > clearFrom) top = Math.max(top, r.bottom - box.top)
      }
      const offset = offsetIntoView(
        { width: box.width, height: box.height },
        { left: s.left - box.left, top: s.top - box.top, right: s.right - box.left, bottom: s.bottom - box.top },
        map.project([lng, lat]),
        top,
      )
      // offset (not padding): padding would stay on the map and move the
      // crosshair readout off the crosshair.
      if (offset) map.easeTo({ center: [lng, lat], offset, duration: 300 })
    })
    return () => cancelAnimationFrame(frame)
  }, [markingId, pinAt])

  /** Where a pin marked this instant would go. */
  const placeNow = useCallback((now: number): MarkPlacement | null => {
    const d = depsRef.current
    const crosshair = crosshairNow(d.map)
    if (!crosshair) return null
    return placeMark({
      crosshair,
      fix: lastFix(),
      location: locationStatus(d.locate, positionWatching(), positionDenied()),
      now,
    })
  }, [])

  const mark = useCallback(async () => {
    const d = depsRef.current
    const now = Date.now()
    // A double tap is one mark, not two pins on the same spot.
    if (busyRef.current || !tapIsMeant(markedAtRef.current, now)) return
    const placement = placeNow(now)
    if (!placement) {
      d.notify('The map is still loading. Try again in a moment.', true)
      return
    }
    busyRef.current = true
    try {
      // A row of the same thing: the next one starts as the last type chosen.
      const type = markTypes().find((t) => t.key === readLastType(now)) ?? PLAIN_PIN
      const before = new Set(d.getLayers().map((l) => l.id))
      const layerId = d.ensureLayer(type.layer)
      const feature = markedPin({
        id: newId(),
        position: placement.position,
        type,
        layer: d.getLayers().find((l) => l.id === layerId),
        layerId,
        taken: d.features.map((f) => f.name),
        convention: convention(),
        now,
      })
      await d.addFeature(feature)
      if (type.key) writeLastType(type.key, now)
      markedAtRef.current = Date.now()
      setMarking({
        id: feature.id,
        placement,
        type: type.key,
        how: type.key ? 'remembered' : 'new',
        madeLayers: before.has(layerId) ? [] : [layerId],
        // While the map follows the phone the crosshair is the blue dot: one
        // place, though the map may be a step behind on its way there.
        crosshair:
          placement.at === 'gps' && d.locate === 'following'
            ? placement.position
            : (crosshairNow(d.map) ?? placement.position),
      })
    } catch (err) {
      d.notify(`Could not save the pin: ${(err as Error).message}`, true)
    } finally {
      busyRef.current = false
    }
  }, [placeNow, setMarking])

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
      d.changeFeature(next)
      const made = before.has(next.layerId) ? m.madeLayers : [...m.madeLayers, next.layerId]
      const drop = emptyLayersToDrop(
        made,
        d.getLayers(),
        d.features.map((f) => (f.id === next.id ? next : f)),
      )
      if (drop.length) d.removeLayers(drop)
      setMarking({ ...m, type: type.key, how: 'chosen', madeLayers: made.filter((id) => !drop.includes(id)) })
    },
    [setMarking],
  )

  const undo = useCallback(async () => {
    const d = depsRef.current
    const m = markingRef.current
    if (!m) return
    undoneRef.current.add(m.id)
    setMarking(null)
    try {
      await d.removeFeature(m.id)
      const drop = emptyLayersToDrop(
        m.madeLayers,
        d.getLayers(),
        depsRef.current.features.filter((f) => f.id !== m.id),
      )
      if (drop.length) d.removeLayers(drop)
      d.notify('Undone: that pin is gone.')
    } catch (err) {
      d.notify(`Could not undo: ${(err as Error).message}`, true)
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
        depsRef.current.notify(`Could not save the photo: ${(err as Error).message}`, true)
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

  // What the sheet can still do about where the pin is: looked at again each
  // second, because a position may come in while the sheet is open.
  const now = useNow(marking != null, 1000)
  const live = marking ? placeNow(now) : null
  const offer = marking && live ? markOffer(marking.placement, live, crosshairAway(marking)) : null

  const takeOffer = useCallback(() => {
    const d = depsRef.current
    const m = markingRef.current
    const current = m && d.features.find((f) => f.id === m.id)
    if (!m || !current) return
    const at = Date.now()
    const live = placeNow(at)
    if (!live) return
    const kind = markOffer(m.placement, live, crosshairAway(m))
    const moveTo = (position: Position, placement: MarkPlacement) => {
      d.changeFeature({ ...current, coordinates: position, updatedAt: at })
      setMarking({ ...m, placement: { ...placement, position, moved: true } })
    }
    if (kind === 'turn-on' || kind === 'how-to') d.onLocate()
    else if (kind === 'move-to-gps') moveTo(live.position, live)
    else if (kind === 'move-to-crosshair') moveTo(m.crosshair, { ...live, at: 'crosshair', reason: 'off' })
  }, [placeNow, setMarking])

  const types = markTypes()
  const type = types.find((t) => t.key === marking?.type) ?? PLAIN_PIN
  const view =
    marking && pin ? (
      <MarkSheet
        sheetRef={sheetRef}
        headline={markHeadline(marking.placement, formatDistance)}
        subline={markSubline(pin, type, marking.how)}
        types={types}
        current={marking.type}
        offer={offer}
        photos={photos}
        onType={choose}
        onOffer={takeOffer}
        onUndo={undo}
        onPhotos={addPhotos}
        onEdit={edit}
        onDone={close}
        meant={meant}
      />
    ) : null
  return { mark, view, open: marking != null, close }
}
