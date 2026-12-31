import { useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { copyText } from '../lib/clipboard'
import type { UserFeature } from '../lib/features'
import { readAttributes, type Layer } from '../lib/layers'
import { isPhoneLabel } from '../lib/phone-links'
import { navTargetPosition } from '../hooks/useNavigation'
import FeatureIcon from './FeatureIcon'
import FeatureStatLine from './FeatureStatLine'
import GoogleMapsButton from './GoogleMapsButton'
import LinkedText from './LinkedText'
import PhotoViewer from './PhotoViewer'
import './FeatureReadView.css'

export interface PhotoThumb {
  id: string
  url: string
}

export interface FeatureReadViewProps {
  feature: UserFeature
  /** The feature's layer, if it has one: gives the order of its fields. */
  layer?: Layer
  photos: PhotoThumb[]
  onClose: () => void
  /** Shows "Edit". Leave out for a feature that cannot be edited. */
  onEdit?: () => void
  /** Shows "Delete" (two taps). Leave out for a feature that cannot be deleted. */
  onDelete?: (id: string) => void
  /** Shows "Navigate". */
  onNavigate?: (id: string) => void
  /** More navigation actions (add to route, project from here, follow a line). */
  navigation?: ReactNode
  /** Extra main actions: buttons next to "Navigate", in the row that stays
   * in view while the rest scrolls. */
  actions?: ReactNode
  /** An extra line along the bottom of the sheet, e.g. where a built-in
   * pin's details come from. It stays in view too. */
  footer?: ReactNode
  /** Something to say first, at the top: a change the phone didn't store. */
  notice?: ReactNode
  /** A saved track's "Share with crew" (CrewShare.tsx), under its numbers. */
  crew?: ReactNode
}

/**
 * What a pin, line or area says, laid out to be read and acted on at phone
 * size: name, coordinates and elevation, the notes as plain wrapped text,
 * the attributes that have a value, photos, then the actions.
 *
 * Phone numbers in the notes and in attribute values are links that call
 * (LinkedText). The notes can be copied: the Copy button, or a long press on
 * the text.
 *
 * Nothing here changes the feature. FeatureSheet shows this first and swaps
 * to its edit form on "Edit"; with no `onEdit` and no `onDelete` it is a
 * complete read-only sheet.
 */
export default function FeatureReadView({
  feature,
  layer,
  photos,
  onClose,
  onEdit,
  onDelete,
  onNavigate,
  navigation,
  actions,
  footer,
  notice,
  crew,
}: FeatureReadViewProps) {
  const attributes = readAttributes(layer, feature)
  const [viewPhoto, setViewPhoto] = useState<string | null>(null)

  // Two-tap delete (native confirm dialogs are unreliable in embedded views).
  const [armed, setArmed] = useState(false)
  useEffect(() => {
    if (!armed) return
    const t = setTimeout(() => setArmed(false), 4000)
    return () => clearTimeout(t)
  }, [armed])

  return (
    <div className="feature-sheet feature-read">
      <div className="sheet-header">
        <FeatureIcon feature={feature} />
        <h2 className="read-name">{feature.name.trim() || 'No name'}</h2>
        {onEdit && (
          <button className="btn" onClick={onEdit}>
            ✎ Edit
          </button>
        )}
        <button className="btn" onClick={onClose}>
          Close
        </button>
      </div>
      <div className="sheet-scroll">
        {notice}
        <FeatureStatLine feature={feature} />
        {feature.geofence?.enabled && <div className="sheet-stat">🔔 Geofence alerts on</div>}
        {feature.geofence && !feature.geofence.enabled && <div className="sheet-stat">🔕 Geofence alerts off</div>}
        {crew}

        {feature.notes.trim() !== '' && <ReadNotes notes={feature.notes} />}

        {attributes.length > 0 && (
          <dl className="read-attrs">
            {attributes.map((a, i) => (
              <div className="read-attr" key={i}>
                <dt>{a.name}</dt>
                <dd>
                  <LinkedText text={a.value} phoneField={isPhoneLabel(a.name)} />
                </dd>
              </div>
            ))}
          </dl>
        )}

        {photos.length > 0 && (
          <div className="photo-strip">
            {photos.map((p) => (
              <span className="photo-thumb" key={p.id}>
                <img src={p.url} alt="Photo" onClick={() => setViewPhoto(p.url)} />
              </span>
            ))}
          </div>
        )}

        <div className="feature-links">
          <GoogleMapsButton position={navTargetPosition(feature)} />
        </div>

        {navigation}
      </div>

      {/* The main actions and the footer line sit under the scrolling part,
          so they are in reach and in view however long the notes are. */}
      {(onNavigate || actions || onDelete) && (
        <div className="sheet-row read-actions">
          {onNavigate && (
            <button className="btn primary" onClick={() => onNavigate(feature.id)}>
              🧭 Navigate
            </button>
          )}
          {actions}
          {onDelete && (
            <button
              className="btn danger"
              onClick={() => (armed ? onDelete(feature.id) : setArmed(true))}
            >
              {armed ? 'Tap again to delete' : 'Delete'}
            </button>
          )}
        </div>
      )}
      {footer && <div className="read-footer">{footer}</div>}

      {viewPhoto && <PhotoViewer url={viewPhoto} onClose={() => setViewPhoto(null)} />}
    </div>
  )
}

/** How long a finger rests on the notes before they are copied. */
const LONG_PRESS_MS = 500
/** A finger that moves further than this is scrolling, not pressing. */
const PRESS_SLOP_PX = 10

/**
 * The notes as plain wrapped text, with a Copy button. A long press on the
 * text (finger or pen) copies too; a mouse can select the text instead.
 */
function ReadNotes({ notes }: { notes: string }) {
  const [held, setHeld] = useState(false)
  const [result, setResult] = useState<'copied' | 'failed' | null>(null)
  useEffect(() => {
    if (!result) return
    const t = setTimeout(() => setResult(null), 2500)
    return () => clearTimeout(t)
  }, [result])

  /** One long press: where it began, its timer, and how far it has got. */
  const press = useRef<{ x: number; y: number; timer: number; ripe: boolean; done: boolean } | null>(null)
  const endPress = () => {
    if (press.current) clearTimeout(press.current.timer)
    press.current = null
    setHeld(false)
  }
  useEffect(() => endPress, [])

  const onPointerDown = (e: PointerEvent) => {
    endPress()
    if (e.pointerType === 'mouse' || !e.isPrimary) return
    // A press on a phone number is the phone's own business (call, or its menu).
    if ((e.target as Element).closest('a, button')) return
    const p = { x: e.clientX, y: e.clientY, ripe: false, done: false, timer: 0 }
    p.timer = window.setTimeout(() => {
      p.ripe = true
      setHeld(true)
      navigator.vibrate?.(15)
      // Chrome and Android copy now. Safari only copies from inside a touch
      // handler, so the release below tries again.
      copyText(notes).then((ok) => {
        if (!ok) return
        p.done = true
        setResult('copied')
      })
    }, LONG_PRESS_MS)
    press.current = p
  }
  const onPointerMove = (e: PointerEvent) => {
    const p = press.current
    if (p && !p.ripe && Math.hypot(e.clientX - p.x, e.clientY - p.y) > PRESS_SLOP_PX) endPress()
  }
  const onPointerUp = () => {
    const p = press.current
    endPress()
    if (p?.ripe && !p.done) copyText(notes).then((ok) => setResult(ok || p.done ? 'copied' : 'failed'))
  }

  return (
    <div className={`read-notes${held ? ' held' : ''}`}>
      <div className="read-notes-head">
        <span className="attr-title">Notes</span>
        <button
          className="btn small copy-btn"
          onClick={() => copyText(notes).then((ok) => setResult(ok ? 'copied' : 'failed'))}
          title="Copy the notes"
          aria-live="polite"
        >
          {result === 'copied' ? '✓ Copied' : result === 'failed' ? 'Could not copy' : '⧉ Copy'}
        </button>
      </div>
      <div
        className="read-notes-text"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={endPress}
        onPointerLeave={endPress}
        // Android raises its own long-press menu; ours has the press.
        onContextMenu={(e) => press.current && e.preventDefault()}
      >
        <LinkedText text={notes} />
      </div>
    </div>
  )
}
