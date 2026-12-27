import type { ReactNode } from 'react'
import { formatAge } from '../lib/livefires'
import { ThemeRow } from './ThemeSetting'

interface LayerPanelProps {
  /** The map that's open (a custom map or the base map), with a way back to My Maps. */
  currentMap: ReactNode
  liveEnabled: boolean
  liveFetchedAt: number | null
  liveRefreshing: boolean
  onToggleLive: () => void
  onRefreshLive: () => void
  livePerimetersEnabled: boolean
  onToggleLivePerimeters: () => void
  /** Heat detections (HeatLayerRow), under Live fires; left out when there is nowhere to get them from. */
  heat?: ReactNode
  gridOn: boolean
  onToggleGrid: () => void
  basemap: 'streets' | 'satellite'
  /** False when satellite has no signal (it's online only). */
  satelliteOk: boolean
  onSetBasemap: (b: 'streets' | 'satellite') => void
  onClose: () => void
  /** Built-in layers (ReferenceLayers): read-only packs that ship with the app. */
  builtIn?: ReactNode
  /** Crew-mates' shared tracks (CrewShare.tsx), only where the crew app shares. */
  crew?: ReactNode
  /** My Data: the editable layer tree (drawn and imported features). */
  myData: ReactNode
  hasMyData: boolean
}

export default function LayerPanel({
  currentMap,
  liveEnabled,
  liveFetchedAt,
  liveRefreshing,
  onToggleLive,
  onRefreshLive,
  livePerimetersEnabled,
  onToggleLivePerimeters,
  heat,
  gridOn,
  onToggleGrid,
  basemap,
  satelliteOk,
  onSetBasemap,
  onClose,
  builtIn,
  crew,
  myData,
  hasMyData,
}: LayerPanelProps) {
  const collapsed = false

  return (
    <div className="layer-panel">
      <div className="panel-header">
        <span>Layers</span>
        <button className="panel-close" onClick={onClose} aria-label="Close layers">
          ✕
        </button>
      </div>
      {currentMap}
      <div className="layer-row">
        <span className="name">
          Basemap
          {basemap === 'satellite' && !satelliteOk && (
            <div className="meta">No signal: showing streets</div>
          )}
        </span>
        <span className="basemap-choice">
          {(['streets', 'satellite'] as const).map((b) => (
            <button
              key={b}
              className={basemap === b ? 'selected' : ''}
              onClick={() => onSetBasemap(b)}
            >
              {b === 'streets' ? '🗺 Streets' : '🛰 Satellite'}
              {b === 'satellite' && !satelliteOk && <small>needs signal</small>}
            </button>
          ))}
        </span>
      </div>
      {/* Dark or Sunlight: two taps from the map, for walking out into the sun. */}
      <ThemeRow />
      {!collapsed && (
        <div className="layer-row">
          <input
            type="checkbox"
            checked={liveEnabled}
            onChange={onToggleLive}
            title="Show/hide live fires"
          />
          <span className="name">
            Live BC fires
            <div className="meta">
              {liveRefreshing
                ? 'updating…'
                : liveFetchedAt
                  ? `updated ${formatAge(liveFetchedAt)}`
                  : 'not loaded yet'}
            </div>
          </span>
          <button onClick={onRefreshLive} disabled={liveRefreshing} aria-label="Refresh live fires">
            ↻
          </button>
        </div>
      )}
      {!collapsed && liveEnabled && (
        <div className="layer-row sub-row">
          <input
            type="checkbox"
            checked={livePerimetersEnabled}
            onChange={onToggleLivePerimeters}
            title="Show/hide fire perimeters"
          />
          <span className="name">Fire perimeters</span>
        </div>
      )}
      {!collapsed && heat}
      {!collapsed && (
        <div className="layer-row">
          <input
            type="checkbox"
            checked={gridOn}
            onChange={onToggleGrid}
            title="Show/hide UTM grid"
          />
          <span className="name">
            UTM grid
            <div className="meta">1 km cells · MGRS refs</div>
          </span>
        </div>
      )}
      {!collapsed && builtIn}
      {!collapsed && crew}
      {!collapsed && myData}
      {!collapsed && !hasMyData && (
        <div className="empty">Scan a fire QR code or import a KML, KMZ, GPX, CSV or GeoPDF to get started.</div>
      )}
    </div>
  )
}
