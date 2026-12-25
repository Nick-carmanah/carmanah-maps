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

export const OfflineIcon = () => (
  <Icon>
    <path d="M12 3.5v11M7 10l5 5 5-5M4 20.5h16" />
  </Icon>
)

export const ToolsIcon = () => (
  <Icon>
    <path d="M14.8 3.6a5.4 5.4 0 0 0-5.9 7.3L3.4 16.4a2.3 2.3 0 0 0 0 3.2l1 1a2.3 2.3 0 0 0 3.2 0l5.5-5.5a5.4 5.4 0 0 0 7.3-5.9l-3.3 3.3-3.5-1.1-1.1-3.5z" />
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

/** The middle of the map: dark outline under white, so it shows on anything. */
export const Crosshair = () => (
  <svg className="center-crosshair" viewBox="0 0 44 44" aria-hidden>
    {['crosshair-edge', 'crosshair-line'].map((c) => (
      <path key={c} className={c} d="M22 2v14M22 28v14M2 22h14M28 22h14" />
    ))}
    <circle className="crosshair-dot" cx="22" cy="22" r="2.6" />
  </svg>
)
