import { useState } from 'react'
import type { Position } from 'geojson'
import type { UserFeature } from '../lib/features'
import { formatCoord } from '../lib/coords'
import { useUnitSettings } from '../hooks/useUnitSettings'
import FeaturePicker from './FeaturePicker'
import { GOTO_LABELS } from '../lib/toolbar'

/**
 * The tool bar's Go to: find a place, and the ways to navigate to one. Each
 * choice is one big row (gloves).
 */
export default function NavSheet({
  features,
  hiddenLayerIds,
  crosshair,
  crosshairWhy,
  from,
  navigating,
  draftCount,
  onGoCrosshair,
  onGoCoordinates,
  onGoFeature,
  onFollowLine,
  onPlanRoute,
  onProject,
  onEnd,
  onClose,
}: {
  features: UserFeature[]
  hiddenLayerIds: Set<string>
  crosshair: Position | null
  /** Why there is no crosshair position, shown on its row (in 3D, too close to the ground). */
  crosshairWhy?: string
  /** Where list distances are measured from. */
  from: Position | null
  navigating: boolean
  draftCount: number
  onGoCrosshair: () => void
  onGoCoordinates: () => void
  onGoFeature: (f: UserFeature) => void
  onFollowLine: (f: UserFeature) => void
  onPlanRoute: () => void
  onProject: () => void
  onEnd: () => void
  onClose: () => void
}) {
  const units = useUnitSettings()
  const [picking, setPicking] = useState(false)

  return (
    <div className="sheet-wrap">
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="tool-sheet nav-sheet" role="dialog" aria-label="Go to">
        <div className="sheet-header">
          <span className="kind-icon">🚩</span>
          <span className="sheet-title">{picking ? 'Go to a feature' : navigating ? 'Go to (navigating now)' : 'Go to'}</span>
          <button className="btn" onClick={picking ? () => setPicking(false) : onClose}>
            {picking ? 'Back' : 'Close'}
          </button>
        </div>
        {picking ? (
          <FeaturePicker
            features={features}
            hiddenLayerIds={hiddenLayerIds}
            from={from}
            onPick={onGoFeature}
            onFollow={onFollowLine}
          />
        ) : (
          <>
            <button className="tool-row" onClick={onGoCrosshair} disabled={!crosshair}>
              <span className="tool-icon">⌖</span>
              <span className="nav-row-text">
                {GOTO_LABELS.crosshair}
                {crosshair ? <small>{formatCoord(crosshair, units.coords)}</small> : crosshairWhy && <small>{crosshairWhy}</small>}
              </span>
            </button>
            <button className="tool-row" onClick={onGoCoordinates}>
              <span className="tool-icon">🧭</span>
              <span className="nav-row-text">
                {GOTO_LABELS.find}
                <small>Type a position or a name: show it, pin it or navigate to it</small>
              </span>
            </button>
            <button className="tool-row" onClick={() => setPicking(true)}>
              <span className="tool-icon">📍</span>
              <span className="nav-row-text">
                {GOTO_LABELS.feature}
                <small>Nearest first; follow a line point by point</small>
              </span>
            </button>
            <button className="tool-row" onClick={onPlanRoute}>
              <span className="tool-icon">🚩</span>
              <span className="nav-row-text">
                {GOTO_LABELS.route}
                <small>
                  {draftCount
                    ? `${draftCount} point${draftCount === 1 ? '' : 's'} planned`
                    : 'Waypoints in order, followed leg by leg'}
                </small>
              </span>
            </button>
            <button className="tool-row" onClick={onProject}>
              <span className="tool-icon">📐</span>
              <span className="nav-row-text">
                {GOTO_LABELS.project}
                <small>Bearing and distance from you, the crosshair or a placemark</small>
              </span>
            </button>
            {navigating && (
              <button className="tool-row" onClick={onEnd}>
                <span className="tool-icon">⏹</span>
                {GOTO_LABELS.end}
              </button>
            )}
            <div className="settings-hint">
              Arrival radius and alerts: More → Profile and settings → Navigation.
            </div>
          </>
        )}
      </div>
    </div>
  )
}
