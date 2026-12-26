import { useCallback, useLayoutEffect, useRef, type MouseEvent, type PointerEvent } from 'react'
import SymbolPicture from './SymbolPicture'
import {
  MARK_FIRST_TYPES,
  MARK_MAP_KEEPS_PX,
  MARK_OFFER_LABEL,
  MARK_STILL_MS,
  markBodyHeight,
  markPlainCut,
  markScrollThumb,
  markScrollTo,
  tapChooses,
  type MarkOffer,
  type MarkPress,
  type MarkRow,
  type MarkType,
} from '../lib/mark'
import './toolbar.css'

/**
 * Where each line of what is between the line about where the pin went and
 * the types starts (the words under it, the button that offers to turn
 * location on), measured from the top of what scrolls. A line starts where
 * the one above it ends: the gap between two goes with the lower one.
 */
function wordStops(body: HTMLElement): number[] {
  const from = body.getBoundingClientRect().top - body.scrollTop
  const stops: number[] = []
  let bottom = -Infinity
  for (const part of body.querySelectorAll('.mark-sub > *')) {
    const r = part.getBoundingClientRect()
    if (!r.height) continue
    const top = r.top - from
    // Under what came before it: a new line. Beside it: the same one.
    if (top >= bottom - 1) stops.push(stops.length ? bottom : top)
    else if (stops.length === 1) stops[0] = Math.min(stops[0], top)
    bottom = Math.max(bottom, r.bottom - from)
  }
  return stops
}

/** The rows of type buttons as they are laid out, measured from the top of what scrolls. */
function typeRows(body: HTMLElement): MarkRow[] {
  const from = body.getBoundingClientRect().top - body.scrollTop
  const rows: MarkRow[] = []
  for (const button of body.querySelectorAll('.mark-type')) {
    const r = button.getBoundingClientRect()
    if (!r.height) continue
    const top = r.top - from
    const row = rows[rows.length - 1]
    // Buttons of one row start on the same line; the tallest one ends it.
    if (row && Math.abs(row.top - top) < 2) row.bottom = Math.max(row.bottom, r.bottom - from)
    else rows.push({ top, bottom: r.bottom - from })
  }
  return rows
}

/** Where the type after the first `count` starts, from the top of what scrolls (Infinity when there is none). */
function typeTop(body: HTMLElement, count: number): number {
  const next = body.querySelectorAll('.mark-type')[count]
  if (!next) return Infinity
  return next.getBoundingClientRect().top - (body.getBoundingClientRect().top - body.scrollTop)
}

/**
 * After Mark: the pin is saved already, and this asks what it is. A type is
 * one tap on a big button with the symbol's own picture; Done (or Back, or
 * just carrying on) keeps the pin as it is; Undo takes it away again.
 *
 * There are more types than fit. The first six show as they always have; the
 * rest are reached by scrolling the upper part of the sheet, and the row that
 * is cut off under the last whole one, with the scroll bar beside it, says
 * so (lib/mark.ts, markBodyHeight). The line that says where the pin went
 * stays at the top of that part; Undo, Photo, Edit and Done are under it and
 * never move.
 */
export default function MarkSheet({
  headline,
  subline,
  types,
  current,
  offer,
  photos,
  onType,
  onOffer,
  onUndo,
  onPhotos,
  onEdit,
  onDone,
  meant,
}: {
  /** Where the pin went, and why. */
  headline: string
  subline: string
  types: MarkType[]
  /** The pin's type now ('' = a plain pin). */
  current: string
  /** One more thing the sheet can do about where the pin is, or null. */
  offer: MarkOffer | null
  photos: { id: string; url: string }[]
  onType: (type: MarkType) => void
  /** With what the button said: it may no longer be possible. */
  onOffer: (shown: MarkOffer) => void
  onUndo: () => void
  onPhotos: (files: FileList) => void
  /** The full pin form: name, notes, any symbol. */
  onEdit: () => void
  onDone: () => void
  /**
   * False for a moment after the sheet opens: a tap then is the second touch
   * of a double tap on Mark (Undo sits where Mark was), not a choice. Done is
   * never held back: it changes nothing.
   */
  meant?: () => boolean
}) {
  const photoInputRef = useRef<HTMLInputElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const thumbRef = useRef<HTMLSpanElement>(null)
  /** Where a finger went down on the types, until the tap it may become. */
  const pressRef = useRef<MarkPress | null>(null)
  const scrolledAtRef = useRef(0)
  const act = (job: () => void) => () => {
    if (!meant || meant()) job()
  }

  /** The scroll bar: beside the part that scrolls, as long as it, its thumb where the types are. */
  const drawBar = useCallback(() => {
    const body = bodyRef.current
    const bar = barRef.current
    const thumb = thumbRef.current
    if (!body || !bar || !thumb) return
    const at = markScrollThumb({ viewport: body.clientHeight, content: body.scrollHeight, scrollTop: body.scrollTop })
    bar.hidden = !at
    if (!at) return
    bar.style.top = `${body.offsetTop}px`
    bar.style.height = `${body.clientHeight}px`
    thumb.style.height = `${at.height}px`
    thumb.style.transform = `translateY(${at.top}px)`
  }, [])

  /**
   * How much of the types shows. Upright, the sheet is as tall as the first
   * six and the top of the row after them (more rows on a tall phone, where
   * the map still keeps its room). Beside the map, with the phone on its
   * side, the sheet is as tall as the screen and shows what fits.
   */
  const fit = useCallback(() => {
    const body = bodyRef.current
    const sheet = body?.parentElement
    const frame = sheet?.parentElement
    if (!body || !sheet || !frame) return
    // Measuring lifts the height for a moment, and a list scrolled to its end
    // is pulled back up by that: where the types were is put back after it.
    const scrolledTo = body.scrollTop
    body.style.maxHeight = ''
    const rows = typeRows(body)
    if (rows.length) {
      // What the stylesheet gives it: the sheet leaves the map its 190 px, or is as tall as the screen.
      const cap = body.clientHeight
      const end = body.scrollHeight
      // The rows that hold the first six: those that start above the seventh type.
      const seventh = typeTop(body, MARK_FIRST_TYPES)
      const firstRows = rows.filter((row) => row.top < seventh - 1).length
      let height: number | null = null
      if (getComputedStyle(frame).flexDirection !== 'row') {
        // What the sheet has besides this part: its padding, the photos just added, Undo and Done.
        const rest = sheet.offsetHeight - body.offsetHeight
        height = markBodyHeight({ rows, firstRows, end, room: frame.clientHeight - rest - MARK_MAP_KEEPS_PX, cap })
      } else if (end > cap + 1) {
        // Beside the map: what fits, with the cut through a row and not between two.
        height = markPlainCut(rows, firstRows, cap)
      }
      if (height != null) body.style.maxHeight = `${height}px`
    }
    if (body.scrollTop !== scrolledTo) body.scrollTop = scrolledTo
    drawBar()
  }, [drawBar])

  // Before the first paint, and again when what the sheet says changes its
  // height: the line about where the pin went, the extra button, the photos.
  useLayoutEffect(fit, [fit, headline, subline, offer, photos.length, types.length])

  // And when the screen or the text changes size (the phone is turned, the
  // large-text setting, a font that arrives late).
  useLayoutEffect(() => {
    const body = bodyRef.current
    const frame = body?.parentElement?.parentElement
    if (!body) return
    window.addEventListener('resize', fit)
    const watcher = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit)
    if (watcher) {
      if (frame) watcher.observe(frame)
      // What scrolls, not the part it scrolls in: fitting changes that one's height.
      for (const part of body.children) watcher.observe(part)
    }
    return () => {
      window.removeEventListener('resize', fit)
      watcher?.disconnect()
    }
  }, [fit])

  // When the sheet opens on a type that is under the fold (the last one
  // chosen, used again): bring it into view, so the yellow button that says
  // what the pin is can be seen. Where the pin went still shows above it.
  // And where the first six and a cut-off row under them would not show
  // (a long line about the pin, large text, a small phone on its side):
  // what is between that line and the types gives way, a whole line at a time.
  useLayoutEffect(() => {
    const body = bodyRef.current
    const chosen = body?.querySelector<HTMLElement>('.mark-type[aria-pressed="true"]')
    if (!body || !chosen) return
    const rows = typeRows(body)
    const top = chosen.getBoundingClientRect().top - (body.getBoundingClientRect().top - body.scrollTop)
    const seventh = typeTop(body, MARK_FIRST_TYPES)
    const to = markScrollTo({
      rows,
      first: rows.filter((row) => row.top < seventh - 1).length,
      row: rows.findIndex((row) => Math.abs(row.top - top) < 2),
      viewport: body.clientHeight,
      end: body.scrollHeight,
      // The line that says where the pin went stays at the top, over what is scrolled.
      head: body.querySelector<HTMLElement>('.mark-where')?.offsetHeight ?? 0,
      stops: wordStops(body),
    })
    if (to > 0) body.scrollTop = to
    drawBar()
    // Only as it opens: after that the types are where the person scrolled them.
  }, [drawBar])

  const pressed = (e: PointerEvent<HTMLDivElement>) => {
    const body = e.currentTarget
    pressRef.current = {
      x: e.clientX,
      y: e.clientY,
      scrollTop: body.scrollTop,
      moving: performance.now() - scrolledAtRef.current < MARK_STILL_MS,
    }
  }
  /** A tap on a type, and not the end of a drag that scrolled them. */
  const tapped = (e: MouseEvent<HTMLButtonElement>): boolean => {
    const down = pressRef.current
    pressRef.current = null
    // No finger and no mouse (a keyboard, a switch): detail is 0 and nothing was dragged.
    if (e.detail === 0) return true
    return tapChooses(down, { x: e.clientX, y: e.clientY, scrollTop: bodyRef.current?.scrollTop ?? 0 })
  }

  return (
    <div className="feature-sheet mark-sheet" role="dialog" aria-label="Mark">
      {/* What scrolls: where the pin went, and the types. Undo and Done, below it, never do. */}
      <div
        className="mark-body"
        ref={bodyRef}
        onPointerDown={pressed}
        onScroll={() => {
          scrolledAtRef.current = performance.now()
          drawBar()
        }}
      >
        {/* Where the pin went stays at the top while the rest scrolls under it (toolbar.css). */}
        <div className="mark-where" role="status">
          {headline}
        </div>
        <div className="mark-sub">
          <span>{subline}</span>
          {offer && (
            <button className="btn mark-offer" data-offer={offer} onClick={act(() => onOffer(offer))}>
              {MARK_OFFER_LABEL[offer]}
            </button>
          )}
        </div>
        <div className="mark-types">
          {types.map((type) => (
            <button
              key={type.key || 'pin'}
              type="button"
              className="mark-type"
              data-type={type.key || 'pin'}
              aria-pressed={current === type.key}
              onClick={(e) => {
                if (tapped(e)) act(() => onType(type))()
              }}
            >
              <SymbolPicture symbol={type.key} />
              <span className="mark-type-label">{type.label}</span>
            </button>
          ))}
        </div>
      </div>
      {/* The phone hides its own scroll bar until the list moves; this one always shows that there is more. */}
      <div className="mark-scrollbar" ref={barRef} aria-hidden>
        <span ref={thumbRef} />
      </div>
      {photos.length > 0 && (
        <div className="mark-photos" aria-label={`${photos.length} photo${photos.length === 1 ? '' : 's'} added`}>
          {photos.map((p) => (
            <img key={p.id} src={p.url} alt="" />
          ))}
          <span>
            {photos.length} photo{photos.length === 1 ? '' : 's'} added
          </span>
        </div>
      )}
      <div className="mark-actions">
        <button className="btn" data-act="undo" onClick={act(onUndo)}>
          Undo
        </button>
        <button className="btn" data-act="photo" onClick={act(() => photoInputRef.current?.click())}>
          Photo
        </button>
        <button className="btn" data-act="edit" onClick={act(onEdit)}>
          Edit
        </button>
        <button className="btn primary" data-act="done" onClick={onDone}>
          Done
        </button>
        <input
          ref={photoInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) onPhotos(e.target.files)
            e.target.value = ''
          }}
        />
      </div>
    </div>
  )
}
