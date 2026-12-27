import type { HeatSet } from '../lib/heat/format'
import { HEAT_NOTE, heatKeySteps, heatSpanText, heatStatus, thinnedText } from '../lib/heat/layer'
import './HeatDetections.css'

interface HeatLayerRowProps {
  enabled: boolean
  set: HeatSet | null
  refreshing: boolean
  /** Copies dated after the phone's clock were left out: the row says to check it. */
  clockBehind?: boolean
  /** The days kept on the phone are being read: nothing is said about them yet. */
  reading?: boolean
  now: number
  onToggle: () => void
  onRefresh: () => void
}

/**
 * "Heat detections" in Layers, under Live fires: the switch, how old the set
 * on the phone is, ↻ to get a new one; and while it is on, the key to the
 * marks and the note on what they are and aren't.
 */
export default function HeatLayerRow({ enabled, set, refreshing, clockBehind = false, reading = false, now, onToggle, onRefresh }: HeatLayerRowProps) {
  // Off: nothing is on the map, so the row claims nothing about what is shown (the copy may not even be read).
  const status = heatStatus(set, now, { refreshing, clockBehind, off: !enabled, reading })
  const thinned = set && thinnedText(set)
  // The key and its note say only what the phone holds: no "2 to 5 days ago" for a day and a half of data.
  const steps = heatKeySteps(reading ? null : set, now)
  const span = reading ? null : heatSpanText(set, now)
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
            {steps.map((s) => (
              <li key={s.key}>
                <span className={`heat-swatch heat-${s.key}`} aria-hidden="true" />
                {s.label}
              </li>
            ))}
          </ul>
          <p className="heat-square-note">Up close, each is the square the satellite saw: the fire is somewhere inside it.</p>
          {span && <p className="heat-square-note">{span}</p>}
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
