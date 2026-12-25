import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import type { LocateState } from '../map/locate'
import { LayersIcon, LocateIcon, MinusIcon, OfflineIcon, PlusIcon, TerrainIcon, ToolsIcon } from './icons'

const LOCATE_LABEL: Record<LocateState, string> = {
  off: 'Locate',
  waiting: 'Finding',
  following: 'Locate',
  showing: 'Locate',
  lost: 'No fix',
  'lost-away': 'No fix',
  blocked: 'Off',
}

const LOCATE_TITLE: Record<LocateState, string> = {
  off: 'Show where I am',
  waiting: 'Finding where you are. Tap to stop',
  following: 'The map is following you. Tap to stop',
  showing: 'Go back to where I am',
  lost: 'No GPS position yet. Tap to stop looking',
  'lost-away': 'No GPS position now. Tap to stop looking',
  blocked: 'Location is turned off. Tap to see how to turn it on',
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
 * The buttons on the map, in two columns that grow up from the bottom
 * corners: the most used (Layers, Locate, Tools) are nearest the thumb. When
 * the screen is too short for one column (landscape, a tool open below) the
 * right one wraps into two; nothing ever overlaps (phone-ui.css).
 */
export default function MapButtons({
  map,
  locate,
  onLocate,
  onTools,
  onLayers,
  onOffline,
  offlineStatus,
  compassSlot,
  footSlot,
}: {
  map: MlMap | null
  locate: LocateState
  onLocate: () => void
  onTools: () => void
  onLayers: () => void
  onOffline: () => void
  /** Short progress of a download ("45%"), or ''. */
  offlineStatus: string
  /** Where MapView puts the compass, and the scale bar with the map credits. */
  compassSlot: Ref<HTMLDivElement>
  footSlot: Ref<HTMLDivElement>
}) {
  const [terrain, setTerrain] = useState(false)
  const [zoomEnd, setZoomEnd] = useState<'in' | 'out' | null>(null)

  // The right-hand buttons wrapped into a second column: what is between the
  // columns keeps clear of it. (A container query would need iOS 16.)
  const rightRef = useRef<HTMLDivElement>(null)
  const [wrapped, setWrapped] = useState(false)
  useEffect(() => {
    const rail = rightRef.current
    if (!rail) return
    const watcher = new ResizeObserver(() => {
      const shown = [...rail.children].filter((c): c is HTMLElement => (c as HTMLElement).offsetWidth > 0)
      setWrapped(new Set(shown.map((c) => c.offsetLeft)).size > 1)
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
    <div className={`map-rails${wrapped ? ' wrapped' : ''}`}>
      <div className="map-rail left">
        <MapButton name="tools" label="Tools" title="Tools" icon={<ToolsIcon />} onClick={onTools} />
        <MapButton
          name="offline"
          className="offline-btn"
          label={offlineStatus || 'Offline'}
          title="Offline maps: save a fire, an area, or this view"
          state={offlineStatus ? 'busy' : undefined}
          icon={<OfflineIcon />}
          onClick={onOffline}
        />
      </div>
      <div className="map-foot" ref={footSlot} />
      <div className="map-rail right" ref={rightRef}>
        <MapButton name="layers" label="Layers" title="Layers" icon={<LayersIcon />} onClick={onLayers} />
        <MapButton
          name="locate"
          label={LOCATE_LABEL[locate]}
          title={LOCATE_TITLE[locate]}
          state={locate}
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
