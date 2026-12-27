import type { HeatSet } from '../lib/heat/format'
import { AGE_STEPS, HEAT_NOTE, heatStatus, thinnedText } from '../lib/heat/layer'
import './HeatDetections.css'

interface HeatLayerRowProps {
  enabled: boolean
  set: HeatSet | null
  refreshing: boolean
  /** Copies dated after the phone's clock were left out: the row says to check it. */
  clockBehind?: boolean
  now: number
  onToggle: () => void
  onRefresh: () => void
}

/**
 * "Heat detections" in Layers, under Live fires: the switch, how old the set
 * on the phone is, ↻ to get a new one; and while it is on, the key to the
 * marks and the note on what they are and aren't.
 */
export default function HeatLayerRow({ enabled, set, refreshing, clockBehind = false, now, onToggle, onRefresh }: HeatLayerRowProps) {
  // Off, the copy on the phone isn't read (it can be a few MB): the row doesn't say how old it is.
  const status = heatStatus(set, now, { refreshing, clockBehind, off: !enabled })
  const thinned = set && thinnedText(set)
  return (
    <>
      <div className="layer-row">
        <input type="checkbox" checked={enabled} onChange={onToggle} title="Show/hide heat detections" />
        <span className="name">
          Heat detections
          <div className={`meta${status.warn ? ' heat-warn' : ''}`}>{status.line}</div>
        </span>
        <button onClick={onRefresh} disabled={refreshing} aria-label="Refresh heat detections">
          ↻
        </button>
      </div>
      {enabled && (
        <div className="layer-row sub-row heat-key">
          <ul className="heat-steps" aria-label="Key to heat detections">
            {AGE_STEPS.map((s) => (
              <li key={s.key}>
                <span className={`heat-swatch heat-${s.key}`} aria-hidden="true" />
                {s.label}
              </li>
            ))}
          </ul>
          <p className="heat-square-note">Up close, each is the square the satellite saw: the fire is somewhere inside it.</p>
          {thinned && <p className="heat-square-note">{thinned}</p>}
          <ul className="heat-note">
            {HEAT_NOTE.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  )
}
