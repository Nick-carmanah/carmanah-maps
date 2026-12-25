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
