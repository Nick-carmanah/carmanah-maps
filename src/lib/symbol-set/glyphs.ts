/**
 * The picture inside each field symbol's badge: bold one-colour shapes, as
 * SVG path data. Two kinds:
 *
 * - `own(...)`: drawn for this app, in a 24 × 24 box. Ours to change.
 * - `from(...)`: an outline adapted from Maki or Temaki (both CC0 1.0, see
 *   adapted.ts), named by `source`.
 *
 * A picture is a list of parts painted in order. A plain string is a shape
 * filled with the badge's ink colour (white on most badges, black on the
 * yellow and white ones). `{ stroke }` draws the path as a round-ended line
 * of that width instead. `{ cut: true }` paints with the badge's own colour,
 * to cut a gap or a hole in what is under it.
 *
 * Keep them bold: nothing thinner than about 2 units of the 24, and no
 * detail a thumb-sized picture can't show. docs/symbols.md has the list and
 * how to add one.
 */
import { ADAPTED } from './adapted'

export type GlyphPart = string | { d: string; stroke?: number; cut?: boolean }

export interface Glyph {
  /** Side of the square the parts are drawn in. */
  box: number
  parts: GlyphPart[]
  /** Size inside the badge, as a share of the badge's picture area (default 1). */
  fit?: number
  /** Nudge from the badge's picture centre, in badge units (40 to the box). */
  dx?: number
  dy?: number
  /** 'own', or the outline it was adapted from, e.g. 'maki:bridge'. */
  source: string
}

type Place = Pick<Glyph, 'fit' | 'dx' | 'dy'>

const own = (parts: GlyphPart[], place: Place = {}): Glyph => ({ box: 24, parts, source: 'own', ...place })

function from(source: string, place: Place = {}, extra: GlyphPart[] = []): Glyph {
  const outline = ADAPTED[source]
  if (!outline) throw new Error(`No adapted outline "${source}"`)
  return { box: outline.box, parts: [outline.d, ...extra], source, ...place }
}

/** A filled circle as path data. */
const dot = (cx: number, cy: number, r: number) =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0z`

/** One wavy line, left to right, `bumps` half-waves of 4.5 units each. */
const wave = (x: number, y: number, bumps = 4, height = 2.4) =>
  `M${x} ${y}q2.25 ${-height} 4.5 0` + 't4.5 0'.repeat(bumps - 1)

/** A simple solid flame, about 12 wide and 17 tall, its base centred on (x, y). */
const flame = (x: number, y: number, s = 1) => {
  const p = (dx: number, dy: number) => `${+(x + dx * s).toFixed(2)} ${+(y + dy * s).toFixed(2)}`
  return (
    `M${p(0, 0)}C${p(-4, 0)} ${p(-6, -3)} ${p(-6, -6.5)}C${p(-6, -9)} ${p(-4.6, -10.6)} ${p(-3.4, -12.2)}` +
    `C${p(-3, -10.6)} ${p(-2.4, -9.8)} ${p(-1.4, -9.4)}C${p(-1.6, -12.6)} ${p(-0.4, -15)} ${p(1.6, -17)}` +
    `C${p(1.8, -13.4)} ${p(6, -11.4)} ${p(6, -6.5)}C${p(6, -3)} ${p(4, 0)} ${p(0, 0)}z`
  )
}

/** A falling drop, point up, about 4 wide and 5.6 tall, its point at (x, y). */
const raindrop = (x: number, y: number) =>
  `M${x} ${y}c1.3 1.7 2 2.7 2 3.6a2 2 0 0 1-4 0c0-.9.7-1.9 2-3.6z`

const U_TURN: GlyphPart[] = [
  { d: 'M7 20.5V10.5a4.5 4.5 0 0 1 9 0V14', stroke: 3 },
  'M10.9 13.5h10.2L16 20.8z',
]

const BARS = 'M2.5 15.5h4v5h-4zM7.8 11.5h4v9h-4zM13.1 7.5h4v13h-4zM18.4 3.5h4v17h-4z'

/** A diagonal "no" line: a gap cut first, so it reads over what it crosses. */
const slash = (x1: number, y1: number, x2: number, y2: number): GlyphPart[] => [
  { d: `M${x1} ${y1}L${x2} ${y2}`, stroke: 6, cut: true },
  { d: `M${x1} ${y1}L${x2} ${y2}`, stroke: 2.8 },
]

export const GLYPHS = {
  // ---- Fire ----
  hotspot: from('maki:fire-station', { fit: 1.02 }),
  'spot-fire': own([flame(14.5, 21.5, 0.92), dot(4.2, 6.4, 2.1), dot(7.6, 12, 1.6), dot(4, 17, 1.2)]),
  'fire-origin': own([{ d: dot(12, 12, 10), stroke: 2.2 }, flame(12, 18.4, 0.7)], { fit: 1.12 }),
  smoke: own([
    dot(9, 9.6, 4.4),
    dot(14.8, 8, 5.2),
    dot(18, 12.6, 3.6),
    dot(11.6, 12.8, 4),
    dot(7.6, 18.6, 2.3),
    dot(4.6, 21.8, 1.3),
  ]),
  'ash-pit': own([
    { d: 'M1.8 13.5h4.4c1 4.8 2.9 7 5.8 7s4.8-2.2 5.8-7h4.4', stroke: 2.6 },
    { d: 'M8 9.5c-1.4-1.6 1.4-2.8 0-4.6M12 10.5c-1.4-1.8 1.4-3.4 0-5.4M16 9.5c-1.4-1.6 1.4-2.8 0-4.6', stroke: 2 },
  ]),

  // ---- Hazards ----
  hazard: own([{ d: 'M12 4.2v9.6', stroke: 4 }, dot(12, 19.6, 2.3)], { fit: 1.06 }),
  'wasp-nest': own([
    // wings, body with two stripes, head, sting
    'M11.2 11.6C8.4 6.2 3.4 5.4 2 8.4c-1.2 2.8 3.4 5.2 9.2 3.2zM12.8 11.6c2.8-5.4 7.8-6.2 9.2-3.2 1.2 2.8-3.4 5.2-9.2 3.2z',
    'M12 9.4c2.9 0 4.6 2.6 4.6 6.2 0 3.4-2.2 5.6-4.6 7.4-2.4-1.8-4.6-4-4.6-7.4 0-3.6 1.7-6.2 4.6-6.2z',
    { d: 'M7.2 13.6h9.6M7.4 17.4h9.2', stroke: 1.6, cut: true },
    dot(12, 6.2, 2.7),
  ]),
  'danger-tree': from('temaki:tree_leafless', { fit: 1.08 }),
  'power-line': from('temaki:utility_pole', { fit: 1.08 }),
  'downed-line': own([
    // a pole knocked over, the ground, and a bolt
    { d: 'M3.5 19.5L11 4.5M5.6 7.6l8.4 4.2', stroke: 2.8 },
    { d: 'M2 21.5h20', stroke: 2 },
    'M17 2.5h5l-2.6 5.6h3.1l-7.3 10.4 2-7.4h-3z',
  ]),
  'propane-tank': from('temaki:propane_tank', { fit: 1.05 }),
  hazmat: from('maki:danger', { fit: 1.05, dy: 0.3 }),
  'steep-ground': from('temaki:cliff_falling_rocks', { fit: 1.05 }),
  washout: own([
    // a road with a bite out of its edge, and what fell
    'M1.5 5.5h21v8h-21z',
    { d: 'M6.5 14.5l2.6-4.4 2.4 1.6 2.2-3.2 4.3 6z', cut: true },
    dot(9.4, 17.6, 1.9),
    dot(14.2, 19.4, 2.1),
    dot(11, 21.8, 1.3),
  ]),
  bear: from('maki:veterinary', { fit: 0.98 }),
  'aerial-hazard': own([
    // two masts, the wires between them, a marker ball
    { d: 'M3.5 21.5V4.5M20.5 21.5V4.5', stroke: 2.8 },
    { d: 'M3.5 6.5c4.5 5.4 12.5 5.4 17 0M3.5 12.5c4.5 5.4 12.5 5.4 17 0', stroke: 2 },
    dot(12, 10.6, 2.5),
  ]),

  // ---- Access ----
  bridge: from('maki:bridge', { fit: 1.02 }),
  culvert: own([
    // the road bank, the pipe through it, water below
    'M2 17.5L6.5 6.5h11L22 17.5z',
    { d: dot(12, 12.6, 3.3), cut: true },
    { d: wave(3, 21.6, 4, 2.2), stroke: 2 },
  ]),
  gate: own([
    { d: 'M3.5 5v16M20.5 5v16', stroke: 2.9 },
    { d: 'M3.5 8.5h17M3.5 13h17M3.5 17.5h17M3.5 17.5L20.5 8.5', stroke: 2 },
  ]),
  'locked-gate': from('temaki:lock', { fit: 0.92 }),
  'road-closed': from('maki:roadblock', { fit: 1.02 }),
  checkpoint: from('maki:lift-gate', { fit: 1.02 }),
  turnaround: own(U_TURN),
  'no-turnaround': own([...U_TURN, ...slash(3.5, 3.5, 20.5, 21.5)]),
  parking: from('maki:parking', { fit: 1.05 }),
  'stream-crossing': own([
    // a road running away from you, and water across it
    'M9 2h6l4.5 20h-15z',
    { d: wave(1.5, 10, 5, 2.6), stroke: 5.4, cut: true },
    { d: wave(1.5, 10, 5, 2.6), stroke: 2.3 },
    { d: wave(1.5, 16.5, 5, 2.6), stroke: 5.4, cut: true },
    { d: wave(1.5, 16.5, 5, 2.6), stroke: 2.3 },
  ]),
  'boat-launch': from('maki:slipway', { fit: 1.05 }),

  // ---- Water ----
  water: own([
    { d: wave(3, 7.4), stroke: 2.8 },
    { d: wave(3, 13), stroke: 2.8 },
    { d: wave(3, 18.6), stroke: 2.8 },
  ]),
  pump: from('temaki:powered_pump', { fit: 1.08 }),
  'water-tank': from('temaki:storage_tank', { fit: 1.02 }),
  hydrant: from('temaki:fire_hydrant', { fit: 1.1 }),
  sprinkler: own([
    { d: 'M12 22v-8.5M8.6 13.5h6.8', stroke: 2.8 },
    { d: 'M10.4 10C8.6 6.6 5.6 5.6 2.4 7.6M13.6 10c1.8-3.4 4.8-4.4 8-2.4M12 9.6V3', stroke: 2 },
  ]),
  'hose-lay': own([
    { d: 'M3.5 19.5c0-6.5 8-3 8.5-7.5s8.5-1 8.5-7.5', stroke: 3 },
    dot(3.5, 19.5, 2.6),
    'M17.6 2.2h5.8l-1.2 4h-3.4z',
  ]),
  'dip-site': own([
    // a helicopter bucket on its line, over water
    { d: 'M12 1.5v4.6M12 6.1L7 10.6M12 6.1l5 4.5', stroke: 1.8 },
    'M5.6 10.2h12.8l-2 7.2H7.6z',
    { d: wave(3, 22, 4, 2.2), stroke: 2.2 },
  ]),

  // ---- Operations ----
  camp: from('maki:campsite', { fit: 1.02 }),
  staging: own([
    {
      d: 'M16.9 7.6c-.6-2-2.4-3.2-4.9-3.2-2.9 0-4.8 1.4-4.8 3.7 0 2.2 1.6 3.1 4.8 3.8 3.2.7 4.9 1.7 4.9 4 0 2.3-2 3.7-4.9 3.7-2.7 0-4.6-1.1-5.1-3.3',
      stroke: 3.2,
    },
  ]),
  'drop-point': own([
    { d: 'M12 2.5v9', stroke: 3.2 },
    'M6 9.8h12L12 16.6z',
    { d: 'M3.5 15.5v5.5h17v-5.5', stroke: 2.8 },
  ]),
  helispot: from('maki:heliport', { fit: 1.08 }),
  'safety-zone': own([
    {
      d: 'M10.2 8.4c-.4-1.4-1.6-2.2-3.3-2.2-1.9 0-3.2 1-3.2 2.5 0 1.5 1 2.2 3.2 2.7 2.3.5 3.5 1.2 3.5 2.9 0 1.6-1.4 2.7-3.5 2.7-1.9 0-3.2-.8-3.6-2.4',
      stroke: 2.4,
    },
    { d: 'M13.6 6.4h7L13.6 17h7', stroke: 2.4 },
  ], { fit: 1.06 }),
  lookout: from('temaki:binoculars', { fit: 1.02 }),
  'command-post': own([{ d: 'M6 3v18.5', stroke: 2.8 }, 'M7.6 3.6h13.2l-3.4 4.6 3.4 4.6H7.6z']),
  'fuel-cache': from('maki:fuel', { fit: 1.02 }),
  'equipment-cache': from('temaki:toolbox', { fit: 0.98 }),
  'heavy-equipment': from('temaki:bulldozer', { fit: 1.1 }),
  'water-tender': own([
    // a tank truck, cab to the right, a drop on the tank
    'M4.5 5.5h8a3 3 0 0 1 3 3v8h-14v-8a3 3 0 0 1 3-3z',
    'M16.6 8.5h3.3l2.6 3.8v4.2h-5.9z',
    { d: 'M18 10h1.2l1.5 2.2H18z', cut: true },
    { d: dot(6, 18.2, 3.5), cut: true },
    { d: dot(18.2, 18.2, 3.5), cut: true },
    dot(6, 18.2, 2.5),
    dot(18.2, 18.2, 2.5),
    { d: 'M8.5 7.2c1.4 1.8 2.1 2.9 2.1 3.9a2.1 2.1 0 0 1-4.2 0c0-1 .7-2.1 2.1-3.9z', cut: true },
  ]),
  crew: own([
    // three people, the middle one in front
    dot(5, 9, 2.5),
    dot(19, 9, 2.5),
    'M1 20c0-3.6 1.6-6 4-6 1 0 1.8.3 2.5.9C6 16.2 5.4 18 5.3 20zM23 20c0-3.6-1.6-6-4-6-1 0-1.8.3-2.5.9 1.5 1.3 2.1 3.1 2.2 5.1z',
    dot(12, 7.2, 3.3),
    'M6.4 21c0-4.6 2.3-7.6 5.6-7.6s5.6 3 5.6 7.6z',
  ]),

  // ---- Communications and weather ----
  'radio-tower': from('maki:communications-tower', { fit: 1.08 }),
  'cell-signal': own([BARS]),
  'no-signal': own([BARS, ...slash(3, 3.5, 21.5, 21)]),
  'weather-station': from('temaki:windsock', { fit: 1.02 }),
  'rain-gauge': own([
    // rain, and the gauge it falls into: a wide rim, a tube, the water in it with two marks
    raindrop(6, 0.6),
    raindrop(12, 0.6),
    raindrop(18, 0.6),
    { d: 'M4.9 9.8h14.2', stroke: 2.4 },
    { d: 'M8 9.8v10.4a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V9.8', stroke: 2.4 },
    'M8 14.6h8v5.6a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2z',
    { d: 'M17.2 16.9h-4M17.2 19.9h-4', stroke: 1.4, cut: true },
  ]),
  'weather-unit': own([
    // a tripod, a mast, and the wind cups turning on top
    { d: 'M12 12L5.4 22M12 12l6.6 10M12 12v10', stroke: 2.3 },
    { d: 'M12 12V4.4M5.6 4.4h12.8', stroke: 2.1 },
    dot(5.2, 4.4, 2.7),
    dot(18.8, 4.4, 2.7),
  ], { fit: 1.06 }),

  // ---- Medical ----
  medical: own(['M8.8 3h6.4v5.8H21v6.4h-5.8V21H8.8v-5.8H3V8.8h5.8z']),
  hospital: own([{ d: 'M5.8 4v16M18.2 4v16M5.8 12h12.4', stroke: 3.8 }]),
  medevac: from('maki:heliport', { fit: 1.06 }),

  // ---- Values ----
  structure: from('maki:home', { fit: 0.98 }),
  cabin: from('temaki:cabin', { fit: 1.02 }),
  beehive: own([
    // a straw hive: four bands and a door
    { d: 'M9.6 5h4.8M6.8 9.8h10.4M5.2 14.6h13.6M5.2 19.4h13.6', stroke: 3.7 },
    { d: dot(12, 19.9, 1.7), cut: true },
  ]),
  livestock: from('maki:slaughterhouse', { fit: 1.08 }),
  'power-site': from('temaki:power', { fit: 1.02 }),
  'cultural-site': own([
    { d: 'M9.5 13a2.5 2.5 0 0 1 5 0a5 5 0 0 1-10 0a7.5 7.5 0 0 1 15 0', stroke: 2.7 },
  ]),
  'log-deck': own([
    dot(12, 7.4, 4.9),
    dot(6.6, 16.6, 4.9),
    dot(17.4, 16.6, 4.9),
    { d: dot(12, 7.4, 1.7), cut: true },
    { d: dot(6.6, 16.6, 1.7), cut: true },
    { d: dot(17.4, 16.6, 1.7), cut: true },
  ]),

  // ---- Other ----
  'photo-point': from('maki:attraction', { fit: 1.02 }),
  // A leafy tree, standing, with a check mark: unlike the danger tree's bare
  // one, and on another badge (a circle, not the yellow diamond).
  'safe-tree': own([
    dot(10.5, 8.6, 6.4),
    'M9 13.5h3v8.5H9z',
    { d: 'M13.2 16.6l2.7 2.9 5.6-6.6', stroke: 6, cut: true },
    { d: 'M13.2 16.6l2.7 2.9 5.6-6.6', stroke: 2.6 },
  ]),
  note: own([
    'M5.5 2.5h9L19.5 8v13.5h-14z',
    { d: 'M14 2.5V8h5.5', stroke: 1.4, cut: true },
    { d: 'M8.6 12h7.8M8.6 15.4h7.8M8.6 18.6h5', stroke: 1.7, cut: true },
  ]),
  'sample-plot': own([
    { d: dot(12, 12, 6.6), stroke: 2.4 },
    { d: 'M12 1.5v6M12 16.5v6M1.5 12h6M16.5 12h6', stroke: 2.4 },
    dot(12, 12, 2),
  ]),
  question: own([
    { d: 'M7.6 8.2a4.4 4.4 0 1 1 6.9 3.6c-1.5 1-2.5 1.8-2.5 3.7', stroke: 3.4 },
    dot(12, 20.3, 2.1),
  ]),
} satisfies Record<string, Glyph>

export type FieldSymbolKey = keyof typeof GLYPHS
