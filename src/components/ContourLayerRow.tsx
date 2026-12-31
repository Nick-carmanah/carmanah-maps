import type { Map as MlMap } from 'maplibre-gl'
import { useContourStatus } from '../hooks/useContourStatus'
import { useUnitSettings } from '../hooks/useUnitSettings'
import './ContourLayerRow.css'

interface ContourLayerRowProps {
  enabled: boolean
  onToggle: () => void
  /** The map, to say what is drawn in its view. */
  map: MlMap | null
  /** The base map showing; 'none' while a custom map is open on its own. */
  basemap: 'streets' | 'satellite' | 'none'
}

/**
 * "Contour lines" in Layers, under Basemap: the switch, and under it what is
 * on the map in this view: the step between lines at this zoom, in the
 * Altitude setting's unit, or why there are none (docs/contour-lines.md).
 */
export default function ContourLayerRow({ enabled, onToggle, map, basemap }: ContourLayerRowProps) {
  const unit = useUnitSettings().altitude
  const status = useContourStatus(map, enabled, basemap, unit)
  return (
    <div className="layer-row">
      <input type="checkbox" checked={enabled} onChange={onToggle} title="Show/hide contour lines" aria-label="Contour lines" />
      <span className="name">
        Contour lines
        <div className={`meta${status.warn ? ' contour-warn' : ''}`}>{status.line}</div>
      </span>
    </div>
  )
}
