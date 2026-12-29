import { useCallback, useEffect, useRef, useState } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import type { CrewSession, CrewSessionOptions, CrewSnapshot, ShareView } from '../lib/crew/session'
import { crewShareWanted } from '../lib/crew/wanted'
import { newId } from '../lib/compat'
import { EMBEDDED } from '../lib/embedded'
import type { UserFeature } from '../lib/features'
import { readOwnerPref, writeOwnerPref } from '../lib/storage/prefs'

/** This person's choice for the Crew layer on the map: on unless switched off. */
const LAYER_PREF = 'crew-layer'
/** Crew-mates' mark types (symbols) this person switched off on the map: a JSON list. */
const MARKS_OFF_PREF = 'crew-layer-marks-off'

function readMarksOff(): string[] {
  try {
    const list = JSON.parse(readOwnerPref(MARKS_OFF_PREF) ?? '[]') as unknown
    return Array.isArray(list) ? list.filter((k): k is string => typeof k === 'string').slice(0, 500) : []
  } catch {
    return []
  }
}

type CrewPage = typeof import('../lib/crew/page')

/**
 * What the session keeps, and where: everything of the person's own in their
 * own database (their share notes, the kinds they keep shared, and their
 * changes of a tree's condition, which must outlive the page), their layer
 * choices in their prefs.
 */
export function crewSessionOptions(page: Pick<CrewPage, 'ownerShareStore' | 'ownerKindStore' | 'ownerChangeStore'>): CrewSessionOptions {
  return {
    store: page.ownerShareStore,
    layerOn: readOwnerPref(LAYER_PREF) !== 'off',
    saveLayerOn: (on) => writeOwnerPref(LAYER_PREF, on ? 'on' : 'off'),
    marksOff: readMarksOff(),
    saveMarksOff: (off) => writeOwnerPref(MARKS_OFF_PREF, JSON.stringify(off)),
    kindStore: page.ownerKindStore,
    changeStore: page.ownerChangeStore,
    newId,
  }
}

/**
 * "Share with crew" on this page (src/lib/crew/session.ts). Until the crew
 * app's script has loaded and answered to the join, and for ever on the
 * website, an older crew app or a guest, `on` is false: no button, no layer,
 * no count anywhere.
 *
 * The sharing code is a chunk of its own (src/lib/crew/page.ts), loaded only
 * in the crew app's build (and the dev server) when the hand-off asks for
 * sharing: the website's build has none of it, and the map never waits on it.
 */
export function useCrew(map: MlMap | null) {
  const [ui, setUi] = useState<CrewPage | null>(null)
  const [session, setSession] = useState<CrewSession | null>(null)
  const [snap, setSnap] = useState<CrewSnapshot | null>(null)
  // The session once there is one, or null once it is known there is none (the website, a guest, no script, a broken install).
  const ready = useRef<{ promise: Promise<CrewSession | null>; done: (s: CrewSession | null) => void } | null>(null)
  if (!ready.current) {
    let done!: (s: CrewSession | null) => void
    const promise = new Promise<CrewSession | null>((resolve) => (done = resolve))
    ready.current = { promise, done }
  }

  useEffect(() => {
    let live = true
    let made: CrewSession | null = null
    const stops: Array<() => void> = []
    // Only an effect still live answers: one already cleaned up (React's Strict Mode runs each effect twice in development) never says "none" for the live one.
    const none = () => {
      if (live) ready.current?.done(null)
    }
    // Folded away at build time in the website's build, the import with it.
    if (EMBEDDED || import.meta.env.DEV) {
      if (crewShareWanted()) {
        void import('../lib/crew/page').then(async (page) => {
          // After the page has started: never in the way of the map opening.
          const bridge = await page.crewBridge()
          if (!live) return
          if (!bridge) return none()
          const s = new page.CrewSession(bridge, crewSessionOptions(page))
          made = s
          stops.push(s.subscribe(() => setSnap(s.state)))
          setUi(page)
          setSession(s)
          setSnap(s.state)
          const online = () => s.refresh('online')
          const visible = () => {
            if (document.visibilityState === 'visible') s.refresh('visible')
          }
          window.addEventListener('online', online)
          document.addEventListener('visibilitychange', visible)
          stops.push(
            () => window.removeEventListener('online', online),
            () => document.removeEventListener('visibilitychange', visible),
          )
          void s.start()
          ready.current?.done(s)
        }, () => {
          // The chunk didn't load (a broken install): no sharing, nothing else changes.
          none()
        })
      } else none()
    } else none()
    return () => {
      live = false
      for (const stop of stops) stop()
      made?.stop()
    }
  }, [])

  // The Crew layer on the map, under the person's own things.
  const drawn = snap?.drawn
  const drawnMarks = snap?.drawnMarks
  const ownSafe = snap?.ownSafe
  useEffect(() => {
    if (!map || !drawn || !ui) return
    return ui.drawCrewWhenReady(map, drawn, drawnMarks ?? [], ownSafe ?? [])
  }, [map, drawn, drawnMarks, ownSafe, ui])
  useEffect(() => {
    if (!map || !ui) return
    return () => ui.removeCrew(map)
  }, [map, ui])

  /** What a saved track's or a mark's sheet says about sharing it; null when it can't be shared here (a mark, when the crew app takes tracks only). */
  const viewFor = useCallback(
    (feature: UserFeature): ShareView | null =>
      session && snap && ui && (ui.isShareableTrack(feature) || (ui.isMark(feature) && (session.takesMarks || session.hasShareOf(feature.id))))
        ? session.view(feature)
        : null,
    // snap is here because the view changes with it.
    [session, snap, ui],
  )

  return {
    /** Sharing exists on this page. */
    on: !!session && !!snap,
    /** The sheets and the layer's rows, once the sharing code is here. */
    ui,
    session,
    snap,
    /** Things saved in the crew app and not sent yet: the count on ‹ Home. */
    appWaiting: snap?.status?.appWaiting ?? 0,
    viewFor,
    /** The session once the sharing code is here (an import at launch can come first), or null where there is no sharing. */
    whenReady: () => ready.current!.promise,
  }
}

export type Crew = ReturnType<typeof useCrew>
