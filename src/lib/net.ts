/**
 * One time limit for everything the app asks of a server outside the phone:
 * the map tiles, satellite, terrain, live fires, a file behind a link or a
 * QR code, and the checks "Send this area as a map" makes.
 *
 * With one weak bar a phone often gets a connection that is accepted and then
 * never answered. A plain fetch() waits for that forever, so the app looked
 * busy, or blank, and said nothing. fetchWithin() gives up when its server
 * has sent nothing over the network for ANSWER_WAIT_MS (8 s), to this request
 * or any other, before its answer starts or part way through it; or when this
 * request alone has heard nothing of its own for REQUEST_CAP_MS (90 s) while
 * its server kept sending to others. A slow answer that keeps arriving is
 * never cut off, so a big file on a weak signal still downloads, and requests
 * waiting their turn behind others (before or after their headers) aren't
 * given up on while their server is sending. Time is measured with a clock
 * that only moves forward; coming back from the background gives a fresh
 * wait, twice at most.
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

/**
 * The longest one request may go without hearing anything of its own, while
 * its server keeps sending to others. Only a request stuck for good while
 * everything else arrives meets it: on a slow, working connection (12 kB/s,
 * 16 satellite tiles of 32 kB at once, taken in turn) the last waits about
 * 45 s for its turn and must not fail. A dead connection ends at 8 s.
 */
export const REQUEST_CAP_MS = 90_000
/** A timer this late means the app was put away (asleep, locked), not that the server is slow. */
const SUSPENDED_MS = 2500
/** How many times coming back to the front may give one request a fresh wait. */
const MAX_FRESH_WAITS = 2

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
 * `work`'s result, or null if it hasn't settled after `ms`: for work that
 * isn't a request, such as a read from the phone's storage. As for a
 * request, the app coming back to the front, or this timer running far later
 * than asked (the app was asleep), gives a fresh wait, twice at most. The
 * work itself carries on; its result is then dropped.
 */
export function settleWithin<T>(work: Promise<T>, ms: number): Promise<T | null> {
  return new Promise<T | null>((resolve, reject) => {
    const startedAt = clock()
    let from = startedAt
    let freshWaits = 0
    let dueAt = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = (delay: number) => {
      dueAt = clock() + delay
      timer = setTimeout(check, delay)
    }
    const check = () => {
      const now = clock()
      const back = now - dueAt > SUSPENDED_MS ? now : resumedAt > from ? resumedAt : -Infinity
      if (back > from && freshWaits < MAX_FRESH_WAITS) {
        from = back
        freshWaits++
      }
      if (now - from >= ms) resolve(null)
      else arm(Math.max(1, ms - (now - from)))
    }
    arm(ms)
    work.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (err: unknown) => {
        clearTimeout(timer)
        reject(err)
      },
    )
  })
}

/**
 * fetch(), with an end to the wait.
 *
 * It gives up when its server has sent nothing over the network for `ms`, to
 * this request or to any other, whether the answer hasn't started or has
 * stopped part way; or when this request alone has heard nothing of its own
 * for `capMs`. Requests to one server take turns: the browser opens about six
 * connections to an HTTP/1.1 server and makes the rest wait, and over HTTP/2
 * the answers share one connection and their bodies come in turn. On a slow
 * connection a request can hear nothing of its own for a long while as the
 * others arrive; it isn't failed while its server is still sending. A
 * connection that is accepted and never answers sends nothing to anyone, and
 * everything to that server gives up together, at `ms`. A strict wait
 * ignores the server's other answers: nothing to this request for `ms` and
 * it gives up. A slow answer that keeps coming is never cut off.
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
  const startedAt = clock()
  let waitingSince = startedAt
  // Coming back to the front gives a fresh wait, at most MAX_FRESH_WAITS times.
  let freshFrom = -Infinity
  let freshWaits = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let dueAt = 0
  const arm = (delay: number) => {
    dueAt = clock() + delay
    timer = setTimeout(check, delay)
  }
  const stopClock = () => {
    clearTimeout(timer)
    timer = undefined
  }
  const check = () => {
    const now = clock()
    // Back from the background: the page said so, or this timer ran far
    // later than asked (it can run before the page hears it is back).
    const back = now - dueAt > SUSPENDED_MS ? now : resumedAt > Math.max(startedAt, freshFrom) ? resumedAt : -Infinity
    if (back > freshFrom && freshWaits < MAX_FRESH_WAITS) {
      freshFrom = back
      freshWaits++
    }
    const from = Math.max(waitingSince, freshFrom)
    // This request's own silence: nothing to it since it started, or since its last part.
    const own = now - from
    // Its server's silence: nothing to this request, nor to any other.
    const quiet = strict ? own : now - Math.max(from, heardFrom.get(host) ?? -Infinity)
    if (!saidSlow && !answered && own >= slowMs) {
      saidSlow = true
      opts.onSlow?.()
    }
    if (quiet >= ms || own >= capMs) {
      gaveUp = true
      controller.abort()
      return
    }
    arm(Math.max(1, Math.min(ms - quiet, capMs - own, saidSlow || answered ? Infinity : slowMs - own)))
  }
  const startClock = () => {
    stopClock()
    waitingSince = clock()
    arm(Math.min(ms, slowMs))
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
    if (clock() - Math.max(waitingSince, freshFrom) >= Math.min(ms, ANSWER_WAIT_MS)) {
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
