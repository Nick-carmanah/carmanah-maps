import { Fragment, useEffect, useState } from 'react'
import type { Position } from 'geojson'
import { elevationAt } from '../lib/elevation'
import { featureDetails, recordedElevation, type UserFeature } from '../lib/features'
import { formatAltitude } from '../lib/units'
import { useUnitSettings } from '../hooks/useUnitSettings'

/**
 * The grey line under a feature's name in its sheet: a pin's coordinates (a
 * line's length, an area's size and perimeter), then elevation.
 *
 * A pin can have two elevations, and they are told apart when both show:
 * "recorded elev" is the one in the pin's own coordinates (from the imported
 * file or the GPS fix), "terrain elev" is read from the map's terrain tiles
 * at the pin (works offline in a saved area; roughly ±10 m in steep ground).
 * A pin with no recorded elevation shows the terrain's as plain "elev".
 */
export default function FeatureStatLine({ feature }: { feature: UserFeature }) {
  // Numbers follow the unit settings; re-render when they change.
  useUnitSettings()

  const pinKey = feature.kind === 'pin' ? (feature.coordinates as Position).slice(0, 2).join(',') : ''
  const [terrain, setTerrain] = useState<number | null>(null)
  useEffect(() => {
    setTerrain(null)
    if (!pinKey) return
    let live = true
    elevationAt(pinKey.split(',').map(Number)).then((m) => live && setTerrain(m))
    return () => {
      live = false
    }
  }, [pinKey])

  const recorded = recordedElevation(feature)
  const parts = [
    ...featureDetails(feature),
    recorded != null ? `recorded elev ${formatAltitude(recorded)}` : null,
    terrain != null ? `${recorded != null ? 'terrain elev' : 'elev'} ${formatAltitude(terrain)}` : null,
  ]
  return (
    <div className="sheet-stat">
      {parts.filter(Boolean).map((part, i) => (
        <Fragment key={i}>
          {i > 0 && ' · '}
          <span>{part}</span>
        </Fragment>
      ))}
    </div>
  )
}
