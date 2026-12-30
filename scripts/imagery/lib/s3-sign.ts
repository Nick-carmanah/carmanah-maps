// AWS Signature Version 4, signed in each request's headers (an
// Authorization header), for the Copernicus Data Space S3 endpoint
// (eodata.dataspace.copernicus.eu).
//
// That endpoint refuses query-string signing: a presigned address made with
// good keys is answered HTTP 403 InvalidAccessKeyId, and the same GET signed
// in its headers is answered 206 (measured 2026-12-29). A header signature
// is short-lived (S3 allows about 15 minutes between its x-amz-date and the
// server's clock), so range-reader.ts signs each request as it sends it,
// never once per file.
//
// Keys come from the caller (read from the environment by build-satellite.ts)
// and leave this module only inside a signature. Nothing here logs.

import { createHash, createHmac } from 'node:crypto'

export interface S3Credentials {
  accessKeyId: string
  secretAccessKey: string
}

/**
 * The two keys from the environment, or null when either is unset. A key
 * with a space, a line break or any other control character in it (pasted
 * with its line end, say) is refused by name: Node's fetch would refuse the
 * header made from it with an error that repeats the header, key id and all.
 */
export function credentialsFrom(env: Record<string, string | undefined>): S3Credentials | null {
  const accessKeyId = env.CDSE_S3_ACCESS_KEY
  const secretAccessKey = env.CDSE_S3_SECRET_KEY
  if (!accessKeyId || !secretAccessKey) return null
  for (const [name, value] of [['CDSE_S3_ACCESS_KEY', accessKeyId], ['CDSE_S3_SECRET_KEY', secretAccessKey]] as const) {
    if (/[\s\x00-\x1f\x7f]/.test(value)) {
      throw new Error(`${name} has a space, a line break or another invisible character in it: set it again with nothing but the key.`)
    }
  }
  return { accessKeyId, secretAccessKey }
}

/** SHA-256 of an empty body: a GET's payload hash, sent as x-amz-content-sha256. */
export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'

export interface SignOptions {
  /** The address, with no query: https://<host>/<bucket>/<key> (path-style). */
  url: string
  method?: string
  region: string
  credentials: S3Credentials
  date: Date
  /**
   * Other headers to sign, besides host, x-amz-content-sha256 and x-amz-date.
   * A read needs none: its Range header is sent unsigned.
   */
  signHeaders?: Record<string, string>
}

const sha256Hex = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex')
const hmac = (key: Buffer | string, s: string) => createHmac('sha256', key).update(s, 'utf8').digest()

/** RFC 3986 encoding as SigV4 wants it (keeps / in paths when asked). */
export function uriEncode(s: string, keepSlash: boolean): string {
  let out = ''
  for (const ch of s) {
    if (/[A-Za-z0-9\-._~]/.test(ch) || (keepSlash && ch === '/')) out += ch
    else for (const b of Buffer.from(ch, 'utf8')) out += '%' + b.toString(16).toUpperCase().padStart(2, '0')
  }
  return out
}

function amzDate(d: Date): { stamp: string; day: string } {
  const stamp = d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
  return { stamp, day: stamp.slice(0, 8) }
}

/**
 * The headers that sign one request: x-amz-date, x-amz-content-sha256 and
 * authorization. Send them with the request, as they are, within a few
 * minutes of `date`.
 *
 * The address's path must be written as it is signed: every byte outside
 * A–Z a–z 0–9 - . _ ~ / percent-encoded, in capitals (cdseBandUrl writes it
 * so). Sent any other way (a bare `+`, say), the server could read the path
 * differently from the signature, so such an address is refused here.
 */
export function signS3Request(o: SignOptions): Record<string, string> {
  const url = new URL(o.url)
  if (url.search) throw new Error('signS3Request signs an address without a query')
  let canonicalUri: string | null
  try {
    canonicalUri = uriEncode(decodeURIComponent(url.pathname), true)
  } catch {
    canonicalUri = null
  }
  if (canonicalUri !== url.pathname) {
    throw new Error('signS3Request signs an address whose path is percent-encoded as S3 signs it (every byte outside A-Z a-z 0-9 - . _ ~ /, in capitals): this one isn\'t')
  }
  const { stamp, day } = amzDate(o.date)
  const scope = `${day}/${o.region}/s3/aws4_request`
  const signed: Record<string, string> = { host: url.host, 'x-amz-content-sha256': EMPTY_SHA256, 'x-amz-date': stamp }
  for (const [name, value] of Object.entries(o.signHeaders ?? {})) signed[name.toLowerCase()] = value.trim().replace(/\s+/g, ' ')
  const names = Object.keys(signed).sort()
  const signedHeaders = names.join(';')
  const canonicalRequest = [
    o.method ?? 'GET',
    canonicalUri,
    '',
    names.map((n) => `${n}:${signed[n]}\n`).join(''),
    signedHeaders,
    EMPTY_SHA256,
  ].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(canonicalRequest)].join('\n')
  const kDate = hmac(`AWS4${o.credentials.secretAccessKey}`, day)
  const kSigning = hmac(hmac(hmac(kDate, o.region), 's3'), 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign, 'utf8').digest('hex')
  return {
    'x-amz-date': stamp,
    'x-amz-content-sha256': EMPTY_SHA256,
    authorization: `AWS4-HMAC-SHA256 Credential=${o.credentials.accessKeyId}/${scope},SignedHeaders=${signedHeaders},Signature=${signature}`,
  }
}

/** Signs, at the moment of sending, the requests that go to one S3 endpoint; null for any other address. */
export type Signer = (url: string, date: Date) => Record<string, string> | null

export function s3Signer(o: { origin: string; region: string; credentials: S3Credentials }): Signer {
  const origin = new URL(o.origin).origin
  return (url, date) => (new URL(url).origin === origin ? signS3Request({ url, region: o.region, credentials: o.credentials, date }) : null)
}

/**
 * The S3 error code in an error answer (<Code>InvalidAccessKeyId</Code>), and
 * nothing else from it: S3 error bodies can echo the access key id, the
 * string signed and the signature, none of which may be printed.
 */
export function s3ErrorCode(body: string): string | null {
  const m = /<Code>\s*([A-Za-z0-9.]{1,64})\s*<\/Code>/.exec(body)
  return m ? m[1] : null
}

/** s3://bucket/key → { bucket, key } */
export function parseS3Url(s3Url: string): { bucket: string; key: string } {
  const m = /^s3:\/\/([^/]+)\/(.+)$/.exec(s3Url)
  if (!m) throw new Error(`not an s3:// URL: ${s3Url}`)
  return { bucket: m[1], key: m[2] }
}
