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
import { DARK_LOOK } from './fixtures/dark-look'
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
  /** The at-rules it is inside, outermost first: "@media (min-width: 600px)", "@keyframes rec-pulse". */
  within: string[]
}

/**
 * Every block of declarations in a stylesheet: rules, those inside @media,
 * @supports and any other at-rule that holds rules, the steps of @keyframes
 * (selector "50%"), and at-rules that hold declarations themselves
 * (@font-face, @page), under their own name.
 */
function rules(css: string): Rule[] {
  const out: Rule[] = []
  const text = code(css)
  const walk = (from: number, to: number, within: string[]) => {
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
      const head = text
        .slice(i, open)
        .replace(/@[^{};]*;/g, '') // @import, @charset: a line, not a block
        .trim()
        .replace(/\s+/g, ' ')
      const body = text.slice(open + 1, j - 1)
      if (head.startsWith('@') && body.includes('{')) walk(open + 1, j - 1, [...within, head])
      else {
        out.push({
          selector: head,
          line: text.slice(0, open).split('\n').length,
          within,
          decls: body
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
  walk(0, text.length, [])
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
  // What a sheet's solid foot thins out to (toolbar.css): in Dark the sheet's own fill shows there.
  '--bg-thin',
]
/** The same while a finger is on them. */
const PRESSED = ['--bg-press', '--bg-press-row', '--bg-press-menu', '--bg-press-list']
/** A field or a box marked wrong, or warned about. */
const BOXES = ['--warn-bg', '--invalid-bg']
/** What is selected, or on. */
const SELECTED = ['--selected-bg', '--selected-bg-soft', '--selected-bg-strong', '--selected-tint']

/** Black and grey text: names, values, labels, headings. */
const READING = [
  '--text',
  '--text-strong',
  '--text-soft',
  '--text-bright',
  '--text-muted',
  '--text-hint',
  '--text-sub',
  '--text-dim',
  '--text-label',
  '--text-faint',
  '--text-seg',
  '--text-heading',
  '--text-link',
]
/** Words in a colour that says something: error, warning, good news, information. */
const WORDS = ['--danger-text', '--warn-text', '--warn-text-soft', '--result-text', '--ok-text', '--go-text', '--info-text', '--tel-note']
/** What a field asks for before anything is typed, and the label of what is switched off. */
const HINTS = ['--text-placeholder', '--text-placeholder-soft', '--text-disabled']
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

/*
 * Each text check pairs every colour of a kind with every fill that kind of
 * text can be on, in any state: at rest, under a finger, in a band of a list,
 * in a box marked wrong. Wider than any one screen on purpose. A table that
 * lists only the pairs someone remembered lets the others through: a hint in
 * a box marked wrong, a red label under a finger.
 */
const CHECKS: Check[] = [
  { name: 'text on sheets, lists, fields and buttons', kind: 'text', of: READING, on: SURFACES },
  { name: 'coloured words (error, warning, good news, information)', kind: 'text', of: WORDS, on: SURFACES },
  // Any button or row can be under a finger, whatever is written on it.
  { name: 'text while pressed', kind: 'text', of: [...READING, ...WORDS], on: PRESSED },
  // A switched-off button does not answer a finger, but some browsers still
  // draw it as pressed while the finger is down: that fill counts too.
  { name: 'field hints and switched-off labels', kind: 'text', of: HINTS, on: [...SURFACES, ...PRESSED, ...BOXES] },
  { name: 'text on a selected row or button', kind: 'text', of: ['--selected-text', ...READING], on: SELECTED },
  // The row of the map that is open: "You are here", "GPS on".
  { name: 'coloured words on the row of the map that is open', kind: 'text', of: WORDS, on: ['--selected-tint'] },
  { name: 'text on a filled yellow mark', kind: 'text', of: ['--on-selected-fill', '--on-selected-fill-alt'], on: ['--selected-fill'] },
  {
    name: 'white on a filled button (main, delete, error)',
    kind: 'text',
    of: ['--on-accent'],
    on: ['--primary-bg', '--primary-bg-press', '--delete-bg', '--danger-bg', '--toast-error-bg', '--warning-btn-bg', '--chrome-alert-bg'],
  },
  { name: 'text on a warning or an error box', kind: 'text', of: [...READING, ...WORDS], on: BOXES },
  { name: 'a phone number to tap', kind: 'text', of: ['--tel-text', '--tel-note'], on: ['--tel-bg', '--tel-bg-press'] },
  { name: 'the navigation readout', kind: 'text', of: ['--nav-text', '--nav-sub', '--nav-warn'], on: ['--nav-bg'] },
  { name: 'coordinate bar, map buttons and tool bar', kind: 'text', of: ['--chrome-text', '--chrome-state', '--chrome-readout', '--compass-n'], on: ['--chrome-bg'] },
  {
    name: 'the same while pressed',
    kind: 'text',
    of: ['--chrome-text', '--chrome-state', '--chrome-readout', '--compass-n'],
    on: ['--chrome-press', '--chrome-press-btn'],
  },
  { name: 'a map button that is switched off', kind: 'text', of: ['--chrome-disabled'], on: ['--chrome-bg', '--chrome-press', '--chrome-press-btn'] },
  { name: 'a map button that is on', kind: 'text', of: ['--chrome-on'], on: ['--chrome-on-bg'] },
  // The tool bar under the map (toolbar.css). Its buttons are the map buttons' colours; these two pairs are its own.
  { name: 'Mark on the tool bar, under a finger', kind: 'text', of: ['--chrome-on'], on: ['--chrome-on-press'] },
  { name: 'a type on the Mark sheet, under a finger', kind: 'text', of: ['--text-strong'], on: ['--chrome-press'] },
  { name: 'messages', kind: 'text', of: ['--toast-text'], on: ['--toast-bg'] },
  { name: 'the scale bar and map credits', kind: 'text', of: ['--scale-text', '--credits-text'], on: ['--scale-bg', '--credits-bg'] },
  { name: 'the words under a QR code', kind: 'text', of: ['--qr-text'], on: ['--qr-paper'] },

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
      '--line-bar',
    ],
    on: SURFACES,
  },
  { name: 'lines between rows', kind: 'line', of: ['--divider', '--divider-soft', '--divider-strong', '--divider-list'], on: [...SURFACES, ...PRESSED, ...SELECTED] },
  {
    name: 'selected and focus marks',
    kind: 'line',
    of: ['--selected-line', '--selected-fill-line', '--focus-line', '--focus-glow', '--pick-ring', '--accent-native'],
    on: SURFACES,
  },
  { name: 'the edge of a selected row or button', kind: 'line', of: ['--selected-line'], on: SELECTED },
  {
    name: 'error, warning and phone-number outlines',
    kind: 'line',
    of: ['--danger-line', '--danger-line-bright', '--invalid-line', '--invalid-line-soft', '--invalid-line-warn', '--warn-line', '--tel-line', '--rec-dot'],
    on: SURFACES,
  },
  { name: 'the edge of a warning or an error box', kind: 'line', of: ['--warn-line', '--invalid-line', '--invalid-line-soft', '--invalid-line-warn'], on: BOXES },
  // No outline of their own colour: the filled shape is the control.
  {
    name: 'filled buttons against the sheet',
    kind: 'line',
    of: ['--primary-bg', '--primary-line', '--primary-bg-press', '--delete-bg', '--danger-bg', '--warning-btn-bg'],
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
  // The N is written over the tip of the needle's north half (compass-control.ts).
  { name: 'the compass: N where it lies over the needle', kind: 'line', of: ['--compass-n'], on: ['--compass-north'] },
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
  // Not on the map but against it: the map ends where the bar begins, at this line.
  { name: 'the tool bar under the map', fill: '--chrome-bg', edges: ['--line-bar'] },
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
  // Heat detections (src/map/heat-layers.ts) and their key in Layers, which
  // sits on the sheet: black is the dark sheet, white Sunlight's.
  { name: 'a heat detection, last 12 hours', fill: '--heat-h12', edges: ['--heat-edge', '--heat-halo'] },
  { name: 'a heat detection, 12 to 24 hours', fill: '--heat-h24', edges: ['--heat-edge', '--heat-halo'] },
  { name: 'a heat detection, 1 to 2 days', fill: '--heat-d2', edges: ['--heat-edge', '--heat-halo'] },
  { name: 'a heat detection, 2 to 5 days', fill: '--heat-d5', edges: ['--heat-edge', '--heat-halo'] },
  // Contour lines (src/map/contour-layers.ts). Over satellite: a light line on a dark casing, so one of
  // the two shows whatever is under it. The heights written along them have a halo, on either base map.
  { name: 'a contour line over satellite', fill: '--contour-sat-line', edges: ['--contour-sat-casing'] },
  { name: 'a contour line’s height over satellite', fill: '--contour-sat-text', edges: ['--contour-sat-halo'] },
  { name: 'a contour line’s height on the streets map', fill: '--contour-text', edges: ['--contour-halo'] },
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
  // The person's own colour in the line is what shows; the casing is drawn as it is on the map.
  'the dark casing under a crew track in the Layers list, as on the map': ['--crew-casing'],
  'the dot at the middle of the crosshair (the cross itself is checked)': ['--crosshair-dot'],
  'under the phone’s own clock: the phone writes on it, not the app': ['--status-bar-bg'],
  'the back of the pointer, under its own edge': ['--nav-pointer-line'],
  // Drawn on the streets map only, never over satellite or an imported map: held to 3:1 against that map's
  // ground in test/contours-switch.test.ts, which knows the line's opacity too.
  'the brown contour line of the streets map, checked against that map alone': ['--contour-line'],
}

/** Colours no stylesheet uses: the map's code reads them for its own layers (getComputedStyle). */
const READ_BY_THE_MAP: Record<string, string[]> = {
  'map/contour-layers.ts': ['--contour-line', '--contour-text', '--contour-halo', '--contour-sat-line', '--contour-sat-casing', '--contour-sat-text', '--contour-sat-halo'],
}

/** Fills that hold a shape, a bar or a picture, never words. Each is checked as a line against what it sits on. */
const NOTHING_WRITTEN_ON = [
  // Progress bars: a track and how far along it.
  '--bar-track-gps',
  '--bar-fill-gps',
  '--bar-track-import',
  '--bar-fill-import',
  '--bar-track-pack',
  '--bar-fill-pack',
  // The corner handles of the box around an area to send.
  '--area-box',
  // The tick in a ticked box, cut out of a filled square.
  '--on-selected-fill',
  // The dot beside a track that is recording.
  '--rec-dot',
  // Heat detections' key in Layers: a mark beside each age, nothing written on it.
  '--heat-h12',
  '--heat-h24',
  '--heat-d2',
  '--heat-d5',
  '--heat-halo',
]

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
  'text while pressed': '4.11 --text-faint on --bg-press',
  'field hints and switched-off labels': '2.61 --text-disabled on --bg-press',
  'text on a selected row or button': '3.04 --text-faint on --selected-bg-strong',
  'coloured words on the row of the map that is open': '7.19 --info-text on --selected-tint',
  'text on a filled yellow mark': '11.58 --on-selected-fill-alt on --selected-fill',
  'white on a filled button (main, delete, error)': '5.17 --on-accent on --primary-bg',
  'text on a warning or an error box': '5.50 --text-faint on --warn-bg',
  'a phone number to tap': '7.18 --tel-note on --tel-bg-press',
  'the navigation readout': '8.89 --nav-text on --nav-bg',
  'coordinate bar, map buttons and tool bar': '9.53 --compass-n on --chrome-bg',
  'the same while pressed': '4.66 --compass-n on --chrome-press-btn',
  'a map button that is switched off': '2.56 --chrome-disabled on --chrome-press-btn',
  'a map button that is on': '11.81 --chrome-on on --chrome-on-bg',
  'Mark on the tool bar, under a finger': '8.55 --chrome-on on --chrome-on-press',
  'a type on the Mark sheet, under a finger': '11.37 --text-strong on --chrome-press',
  messages: '18.88 --toast-text on --toast-bg',
  'the scale bar and map credits': '14.35 --scale-text on --scale-bg',
  'the words under a QR code': '9.73 --qr-text on --qr-paper',
  'outlines of buttons, fields, cards and sheets': '1.00 --line-card on --bg-control-strong',
  'lines between rows': '1.00 --divider-soft on --bg-control',
  'selected and focus marks': '2.90 --focus-glow on --bg-control-strong',
  'the edge of a selected row or button': '5.66 --selected-line on --selected-bg-strong',
  'error, warning and phone-number outlines': '1.26 --danger-line on --bg-control-strong',
  'the edge of a warning or an error box': '2.42 --invalid-line on --warn-bg',
  // Was 1.00, for the round button under a pin's letter in the old pin form; that button and its colour are gone.
  'filled buttons against the sheet': '1.02 --warning-btn-bg on --bg-page',
  'progress bars: the track': '1.00 --bar-track-gps on --bg-control',
  'progress bars: how far': '8.25 --bar-fill-import on --bar-track-import',
  'progress bars: how far (GPS)': '6.70 --bar-fill-gps on --bar-track-gps',
  'progress bars: how far (offline map)': '4.05 --bar-fill-pack on --bar-track-pack',
  'the navigation readout: edge and pointer': '2.17 --nav-line on --nav-bg',
  'map buttons: icons, dividers and the compass': '3.34 --chrome-divider on --chrome-bg',
  'the compass: N where it lies over the needle': '1.98 --compass-n on --compass-north',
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
  'the tool bar under the map over forest: 2.37',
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

  /** Variables a stylesheet uses for these properties, with where. */
  const usedFor = (properties: RegExp): Map<string, string> => {
    const used = new Map<string, string>()
    for (const sheet of sheets.filter((s) => s !== 'theme.css')) {
      for (const rule of rules(read(sheet))) {
        for (const [property, value] of rule.decls) {
          if (!properties.test(property)) continue
          for (const m of value.matchAll(/var\(\s*(--[\w-]+)/g)) if (!used.has(m[1])) used.set(m[1], `src/${sheet}:${rule.line} ${rule.selector}`)
        }
      }
    }
    return used
  }
  const notChecked = new Set(Object.values(NOT_CHECKED).flat())

  it('holds every colour that text is written in to the text target, not the lower one for lines', () => {
    const asText = new Set(CHECKS.filter((c) => c.kind === 'text').flatMap((c) => c.of))
    const missed = [...usedFor(/^(color|-webkit-text-fill-color)$/)].filter(([name]) => !asText.has(name) && !notChecked.has(name))
    expect(missed.map(([name, where]) => `${name} (${where})`)).toEqual([])
  })

  it('counts every fill as something text can be on, or says what is drawn there instead', () => {
    const under = new Set([...CHECKS.filter((c) => c.kind === 'text').flatMap((c) => c.on), ...NOTHING_WRITTEN_ON])
    // background-image too: a gradient is a fill (the solid foot of a sheet over the tool bar).
    const missed = [...usedFor(/^background(-color|-image)?$/)].filter(([name]) => !under.has(name) && !notChecked.has(name))
    expect(missed.map(([name, where]) => `${name} (${where})`)).toEqual([])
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
    for (const selected of ['.btn.active', '.basemap-choice button.selected', '.seg button.selected', ".coord-formats button[aria-pressed='true']", ".map-btn[aria-pressed='true']", ".bar-btn[aria-pressed='true']", ".mark-type[aria-pressed='true']"]) {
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

describe('Dark: as it is today', () => {
  // Any change to Dark has to be made twice, here and in the list: never by accident.
  it('has not changed: every value of the Dark look, one by one (test/fixtures/dark-look.ts)', () => {
    expect({ ...FIXED, ...DARK }).toEqual(DARK_LOOK)
    expect(Object.keys(DARK_LOOK)).toHaveLength(Object.keys(FIXED).length + Object.keys(DARK).length)
  })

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

/** Every colour CSS knows by name: the named colours, and the system colours a browser fills in. */
const COLOUR_NAMES = new Set(
  (
    'aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue ' +
    'chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey ' +
    'darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray ' +
    'darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen ' +
    'fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki ' +
    'lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen ' +
    'lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime ' +
    'limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue ' +
    'mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive ' +
    'olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum ' +
    'powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver ' +
    'skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white ' +
    'whitesmoke yellow yellowgreen ' +
    // System colours, today's and the older set browsers still accept.
    'accentcolor accentcolortext activetext buttonborder buttonface buttontext canvas canvastext field fieldtext graytext ' +
    'highlight highlighttext linktext mark marktext selecteditem selecteditemtext visitedtext ' +
    'activeborder activecaption appworkspace background buttonhighlight buttonshadow captiontext inactiveborder ' +
    'inactivecaption inactivecaptiontext infobackground infotext menu menutext scrollbar threeddarkshadow threedface ' +
    'threedhighlight threedlightshadow threedshadow window windowframe windowtext'
  ).split(' '),
)
/** A colour written out: #hex, or any colour function. */
const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark|device-cmyk)\(/i
/** Properties whose words are names of other things (a font, an animation, a grid area, what a transition watches). */
const NAMES_OTHER_THINGS = /^(font|animation|transition|will-change|grid|counter)/
/** Set from script and holding sizes, never a colour: keyboard-fit.ts, text-scale.ts, NavPanel.tsx. */
const LAYOUT_VARIABLES = ['--visible-top', '--visible-height', '--text-scale', '--nav-panel-bottom', '--map-rail-room']

/** The colour a declaration writes out, if it does: a literal or a colour's name. */
function writtenColour(property: string, value: string): string | null {
  // What a var() falls back to counts; a var() alone, an address and quoted text do not.
  const plain = value
    .replace(/url\([^)]*\)/gi, ' ')
    .replace(/"[^"]*"|'[^']*'/g, ' ')
    .replace(/var\(\s*--[\w-]+\s*\)/g, ' ')
    .replace(/var\(\s*--[\w-]+\s*,/g, ' (')
  const literal = LITERAL.exec(plain)
  if (literal) return literal[0]
  if (NAMES_OTHER_THINGS.test(property)) return null
  // Whole words only: "gold-flash" and "nowrap" are not colours.
  return (plain.toLowerCase().match(/[a-z][a-z0-9-]*/g) ?? []).find((word) => COLOUR_NAMES.has(word)) ?? null
}

/**
 * What a stylesheet other than theme.css may not hold, as
 * "sheet:line selector { property: value }": a colour written out, anywhere
 * (a rule, a step of an animation, what a var() falls back to), and a
 * variable of its own, which would either hide a colour from the checks above
 * or change one of the palette's for part of the page.
 */
function hardCoded(sheet: string, css: string = read(sheet)): string[] {
  return rules(css).flatMap((rule) =>
    rule.decls
      .filter(([property, value]) => (property.startsWith('--') ? !LAYOUT_VARIABLES.includes(property) || !!writtenColour(property, value) : !!writtenColour(property, value)))
      .filter(() => !FIXED_COLOURS.some((f) => f.sheet === sheet && f.selector === rule.selector))
      .map(([property, value]) => `src/${sheet}:${rule.line} ${[...rule.within, rule.selector].join(' ')} { ${property}: ${value} }`),
  )
}

describe('colours come from src/theme.css', () => {
  it('looks at the stylesheets', () => {
    expect(sheets).toContain('theme.css')
    expect(sheets).toContain('sunlight.css')
    expect(sheets.length).toBeGreaterThan(10)
  })

  it('no hard-coded colour in any other stylesheet', () => {
    expect(sheets.filter((s) => s !== 'theme.css').flatMap((sheet) => hardCoded(sheet))).toEqual([])
  })

  // The same function as the test above, on made-up stylesheets.
  describe('finds one when there is one', () => {
    const found = (css: string) => hardCoded('made-up.css', css)
    const caught: [what: string, css: string][] = [
      ['a hex colour', '.a { color: #fff }'],
      ['a colour function', '.a { border: 1px solid rgba(0, 0, 0, 0.2) }'],
      ['a modern colour function', '.a { color: oklch(60% 0.2 30) }'],
      ['a named colour', '.a { background: white }'],
      ['a named colour inside a longer value', '.a { outline: 2px solid darkorange }'],
      ['whitesmoke', '.a { background: whitesmoke }'],
      ['gainsboro', '.a { border-color: gainsboro }'],
      ['firebrick', '.a { color: firebrick }'],
      ['rebeccapurple', '.a { color: RebeccaPurple }'],
      ['a system colour', '.a { background: Canvas; }'],
      ['a system colour for text', '.a { color: CanvasText }'],
      ['an older system colour', '.a { border-color: ButtonFace }'],
      ['inside @media', '@media (min-width: 600px) { .a { color: hsl(0 0% 0%) } }'],
      ['inside @supports inside @media', '@media print { @supports (display: grid) { .a { color: #000 } } }'],
      ['a step of an animation', '@keyframes flash { 50% { background: #ff0 } }'],
      ['a named colour in an animation', '@keyframes flash { from { color: red } to { color: var(--text) } }'],
      ['in @font-face or @page', '@page { background: #fff }'],
      ['what a var() falls back to', '.a { color: var(--text, #eee) }'],
      ['a name a var() falls back to', '.a { color: var(--text, white) }'],
      ['a gradient', '.a { background: linear-gradient(red, var(--bg)) }'],
      ['a shadow', '.a { box-shadow: 0 1px 2px black }'],
      ['a palette variable given a new value', '.card { --bg: #123456 }'],
      ['a palette variable given another variable', '.card { --bg: var(--bg-band) }'],
      ['a variable of its own', '.card { --card-edge: var(--line) }'],
      ['a variable of its own with a colour', ':root { --mine: tomato }'],
      ['a layout variable given a colour', '.a { --visible-top: #fff }'],
      ['after an @import line', "@import 'x.css'; .a { color: #fff }"],
    ]
    for (const [what, css] of caught) it(what, () => expect(found(css), css).toHaveLength(1))

    const allowed: [what: string, css: string][] = [
      ['variables', '.a { color: var(--text-strong); border: var(--line-w) solid var(--line); background: var( --bg ) }'],
      ['transparent, currentColor, inherit, none', '.a { background: transparent; border-color: currentColor; color: inherit; outline: none }'],
      ['words that only look like colours', '.a { white-space: nowrap; text-decoration: underline; appearance: none; display: grid }'],
      ['an animation or a font with a colour in its name', '.a { animation: gold-flash 1s; font-family: "Arial Black", Tan, sans-serif; animation-name: red }'],
      ['what a transition watches', '.a { transition: background 0.2s, color 0.2s; will-change: background }'],
      ['a grid area', '.a { grid-area: tan; grid-template-areas: "gold silver" }'],
      ['an address and quoted text', ".a { background-image: url('data:image/svg+xml;utf8,<svg fill=\"#fff\"/>'); content: 'white' }"],
      ['a layout variable given a size', 'html { --visible-top: 0px; --text-scale: 1 }'],
      ['sizes and numbers with a # nowhere near them', '.a { margin: 0 auto; inset: 0; z-index: 99 }'],
    ]
    for (const [what, css] of allowed) it(`and leaves alone: ${what}`, () => expect(found(css), css).toEqual([]))

    it('says where', () => {
      expect(found('\n\n@media (min-width: 600px) {\n  .a { color: #fff }\n}')).toEqual(['src/made-up.css:4 @media (min-width: 600px) .a { color: #fff }'])
    })

    it('but not in a rule on the allow-list, and only in that stylesheet', () => {
      const [fixed] = FIXED_COLOURS
      expect(hardCoded(fixed.sheet, `${fixed.selector} { background: #abc }`)).toEqual([])
      expect(hardCoded('made-up.css', `${fixed.selector} { background: #abc }`)).toHaveLength(1)
    })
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
    const defined = new Set([...Object.keys(PALETTE.dark), ...LAYOUT_VARIABLES])
    const unknown = sheets.flatMap((sheet) =>
      [...code(read(sheet)).matchAll(/var\(\s*(--[\w-]+)/g)].filter((m) => !defined.has(m[1])).map((m) => `src/${sheet}: ${m[1]}`),
    )
    expect(unknown).toEqual([])
  })

  it('has no variable that nothing uses', () => {
    const used = new Set(sheets.flatMap((sheet) => [...code(read(sheet)).matchAll(/var\(\s*(--[\w-]+)/g)].map((m) => m[1])))
    // The map's own layers can't read a stylesheet: their code reads the variable off the page
    // instead. Each of these is used by that file and by no stylesheet, and the file must name it.
    for (const [file, names] of Object.entries(READ_BY_THE_MAP)) {
      const source = readFileSync(join(SRC, file), 'utf8')
      for (const name of names) {
        expect(source, `${file} reads ${name}`).toContain(`read('${name}'`)
        expect(used.has(name), `${name} is used by a stylesheet after all: take it off READ_BY_THE_MAP`).toBe(false)
        used.add(name)
      }
    }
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
      // No at-rules: an animation or a font declared here would be there in Dark too. (A rule
      // kept from the oldest browsers by @supports selector() is still a rule of the look.)
      expect(rule.within.filter((at) => !/^@supports selector\(/.test(at)), `sunlight.css:${rule.line}`).toEqual([])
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

  // While the keyboard is up an iPhone can slide the page up under the clock. The app follows the part that
  // shows (src/lib/keyboard-fit.ts, phone-ui.css, CoordSheet.css); a strip left at the top of the page would
  // slide away and leave the clock on the white top bar.
  it('keeps its strip under the phone’s clock while the keyboard is up', () => {
    const strips = sunlight.filter((r) => r.decls.some(([p, v]) => p === 'height' && v === 'env(safe-area-inset-top)'))
    expect(strips.length).toBeGreaterThan(0)
    for (const strip of strips) {
      const value = (property: string) => strip.decls.find(([p]) => p === property)?.[1]
      expect([value('position'), value('top')], strip.selector).toEqual(['fixed', 'var(--visible-top, 0px)'])
      expect(value('background')).toBe('var(--status-bar-bg)')
    }
    // The same variable the app itself moves by.
    const app = rules(read('phone-ui.css')).find((r) => r.selector === 'html.keyboard-open .app')
    expect(app?.decls.find(([p]) => p === 'top')?.[1]).toBe('var(--visible-top)')
    expect(readFileSync(join(SRC, 'lib/keyboard-fit.ts'), 'utf8')).toContain("setProperty('--visible-top'")
  })

  // The page's strip sits just under the camera scanner (z-index 99). Anything that covers the whole screen
  // above that covers the strip too, and would put its white top under the phone's white clock.
  it('gives every screen that covers the strip a strip of its own, unless it keeps its dark look', () => {
    const value = (rule: { decls: [string, string][] }, property: string) => rule.decls.find(([p]) => p === property)?.[1]
    const page = sunlight.find((r) => r.selector === `${SUNLIGHT} body::before`)
    const height = Number(value(page!, 'z-index'))
    expect(height).toBe(99)
    const covers = sheets
      .filter((s) => s !== 'sunlight.css' && s !== 'theme.css')
      .flatMap((sheet) => rules(read(sheet)))
      .filter((r) => value(r, 'position') === 'fixed' && value(r, 'inset') === '0' && Number(value(r, 'z-index')) > height)
      .flatMap((r) => selectors(r.selector))
    // The scanner and a full-screen photo take the Dark block of theme.css whatever the look.
    const keptDark = selectors(DARK_AND_FIXED_SCREENS).filter((s) => s !== ':root')
    expect(keptDark.sort()).toEqual(['.photo-viewer', '.scanner-overlay'])
    const ownStrip = sunlight
      .filter((r) => value(r, 'height') === 'env(safe-area-inset-top)')
      .flatMap((r) => selectors(r.selector))
      .map((s) => s.replace(`${SUNLIGHT} `, '').replace('::before', ''))
    expect(covers.sort()).toEqual(['.notices-sheet', '.photo-viewer', '.qr-send', '.scanner-overlay', '.symbol-picker'])
    expect(covers.filter((s) => !keptDark.includes(s) && !ownStrip.includes(s))).toEqual([])
  })

  // A pin symbol's picture has its own colours; the button under it is ours. Dark shows that button by its
  // fill alone (its border is see-through); on white the fill is the sheet's own white.
  it('gives a pin symbol’s button an edge on white, and the one picked a frame twice as thick', () => {
    const symbols = rules(read('components/symbols.css'))
    for (const button of ['.symbol-quick-btn', '.symbol-tile']) {
      const dark = symbols.find((r) => r.selector === button)
      expect(dark?.decls, button).toEqual(expect.arrayContaining([['border', '2px solid transparent'], ['background', 'var(--bg-row)']]))
      const picked = symbols.find((r) => r.selector === `${button}.selected`)
      expect(picked?.decls, button).toEqual([['border-color', 'var(--selected-line)'], ['background', 'var(--selected-bg-soft)']])
    }
    for (const under of ['--bg', '--bg-sheet']) {
      expect(contrast(parseColour(SUN['--bg-row'])!, parseColour(SUN[under])!), `--bg-row on ${under}`).toBeLessThan(3)
      expect(contrast(parseColour(SUN['--line'])!, parseColour(SUN[under])!), `--line on ${under}`).toBeGreaterThanOrEqual(7)
    }
    expect(contrast(parseColour(SUN['--selected-line'])!, parseColour(SUN['--selected-bg-soft'])!)).toBeGreaterThanOrEqual(7)
    const edge = sunlight.find((r) => r.selector === `${SUNLIGHT} .symbol-quick-btn, ${SUNLIGHT} .symbol-tile`)
    expect(edge?.decls).toEqual([['border-color', 'var(--line)']])
    const picked = sunlight.find((r) => r.selector === `${SUNLIGHT} .symbol-quick-btn.selected, ${SUNLIGHT} .symbol-tile.selected`)
    expect(picked?.decls).toEqual([
      ['border-color', 'var(--selected-line)'],
      ['box-shadow', 'inset 0 0 0 2px var(--selected-line)'],
    ])
  })

  // The tool bar under the map (components/toolbar.css). Dark says what a tool is doing by turning its picture
  // and label yellow; in Sunlight that colour is the same black as every other label.
  it('says what a tool on the bar is doing with a frame, where Dark says it with yellow', () => {
    const bar = rules(read('components/toolbar.css'))
    const decl = (list: Rule[], selector: string, property: string) => list.find((r) => r.selector === selector)?.decls.find(([p]) => p === property)?.[1]
    const yellowWords = bar.filter((r) => r.selector.includes('.bar-btn') && r.decls.some(([p, v]) => p === 'color' && v === 'var(--chrome-state)'))
    expect(yellowWords.flatMap((r) => selectors(r.selector)).sort()).toEqual([
      ".bar-btn[aria-pressed='true']",
      ".bar-btn[data-state='busy']",
      ".bar-btn[data-state='paused']",
      ".bar-btn[data-state='review']",
    ])
    expect(SUN['--chrome-state']).toBe(SUN['--chrome-text'])
    // On: the edge it has in Dark, and as much again inside it.
    expect(decl(bar, '.bar-btn', 'border')).toBe('2px solid transparent')
    expect(decl(bar, ".bar-btn[aria-pressed='true']", 'border-color')).toBe('var(--chrome-state)')
    expect(decl(sunlight, `${SUNLIGHT} .bar-btn[aria-pressed='true']`, 'box-shadow')).toBe('inset 0 0 0 2px var(--chrome-state)')
    // Going on: every state a button can be given, the recording one too (Dark shows that by a red dot alone).
    const going = sunlight.find((r) => r.selector === `${SUNLIGHT} .bar-btn[data-state]`)
    expect(going?.decls).toEqual([
      ['border-color', 'var(--chrome-line)'],
      ['box-shadow', 'inset 0 0 0 3px var(--chrome-on-bg)'],
    ])
    expect(contrast(parseColour(SUN['--chrome-line'])!, parseColour(SUN['--chrome-bg'])!)).toBeGreaterThanOrEqual(7)
    expect(contrast(parseColour(SUN['--chrome-line'])!, parseColour(SUN['--chrome-on-bg'])!)).toBeGreaterThanOrEqual(7)
    // Mark, the filled one: yellow is nearly white, so its edge is what shows it. See-through in Dark (the bar's own colour).
    expect(decl(bar, ".bar-btn[data-ctl='bar-mark']", 'border-color')).toBe('var(--chrome-on)')
    expect(DARK['--chrome-on']).toBe(DARK['--chrome-bg'])
    expect(contrast(parseColour(SUN['--chrome-on'])!, parseColour(SUN['--chrome-bg'])!)).toBeGreaterThanOrEqual(7)
    expect(contrast(parseColour(SUN['--chrome-on'])!, parseColour(SUN['--chrome-on-bg'])!)).toBeGreaterThanOrEqual(7)
    // The red middle of the Track button while it records: a shape, 3:1 on the bar at rest and under a finger.
    expect(decl(bar, ".bar-btn[data-state='recording'] .track-core", 'fill')).toBe('var(--rec-dot)')
    for (const under of ['--chrome-bg', '--chrome-press']) {
      expect(contrast(parseColour(SUN['--rec-dot'])!, parseColour(SUN[under])!), under).toBeGreaterThanOrEqual(3)
    }
    // The bar's edge against the map, upright and on its side: an outline, so as thick as the look's outlines.
    const edges = bar.filter((r) => r.selector === '.tool-bar').flatMap((r) => r.decls.filter(([p, v]) => /^border-(top|right)$/.test(p) && v !== 'none'))
    expect(edges).toEqual([
      ['border-top', 'var(--line-w) solid var(--line-bar)'],
      ['border-right', 'var(--line-w) solid var(--line-bar)'],
    ])
    // The type chosen on the Mark sheet: yellow with a frame twice as thick.
    expect(decl(bar, '.mark-type', 'border')).toBe('2px solid var(--line-sheet-strong)')
    expect(decl(bar, ".mark-type[aria-pressed='true']", 'border-color')).toBe('var(--chrome-on)')
    expect(decl(sunlight, `${SUNLIGHT} .mark-type[aria-pressed='true']`, 'box-shadow')).toBe('inset 0 0 0 2px var(--chrome-on)')
  })

  // Close stays at the foot of a list of tools (More, Track, Go to) with a patch under it that hides the list as
  // it scrolls past (phone-ui.css). The patch starts at the inside of the button's bottom edge, so it lies over
  // that edge: a pixel of grey in Dark, the button's whole black line in Sunlight.
  it('keeps the bottom edge of Close at the foot of a list of tools', () => {
    const phone = rules(read('phone-ui.css'))
    const decl = (list: Rule[], selector: string, property: string) => list.find((r) => r.selector === selector)?.decls.find(([p]) => p === property)?.[1]
    expect(decl(phone, '.tool-sheet .sheet-close-btn', 'position')).toBe('sticky')
    expect(decl(phone, '.tool-sheet .sheet-close-btn::after', 'position')).toBe('absolute')
    expect(decl(phone, '.tool-sheet .sheet-close-btn::after', 'top')).toBe('100%')
    expect(decl(phone, '.tool-sheet .sheet-close-btn::after', 'background')).toBe('var(--bg)')
    // Sunlight: the patch starts one edge lower, clear of the line.
    expect(sunlight.find((r) => r.selector === `${SUNLIGHT} .tool-sheet .sheet-close-btn::after`)?.decls).toEqual([['top', 'calc(100% + var(--line-w))']])
    expect(SUN['--line-w']).toBe('2px')
    expect(contrast(parseColour(SUN['--line-bold'])!, parseColour(SUN['--bg'])!)).toBeGreaterThanOrEqual(7)
  })

  // A sheet is a little see-through in Dark, so the part of it that lies over the tool bar is made solid by a
  // gradient in the sheet's own colour (toolbar.css). In Sunlight a sheet is solid white already: the gradient
  // has to be that same white from end to end, or every sheet has a band across its foot.
  it('leaves no band at the foot of a sheet that lies over the tool bar', () => {
    const feet = sheets
      .filter((s) => s !== 'theme.css')
      .flatMap((sheet) => rules(read(sheet)).map((rule) => ({ sheet, rule })))
      // (The two small pictures of a base map in My Maps are gradients of their own colours: FIXED_COLOURS.)
      .filter(({ sheet, rule }) => rule.decls.some(([, v]) => /gradient\(/.test(v)) && !FIXED_COLOURS.some((f) => f.sheet === sheet && f.selector === rule.selector))
    // Upright (the bar is under a sheet's foot), on its side (under its left edge), and on its side with
    // little height (the bar in two columns, wider under the left edge).
    expect(feet.map(({ sheet, rule }) => `${sheet} ${[...rule.within, rule.selector].join(' ')}`)).toEqual([
      'components/toolbar.css .app .tool-sheet, .app .feature-sheet, .app .layer-panel, .app .offline-sheet',
      'components/toolbar.css @media (max-height: 480px) and (min-width: 560px) .app .tool-sheet, .app .feature-sheet, .app .layer-panel, .app .offline-sheet',
      'components/toolbar.css @media (max-height: 299px) and (min-width: 560px) .app .tool-sheet, .app .feature-sheet, .app .layer-panel, .app .offline-sheet',
    ])
    for (const { rule } of feet) {
      const [property, value] = rule.decls.find(([, v]) => /gradient\(/.test(v))!
      expect(property).toBe('background-image')
      expect([...value.matchAll(/var\((--[\w-]+)\)/g)].map((m) => m[1])).toEqual(['--bg', '--bg-thin'])
    }
    // Dark: the sheet's colour with nothing see-through, thinning to the same colour with nothing of it.
    const sheet = parseColour(DARK['--bg-sheet'])!
    expect(sheet[3]).toBeLessThan(1)
    expect(parseColour(DARK['--bg'])).toEqual([sheet[0], sheet[1], sheet[2], 1])
    expect(parseColour(DARK['--bg-thin'])).toEqual([sheet[0], sheet[1], sheet[2], 0])
    // Sunlight: one white, whatever the sheet.
    expect(parseColour(SUN['--bg'])).toEqual(WHITE)
    expect(parseColour(SUN['--bg-thin'])).toEqual(WHITE)
    const own = feet.flatMap(({ rule }) => selectors(rule.selector).map((one) => one.replace(/^\.app /, '')))
    expect([...new Set(own)].sort()).toEqual(['.feature-sheet', '.layer-panel', '.offline-sheet', '.tool-sheet'])
    for (const selector of new Set(own)) {
      const fill = sheets
        .filter((s) => s !== 'theme.css' && s !== 'sunlight.css')
        .flatMap((s) => rules(read(s)))
        .filter((r) => r.selector === selector && r.within.length === 0)
        .flatMap((r) => r.decls.filter(([p]) => p === 'background'))
        .map(([, v]) => /^var\((--[\w-]+)\)$/.exec(v)?.[1])
      expect(fill.length, selector).toBeGreaterThan(0)
      for (const name of fill) expect(parseColour(SUN[name!]), `${selector} ${name}`).toEqual(WHITE)
    }
  })

  // Fading is fine on a dark page; on white it leaves a pale grey shape nobody can see in the sun.
  it('redraws at full strength what Dark fades', () => {
    const faded = sheets
      .filter((s) => s !== 'sunlight.css')
      .flatMap((sheet) => rules(read(sheet)).map((rule) => ({ sheet, rule })))
      .filter(({ rule }) => rule.within.every((w) => !w.startsWith('@keyframes')))
      .filter(({ rule }) => rule.decls.some(([p, v]) => p === 'opacity' && Number(v) > 0 && Number(v) < 1))
      .map(({ sheet, rule }) => `src/${sheet} ${rule.selector}`)
    // Each is either set back to 1 in sunlight.css or stays faded for the reason given.
    const STAYS_FADED: Record<string, string> = {
      // On the map, inside the position dot, which neither look changes: the cone is fainter while the
      // direction comes from movement (GPS) and not from the compass.
      "src/components/navigation.css .heading-cone[data-source='gps']": 'part of the position marker on the map',
    }
    const full = sunlight.filter((r) => r.decls.some(([p, v]) => p === 'opacity' && v === '1')).flatMap((r) => selectors(r.selector))
    const missed = faded.filter((where) => {
      const selector = where.slice(where.indexOf(' ') + 1)
      const tail = selectors(selector).map((s) => s.split(/\s+/).pop()!)
      return !(where in STAYS_FADED) && !tail.every((last) => full.some((f) => f.endsWith(last) || f.includes(last.replace(/:{1,2}[\w-]+(\([^)]*\))?$/, ''))))
    })
    expect(missed).toEqual([])
    for (const where of Object.keys(STAYS_FADED)) expect(faded, 'STAYS_FADED names a rule that is gone').toContain(where)
  })

  it('draws the navigation pointer with no direction yet as an empty dashed outline, not a faded one', () => {
    const dark = rules(read('components/navigation.css')).find((r) => r.selector === '.nav-pointer.unknown')
    expect(dark?.decls).toEqual([['opacity', '0.3']])
    const outline = sunlight.find((r) => r.selector === `${SUNLIGHT} .nav-pointer.unknown path`)
    expect(outline?.decls).toEqual(
      expect.arrayContaining([
        ['fill', 'none'],
        ['stroke', 'var(--text-disabled)'],
      ]),
    )
    expect(contrast(parseColour(SUN['--text-disabled'])!, parseColour(SUN['--nav-bg'])!)).toBeGreaterThanOrEqual(3)
    // The class, not a style on the element: a style there would win over both looks.
    const panel = readFileSync(join(SRC, 'components/NavPanel.tsx'), 'utf8')
    expect(panel).toContain("className={`nav-pointer${pointer != null ? '' : ' unknown'}`}")
  })

  it('no component fades or colours the interface with a style of its own', () => {
    const scripts = (dir: string): string[] =>
      readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? scripts(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : [],
      )
    const tsx = (dir: string) => scripts(dir).filter((f) => f.endsWith('.tsx'))
    /** Each style={…} of a file, braces matched. */
    const styles = (text: string): string[] => {
      const out: string[] = []
      for (let at = text.indexOf('style={'); at >= 0; at = text.indexOf('style={', at + 1)) {
        let depth = 0
        let end = at + 'style='.length
        do {
          if (text[end] === '{') depth++
          else if (text[end] === '}') depth--
          end++
        } while (depth && end < text.length)
        out.push(text.slice(at, end).replace(/\s+/g, ' '))
      }
      return out
    }
    // A colour that is data (the person's pin, line or layer colour: `spec.color`) is theirs in both looks.
    // One written out here ('#fff', 'red') or a fade belongs in a stylesheet, where each look can have its own.
    const OWN = /\bopacity\s*:|\b(color|background|backgroundColor|borderColor|outlineColor|fill|stroke)\s*:\s*['"`]|['"]--[\w-]+['"]\s*:/
    const found = tsx('.').flatMap((file) =>
      styles(readFileSync(join(SRC, file), 'utf8'))
        .filter((style) => OWN.test(style))
        .map((style) => `src/${file.slice(2)}: ${style}`),
    )
    expect(found).toEqual([])

    // The same for styles written from script: style="…" in a string of HTML (which the page's
    // Content-Security-Policy refuses anyway: a live fire's pop-up is styled in phone-ui.css),
    // element.style, and variables set on the page.
    const FROM_SCRIPT: Record<string, string> = {
      // Never seen: a probe that measures the phone's text size, and the box a copy is made from.
      "src/lib/text-scale.ts: .style.cssText = 'position:absolute;visibility:hidden;font-size:100px;line-height:1;padding:0;border:0'": 'hidden',
      "src/lib/clipboard.ts: .style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;font-size:16px'": 'hidden',
    }
    const written = scripts('.').flatMap((file) => {
      const text = readFileSync(join(SRC, file), 'utf8')
      return [
        ...[...text.matchAll(/style="[^"]*\b(?:color|background|opacity|border|fill|stroke)[^"]*"/g)].map((m) => m[0]),
        // A value written out, not data (a layer's own `style.color` is the person's colour).
        ...[...text.matchAll(/\.style\.(?:cssText|color|background\w*|opacity|border\w*|outline\w*|fill|stroke)\s*=\s*(['"`])(?:(?!\1).)*\1/g)].map((m) => m[0]),
        ...[...text.matchAll(/setProperty\(\s*['"`](--[\w-]+)/g)].filter((m) => !LAYOUT_VARIABLES.includes(m[1])).map((m) => m[0]),
      ].map((what) => `src/${file.slice(2)}: ${what}`)
    })
    expect(written.filter((w) => !(w in FROM_SCRIPT))).toEqual([])
    for (const known of Object.keys(FROM_SCRIPT)) expect(written, 'FROM_SCRIPT names something that is gone').toContain(known)

    // And for a picture drawn as SVG from script (a string of markup, or JSX): a colour written out in it is the
    // same in both looks. Fine for a picture that is meant to be (a pin, a symbol); an icon of the interface
    // takes currentColor or a class, so its look can be set in a stylesheet.
    const NAMED = [...COLOUR_NAMES].join('|')
    const SVG_COLOUR = new RegExp(`\\b(?:fill|stroke|stop-color|flood-color|lighting-color|color)=\\\\?(?:["']|\\{\\s*['"\`])\\s*(?:#[0-9a-f]{3,8}\\b|(?:rgba?|hsla?)\\(|(?:${NAMED})\\b)`, 'i')
    // (The field symbols are not written this way: src/lib/symbol-set builds their markup from its own
    // table of colours, which is data like a pin's colour, the same in files, on paper and on every phone.)
    const DRAWN: Record<string, string> = {
      // The plain pin beside them: a dark edge and a white ring round the pin's own colour, as on the map.
      'src/components/SymbolIcon.tsx': 'the plain pin, drawn as it is on the map',
      // On the map, in the position dot: the cone that shows which way the phone points.
      'src/map/compass-control.ts': 'the heading cone of the position marker on the map',
    }
    const drawn = scripts('.')
      .map((file) => `src/${file.slice(2)}`)
      .filter((file) => SVG_COLOUR.test(readFileSync(join(SRC, '..', file), 'utf8')))
    expect(drawn.filter((file) => !Object.keys(DRAWN).some((known) => file.startsWith(known)))).toEqual([])
    for (const known of Object.keys(DRAWN)) expect(drawn.some((file) => file.startsWith(known)), `DRAWN names ${known}, which draws no colour now`).toBe(true)
    expect(SVG_COLOUR.test('<circle r="9" fill="#111111"/>')).toBe(true)
    expect(SVG_COLOUR.test("<path stroke='white' d='M0 0'/>")).toBe(true)
    expect(SVG_COLOUR.test('<stop offset="0" stop-color=\\"#1da1f2\\"/>')).toBe(true)
    expect(SVG_COLOUR.test("<rect fill={'rgb(0, 0, 0)'} />")).toBe(true)
    expect(SVG_COLOUR.test('<path fill="currentColor" stroke="none"/><rect fill={solid ? "currentColor" : "none"} /><circle fill="${color}"/><g fill="url(#a)"/>')).toBe(false)
    expect(styles('<i style={{ a: { b: 1 } }} /><b style={x ? { opacity: 0.3 } : undefined}>')).toEqual(['style={{ a: { b: 1 } }}', 'style={x ? { opacity: 0.3 } : undefined}'])
    expect(OWN.test('style={x ? { opacity: 0.3 } : undefined}')).toBe(true)
    expect(OWN.test("style={{ background: '#fff' }}")).toBe(true)
    expect(OWN.test('style={{ background: spec.color, borderRadius: 4 }}')).toBe(false)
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

  // The crew app's own pages can write the choice while this page is kept alive behind them
  // (docs/crew-app-handoff.md §12). No `storage` event reaches a page in the same web view, or one that was asleep.
  it('reads the choice again when the page comes back in front', async () => {
    const storage = memoryStorage()
    const theme = await pageLoad(storage)
    const page = fakePage(false)
    const stop = theme.installTheme(page.win)
    const heard: string[] = []
    theme.subscribeThemeChoice(() => heard.push(theme.getThemeChoice()))
    expect([theme.getThemeChoice(), page.look()]).toEqual(['dark', 'dark'])

    storage.setItem('carmanah-maps.guest.theme', 'sunlight') // written elsewhere, no event
    expect(page.look()).toBe('dark')
    ;(page.win.document as { visibilityState: string }).visibilityState = 'hidden'
    page.fire('visibilitychange')
    expect(page.look()).toBe('dark') // not while it is hidden
    ;(page.win.document as { visibilityState: string }).visibilityState = 'visible'
    page.fire('visibilitychange')
    expect([theme.getThemeChoice(), page.look(), page.bar()]).toEqual(['sunlight', 'sunlight', '#ffffff'])
    expect(heard).toEqual(['sunlight']) // the three buttons redraw

    page.fire('visibilitychange') // nothing new: nobody is told again
    expect(heard).toEqual(['sunlight'])

    storage.setItem('carmanah-maps.guest.theme', 'system') // and when the page is brought back from the browser's cache
    page.fire('pageshow')
    expect([theme.getThemeChoice(), page.look()]).toEqual(['system', 'dark'])
    storage.setItem('carmanah-maps.guest.theme', 'nonsense')
    page.fire('pageshow')
    expect([theme.getThemeChoice(), page.look()]).toEqual(['dark', 'dark'])
    expect(heard).toEqual(['sunlight', 'system', 'dark'])

    stop()
    expect(page.listening()).toBe(0)
    storage.setItem('carmanah-maps.guest.theme', 'sunlight')
    page.fire('visibilitychange')
    expect(theme.getThemeChoice()).toBe('dark')
  })

  it('keeps a choice that storage would not take, for as long as the page is open', async () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('full')
      },
    } as unknown as Storage
    const theme = await pageLoad(blocked)
    const page = fakePage(false)
    vi.stubGlobal('window', page.win)
    vi.stubGlobal('document', page.win.document)
    theme.installTheme(page.win)
    theme.setThemeChoice('sunlight')
    page.fire('visibilitychange')
    page.fire('pageshow')
    expect([theme.getThemeChoice(), page.look()]).toEqual(['sunlight', 'sunlight'])

    // Full, but readable: the old word is still in storage, and is not taken for a newer choice.
    const full = memoryStorage()
    full.setItem('carmanah-maps.guest.theme', 'dark')
    const fullButReadable = { ...full, getItem: (k: string) => full.getItem(k), setItem: () => { throw new Error('full') } } as unknown as Storage
    const second = await pageLoad(fullButReadable)
    const page2 = fakePage(false)
    vi.stubGlobal('window', page2.win)
    vi.stubGlobal('document', page2.win.document)
    second.installTheme(page2.win)
    second.setThemeChoice('sunlight')
    page2.fire('visibilitychange')
    expect([second.getThemeChoice(), page2.look()]).toEqual(['sunlight', 'sunlight'])
    // Until another page does write one: that is newer than anything this page holds.
    full.setItem('carmanah-maps.guest.theme', 'system')
    page2.fire('storage', { key: 'carmanah-maps.guest.theme' })
    expect([second.getThemeChoice(), page2.look()]).toEqual(['system', 'dark'])
    page2.fire('visibilitychange')
    expect(second.getThemeChoice()).toBe('system')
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
