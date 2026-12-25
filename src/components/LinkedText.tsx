import { memo, useMemo } from 'react'
import { splitPhoneLinks } from '../lib/phone-links'

/**
 * Text with its phone numbers as "tap to call" links. What counts as a phone
 * number is decided in src/lib/phone-links.ts (when in doubt, no link).
 * `phoneField`: the text is the value of a field that holds phone numbers.
 * Line breaks are kept by the box it sits in (white-space: pre-wrap).
 *
 * A seven-digit number says "no area code" on its link: it dials as written,
 * which does not connect where ten digits are needed, and the caller should
 * know why before tapping.
 *
 * The text is looked through once, not on every draw of the sheet around it.
 */
function LinkedText({ text, phoneField }: { text: string; phoneField?: boolean }) {
  const parts = useMemo(() => splitPhoneLinks(text, { phoneField }), [text, phoneField])
  return (
    <>
      {parts.map((part, i) =>
        typeof part === 'string' ? (
          part
        ) : (
          <a
            key={i}
            className={part.local ? 'tel-link tel-local' : 'tel-link'}
            href={part.href}
            aria-label={part.local ? `Call ${part.text}, no area code` : `Call ${part.text}`}
          >
            <PhoneIcon />
            {part.local ? (
              <span className="tel-lines">
                <span className="tel-number">{part.text}</span>
                <span className="tel-note">no area code</span>
              </span>
            ) : (
              <span className="tel-number">{part.text}</span>
            )}
          </a>
        ),
      )}
    </>
  )
}

export default memo(LinkedText)

/** A handset, drawn in the link's own colour (the phone emoji is black on
 * both iPhone and Android, which is lost on a dark sheet). */
function PhoneIcon() {
  return (
    <svg className="tel-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6.5 3.5 4 6c-.8.8-.9 2-.4 3 2.5 5 6.4 8.9 11.4 11.4 1 .5 2.2.4 3-.4l2.5-2.5c.6-.6.6-1.5 0-2.1l-2.8-2.8c-.6-.6-1.5-.6-2.1 0l-1.3 1.3c-2-1.1-3.6-2.7-4.7-4.7l1.3-1.3c.6-.6.6-1.5 0-2.1L8.6 3.5c-.6-.6-1.5-.6-2.1 0z" />
    </svg>
  )
}
