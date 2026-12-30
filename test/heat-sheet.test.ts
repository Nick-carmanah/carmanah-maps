// @vitest-environment jsdom
/**
 * What a tapped heat detection opens (src/components/HeatSheet.tsx): what the
 * satellite saw, Navigate and Add to route, and the layer's note. It saves
 * nothing. Nick, 2026-12-29: a heat square isn't marked as a hotspot ("it
 * could get really busy if it marked ever heat detection as a hotspot,
 * especially in a front"); a square's middle can be a couple of hundred metres
 * from the heat, hours old. A crew member who finds the heat marks it with
 * Mark, where they stand. These tests stop a save button coming back unseen.
 *
 * Drawn as the app first draws it (server rendering: no browser needed), as
 * test/reference-pin-sheet.test.ts draws a built-in pin.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import HeatSheet from '../src/components/HeatSheet'
import type { HeatDetection } from '../src/lib/heat/format'
import { HEAT_NOTE_SHORT } from '../src/lib/heat/layer'

// The real hook subscribes to the settings store, which React's server
// renderer can't do; the settings themselves are the real ones.
vi.mock('../src/hooks/useUnitSettings', async () => {
  const { getUnitSettings } = await import('../src/lib/units')
  return { useUnitSettings: () => getUnitSettings() }
})

const NOW = Date.UTC(2026, 6, 20, 12, 0)
const H = 3_600_000
/** A made-up detection. */
const DETECTION: HeatDetection = {
  lon: -121.5,
  lat: 50.5,
  t: NOW - 3 * H,
  sensor: 'viirs',
  sat: 'NOAA-20',
  conf: 'nominal',
  frp: 12.3,
  scanKm: 0.41,
  trackKm: 0.45,
}

const nothing = () => {}
/** What App.tsx passes as `navigation` (useNavTools' pointActions), in its shape. */
const ADD_TO_ROUTE = createElement(
  'div',
  { className: 'sheet-row nav-feature-actions' },
  createElement('button', { className: 'btn', onClick: nothing }, '＋ Add to route'),
)
const draw = (detection: HeatDetection = DETECTION) =>
  renderToStaticMarkup(
    createElement(HeatSheet, {
      detection,
      index: 0,
      source: 'nasa-firms',
      now: NOW,
      navigation: ADD_TO_ROUTE,
      onNavigate: nothing,
      onClose: nothing,
    }),
  )

const decode = (s: string) => s.replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&')
const text = (html: string) => decode(html.replace(/<[^>]+>/g, ''))
const buttons = (html: string) => [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/g)].map((m) => text(m[1]).trim())
/** The buttons in the row that stays in view under the scrolling part. */
const pinned = (html: string) => {
  const from = html.indexOf('<div class="sheet-row read-actions">')
  const to = html.indexOf('<div class="read-footer">')
  expect(from).toBeGreaterThan(0)
  expect(to).toBeGreaterThan(from)
  return buttons(html.slice(from, to))
}

describe('a heat detection’s sheet', () => {
  it('offers no way to save a pin: Navigate is the only button in the row in view', () => {
    const html = draw()
    expect(pinned(html)).toEqual(['🧭 Navigate'])
    // Every button on the sheet, in order: Close, copy the notes' text,
    // Google Maps, Add to route, Navigate. A new one must be added here on purpose.
    expect(buttons(html)).toEqual(['Close', '⧉ Copy', '🌐 View in Google Maps', '＋ Add to route', '🧭 Navigate'])
    expect(text(html)).not.toMatch(/hotspot|Saving…/i)
    // Read-only: nothing to type into.
    expect(html).not.toMatch(/<(input|textarea|select)\b/)
  })

  it('keeps everything else: what was seen, Navigate, Add to route, and the note that the fire is somewhere in the square', () => {
    const html = draw()
    const all = buttons(html)
    expect(all).toContain('🧭 Navigate')
    expect(all).toContain('＋ Add to route')
    const words = text(html)
    expect(words).toContain('Heat detection')
    expect(words).toContain('Heat somewhere inside this square')
    expect(words).toContain("The mark is the square's middle, not the fire.")
    for (const field of ['Seen', 'Age on the map', 'Satellite', 'Confidence', 'Heat given off', 'Source']) {
      expect(html).toContain(`<dt>${field}</dt>`)
    }
    expect(words).toContain('NASA FIRMS')
    expect(html).toContain(`<div class="read-footer">${HEAT_NOTE_SHORT.replace(/'/g, '&#x27;')}</div>`)
  })

  it('is given nothing that saves: the app passes it what it shows, Navigate, Add to route and Close only', () => {
    const app = readFileSync(join(import.meta.dirname, '../src/App.tsx'), 'utf8')
    const at = app.indexOf('<HeatSheet')
    expect(at).toBeGreaterThan(0)
    expect(app.indexOf('<HeatSheet', at + 1)).toBe(-1)
    const element = app.slice(at, app.indexOf('/>', app.indexOf('onClose=', at)) + 2)
    const props = [...element.matchAll(/^\s+([A-Za-z]+)=/gm)].map((m) => m[1])
    expect(props).toEqual(['detection', 'index', 'source', 'now', 'navigation', 'onNavigate', 'onClose'])
  })
})
