/**
 * Made-up terrain for the contour tests: PNG files written here, pixel by
 * pixel, from heights the tests invent. No real terrain is read.
 */
import { zlibSync } from 'fflate'
import { tileKey, type DemLookup, type TileId } from '../../src/lib/contours/grid'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length)
  const view = new DataView(out.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(data, 8)
  view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)))
  return out
}

const join = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

export const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export interface PngOptions {
  width: number
  height: number
  /** 0 grey, 2 RGB, 3 palette, 4 grey + alpha, 6 RGB + alpha. */
  colourType: 0 | 2 | 3 | 4 | 6
  /** The pixels, row by row: 1, 3, 1, 2 or 4 bytes each, by colour type. */
  pixels: Uint8Array
  /** The row filter to write every row with (0 to 4), or one for each row. */
  filter?: number | ((row: number) => number)
  palette?: Uint8Array
  bitDepth?: number
  interlace?: number
  /** Cut the compressed rows into this many IDAT chunks. */
  idats?: number
  /** The rows as stored, each a filter byte and its bytes, written as they are (`pixels` and `filter` unused). */
  rawRows?: Uint8Array
}

const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as const

/** A PNG file with those pixels, every row written with the filter asked for. */
export function pngOf({ width, height, colourType, pixels, filter = 0, palette, bitDepth = 8, interlace = 0, idats = 1, rawRows }: PngOptions): Uint8Array {
  const bpp = CHANNELS[colourType]
  const stride = width * bpp
  const raw = rawRows ?? new Uint8Array((stride + 1) * height)
  for (let y = 0; y < height && !rawRows; y++) {
    const f = typeof filter === 'function' ? filter(y) : filter
    const row = y * (stride + 1)
    raw[row] = f
    for (let x = 0; x < stride; x++) {
      const value = pixels[y * stride + x]
      const a = x >= bpp ? pixels[y * stride + x - bpp] : 0
      const b = y > 0 ? pixels[(y - 1) * stride + x] : 0
      const c = x >= bpp && y > 0 ? pixels[(y - 1) * stride + x - bpp] : 0
      let predicted = 0
      if (f === 1) predicted = a
      else if (f === 2) predicted = b
      else if (f === 3) predicted = (a + b) >> 1
      else if (f === 4) {
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        predicted = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      raw[row + 1 + x] = (value - predicted) & 0xff
    }
  }
  const header = new Uint8Array(13)
  const view = new DataView(header.buffer)
  view.setUint32(0, width)
  view.setUint32(4, height)
  header[8] = bitDepth
  header[9] = colourType
  header[12] = interlace
  const packed = zlibSync(raw)
  const parts: Uint8Array[] = []
  const each = Math.ceil(packed.length / idats)
  for (let i = 0; i < packed.length; i += each) parts.push(chunk('IDAT', packed.subarray(i, i + each)))
  return join([PNG_SIGNATURE, chunk('IHDR', header), ...(palette ? [chunk('PLTE', palette)] : []), ...parts, chunk('IEND', new Uint8Array(0))])
}

/** Terrarium's three bytes for a height in metres (to 1/256 m). */
export function terrariumBytes(metres: number): [number, number, number] {
  const v = Math.round((metres + 32768) * 256)
  return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]
}

/** A 256 px terrain tile as the hosts send it (RGB, 8 bits), from a height in metres for each pixel. */
export function terrainPng(height: (px: number, py: number) => number, filter: PngOptions['filter'] = 1): Uint8Array {
  const pixels = new Uint8Array(256 * 256 * 3)
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const [r, g, b] = terrariumBytes(height(x, y))
      const o = (y * 256 + x) * 3
      pixels[o] = r
      pixels[o + 1] = g
      pixels[o + 2] = b
    }
  }
  return pngOf({ width: 256, height: 256, colourType: 2, pixels, filter })
}

/** Each chunk of a PNG: its type, where its data starts, and its length. */
export function chunksOf(png: Uint8Array): { type: string; start: number; length: number }[] {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const out: { type: string; start: number; length: number }[] = []
  for (let at = 8; at + 12 <= png.length; ) {
    const length = view.getUint32(at)
    out.push({ type: String.fromCharCode(...png.subarray(at + 4, at + 8)), start: at + 8, length })
    at += 12 + length
  }
  return out
}

/** Write a chunk's checksum again after its data was changed: so only what is inside is wrong. */
export function fixChunkCrc(png: Uint8Array, chunkStart: number, length: number): void {
  new DataView(png.buffer, png.byteOffset, png.byteLength).setUint32(chunkStart + length, crc(png.subarray(chunkStart - 4, chunkStart + length)))
}

/** The same bytes as an ArrayBuffer of their own (what a download gives). */
export const bufferOf = (bytes: Uint8Array): ArrayBuffer => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer

/** A number from 0 to 1 that depends only on what it is given: the same every run. */
export function noise(...n: number[]): number {
  let h = 2166136261
  for (const v of n) {
    h ^= v | 0
    h = Math.imul(h, 16777619)
    h ^= h >>> 13
  }
  h = Math.imul(h ^ (h >>> 15), 2246822519)
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296
}

/**
 * Terrain everywhere, already opened: 256 × 256 heights in metres for any
 * terrain tile asked for, from a height for each of its pixels. Tiles named
 * in `missing` ("12/646/1400") can't be had. `asked` lists every tile looked up.
 */
export function madeUpTerrain(height: (tile: TileId, px: number, py: number) => number, missing: string[] = []): DemLookup & { asked: string[] } {
  const made = new Map<string, Float32Array>()
  const asked: string[] = []
  const lookup = (tile: TileId) => {
    const key = tileKey(tile)
    asked.push(key)
    if (missing.includes(key)) return null
    let data = made.get(key)
    if (!data) {
      data = new Float32Array(256 * 256)
      for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) data[y * 256 + x] = height(tile, x, y)
      made.set(key, data)
    }
    return data
  }
  return Object.assign(lookup, { asked })
}

/**
 * Rolling hills over the whole world, the same ground at every zoom and
 * joined up across the antimeridian: a height in metres for a pixel of any
 * terrain tile, from where its middle is on the globe.
 */
export function hills(tile: TileId, px: number, py: number): number {
  const across = 256 * 2 ** tile.z
  const u = (tile.x * 256 + px + 0.5) / across
  const v = (tile.y * 256 + py + 0.5) / across
  const turn = 2 * Math.PI
  return 900 + 500 * Math.sin(turn * 3001 * u) * Math.cos(turn * 2503 * v) + 250 * Math.sin(turn * (7001 * u + 5003 * v)) + 60 * Math.cos(turn * 20011 * u) * Math.sin(turn * 17011 * v)
}
