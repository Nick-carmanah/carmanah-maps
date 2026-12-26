import { isCancelled, netFailure, netStatus, type NetFailure } from './net'

/**
 * What went wrong, in plain words, for a message on screen. The app's own
 * errors are written for people already and pass through as they are; what
 * the browser or a library says ("The operation failed because it would
 * cause the application to exceed its storage quota", "Failed to execute
 * 'objectStore' on 'IDBTransaction'") is put into words a crew can act on.
 * The original stays in the developer console where it was logged.
 */

export const PHONE_FULL =
  'This phone is full. Free some space (old photos and videos, or offline areas you no longer need), then try again.'

export const COULD_NOT_SAVE =
  "This phone couldn't save it. If the phone is nearly full, free some space and try again; if not, close the app, open it again and try again."

export const COULD_NOT_READ_FILE = "The phone couldn't read the file. Pick it again, or copy it to the phone first."

export const NOT_ALLOWED = "The phone didn't allow it."

export const SOMETHING_WRONG = 'Something went wrong. Try again; if it keeps happening, tell Carmanah what you were doing.'

/** No connection, a connection too weak to answer, or a server error, in words. */
export function netProblem(failure: NetFailure, status?: number): string {
  if (failure === 'offline') return 'There is no signal. Try again when you have signal.'
  if (failure === 'no-answer') return "The signal is too weak: the server didn't answer. Try again with a better signal."
  if (status === 404 || status === 410) return "It isn't on the server any more."
  if (status === 401 || status === 403) return 'The server refused it: it may need a sign-in this app can’t do.'
  if (status !== undefined && status >= 500) return "The server isn't working right now. Try again later."
  return 'The server refused it.'
}

// What browsers say when a request couldn't be made at all.
const FETCH_FAILED = /^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|Network request failed|The network connection was lost\.?|The Internet connection appears to be offline\.?)$/i
// The browser's database, in any of its words.
const STORAGE_WORDS = /\b(IDB\w*|IndexedDB|objectStore|object store|transaction|database)\b/i
// Programmers' words that mean the app itself went wrong.
const PROGRAM_WORDS =
  /\b(undefined|null|is not a function|is not iterable|is not defined|Cannot read propert|not an object|Expected instance of|Unexpected token|Unexpected end of|Maximum call stack)\b/i
const HTTP_STATUS = /\bHTTP (\d{3})\b/

/** A message to show for this error, in plain words. */
export function plainError(err: unknown): string {
  const failure = netFailure(err)
  if (failure) return netProblem(failure, netStatus(err))

  const name = (err as { name?: unknown } | null | undefined)?.name
  const message = String((err as { message?: unknown } | null | undefined)?.message ?? (typeof err === 'string' ? err : '')).trim()

  if (name === 'QuotaExceededError' || /\bquota\b/i.test(message)) return PHONE_FULL
  if (STORAGE_WORDS.test(message) || name === 'TransactionInactiveError' || name === 'VersionError' || name === 'DataCloneError') {
    return COULD_NOT_SAVE
  }
  if (isCancelled(err)) return 'It was stopped before it finished.'
  if (name === 'NotReadableError') return COULD_NOT_READ_FILE
  if (name === 'NotAllowedError' || name === 'SecurityError') return NOT_ALLOWED
  if (name === 'TypeError' && FETCH_FAILED.test(message)) return netProblem('offline')
  if (FETCH_FAILED.test(message)) return netProblem('offline')
  const http = HTTP_STATUS.exec(message)
  if (http) return netProblem('server', Number(http[1]))
  if (
    !message ||
    PROGRAM_WORDS.test(message) ||
    name === 'TypeError' ||
    name === 'RangeError' ||
    name === 'ReferenceError' ||
    name === 'InvalidStateError' ||
    name === 'UnknownError' ||
    /^Failed to execute\b/.test(message)
  ) {
    return SOMETHING_WRONG
  }
  return sentence(message)
}

/** A message as a sentence: a capital to start and a full stop at the end. */
export function sentence(text: string): string {
  const t = text.trim()
  if (!t) return t
  const first = t[0].toUpperCase() + t.slice(1)
  return /[.!?…)]$/.test(first) ? first : `${first}.`
}

/** A sentence to follow a colon: "Couldn't share: the phone didn't allow it." */
export function lowerFirst(text: string): string {
  // Not when the first word is a name or a code ("BC Wildfire…", "GPS…").
  return /^[A-Z][a-z]/.test(text) ? text[0].toLowerCase() + text.slice(1) : text
}
