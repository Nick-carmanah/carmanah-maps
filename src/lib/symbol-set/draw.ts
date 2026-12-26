/**
 * How a field symbol is drawn. One description per symbol (`symbolOps`), and
 * two ways to put it on screen that walk the same description:
 *
 * - `symbolSvg`: SVG text, for the lists, the pin sheet, the picker and docs.
 * - `drawSymbol` / `renderSymbolImage`: a canvas, for the map, the printed map
 *   and the PNG a KMZ carries.
 *
 * Both draw filled and stroked SVG paths and nothing else (no text, no fonts,
 * no emoji), so a symbol is the same picture on an iPhone, an Android phone,
 * on paper and in Avenza. test/symbol-draw.test.ts holds the two to the same
 * list of paths.
 *
 * Every symbol sits in the same 40 × 40 box, centred, each badge shape at the
 * size that gives it about the same weight on the map (a diamond is wider
 * than a circle of the same weight). On the map one unit is one CSS pixel.
 */
import { fieldSymbol, SYMBOL_GROUPS, type BadgeShape, type FieldSymbol } from './index'
import type { GlyphPart } from './glyphs'

/** Side of the box every symbol is drawn in, in drawing units (CSS px on the map). */
export const SYMBOL_BOX = 40

/** White ring around the badge: what lifts it off satellite imagery and dark ground. */
const RING = 1.6
/** Dark hairline outside the ring: what holds it on a white GeoPDF. (A white
 * badge has the two the other way round, see opsFor.) */
const EDGE = 0.9
const EDGE_COLOR = '#111111'
const RING_COLOR = '#ffffff'

/** The badge outlines, and where the picture goes inside each. */
const SHAPES: Record<BadgeShape, { d: string; cx: number; cy: number; size: number }> = {
  circle: {
    d: 'M20 6.5a13.5 13.5 0 1 0 0 27a13.5 13.5 0 1 0 0-27z',
    cx: 20,
    cy: 20,
    size: 19,
  },
  square: {
    d: 'M11 7.5h18a3.5 3.5 0 0 1 3.5 3.5v18a3.5 3.5 0 0 1-3.5 3.5h-18a3.5 3.5 0 0 1-3.5-3.5v-18a3.5 3.5 0 0 1 3.5-3.5z',
    cx: 20,
    cy: 20,
    size: 20,
  },
  diamond: {
    d: 'M20 3L37 20L20 37L3 20z',
    cx: 20,
    cy: 20,
    size: 18,
  },
  hexagon: {
    d: 'M20 4.5L33.4 12.25v15.5L20 35.5L6.6 27.75v-15.5z',
    cx: 20,
    cy: 20,
    size: 19,
  },
  drop: {
    d: 'M20 3.5L29.6 15A12.5 12.5 0 1 1 10.4 15z',
    cx: 20,
    cy: 23,
    size: 17,
  },
  shield: {
    d: 'M10.5 6h19a3 3 0 0 1 3 3v9.5c0 8-6 13.5-12.5 17c-6.5-3.5-12.5-9-12.5-17v-9.5a3 3 0 0 1 3-3z',
    cx: 20,
    cy: 18,
    size: 17.5,
  },
  house: {
    d: 'M20 4.5L33.5 16v15a2.5 2.5 0 0 1-2.5 2.5h-22a2.5 2.5 0 0 1-2.5-2.5v-15z',
    cx: 20,
    cy: 22.5,
    size: 17.5,
  },
}

/** One path of a drawing, in the order it is painted. */
export interface DrawOp {
  d: string
  /** Fill colour, when the path is filled. */
  fill?: string
  /** Line colour and width (in this path's own units), when it is stroked. */
  stroke?: string
  width?: number
  /** Uniform scale, then shift: where this path's own units land in the 40 × 40 box. */
  scale: number
  tx: number
  ty: number
}

const round = (n: number) => Math.round(n * 1000) / 1000

function glyphOp(part: GlyphPart, ink: string, paper: string, scale: number, tx: number, ty: number): DrawOp {
  if (typeof part === 'string') return { d: part, fill: ink, scale, tx, ty }
  const color = part.cut ? paper : ink
  if (part.stroke !== undefined) return { d: part.d, stroke: color, width: part.stroke, scale, tx, ty }
  return { d: part.d, fill: color, scale, tx, ty }
}

function opsFor(symbol: FieldSymbol): DrawOp[] {
  const group = SYMBOL_GROUPS.find((g) => g.id === symbol.group)!
  const shape = SHAPES[group.shape]
  const fill = symbol.fill ?? group.fill
  const whole = { scale: 1, tx: 0, ty: 0 }
  const { glyph } = symbol
  const scale = round((shape.size * (glyph.fit ?? 1)) / glyph.box)
  const tx = round(shape.cx + (glyph.dx ?? 0) - (glyph.box * scale) / 2)
  const ty = round(shape.cy + (glyph.dy ?? 0) - (glyph.box * scale) / 2)
  // A white badge has no use for a white ring: on a white map only the
  // hairline would hold it. Its ring is its ink and the hairline is white,
  // so it has a firm dark rim on paper and still a light edge on dark ground.
  const pale = fill.toLowerCase() === RING_COLOR
  return [
    // Edge, then ring, then the badge: the fill covers the inner half of both
    // lines, so the ring is RING wide and the edge EDGE wide, outside the badge.
    { d: shape.d, stroke: pale ? RING_COLOR : EDGE_COLOR, width: 2 * (RING + EDGE), ...whole },
    { d: shape.d, stroke: pale ? group.ink : RING_COLOR, width: 2 * RING, ...whole },
    { d: shape.d, fill, ...whole },
    ...glyph.parts.map((part) => glyphOp(part, group.ink, fill, scale, tx, ty)),
  ]
}

const cache = new Map<string, DrawOp[]>()

/** The paths that make up a built-in symbol, in painting order. Null for any other key. */
export function symbolOps(key: string): DrawOp[] | null {
  const symbol = fieldSymbol(key)
  if (!symbol) return null
  let ops = cache.get(key)
  if (!ops) cache.set(key, (ops = opsFor(symbol)))
  return ops
}

function svgPath(op: DrawOp): string {
  const paint = op.fill
    ? `fill="${op.fill}"`
    : `fill="none" stroke="${op.stroke}" stroke-width="${op.width}" stroke-linecap="round" stroke-linejoin="round"`
  const place =
    op.scale === 1 && op.tx === 0 && op.ty === 0 ? '' : ` transform="translate(${op.tx} ${op.ty}) scale(${op.scale})"`
  return `<path d="${op.d}" ${paint}${place}/>`
}

/**
 * A built-in symbol as SVG text, `size` CSS pixels a side (left out: no size,
 * so CSS decides). Empty for a key that isn't a built-in symbol. The text is
 * made only from this module's own constants, never from a file or a name.
 */
export function symbolSvg(key: string, size?: number): string {
  const ops = symbolOps(key)
  if (!ops) return ''
  const dims = size === undefined ? '' : ` width="${size}" height="${size}"`
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SYMBOL_BOX} ${SYMBOL_BOX}"${dims} aria-hidden="true">` +
    ops.map(svgPath).join('') +
    `</svg>`
  )
}

/** The part of a 2D canvas the drawing uses (so a test can stand in for one). */
export interface SymbolCanvas {
  save(): void
  restore(): void
  translate(x: number, y: number): void
  scale(x: number, y: number): void
  fill(path: Path2D): void
  stroke(path: Path2D): void
  fillStyle: string | CanvasGradient | CanvasPattern
  strokeStyle: string | CanvasGradient | CanvasPattern
  lineWidth: number
  lineCap: CanvasLineCap
  lineJoin: CanvasLineJoin
}

/**
 * Draw a built-in symbol with its box's top-left corner at the origin, at
 * `scale` canvas pixels to the unit. False (and nothing drawn) for any other
 * key. Uses paths only: `Path2D` from SVG path text is in every browser the
 * app supports (iOS 15.0 included), unlike `roundRect`.
 */
export function drawSymbol(ctx: SymbolCanvas, key: string, scale: number): boolean {
  const ops = symbolOps(key)
  if (!ops) return false
  for (const op of ops) {
    ctx.save()
    ctx.scale(scale, scale)
    ctx.translate(op.tx, op.ty)
    ctx.scale(op.scale, op.scale)
    const path = new Path2D(op.d)
    if (op.fill) {
      ctx.fillStyle = op.fill
      ctx.fill(path)
    } else {
      ctx.strokeStyle = op.stroke!
      ctx.lineWidth = op.width!
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'
      ctx.stroke(path)
    }
    ctx.restore()
  }
  return true
}

/** A built-in symbol on a canvas of its own, `scale` pixels to the unit. Null for any other key. */
export function symbolCanvas(key: string, scale: number): HTMLCanvasElement | null {
  if (!symbolOps(key)) return null
  const side = Math.round(SYMBOL_BOX * scale)
  const canvas = document.createElement('canvas')
  canvas.width = side
  canvas.height = side
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  drawSymbol(ctx, key, side / SYMBOL_BOX)
  return canvas
}

/** Pixels to the unit for map images: sharp on a 3× phone screen. */
export const MAP_SYMBOL_SCALE = 3

/**
 * A built-in symbol as pixels for MapLibre's `addImage` (pass the same `scale`
 * as its `pixelRatio`, so the symbol is 40 CSS pixels a side on the map, the
 * badge itself about 32). Null for a key that isn't a built-in symbol, or
 * where there is no canvas.
 */
export function renderSymbolImage(key: string, scale = MAP_SYMBOL_SCALE): ImageData | null {
  const canvas = symbolCanvas(key, scale)
  return canvas?.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height) ?? null
}
