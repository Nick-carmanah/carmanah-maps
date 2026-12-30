import { unzlibSync } from 'fflate'

/**
 * Heights from a terrain tile's PNG, read byte by byte.
 *
 * The terrain tiles are Terrarium-encoded PNGs (src/map/basemap.ts): each
 * pixel's red, green and blue ARE the height, so they must come out exactly
 * as stored. On the page a canvas reads them (src/lib/elevation.ts), but the
 * lines are made in a worker, and a worker on iOS 15 has no canvas to read
 * pixels from (OffscreenCanvas came with Safari 16.4). So the PNG is opened
 * here: its chunks, its compressed rows (fflate, already in the app), and the
 * five row filters. That also takes colour management and alpha out of it:
 * there is nothing between the file and the number.
 *
 * Reads what the terrain tiles are (8 bits a channel, RGB, not interlaced)
 * and their near relations (with alpha; grey; a palette). Anything else,
 * or a file that isn't a whole PNG, gives null: no heights, so no lines.
 */

const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

/** Bytes per pixel for each colour type this reads (8 bits a channel). */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

/** A PNG's pixels as red, green, blue: 3 bytes a pixel, row by row. Null if it can't be read. */
export function pngRgb(bytes: Uint8Array): { width: number; height: number; rgb: Uint8Array } | null {
  if (bytes.length < 33) return null
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIGNATURE[i]) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let width = 0
  let height = 0
  let colourType = -1
  let palette: Uint8Array | null = null
  const data: Uint8Array[] = []
  let dataLength = 0
  let at = 8
  let ended = false
  while (at + 12 <= bytes.length && !ended) {
    const length = view.getUint32(at)
    const type = String.fromCharCode(bytes[at + 4], bytes[at + 5], bytes[at + 6], bytes[at + 7])
    const start = at + 8
    if (start + length + 4 > bytes.length) return null
    if (type === 'IHDR') {
      if (length < 13) return null
      width = view.getUint32(start)
      height = view.getUint32(start + 4)
      colourType = bytes[start + 9]
      // 8 bits a channel, the usual compression and filtering, not interlaced.
      if (bytes[start + 8] !== 8 || bytes[start + 10] !== 0 || bytes[start + 11] !== 0 || bytes[start + 12] !== 0) return null
    } else if (type === 'PLTE') {
      palette = bytes.subarray(start, start + length)
    } else if (type === 'IDAT') {
      data.push(bytes.subarray(start, start + length))
      dataLength += length
    } else if (type === 'IEND') {
      ended = true
    }
    at = start + length + 4
  }
  const channels = CHANNELS[colourType]
  // A tile is 256 px; nothing here is ever asked to open a big picture.
  if (!ended || !channels || !width || !height || width > 4096 || height > 4096 || !dataLength) return null
  if (colourType === 3 && !palette) return null

  let packed: Uint8Array
  if (data.length === 1) packed = data[0]
  else {
    packed = new Uint8Array(dataLength)
    let o = 0
    for (const part of data) {
      packed.set(part, o)
      o += part.length
    }
  }
  const stride = width * channels
  let raw: Uint8Array
  try {
    raw = unzlibSync(packed, { out: new Uint8Array((stride + 1) * height) })
  } catch {
    return null
  }
  if (raw.length !== (stride + 1) * height) return null

  // Undo each row's filter in place (each row: one filter byte, then its bytes).
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1) + 1
    const up = row - (stride + 1)
    const filter = raw[row - 1]
    if (filter === 0) continue
    if (filter > 4) return null
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? raw[row + x - channels] : 0
      const b = y > 0 ? raw[up + x] : 0
      let add: number
      if (filter === 1) add = a
      else if (filter === 2) add = b
      else if (filter === 3) add = (a + b) >> 1
      else {
        const c = x >= channels && y > 0 ? raw[up + x - channels] : 0
        const p = a + b - c
        const pa = Math.abs(p - a)
        const pb = Math.abs(p - b)
        const pc = Math.abs(p - c)
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      raw[row + x] = (raw[row + x] + add) & 0xff
    }
  }

  const rgb = new Uint8Array(width * height * 3)
  let o = 0
  for (let y = 0; y < height; y++) {
    let i = y * (stride + 1) + 1
    for (let x = 0; x < width; x++, i += channels) {
      if (colourType === 2 || colourType === 6) {
        rgb[o++] = raw[i]
        rgb[o++] = raw[i + 1]
        rgb[o++] = raw[i + 2]
      } else if (colourType === 3) {
        const p = raw[i] * 3
        if (p + 2 >= palette!.length) return null
        rgb[o++] = palette![p]
        rgb[o++] = palette![p + 1]
        rgb[o++] = palette![p + 2]
      } else {
        rgb[o++] = raw[i]
        rgb[o++] = raw[i]
        rgb[o++] = raw[i]
      }
    }
  }
  return { width, height, rgb }
}

/** The side of a terrain tile, in pixels. */
export const DEM_SIZE = 256

/**
 * A terrain tile's heights in metres, 256 × 256, row by row from the north-west
 * corner: Terrarium's red × 256 + green + blue / 256 − 32768, the same sum as
 * src/lib/elevation.ts and MapLibre's own. Null when the file isn't a
 * 256 px PNG this can read.
 */
export function terrariumHeights(png: Uint8Array): Float32Array | null {
  const image = pngRgb(png)
  if (!image || image.width !== DEM_SIZE || image.height !== DEM_SIZE) return null
  const heights = new Float32Array(DEM_SIZE * DEM_SIZE)
  const { rgb } = image
  for (let i = 0, p = 0; i < heights.length; i++, p += 3) {
    heights[i] = rgb[p] * 256 + rgb[p + 1] + rgb[p + 2] / 256 - 32768
  }
  return heights
}
