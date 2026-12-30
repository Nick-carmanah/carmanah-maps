import type { ReactNode } from 'react'
import { GoToIcon, MarkIcon, MeasureIcon, MoreIcon, PausedIcon, TrackIcon } from './icons'
import { downloadBadge, trackButton, UNSAVED_WORDS, type BarButtonId, type BarRow, type TrackPhase } from '../lib/toolbar'
import './toolbar.css'

function BarButton({
  id,
  label,
  title,
  icon,
  pressed,
  state,
  badge,
  mark,
  onClick,
}: {
  id: BarButtonId
  label: string
  title: string
  icon: ReactNode
  pressed?: boolean
  state?: string
  /** A short status over the corner of the button. */
  badge?: string
  /** A dot over the corner instead, when there is no badge (said in the title). */
  mark?: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className="bar-btn"
      data-ctl={`bar-${id}`}
      data-state={state}
      aria-label={title}
      aria-pressed={pressed}
      title={title}
      onClick={onClick}
    >
      {icon}
      <span className="bar-label">{label}</span>
      {badge ? <span className="bar-badge">{badge}</span> : mark && <span className="bar-mark" aria-hidden />}
    </button>
  )
}

/**
 * The bar under the map: the five things done most, one tap each, where the
 * thumb is. It is part of the map's frame, not on the map: the map ends where
 * the bar begins, so the scale bar, the crosshair and a tool's own bar can
 * never be under it. Sheets open over it. With the phone on its side it
 * stands down the left edge (toolbar.css).
 *
 * What is going on shows on the buttons: a track that is recording or paused,
 * navigation under way, an offline map being saved.
 */
export default function ToolBar({
  measuring,
  track,
  trackElapsed,
  navigating,
  download,
  unsaved,
  onMark,
  onMeasure,
  onTrack,
  onGoTo,
  onMore,
}: {
  measuring: boolean
  track: TrackPhase
  /** How long the track has been recording, pauses left out ("12:34"). */
  trackElapsed: string
  navigating: boolean
  /** Short progress of an offline download ("45%"), or ''. */
  download: string
  /**
   * The view isn't saved and its note has no room on the map (a short map, the
   * credits open, the recording banner or navigation over it): a dot on More,
   * which leads to Offline maps. Put away with the note.
   */
  unsaved: boolean
  onMark: () => void
  onMeasure: () => void
  onTrack: () => void
  onGoTo: () => void
  onMore: () => void
}) {
  const trackLook = trackButton(track, trackElapsed)
  return (
    <nav className="tool-bar" aria-label="Map tools">
      <BarButton
        id="mark"
        label="Mark"
        title="Mark: save a pin where you are, in one tap"
        icon={<MarkIcon />}
        onClick={onMark}
      />
      <BarButton
        id="measure"
        label="Measure"
        title={measuring ? 'Measuring. Tap to stop' : 'Draw and measure a line or an area'}
        icon={<MeasureIcon />}
        pressed={measuring}
        onClick={onMeasure}
      />
      <BarButton
        id="track"
        label={trackLook.label}
        title={trackLook.title}
        state={trackLook.state}
        icon={track === 'paused' ? <PausedIcon /> : <TrackIcon />}
        onClick={onTrack}
      />
      <BarButton
        id="goto"
        label="Go to"
        title={navigating ? 'Go to: navigating now' : 'Go to: find a place, navigate, routes'}
        state={navigating ? 'busy' : undefined}
        icon={<GoToIcon />}
        onClick={onGoTo}
      />
      <BarButton
        id="more"
        label="More"
        title={download ? `More tools. Saving an offline map: ${download}` : unsaved ? `More tools. ${UNSAVED_WORDS}: Offline maps is here` : 'More tools'}
        state={download ? 'busy' : undefined}
        badge={downloadBadge(download) || undefined}
        mark={unsaved}
        icon={<MoreIcon />}
        onClick={onMore}
      />
    </nav>
  )
}

/** A sheet of big rows opened from the bar (More, Track). */
export function BarSheet({
  title,
  status,
  rows,
  onClose,
}: {
  title: string
  /** A line above the rows (the running track's numbers). */
  status?: ReactNode
  rows: BarRow[]
  onClose: () => void
}) {
  return (
    <div className="sheet-wrap">
      <div className="sheet-backdrop" onClick={onClose} />
      <div className="tool-sheet bar-sheet" role="dialog" aria-label={title}>
        {status && (
          <div className="bar-sheet-status" role="status">
            {status}
          </div>
        )}
        {rows.map((row) => (
          <button key={row.key} className="tool-row" disabled={row.disabled} onClick={row.action}>
            <span className="tool-icon">{row.icon}</span>
            <span className="bar-row-text">
              {row.label}
              {row.note && <small>{row.note}</small>}
            </span>
          </button>
        ))}
        <button className="btn sheet-close-btn" onClick={onClose}>
          Close
        </button>
      </div>
    </div>
  )
}
