import { roughDistance, roundDistance, type MapNotice } from '../lib/no-map'
import { formatDistance } from '../lib/units'

/**
 * On the map, under its buttons: "No map saved here" when the base map has
 * nothing to draw (src/lib/no-map.ts), with a way to the nearest saved area
 * and to Offline maps; or that the saved map is still opening, while the
 * phone is slow to read it (nothing to try again: it shows when it opens).
 * It sits in the map's own layout (phone-ui.css), so it never covers the
 * buttons, and taps elsewhere still reach the map.
 */
export function NoMapCard({
  notice,
  onShowArea,
  onZoomIn,
  onOffline,
  onRetry,
  retrying = false,
  short = false,
}: {
  notice: MapNotice
  /** Fit the map to a saved area. */
  onShowArea: (bbox: [number, number, number, number]) => void
  /** Zoom in to where a saved area starts. */
  onZoomIn: (zoom: number) => void
  onOffline: () => void
  /** Ask for the map again (a weak signal may answer now); absent when that can't help. */
  onRetry?: () => void
  /** A try is under way. */
  retrying?: boolean
  /**
   * One line: the title and one way on, beside Offline maps. While the
   * track banner is over the top of the map, a taller note would push the
   * map's buttons up under it on a small phone.
   */
  short?: boolean
}) {
  // Short: one action, the first that applies.
  const showGo = notice.kind === 'no-map' && !!notice.nearest && (!short || !onRetry)
  const showRetry = !!onRetry && notice.kind !== 'opening' && (!short || notice.kind !== 'zoom-in')
  const shortTitle = notice.kind === 'zoom-in' ? 'Zoom in for the map.' : notice.kind === 'opening' ? 'Saved map still opening.' : 'No map here.'
  return (
    <div className={`map-dock map-notice${short ? ' short' : ''}`} role="status" data-notice={notice.kind}>
      <p className="map-notice-text">
        <strong>{short ? shortTitle : `${notice.title}.`}</strong>
        {!short && <> {notice.text}</>}
      </p>
      <div className="dock-actions">
        {notice.kind === 'zoom-in' && (
          <button className="btn primary" onClick={() => onZoomIn(notice.area.minzoom)}>
            Zoom in
          </button>
        )}
        {showGo && notice.kind === 'no-map' && notice.nearest && (
          <button className="btn primary" onClick={() => onShowArea(notice.nearest!.area.bbox)}>
            {notice.nearest.metres < 50 ? (
              `Show ${notice.nearest.area.name}`
            ) : (
              <>
                Go to {notice.nearest.area.name}
                <small>{roughDistance(formatDistance(roundDistance(notice.nearest.metres)))} away</small>
              </>
            )}
          </button>
        )}
        {showRetry && (
          <button className="btn" onClick={onRetry} disabled={retrying}>
            {retrying ? 'Trying again…' : 'Try again'}
          </button>
        )}
        <button className="btn" onClick={onOffline}>
          Offline maps
        </button>
      </div>
    </div>
  )
}

/** While there is signal: this view won't be there offline. One line, closed with ✕ for the rest of the visit. */
export function UnsavedHint({ onSave, onClose }: { onSave: () => void; onClose: () => void }) {
  return (
    <div className="map-dock map-hint" role="status">
      <span className="map-hint-text">This view isn't saved for offline use.</span>
      {/* Together: when the words take a row of their own, both go under them. */}
      <span className="map-hint-actions">
        <button className="btn" onClick={onSave}>
          Save it
        </button>
        <button className="btn map-hint-close" onClick={onClose} aria-label="Hide this until the app is opened again">
          ✕
        </button>
      </span>
    </div>
  )
}
