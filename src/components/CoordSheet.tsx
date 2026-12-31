import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { Position } from 'geojson'
import { COORD_FORMATS, formatCoord, type CoordFormat } from '../lib/coords'
import {
  blankEntry,
  cleanField,
  doubtZone,
  ENTRY_ROWS,
  entryFields,
  fillEntry,
  inBc,
  parseEntry,
  readEntry,
  separatorMoves,
  ZONE_KEY,
  type EntryField,
  type EntryValues,
} from '../lib/coord-entry'
import { bearingDeg } from '../lib/geo'
import { distanceM } from '../lib/geodesic'
import { lastFix } from '../lib/position'
import type { PlaceHit } from '../lib/place-search'
import { readRecents, rememberPosition } from '../lib/recent-positions'
import { formatBearing, formatDistance } from '../lib/units'
import './CoordSheet.css'

/** On the buttons: the lat/long ones by the names crews use. */
const FORMAT_NAMES: Record<CoordFormat, string> = {
  dd: 'DD',
  ddm: 'DDM',
  dms: 'DMS',
  utm: 'UTM',
  mgrs: 'MGRS',
  bcalbers: 'Albers',
}
/** Read back in these, whatever was typed. */
const READ_BACK: CoordFormat[] = ['ddm', 'dd', 'dms', 'utm', 'mgrs']
/** Your last GPS position counts as "you" for this long. */
const FIX_FRESH_MS = 10 * 60 * 1000
const PREVIEW_AFTER_MS = 250

/**
 * Tap the coordinate bar: go to a position or a named place. Each part of a
 * position has its own box with the number keys and hands over to the next
 * when it's full, so a radio call-in is typed as digits only. Pasting fills
 * the boxes. The map shows the place before anything is chosen.
 *
 * Text typed in the top box is only read as a position on Enter or an action:
 * the start of one ("49 0") is already a position, somewhere else.
 */
export default function CoordSheet({
  format: startFormat,
  center: centerNow,
  said: saidNow,
  search,
  onPreview,
  onGo,
  onDropPin,
  onNavigate,
  onClose,
}: {
  /** The app's coordinate setting: the boxes start in it. */
  format: CoordFormat
  /** Middle of the map: distances are measured from where it is when the sheet opens. */
  center: Position
  /** Something the map couldn't find room to say when the sheet opened (the place gone to is hidden in 3D). */
  said?: string
  search: (text: string) => PlaceHit[]
  /** Show it on the map, in the part below the sheet (`sheetBottom`, px from the top of the page). */
  onPreview: (position: Position, sheetBottom: number) => void
  onGo: (position: Position) => void
  onDropPin: (position: Position) => void
  onNavigate: (name: string, position: Position) => void
  onClose: () => void
}) {
  const [center] = useState(centerNow) // the map moves as places are shown
  const [said] = useState(saidNow)
  const [format, setFormat] = useState(startFormat)
  const [values, setValues] = useState<EntryValues>(() => blankEntry(startFormat, center))
  const [query, setQuery] = useState('')
  /** Name of the place the boxes hold, when it was found by name. */
  const [place, setPlace] = useState('')
  const [note, setNote] = useState('')
  /** Where the grid zone came from. Null: with a whole position that isn't in doubt. */
  const [zoneFrom, setZoneFrom] = useState<'map' | 'typed' | null>('map')
  /** Go was tapped too early: say what is missing. */
  const [asked, setAsked] = useState(false)
  const [recents] = useState(readRecents)
  const sheetRef = useRef<HTMLDivElement>(null)
  const queryRef = useRef<HTMLInputElement>(null)
  const boxes = useRef(new Map<string, HTMLInputElement>())
  const onPreviewRef = useRef(onPreview)
  onPreviewRef.current = onPreview

  const fields = entryFields(format)
  const { position, errors, missing } = readEntry(format, values)
  const error = Object.values(errors)[0] ?? (asked ? missing?.message : undefined)
  const typed = fields.some((f) => values[f.key] && values[f.key] !== blankEntry(format, center)[f.key])

  const typedPlace = useMemo(() => parseEntry(query), [query])
  const hits = useMemo(() => search(query), [query, search])
  /** What Enter or an action takes from the top box. */
  const fromQuery: { position: Position; name?: string } | null = typedPlace ?? (hits.length === 1 ? hits[0] : null)

  const focusBox = (key: string | undefined) => {
    const box = key && boxes.current.get(key)
    if (!box) return
    box.focus()
    box.select()
  }
  // Straight to the first empty box, with the number keys up.
  useEffect(() => {
    focusBox(fields.find((f) => !values[f.key])?.key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const lng = position?.[0]
  const lat = position?.[1]
  useEffect(() => {
    if (lng == null || lat == null) return
    const t = setTimeout(
      () => onPreviewRef.current([lng, lat], sheetRef.current?.getBoundingClientRect().bottom ?? 0),
      PREVIEW_AFTER_MS,
    )
    return () => clearTimeout(t)
  }, [lng, lat])

  /** Put a whole position in the boxes. */
  const fill = (next: CoordFormat, at: Position, name = '', why = '') => {
    setFormat(next)
    setZoneFrom(null)
    setValues(fillEntry(next, at))
    setPlace(name)
    setNote(why)
    setAsked(false)
    setQuery('')
    ;(document.activeElement as HTMLElement | null)?.blur() // the keyboard would hide the map
  }

  const useText = (text: string): boolean => {
    const hit = parseEntry(text)
    if (!hit) return false
    fill(hit.format, hit.position, '', hit.assumedWest ? 'No W or E given: read as West.' : '')
    setZoneFrom('typed') // by whoever wrote it
    return true
  }

  /** The top box holds nothing to go to. */
  const explainQuery = () => {
    setNote(hits.length ? 'Choose one from the list.' : 'That is not a position, or a name on the map.')
    queryRef.current?.focus()
  }

  const submitQuery = () => {
    if (useText(query)) return
    if (hits.length === 1) fill(format, hits[0].position, hits[0].name)
    else if (query.trim()) explainQuery()
  }

  const edit = (field: EntryField, index: number, raw: string) => {
    // A whole position pasted into one box.
    if (raw.length > field.max + 3 && useText(raw)) return
    const value = cleanField(field, raw)
    const grew = value.length > (values[field.key] ?? '').length
    const separator = field.letters ? /[ .,]$/.exec(raw) : /[^\d]$/.exec(raw)
    setValues({ ...values, [field.key]: value })
    setZoneFrom((from) => (field.key === ZONE_KEY[format] ? 'typed' : (from ?? 'typed')))
    setPlace('')
    setNote('')
    setAsked(false)
    if (separator ? separatorMoves(field, value, separator[0]) : grew && field.full(value))
      focusBox(fields[index + 1]?.key)
  }

  const onKeyDown = (field: EntryField, index: number) => (e: KeyboardEvent) => {
    if (e.key === 'Backspace' && !values[field.key] && index > 0) {
      e.preventDefault()
      const before = boxes.current.get(fields[index - 1].key)
      before?.focus()
      before?.setSelectionRange(before.value.length, before.value.length)
    } else if (e.key === 'Enter') {
      if (index < fields.length - 1) focusBox(fields[index + 1].key)
      else act(onGo)
    }
  }

  /** Run an action on the position, or say what still has to be typed. */
  const act = (action: (p: Position, name: string) => void) => {
    if (query.trim()) {
      // Typed in the top box and not taken over yet: that is what is meant.
      if (!fromQuery) return explainQuery()
      // Not in BC: perhaps half typed. Show what it says first, with the warning.
      if (typedPlace && !inBc(typedPlace.position)) return void useText(query)
      rememberPosition(fromQuery.position, fromQuery.name)
      return action(fromQuery.position, fromQuery.name ?? '')
    }
    if (!position) {
      setAsked(true)
      focusBox(Object.keys(errors)[0] ?? missing?.key)
      return
    }
    rememberPosition(position, place || undefined)
    action(position, place)
  }

  const paste = async () => {
    let text = ''
    try {
      text = await navigator.clipboard.readText()
    } catch {
      // Refused, or the phone won't let a page read it.
    }
    if (!text.trim()) {
      setNote('Hold a finger on the box above and choose Paste.')
      queryRef.current?.focus()
    } else if (!useText(text)) {
      setQuery(text.trim().slice(0, 80))
      setNote('No position found in what was copied.')
    }
  }

  const changeFormat = (next: CoordFormat) => {
    setAsked(false)
    setFormat(next)
    if (position) {
      setValues(fillEntry(next, position))
      setZoneFrom(null)
    } else {
      const blank = blankEntry(next, center)
      setZoneFrom('map')
      setValues(blank)
      // After the new boxes are there.
      setTimeout(() => focusBox(entryFields(next).find((f) => !blank[f.key])?.key), 0)
    }
  }

  const fix = lastFix()
  const here: Position | null = fix && Date.now() - fix.time < FIX_FRESH_MS ? [fix.lng, fix.lat] : null
  const from = here ?? center

  const zoneKey = ZONE_KEY[format]
  const zone = zoneKey ? values[zoneKey] : undefined
  // Any age: where the phone last was still tells one zone from the next.
  const doubt = zoneFrom ? doubtZone(format, values, fix ? [center, [fix.lng, fix.lat]] : [center]) : null
  const warned = doubt != null
  // The warning takes room from the boxes: keep the one being typed in whole.
  useEffect(() => {
    if (warned) document.activeElement?.scrollIntoView?.({ block: 'nearest' })
  }, [warned])

  return (
    <div ref={sheetRef} className="coord-sheet" role="dialog" aria-label="Go to a position">
      <div className="sheet-header">
        <h2 className="sheet-title">Go to a position</h2>
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="coord-scroll">
        <div className="coord-paste">
          <input
            ref={queryRef}
            value={query}
            onChange={(e) => {
              setNote('')
              setQuery(e.target.value)
            }}
            onPaste={(e) => {
              if (useText(e.clipboardData.getData('text'))) e.preventDefault()
            }}
            onKeyDown={(e) => e.key === 'Enter' && submitQuery()}
            placeholder="Paste, or type a name"
            aria-label="Paste a position, or type a name"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            enterKeyHint="search"
          />
          <button className="btn" onClick={paste}>
            Paste
          </button>
        </div>
        {query.trim().length >= 2 && (
          <div className="coord-list">
            {typedPlace && inBc(typedPlace.position) && (
              <button onClick={() => useText(query)}>
                <span>{formatCoord(typedPlace.position, typedPlace.format)}</span>
                <small>Position{typedPlace.assumedWest ? ', read as West' : ''}</small>
              </button>
            )}
            {hits.map((h, i) => (
              <button key={i} onClick={() => fill(format, h.position, h.name)}>
                <span>{h.name}</span>
                <small>{h.detail}</small>
              </button>
            ))}
            {!hits.length && !typedPlace && <p>No feature or fire with that name.</p>}
          </div>
        )}

        <div className="coord-formats" role="group" aria-label="Coordinate format">
          {COORD_FORMATS.map((f) => (
            <button key={f} aria-pressed={f === format} onClick={() => f !== format && changeFormat(f)}>
              {FORMAT_NAMES[f]}
            </button>
          ))}
        </div>

        {ENTRY_ROWS[format].map((row) => (
          <div className="coord-row" key={row.caption} role="group" aria-label={row.caption}>
            {zoneFrom === 'map' && zone && row.fields.some((f) => f.key === zoneKey) ? (
              <span className="coord-caption from-map">Zone {zone} is from the map: check it</span>
            ) : (
              <span className="coord-caption">{row.caption}</span>
            )}
            <div className="coord-boxes">
              {row.fields.map((field) => {
                const index = fields.indexOf(field)
                return (
                  <label key={field.key} style={{ flexGrow: field.max > 5 && field.optional ? 5 : field.max }}>
                    {field.before && <span className="coord-sign">{field.before}</span>}
                    <input
                      ref={(el) => {
                        if (el) boxes.current.set(field.key, el)
                        else boxes.current.delete(field.key)
                      }}
                      value={values[field.key] ?? ''}
                      onChange={(e) => edit(field, index, e.target.value)}
                      onKeyDown={onKeyDown(field, index)}
                      onFocus={(e) => e.target.select()}
                      inputMode={field.letters ? 'text' : 'numeric'}
                      autoCapitalize="characters"
                      autoComplete="off"
                      autoCorrect="off"
                      spellCheck={false}
                      enterKeyHint={index < fields.length - 1 ? 'next' : 'go'}
                      placeholder={field.hint}
                      aria-label={field.label}
                      aria-invalid={!!errors[field.key] || (asked && missing?.key === field.key)}
                    />
                    {field.after && <span className="coord-sign">{field.after}</span>}
                  </label>
                )
              })}
              {row.hemisphere &&
                (() => {
                  const { key, options } = row.hemisphere
                  const now = values[key]
                  return (
                    <button
                      className="coord-hemisphere"
                      aria-label={`${now}. Tap to change to ${options[0] === now ? options[1] : options[0]}`}
                      onClick={() => {
                        setValues({ ...values, [key]: options[0] === now ? options[1] : options[0] })
                        setPlace('')
                      }}
                    >
                      {now}
                      <small aria-hidden>⇅</small>
                    </button>
                  )
                })()}
            </div>
          </div>
        ))}

        <div className="coord-status" role="status">
          {said && !typed && !query && <p className="coord-note">{said}</p>}
          {error && <p className="coord-error">{error}</p>}
          {!error && note && <p className="coord-note">{note}</p>}
          {position && (
            <p className={inBc(position) ? '' : 'coord-note'}>
              {place && <strong>{place}: </strong>}
              {formatDistance(distanceM(from, position))} {formatBearing(bearingDeg(from, position), from)} from{' '}
              {here ? 'you' : 'the middle of the map'}.{!inBc(position) && ' That is outside BC: check it.'}
            </p>
          )}
        </div>

        {position && (
          <dl className="coord-readback" aria-label="The same position in other formats">
            {READ_BACK.filter((f) => f !== format).map((f) => (
              <div key={f}>
                <dt>{FORMAT_NAMES[f]}</dt>
                <dd>{formatCoord(position, f)}</dd>
              </div>
            ))}
          </dl>
        )}

        {!typed && !query && recents.length > 0 && (
          <div className="coord-list">
            <h3>Recent</h3>
            {recents.map((r) => (
              <button key={`${r.lng},${r.lat}`} onClick={() => fill(format, [r.lng, r.lat], r.name)}>
                <span>{r.name ?? formatCoord([r.lng, r.lat], format)}</span>
                {r.name && <small>{formatCoord([r.lng, r.lat], format)}</small>}
              </button>
            ))}
          </div>
        )}
      </div>
      {doubt && (
        // Outside the scrolling part, so the number keys can't hide it.
        <div className="coord-warning" role="alert">
          <p>
            {doubt.farM != null && <strong>Far from here ({formatDistance(doubt.farM)}): check the zone. </strong>}
            {doubt.better &&
              `In zone ${doubt.better.zone} the same numbers are ${formatDistance(doubt.better.distanceM)} away.`}
          </p>
          {doubt.better && zoneKey && (
            <button
              className="btn"
              onClick={() => {
                setValues({ ...values, [zoneKey]: doubt.better!.zone })
                setZoneFrom('typed')
              }}
            >
              Use {doubt.better.zone}
            </button>
          )}
        </div>
      )}
      <div className={`dock-actions${(query.trim() ? fromQuery : position) ? '' : ' waiting'}`}>
        <button className="btn" onClick={() => act(onDropPin)}>
          Drop pin
        </button>
        <button className="btn" onClick={() => act((p, name) => onNavigate(name || formatCoord(p, format), p))}>
          Navigate
        </button>
        <button className="btn primary" onClick={() => act(onGo)}>
          Go to
        </button>
      </div>
    </div>
  )
}
