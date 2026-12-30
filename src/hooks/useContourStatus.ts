import { useEffect, useState } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import { contourClient } from '../lib/contours/client'
import { contourStatus, type ContourStatus, type ViewBox } from '../lib/contours/status'
import type { HeightUnit } from '../lib/contours/steps'

/**
 * What the Contour lines row says about the view on the map
 * (src/lib/contours/status.ts), kept up as the map moves and as tiles of
 * lines are made. With the switch off nothing is listened to, and the
 * client that makes the lines is never asked for.
 */
export function useContourStatus(map: MlMap | null, on: boolean, basemap: 'streets' | 'satellite' | 'none', unit: HeightUnit): ContourStatus {
  const read = (): ContourStatus => {
    const watched = on && basemap !== 'none' && map
    const bounds = watched ? map.getBounds() : null
    return contourStatus({
      on,
      basemap,
      unit,
      view: watched && bounds ? { zoom: map.getZoom(), box: [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()] as ViewBox } : null,
      outcome: (tile) => (watched ? contourClient().outcome(tile) : undefined),
      online: typeof navigator === 'undefined' || navigator.onLine !== false,
    })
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
