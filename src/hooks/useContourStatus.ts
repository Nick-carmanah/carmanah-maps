import { useEffect, useState } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import { contourClient } from '../lib/contours/client'
import { contourStatus, type ContourStatus } from '../lib/contours/status'
import { CONTOUR_MIN_ZOOM, type HeightUnit } from '../lib/contours/steps'
import { contourParams, contourTilesInView } from '../map/contour-layers'

/**
 * What the Contour lines row says about the view on the map
 * (src/lib/contours/status.ts), kept up as the map moves and as tiles of
 * lines are made. The tiles counted are the ones MapLibre draws the view
 * from, at the steps the map's tiles are made with (src/map/contour-layers.ts).
 * With the switch off nothing is listened to, and the client that makes the
 * lines is never asked for.
 */
export function useContourStatus(map: MlMap | null, on: boolean, basemap: 'streets' | 'satellite' | 'none', unit: HeightUnit): ContourStatus {
  const read = (): ContourStatus => {
    const watched = on && basemap !== 'none' && map ? map : null
    let view = null
    if (watched) {
      const params = contourParams(watched, unit)
      const { tiles, far } = contourTilesInView(watched, params)
      view = { steps: watched.getZoom() >= CONTOUR_MIN_ZOOM ? params.steps : null, tiles, far }
      const steps = params.steps
      return contourStatus({
        on,
        basemap,
        unit,
        view,
        outcome: (tile) => contourClient().outcome({ tile, unit, steps }),
        online: typeof navigator === 'undefined' || navigator.onLine !== false,
      })
    }
    return contourStatus({ on, basemap, unit, view, outcome: () => undefined, online: true })
  }
  const [status, setStatus] = useState(read)
  useEffect(() => {
    setStatus(read())
    if (!on || basemap === 'none' || !map) return
    const update = () => setStatus(read())
    map.on('moveend', update)
    const unsubscribe = contourClient().subscribe(update)
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    return () => {
      map.off('moveend', update)
      unsubscribe()
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, on, basemap, unit])
  return status
}
