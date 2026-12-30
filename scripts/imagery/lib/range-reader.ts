// Reads band files by byte range, for the whole build (raster.ts hands every
// request geotiff makes to it):
//
// - at most `maxConcurrent` requests at a time (Copernicus allows a free
//   account 4 connections), one limit shared by every file;
// - each request signed as it is sent, after its turn comes, when the file
//   needs it (s3-sign.ts): a header signature is good for minutes, a build
//   runs for hours;
// - waiting and retrying through what an hours-long run meets: HTTP 429,
//   408 and 5xx, a dropped connection, an answer cut short. Each wait
//   doubles from a second up to two minutes, or is what the server's
//   Retry-After asks (seconds or a date), cut to two minutes: about eight
//   minutes of waiting in all before one request gives up, twenty at most;
//   `--resume` carries on from there;
// - and a refused file (403, 404…) stops it at once, saying which file, the
//   HTTP status, the S3 error code and what to check.
//
// Nothing that could reveal a key goes into an error or the log: not the
// Authorization header, and not an error answer's body (S3 echoes the access
// key id and the signature in some). Only the status and the S3 code.
//
// No dependencies, so the root tests reach it (raster.ts needs geotiff).

import { s3ErrorCode, type Signer } from './s3-sign.ts'

export interface RangeResponse {
  status: number
  headers: Headers
  data: ArrayBuffer
}

/** Reads `url` with these request headers (geotiff's Range); answers 2xx, or throws. */
export type RangeRead = (url: string, headers: Record<string, string>, signal?: AbortSignal) => Promise<RangeResponse>

export interface ReaderOptions {
  maxConcurrent: number
  /** Signs each request to the files that need it, as it is sent. */
  sign?: Signer
  /** Tries after the first. Default 10. */
  retries?: number
  /** First wait; doubles each try. Default 1 s. */
  baseDelayMs?: number
  /** Longest wait, Retry-After included. Default 2 minutes. */
  maxDelayMs?: number
  /** For the build's log: each retry, in a line. */
  log?: (line: string) => void
  fetch?: typeof fetch
}

/**
 * How long a Retry-After header asks to wait, in milliseconds: its seconds,
 * or the time until its HTTP date. Null when there is none (or it is blank,
 * or neither): then the reader's own doubling wait applies.
 */
export function retryAfterMs(header: string | null, now = Date.now()): number | null {
  const value = header?.trim()
  if (!value) return null
  if (/^\d+$/.test(value)) return Number(value) * 1000
  // An HTTP date has a day's and a month's name; Date.parse would take "-5" as a year.
  const when = /[A-Za-z]{3}/.test(value) ? Date.parse(value) : NaN
  return Number.isFinite(when) ? Math.max(0, when - now) : null
}

/** A file the server refused: not retried. The message says what to check. */
export class FileRefused extends Error {
  // Plain fields: Node runs these scripts by stripping types only.
  readonly status: number
  readonly code: string | null
  readonly file: string
  constructor(message: string, status: number, code: string | null, file: string) {
    super(message)
    this.status = status
    this.code = code
    this.file = file
  }
}

/** The file, for messages: the address without its query (a public path, never a signature). */
const fileOf = (url: string) => {
  const u = new URL(url)
  return `${u.host}${u.pathname}`
}

/**
 * What a failed fetch says, without anything from the request. A network
 * failure carries its reason in `cause` (ECONNRESET, "other side closed");
 * an error from making the request (a header Node won't send) repeats the
 * header's value in its message, so that message is never shown.
 */
function reasonOf(err: unknown): string {
  const e = err as { name?: string; message?: string; cause?: { code?: string; message?: string } }
  if (e.cause?.code && /^[A-Z][A-Z0-9_]*$/.test(e.cause.code)) return e.cause.code
  const said = e.cause?.message ?? ''
  return said && !/header|authori[sz]ation|credential|signature|x-amz/i.test(said) ? said.slice(0, 200) : `${e.name ?? 'Error'}, detail not shown`
}

/** A fetch that failed before anything was sent (no cause: not the network). Retrying won't help. */
const notSent = (err: unknown) => err instanceof TypeError && !(err as { cause?: unknown }).cause

function refusal(status: number, code: string | null, url: string, signed: boolean): FileRefused {
  const file = fileOf(url)
  const what = `HTTP ${status}${code ? ` ${code}` : ''}`
  let check: string
  if (status === 403 && code === 'RequestTimeTooSkewed') {
    check = "This Mac's clock is more than 15 minutes off: set it right (System Settings → General → Date & Time), then run again with --resume."
  } else if (status === 403 && signed) {
    check =
      'Check the keys: CDSE_S3_ACCESS_KEY and CDSE_S3_SECRET_KEY must be a pair made together at https://eodata-s3keysmanager.dataspace.copernicus.eu ' +
      "and not past the end date picked when they were made (make a new pair if they are). Then run again with --resume."
  } else if (status === 401 || status === 403) {
    check = "The file can't be read without keys, or not with these."
  } else if (status === 404) {
    check = "The file isn't there: the catalogue may have changed since the search. Run the build again (with --resume) to search again."
  } else {
    check = 'Run again with --resume; if it says the same, the file or its server has a problem.'
  }
  return new FileRefused(`${file} was refused: ${what}. ${check}`, status, code, file)
}

export function rangeReader(o: ReaderOptions): RangeRead {
  const send = o.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const retries = o.retries ?? 10
  const base = o.baseDelayMs ?? 1000
  const longest = o.maxDelayMs ?? 120_000
  let active = 0
  const queue: (() => void)[] = []
  const acquire = () =>
    new Promise<void>((go) => {
      if (active < o.maxConcurrent) {
        active++
        go()
      } else queue.push(go)
    })
  const release = () => {
    const next = queue.shift()
    if (next) next()
    else active--
  }

  return async (url, headers, signal) => {
    for (let attempt = 0; ; attempt++) {
      let why: string
      let after: number | null = null
      await acquire()
      let signing = true
      try {
        // Signed now, once its turn has come: never a signature made minutes earlier.
        const auth = o.sign?.(url, new Date()) ?? null
        signing = false
        const res = await send(url, { headers: { ...headers, ...(auth ?? {}) }, signal })
        if (res.status === 429 || res.status === 408 || res.status >= 500) {
          await res.arrayBuffer().catch(() => {})
          why = `HTTP ${res.status}`
          after = retryAfterMs(res.headers.get('retry-after'))
        } else if (!res.ok) {
          // Only the S3 code is taken from the body; the body itself goes nowhere.
          const code = s3ErrorCode(await res.text().catch(() => ''))
          throw refusal(res.status, code, url, auth !== null)
        } else {
          const data = await res.arrayBuffer()
          // A body sent compressed has its compressed length in Content-Length: not comparable.
          const length = res.headers.get('content-encoding') ? null : res.headers.get('content-length')
          if (length === null || Number(length) === data.byteLength) return { status: res.status, headers: res.headers, data }
          why = `the answer was cut short (${data.byteLength} of ${length} bytes)`
        }
      } catch (err) {
        // A refusal, or an address that can't be signed (asking again won't change it).
        if (err instanceof FileRefused || signing) throw err
        if (signal?.aborted) throw err
        if (notSent(err)) {
          throw new Error(
            `${fileOf(url)}: the request couldn't be made (${reasonOf(err)}, as it could repeat the request's headers). ` +
              'Check that CDSE_S3_ACCESS_KEY and CDSE_S3_SECRET_KEY hold nothing but the keys.',
          )
        }
        why = `the connection failed (${reasonOf(err)})`
      } finally {
        release()
      }
      if (attempt >= retries) {
        throw new Error(`${fileOf(url)} couldn't be read: ${why}, ${attempt + 1} times. Run again with --resume to carry on from the tiles already made.`)
      }
      const wait = Math.min(longest, after ?? base * 2 ** attempt)
      o.log?.(`  retry   ${fileOf(url)}: ${why}; again in ${Math.round(wait / 100) / 10} s (${attempt + 1} of ${retries})`)
      await new Promise((r) => setTimeout(r, wait))
    }
  }
}
