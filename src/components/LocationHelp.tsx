import { EMBEDDED } from '../lib/embedded'
import { locationSteps } from '../lib/location-help'

/** Location is turned off for the app: where the switch is, on this phone. */
export default function LocationHelp({ onRetry, onClose }: { onRetry: () => void; onClose: () => void }) {
  const steps = locationSteps({
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints,
    embedded: EMBEDDED,
  })
  return (
    <div className="sheet-wrap over-sheets">
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="tool-sheet location-help" role="dialog" aria-label="Location is turned off">
        <h2>Location is turned off</h2>
        <p>The map can’t show where you are, record a track or navigate until it’s on.</p>
        <ol>
          {steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <div className="dock-actions">
          <button className="btn" onClick={onClose}>
            Close
          </button>
          <button className="btn primary" onClick={onRetry}>
            Try again
          </button>
        </div>
      </div>
    </div>
  )
}
