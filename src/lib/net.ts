/**
 * One time limit for everything the app asks of a server outside the phone:
 * the map tiles, satellite, terrain, live fires, a file behind a link or a
 * QR code, and the checks "Send this area as a map" makes.
 *
 * With one weak bar a phone often gets a connection that is accepted and then
 * never answered. A plain fetch() waits for that forever, so the app looked
 * busy, or blank, and said nothing. fetchWithin() gives up waiting for an
 * answer when its server has sent nothing over the network for
 * ANSWER_WAIT_MS, to this request or any other, and at REQUEST_CAP_MS (30 s)
 * in all; and reading an answer, when it has sent nothing more for
 * ANSWER_WAIT_MS. A slow answer that keeps arriving is never cut off, so a
 * big file on a weak signal still downloads, and requests waiting their turn
 * behind it aren't given up on early. Time is measured with a clock that only
 * moves forward; coming back from the background gives a fresh wait.
 *
 * Some waits are strict, with their own limit whatever the server is doing:
 * the map's TileJSON (4 s, a saved copy is ready), a file behind a link (30 s,
 * saying "still waiting" at 8 s: a website can be slow to start sending), and
 * each read of a saved area's download (20 s: a read that never answers
 * counts as a dropped connection there, and the download waits and carries
 * on as it always has).
 *
 * Errors say why, in `failure`, so the screen can say what is going on:
 * no signal, a connection too weak to answer, or a server that answered with
 * an error. They are plain Error objects on purpose: MapLibre passes errors
 * from the map's tile protocols between its threads, and only plain ones
 * survive the trip.
 */

/** How long to wait for an outside server to answer, or to send the next
 * part of its answer, before giving up. */
export const ANSWER_WAIT_MS = 8000

/** Why a request to an outside server failed. */
export type NetFailure =
  /** No connection at all: airplane mode, no signal, no internet behind the Wi-Fi. */
  | 'offline'
  /** Connected, but nothing came back in time: one weak bar. */
  | 'no-answer'
  /** The server answered, with an error. */
  | 'server'

export interface NetError extends Error {
  failure: NetFailure
  /** The server's answer, for 'server'. */
  status?: number
}

/** An error that says why an outside request failed. */
export function netError(failure: NetFailure, message: string, status?: number): NetError {
  const err = new Error(message) as NetError
  err.failure = failure
  if (status !== undefined) err.status = status
  return err
}

/** Why an outside request failed, or null if the error isn't one of those. */
export function netFailure(err: unknown): NetFailure | null {
  const failure = (err as { failure?: unknown } | null | undefined)?.failure
  return failure === 'offline' || failure === 'no-answer' || failure === 'server' ? failure : null
}

/** The status of a 'server' failure, when there is one. */
export function netStatus(err: unknown): number | undefined {
  const status = (err as { status?: unknown } | null | undefined)?.status
  return typeof status === 'number' ? status : undefined
}

/** Did the caller cancel it (not a failure)? */
export function isCancelled(err: unknown): boolean {
  return (err as { name?: unknown } | null | undefined)?.name === 'AbortError'
}

const cancelled = () => new DOMException('The request was cancelled', 'AbortError')

function hostOf(url: string): string {
  try {
    return new URL(url, typeof location === 'undefined' ? 'https://x.invalid/' : location.href).host || url
  } catch {
    return url
  }
}

/** How long any one request may wait for an answer, however busy its server is. */
export const REQUEST_CAP_MS = 30_000

/**
 * The header the website's service worker puts on an answer it took from its
 * own cache (vite.config.ts). Such an answer says nothing about the server or
 * the signal, so it never counts as having heard from the server.
 */
export const FROM_CACHE_HEADER = 'x-carmanah-from-cache'

/** A clock that only moves forward: the phone's date can be changed, or jump. */
const clock = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())

/**
 * When the app last came back to the front. A request in flight while the app
 * was put away gets a fresh wait from here: whatever the clock did meanwhile,
 * it is neither failed at once nor left waiting for the time it was away.
 */
let resumedAt = -Infinity
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resumedAt = clock()
  })
}
if (typeof window !== 'undefined') window.addEventListener('pageshow', () => (resumedAt = clock()))

/** The app came back to the front (tests; the browser's own events do this). */
export function noteResumed(): void {
  resumedAt = clock()
}

/** When each outside server last sent anything over the network, to any request (clock()). */
const heardFrom = new Map<string, number>()

/** Has this server sent anything over the network, to any request, in the last `ms`? */
export function heardFromLately(host: string, ms: number): boolean {
  return clock() - (heardFrom.get(host) ?? -Infinity) < ms
}

/** Forget what servers were heard from, and when the app last came back (tests). */
export function forgetServers(): void {
  heardFrom.clear()
  resumedAt = -Infinity
}

export interface WaitOptions {
  /** How long to wait with nothing heard; ANSWER_WAIT_MS unless said otherwise. */
  ms?: number
  /**
   * Strict: give up when this request has had no answer for `ms`, however
   * busy its server is. For waits that must stay short (the map's TileJSON,
   * with a saved copy ready) or that are retried anyway (a saved area's reads).
   */
  strict?: boolean
  /** The longest any request waits for its answer, however busy its server (not strict). */
  capMs?: number
  /** Call `onSlow` once this request has waited this long, and keep waiting (up to `ms`). */
  slowMs?: number
  onSlow?: () => void
  /** The fetch to use (tests, or a fetch that is already wrapped). */
  fetch?: typeof fetch
}

/**
 * fetch(), with an end to the wait.
 *
 * Waiting for the answer, it gives up when its server has sent nothing over
 * the network for `ms` (to this request or any other), or when it has waited
 * `capMs` (30 s) in all. The browser makes requests to one server wait their
 * turn (about six at a time), and on a slow connection the waiting ones hear
 * nothing for a while as the others arrive: those aren't failed while the
 * server is still sending, but none waits past the cap. A connection that is
 * accepted and never answers sends nothing to anyone, and everything to that
 * server gives up together, at `ms`. A strict wait ignores the server's other
 * answers: no answer to this request for `ms` and it gives up.
 *
 * Reading the answer, it gives up when this answer has sent nothing more for
 * `ms`; a slow answer that keeps coming is never cut off.
 *
 * The caller's own `signal` still cancels it (an AbortError, as with fetch).
 * Giving up rejects with a NetError, 'no-answer'; no connection at all is
 * 'offline'. An answer with an error status is returned as it is, as fetch
 * does: the caller decides what it means.
 */
export async function fetchWithin(url: string, init: RequestInit = {}, opts: WaitOptions = {}): Promise<Response> {
  const ms = opts.ms ?? ANSWER_WAIT_MS
  const strict = opts.strict ?? false
  const capMs = strict ? ms : Math.max(ms, opts.capMs ?? REQUEST_CAP_MS)
  const slowMs = opts.onSlow ? Math.min(opts.slowMs ?? ms, ms) : Infinity
  const doFetch = opts.fetch ?? ((input: RequestInfo | URL, request?: RequestInit) => fetch(input, request))
  const outer = init.signal ?? undefined
  if (outer?.aborted) throw cancelled()
  const host = hostOf(url)

  const controller = new AbortController()
  let gaveUp = false
  let saidSlow = false
  let answered = false
  let waitingSince = clock()
  let timer: ReturnType<typeof setTimeout> | undefined
  const stopClock = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const check = () => {
    const now = clock()
    // This request's own wait, from when it started (or the app came back).
    const own = now - Math.max(waitingSince, resumedAt)
    // Silence from its server: nothing to this request, nor to any other.
    const quiet = strict || answered ? own : now - Math.max(waitingSince, resumedAt, heardFrom.get(host) ?? -Infinity)
    if (!saidSlow && !answered && own >= slowMs) {
      saidSlow = true
      opts.onSlow?.()
    }
    if (quiet >= ms || own >= capMs) {
      gaveUp = true
      controller.abort()
      return
    }
    const next = Math.min(ms - quiet, capMs - own, saidSlow || answered ? Infinity : slowMs - own)
    timer = setTimeout(check, Math.max(1, next))
  }
  const startClock = () => {
    stopClock()
    waitingSince = clock()
    timer = setTimeout(check, Math.min(ms, slowMs))
  }
  let fromNetwork = true
  const heard = () => {
    if (fromNetwork) heardFrom.set(host, clock())
  }
  const onOuterAbort = () => {
    stopClock()
    controller.abort()
  }
  outer?.addEventListener('abort', onOuterAbort)
  const finish = () => {
    stopClock()
    outer?.removeEventListener('abort', onOuterAbort)
  }
  const whyStopped = (): Error =>
    gaveUp ? netError('no-answer', `No answer from ${host} in ${Math.round(ms / 1000)} s`) : cancelled()
  // Settles when the clock runs out or the caller cancels, even with a fetch
  // that never notices its signal.
  const stopped = new Promise<never>((_, reject) =>
    controller.signal.addEventListener('abort', () => reject(whyStopped()), { once: true }),
  )
  stopped.catch(() => {})

  startClock()
  let res: Response
  try {
    res = await Promise.race([doFetch(url, { ...init, signal: controller.signal }), stopped])
  } catch (err) {
    finish()
    if (gaveUp) throw whyStopped()
    if (outer?.aborted || isCancelled(err)) throw isCancelled(err) ? err : cancelled()
    // The browser giving up on its own after a long silence (its own limit
    // for a secure connection that never finishes is 30 s) is no answer too,
    // not no signal.
    if (clock() - Math.max(waitingSince, resumedAt) >= Math.min(ms, ANSWER_WAIT_MS)) {
      throw netError('no-answer', `No answer from ${host}: ${(err as Error)?.message ?? err}`)
    }
    throw netError('offline', `Couldn't reach ${host}: ${(err as Error)?.message ?? err}`)
  }
  stopClock()
  answered = true
  fromNetwork = res.headers.get(FROM_CACHE_HEADER) !== '1'
  heard()
  return watchBody(res, { startClock, stopClock, finish, heard, stopped })
}

/**
 * The same answer, with its body read through the clock: each part must come
 * within the time limit. Where the browser can't build a streamed answer, the
 * answer is returned as it came (its body unwatched) rather than not at all.
 */
function watchBody(
  res: Response,
  clock: { startClock(): void; stopClock(): void; finish(): void; heard(): void; stopped: Promise<never> },
): Response {
  const body = res.body
  if (!body || typeof ReadableStream !== 'function' || typeof body.getReader !== 'function') {
    clock.finish()
    return res
  }
  const reader = body.getReader()
  try {
    const stream = new ReadableStream<Uint8Array>({
      async pull(out) {
        clock.startClock()
        try {
          const next = await Promise.race([reader.read(), clock.stopped])
          clock.stopClock()
          clock.heard()
          if (next.done) {
            clock.finish()
            out.close()
          } else {
            out.enqueue(next.value)
          }
        } catch (err) {
          clock.finish()
          void reader.cancel().catch(() => {})
          out.error(netFailure(err) || isCancelled(err) ? err : netError('offline', 'The connection dropped'))
        }
      },
      cancel(reason) {
        clock.finish()
        return reader.cancel(reason)
      },
    })
    return new Response(stream, { status: res.status, statusText: res.statusText, headers: res.headers })
  } catch {
    reader.releaseLock()
    clock.finish()
    return res
  }
}

/** A server's error answer as a NetError ('server'), its body let go. */
export function serverError(res: Response, what: string): NetError {
  void res.body?.cancel().catch(() => {})
  return netError('server', `${what} answered ${res.status}`, res.status)
}
