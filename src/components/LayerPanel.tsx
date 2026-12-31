import type { ReactNode } from 'react'
import { formatAge } from '../lib/livefires'
import { isFresh, whenLabel } from '../lib/feeds/age'

/** "Thu 24", or "Thu 24 Dec" in full: a BC date (YYYY-MM-DD) as people say it. */
export function dayLabel(day: string, full = false): string {
  const d = new Date(`${day}T12:00:00Z`)
  return d.toLocaleDateString('en-CA', { weekday: 'short', day: 'numeric', ...(full ? { month: 'short' } : {}), timeZone: 'UTC' })
}

/**
 * What the dashed and solid edges are, with dates: the solid one is "now"
 * only while the fire data is fresh, else the date it is from.
 */
export function earlierEdgeMeta(earlier: { day: string; fetchedAt: number }, latestAt: number | null, now: number): string {
  const solid = latestAt == null ? 'the latest' : isFresh(latestAt, now) ? 'now' : `as of ${whenLabel(latestAt)}`
  return `Dashed: the edge on ${dayLabel(earlier.day, true)}, as of ${timeLabel(earlier.fetchedAt)}. Solid: ${solid}.`
}

/** Before a day is chosen: against "now" only while the latest copy is fresh. */
export function earlierPrompt(latestAt: number | null, now: number): string {
  return latestAt != null && isFresh(latestAt, now)
    ? 'Show where the edge was, against now.'
    : latestAt != null
      ? `Show where the edge was, against the latest copy (${whenLabel(latestAt)}).`
      : 'Show where the edge was, against the latest copy.'
}

/**
 * The line under "Edge on an earlier day". With the fires or their perimeters
 * off, nothing is drawn, so it says so rather than describing edges (the day
 * picked stays picked for when they come back on). Kept to two lines at a
 * phone's width (index.css keeps room for two), so it changing moves no row.
 */
export function earlierRowMeta({
  shown,
  earlierDay,
  earlierDays,
  latestAt,
  now,
}: {
  /** Live BC fires and Fire perimeters both on. */
  shown: boolean
  earlierDay: { day: string; fetchedAt: number } | null
  earlierDays: string[]
  latestAt: number | null
  now: number
}): string {
  if (!earlierDays.length && !earlierDay) return 'Kept here one a day, for 5 days, as fire data comes in.'
  if (!shown) {
    return earlierDay
      ? `${dayLabel(earlierDay.day, true)} picked: drawn with Live BC fires and Fire perimeters on.`
      : 'Drawn with Live BC fires and Fire perimeters on.'
  }
  return earlierDay ? earlierEdgeMeta(earlierDay, latestAt, now) : earlierPrompt(latestAt, now)
}

/** "18:05": when a copy was taken, in the phone's own time. */
function timeLabel(at: number): string {
  return new Date(at).toLocaleTimeString('en-CA', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
}
import { ThemeRow } from './ThemeSetting'

interface LayerPanelProps {
  /** The map that's open (a custom map or the base map), with a way back to My Maps. */
  currentMap: ReactNode
  liveEnabled: boolean
  liveFetchedAt: number | null
  liveRefreshing: boolean
  /** Why the last update didn't happen, in a few words (the fires shown stay). */
  liveNote?: string | null
  onToggleLive: () => void
  onRefreshLive: () => void
  livePerimetersEnabled: boolean
  onToggleLivePerimeters: () => void
  /** Earlier days whose fire edge can be shown (YYYY-MM-DD, newest first), not today's. */
  earlierDays?: string[]
  /** The earlier day shown, and when its copy was taken; null for none. */
  earlierDay?: { day: string; fetchedAt: number } | null
  onEarlierDay?: (day: string | null) => void
  /** Heat detections (HeatLayerRow), under Live fires; left out when there is nowhere to get them from. */
  heat?: ReactNode
  /** Contour lines (ContourLayerRow), under Basemap: they are drawn on the base map. */
  contours?: ReactNode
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
  liveNote,
  onToggleLive,
  onRefreshLive,
  livePerimetersEnabled,
  onToggleLivePerimeters,
  earlierDays = [],
  earlierDay = null,
  onEarlierDay,
  heat,
  contours,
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
  // An earlier day's edge is drawn only with the fires and their perimeters on.
  const edgeShown = liveEnabled && livePerimetersEnabled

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
      {contours}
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
                  ? `updated ${formatAge(liveFetchedAt)}${liveNote ? ` · ${liveNote}` : ''}`
                  : liveNote ?? 'not loaded yet'}
            </div>
          </span>
          <button onClick={onRefreshLive} disabled={liveRefreshing} aria-label="Refresh live fires">
            ↻
          </button>
        </div>
      )}
      {/* The rows under Live BC fires are always there, greyed while what they
          belong to is off: switching the fires or their perimeters on or off
          moves no other row, so a second quick tap lands on the row it was
          aimed at. (Later, the day buttons still come as days are kept, and
          the fires' own line can re-wrap after a refresh; Heat detections'
          key comes as it is switched on: docs/daily-fire-data.md §5,
          docs/heat-detections.md.) */}
      {!collapsed && (
        <div className={`layer-row sub-row${liveEnabled ? '' : ' off'}`}>
          <input
            type="checkbox"
            checked={livePerimetersEnabled}
            disabled={!liveEnabled}
            onChange={onToggleLivePerimeters}
            title={liveEnabled ? 'Show/hide fire perimeters' : 'Fire perimeters: turn on Live BC fires first'}
          />
          <span className="name">Fire perimeters</span>
        </div>
      )}
      {!collapsed && onEarlierDay && (
        <div className={`layer-row sub-row earlier-row${edgeShown ? '' : ' off'}`}>
          <span className="name">
            Edge on an earlier day
            <div className="meta">
              {earlierRowMeta({ shown: edgeShown, earlierDay, earlierDays, latestAt: liveFetchedAt, now: Date.now() })}
            </div>
          </span>
          {earlierDays.length > 0 && (
            <span className="basemap-choice earlier-days" role="group" aria-label="Edge on an earlier day">
              <button
                className={!earlierDay ? 'selected' : ''}
                aria-pressed={!earlierDay}
                disabled={!edgeShown}
                onClick={() => onEarlierDay(null)}
              >
                Off
              </button>
              {earlierDays.map((day) => (
                <button
                  key={day}
                  className={earlierDay?.day === day ? 'selected' : ''}
                  aria-pressed={earlierDay?.day === day}
                  aria-label={`Edge on ${dayLabel(day, true)}`}
                  disabled={!edgeShown}
                  onClick={() => onEarlierDay(day)}
                >
                  {dayLabel(day)}
                </button>
              ))}
            </span>
          )}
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
