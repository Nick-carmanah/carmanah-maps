/**
 * The app's one time limit for outside servers (src/lib/net.ts): a
 * connection that is accepted and never answered gives up in about 8 s, says
 * why, and a slow answer that keeps coming is never cut off.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer, type Server, type Socket } from 'node:net'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  ANSWER_WAIT_MS,
  fetchWithin,
  forgetServers,
  FROM_CACHE_HEADER,
  heardFromLately,
  isCancelled,
  netError,
  netFailure,
  noteResumed,
  REQUEST_CAP_MS,
} from '../src/lib/net'

/** A fetch whose answer never comes, and which doesn't even notice its signal. */
const neverAnswers = vi.fn(() => new Promise<Response>(() => {}))

/** A body that sends `chunks`, waiting `gapMs` before each, then (if `stall`) stops without ending. */
function slowBody(chunks: number, gapMs: number, stall = false): ReadableStream<Uint8Array> {
  let sent = 0
  return new ReadableStream({
    async pull(out) {
      if (sent === chunks) {
        if (stall) return new Promise(() => {})
        out.close()
        return
      }
      await new Promise((r) => setTimeout(r, gapMs))
      sent++
      out.enqueue(new Uint8Array([sent]))
    },
  })
}

describe('fetchWithin', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    forgetServers()
  })

  it('waits about 8 s', () => {
    expect(ANSWER_WAIT_MS).toBe(8000)
  })

  it('gives up on a server that never answers, at 8 s and not before, and says so', async () => {
    vi.useFakeTimers()
    const got = fetchWithin('https://services6.arcgis.com/x', {}, { fetch: neverAnswers as unknown as typeof fetch })
    let settled = false
    got.then(
      () => (settled = true),
      () => (settled = true),
    )
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS - 100)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    const err = await got.catch((e) => e)
    expect(netFailure(err)).toBe('no-answer')
    expect(err.message).toMatch(/services6\.arcgis\.com/)
    // Not a cancellation: a pack download retries it ("Waiting for signal…") rather than stopping.
    expect(isCancelled(err)).toBe(false)
  })

  it('cancels the request it gave up on', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    const honours = vi.fn((_: unknown, init?: RequestInit) => {
      signal = init?.signal ?? undefined
      return new Promise<Response>((_, reject) => signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    })
    const got = fetchWithin('https://x.test/', {}, { fetch: honours as unknown as typeof fetch }).catch((e) => e)
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS)
    expect(netFailure(await got)).toBe('no-answer')
    expect(signal?.aborted).toBe(true)
  })

  it('the browser giving up by itself after a long silence is "no answer", not "offline"', async () => {
    vi.useFakeTimers()
    // Chrome's own limit for a secure connection that never finishes is 30 s.
    const browserGivesUp = vi.fn(() => new Promise<Response>((_, reject) => setTimeout(() => reject(new TypeError('Failed to fetch')), 30_000)))
    const got = fetchWithin('https://example.test/f.kml', {}, { ms: 31_000, fetch: browserGivesUp as unknown as typeof fetch }).catch((e) => e)
    await vi.advanceTimersByTimeAsync(30_100)
    expect(netFailure(await got)).toBe('no-answer')
  })

  it('no connection at all is "offline"', async () => {
    const refused = vi.fn(async () => {
      throw new TypeError('Failed to fetch')
    })
    const err = await fetchWithin('https://x.test/', {}, { fetch: refused as unknown as typeof fetch }).catch((e) => e)
    expect(netFailure(err)).toBe('offline')
  })

  it('an answer in time passes through, error statuses included', async () => {
    const ok = vi.fn(async () => new Response('hello', { status: 200, headers: { 'content-type': 'text/plain' } }))
    const res = await fetchWithin('https://x.test/', {}, { fetch: ok as unknown as typeof fetch })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('text/plain')
    expect(await res.text()).toBe('hello')
    const missing = vi.fn(async () => new Response('gone', { status: 404 }))
    expect((await fetchWithin('https://x.test/', {}, { fetch: missing as unknown as typeof fetch })).status).toBe(404)
  })

  it('the caller can still cancel: that is a cancellation, not a failure', async () => {
    const caller = new AbortController()
    const honours = vi.fn(
      (_: unknown, init?: RequestInit) =>
        new Promise<Response>((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))),
    )
    const got = fetchWithin('https://x.test/', { signal: caller.signal }, { fetch: honours as unknown as typeof fetch }).catch((e) => e)
    caller.abort()
    const err = await got
    expect(isCancelled(err)).toBe(true)
    expect(netFailure(err)).toBeNull()
  })

  it('an answer that stops part way gives up 8 s after the last part', async () => {
    vi.useFakeTimers()
    const stalls = vi.fn(async () => new Response(slowBody(2, 1000, true)))
    const res = await fetchWithin('https://x.test/', {}, { fetch: stalls as unknown as typeof fetch })
    const body = res.arrayBuffer().catch((e) => e)
    await vi.advanceTimersByTimeAsync(2000 + ANSWER_WAIT_MS + 100)
    expect(netFailure(await body)).toBe('no-answer')
  })

  it('a slow answer that keeps coming is never cut off', async () => {
    vi.useFakeTimers()
    // 10 parts, 5 s apart: 50 s in all, never 8 s without a word.
    const slow = vi.fn(async () => new Response(slowBody(10, 5000)))
    const res = await fetchWithin('https://x.test/', {}, { fetch: slow as unknown as typeof fetch })
    const body = res.arrayBuffer()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(new Uint8Array(await body)).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]))
  })

  it('waits its turn while its server is still sending to another request (a slow connection, not a dead one)', async () => {
    vi.useFakeTimers()
    // One request trickles in for 30 s (a part every 3 s); another, to the
    // same server, waits behind it in the browser's queue and is answered at 25 s.
    const trickle = vi.fn(async () => new Response(slowBody(10, 3000)))
    let answer: (r: Response) => void = () => {}
    const queued = vi.fn(() => new Promise<Response>((r) => (answer = r)))
    const first = await fetchWithin('https://s3.amazonaws.com/a.png', {}, { fetch: trickle as unknown as typeof fetch })
    const reading = first.arrayBuffer()
    let late: unknown = 'pending'
    fetchWithin('https://s3.amazonaws.com/b.png', {}, { fetch: queued as unknown as typeof fetch }).then(
      (r) => (late = r.status),
      (e) => (late = netFailure(e)),
    )
    await vi.advanceTimersByTimeAsync(25_000)
    expect(late).toBe('pending')
    answer(new Response('b'))
    await vi.advanceTimersByTimeAsync(10)
    expect(late).toBe(200)
    await vi.advanceTimersByTimeAsync(10_000)
    expect((await reading).byteLength).toBe(10)
  })

  it('a request stuck for good while its server keeps sending to others ends at 90 s', async () => {
    vi.useFakeTimers()
    expect(REQUEST_CAP_MS).toBe(90_000)
    const trickle = vi.fn(async () => new Response(slowBody(70, 2000))) // 140 s of steady arrivals
    void (await fetchWithin('https://s3.amazonaws.com/a.png', {}, { fetch: trickle as unknown as typeof fetch })).arrayBuffer()
    let out: unknown = 'pending'
    fetchWithin('https://s3.amazonaws.com/b.png', {}, { fetch: neverAnswers as unknown as typeof fetch }).catch((e) => (out = netFailure(e)))
    await vi.advanceTimersByTimeAsync(REQUEST_CAP_MS - 200)
    expect(out).toBe('pending')
    await vi.advanceTimersByTimeAsync(400)
    expect(out).toBe('no-answer')
  })

  it('a strict wait ignores its server’s other answers (the map’s TileJSON, with a saved copy ready)', async () => {
    vi.useFakeTimers()
    const trickle = vi.fn(async () => new Response(slowBody(10, 1000)))
    void (await fetchWithin('https://tiles.openfreemap.org/t.pbf', {}, { fetch: trickle as unknown as typeof fetch })).arrayBuffer()
    let out: unknown = 'pending'
    fetchWithin('https://tiles.openfreemap.org/planet', {}, { ms: 4000, strict: true, fetch: neverAnswers as unknown as typeof fetch }).catch(
      (e) => (out = netFailure(e)),
    )
    await vi.advanceTimersByTimeAsync(4100)
    expect(out).toBe('no-answer')
  })

  it('over HTTP/2: answers whose bodies wait their turn behind others aren’t failed while the server is sending', async () => {
    vi.useFakeTimers()
    // 16 answers, headers at once; one shared slow link sends their bodies in
    // turn: 32 parts each, one part every 0.1 s, so the last starts after 48 s.
    const PARTS = 32
    let turn = 0
    const inTurn = (n: number) =>
      new ReadableStream<Uint8Array>({
        async pull(out) {
          while (turn < n) await new Promise((r) => setTimeout(r, 100))
          await new Promise((r) => setTimeout(r, 100))
          out.enqueue(new Uint8Array(1024))
          if (++sent[n] === PARTS) {
            out.close()
            turn++
          }
        },
      })
    const sent = Array(16).fill(0)
    const answers = await Promise.all(
      Array.from({ length: 16 }, (_, n) =>
        fetchWithin(`https://tiles.openfreemap.org/t/${n}.pbf`, {}, { fetch: (async () => new Response(inTurn(n))) as unknown as typeof fetch }),
      ),
    )
    const bodies = answers.map((r) => r.arrayBuffer().then((b) => b.byteLength, (e) => netFailure(e)))
    await vi.advanceTimersByTimeAsync(16 * PARTS * 100 + 5000)
    expect(await Promise.all(bodies)).toEqual(Array(16).fill(PARTS * 1024))
  })

  it('an answer stopped part way ends 8 s after its server goes quiet, or at 90 s while the server sends others', async () => {
    vi.useFakeTimers()
    const stalls = vi.fn(async () => new Response(slowBody(1, 100, true)))
    const quiet = (await fetchWithin('https://a.test/x', {}, { fetch: stalls as unknown as typeof fetch })).arrayBuffer().catch((e) => netFailure(e))
    await vi.advanceTimersByTimeAsync(100 + ANSWER_WAIT_MS + 200)
    expect(await quiet).toBe('no-answer')

    const busy = vi.fn(async () => new Response(slowBody(70, 2000)))
    const stuck = (await fetchWithin('https://b.test/a', {}, { fetch: stalls as unknown as typeof fetch })).arrayBuffer().catch((e) => netFailure(e))
    void (await fetchWithin('https://b.test/b', {}, { fetch: busy as unknown as typeof fetch })).arrayBuffer()
    let out: unknown = 'pending'
    stuck.then((v) => (out = v))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(out).toBe('pending')
    await vi.advanceTimersByTimeAsync(31_000)
    expect(out).toBe('no-answer')
  })

  it('a timer that runs long after it was due (the app was asleep) gives a fresh wait, not a failure', async () => {
    vi.useFakeTimers()
    const realNow = performance.now.bind(performance)
    let asleep = 0
    vi.spyOn(performance, 'now').mockImplementation(() => realNow() + asleep)
    let out: unknown = 'pending'
    fetchWithin('https://x.test/', {}, { fetch: neverAnswers as unknown as typeof fetch }).catch((e) => (out = netFailure(e)))
    await vi.advanceTimersByTimeAsync(3000)
    asleep = 10 * 60_000 // ten minutes locked; the timer runs as the app wakes, before the page is told
    await vi.advanceTimersByTimeAsync(5100)
    expect(out).toBe('pending')
    await vi.advanceTimersByTimeAsync(8100)
    expect(out).toBe('no-answer')
    vi.restoreAllMocks()
  })

  it('coming back to the front renews a wait twice at most', async () => {
    vi.useFakeTimers()
    let out: unknown = 'pending'
    fetchWithin('https://x.test/', {}, { fetch: neverAnswers as unknown as typeof fetch }).catch((e) => (out = netFailure(e)))
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(6000)
      noteResumed()
    }
    // Two fresh waits (to 6 + 6 + 8 = 20 s); the later returns don't extend it.
    expect(out).toBe('no-answer')
  })

  it('goes by a clock that only moves forward: the phone’s date set back an hour changes nothing', async () => {
    vi.useFakeTimers()
    let out: unknown = 'pending'
    fetchWithin('https://x.test/', {}, { fetch: neverAnswers as unknown as typeof fetch }).catch((e) => (out = netFailure(e)))
    await vi.advanceTimersByTimeAsync(3000)
    vi.setSystemTime(Date.now() - 3600_000)
    await vi.advanceTimersByTimeAsync(5100)
    expect(out).toBe('no-answer')
  })

  it('back from the background: a request in flight gets a fresh wait, not failed at once', async () => {
    vi.useFakeTimers()
    let out: unknown = 'pending'
    fetchWithin('https://x.test/', {}, { fetch: neverAnswers as unknown as typeof fetch }).catch((e) => (out = netFailure(e)))
    await vi.advanceTimersByTimeAsync(7000)
    noteResumed()
    await vi.advanceTimersByTimeAsync(7000)
    expect(out).toBe('pending')
    await vi.advanceTimersByTimeAsync(1200)
    expect(out).toBe('no-answer')
  })

  it('an answer from the website’s cache isn’t hearing from the server', async () => {
    const cached = vi.fn(async () => new Response('x', { headers: { [FROM_CACHE_HEADER]: '1' } }))
    await (await fetchWithin('https://tiles.openfreemap.org/a.pbf', {}, { fetch: cached as unknown as typeof fetch })).text()
    expect(heardFromLately('tiles.openfreemap.org', 10_000)).toBe(false)
    const live = vi.fn(async () => new Response('x'))
    await (await fetchWithin('https://tiles.openfreemap.org/b.pbf', {}, { fetch: live as unknown as typeof fetch })).text()
    expect(heardFromLately('tiles.openfreemap.org', 10_000)).toBe(true)
  })

  it('a dead server: everything to it gives up together, at 8 s', async () => {
    vi.useFakeTimers()
    const tries = [1, 2, 3].map((n) =>
      fetchWithin(`https://s3.amazonaws.com/${n}.png`, {}, { fetch: neverAnswers as unknown as typeof fetch }).catch((e) => netFailure(e)),
    )
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS + 50)
    expect(await Promise.all(tries)).toEqual(['no-answer', 'no-answer', 'no-answer'])
  })

  it('another server answering doesn’t keep a dead one waiting', async () => {
    vi.useFakeTimers()
    const alive = vi.fn(async () => new Response(slowBody(10, 2000)))
    const other = await fetchWithin('https://tiles.openfreemap.org/planet', {}, { fetch: alive as unknown as typeof fetch })
    void other.arrayBuffer()
    const dead = fetchWithin('https://s3.amazonaws.com/x.png', {}, { fetch: neverAnswers as unknown as typeof fetch }).catch((e) => netFailure(e))
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS + 50)
    expect(await dead).toBe('no-answer')
    expect(heardFromLately('tiles.openfreemap.org', 3000)).toBe(true)
    expect(heardFromLately('s3.amazonaws.com', 3000)).toBe(false)
  })

  it('a longer wait can say "still waiting" at 8 s, and still be answered later', async () => {
    vi.useFakeTimers()
    let answer: (r: Response) => void = () => {}
    const slowStart = vi.fn(() => new Promise<Response>((r) => (answer = r)))
    const onSlow = vi.fn()
    const got = fetchWithin('https://example.test/fire.kmz', {}, { ms: 30_000, slowMs: ANSWER_WAIT_MS, onSlow, fetch: slowStart as unknown as typeof fetch })
    await vi.advanceTimersByTimeAsync(ANSWER_WAIT_MS - 100)
    expect(onSlow).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200)
    expect(onSlow).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    answer(new Response('kmz'))
    expect(await (await got).text()).toBe('kmz')
    expect(onSlow).toHaveBeenCalledTimes(1)
  })

  it('its errors are plain Errors that keep their reason, as MapLibre passes errors between threads', () => {
    const err = netError('no-answer', 'x')
    expect(err.constructor).toBe(Error)
    expect(Object.keys(err)).toContain('failure')
    expect(netFailure({ ...err, message: err.message })).toBe('no-answer')
  })
})

describe('the website’s service worker', () => {
  it('marks every answer it takes from its own cache, tiles and the TileJSON, with the header the app reads', () => {
    const config = readFileSync(join(import.meta.dirname, '..', 'vite.config.ts'), 'utf8')
    const marks = [...config.matchAll(/cachedResponseWillBeUsed[\s\S]*?headers\.set\('([^']+)', '1'\)/g)].map((m) => m[1])
    expect(marks).toEqual([FROM_CACHE_HEADER, FROM_CACHE_HEADER])
  })
})

describe('against a real connection that is accepted and never answered', () => {
  let server: Server
  let port = 0
  const sockets = new Set<Socket>()
  beforeAll(async () => {
    server = createServer((socket) => {
      sockets.add(socket)
      socket.on('error', () => {})
      socket.on('close', () => sockets.delete(socket))
    })
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
    port = (server.address() as { port: number }).port
  })
  afterAll(async () => {
    for (const s of sockets) s.destroy()
    await new Promise((r) => server.close(r))
  })

  it('gives up in the time given', async () => {
    const t0 = Date.now()
    const err = await fetchWithin(`http://127.0.0.1:${port}/tile.pbf`, {}, { ms: 400 }).catch((e) => e)
    const took = Date.now() - t0
    expect(netFailure(err)).toBe('no-answer')
    expect(took).toBeGreaterThanOrEqual(380)
    expect(took).toBeLessThan(3000)
    // The server did get the connection: it was accepted, then never answered.
    expect(sockets.size).toBeGreaterThan(0)
  })
})
