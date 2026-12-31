import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import { locateHadFix, type LocateState } from '../map/locate'
import { NOTE_KEEPS_OFF, noteMayShow, wordsSpill } from '../lib/map-note'
import { BANNERS, bannerShape, roomFits } from '../lib/rail-room'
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
 * overlaps (phone-ui.css). A quiet note (`note`, the "not saved" line) lies
 * over the scale bar, beside the buttons, so coming or going it moves none of
 * them; it waits while it would come near the crosshair, lie over or under
 * something else on the map, or its words don't fit (src/lib/map-note.ts).
 * The tools themselves are on the bar under the map (ToolBar.tsx).
 */
export default function MapButtons({
  map,
  locate,
  onLocate,
  onLayers,
  compassSlot,
  footSlot,
  note,
  onNoteWaits,
}: {
  map: MlMap | null
  locate: LocateState
  onLocate: () => void
  onLayers: () => void
  /** Where MapView puts the compass, and the scale bar with the map credits. */
  compassSlot: Ref<HTMLDivElement>
  footSlot: Ref<HTMLDivElement>
  /**
   * Shown over the scale bar, beside the buttons: its coming and going moves
   * no button. It shows only where all of it is on the map and usable, and
   * otherwise waits, unseen in its place (src/lib/map-note.ts).
   */
  note?: ReactNode
  /** Whether the note is waiting now (so something smaller can say it: the mark on More). */
  onNoteWaits?: (waits: boolean) => void
}) {
  const [terrain, setTerrain] = useState(false)
  const [zoomEnd, setZoomEnd] = useState<'in' | 'out' | null>(null)

  // The right-hand buttons wrapped into more columns: what is between the
  // columns keeps clear of them, however many there are (a short map, on its
  // side with a note under it, takes three). (A container query would need iOS 16.)
  // So may the banners that hang from the top of the map, the recording banner
  // and the navigation panel, which are not inside this, with the phone on its
  // side: the room the columns take (their width, the 8 px beside the edge and
  // 8 px before the banner; not the notch, which the CSS adds, so turning the
  // phone round needs no new measure) is set on each banner (--map-rail-room,
  // which its CSS reads on its side), and only where it costs that banner
  // nothing it holds (src/lib/rail-room.ts): each time the columns, a banner or
  // what is in one change, each is weighed with and without the room, in the
  // next frame (set from a ResizeObserver, the banners' own observers would
  // miss the change that frame). One column leaves it unset.
  const rightRef = useRef<HTMLDivElement>(null)
  const [columns, setColumns] = useState(1)
  const wrapped = columns > 1
  useEffect(() => {
    const rail = rightRef.current
    if (!rail) return
    const root = rail.ownerDocument.documentElement
    const page = rail.closest('.app') ?? rail.ownerDocument.body
    let room = ''
    let frame = 0
    // Banners that gave the room up keep main's width until the page's size, the
    // columns, the text size or the look change (`afresh`), or the banner goes: a
    // change of what is in one may take the room away, never give it back, so a
    // banner doesn't snap wider and narrower as the distance and time change.
    let refused = new WeakSet<Element>()
    const banners = () => [...page.querySelectorAll<HTMLElement>(BANNERS)]
    const weigh = (banner: HTMLElement) => {
      banner.style.removeProperty('--map-rail-room')
      if (!room || banner.offsetWidth === 0 || refused.has(banner)) return
      const without = bannerShape(banner)
      banner.style.setProperty('--map-rail-room', room)
      if (roomFits(without, bannerShape(banner))) return
      banner.style.removeProperty('--map-rail-room')
      refused.add(banner)
    }
    const settle = () => {
      frame = 0
      for (const banner of banners()) {
        // Weighing may move a banner the person had scrolled (to reach Resume): its contents
        // may be shorter for a moment with the room or without, and the browser holds its
        // scroll within them. It is put back after, as far as the banner now goes.
        const scrolled = banner.scrollTop
        weigh(banner)
        if (banner.scrollTop !== scrolled) banner.scrollTop = scrolled
      }
    }
    const later = () => {
      if (!frame) frame = requestAnimationFrame(settle)
    }
    const afresh = () => {
      refused = new WeakSet()
      later()
    }
    const watcher = new ResizeObserver(() => {
      const shown = [...rail.children].filter((c): c is HTMLElement => (c as HTMLElement).offsetWidth > 0)
      const count = Math.max(1, new Set(shown.map((c) => c.offsetLeft)).size)
      setColumns(count)
      const boxes = shown.map((c) => c.getBoundingClientRect())
      const span = Math.max(...boxes.map((b) => b.right)) - Math.min(...boxes.map((b) => b.left))
      const next = count > 1 ? `${Math.ceil(span + 16)}px` : ''
      if (next === room) return later()
      room = next
      afresh()
    })
    // The buttons too: one that comes or goes (the compass) can start or end a column.
    for (const el of [rail, ...rail.children]) watcher.observe(el)
    // The page's size: a change of width alone (split screen, a window, a folding phone)
    // often leaves the buttons as they were, and crosses 480 px, where the CSS starts or
    // stops reading the room.
    const pageWatcher = new ResizeObserver(afresh)
    pageWatcher.observe(page)
    // A banner came or went, or what is in one changed (a figure, a line, a button, its name).
    const inBanner = (node: Node) => !!(node instanceof Element ? node : node.parentElement)?.closest(BANNERS)
    const holdsBanner = (node: Node) => node instanceof Element && (node.matches(BANNERS) || !!node.querySelector(BANNERS))
    const changed = new MutationObserver((records) => {
      if (records.some((r) => inBanner(r.target) || [...r.addedNodes, ...r.removedNodes].some(holdsBanner))) later()
    })
    changed.observe(page, { childList: true, subtree: true, characterData: true })
    // The root: its text size, its look (Dark, Sunlight) and the keyboard's classes start
    // afresh; anything else there (the navigation panel's foot moving the recording
    // banner) only weighs again what holds the room.
    const lookOf = () => `${root.getAttribute('data-theme')}|${root.style.getPropertyValue('--text-scale')}|${root.className}`
    let look = lookOf()
    const rootChanged = new MutationObserver(() => {
      const now = lookOf()
      if (now === look) return later()
      look = now
      afresh()
    })
    rootChanged.observe(root, { attributes: true, attributeFilter: ['style', 'class', 'data-theme'] })
    return () => {
      watcher.disconnect()
      pageWatcher.disconnect()
      changed.disconnect()
      rootChanged.disconnect()
      cancelAnimationFrame(frame)
      for (const banner of banners()) banner.style.removeProperty('--map-rail-room')
    }
  }, [])

  // The note: shown only where all of it is on the map and usable (clear of
  // the crosshair, its words and buttons inside it, over or under nothing
  // else on the map), else it waits in its place, unseen. Checked whenever
  // the map, its column, the credits and scale under it, the note, or what
  // it keeps off change size; when one of those comes or goes; and when one
  // moves without changing size (below). The class is set here, not through
  // React, so the note is never drawn in a frame where it doesn't fit.
  const leftRef = useRef<HTMLDivElement>(null)
  const noteRef = useRef<HTMLDivElement>(null)
  const onWaitsRef = useRef(onNoteWaits)
  onWaitsRef.current = onNoteWaits
  const hasNote = !!note
  useLayoutEffect(() => {
    const left = leftRef.current
    const slot = noteRef.current
    if (!hasNote || !left || !slot) return
    const page = left.closest('.app') ?? left.ownerDocument.body
    const mapBox = left.closest('.map-stage') ?? left.ownerDocument.documentElement
    const box = (el: Element) => el.getBoundingClientRect()
    let others: Element[] = []
    let waits: boolean | null = null
    const watcher = new ResizeObserver(() => check())
    const watch = () => {
      const now = [...page.querySelectorAll(NOTE_KEEPS_OFF)]
      if (now.length === others.length && now.every((el, i) => el === others[i])) return
      others = now
      watcher.disconnect()
      for (const el of [mapBox, left, left.querySelector('.map-foot'), slot, ...others]) if (el) watcher.observe(el)
    }
    const check = () => {
      const fits = noteMayShow({
        note: box(slot),
        map: box(mapBox),
        parts: [...slot.querySelectorAll('.map-hint-text, .map-hint .btn')].map(box),
        others: others.map(box),
        wordsSpill: wordsSpill(slot.querySelector('.map-hint-text')),
      })
      slot.classList.toggle('waits', !fits)
      if (fits) slot.removeAttribute('aria-hidden')
      else slot.setAttribute('aria-hidden', 'true')
      if (waits !== !fits) {
        waits = !fits
        onWaitsRef.current?.(waits)
      }
    }
    // Something on the map came or went (the recording banner, the navigation
    // panel): watch what is there now, and check again before the next frame.
    let frame = 0
    const changed = new MutationObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        watch()
        check()
      })
    })
    changed.observe(page, { childList: true, subtree: true })
    // Something on the map moved without changing size: the recording banner
    // hangs under the navigation panel by a variable on the root
    // (--nav-panel-bottom, NavPanel.tsx), and the search sheet follows the
    // keyboard by others (--visible-top, and the root's keyboard classes,
    // src/lib/keyboard-fit.ts). Check at once, before the next frame is drawn.
    const moved = new MutationObserver(() => check())
    moved.observe(left.ownerDocument.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })
    watch()
    check()
    return () => {
      changed.disconnect()
      moved.disconnect()
      watcher.disconnect()
      cancelAnimationFrame(frame)
      if (waits) onWaitsRef.current?.(false)
    }
  }, [hasNote])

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
      <div className="map-left" ref={leftRef}>
        {note && (
          <div ref={noteRef} className="map-note">
            {note}
          </div>
        )}
        <div className="map-foot" ref={footSlot} />
      </div>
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
