/**
 * Reading Copernicus band files (scripts/imagery/lib/range-reader.ts and
 * s3-sign.ts): each request signed in its headers as it is sent, against a
 * local stand-in for Copernicus's S3 endpoint that checks the signature the
 * way S3 does (its own code, below) and refuses a presigned address, as
 * Copernicus does. Then the waiting and retrying a long run needs, and the
 * refusals: what they say, and that they never show a key, a signature or
 * the server's error body.
 *
 * No network and no real keys: the keys are made up and the server is local.
 */
import { createHash, createHmac } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { inspect } from 'node:util'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FileRefused, rangeReader, retryAfterMs, type ReaderOptions } from '../scripts/imagery/lib/range-reader.ts'
import { credentialsFrom, s3Signer, uriEncode, type S3Credentials, type Signer } from '../scripts/imagery/lib/s3-sign.ts'

const KEYS: S3Credentials = { accessKeyId: 'MADEUPKEYID00000', secretAccessKey: 'made-up/secret+not-a-real-one000' }
/** A band file: 4096 bytes, each its offset mod 251. */
const FILE = Uint8Array.from({ length: 4096 }, (_, i) => i % 251)

// ---- The stand-in: S3's checks, written apart from s3-sign.ts ----

const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s, 'utf8').digest()
/** The path as S3 signs it: decoded (a + is a +), then every byte outside A-Z a-z 0-9 - . _ ~ / percent-encoded once. */
const s3Path = (sent: string) =>
  decodeURIComponent(sent)
    .split('/')
    .map((part) => encodeURIComponent(part).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/')

/** Why S3 would refuse this request (its error code), or null when the signature is good. */
function refusedBecause(req: IncomingMessage, secret: string, keyId: string): string | null {
  const url = new URL(req.url ?? '/', 'http://stand-in')
  // A presigned address: Copernicus answers it 403 InvalidAccessKeyId even with good keys.
  if ([...url.searchParams.keys()].some((k) => /^x-amz-/i.test(k))) return 'InvalidAccessKeyId'
  const auth = req.headers.authorization
  if (!auth) return 'AccessDenied'
  const m = /^AWS4-HMAC-SHA256 Credential=([^/,]+)\/(\d{8})\/([^/,]+)\/s3\/aws4_request, ?SignedHeaders=([a-z0-9;-]+), ?Signature=([0-9a-f]{64})$/.exec(auth)
  if (!m) return 'AuthorizationHeaderMalformed'
  const [, id, day, region, signedHeaders, signature] = m
  if (id !== keyId) return 'InvalidAccessKeyId'
  const names = signedHeaders.split(';')
  if (!['host', 'x-amz-date', 'x-amz-content-sha256'].every((n) => names.includes(n))) return 'AccessDenied'
  const stamp = String(req.headers['x-amz-date'] ?? '')
  const when = Date.parse(stamp.replace(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/, '$1-$2-$3T$4:$5:$6Z'))
  if (!Number.isFinite(when) || Math.abs(Date.now() - when) > 15 * 60_000) return 'RequestTimeTooSkewed'
  if (stamp.slice(0, 8) !== day) return 'SignatureDoesNotMatch'
  const canonical = [
    req.method,
    s3Path(url.pathname),
    '',
    names.map((n) => `${n}:${String(req.headers[n] ?? '').trim()}\n`).join(''),
    signedHeaders,
    String(req.headers['x-amz-content-sha256'] ?? ''),
  ].join('\n')
  const toSign = ['AWS4-HMAC-SHA256', stamp, `${day}/${region}/s3/aws4_request`, sha256(canonical)].join('\n')
  const key = hmac(hmac(hmac(hmac(`AWS4${secret}`, day), region), 's3'), 'aws4_request')
  return createHmac('sha256', key).update(toSign, 'utf8').digest('hex') === signature ? null : 'SignatureDoesNotMatch'
}

/** An S3 error answer, echoing what real ones do: the key id sent, and the signature. */
function s3Error(res: ServerResponse, req: IncomingMessage, status: number, code: string) {
  const sent = /Credential=([^/,]+)/.exec(String(req.headers.authorization ?? ''))?.[1] ?? ''
  const signature = /Signature=([0-9a-f]+)/.exec(String(req.headers.authorization ?? ''))?.[1] ?? ''
  res.writeHead(status, { 'Content-Type': 'application/xml' })
  res.end(
    `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>made up</Message>` +
      `<AWSAccessKeyId>${sent}</AWSAccessKeyId><SignatureProvided>${signature}</SignatureProvided><RequestId>tx0</RequestId></Error>`,
  )
}

function serveRange(req: IncomingMessage, res: ServerResponse, body: Uint8Array) {
  const m = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range ?? ''))
  if (!m) {
    res.writeHead(200, { 'Content-Length': body.length }).end(Buffer.from(body))
    return
  }
  const start = Number(m[1])
  const end = Math.min(Number(m[2]), body.length - 1)
  res.writeHead(206, { 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${body.length}`, 'Content-Type': 'image/tiff' })
  res.end(Buffer.from(body.subarray(start, end + 1)))
}

interface Seen {
  path: string
  authorization: boolean
  amz: boolean
  query: string
}

/** The stand-in endpoint. `files` by path; paths under /eodata/<behaviour>/ behave so. */
function standIn(files: Map<string, Uint8Array>, opts: { signed: boolean }) {
  const seen: Seen[] = []
  const tries = new Map<string, number>()
  let inFlight = 0
  let mostInFlight = 0
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://stand-in')
    seen.push({ path: url.pathname, authorization: !!req.headers.authorization, amz: Object.keys(req.headers).some((h) => h.startsWith('x-amz-')), query: url.search })
    const n = (tries.get(url.pathname) ?? 0) + 1
    tries.set(url.pathname, n)
    if (opts.signed) {
      const why = refusedBecause(req, KEYS.secretAccessKey, KEYS.accessKeyId)
      if (why) return s3Error(res, req, 403, why)
    }
    const [, , behaviour] = url.pathname.split('/')
    if (behaviour === 'busy' && n <= 2) return s3Error(res, req, 503, 'SlowDown')
    if (behaviour === 'down') return s3Error(res, req, 503, 'ServiceUnavailable')
    // A 503 asking for a wait: in seconds, as a date a minute ahead, or blank.
    if (behaviour === 'asks-seconds' && n === 1) return void res.writeHead(503, { 'Retry-After': '30' }).end()
    if (behaviour === 'asks-date' && n === 1) return void res.writeHead(503, { 'Retry-After': new Date(Date.now() + 60_000).toUTCString() }).end()
    if (behaviour === 'blank' && n === 1) return void res.writeHead(503, { 'Retry-After': ' ' }).end()
    if (behaviour === 'throttled' && n === 1) {
      res.writeHead(429, { 'Retry-After': '0' }).end()
      return
    }
    if (behaviour === 'drop' && n === 1) {
      // Headers and half the body, then the connection goes.
      res.writeHead(206, { 'Content-Length': 100, 'Content-Range': `bytes 0-99/${FILE.length}` })
      res.write(Buffer.from(FILE.subarray(0, 50)))
      setTimeout(() => res.socket?.destroy(), 20)
      return
    }
    if (behaviour === 'slow') {
      inFlight++
      mostInFlight = Math.max(mostInFlight, inFlight)
      setTimeout(() => {
        inFlight--
        serveRange(req, res, FILE)
      }, 60)
      return
    }
    const body = files.get(url.pathname) ?? (behaviour === 'missing' ? undefined : FILE)
    if (!body) return s3Error(res, req, 404, 'NoSuchKey')
    serveRange(req, res, body)
  })
  return { server, seen, tries, mostInFlight: () => mostInFlight }
}

const listen = (server: Server) =>
  new Promise<string>((done) => server.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)))

let s3: ReturnType<typeof standIn>
let pub: ReturnType<typeof standIn>
let S3: string
let PUBLIC: string
const files = new Map<string, Uint8Array>()

beforeAll(async () => {
  s3 = standIn(files, { signed: true })
  pub = standIn(files, { signed: false })
  S3 = await listen(s3.server)
  PUBLIC = await listen(pub.server)
})
afterAll(() => {
  s3.server.close()
  pub.server.close()
})
beforeEach(() => {
  s3.seen.length = 0
  s3.tries.clear()
  pub.seen.length = 0
  pub.tries.clear()
})

/** The build's reader, as build-satellite.ts makes it for cdse, at the stand-in; waits short for tests. */
function reader(o: Partial<ReaderOptions> & { keys?: S3Credentials } = {}) {
  const log: string[] = []
  const read = rangeReader({
    maxConcurrent: 4,
    sign: s3Signer({ origin: S3, region: 'default', credentials: o.keys ?? KEYS }),
    baseDelayMs: 5,
    log: (l) => log.push(l),
    ...o,
  })
  return { read, log }
}

const band = (behaviour: string) => `${S3}/eodata/${behaviour}/Global-Mosaics/Sentinel-2/S2MSI_L3__MCQ/2026/07/01/X/B04.tif`

/** Everything the console is given meanwhile, as Node would print it. */
let said: string[] = []
beforeEach(() => {
  said = []
  for (const m of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, m).mockImplementation((...args: unknown[]) => void said.push(args.map((a) => (typeof a === 'string' ? a : inspect(a, { depth: 10 }))).join(' ')))
  }
})
afterEach(() => void vi.restoreAllMocks())

/**
 * Everything an error could show: its message, its stack, and all of it as
 * Node prints an uncaught error (util.inspect: its fields and its causes, to
 * any depth), with the log and the console.
 */
const shown = (err: unknown, log: string[]) =>
  [String((err as Error).message), String((err as Error).stack), inspect(err, { depth: 10, showHidden: true }), JSON.stringify(err), ...log, ...said].join('\n')
const NEVER = (keys: S3Credentials) => [keys.accessKeyId, keys.secretAccessKey, 'Signature=', 'SignatureProvided', 'AWS4-HMAC', 'Credential=', '<Error>', 'AWSAccessKeyId', 'x-amz-']

/** Within `ms`, or not at all (a connection slot never given back would hang). */
const within = <T>(ms: number, p: Promise<T>) =>
  Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error(`still waiting after ${ms} ms`)), ms))])

describe('a Copernicus band file is read with each request signed in its headers', () => {
  it('a range comes back as the stand-in S3 checks it; nothing is in the address', async () => {
    const { read } = reader()
    const r = await read(band('ok'), { Range: 'bytes=10-109' })
    expect(r.status).toBe(206)
    expect(new Uint8Array(r.data)).toEqual(FILE.subarray(10, 110))
    expect(s3.seen).toEqual([{ path: new URL(band('ok')).pathname, authorization: true, amz: true, query: '' }])
  })

  it('a presigned address, as the build made before, is refused (as Copernicus refuses it)', async () => {
    const { read } = reader({ sign: undefined })
    const presigned = `${band('ok')}?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=${KEYS.accessKeyId}%2F20261229%2Fdefault%2Fs3%2Faws4_request&X-Amz-Signature=00`
    const err = await read(presigned, { Range: 'bytes=0-9' }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(FileRefused)
    expect((err as FileRefused).status).toBe(403)
    expect((err as FileRefused).code).toBe('InvalidAccessKeyId')
  })

  it('each request is signed with the time it is sent, when its turn comes, and again with a new time for each retry', async () => {
    /** Each signature: the time it was made, and the date it was made with. */
    const signed: { at: number; date: number }[] = []
    const answeredAt: number[] = []
    const sign = s3Signer({ origin: S3, region: 'default', credentials: KEYS })
    const { read } = reader({
      maxConcurrent: 1,
      baseDelayMs: 100,
      sign: (url, date) => {
        signed.push({ at: Date.now(), date: date.getTime() })
        return sign(url, date)
      },
    })
    const askedAt = Date.now()
    // Two reads, one connection: the second waits for the first (the server takes 60 ms), and is signed after it, with that time.
    await Promise.all([1, 2].map((i) => read(band('slow'), { Range: `bytes=${i}-${i + 9}` }).then(() => answeredAt.push(Date.now()))))
    expect(signed).toHaveLength(2)
    for (const s of signed) expect(Math.abs(s.date - s.at)).toBeLessThan(20)
    // Signed once the first was answered (the server takes 60 ms): the slot is given back just before the
    // caller hears of the answer, so this is measured from the first signature, not from the caller.
    expect(signed[1].date - signed[0].date).toBeGreaterThanOrEqual(55)
    expect(signed[1].date - askedAt).toBeGreaterThanOrEqual(55)
    expect(answeredAt).toHaveLength(2)
    // A request retried is signed again, each time with the time of that try: 100 ms, then 200 ms later.
    signed.length = 0
    await read(band('busy'), { Range: 'bytes=0-9' })
    expect(signed).toHaveLength(3)
    for (const s of signed) expect(Math.abs(s.date - s.at)).toBeLessThan(20)
    expect(signed[1].date - signed[0].date).toBeGreaterThanOrEqual(95)
    expect(signed[2].date - signed[1].date).toBeGreaterThanOrEqual(195)
  })

  it('a key with a space, a + and a non-ASCII letter: sent written as it is signed, and the stand-in (reading it as S3 does) takes it', async () => {
    const { read } = reader()
    const url = `${S3}/eodata/ok/${uriEncode('Global Mosaics/a+b/été.tif', true)}`
    const r = await read(url, { Range: 'bytes=0-9' })
    expect(r.status).toBe(206)
    expect(s3.seen.at(-1)?.path).toBe('/eodata/ok/Global%20Mosaics/a%2Bb/%C3%A9t%C3%A9.tif')
    // Written any other way (a bare +): not signed, not sent, not retried.
    const before = s3.seen.length
    await expect(read(`${S3}/eodata/ok/a+b.tif`, { Range: 'bytes=0-9' })).rejects.toThrow(/percent-encoded as S3 signs it/)
    expect(s3.seen.length).toBe(before)
  })

  it('a file at any other address is read unsigned: no Authorization, no x-amz- header', async () => {
    const { read } = reader()
    const r = await read(`${PUBLIC}/sentinel-cogs/10/U/EA/B04.tif`, { Range: 'bytes=0-9' })
    expect(r.status).toBe(206)
    expect(pub.seen).toEqual([{ path: '/sentinel-cogs/10/U/EA/B04.tif', authorization: false, amz: false, query: '' }])
  })

  it('a connection slot is given back after a refusal, after giving up, and after an address it won’t sign', async () => {
    const { read } = reader({ maxConcurrent: 1, retries: 0 })
    for (const [what, url] of [
      ['refused', band('missing')],
      ['gave up', band('down')],
      ['not signed', `${S3}/eodata/ok/a+b.tif`],
    ]) {
      await expect(within(2000, read(url, { Range: 'bytes=0-9' })), what).rejects.toThrow(/was refused|couldn't be read|percent-encoded/)
      // With one connection, the next read only starts if that one gave its slot back.
      expect((await within(2000, read(band('ok'), { Range: 'bytes=0-9' }))).status, what).toBe(206)
    }
  })

  it('at most maxConcurrent requests at once, across files', async () => {
    const { read } = reader({ maxConcurrent: 2 })
    await Promise.all(Array.from({ length: 6 }, (_, i) => read(`${S3}/eodata/slow/file-${i}.tif`, { Range: 'bytes=0-9' })))
    expect(s3.mostInFlight()).toBe(2)
  })
})

describe('a long run waits out what goes wrong for a while, and gives up plainly', () => {
  it('503 twice, a 429 with Retry-After, a connection dropped half way: each is retried, and the read comes back whole', async () => {
    const { read, log } = reader()
    for (const behaviour of ['busy', 'throttled', 'drop']) {
      const r = await read(band(behaviour), { Range: 'bytes=0-99' })
      expect(new Uint8Array(r.data), behaviour).toEqual(FILE.subarray(0, 100))
    }
    expect(s3.tries.get(new URL(band('busy')).pathname)).toBe(3)
    expect(s3.tries.get(new URL(band('throttled')).pathname)).toBe(2)
    expect(s3.tries.get(new URL(band('drop')).pathname)).toBe(2)
    expect(log.filter((l) => l.includes('/busy/'))).toEqual([
      expect.stringMatching(/^ {2}retry {3}127\.0\.0\.1:\d+\/eodata\/busy\/.*\/B04\.tif: HTTP 503; again in [\d.]+ s \(1 of 10\)$/),
      expect.stringMatching(/: HTTP 503; again in [\d.]+ s \(2 of 10\)$/),
    ])
    expect(log.some((l) => /\/throttled\/.*HTTP 429/.test(l))).toBe(true)
    expect(log.some((l) => /\/drop\/.*(the connection failed|cut short)/.test(l))).toBe(true)
  })

  it('a busy answer with no Retry-After (or a blank one) waits, doubling; with one, its seconds or its date, cut to the longest wait', async () => {
    const { read, log } = reader({ baseDelayMs: 100, maxDelayMs: 400 })
    const waits = (behaviour: string) => log.filter((l) => l.includes(`/${behaviour}/`)).map((l) => /again in ([\d.]+) s/.exec(l)?.[1])
    let t = Date.now()
    await read(band('busy'), { Range: 'bytes=0-9' })
    expect(Date.now() - t).toBeGreaterThanOrEqual(290)
    expect(waits('busy')).toEqual(['0.1', '0.2'])
    for (const [behaviour, wait] of [['blank', '0.1'], ['asks-seconds', '0.4'], ['asks-date', '0.4'], ['throttled', '0']]) {
      t = Date.now()
      await read(band(behaviour), { Range: 'bytes=0-9' })
      expect(waits(behaviour), behaviour).toEqual([wait])
      expect(Date.now() - t, behaviour).toBeGreaterThanOrEqual(Number(wait) * 1000 - 10)
    }
  })

  it('with the build’s own waits: a plain 503 is waited a second before it is asked again, not hammered', async () => {
    const read = rangeReader({ maxConcurrent: 1, sign: s3Signer({ origin: S3, region: 'default', credentials: KEYS }), retries: 1 })
    const t = Date.now()
    await expect(read(band('down'), { Range: 'bytes=0-9' })).rejects.toThrow(/HTTP 503, 2 times/)
    expect(Date.now() - t).toBeGreaterThanOrEqual(990)
    expect(s3.tries.get(new URL(band('down')).pathname)).toBe(2)
  })

  it('Retry-After read as seconds or an HTTP date; missing, blank or anything else is none', () => {
    const now = Date.parse('2026-12-30T12:00:00Z')
    expect(retryAfterMs(null, now)).toBeNull()
    for (const v of ['', ' ', 'soon', '-5', '1.5', '0x10']) expect(retryAfterMs(v, now), JSON.stringify(v)).toBeNull()
    expect(retryAfterMs('0', now)).toBe(0)
    expect(retryAfterMs(' 30 ', now)).toBe(30_000)
    expect(retryAfterMs('Wed, 30 Dec 2026 12:01:30 GMT', now)).toBe(90_000)
    expect(retryAfterMs('Wed, 30 Dec 2026 11:59:00 GMT', now)).toBe(0)
  })

  it('still failing after the retries: says which file, what happened, how many times, and to --resume; shows no key or signature', async () => {
    const { read, log } = reader({ retries: 2 })
    const err = await read(band('down'), { Range: 'bytes=0-9' }).catch((e: unknown) => e)
    expect((err as Error).message).toMatch(
      /^127\.0\.0\.1:\d+\/eodata\/down\/Global-Mosaics\/Sentinel-2\/S2MSI_L3__MCQ\/2026\/07\/01\/X\/B04\.tif couldn't be read: HTTP 503, 3 times\. Run again with --resume to carry on from the tiles already made\.$/,
    )
    expect(s3.tries.get(new URL(band('down')).pathname)).toBe(3)
    const all = shown(err, log)
    for (const secret of NEVER(KEYS)) expect(all, secret).not.toContain(secret)
    expect(all).not.toMatch(/[0-9a-f]{64}/)
  })
})

describe('a refused file stops the build at once, says what to check, and never shows a key, a signature or the error body', () => {
  const cases: [string, Partial<ReaderOptions> & { keys?: S3Credentials }, string, number, string, RegExp][] = [
    ['a key id Copernicus doesn’t know', { keys: { ...KEYS, accessKeyId: 'WRONGKEYID99999' } }, 'ok', 403, 'InvalidAccessKeyId', /Check the keys: CDSE_S3_ACCESS_KEY and CDSE_S3_SECRET_KEY must be a pair made together at https:\/\/eodata-s3keysmanager\.dataspace\.copernicus\.eu and not past the end date/],
    ['the wrong secret', { keys: { ...KEYS, secretAccessKey: 'another/made-up+secret' } }, 'ok', 403, 'SignatureDoesNotMatch', /Check the keys/],
    ['a clock 20 minutes off', {}, 'ok', 403, 'RequestTimeTooSkewed', /This Mac's clock is more than 15 minutes off/],
    ['a file that isn’t there', {}, 'missing', 404, 'NoSuchKey', /The file isn't there: the catalogue may have changed since the search\. Run the build again \(with --resume\)/],
  ]
  for (const [what, opts, behaviour, status, code, check] of cases) {
    it(what, async () => {
      const keys = opts.keys ?? KEYS
      const sign: Signer | undefined =
        what === 'a clock 20 minutes off'
          ? ((s) => (url: string) => s(url, new Date(Date.now() - 20 * 60_000)))(s3Signer({ origin: S3, region: 'default', credentials: keys }))
          : undefined
      const { read, log } = reader({ ...opts, ...(sign ? { sign } : {}) })
      const err = await read(band(behaviour), { Range: 'bytes=0-9' }).catch((e: unknown) => e)
      expect(err).toBeInstanceOf(FileRefused)
      expect(err).toMatchObject({ status, code })
      expect((err as Error).message).toMatch(new RegExp(`^127\\.0\\.0\\.1:\\d+/eodata/${behaviour}/.*/B04\\.tif was refused: HTTP ${status} ${code}\\. `))
      expect((err as Error).message).toMatch(check)
      // Not retried: a refusal won't change by asking again.
      expect(s3.tries.get(new URL(band(behaviour)).pathname)).toBe(1)
      const all = shown(err, log)
      for (const secret of NEVER(keys)) expect(all, secret).not.toContain(secret)
      // No signature, in any form: SigV4 signatures are 64 hex digits.
      expect(all).not.toMatch(/[0-9a-f]{64}/)
    })
  }
})

describe('keys that would make a header Node refuses: refused first, and Node’s words (which repeat the header) never shown', () => {
  it('a key with a line break, a space or a tab is refused by name, before any request', () => {
    expect(credentialsFrom({})).toBeNull()
    expect(credentialsFrom({ CDSE_S3_ACCESS_KEY: 'A' })).toBeNull()
    expect(credentialsFrom({ CDSE_S3_ACCESS_KEY: KEYS.accessKeyId, CDSE_S3_SECRET_KEY: KEYS.secretAccessKey })).toEqual(KEYS)
    for (const [name, env] of [
      ['CDSE_S3_ACCESS_KEY', { CDSE_S3_ACCESS_KEY: `${KEYS.accessKeyId}\n`, CDSE_S3_SECRET_KEY: KEYS.secretAccessKey }],
      ['CDSE_S3_SECRET_KEY', { CDSE_S3_ACCESS_KEY: KEYS.accessKeyId, CDSE_S3_SECRET_KEY: ` ${KEYS.secretAccessKey}` }],
      ['CDSE_S3_SECRET_KEY', { CDSE_S3_ACCESS_KEY: KEYS.accessKeyId, CDSE_S3_SECRET_KEY: `${KEYS.secretAccessKey}\t` }],
    ] as const) {
      const err = (() => {
        try {
          credentialsFrom(env)
        } catch (e) {
          return e as Error
        }
      })()
      expect(err?.message).toBe(`${name} has a space, a line break or another invisible character in it: set it again with nothing but the key.`)
      expect(err?.message).not.toContain(KEYS.accessKeyId)
      expect(err?.message).not.toContain(KEYS.secretAccessKey)
    }
  })

  it('a request Node won’t make (it repeats the header in its error): stops at once, saying what to check, without Node’s words', async () => {
    // A key id with a line break, as if credentialsFrom were bypassed: Node's fetch says '"AWS4-HMAC-SHA256 Credential=<id>…" is an invalid header value'.
    const { read, log } = reader({ keys: { ...KEYS, accessKeyId: 'LEAKYKEYID\nX' } })
    const err = (await read(band('ok'), { Range: 'bytes=0-9' }).catch((e: unknown) => e)) as Error
    expect(err.message).toMatch(/^127\.0\.0\.1:\d+\/eodata\/ok\/.*\/B04\.tif: the request couldn't be made \(TypeError, detail not shown, as it could repeat the request's headers\)\. Check that CDSE_S3_ACCESS_KEY and CDSE_S3_SECRET_KEY hold nothing but the keys\.$/)
    const all = shown(err, log)
    for (const secret of ['LEAKYKEYID', 'Credential', 'AWS4-HMAC', 'invalid header value', 'Signature=']) expect(all, secret).not.toContain(secret)
    // Not retried, and nothing reached the server.
    expect(log).toEqual([])
    expect(s3.seen).toEqual([])
  })
})

describe('through geotiff, as raster.ts opens a band (needs scripts/imagery’s own packages: skipped where they aren’t installed, as in CI)', () => {
  const installed = existsSync(join(import.meta.dirname, '../scripts/imagery/node_modules/geotiff'))
  it.skipIf(!installed)('opens a TIFF and reads its pixels through the signed reader; a refusal comes through as ours, not geotiff’s "Error fetching data."', async () => {
    // Not literal paths: the type check and CI never reach geotiff, which only scripts/imagery installs.
    const geotiff = (await import(/* @vite-ignore */ join(import.meta.dirname, '../scripts/imagery/node_modules/geotiff/dist-module/geotiff.js'))) as {
      writeArrayBuffer: (values: number[], meta: Record<string, unknown>) => ArrayBuffer
      fromCustomClient: (client: unknown) => Promise<{ getImage: () => Promise<{ readRasters: () => Promise<ArrayLike<number>[]> }> }>
    }
    const raster = (await import(/* @vite-ignore */ join(import.meta.dirname, '../scripts/imagery/lib/raster.ts'))) as {
      ReaderClient: new (url: string, read: unknown) => unknown
    }
    const values = Array.from({ length: 16 * 16 }, (_, i) => i)
    files.set('/eodata/ok/tiff/B04.tif', new Uint8Array(geotiff.writeArrayBuffer(values, { width: 16, height: 16 })))
    const { read } = reader()
    const tiff = await geotiff.fromCustomClient(new raster.ReaderClient(`${S3}/eodata/ok/tiff/B04.tif`, read))
    const [band0] = await (await tiff.getImage()).readRasters()
    expect(Array.from(band0)).toEqual(values)
    expect(s3.seen.every((s) => s.authorization && s.query === '')).toBe(true)
    const { read: wrongKeys } = reader({ keys: { ...KEYS, accessKeyId: 'WRONGKEYID99999' } })
    await expect(geotiff.fromCustomClient(new raster.ReaderClient(`${S3}/eodata/ok/tiff/B04.tif`, wrongKeys))).rejects.toThrow(/was refused: HTTP 403 InvalidAccessKeyId\. Check the keys/)
  })
})
