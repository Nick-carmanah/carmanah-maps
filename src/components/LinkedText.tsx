import { splitPhoneLinks } from '../lib/phone-links'

/**
 * Text with its phone numbers as "tap to call" links. What counts as a phone
 * number is decided in src/lib/phone-links.ts (when in doubt, no link).
 * `phoneField`: the text is the value of a field that holds phone numbers.
 * Line breaks are kept by the box it sits in (white-space: pre-wrap).
 */
export default function LinkedText({ text, phoneField }: { text: string; phoneField?: boolean }) {
  return (
    <>
      {splitPhoneLinks(text, { phoneField }).map((part, i) =>
        typeof part === 'string' ? (
          part
        ) : (
          <a key={i} className="tel-link" href={part.href} aria-label={`Call ${part.text}`}>
            <PhoneIcon />
            <span className="tel-number">{part.text}</span>
          </a>
        ),
      )}
    </>
  )
}

/** A handset, drawn in the link's own colour (the phone emoji is black on
 * both iPhone and Android, which is lost on a dark sheet). */
function PhoneIcon() {
  return (
    <svg className="tel-icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M6.5 3.5 4 6c-.8.8-.9 2-.4 3 2.5 5 6.4 8.9 11.4 11.4 1 .5 2.2.4 3-.4l2.5-2.5c.6-.6.6-1.5 0-2.1l-2.8-2.8c-.6-.6-1.5-.6-2.1 0l-1.3 1.3c-2-1.1-3.6-2.7-4.7-4.7l1.3-1.3c.6-.6.6-1.5 0-2.1L8.6 3.5c-.6-.6-1.5-.6-2.1 0z" />
    </svg>
  )
}
