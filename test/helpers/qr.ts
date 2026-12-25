/** Helpers for the QR tests: seeded random data and camera-like pictures. */
import type { QrPixels } from '../../src/lib/qr/encode'

/** A seeded random-number generator (mulberry32): the same run every time. */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function randomBytes(length: number, seed: number): Uint8Array {
  const next = rng(seed * 2654435761 + 1)
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = Math.floor(next() * 256)
  return out
}

/** Shuffle in place (Fisher–Yates) with a seeded generator. */
export function shuffle<T>(items: T[], next: () => number): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    ;[items[i], items[j]] = [items[j], items[i]]
  }
  return items
}

/**
 * Make a clean black-on-white picture look more like a camera frame: a box
 * blur of the given radius, black and white pulled in to grey levels, and
 * random noise on every pixel.
 */
export function blurPixels(
  px: QrPixels,
  radius: number,
  opts: { black?: number; white?: number; noise?: number; next?: () => number } = {},
): QrPixels {
  const { width, height } = px
  const { black = 0, white = 255, noise = 0, next = rng(1) } = opts
  const grey = new Float32Array(width * height)
  for (let i = 0; i < grey.length; i++) grey[i] = px.data[i * 4]
  const pass = (src: Float32Array, horizontal: boolean) => {
    const out = new Float32Array(src.length)
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let sum = 0
        let n = 0
        for (let d = -radius; d <= radius; d++) {
          const xx = horizontal ? x + d : x
          const yy = horizontal ? y : y + d
          if (xx < 0 || xx >= width || yy < 0 || yy >= height) continue
          sum += src[yy * width + xx]
          n++
        }
        out[y * width + x] = sum / n
      }
    }
    return out
  }
  const soft = radius > 0 ? pass(pass(grey, true), false) : grey
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < soft.length; i++) {
    const v = black + (soft[i] / 255) * (white - black) + (next() * 2 - 1) * noise
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = v
    data[i * 4 + 3] = 255
  }
  return { data, width, height }
}

/**
 * A raw deflate stream written by hand: one block that inflates to
 * 1 + 258 × `runs` zero bytes from about 13 bits a run (60 MB from 380 KB).
 * With `thenBreak` the block is followed by one of a type that does not
 * exist, so an inflater that reads that far throws, and one that stops
 * earlier does not.
 */
export function zeroBomb(runs: number, opts: { thenBreak?: boolean } = {}): Uint8Array {
  const out: number[] = []
  let acc = 0
  let n = 0
  const bit = (b: number) => {
    acc |= (b & 1) << n
    if (++n === 8) {
      out.push(acc)
      acc = 0
      n = 0
    }
  }
  /** Header fields go in low bit first; Huffman codes high bit first. */
  const field = (v: number, len: number) => {
    for (let i = 0; i < len; i++) bit(v >>> i)
  }
  const code = (v: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bit(v >>> i)
  }
  field(opts.thenBreak ? 0 : 1, 1) // last block?
  field(1, 2) // fixed Huffman codes
  code(0x30, 8) // the byte 0
  for (let i = 0; i < runs; i++) {
    code(0xc5, 8) // copy 258 bytes
    code(0, 5) // from one byte back
  }
  code(0, 7) // end of block
  if (opts.thenBreak) {
    field(1, 1)
    field(3, 2) // block type 3: reserved
  }
  if (n) out.push(acc)
  return Uint8Array.from(out)
}

/** A flat grey camera picture with `code` drawn at (`left`, `top`). */
export function cameraPicture(width: number, height: number, code?: QrPixels, left = 0, top = 0, grey = 110): QrPixels {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < data.length; i += 4) {
    data[i] = data[i + 1] = data[i + 2] = grey
    data[i + 3] = 255
  }
  if (code) {
    for (let y = 0; y < code.height; y++) {
      const from = y * code.width * 4
      data.set(code.data.subarray(from, from + code.width * 4), ((top + y) * width + left) * 4)
    }
  }
  return { data, width, height }
}

export interface GrabAsk {
  rect: { x: number; y: number; width: number; height: number }
  scale: number
  width: number
  height: number
}

/**
 * Part of a camera picture, shrunk the way a canvas shrinks it (each new
 * pixel the average of the ones it covers). `scale` is never above 1.
 */
export function grabPart(picture: QrPixels, rect: GrabAsk['rect'], scale: number): QrPixels {
  const width = Math.max(1, Math.round(rect.width * scale))
  const height = Math.max(1, Math.round(rect.height * scale))
  const sum = new Float64Array(width * height)
  const count = new Uint32Array(width * height)
  for (let y = 0; y < rect.height; y++) {
    const oy = Math.min(height - 1, Math.floor((y * height) / rect.height))
    const row = (rect.y + y) * picture.width + rect.x
    for (let x = 0; x < rect.width; x++) {
      const o = oy * width + Math.min(width - 1, Math.floor((x * width) / rect.width))
      sum[o] += picture.data[(row + x) * 4]
      count[o]++
    }
  }
  const data = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < sum.length; i++) {
    data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = sum[i] / count[i]
    data[i * 4 + 3] = 255
  }
  return { data, width, height }
}
