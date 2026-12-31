import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Map as MlMap } from 'maplibre-gl'
import type { Position } from 'geojson'
import { HIDDEN_PLACE_NOTE, watchPlace, type PlaceSeen } from '../map/hidden-place'
import { NOTE_KEEPS_OFF, noteMayShow, wordsSpill } from '../lib/map-note'
import './HiddenPlaceNote.css'

/** Between the note and what it hangs under. */
const GAP_PX = 8
/** What else on the map it keeps off, besides what the map's other note does: that note, the "No map" card, the scale bar and credits. */
const KEEPS_OFF_TOO = '.map-note:not(.waits), .map-notice, .map-foot'

/**
 * In 3D, when the place a Go to sent the map to is hidden behind nearer
 * ground (src/map/hidden-place.ts), a line under the coordinate bar, where
 * the position gone to is read: the place is behind the slope in front, and
 * tilting less or turning the map shows it. Nothing moves by itself. It goes
 * as soon as the place shows, or the map is moved off it; never on the flat
 * map.
 *
 * Go to's ring (`ringLayer`) is not drawn meanwhile, nor while the camera is
 * too close to the ground to read (the readout says so): the place is
 * straight behind the crosshair, so anything drawn at it lands on the
 * crosshair and says "here", which the ground there is not. It is drawn again
 * when the place shows.
 *
 * The note hangs under the coordinate bar, and under the navigation panel
 * and the recording banner where they hang there too. It shows only where
 * all of it is on the map and usable, as the map's other note
 * (src/lib/map-note.ts): clear of the crosshair, its words whole on their
 * line, over or under nothing else on the map (the buttons, the other note,
 * the scale bar and credits); otherwise it waits there, unseen, and
 * `onWaits` hears so (MapView puts a dot on the coordinate bar, and its
 * words in Go to's sheet).
 */
export default function HiddenPlaceNote({
  map,
  place,
  ringLayer,
  onWaits,
}: {
  map: MlMap | null
  /** The place Go to sent the map to; null while there is none to watch (Go to's sheet open). */
  place: Position | null
  ringLayer?: string
  /** Whether the note is waiting, unseen, for want of room (false when it shows, or when there is none). */
  onWaits?: (waits: boolean) => void
}) {
  const [seen, setSeen] = useState<PlaceSeen | null>(null)
  useEffect(() => {
    setSeen(null)
    if (!map || !place) return
    return watchPlace(map, place, setSeen)
  }, [map, place])

  const ringHidden = seen === 'hidden' || seen === 'too-close'
  useEffect(() => {
    if (!map || !ringLayer || !ringHidden) return
    const show = (visibility: 'none' | 'visible') => {
      if (map.getLayer(ringLayer)) map.setLayoutProperty(ringLayer, 'visibility', visibility)
    }
    show('none')
    return () => show('visible')
  }, [map, ringLayer, ringHidden])

  if (seen !== 'hidden') return null
  return <PlacedNote texts={HIDDEN_PLACE_NOTE} onWaits={onWaits} />
}

/** The note in its place, saying the first of `texts` that fits on its line there. */
function PlacedNote({ texts, onWaits }: { texts: readonly string[]; onWaits?: (waits: boolean) => void }) {
  const noteRef = useRef<HTMLDivElement>(null)
  const onWaitsRef = useRef(onWaits)
  onWaitsRef.current = onWaits
  useLayoutEffect(() => {
    const note = noteRef.current
    const stage = note?.closest('.map-stage')
    if (!note || !stage) return
    const lines = [...note.querySelectorAll<HTMLElement>('.hidden-place-text')]
    const page = note.closest('.app') ?? note.ownerDocument.body
    const box = (el: Element) => el.getBoundingClientRect()
    const place = () => {
      const s = box(stage)
      const bar = stage.querySelector('.coord-bar')
      if (!bar) return wait(true)
      const b = box(bar)
      // Under the coordinate bar, and under what else hangs from it over the note's place.
      let top = b.bottom
      for (const el of page.querySelectorAll('.nav-panel, .track-chip')) {
        sized.observe(el)
        const o = box(el)
        if (o.width > 0 && o.height > 0 && o.left < b.right && o.right > b.left) top = Math.max(top, o.bottom)
      }
      top += GAP_PX
      note.style.left = `${b.left - s.left}px`
      note.style.top = `${top - s.top}px`
      note.style.maxWidth = `${b.width}px`
      const others = [...page.querySelectorAll(`${NOTE_KEEPS_OFF}, ${KEEPS_OFF_TOO}`)].filter((el) => !note.contains(el))
      // The first wording whole on its line there, and clear of all else (the buttons beside it on a small phone).
      let fits = false
      for (const [i, line] of lines.entries()) {
        for (const [j, other] of lines.entries()) other.hidden = j !== i
        fits = noteMayShow({ note: box(note), map: s, parts: [box(line)], others: others.map(box), wordsSpill: wordsSpill(line) })
        if (fits) break
      }
      wait(!fits)
    }
    let said: boolean | null = null
    const wait = (waits: boolean) => {
      note.classList.toggle('waits', waits)
      if (waits) note.setAttribute('aria-hidden', 'true')
      else note.removeAttribute('aria-hidden')
      if (said !== waits) onWaitsRef.current?.((said = waits))
    }
    // Checked when the map, the note, or what it hangs under changes size,
    // when anything on the page comes or goes, and when something moves by a
    // variable or a class on the root (the navigation panel's foot, the
    // keyboard), before the next frame is drawn.
    const sized = new ResizeObserver(() => place())
    sized.observe(stage)
    sized.observe(note)
    let frame = 0
    const changed = new MutationObserver(() => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        place()
      })
    })
    changed.observe(page, { childList: true, subtree: true })
    const moved = new MutationObserver(() => place())
    moved.observe(note.ownerDocument.documentElement, { attributes: true, attributeFilter: ['style', 'class'] })
    place()
    return () => {
      sized.disconnect()
      changed.disconnect()
      moved.disconnect()
      cancelAnimationFrame(frame)
      if (said) onWaitsRef.current?.(false)
    }
  }, [])
  return (
    <div ref={noteRef} className="hidden-place-note waits" role="status" aria-hidden="true">
      {texts.map((text) => (
        <span key={text} className="hidden-place-text">
          {text}
        </span>
      ))}
    </div>
  )
}
