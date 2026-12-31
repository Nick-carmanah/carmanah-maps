/**
 * Terrain tiles opened byte by byte (src/lib/contours/png.ts): the heights
 * that come out are exactly the ones written in, for every way a PNG row can
 * be stored, and a file that can't be read gives no heights rather than
 * wrong ones. Every file here is written by the test.
 */
import { describe, expect, it } from 'vitest'
import { DEM_SIZE, PNG_MAX_SIDE, pngRgb, terrariumHeights } from '../src/lib/contours/png'
import { chunksOf, fixChunkCrc, noise, pngOf, terrainPng, terrariumBytes } from './fixtures/terrain-png'

/** Made-up pixels: smooth in places and rough in others, so every row filter has work to do. */
function pixels(width: number, height: number, channels: number): Uint8Array {
  const out = new Uint8Array(width * height * channels)
  for (let i = 0; i < out.length; i++) out[i] = i % 7 === 0 ? Math.floor(noise(i) * 256) : (i * 3 + (i >> 4)) & 0xff
  return out
}

describe('pngRgb', () => {
  it('reads RGB rows back exactly, whichever of the five filters wrote them', () => {
    const want = pixels(31, 17, 3)
    for (const filter of [0, 1, 2, 3, 4]) {
      const got = pngRgb(pngOf({ width: 31, height: 17, colourType: 2, pixels: want, filter }))
      expect(got, `filter ${filter}`).not.toBeNull()
      expect(got!.width).toBe(31)
      expect(got!.height).toBe(17)
      expect(Array.from(got!.rgb), `filter ${filter}`).toEqual(Array.from(want))
    }
  })

  it('reads a file whose rows each use a different filter', () => {
    const want = pixels(40, 25, 3)
    const got = pngRgb(pngOf({ width: 40, height: 25, colourType: 2, pixels: want, filter: (row) => row % 5 }))
    expect(Array.from(got!.rgb)).toEqual(Array.from(want))
  })

  it('reads compressed rows split over several IDAT chunks', () => {
    const want = pixels(64, 64, 3)
    const got = pngRgb(pngOf({ width: 64, height: 64, colourType: 2, pixels: want, filter: 4, idats: 5 }))
    expect(Array.from(got!.rgb)).toEqual(Array.from(want))
  })

  it('drops alpha, and spreads grey and palette pixels to red, green and blue', () => {
    const rgba = pixels(9, 6, 4)
    const fromRgba = pngRgb(pngOf({ width: 9, height: 6, colourType: 6, pixels: rgba, filter: 4 }))!
    for (let p = 0; p < 9 * 6; p++) expect([...fromRgba.rgb.subarray(p * 3, p * 3 + 3)]).toEqual([...rgba.subarray(p * 4, p * 4 + 3)])

    const grey = pixels(9, 6, 1)
    const fromGrey = pngRgb(pngOf({ width: 9, height: 6, colourType: 0, pixels: grey, filter: 3 }))!
    for (let p = 0; p < 9 * 6; p++) expect([...fromGrey.rgb.subarray(p * 3, p * 3 + 3)]).toEqual([grey[p], grey[p], grey[p]])

    const greyAlpha = pixels(9, 6, 2)
    const fromGreyAlpha = pngRgb(pngOf({ width: 9, height: 6, colourType: 4, pixels: greyAlpha, filter: 1 }))!
    for (let p = 0; p < 9 * 6; p++) expect(fromGreyAlpha.rgb[p * 3 + 2]).toBe(greyAlpha[p * 2])

    const palette = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90])
    const indexed = Uint8Array.from({ length: 9 * 6 }, (_, i) => i % 3)
    const fromPalette = pngRgb(pngOf({ width: 9, height: 6, colourType: 3, pixels: indexed, palette }))!
    for (let p = 0; p < 9 * 6; p++) expect([...fromPalette.rgb.subarray(p * 3, p * 3 + 3)]).toEqual([...palette.subarray((p % 3) * 3, (p % 3) * 3 + 3)])
  })

  it('gives nothing for a file it cannot read whole, rather than part of a picture', () => {
    const good = pngOf({ width: 8, height: 8, colourType: 2, pixels: pixels(8, 8, 3), filter: 1 })
    expect(pngRgb(good)).not.toBeNull()
    // Not a PNG; an empty answer; a web page sent in a tile's place.
    expect(pngRgb(new Uint8Array(0))).toBeNull()
    expect(pngRgb(new TextEncoder().encode('<!doctype html><title>Sign in to the wifi</title><p>Welcome</p>'))).toBeNull()
    const wrongStart = good.slice()
    wrongStart[1] = 0x51
    expect(pngRgb(wrongStart)).toBeNull()
    // Cut short (a download that stopped): at every length, nothing.
    for (const length of [20, 40, good.length - 30, good.length - 12, good.length - 1]) expect(pngRgb(good.subarray(0, length)), `${length} bytes`).toBeNull()
    // Rows that don't unpack.
    const spoiled = good.slice()
    for (let i = 45; i < 60; i++) spoiled[i] ^= 0xff
    expect(pngRgb(spoiled)).toBeNull()
    // Kinds of PNG the terrain hosts don't send: 16 bits a channel, interlaced.
    expect(pngRgb(pngOf({ width: 8, height: 8, colourType: 2, pixels: pixels(8, 8, 3), bitDepth: 16 }))).toBeNull()
    expect(pngRgb(pngOf({ width: 8, height: 8, colourType: 2, pixels: pixels(8, 8, 3), interlace: 1 }))).toBeNull()
    // A row filter there is no such thing as; a palette too short for its pixels; a palette file with no palette.
    expect(pngRgb(pngOf({ width: 8, height: 8, colourType: 2, pixels: pixels(8, 8, 3), filter: 7 }))).toBeNull()
    expect(pngRgb(pngOf({ width: 2, height: 1, colourType: 3, pixels: new Uint8Array([0, 5]), palette: new Uint8Array(6) }))).toBeNull()
    expect(pngRgb(pngOf({ width: 2, height: 1, colourType: 3, pixels: new Uint8Array([0, 1]) }))).toBeNull()
    // Fewer rows inside than the header says.
    const short = pngOf({ width: 8, height: 4, colourType: 2, pixels: pixels(8, 4, 3) })
    new DataView(short.buffer).setUint32(20, 8) // the header's height
    expect(pngRgb(short)).toBeNull()
  })

  it('refuses a file damaged anywhere: a changed byte in any chunk fails its checksum', () => {
    const good = pngOf({ width: 12, height: 9, colourType: 2, pixels: pixels(12, 9, 3), filter: 4 })
    for (const { type, start, length } of chunksOf(good)) {
      for (const at of [start, start + Math.floor(length / 2), start + length - 1].filter((i) => i >= start && i < start + length)) {
        const bad = good.slice()
        bad[at] ^= 0x04
        expect(pngRgb(bad), `${type} byte ${at - start}`).toBeNull()
      }
    }
  })

  it('refuses a changed palette: only its checksum shows it, and every pixel would read as another colour', () => {
    const palette = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80, 90])
    const good = pngOf({ width: 6, height: 4, colourType: 3, pixels: Uint8Array.from({ length: 24 }, (_, i) => i % 3), palette })
    expect(pngRgb(good)).not.toBeNull()
    const plte = chunksOf(good).find((c) => c.type === 'PLTE')!
    const bad = good.slice()
    bad[plte.start + 4] ^= 0x01
    expect(pngRgb(bad)).toBeNull()
  })

  it('refuses packed rows changed under a good chunk checksum, rather than reading other pixels: every bit of them', () => {
    const want = pixels(16, 12, 3)
    const good = pngOf({ width: 16, height: 12, colourType: 2, pixels: want, filter: 1 })
    const idat = chunksOf(good).find((c) => c.type === 'IDAT')!
    let refused = 0
    let wrong = 0
    // Past the zlib header (2 bytes), up to its checksum (the last 4): the packed rows themselves.
    for (let at = idat.start + 2; at < idat.start + idat.length - 4; at++) {
      for (let bit = 0; bit < 8; bit++) {
        const bad = good.slice()
        bad[at] ^= 1 << bit
        fixChunkCrc(bad, idat.start, idat.length)
        const got = pngRgb(bad)
        if (!got) refused++
        else if (got.rgb.some((v, i) => v !== want[i])) wrong++
      }
    }
    expect(wrong).toBe(0)
    expect(refused).toBeGreaterThan(0)
  })

  it('refuses a picture bigger than a terrain tile at its header, before unpacking anything', () => {
    expect(PNG_MAX_SIDE).toBe(256)
    // A tiny file that says it is 4096 × 4096 RGBA (64 MB of pixels).
    const tiny = pngOf({ width: 1, height: 1, colourType: 6, pixels: new Uint8Array(4) })
    const ihdr = chunksOf(tiny)[0]
    new DataView(tiny.buffer).setUint32(ihdr.start, 4096)
    new DataView(tiny.buffer).setUint32(ihdr.start + 4, 4096)
    fixChunkCrc(tiny, ihdr.start, ihdr.length)
    expect(pngRgb(tiny)).toBeNull()
    expect(pngRgb(pngOf({ width: 257, height: 4, colourType: 2, pixels: new Uint8Array(257 * 4 * 3) }))).toBeNull()
    expect(pngRgb(pngOf({ width: 256, height: 256, colourType: 2, pixels: new Uint8Array(256 * 256 * 3) }))).not.toBeNull()
    // Asked for one size, it is that size or nothing.
    expect(pngRgb(pngOf({ width: 8, height: 8, colourType: 2, pixels: pixels(8, 8, 3) }), { width: 8, height: 9 })).toBeNull()
    expect(pngRgb(pngOf({ width: 8, height: 8, colourType: 2, pixels: pixels(8, 8, 3) }), { width: 8, height: 8 })).not.toBeNull()
  })

  it('breaks Paeth ties in the order the PNG standard gives: left, then up, then up-left', () => {
    // Two 2 × 2 grey pictures, the second row Paeth-filtered, written byte by byte here. The last pixel's
    // three neighbours tie: up and up-left (100, 80 up, 110 left: up wins); left and up-left (100, 110 up, 80 left: left wins).
    const rows = (topLeft: number, top: number, left: number) =>
      new Uint8Array([0, topLeft, top, 4, (left - topLeft) & 0xff, (50 - (topLeft === 100 && top === 80 ? 80 : left)) & 0xff])
    const upWins = pngRgb(pngOf({ width: 2, height: 2, colourType: 0, pixels: new Uint8Array(0), rawRows: rows(100, 80, 110) }))!
    expect(upWins.rgb[3 * 3]).toBe(50)
    const leftWins = pngRgb(pngOf({ width: 2, height: 2, colourType: 0, pixels: new Uint8Array(0), rawRows: rows(100, 110, 80) }))!
    expect(leftWins.rgb[3 * 3]).toBe(50)
  })

  it('reads a file that sits part-way into a bigger buffer', () => {
    const want = pixels(8, 8, 3)
    const png = pngOf({ width: 8, height: 8, colourType: 2, pixels: want, filter: 2 })
    const held = new Uint8Array(png.length + 100)
    held.set(png, 50)
    expect(Array.from(pngRgb(held.subarray(50, 50 + png.length))!.rgb)).toEqual(Array.from(want))
  })
})

describe('terrariumHeights', () => {
  it('gives each pixel the height written into it: red × 256 + green + blue / 256 − 32768', () => {
    // Heights with exact Terrarium values, from the sea floor to above Everest.
    const known = [-32767.99609375, -10994, -0.25, 0, 0.5, 1, 255.99609375, 256, 1234.5, 4810.25, 8848.75, 32767.99609375]
    const heights = terrariumHeights(terrainPng((x, y) => known[(x + y * 3) % known.length]))!
    expect(heights).toHaveLength(DEM_SIZE * DEM_SIZE)
    for (const [x, y] of [[0, 0], [1, 0], [255, 0], [0, 255], [255, 255], [17, 201], [128, 128], [3, 1]]) {
      expect(heights[y * DEM_SIZE + x], `${x},${y}`).toBe(known[(x + y * 3) % known.length])
    }
    expect(terrariumBytes(0)).toEqual([128, 0, 0])
    expect(terrariumBytes(-32768)).toEqual([0, 0, 0])
  })

  it('gives NaN for Terrarium’s "no height here" (0, 0, 0), not a place 32 km down', () => {
    const heights = terrariumHeights(terrainPng((x, y) => (x === 40 && y === 30 ? -32768 : 500)))!
    expect(heights[30 * DEM_SIZE + 40]).toBeNaN()
    expect(heights[30 * DEM_SIZE + 41]).toBe(500)
    expect(heights.filter((h) => h !== h)).toHaveLength(1)
  })

  it('reads every pixel of a tile of rough ground, whichever filter wrote it', () => {
    const height = (x: number, y: number) => Math.round((300 + 900 * noise(x, y) + 3 * x - 2 * y) * 256) / 256
    for (const filter of [0, 1, 2, 3, 4]) {
      const heights = terrariumHeights(terrainPng(height, filter))!
      let wrong = 0
      for (let y = 0; y < DEM_SIZE; y++) for (let x = 0; x < DEM_SIZE; x++) if (heights[y * DEM_SIZE + x] !== Math.fround(height(x, y))) wrong++
      expect(wrong, `filter ${filter}`).toBe(0)
    }
  })

  it('gives nothing for a picture that is not a 256 px tile', () => {
    expect(terrariumHeights(pngOf({ width: 512, height: 512, colourType: 2, pixels: new Uint8Array(512 * 512 * 3) }))).toBeNull()
    expect(terrariumHeights(pngOf({ width: 256, height: 255, colourType: 2, pixels: new Uint8Array(256 * 255 * 3) }))).toBeNull()
    expect(terrariumHeights(new Uint8Array(100))).toBeNull()
  })
})
