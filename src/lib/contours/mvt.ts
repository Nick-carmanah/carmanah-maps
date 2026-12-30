/**
 * A vector map tile (Mapbox Vector Tile 2.1) with one layer of lines, written
 * out byte by byte: what MapLibre reads from any vector tile server, so the
 * contour lines draw, label, drape over 3D terrain and stretch when zoomed in
 * like any other lines on the map.
 *
 * Only what contour lines need: line features, each with whole-number
 * properties. The format is protocol buffers; the few kinds of field used are
 * written here rather than bringing in a library for them.
 */

/** The layer's name in the tile, and its properties. */
export const CONTOUR_LAYER = 'contours'
/** The height of a line, in the unit asked for. */
export const ELE = 'ele'
/** 1 for the heavier, labelled lines; 0 for the rest. */
export const HEAVY = 'heavy'
/** Tile units across a tile. */
export const EXTENT = 4096

export interface LineFeature {
  /** Whole numbers, zero or more. */
  properties: Record<string, number>
  /** One or more lines, each x, y, x, y… in tile units (whole numbers). */
  lines: number[][]
}

class Writer {
  bytes: number[] = []

  varint(value: number): void {
    let v = value
    while (v > 127) {
      this.bytes.push((v % 128) | 128)
      v = Math.floor(v / 128)
    }
    this.bytes.push(v)
  }

  /** A whole-number field. */
  number(field: number, value: number): void {
    this.varint(field * 8)
    this.varint(value)
  }

  /** A field holding bytes: a message, text, or packed numbers. */
  block(field: number, bytes: ArrayLike<number>): void {
    this.varint(field * 8 + 2)
    this.varint(bytes.length)
    for (let i = 0; i < bytes.length; i++) this.bytes.push(bytes[i])
  }

  text(field: number, text: string): void {
    // Property and layer names here are plain ASCII.
    this.block(field, Array.from(text, (c) => c.charCodeAt(0) & 0x7f))
  }
}

const zigzag = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n)

/** A feature's lines as the format's commands: MoveTo, then LineTo for the rest, each a step from the last point. */
function geometry(lines: number[][]): number[] {
  const out = new Writer()
  let cx = 0
  let cy = 0
  for (const line of lines) {
    // Steps that go nowhere are left out; a line of one point is no line.
    const steps: number[] = []
    let px = line[0]
    let py = line[1]
    for (let i = 2; i + 1 < line.length; i += 2) {
      const dx = line[i] - px
      const dy = line[i + 1] - py
      if (!dx && !dy) continue
      steps.push(zigzag(dx), zigzag(dy))
      px = line[i]
      py = line[i + 1]
    }
    if (!steps.length) continue
    out.varint((1 << 3) | 1) // MoveTo, once
    out.varint(zigzag(line[0] - cx))
    out.varint(zigzag(line[1] - cy))
    out.varint(((steps.length / 2) << 3) | 2) // LineTo, for each step
    for (const s of steps) out.varint(s)
    cx = px
    cy = py
  }
  return out.bytes
}

/** The tile's bytes. No features (or none with a line in them) gives an empty tile: zero bytes. */
export function encodeLineTile(features: LineFeature[], layerName = CONTOUR_LAYER, extent = EXTENT): Uint8Array {
  const keys: string[] = []
  const values: number[] = []
  const layer = new Writer()
  layer.text(1, layerName)
  let written = 0
  for (const feature of features) {
    const geom = geometry(feature.lines)
    if (!geom.length) continue
    const tags = new Writer()
    for (const [key, value] of Object.entries(feature.properties)) {
      let k = keys.indexOf(key)
      if (k < 0) k = keys.push(key) - 1
      let v = values.indexOf(value)
      if (v < 0) v = values.push(value) - 1
      tags.varint(k)
      tags.varint(v)
    }
    const f = new Writer()
    f.block(2, tags.bytes)
    f.number(3, 2) // a line
    f.block(4, geom)
    layer.block(2, f.bytes)
    written++
  }
  if (!written) return new Uint8Array(0)
  for (const key of keys) layer.text(3, key)
  for (const value of values) {
    const v = new Writer()
    v.number(5, value) // uint_value
    layer.block(4, v.bytes)
  }
  layer.number(5, extent)
  layer.number(15, 2) // version
  const tile = new Writer()
  tile.block(3, layer.bytes)
  return Uint8Array.from(tile.bytes)
}
