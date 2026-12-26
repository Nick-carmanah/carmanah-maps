// @vitest-environment jsdom
/**
 * How the field symbols are drawn (src/lib/symbol-set/draw.ts). The lists,
 * the pin sheet and the picker draw a symbol as SVG; the map, the printed map
 * and the PNG in a KMZ draw it on a canvas. Both must be the same picture, so
 * both are held here to the one list of paths, and every drawing is checked
 * for being well formed, inside its box and readable.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FIELD_SYMBOLS, SYMBOL_GROUPS, fieldSymbol, symbolGroup } from '../src/lib/symbol-set'

/** The group a symbol belongs to. */
const groupOf = (key: string) => symbolGroup(fieldSymbol(key)!.group)
import {
  MAP_SYMBOL_SCALE,
  SYMBOL_BOX,
  drawSymbol,
  renderSymbolImage,
  symbolCanvas,
  symbolOps,
  symbolSvg,
  type SymbolCanvas,
} from '../src/lib/symbol-set/draw'
import { pathEndPoints } from './helpers/svg-path'

const keys = FIELD_SYMBOLS.map((s) => s.key as string)

/** jsdom has no Path2D; this one remembers the path text it was made from. */
class FakePath2D {
  constructor(readonly d: string) {}
}

type Call =
  | { op: 'fill'; d: string; style: string; transform: number[] }
  | { op: 'stroke'; d: string; style: string; width: number; cap: string; join: string; transform: number[] }

/** A canvas that writes down what was drawn on it, with the scale and shift in force. */
function recorder() {
  const calls: Call[] = []
  // x' = a·x + e, y' = a·y + f (the drawing only ever scales evenly and shifts).
  let m = { a: 1, e: 0, f: 0 }
  const stack: (typeof m)[] = []
  const ctx: SymbolCanvas = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    save: () => void stack.push({ ...m }),
    restore: () => void (m = stack.pop()!),
    translate: (x, y) => void (m = { a: m.a, e: m.e + m.a * x, f: m.f + m.a * y }),
    scale: (x, y) => {
      expect(x).toBe(y)
      m = { a: m.a * x, e: m.e, f: m.f }
    },
    fill(path) {
      calls.push({ op: 'fill', d: (path as unknown as FakePath2D).d, style: String(this.fillStyle), transform: [m.a, m.e, m.f] })
    },
    stroke(path) {
      calls.push({
        op: 'stroke',
        d: (path as unknown as FakePath2D).d,
        style: String(this.strokeStyle),
        width: this.lineWidth,
        cap: this.lineCap,
        join: this.lineJoin,
        transform: [m.a, m.e, m.f],
      })
    },
  }
  return { ctx, calls, depth: () => stack.length }
}

beforeEach(() => vi.stubGlobal('Path2D', FakePath2D))
afterEach(() => vi.unstubAllGlobals())

/** Relative luminance and contrast ratio, as WCAG defines them. */
function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('the drawing of each field symbol', () => {
  it('is an edge, a white ring, a badge and then a picture', () => {
    for (const key of keys) {
      const ops = symbolOps(key)!
      expect(ops.length, key).toBeGreaterThan(3)
      const [edge, ring, badge, ...picture] = ops
      const group = groupOf(key)
      const fill = fieldSymbol(key)!.fill ?? group.fill
      // A white ring with a dark hairline outside it; a white badge has a
      // dark ring (its ink) with a white hairline, or a white map would
      // leave it nothing but the hairline.
      const pale = fill === '#ffffff'
      expect(edge, key).toMatchObject({ stroke: pale ? '#ffffff' : '#111111', scale: 1, tx: 0, ty: 0 })
      expect(ring, key).toMatchObject({ stroke: pale ? group.ink : '#ffffff', scale: 1, tx: 0, ty: 0 })
      // Whatever the ground, one of the two lines stands out from it and the
      // other from the badge.
      expect(contrast(String(ring.stroke), fill), key).toBeGreaterThanOrEqual(pale ? 4 : 1)
      expect(contrast(String(edge.stroke), String(ring.stroke)), key).toBeGreaterThanOrEqual(4)
      // The edge shows outside the ring.
      expect(edge.width!, key).toBeGreaterThan(ring.width!)
      expect(badge, key).toMatchObject({ fill, scale: 1, tx: 0, ty: 0 })
      expect(new Set([edge.d, ring.d, badge.d]).size, key).toBe(1)
      // The picture is drawn in the group's ink, or cut out in the badge's colour.
      for (const op of picture) expect([group.ink, fill], key).toContain(op.fill ?? op.stroke)
      expect(picture.some((op) => (op.fill ?? op.stroke) === group.ink), key).toBe(true)
    }
  })

  it('is painted in plain six-digit colours, and each path is filled or stroked, never both', () => {
    for (const key of keys) {
      for (const op of symbolOps(key)!) {
        expect(Boolean(op.fill) !== Boolean(op.stroke), key).toBe(true)
        expect(op.fill ?? op.stroke, key).toMatch(/^#[0-9a-f]{6}$/)
        if (op.stroke) expect(op.width, key).toBeGreaterThan(0)
        expect(op.scale, key).toBeGreaterThan(0)
        expect([op.scale, op.tx, op.ty].every(Number.isFinite), key).toBe(true)
      }
    }
  })

  it('has well-formed path data that stays inside the 40 × 40 box, edge and all', () => {
    for (const key of keys) {
      const [edge, , , ...picture] = symbolOps(key)!
      const reach = edge.width! / 2
      for (const [x, y] of pathEndPoints(edge.d)) {
        for (const v of [x, y]) {
          expect(v - reach, `${key} badge`).toBeGreaterThanOrEqual(0)
          expect(v + reach, `${key} badge`).toBeLessThanOrEqual(SYMBOL_BOX)
        }
      }
      for (const op of picture) {
        const points = pathEndPoints(op.d)
        expect(points.length, key).toBeGreaterThan(0)
        const half = ((op.width ?? 0) * op.scale) / 2
        for (const [px, py] of points) {
          // Inside the widest badge's reach (the diamond's corners, 3 to 37):
          // the picture never spills onto the map.
          for (const v of [px * op.scale + op.tx, py * op.scale + op.ty]) {
            expect(v - half, `${key} picture`).toBeGreaterThanOrEqual(3)
            expect(v + half, `${key} picture`).toBeLessThanOrEqual(37)
          }
        }
      }
    }
  })

  it('has a picture of its own: no two symbols are the same drawing', () => {
    const seen = new Map<string, string>()
    for (const key of keys) {
      const group = groupOf(key)
      // The picture and the badge shape, not the colour: a symbol must not be told apart by colour alone.
      const drawing = JSON.stringify([group.shape, symbolOps(key)!.slice(3).map((op) => [op.d, op.fill ? 'f' : op.width])])
      expect(seen.get(drawing), `${key} is drawn like ${seen.get(drawing)}`).toBeUndefined()
      seen.set(drawing, key)
    }
  })

  it('has ink that stands out from its badge', () => {
    for (const key of keys) {
      const group = groupOf(key)
      const fill = fieldSymbol(key)!.fill ?? group.fill
      expect(contrast(group.ink, fill), `${key}: ${group.ink} on ${fill}`).toBeGreaterThanOrEqual(4)
    }
  })

  it('keeps the first-aid cross white on green, never red on white', () => {
    const medical = SYMBOL_GROUPS.find((g) => g.id === 'medical')!
    expect([medical.fill, medical.ink]).toEqual(['#15803d', '#ffffff'])
    for (const s of FIELD_SYMBOLS.filter((x) => x.group === 'medical')) expect(s.fill, s.key).toBeUndefined()
  })
})

describe('the two ways a symbol is put on screen', () => {
  it('draw the same paths, in the same order, in the same colours: SVG', () => {
    for (const key of keys) {
      const ops = symbolOps(key)!
      const doc = new DOMParser().parseFromString(symbolSvg(key), 'image/svg+xml')
      expect(doc.querySelector('parsererror'), key).toBeNull()
      const svg = doc.documentElement
      expect([svg.localName, svg.getAttribute('viewBox')], key).toEqual(['svg', `0 0 ${SYMBOL_BOX} ${SYMBOL_BOX}`])
      const paths = [...svg.children]
      expect(paths.map((p) => p.localName), key).toEqual(ops.map(() => 'path'))
      paths.forEach((p, i) => {
        const op = ops[i]
        expect(p.getAttribute('d'), key).toBe(op.d)
        if (op.fill) {
          expect([p.getAttribute('fill'), p.getAttribute('stroke')], key).toEqual([op.fill, null])
        } else {
          expect(
            ['fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin'].map((a) => p.getAttribute(a)),
            key,
          ).toEqual(['none', op.stroke, String(op.width), 'round', 'round'])
        }
        const placed = op.scale === 1 && op.tx === 0 && op.ty === 0
        expect(p.getAttribute('transform'), key).toBe(placed ? null : `translate(${op.tx} ${op.ty}) scale(${op.scale})`)
        // Nothing but a painted path: no script, link, text or event handler.
        for (const a of p.getAttributeNames()) {
          expect(['d', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'transform'], key).toContain(a)
        }
      })
    }
  })

  it('draw the same paths, in the same order, in the same colours: canvas', () => {
    for (const scale of [1, 1.6, MAP_SYMBOL_SCALE]) {
      for (const key of keys) {
        const ops = symbolOps(key)!
        const { ctx, calls, depth } = recorder()
        expect(drawSymbol(ctx, key, scale), key).toBe(true)
        expect(depth(), key).toBe(0)
        expect(calls, key).toHaveLength(ops.length)
        calls.forEach((call, i) => {
          const op = ops[i]
          expect(call.d, key).toBe(op.d)
          expect(call.op, key).toBe(op.fill ? 'fill' : 'stroke')
          expect(call.style, key).toBe(op.fill ?? op.stroke)
          if (call.op === 'stroke') expect([call.width, call.cap, call.join], key).toEqual([op.width, 'round', 'round'])
          // Where the SVG's translate(tx ty) scale(s) puts a point, times the canvas scale.
          const want = [scale * op.scale, scale * op.tx, scale * op.ty]
          call.transform.forEach((v, k) => expect(v, `${key} transform ${k}`).toBeCloseTo(want[k], 9))
        })
      }
    }
  })

  it('give a size when asked and leave it to the page when not', () => {
    expect(symbolSvg('hotspot')).not.toMatch(/ width=/)
    expect(symbolSvg('hotspot', 28)).toContain(' width="28" height="28"')
    expect(symbolSvg('hotspot')).toContain('aria-hidden="true"')
  })

  it('draw nothing for a key that is not a field symbol', () => {
    for (const key of ['', 'drone-launch', 'nwcg-repeater', 'icon-12ab', 'constructor', '__proto__', 'toString']) {
      expect(symbolOps(key), key).toBeNull()
      expect(symbolSvg(key), key).toBe('')
      const { ctx, calls } = recorder()
      expect(drawSymbol(ctx, key, 1), key).toBe(false)
      expect(calls, key).toEqual([])
      expect(symbolCanvas(key, 1), key).toBeNull()
      expect(renderSymbolImage(key), key).toBeNull()
    }
  })
})

describe('a symbol on a canvas of its own', () => {
  afterEach(() => vi.restoreAllMocks())

  it('is a square the size asked for, with the drawing scaled to fill it', () => {
    const { ctx, calls } = recorder()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
    // The PNG a KMZ carries is 64 px a side.
    const png = symbolCanvas('wasp-nest', 64 / SYMBOL_BOX)!
    expect([png.width, png.height]).toEqual([64, 64])
    expect(calls[0].transform[0]).toBeCloseTo(1.6, 9)
    // The map's image: 40 CSS px a side at three device pixels each.
    const map = symbolCanvas('wasp-nest', MAP_SYMBOL_SCALE)!
    expect([map.width, map.height]).toEqual([120, 120])
  })

  it('is nothing, not an error, where there is no canvas to draw on', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)
    expect(symbolCanvas('wasp-nest', 1)).toBeNull()
    expect(renderSymbolImage('wasp-nest')).toBeNull()
  })
})
