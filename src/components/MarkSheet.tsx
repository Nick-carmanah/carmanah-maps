import { useRef } from 'react'
import SymbolPicture from './SymbolPicture'
import { MARK_OFFER_LABEL, type MarkOffer, type MarkType } from '../lib/mark'
import './toolbar.css'

/**
 * After Mark: the pin is saved already, and this asks what it is. A type is
 * one tap on a big button with the symbol's own picture; Done (or Back, or
 * just carrying on) keeps the pin as it is; Undo takes it away again.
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
  const act = (job: () => void) => () => {
    if (!meant || meant()) job()
  }
  return (
    <div className="feature-sheet mark-sheet" role="dialog" aria-label="Mark">
      {/* What scrolls when the screen is small and the text large. Undo and Done, below it, never do. */}
      <div className="mark-body">
        <div className="mark-head">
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
        </div>
        <div className="mark-types">
          {types.map((type) => (
            <button
              key={type.key || 'pin'}
              type="button"
              className="mark-type"
              data-type={type.key || 'pin'}
              aria-pressed={current === type.key}
              onClick={act(() => onType(type))}
            >
              <SymbolPicture symbol={type.key} />
              <span className="mark-type-label">{type.label}</span>
            </button>
          ))}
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
      </div>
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
