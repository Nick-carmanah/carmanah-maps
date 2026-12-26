/**
 * The two looks: Dark (today's, the default) and Sunlight (black on white with
 * thick lines, for direct sun). src/theme.css holds every colour as a
 * variable, src/sunlight.css what only Sunlight draws, src/lib/theme.ts the
 * setting and src/lib/theme-boot.ts the script that picks the look before the
 * first paint.
 *
 * Checked here, from the files themselves:
 *   - the contrast of what is read against what it sits on, in both looks;
 *   - that no stylesheet brings a colour of its own;
 *   - that the setting, and the script in the page, agree on the look.
 *
 * Contrast is WCAG 2's ratio. Sunlight's targets: text 7:1, outlines, icons
 * and control edges 3:1. Dark is today's look and is not changed by the
 * theme, so it is held to what it gives today (DARK_TODAY below), not to
 * Sunlight's targets.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { themeBootScript } from '../build/theme-boot'
import { memoryStorage } from './helpers/mock-capacitor'

const ROOT = join(import.meta.dirname, '..')
const SRC = join(ROOT, 'src')
const SUNLIGHT = ":root[data-theme='sunlight']"
const DARK_AND_FIXED_SCREENS = ':root, .scanner-overlay, .photo-viewer'

// ---------- Reading the stylesheets ----------

const sheets = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
  .filter((f) => f.endsWith('.css'))
  .map((f) => f.replace(/\\/g, '/'))
  .sort()
const read = (sheet: string) => readFileSync(join(SRC, sheet), 'utf8')
/** Comments blanked out, line numbers kept. */
const code = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '))

interface Rule {
  selector: string
  line: number
  decls: [property: string, value: string][]
}

/** Every rule of a stylesheet, those inside @media and @supports too. */
function rules(css: string): Rule[] {
  const out: Rule[] = []
  const text = code(css)
  const walk = (from: number, to: number) => {
    let i = from
    while (i < to) {
      const open = text.indexOf('{', i)
      if (open < 0 || open >= to) break
      let depth = 1
      let j = open + 1
      while (j < to && depth) {
        if (text[j] === '{') depth++
        else if (text[j] === '}') depth--
        j++
      }
      const head = text.slice(i, open).trim()
      if (/^@(media|supports)\b/.test(head)) walk(open + 1, j - 1)
      else if (!head.startsWith('@')) {
        out.push({
          selector: head.replace(/\s+/g, ' '),
          line: text.slice(0, open).split('\n').length,
          decls: text
            .slice(open + 1, j - 1)
            .split(';')
            .map((d) => d.trim())
            .filter(Boolean)
            .map((d): [string, string] => {
              const colon = d.indexOf(':')
              return [d.slice(0, colon).trim(), d.slice(colon + 1).trim().replace(/\s+/g, ' ')]
            }),
        })
      }
      i = j
    }
  }
  walk(0, text.length)
  return out
}

/** A selector list split at its top-level commas. */
function selectors(list: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < list.length; i++) {
    if (list[i] === '(' || list[i] === '[') depth++
    else if (list[i] === ')' || list[i] === ']') depth--
    else if (list[i] === ',' && depth === 0) {
      out.push(list.slice(start, i).trim())
      start = i + 1
    }
  }
  return [...out, list.slice(start).trim()]
}

const themeRules = rules(read('theme.css'))
const variables = (selector: string): Record<string, string> =>
  Object.fromEntries(
    themeRules.filter((r) => r.selector === selector).flatMap((r) => r.decls.filter(([p]) => p.startsWith('--'))),
  )
const FIXED = variables(':root')
const DARK = variables(DARK_AND_FIXED_SCREENS)
const SUN = variables(SUNLIGHT)
type LookName = 'dark' | 'sunlight'
const PALETTE: Record<LookName, Record<string, string>> = { dark: { ...FIXED, ...DARK }, sunlight: { ...FIXED, ...SUN } }

// ---------- Colour ----------

type Rgba = [r: number, g: number, b: number, a: number]
const BLACK: Rgba = [0, 0, 0, 1]
const WHITE: Rgba = [255, 255, 255, 1]

function parseColour(value: string): Rgba | null {
  const v = value.trim()
  let m = /^#([0-9a-f]{3})$/i.exec(v)
  if (m) return [...[...m[1]].map((h) => parseInt(h + h, 16)), 1] as Rgba
  m = /^#([0-9a-f]{6})$/i.exec(v)
  if (m) return [0, 2, 4].map((k) => parseInt(m![1].slice(k, k + 2), 16)).concat(1) as Rgba
  m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/.exec(v)
  if (m) return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
  return null
}

/** A see-through colour over what is under it. */
const over = (top: Rgba, under: Rgba): Rgba =>
  top[3] >= 1 ? top : [0, 1, 2].map((k) => top[k] * top[3] + under[k] * (1 - top[3])).concat(1) as Rgba

function luminance([r, g, b]: Rgba): number {
  const linear = (u: number) => (u / 255 <= 0.04045 ? u / 255 / 12.92 : ((u / 255 + 0.055) / 1.055) ** 2.4)
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
}

function contrast(a: Rgba, b: Rgba): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

// ---------- What sits on what ----------

/** Sheets, lists, fields and buttons at rest: what text is read on. */
const SURFACES = [
  '--bg',
  '--bg-page',
  '--bg-sheet',
  '--bg-sheet-blur',
  '--bg-float',
  '--bg-menu',
  '--bg-row',
  '--bg-note',
  '--bg-control',
  '--bg-control-strong',
  '--bg-band',
  '--bg-open',
  '--bg-qr-screen',
]
/** The same while a finger is on them. */
const PRESSED = ['--bg-press', '--bg-press-row', '--bg-press-menu', '--bg-press-list']
/** Where a field's hint and a switched-off button's label are drawn. */
const FIELDS = ['--bg', '--bg-page', '--bg-sheet', '--bg-menu', '--bg-row', '--bg-note', '--bg-control', '--bg-control-strong']
/** These float over the map or the camera: what shows through them is anything. */
const OVER_MAP = new Set([
  '--bg-sheet',
  '--bg-sheet-blur',
  '--bg-float',
  '--nav-bg',
  '--scale-bg',
  '--credits-bg',
  '--toast-bg',
  '--toast-error-bg',
  '--chrome-bg',
  '--chrome-on-bg',
  '--chrome-alert-bg',
  '--chrome-press',
  '--chrome-press-btn',
])
const MAPS: [name: string, colour: Rgba][] = [
  ['dark satellite', BLACK],
  ['a white GeoPDF', WHITE],
  ['streets', [242, 239, 233, 1]],
  ['forest', [63, 91, 46, 1]],
]

interface Check {
  name: string
  /** text: read on the fill. line: an outline, icon or filled shape seen against the fill. */
  kind: 'text' | 'line'
  of: string[]
  on: string[]
  /** Sunlight's target; 7 for text and 3 for lines unless said. */
  min?: number
}

const CHECKS: Check[] = [
  {
    name: 'text on sheets, lists, fields and buttons',
    kind: 'text',
    of: [
      '--text',
      '--text-strong',
      '--text-soft',
      '--text-bright',
      '--text-muted',
      '--text-hint',
      '--text-dim',
      '--text-label',
      '--text-faint',
      '--text-seg',
      '--text-heading',
      '--text-link',
    ],
    on: SURFACES,
  },
  {
    name: 'coloured words (error, warning, good news, information)',
    kind: 'text',
    of: ['--danger-text', '--warn-text', '--warn-text-soft', '--result-text', '--ok-text', '--go-text', '--info-text', '--tel-note'],
    on: SURFACES,
  },
  // A press lasts a moment and the finger is on it: readable is enough.
  {
    name: 'text while pressed',
    kind: 'text',
    of: ['--text', '--text-strong', '--text-soft', '--text-muted', '--text-dim', '--text-seg', '--danger-text'],
    on: PRESSED,
    min: 4.5,
  },
  { name: 'field hints and switched-off labels', kind: 'text', of: ['--text-placeholder', '--text-placeholder-soft', '--text-disabled'], on: FIELDS },
  {
    name: 'text on a selected row or button',
    kind: 'text',
    of: ['--selected-text', '--text', '--text-strong', '--text-soft'],
    on: ['--selected-bg', '--selected-bg-soft', '--selected-tint'],
  },
  { name: 'the label of a button that is on', kind: 'text', of: ['--selected-text'], on: ['--selected-bg-strong'] },
  { name: 'text on a filled yellow mark', kind: 'text', of: ['--on-selected-fill', '--on-selected-fill-alt'], on: ['--selected-fill'] },
  {
    name: 'white on a filled button (main, delete, error)',
    kind: 'text',
    of: ['--on-accent'],
    on: ['--primary-bg', '--primary-bg-press', '--delete-bg', '--danger-bg', '--toast-error-bg', '--warning-btn-bg', '--chrome-alert-bg'],
  },
  { name: 'text on a warning or an error box', kind: 'text', of: ['--text', '--text-soft', '--warn-text', '--warn-text-soft'], on: ['--warn-bg', '--invalid-bg'] },
  { name: 'a phone number to tap', kind: 'text', of: ['--tel-text', '--tel-note'], on: ['--tel-bg', '--tel-bg-press'] },
  { name: 'the navigation readout', kind: 'text', of: ['--nav-text', '--nav-sub', '--nav-warn'], on: ['--nav-bg'] },
  { name: 'coordinate bar, map buttons and tool bar', kind: 'text', of: ['--chrome-text', '--chrome-state', '--chrome-readout', '--compass-n'], on: ['--chrome-bg'] },
  {
    name: 'the same while pressed',
    kind: 'text',
    of: ['--chrome-text', '--chrome-state', '--chrome-readout', '--compass-n'],
    on: ['--chrome-press', '--chrome-press-btn'],
    min: 4.5,
  },
  { name: 'a map button that is switched off', kind: 'text', of: ['--chrome-disabled'], on: ['--chrome-bg'] },
  { name: 'a map button that is on', kind: 'text', of: ['--chrome-on'], on: ['--chrome-on-bg'] },
  { name: 'messages', kind: 'text', of: ['--toast-text'], on: ['--toast-bg'] },
  { name: 'the scale bar and map credits', kind: 'text', of: ['--scale-text', '--credits-text'], on: ['--scale-bg', '--credits-bg'] },
  { name: 'the words under a QR code', kind: 'text', of: ['--qr-text'], on: ['--qr-paper'] },
  { name: 'a symbol in the picker', kind: 'text', of: ['--symbol-text'], on: ['--symbol-btn-bg'] },

  {
    name: 'outlines of buttons, fields, cards and sheets',
    kind: 'line',
    of: [
      '--line',
      '--line-card',
      '--line-sheet',
      '--line-sheet-strong',
      '--line-box',
      '--line-strong',
      '--line-field',
      '--line-bold',
      '--line-hover',
      '--line-dot',
      '--line-check',
    ],
    on: SURFACES,
  },
  { name: 'lines between rows', kind: 'line', of: ['--divider', '--divider-soft', '--divider-strong', '--divider-list'], on: [...SURFACES, ...PRESSED] },
  {
    name: 'selected and focus marks',
    kind: 'line',
    of: ['--selected-line', '--selected-fill-line', '--focus-line', '--focus-glow', '--pick-ring', '--accent-native'],
    on: SURFACES,
  },
  { name: 'the edge of a selected row or button', kind: 'line', of: ['--selected-line'], on: ['--selected-bg', '--selected-bg-soft', '--selected-bg-strong', '--selected-tint'] },
  {
    name: 'error, warning and phone-number outlines',
    kind: 'line',
    of: ['--danger-line', '--danger-line-bright', '--invalid-line', '--invalid-line-soft', '--invalid-line-warn', '--warn-line', '--tel-line', '--rec-dot'],
    on: SURFACES,
  },
  { name: 'the edge of a warning or an error box', kind: 'line', of: ['--warn-line', '--invalid-line', '--invalid-line-soft', '--invalid-line-warn'], on: ['--warn-bg', '--invalid-bg'] },
  // No outline of their own colour: the filled shape is the control.
  {
    name: 'filled buttons against the sheet',
    kind: 'line',
    of: ['--primary-bg', '--primary-line', '--primary-bg-press', '--delete-bg', '--danger-bg', '--warning-btn-bg', '--symbol-btn-bg'],
    on: SURFACES,
  },
  { name: 'progress bars: the track', kind: 'line', of: ['--bar-track-import', '--bar-track-gps', '--bar-track-pack'], on: SURFACES },
  { name: 'progress bars: how far', kind: 'line', of: ['--bar-fill-import'], on: ['--bar-track-import'] },
  { name: 'progress bars: how far (GPS)', kind: 'line', of: ['--bar-fill-gps'], on: ['--bar-track-gps'] },
  { name: 'progress bars: how far (offline map)', kind: 'line', of: ['--bar-fill-pack'], on: ['--bar-track-pack'] },
  { name: 'the navigation readout: edge and pointer', kind: 'line', of: ['--nav-line', '--nav-line-done', '--nav-pointer'], on: ['--nav-bg'] },
  {
    name: 'map buttons: icons, dividers and the compass',
    kind: 'line',
    of: ['--chrome-line', '--chrome-text', '--chrome-divider', '--compass-ring', '--compass-north', '--compass-south'],
    on: ['--chrome-bg'],
  },
  // Its edge takes the icon's colour (phone-ui.css). Sunlight's extra black frame is checked with "selected" below.
  { name: 'a map button that is on: icon and edge', kind: 'line', of: ['--chrome-on'], on: ['--chrome-on-bg'] },
  { name: 'messages: the edge', kind: 'line', of: ['--toast-line'], on: ['--toast-bg'] },
  { name: 'the scale bar: its line', kind: 'line', of: ['--scale-line'], on: ['--scale-bg'] },
  { name: 'the area box: its edge', kind: 'line', of: ['--area-box-edge'], on: ['--area-box'] },
]

/**
 * Shapes over the map: readable on any map means that, whatever is behind,
 * either the shape's fill or its edge stands out from it by 3:1.
 */
const ON_THE_MAP: { name: string; fill: string; edges: string[] }[] = [
  { name: 'coordinate bar and map buttons', fill: '--chrome-bg', edges: ['--chrome-line'] },
  // On: yellow, with an edge in the icon's colour. Showing or working: the plain button with its edge in the state colour.
  { name: 'a map button that is on', fill: '--chrome-on-bg', edges: ['--chrome-on'] },
  { name: 'a map button that is showing or working', fill: '--chrome-bg', edges: ['--chrome-state'] },
  // Sunlight draws a white line around the black edge (sunlight.css).
  { name: 'a map button that says no', fill: '--chrome-alert-bg', edges: ['--chrome-line', '--on-accent'] },
  { name: 'the navigation readout', fill: '--nav-bg', edges: ['--nav-line'] },
  { name: 'sheets and the import chip', fill: '--bg-float', edges: ['--line-sheet'] },
  { name: 'messages', fill: '--toast-bg', edges: ['--toast-line'] },
  { name: 'an error message', fill: '--toast-error-bg', edges: ['--toast-error-line'] },
  { name: 'the scale bar', fill: '--scale-bg', edges: ['--scale-line'] },
  { name: 'the crosshair', fill: '--crosshair-line', edges: ['--crosshair-edge'] },
  { name: 'the box around an area to send', fill: '--area-box', edges: ['--area-box-edge'] },
]

/**
 * Not held to a target, and why.
 */
const NOT_CHECKED: Record<string, string[]> = {
  'shadows and the dimming behind a sheet': ['--shadow-45', '--shadow-50', '--shadow-55', '--shadow-60', '--scrim', '--area-dim'],
  'line widths': ['--line-w', '--chrome-line-w'],
  // The camera scanner and the full-screen photo are the same dark screens in both looks.
  'the scanner and the photo viewer, kept as they are': [
    '--camera-bg',
    '--camera-text',
    '--camera-line',
    '--camera-label-bg',
    '--camera-dim',
    '--camera-panel-bg',
    '--camera-panel-line',
    '--camera-track',
    '--camera-ok',
    '--camera-warn',
    '--photo-backdrop',
  ],
  'paper behind a small picture of a map': ['--paper', '--paper-wait'],
  'the dot at the middle of the crosshair (the cross itself is checked)': ['--crosshair-dot'],
  'under the phone’s own clock: the phone writes on it, not the app': ['--status-bar-bg'],
  'the back of the pointer, under its own edge': ['--nav-pointer-line'],
}

/** A fill as it can come out: over the page, or over any map for what floats. */
function fills(look: LookName, token: string): Rgba[] {
  const colour = parseColour(PALETTE[look][token])
  if (!colour) throw new Error(`${token} is not a colour in ${look}: ${PALETTE[look][token]}`)
  if (colour[3] >= 1) return [colour]
  const under = OVER_MAP.has(token) ? MAPS.map(([, c]) => c) : ['--bg', '--bg-page'].map((t) => parseColour(PALETTE[look][t])!)
  return under.map((u) => over(colour, u))
}

/** The lowest contrast among a check's pairs, and which pair it is. */
function worst(look: LookName, check: Check): { ratio: number; pair: string } {
  let low = { ratio: Infinity, pair: '' }
  for (const on of check.on) {
    for (const fill of fills(look, on)) {
      for (const of of check.of) {
        const colour = parseColour(PALETTE[look][of])
        if (!colour) throw new Error(`${of} is not a colour in ${look}: ${PALETTE[look][of]}`)
        const ratio = contrast(over(colour, fill), fill)
        if (ratio < low.ratio) low = { ratio, pair: `${of} on ${on}` }
      }
    }
  }
  return low
}

const target = (check: Check) => check.min ?? (check.kind === 'text' ? 7 : 3)

/** Each check's lowest contrast in a look: "4.43 --text-faint on --bg-control-strong". */
const lowest = (look: LookName): Record<string, string> =>
  Object.fromEntries(
    CHECKS.map((check) => {
      const low = worst(look, check)
      // Down to two places, so a recorded figure is never above the real one.
      return [check.name, `${(Math.floor(low.ratio * 100) / 100).toFixed(2)} ${low.pair}`]
    }),
  )

/**
 * Dark as it is today, and as it was before the theme: the lowest contrast of
 * each check. Under Sunlight's targets in many places (thin grey outlines,
 * grey hints): that is what Sunlight is for. Dark is not to change, so a
 * different figure here is a decision, not a tidy-up.
 *
 * A check pairs every colour of its kind with every surface, so some of
 * these pairs never meet on a screen (a card's outline on a button's fill);
 * the figure is the floor, not a picture of a screen.
 */
const DARK_TODAY: Record<string, string> = {
  'text on sheets, lists, fields and buttons': '4.43 --text-faint on --bg-control-strong',
  'coloured words (error, warning, good news, information)': '5.89 --info-text on --bg-control-strong',
  'text while pressed': '6.10 --text-dim on --bg-press',
  'field hints and switched-off labels': '2.82 --text-disabled on --bg-control-strong',
  'text on a selected row or button': '8.19 --selected-text on --selected-bg',
  'the label of a button that is on': '5.66 --selected-text on --selected-bg-strong',
  'text on a filled yellow mark': '11.58 --on-selected-fill-alt on --selected-fill',
  'white on a filled button (main, delete, error)': '5.17 --on-accent on --primary-bg',
  'text on a warning or an error box': '9.40 --warn-text on --warn-bg',
  'a phone number to tap': '7.18 --tel-note on --tel-bg-press',
  'the navigation readout': '8.89 --nav-text on --nav-bg',
  'coordinate bar, map buttons and tool bar': '9.53 --compass-n on --chrome-bg',
  'the same while pressed': '4.66 --compass-n on --chrome-press-btn',
  'a map button that is switched off': '5.24 --chrome-disabled on --chrome-bg',
  'a map button that is on': '11.81 --chrome-on on --chrome-on-bg',
  messages: '18.88 --toast-text on --toast-bg',
  'the scale bar and map credits': '14.35 --scale-text on --scale-bg',
  'the words under a QR code': '9.73 --qr-text on --qr-paper',
  'a symbol in the picker': '14.35 --symbol-text on --symbol-btn-bg',
  'outlines of buttons, fields, cards and sheets': '1.00 --line-card on --bg-control-strong',
  'lines between rows': '1.00 --divider-soft on --bg-control',
  'selected and focus marks': '2.90 --focus-glow on --bg-control-strong',
  'the edge of a selected row or button': '5.66 --selected-line on --selected-bg-strong',
  'error, warning and phone-number outlines': '1.26 --danger-line on --bg-control-strong',
  'the edge of a warning or an error box': '2.42 --invalid-line on --warn-bg',
  'filled buttons against the sheet': '1.00 --symbol-btn-bg on --bg-control',
  'progress bars: the track': '1.00 --bar-track-gps on --bg-control',
  'progress bars: how far': '8.25 --bar-fill-import on --bar-track-import',
  'progress bars: how far (GPS)': '6.70 --bar-fill-gps on --bar-track-gps',
  'progress bars: how far (offline map)': '4.05 --bar-fill-pack on --bar-track-pack',
  'the navigation readout: edge and pointer': '2.17 --nav-line on --nav-bg',
  'map buttons: icons, dividers and the compass': '3.34 --chrome-divider on --chrome-bg',
  'a map button that is on: icon and edge': '11.81 --chrome-on on --chrome-on-bg',
  'messages: the edge': '18.88 --toast-line on --toast-bg',
  'the scale bar: its line': '13.76 --scale-line on --scale-bg',
  'the area box: its edge': '7.68 --area-box-edge on --area-box',
}

/**
 * Over which maps a shape's edge is under 3:1 in Dark today. What is on the
 * shape (the icon, the readout) still reads; it is the outline that is faint.
 */
const DARK_LOST_ON_THE_MAP_TODAY: string[] = [
  'the navigation readout over dark satellite: 2.95',
  'the navigation readout over forest: 2.28',
  'sheets and the import chip over dark satellite: 1.85',
  'sheets and the import chip over forest: 2.21',
]

function lostOnTheMap(look: LookName): string[] {
  const lost: string[] = []
  for (const shape of ON_THE_MAP) {
    const colours = [shape.fill, ...shape.edges].map((token) => parseColour(PALETTE[look][token])!)
    for (const [map, behind] of MAPS) {
      const best = Math.max(...colours.map((colour) => contrast(over(colour, behind), behind)))
      if (best < 3) lost.push(`${shape.name} over ${map}: ${best.toFixed(2)}`)
    }
  }
  return lost
}

// ---------- The palette ----------

describe('src/theme.css', () => {
  it('has the three blocks: the same in both looks, Dark, Sunlight', () => {
    expect([...new Set(themeRules.map((r) => r.selector))]).toEqual([':root', DARK_AND_FIXED_SCREENS, SUNLIGHT])
    expect(Object.keys(FIXED).length).toBeGreaterThan(30)
    expect(Object.keys(DARK).length).toBeGreaterThan(100)
  })

  it('gives every Dark variable a Sunlight value, and nothing else', () => {
    expect(Object.keys(SUN).sort()).toEqual(Object.keys(DARK).sort())
    for (const name of Object.keys(DARK)) expect(FIXED, name).not.toHaveProperty(name)
  })

  it('holds only colours and the two line widths', () => {
    for (const look of ['dark', 'sunlight'] as const) {
      for (const [name, value] of Object.entries(PALETTE[look])) {
        if (name === '--line-w' || name === '--chrome-line-w') expect(value, name).toMatch(/^\d+(\.\d+)?px$/)
        else expect(parseColour(value), `${look} ${name}: ${value}`).not.toBeNull()
      }
    }
  })

  it('keeps the scanner and the photo viewer dark in Sunlight', () => {
    // Their buttons take the Dark values again: the selector that defines Dark names them.
    expect(themeRules.some((r) => r.selector === DARK_AND_FIXED_SCREENS)).toBe(true)
    // And sunlight.css reaches into them once: the photo's backdrop, solid black instead of 94% black.
    const into = rules(read('sunlight.css')).filter((r) => /scanner|photo-viewer|qr-send-code/.test(r.selector))
    expect(into.map((r) => [r.selector, r.decls])).toEqual([[`${SUNLIGHT} .photo-viewer`, [['background', 'var(--camera-bg)']]]])
    expect(parseColour(FIXED['--camera-bg'])).toEqual(BLACK)
  })

  it('tells native controls which look it is in Sunlight, and leaves Dark as it was', () => {
    const scheme = (selector: string) => themeRules.filter((r) => r.selector === selector).flatMap((r) => r.decls.filter(([p]) => p === 'color-scheme'))
    expect(scheme(SUNLIGHT)).toEqual([['color-scheme', 'light']])
    // Dark never declared one: declaring it now would redraw the phone's own pickers and scroll bars.
    expect(scheme(DARK_AND_FIXED_SCREENS)).toEqual([])
    expect(scheme(':root')).toEqual([])
  })

  it('is told about every variable it has: each one is checked for contrast, or listed with why not', () => {
    const known = new Set([
      ...CHECKS.flatMap((c) => [...c.of, ...c.on]),
      ...ON_THE_MAP.flatMap((s) => [s.fill, ...s.edges]),
      ...Object.values(NOT_CHECKED).flat(),
    ])
    const all = Object.keys(PALETTE.dark)
    expect(all.filter((name) => !known.has(name))).toEqual([])
    expect([...known].filter((name) => !all.includes(name))).toEqual([])
  })
})

// ---------- Contrast ----------

describe('Sunlight: contrast', () => {
  it('draws outlines 2 px or thicker', () => {
    expect(parseFloat(SUN['--line-w'])).toBeGreaterThanOrEqual(2)
    expect(parseFloat(SUN['--chrome-line-w'])).toBeGreaterThanOrEqual(2)
  })

  it('uses solid colours only: nothing see-through to grey the page', () => {
    for (const [name, value] of Object.entries(SUN)) {
      if (name.endsWith('-w')) continue
      expect(parseColour(value)?.[3], `${name}: ${value}`).toBe(1)
    }
  })

  for (const check of CHECKS) {
    it(`${check.kind === 'text' ? 'text' : 'lines'} ${target(check)}:1 — ${check.name}`, () => {
      const low = worst('sunlight', check)
      expect(low.ratio, `${low.pair} is ${low.ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(target(check))
    })
  }

  it('shows every shape on the map over satellite, streets, forest and a white GeoPDF', () => {
    expect(lostOnTheMap('sunlight')).toEqual([])
  })

  it('does not show "selected" by colour alone: yellow has a black edge and black text', () => {
    const yellow = parseColour(SUN['--selected-bg'])!
    // Yellow is nearly as bright as white: without the edge it would not show.
    expect(contrast(yellow, WHITE)).toBeLessThan(3)
    expect(contrast(parseColour(SUN['--selected-line'])!, WHITE)).toBeGreaterThanOrEqual(7)
    expect(contrast(parseColour(SUN['--selected-line'])!, yellow)).toBeGreaterThanOrEqual(7)
    expect(contrast(parseColour(SUN['--chrome-line'])!, parseColour(SUN['--chrome-on-bg'])!)).toBeGreaterThanOrEqual(7)
    // sunlight.css adds the heavier frame.
    const css = code(read('sunlight.css'))
    for (const selected of ['.btn.active', '.basemap-choice button.selected', '.seg button.selected', ".coord-formats button[aria-pressed='true']", ".map-btn[aria-pressed='true']"]) {
      expect(css, selected).toContain(selected)
    }
  })

  it('gives the red "location off" map button a white line around its black edge', () => {
    const rule = rules(read('sunlight.css')).find((r) => r.selector.includes("[data-state='blocked']"))
    expect(rule?.decls.find(([p]) => p === 'box-shadow')?.[1]).toMatch(/^0 0 0 2px var\(--on-accent\)/)
  })

  it('keeps switched-off buttons legible: full strength, dashed edge', () => {
    const off = rules(read('sunlight.css')).filter((r) => /:disabled/.test(r.selector))
    expect(off.length).toBeGreaterThan(0)
    const all = off.flatMap((r) => r.decls.map(([p, v]) => `${p}: ${v}`))
    expect(all).toContain('opacity: 1')
    expect(all).toContain('border-style: dashed')
    expect(all).toContain('color: var(--text-disabled)')
  })
})

describe('Dark: contrast, as it is today', () => {
  it('is what it was: the lowest contrast of every check', () => {
    expect(lowest('dark')).toEqual(DARK_TODAY)
  })

  it('shows the shapes on the map where it does today', () => {
    expect(lostOnTheMap('dark')).toEqual(DARK_LOST_ON_THE_MAP_TODAY)
  })

  it('is why Sunlight exists: Sunlight is at or above Dark on every check that Dark has under target', () => {
    for (const check of CHECKS) {
      const dark = worst('dark', check).ratio
      if (dark < target(check)) expect(worst('sunlight', check).ratio, check.name).toBeGreaterThan(dark)
    }
  })
})

// ---------- No colours outside the palette ----------

/**
 * Colours that are meant to be fixed, each with its reason. Everything else
 * comes from theme.css, or a look would miss it.
 */
const FIXED_COLOURS: { sheet: string; selector: string; why: string }[] = [
  { sheet: 'components/MapsLibrary.css', selector: '.base-thumb.streets', why: 'a small picture of the streets base map itself' },
  { sheet: 'components/MapsLibrary.css', selector: '.base-thumb.satellite', why: 'a small picture of the satellite base map itself' },
]

const NAMED =
  /\b(black|white|red|green|blue|yellow|orange|purple|pink|brown|gr[ae]y|silver|gold|navy|teal|cyan|magenta|maroon|olive|lime|aqua|fuchsia|crimson|tomato|coral|salmon|khaki|indigo|violet|beige|ivory|tan|(?:dark|light|dim|medium|pale)[a-z]+)\b/i
const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\(/i

/** Colour literals in a stylesheet, as "sheet:line selector { property: value }". */
function hardCoded(sheet: string): string[] {
  return rules(read(sheet)).flatMap((rule) =>
    rule.decls
      .filter(([property, value]) => {
        if (property.startsWith('--')) return false
        const plain = value.replace(/var\(--[\w-]+\)/g, '').replace(/url\([^)]*\)/g, '')
        return LITERAL.test(plain) || (!/^(font|animation|transition|will-change|content|grid|white-space)/.test(property) && NAMED.test(plain))
      })
      .filter(() => !FIXED_COLOURS.some((f) => f.sheet === sheet && f.selector === rule.selector))
      .map(([property, value]) => `src/${sheet}:${rule.line} ${rule.selector} { ${property}: ${value} }`),
  )
}

describe('colours come from src/theme.css', () => {
  it('looks at the stylesheets', () => {
    expect(sheets).toContain('theme.css')
    expect(sheets).toContain('sunlight.css')
    expect(sheets.length).toBeGreaterThan(10)
  })

  it('no hard-coded colour in any other stylesheet', () => {
    expect(sheets.filter((s) => s !== 'theme.css').flatMap(hardCoded)).toEqual([])
  })

  it('finds one when there is one', () => {
    const found = (css: string) =>
      rules(css).flatMap((r) => r.decls.filter(([p, v]) => LITERAL.test(v) || (p !== 'white-space' && NAMED.test(v.replace(/var\(--[\w-]+\)/g, '')))))
    expect(found('.a { color: #fff }')).toHaveLength(1)
    expect(found('.a { border: 1px solid rgba(0, 0, 0, 0.2) }')).toHaveLength(1)
    expect(found('.a { background: white }')).toHaveLength(1)
    expect(found('.a { outline: 2px solid darkorange }')).toHaveLength(1)
    expect(found('@media (min-width: 600px) { .a { color: hsl(0 0% 0%) } }')).toHaveLength(1)
    expect(found('.a { color: var(--text-strong); background: transparent; border-color: currentColor; white-space: nowrap }')).toHaveLength(0)
  })

  it('keeps the allow-list short and true', () => {
    expect(FIXED_COLOURS.length).toBeLessThanOrEqual(4)
    for (const fixed of FIXED_COLOURS) {
      expect(fixed.why.length, fixed.selector).toBeGreaterThan(10)
      // Still there, and still a literal: or the entry goes.
      const rule = rules(read(fixed.sheet)).find((r) => r.selector === fixed.selector)
      expect(rule?.decls.some(([, v]) => LITERAL.test(v)), `${fixed.sheet} ${fixed.selector}`).toBe(true)
    }
  })

  it('uses only variables that exist', () => {
    // Set from script, not colours: keyboard-fit.ts, text-scale.ts, NavPanel.tsx.
    const layout = ['--visible-top', '--visible-height', '--text-scale', '--nav-panel-bottom']
    const defined = new Set([...Object.keys(PALETTE.dark), ...layout])
    const unknown = sheets.flatMap((sheet) =>
      [...code(read(sheet)).matchAll(/var\(\s*(--[\w-]+)/g)].filter((m) => !defined.has(m[1])).map((m) => `src/${sheet}: ${m[1]}`),
    )
    expect(unknown).toEqual([])
  })

  it('has no variable that nothing uses', () => {
    const used = new Set(sheets.flatMap((sheet) => [...code(read(sheet)).matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1])))
    expect(Object.keys(PALETTE.dark).filter((name) => !used.has(name))).toEqual([])
  })

  it('lets only theme.css and sunlight.css know which look is on', () => {
    for (const sheet of sheets.filter((s) => s !== 'theme.css' && s !== 'sunlight.css')) {
      expect(code(read(sheet)), sheet).not.toMatch(/data-theme|prefers-color-scheme|color-scheme/)
    }
  })
})

describe('src/sunlight.css', () => {
  const sunlight = rules(read('sunlight.css'))

  it('touches nothing in Dark: every rule is under the Sunlight look', () => {
    expect(sunlight.length).toBeGreaterThan(15)
    for (const rule of sunlight) {
      for (const selector of selectors(rule.selector)) {
        expect(
          selector.startsWith(SUNLIGHT) || selector.startsWith(`:where(${SUNLIGHT})`),
          `sunlight.css:${rule.line} ${selector}`,
        ).toBe(true)
      }
    }
  })

  it('comes after the other stylesheets, so its rules win at the same weight', () => {
    const main = readFileSync(join(SRC, 'main.tsx'), 'utf8')
    const imports = [...main.matchAll(/^import .*$/gm)].map((m) => m[0])
    const at = (part: string) => imports.findIndex((line) => line.includes(part))
    expect(at('./theme.css')).toBeGreaterThanOrEqual(0)
    expect(at('./theme.css')).toBeLessThan(at('./index.css'))
    expect(at('./index.css')).toBeLessThan(at('./App'))
    // App pulls in every component's stylesheet.
    expect(at('./sunlight.css')).toBeGreaterThan(at('./App'))
  })

  // iOS before 15.4 does not know :focus-visible and drops the whole rule it is in.
  it('keeps :focus-visible in rules of its own', () => {
    for (const sheet of sheets) {
      for (const rule of rules(read(sheet))) {
        const list = selectors(rule.selector)
        if (!list.some((s) => s.includes(':focus-visible'))) continue
        expect(list.every((s) => s.includes(':focus-visible')), `src/${sheet}:${rule.line} ${rule.selector}`).toBe(true)
      }
    }
  })
})

// ---------- The setting ----------

describe('the setting (src/lib/theme.ts)', () => {
  afterEach(() => vi.unstubAllGlobals())

  /** One page load with this storage, as the person the hand-off names. */
  async function pageLoad(storage: Storage) {
    vi.resetModules()
    vi.stubGlobal('localStorage', storage)
    return await import('../src/lib/theme')
  }

  /** As much of a page as the theme touches. */
  function fakePage(phoneIsLight: boolean) {
    const attributes: Record<string, string> = {}
    const meta: Record<string, string> = { content: '#1a1a1a' }
    const listeners: Record<string, ((e: unknown) => void)[]> = {}
    const media = {
      matches: phoneIsLight,
      addEventListener: (_: string, fn: (e: unknown) => void) => void (listeners.phone = [...(listeners.phone ?? []), fn]),
      removeEventListener: (_: string, fn: (e: unknown) => void) => void (listeners.phone = (listeners.phone ?? []).filter((f) => f !== fn)),
    }
    const doc = {
      visibilityState: 'visible',
      documentElement: {
        getAttribute: (name: string) => attributes[name] ?? null,
        setAttribute: (name: string, value: string) => void (attributes[name] = value),
      },
      querySelector: (selector: string) =>
        selector === 'meta[name="theme-color"]' ? { setAttribute: (name: string, value: string) => void (meta[name] = value) } : null,
      addEventListener: (type: string, fn: (e: unknown) => void) => void (listeners[type] = [...(listeners[type] ?? []), fn]),
      removeEventListener: (type: string, fn: (e: unknown) => void) => void (listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn)),
    }
    const win = {
      document: doc,
      matchMedia: (query: string) => {
        expect(query).toBe('(prefers-color-scheme: light)')
        return media
      },
      addEventListener: (type: string, fn: (e: unknown) => void) => void (listeners[type] = [...(listeners[type] ?? []), fn]),
      removeEventListener: (type: string, fn: (e: unknown) => void) => void (listeners[type] = (listeners[type] ?? []).filter((f) => f !== fn)),
    }
    return {
      win: win as unknown as Window,
      media,
      look: () => attributes['data-theme'],
      bar: () => meta.content,
      fire: (type: string, event: unknown = {}) => (listeners[type] ?? []).forEach((fn) => fn(event)),
      listening: () => Object.values(listeners).reduce((n, list) => n + list.length, 0),
    }
  }

  it('is Dark for someone new, and for anything it does not know', async () => {
    const theme = await pageLoad(memoryStorage())
    expect(theme.DEFAULT_THEME_CHOICE).toBe('dark')
    expect(theme.getThemeChoice()).toBe('dark')
    expect(theme.THEME_CHOICES).toEqual(['dark', 'sunlight', 'system'])
    for (const junk of [null, undefined, '', 'light', 'Sunlight', 'auto', 7, {}, 'dark ']) expect(theme.sanitizeThemeChoice(junk)).toBe('dark')
    for (const choice of theme.THEME_CHOICES) expect(theme.sanitizeThemeChoice(choice)).toBe(choice)
  })

  it('Match the phone: Sunlight in the phone’s light mode, Dark in its dark mode', async () => {
    const { lookFor } = await pageLoad(memoryStorage())
    expect(lookFor('dark', true)).toBe('dark')
    expect(lookFor('dark', false)).toBe('dark')
    expect(lookFor('sunlight', true)).toBe('sunlight')
    expect(lookFor('sunlight', false)).toBe('sunlight')
    expect(lookFor('system', true)).toBe('sunlight')
    expect(lookFor('system', false)).toBe('dark')
  })

  it('stores one word per person, and reads it back on the next page load', async () => {
    const storage = memoryStorage()
    let theme = await pageLoad(storage)
    vi.stubGlobal('window', undefined)
    theme.setThemeChoice('sunlight')
    expect(storage.getItem('carmanah-maps.guest.theme')).toBe('sunlight')
    theme = await pageLoad(storage)
    expect(theme.getThemeChoice()).toBe('sunlight')

    // Someone else signs in on the same phone: their own choice, Dark until they pick.
    storage.setItem('carmanah.mapsContext.v1', JSON.stringify({ ownerId: 'crew-17' }))
    theme = await pageLoad(storage)
    expect(theme.getThemeChoice()).toBe('dark')
    vi.stubGlobal('window', undefined)
    theme.setThemeChoice('system')
    expect(storage.getItem('carmanah-maps.crew-17.theme')).toBe('system')
    expect(storage.getItem('carmanah-maps.guest.theme')).toBe('sunlight')
  })

  it('goes with the rest of a person’s settings when the crew app removes them', async () => {
    const storage = memoryStorage()
    storage.setItem('carmanah-maps.crew-17.theme', 'sunlight')
    storage.setItem('carmanah-maps.guest.theme', 'system')
    vi.resetModules()
    vi.stubGlobal('localStorage', storage)
    const { removeOwnerPrefs } = await import('../src/lib/storage/prefs')
    removeOwnerPrefs('crew-17')
    expect(storage.getItem('carmanah-maps.crew-17.theme')).toBeNull()
    expect(storage.getItem('carmanah-maps.guest.theme')).toBe('system')
  })

  it('still changes the look when storage is full or blocked', async () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('full')
      },
    } as unknown as Storage
    const theme = await pageLoad(blocked)
    expect(theme.getThemeChoice()).toBe('dark')
    const page = fakePage(false)
    vi.stubGlobal('window', page.win)
    vi.stubGlobal('document', page.win.document)
    theme.setThemeChoice('sunlight')
    expect(theme.getThemeChoice()).toBe('sunlight')
    expect(page.look()).toBe('sunlight')
  })

  it('sets the look and the browser’s bar, and tells whoever listens', async () => {
    const theme = await pageLoad(memoryStorage())
    const page = fakePage(false)
    vi.stubGlobal('window', page.win)
    vi.stubGlobal('document', page.win.document)
    const heard: string[] = []
    const stop = theme.subscribeThemeChoice(() => heard.push(theme.getThemeChoice()))
    theme.setThemeChoice('sunlight')
    expect([page.look(), page.bar()]).toEqual(['sunlight', '#ffffff'])
    theme.setThemeChoice('dark')
    expect([page.look(), page.bar()]).toEqual(['dark', '#1a1a1a'])
    theme.setThemeChoice('system') // the phone is in its dark mode
    expect([page.look(), page.bar()]).toEqual(['dark', '#1a1a1a'])
    expect(heard).toEqual(['sunlight', 'dark', 'system'])
    stop()
    theme.setThemeChoice('dark')
    expect(heard).toHaveLength(3)
  })

  it('the browser’s bar is the top bar’s colour in each look', async () => {
    const theme = await pageLoad(memoryStorage())
    expect(parseColour(theme.THEME_COLOR.dark)).toEqual(parseColour(DARK['--bg']))
    expect(parseColour(theme.THEME_COLOR.sunlight)).toEqual(parseColour(SUN['--bg']))
    // index.html says the same before any script runs.
    expect(readFileSync(join(ROOT, 'index.html'), 'utf8')).toContain(`<meta name="theme-color" content="${theme.THEME_COLOR.dark}"`)
  })

  it('follows the phone while the page is open, for Match the phone only', async () => {
    const storage = memoryStorage()
    storage.setItem('carmanah-maps.guest.theme', 'system')
    const theme = await pageLoad(storage)
    const page = fakePage(false)
    const stop = theme.installTheme(page.win)
    expect(page.look()).toBe('dark')

    page.media.matches = true // the phone goes to its light mode
    page.fire('phone')
    expect([page.look(), page.bar()]).toEqual(['sunlight', '#ffffff'])

    page.media.matches = false // changed while the app was in the background: seen on return
    page.fire('visibilitychange')
    expect(page.look()).toBe('dark')

    // Another tab picks Sunlight.
    storage.setItem('carmanah-maps.guest.theme', 'sunlight')
    page.fire('storage', { key: 'carmanah-maps.guest.theme' })
    expect(theme.getThemeChoice()).toBe('sunlight')
    expect(page.look()).toBe('sunlight')
    page.media.matches = false
    page.fire('phone')
    expect(page.look()).toBe('sunlight') // a fixed choice does not follow the phone

    // Somebody else's key, or another setting: nothing changes.
    storage.setItem('carmanah-maps.guest.theme', 'dark')
    page.fire('storage', { key: 'carmanah-maps.crew-17.theme' })
    page.fire('storage', { key: 'carmanah-maps.guest.units' })
    expect(page.look()).toBe('sunlight')
    // Storage cleared: back to the default.
    storage.removeItem('carmanah-maps.guest.theme')
    page.fire('storage', { key: null })
    expect([theme.getThemeChoice(), page.look()]).toEqual(['dark', 'dark'])

    stop()
    expect(page.listening()).toBe(0)
  })

  it('works where the phone cannot say which mode it is in', async () => {
    const storage = memoryStorage()
    storage.setItem('carmanah-maps.guest.theme', 'system')
    const theme = await pageLoad(storage)
    const page = fakePage(true)
    ;(page.win as unknown as { matchMedia?: unknown }).matchMedia = undefined
    const stop = theme.installTheme(page.win)
    expect(page.look()).toBe('dark')
    stop()
    ;(page.win as unknown as { matchMedia: unknown }).matchMedia = () => {
      throw new Error('no')
    }
    expect(() => theme.installTheme(page.win)()).not.toThrow()
    expect(page.look()).toBe('dark')
  })
})

// ---------- Before the first paint ----------

describe('the script in the page (src/lib/theme-boot.ts)', () => {
  const script = themeBootScript(ROOT)

  /** Run it as the page would, and say what it set. */
  function boot(stored: Record<string, string> | 'blocked', phone: 'light' | 'dark' | 'unknown' = 'dark') {
    const attributes: Record<string, string> = {}
    const meta: Record<string, string> = {}
    const sandbox = {
      localStorage:
        stored === 'blocked'
          ? {
              getItem: () => {
                throw new Error('blocked')
              },
            }
          : { getItem: (key: string) => stored[key] ?? null },
      window:
        phone === 'unknown'
          ? {}
          : { matchMedia: (query: string) => ({ matches: query === '(prefers-color-scheme: light)' && phone === 'light' }) },
      document: {
        documentElement: { setAttribute: (name: string, value: string) => void (attributes[name] = value) },
        querySelector: (selector: string) =>
          selector === 'meta[name="theme-color"]' ? { setAttribute: (name: string, value: string) => void (meta[name] = value) } : null,
      },
    }
    runInNewContext(script, sandbox)
    return [attributes['data-theme'], meta.content]
  }

  const DARK_LOOK = ['dark', '#1a1a1a']
  const SUN_LOOK = ['sunlight', '#ffffff']
  const context = (ownerId: unknown) => JSON.stringify({ ownerId, fireNumber: 'K61067' })

  it('is plain script: one call, nothing to import, nothing a phone from 2021 lacks', () => {
    expect(script.startsWith('(function bootTheme() {')).toBe(true)
    expect(script.endsWith('})()')).toBe(true)
    expect(script).not.toMatch(/\bimport\b|\bexport\b|\brequire\(|=>|\?\.|\?\?|\bconst\b|\blet\b|\/\//)
    expect(script.length).toBeLessThan(1500)
    // Nothing but this function in the file is copied.
    expect(script).not.toContain('*/')
  })

  it('Dark for someone new', () => {
    expect(boot({})).toEqual(DARK_LOOK)
    expect(boot({}, 'light')).toEqual(DARK_LOOK)
  })

  it('the stored choice, before anything is drawn', () => {
    expect(boot({ 'carmanah-maps.guest.theme': 'sunlight' })).toEqual(SUN_LOOK)
    expect(boot({ 'carmanah-maps.guest.theme': 'dark' }, 'light')).toEqual(DARK_LOOK)
    expect(boot({ 'carmanah-maps.guest.theme': 'system' }, 'light')).toEqual(SUN_LOOK)
    expect(boot({ 'carmanah-maps.guest.theme': 'system' }, 'dark')).toEqual(DARK_LOOK)
    expect(boot({ 'carmanah-maps.guest.theme': 'system' }, 'unknown')).toEqual(DARK_LOOK)
  })

  it('the choice of the person the crew app signed in, not the guest’s', () => {
    const stored = {
      'carmanah.mapsContext.v1': context('crew-17'),
      'carmanah-maps.guest.theme': 'sunlight',
      'carmanah-maps.crew-17.theme': 'dark',
    }
    expect(boot(stored)).toEqual(DARK_LOOK)
    expect(boot({ ...stored, 'carmanah-maps.crew-17.theme': 'sunlight', 'carmanah-maps.guest.theme': 'dark' })).toEqual(SUN_LOOK)
  })

  it('Dark when storage is blocked, the hand-off is broken or the word is not one it knows', () => {
    expect(boot('blocked', 'light')).toEqual(DARK_LOOK)
    expect(boot({ 'carmanah.mapsContext.v1': '{not json', 'carmanah-maps.guest.theme': 'sunlight' })).toEqual(SUN_LOOK)
    for (const word of ['light', 'Sunlight', '', 'auto', 'sunlight ']) expect(boot({ 'carmanah-maps.guest.theme': word }, 'light')).toEqual(DARK_LOOK)
  })

  it('agrees with the app on whose setting it is and which look that gives, case by case', async () => {
    const owners: unknown[] = [undefined, 'crew-17', 'A', '-x', '_legacy', 'has space', '', 'a'.repeat(64), 'a'.repeat(65), 42, null, 'guest', 'UPPER_lower-9']
    const words = [null, 'dark', 'sunlight', 'system', 'light', 'SYSTEM']
    let cases = 0
    for (const ownerId of owners) {
      for (const word of words) {
        for (const phone of ['light', 'dark'] as const) {
          const storage = memoryStorage()
          if (ownerId !== undefined) storage.setItem('carmanah.mapsContext.v1', context(ownerId))
          // Each possible owner's key holds a different answer, so reading the wrong one shows.
          vi.resetModules()
          vi.stubGlobal('localStorage', storage)
          const { pageOwnerId } = await import('../src/lib/storage/owner')
          const owner = pageOwnerId()
          storage.setItem('carmanah-maps.guest.theme', owner === 'guest' ? (word ?? '') : 'sunlight')
          if (word === null) storage.removeItem(`carmanah-maps.${owner}.theme`)
          else storage.setItem(`carmanah-maps.${owner}.theme`, word)
          vi.resetModules()
          const theme = await import('../src/lib/theme')
          const look = theme.lookFor(theme.getThemeChoice(), phone === 'light')
          const stored: Record<string, string> = {}
          for (let i = 0; i < storage.length; i++) stored[storage.key(i)!] = storage.getItem(storage.key(i)!)!
          expect(boot(stored, phone), `owner ${String(ownerId)}, stored ${String(word)}, phone ${phone}`).toEqual([look, theme.THEME_COLOR[look]])
          cases++
        }
      }
    }
    expect(cases).toBe(owners.length * words.length * 2)
    vi.unstubAllGlobals()
  })

  it('is in the page’s <head>, by the plugin both builds use', () => {
    const config = readFileSync(join(ROOT, 'vite.config.ts'), 'utf8')
    expect(config).toMatch(/import \{ themeBoot \} from '\.\/build\/theme-boot'/)
    expect(config).toMatch(/plugins: \[[^\]]*themeBoot\(\)/s)
    // And the app sets it again once it runs, where a page forbids inline script.
    expect(readFileSync(join(SRC, 'main.tsx'), 'utf8')).toMatch(/installTheme\(\)/)
  })
})
