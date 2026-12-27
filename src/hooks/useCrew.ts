import { useCallback, useEffect, useState } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import { crewBridge } from '../lib/crew/bridge'
import { CrewSession, type CrewSnapshot, type ShareView } from '../lib/crew/session'
import { ownerShareStore } from '../lib/crew/shares'
import { isShareableTrack } from '../lib/crew/item'
import { newId } from '../lib/compat'
import type { UserFeature } from '../lib/features'
import { readOwnerPref, writeOwnerPref } from '../lib/storage/prefs'
import { drawCrewWhenReady, removeCrew } from '../map/crew-layer'

/** This person's choice for the Crew layer on the map: on unless switched off. */
const LAYER_PREF = 'crew-layer'

/**
 * "Share with crew" on this page (src/lib/crew/session.ts). Until the crew
 * app's script has loaded and answered to the join, and for ever on the
 * website, an older crew app or a guest, `on` is false: no button, no layer,
 * no count anywhere.
 */
export function useCrew(map: MlMap | null) {
  const [session, setSession] = useState<CrewSession | null>(null)
  const [snap, setSnap] = useState<CrewSnapshot | null>(null)

  useEffect(() => {
    let live = true
    let made: CrewSession | null = null
    const stops: Array<() => void> = []
    // After the page has started: never in the way of the map opening.
    void crewBridge().then((bridge) => {
      if (!live || !bridge) return
      const s = new CrewSession(bridge, {
        store: ownerShareStore,
        layerOn: readOwnerPref(LAYER_PREF) !== 'off',
        saveLayerOn: (on) => writeOwnerPref(LAYER_PREF, on ? 'on' : 'off'),
        newId,
      })
      made = s
      stops.push(s.subscribe(() => setSnap(s.state)))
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
    })
    return () => {
      live = false
      for (const stop of stops) stop()
      made?.stop()
    }
  }, [])

  // The Crew layer on the map, under the person's own things.
  const drawn = snap?.drawn
  useEffect(() => {
    if (!map || !drawn) return
    return drawCrewWhenReady(map, drawn)
  }, [map, drawn])
  useEffect(() => {
    if (!map) return
    return () => removeCrew(map)
  }, [map])

  /** What a saved track's sheet says about sharing it; null when it can't be shared here. */
  const viewFor = useCallback(
    (feature: UserFeature): ShareView | null => (session && snap && isShareableTrack(feature) ? session.view(feature) : null),
    // snap is here because the view changes with it.
    [session, snap],
  )

  return {
    /** Sharing exists on this page. */
    on: !!session && !!snap,
    session,
    snap,
    /** Things saved in the crew app and not sent yet: the count on ‹ Home. */
    appWaiting: snap?.status?.appWaiting ?? 0,
    viewFor,
  }
}

export type Crew = ReturnType<typeof useCrew>
