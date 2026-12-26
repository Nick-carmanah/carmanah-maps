import type { ReactNode } from 'react'

/** Line icons for the map's own buttons: heavy strokes, drawn to read at arm's length in sun. */
function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      className="icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  )
}

export const PlusIcon = () => (
  <Icon>
    <path d="M12 4.5v15M4.5 12h15" strokeWidth="3" />
  </Icon>
)

export const MinusIcon = () => (
  <Icon>
    <path d="M4.5 12h15" strokeWidth="3" />
  </Icon>
)

export const LayersIcon = () => (
  <Icon>
    <path d="M12 3 2.8 8 12 13l9.2-5z" />
    <path d="M2.8 12.2 12 17.2l9.2-5M2.8 16.4 12 21.4l9.2-5" />
  </Icon>
)

export const TerrainIcon = () => (
  <Icon>
    <path d="M2 19.5 9 6l4.2 8 2.3-4 6.5 9.5z" />
  </Icon>
)

/** An arrowhead: hollow until the map is following you. */
export const LocateIcon = ({ solid }: { solid: boolean }) => (
  <Icon>
    <path d="M20.8 3.2 3 10.8l7.4 2.8 2.8 7.4z" fill={solid ? 'currentColor' : 'none'} />
  </Icon>
)

export const SearchIcon = () => (
  <Icon>
    <circle cx="10.5" cy="10.5" r="6.5" />
    <path d="m15.5 15.5 5.5 5.5" />
  </Icon>
)

// ---- The tool bar under the map (ToolBar.tsx) ----

export const MarkIcon = () => (
  <Icon>
    <path d="M12 21.5s-6.8-6.2-6.8-11.3a6.8 6.8 0 0 1 13.6 0c0 5.1-6.8 11.3-6.8 11.3z" />
    <circle cx="12" cy="10.2" r="2.3" />
  </Icon>
)

export const MeasureIcon = () => (
  <Icon>
    <path d="M3 16.2 16.2 3 21 7.8 7.8 21z" />
    <path d="m7.4 12.4 1.9 1.9M10.4 9.4l1.9 1.9M13.4 6.4l1.9 1.9" />
  </Icon>
)

/** A record button: its middle is red and beats while a track is recording (toolbar.css). */
export const TrackIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="8.6" />
    <circle className="track-core" cx="12" cy="12" r="3.4" fill="currentColor" stroke="none" />
  </Icon>
)

export const PausedIcon = () => (
  <Icon>
    <circle cx="12" cy="12" r="8.6" />
    <path d="M9.8 8.6v6.8M14.2 8.6v6.8" />
  </Icon>
)

/** A flag on its pole: the place to get to. */
export const GoToIcon = () => (
  <Icon>
    <path d="M6 21.5V3.5M6 4.5h12.5l-3 4.2 3 4.2H6" />
  </Icon>
)

export const MoreIcon = () => (
  <Icon>
    <path d="M4 6.5h16M4 12h16M4 17.5h16" />
  </Icon>
)

/** The middle of the map: dark outline under white, so it shows on anything. */
export const Crosshair = () => (
  <svg className="center-crosshair" viewBox="0 0 44 44" aria-hidden>
    {['crosshair-edge', 'crosshair-line'].map((c) => (
      <path key={c} className={c} d="M22 2v14M22 28v14M2 22h14M28 22h14" />
    ))}
    <circle className="crosshair-dot" cx="22" cy="22" r="2.6" />
  </svg>
)
