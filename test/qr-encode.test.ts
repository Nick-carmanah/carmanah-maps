/**
 * The in-repo QR encoder (src/lib/qr/encode.ts), checked against jsQR, the
 * decoder the scanner uses: every version at both error-correction levels,
 * every mask, random binary payloads, and pictures degraded the way a camera
 * degrades them.
 */
import { describe, expect, it } from 'vitest'
import jsQR from 'jsqr'
import {
  QR_MAX_VERSION,
  encodeQr,
  qrByteCapacity,
  qrToPixels,
  qrVersionFor,
  type QrCode,
  type QrEcLevel,
  type QrPixels,
} from '../src/lib/qr/encode'
import { blurPixels, randomBytes, rng } from './helpers/qr'

const LEVELS: QrEcLevel[] = ['L', 'M']
const JSQR_BROKEN_VERSION = 23

function decode(pixels: QrPixels) {
  return jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: 'dontInvert' })
}

/** Draw, read back, and expect the same bytes and the same version. */
function expectRoundTrip(code: QrCode, payload: Uint8Array, scale = 3, label = '') {
  const read = decode(qrToPixels(code, scale))
  const where = `${label} v${code.version}-${code.level} mask ${code.mask}`
  expect(read, `${where}: not decoded`).not.toBeNull()
  expect(read!.version, where).toBe(code.version)
  expect(Uint8Array.from(read!.binaryData), where).toEqual(payload)
}

describe('QR capacity', () => {
  it('matches the published byte-mode capacities', () => {
    // ISO/IEC 18004 table 7 (data capacity, byte mode).
    const published: [number, QrEcLevel, number][] = [
      [1, 'L', 17],
      [1, 'M', 14],
      [2, 'L', 32],
      [5, 'M', 84],
      [9, 'L', 230],
      [10, 'L', 271],
      [10, 'M', 213],
      [15, 'L', 520],
      [20, 'M', 666],
      [25, 'L', 1273],
      [25, 'M', 997],
      [32, 'L', 1952],
      [40, 'L', 2953],
      [40, 'M', 2331],
    ]
    for (const [version, level, bytes] of published) {
      expect(qrByteCapacity(version, level), `v${version}-${level}`).toBe(bytes)
    }
  })

  it('grows with the version and is smaller at M than at L', () => {
    for (let v = 1; v <= QR_MAX_VERSION; v++) {
      expect(qrByteCapacity(v, 'M')).toBeLessThan(qrByteCapacity(v, 'L'))
      if (v > 1) expect(qrByteCapacity(v, 'L')).toBeGreaterThan(qrByteCapacity(v - 1, 'L'))
    }
  })

  it('picks the smallest version that fits', () => {
    expect(qrVersionFor(0)).toBe(1)
    expect(qrVersionFor(17)).toBe(1)
    expect(qrVersionFor(18)).toBe(2)
    expect(qrVersionFor(14, 'M')).toBe(1)
    expect(qrVersionFor(15, 'M')).toBe(2)
    expect(qrVersionFor(2953)).toBe(40)
    expect(qrVersionFor(2954)).toBeNull()
    expect(encodeQr(randomBytes(271, 1)).version).toBe(10)
    expect(encodeQr(randomBytes(272, 1)).version).toBe(11)
  })

  it('refuses what cannot fit, and bad options', () => {
    expect(() => encodeQr(new Uint8Array(2954))).toThrow(/don't fit/)
    expect(() => encodeQr(new Uint8Array(2332), { level: 'M' })).toThrow(/don't fit/)
    expect(() => encodeQr(new Uint8Array(18), { version: 1 })).toThrow(/version 1-L/)
    expect(() => encodeQr(new Uint8Array(1), { version: 41 })).toThrow(RangeError)
    expect(() => encodeQr(new Uint8Array(1), { mask: 8 })).toThrow(RangeError)
  })
})

describe('QR encoder, read back with jsQR', () => {
  it('every version at L and M, filled to capacity with random bytes', () => {
    for (const level of LEVELS) {
      for (let version = 1; version <= QR_MAX_VERSION; version++) {
        const payload = randomBytes(qrByteCapacity(version, level), version * 7 + (level === 'L' ? 0 : 1))
        const code = encodeQr(payload, { level })
        expect(code.version).toBe(version)
        expect(code.size).toBe(17 + 4 * version)
        // jsQR can't read version 23: see the next test.
        if (version !== JSQR_BROKEN_VERSION) expectRoundTrip(code, payload)
      }
    }
  })

  it('alignment patterns sit where the standard puts them (jsQR has version 23 wrong)', () => {
    // ISO/IEC 18004 Annex E. jsQR 1.4.0 lists version 23 as 6 30 54 74 102,
    // so it reads the modules around (78, …) wrongly and can't decode a full
    // version-23 code. The transfer never draws that version
    // (test/qr-transfer.test.ts).
    const centres: Record<number, number[]> = {
      2: [6, 18],
      7: [6, 22, 38],
      14: [6, 26, 46, 66],
      22: [6, 26, 50, 74, 98],
      23: [6, 30, 54, 78, 102],
      24: [6, 28, 54, 80, 106],
      32: [6, 34, 60, 86, 112, 138],
      40: [6, 30, 58, 86, 114, 142, 170],
    }
    for (const [v, at] of Object.entries(centres)) {
      const code = encodeQr(new Uint8Array(1), { version: Number(v) })
      const dark = (x: number, y: number) => code.modules[y * code.size + x] === 1
      const last = at.length - 1
      at.forEach((cx, i) =>
        at.forEach((cy, j) => {
          if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) return
          const where = `v${v} (${cx}, ${cy})`
          expect(dark(cx, cy), where).toBe(true)
          for (const [dx, dy] of [[1, 0], [0, 1], [-1, -1], [1, -1]]) expect(dark(cx + dx, cy + dy), where).toBe(false)
          for (const [dx, dy] of [[2, 0], [0, 2], [-2, -2], [2, -1]]) expect(dark(cx + dx, cy + dy), where).toBe(true)
        }),
      )
    }
    const payload = randomBytes(qrByteCapacity(JSQR_BROKEN_VERSION, 'L'), 23)
    expect(decode(qrToPixels(encodeQr(payload), 3))).toBeNull()
  })

  it('every mask, on a code with a version block and several alignment patterns', () => {
    const payload = randomBytes(300, 42)
    for (const level of LEVELS) {
      for (let mask = 0; mask < 8; mask++) {
        const code = encodeQr(payload, { level, mask })
        expect(code.mask).toBe(mask)
        expectRoundTrip(code, payload)
      }
    }
    // Small codes too: no version block, at most one alignment pattern.
    for (let mask = 0; mask < 8; mask++) {
      expectRoundTrip(encodeQr(randomBytes(10, mask), { mask }), randomBytes(10, mask))
      expectRoundTrip(encodeQr(randomBytes(30, mask), { mask, level: 'M' }), randomBytes(30, mask))
    }
  })

  it('awkward lengths: empty, one byte, one under and one over each length-field size', () => {
    const next = rng(7)
    const lengths = [0, 1, 2, 16, 17, 18, 100, 229, 230, 231, 255, 256, 257, 500, 1000, 1273, 2000, 2953]
    for (const n of lengths) {
      const payload = randomBytes(n, n + 1)
      const level: QrEcLevel = n <= 2331 && next() < 0.5 ? 'M' : 'L'
      expectRoundTrip(encodeQr(payload, { level }), payload, 3, `${n} bytes`)
    }
  })

  it('payloads that are all one value, and partly filled codes', () => {
    for (const fill of [0x00, 0xff, 0x55, 0xec, 0x11]) {
      const payload = new Uint8Array(180).fill(fill)
      expectRoundTrip(encodeQr(payload), payload, 3, `fill ${fill}`)
      // Half-empty code: the pad bytes take the rest.
      expectRoundTrip(encodeQr(payload, { version: 14 }), payload, 3, `fill ${fill} in v14`)
    }
  })

  it('a fixed version keeps every frame the same size', () => {
    for (const n of [5, 120, 367]) {
      const code = encodeQr(randomBytes(n, n), { version: 12 })
      expect(code.version).toBe(12)
      expect(code.size).toBe(65)
    }
  })

  it('200 random payloads of random length and level', () => {
    const next = rng(2026)
    for (let i = 0; i < 200; i++) {
      const level: QrEcLevel = next() < 0.5 ? 'L' : 'M'
      const n = Math.floor(next() * 900)
      const payload = randomBytes(n, i)
      const code = encodeQr(payload, { level })
      if (code.version === JSQR_BROKEN_VERSION) continue
      expectRoundTrip(code, payload, 2 + (i % 3), `#${i} ${n} bytes`)
    }
  })

  it('text comes back as text', () => {
    const text = 'https://example.org/fires/K12345.kml'
    const read = decode(qrToPixels(encodeQr(new TextEncoder().encode(text)), 4))
    expect(read?.data).toBe(text)
  })

  it('picks the best-scoring mask, and the same one every time', () => {
    const payload = randomBytes(200, 9)
    const a = encodeQr(payload)
    const b = encodeQr(payload)
    expect(a.mask).toBe(b.mask)
    expect(a.modules).toEqual(b.modules)
    // Forcing that mask gives the identical code.
    expect(encodeQr(payload, { mask: a.mask }).modules).toEqual(a.modules)
  })
})

describe('QR pictures', () => {
  it('draws black on white with the quiet border', () => {
    const code = encodeQr(new Uint8Array([1, 2, 3]))
    const px = qrToPixels(code, 2, 4)
    expect(px.width).toBe((21 + 8) * 2)
    expect(px.height).toBe(px.width)
    const at = (x: number, y: number) => px.data[(y * px.width + x) * 4]
    expect(at(0, 0)).toBe(255) // border
    expect(at(8, 8)).toBe(0) // top-left finder corner
    expect(at(9, 9)).toBe(0)
    expect(at(10, 10)).toBe(255) // the finder's light ring
    expect(px.data[3]).toBe(255) // opaque
  })

  it('still reads when the picture is soft, grey and noisy, like a camera frame', () => {
    const next = rng(5)
    for (const version of [8, 12, 16, 20]) {
      for (const level of LEVELS) {
        const payload = randomBytes(qrByteCapacity(version, level), version)
        const code = encodeQr(payload, { level })
        const soft = blurPixels(qrToPixels(code, 4), 1, { black: 40, white: 215, noise: 10, next })
        const read = decode(soft)
        expect(read, `v${version}-${level}`).not.toBeNull()
        expect(Uint8Array.from(read!.binaryData)).toEqual(payload)
      }
    }
  })
})
