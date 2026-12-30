import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import { locateHadFix, type LocateState } from '../map/locate'
import { LayersIcon, LocateIcon, MinusIcon, PlusIcon, TerrainIcon } from './icons'

const LOCATE_LABEL: Record<LocateState, string> = {
  off: 'Locate',
  waiting: 'Finding',
  'waiting-away': 'Finding',
  following: 'Locate',
  showing: 'Locate',
  lost: 'No fix',
  'lost-away': 'No fix',
  blocked: 'Off',
}

const LOCATE_TITLE: Record<LocateState, string> = {
  off: 'Show where I am',
  waiting: 'Finding where you are. Tap to stop',
  'waiting-away': 'Finding where you are. Tap for the map to follow you once found',
  following: 'The map is following you. Tap to stop',
  showing: 'Go back to where I am',
  lost: 'No GPS position yet. Tap to stop looking',
  'lost-away': 'No GPS position now. Tap to stop looking',
  blocked: 'Location is turned off. Tap to see how to turn it on',
}

/** No fix, once a position has come this visit: "now", as MapView's note says; before any, "yet". */
const NO_FIX_TITLE = {
  now: 'No GPS position now. Tap to stop looking',
  yet: 'No GPS position yet. Tap to stop looking',
}

/** 3D: hills raised, and the map tilted so they can be seen. */
const TERRAIN = { source: 'terrain', exaggeration: 1.3 }
const TERRAIN_PITCH = 55

function MapButton({
  name,
  label,
  title,
  icon,
  pressed,
  state,
  disabled,
  className = '',
  onClick,
}: {
  /** `data-ctl`: styles and tests find the button by it. */
  name: string
  label?: string
  title: string
  icon: ReactNode
  pressed?: boolean
  state?: string
  disabled?: boolean
  className?: string
  onClick: () => void
}) {
  return (
    <button
      type="button"
      className={`map-btn ${className}`}
      data-ctl={name}
      data-state={state}
      aria-label={title}
      aria-pressed={pressed}
      title={title}
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
      {label && <span className="map-btn-label">{label}</span>}
    </button>
  )
}

/**
 * The buttons on the map: a column that grows up from the bottom right
 * corner, the most used (Layers, Locate) nearest the thumb, with the scale
 * bar and the map credits beside it. When the screen is too short for one
 * column (landscape, a tool open below) it wraps into two; nothing ever
 * overlaps (phone-ui.css). The tools themselves are on the bar under the map
 * (ToolBar.tsx).
 */
export default function MapButtons({
  map,
  locate,
  onLocate,
  onLayers,
  compassSlot,
  footSlot,
}: {
  map: MlMap | null
  locate: LocateState
  onLocate: () => void
  onLayers: () => void
  /** Where MapView puts the compass, and the scale bar with the map credits. */
  compassSlot: Ref<HTMLDivElement>
  footSlot: Ref<HTMLDivElement>
}) {
  const [terrain, setTerrain] = useState(false)
  const [zoomEnd, setZoomEnd] = useState<'in' | 'out' | null>(null)

  // The right-hand buttons wrapped into more columns: what is between the
  // columns keeps clear of them, however many there are (a short map, on its
  // side with a note under it, takes three). (A container query would need iOS 16.)
  const rightRef = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(1)
  const wrapped = columns > 1
  useEffect(() => {
    const rail = rightRef.current
    if (!rail) return
    const watcher = new ResizeObserver(() => {
      const shown = [...rail.children].filter((c): c is HTMLElement => (c as HTMLElement).offsetWidth > 0)
      setColumns(Math.max(1, new Set(shown.map((c) => c.offsetLeft)).size))
    })
    watcher.observe(rail)
    return () => watcher.disconnect()
  }, [])

  useEffect(() => {
    if (!map) return
    const onTerrain = () => setTerrain(!!map.getTerrain())
    const onZoom = () => {
      const z = map.getZoom()
      setZoomEnd(z >= map.getMaxZoom() - 0.01 ? 'in' : z <= map.getMinZoom() + 0.01 ? 'out' : null)
    }
    map.on('terrain', onTerrain)
    map.on('zoomend', onZoom)
    return () => {
      map.off('terrain', onTerrain)
      map.off('zoomend', onZoom)
    }
  }, [map])

  const toggleTerrain = () => {
    if (!map?.getSource('terrain')) return // still loading
    const on = !map.getTerrain()
    map.setTerrain(on ? TERRAIN : null)
    map.easeTo({ pitch: on ? TERRAIN_PITCH : 0, duration: 500 })
  }

  return (
    <div className={`map-rails${wrapped ? ' wrapped' : ''}${columns > 2 ? ` cols-${Math.min(columns, 4)}` : ''}`}>
      <div className="map-foot" ref={footSlot} />
      <div className="map-rail right" ref={rightRef}>
        <MapButton name="layers" label="Layers" title="Layers" icon={<LayersIcon />} onClick={onLayers} />
        <MapButton
          name="locate"
          label={LOCATE_LABEL[locate]}
          title={locate === 'lost' || locate === 'lost-away' ? NO_FIX_TITLE[locateHadFix(map) ? 'now' : 'yet'] : LOCATE_TITLE[locate]}
          // Finding looks the same, whether or not the map will come to you.
          state={locate === 'waiting-away' ? 'waiting' : locate}
          pressed={locate === 'following'}
          icon={<LocateIcon solid={locate === 'following'} />}
          onClick={onLocate}
        />
        <div className="map-zoom">
          <MapButton
            name="zoom-in"
            title="Zoom in"
            icon={<PlusIcon />}
            disabled={zoomEnd === 'in'}
            onClick={() => map?.zoomIn()}
          />
          <MapButton
            name="zoom-out"
            title="Zoom out"
            icon={<MinusIcon />}
            disabled={zoomEnd === 'out'}
            onClick={() => map?.zoomOut()}
          />
        </div>
        <div className="compass-slot" ref={compassSlot} />
        <MapButton
          name="terrain"
          label="3D"
          title={terrain ? '3D hills: on' : '3D hills: off'}
          pressed={terrain}
          icon={<TerrainIcon />}
          onClick={toggleTerrain}
        />
      </div>
    </div>
  )
}
