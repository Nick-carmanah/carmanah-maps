/**
 * One time limit for everything the app asks of a server outside the phone:
 * the map tiles, satellite, terrain, live fires, a file behind a link or a
 * QR code, and the checks "Send this area as a map" makes.
 *
 * With one weak bar a phone often gets a connection that is accepted and then
 * never answered. A plain fetch() waits for that forever, so the app looked
 * busy, or blank, and said nothing. fetchWithin() gives up when nothing has
 * come back for ANSWER_WAIT_MS: no answer at all, or an answer that stopped
 * part way. A slow answer that keeps arriving is never cut off, so a big file
 * on a weak signal still downloads.
 *
 * Downloads of saved areas (src/lib/packs/download.ts) use it too, for each
 * read: a read that never answers counts as a dropped connection there, and
 * the download waits and carries on as it always has.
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

export interface WaitOptions {
  /** How long to wait; ANSWER_WAIT_MS unless a saved copy is waiting to be used instead. */
  ms?: number
  /** The fetch to use (tests, or a fetch that is already wrapped). */
  fetch?: typeof fetch
}

/**
 * fetch(), giving up when the server hasn't answered, or hasn't sent more of
 * its answer, for `ms`. The caller's own `signal` still cancels it (an
 * AbortError, as with fetch). Giving up rejects with a NetError, 'no-answer';
 * no connection at all is 'offline'. An answer with an error status is
 * returned as it is, as fetch does: the caller decides what it means.
 */
export async function fetchWithin(url: string, init: RequestInit = {}, opts: WaitOptions = {}): Promise<Response> {
  const ms = opts.ms ?? ANSWER_WAIT_MS
  const doFetch = opts.fetch ?? ((input: RequestInfo | URL, request?: RequestInit) => fetch(input, request))
  const outer = init.signal ?? undefined
  if (outer?.aborted) throw cancelled()

  const controller = new AbortController()
  let gaveUp = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const stopClock = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const startClock = () => {
    stopClock()
    timer = setTimeout(() => {
      gaveUp = true
      controller.abort()
    }, ms)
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
    gaveUp ? netError('no-answer', `No answer from ${hostOf(url)} in ${Math.round(ms / 1000)} s`) : cancelled()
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
    throw netError('offline', `Couldn't reach ${hostOf(url)}: ${(err as Error)?.message ?? err}`)
  }
  stopClock()
  return watchBody(res, { startClock, stopClock, finish, stopped })
}

/**
 * The same answer, with its body read through the clock: each part must come
 * within the time limit. Where the browser can't build a streamed answer, the
 * answer is returned as it came (its body unwatched) rather than not at all.
 */
function watchBody(
  res: Response,
  clock: { startClock(): void; stopClock(): void; finish(): void; stopped: Promise<never> },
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
