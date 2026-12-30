// @vitest-environment jsdom
/** The bar and its sheets as drawn: the buttons, their live status, and the real lists behind Go to and More. */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import NavSheet from '../src/components/NavSheet'
import ToolBar, { BarSheet } from '../src/components/ToolBar'
import { useGpsTools, type ToolEntry } from '../src/hooks/useGpsTools'
import { readFileSync } from 'node:fs'
import { GOTO_LABELS, moreRows, TOOL_HOMES, type TrackPhase } from '../src/lib/toolbar'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLElement
const click = (el: Element | null | undefined) => act(() => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const btn = (id: string) => host.querySelector<HTMLButtonElement>(`[data-ctl=bar-${id}]`)!

beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  await new Promise((r) => setTimeout(r, 30))
  host.remove()
})

const handlers = () => ({ onMark: vi.fn(), onMeasure: vi.fn(), onTrack: vi.fn(), onGoTo: vi.fn(), onMore: vi.fn() })
const bar = (over: Partial<Parameters<typeof ToolBar>[0]> = {}) => {
  const h = handlers()
  act(() =>
    root.render(createElement(ToolBar, { measuring: false, track: 'idle' as TrackPhase, trackElapsed: '0:00', navigating: false, download: '', unsaved: false, ...h, ...over })),
  )
  return h
}

describe('the bar as drawn', () => {
  it('five buttons with a label each, in order, and each does its own thing', () => {
    const h = bar()
    const buttons = [...host.querySelectorAll('.tool-bar .bar-btn')]
    expect(buttons.map((b) => b.querySelector('.bar-label')!.textContent)).toEqual(['Mark', 'Measure', 'Track', 'Go to', 'More'])
    for (const b of buttons) expect(b.querySelector('svg'), b.textContent!).not.toBeNull()
    for (const [id, fn] of [['mark', h.onMark], ['measure', h.onMeasure], ['track', h.onTrack], ['goto', h.onGoTo], ['more', h.onMore]] as const) {
      click(btn(id))
      expect(fn).toHaveBeenCalledTimes(1)
    }
  })

  it('every button says what it does to a screen reader', () => {
    bar()
    for (const b of host.querySelectorAll('.bar-btn')) expect(b.getAttribute('aria-label')).toMatch(/\S{3}/)
  })

  it('nothing going on: no status anywhere', () => {
    bar()
    expect(host.querySelectorAll('.bar-badge').length).toBe(0)
    expect(host.querySelectorAll('.bar-btn[data-state]').length).toBe(0)
    expect(btn('measure').getAttribute('aria-pressed')).toBe('false')
  })

  it('measuring shows on its button', () => {
    bar({ measuring: true })
    expect(btn('measure').getAttribute('aria-pressed')).toBe('true')
  })

  it('a recording track shows its time; a paused one says Paused; a stopped one asks to be saved', () => {
    bar({ track: 'recording', trackElapsed: '12:34' })
    expect(btn('track').dataset.state).toBe('recording')
    expect(btn('track').querySelector('.bar-label')!.textContent).toBe('12:34')
    bar({ track: 'paused', trackElapsed: '12:34' })
    expect(btn('track').dataset.state).toBe('paused')
    expect(btn('track').querySelector('.bar-label')!.textContent).toBe('Paused')
    bar({ track: 'review', trackElapsed: '12:34' })
    expect(btn('track').querySelector('.bar-label')!.textContent).toBe('Save?')
  })

  it('navigation under way shows on Go to', () => {
    bar({ navigating: true })
    expect(btn('goto').dataset.state).toBe('busy')
  })

  it('an offline download shows its progress on More, and it is in the button’s name', () => {
    bar({ download: '45%' })
    expect(btn('more').querySelector('.bar-badge')!.textContent).toBe('45%')
    expect(btn('more').getAttribute('aria-label')).toContain('45%')
    bar({ download: '' })
    expect(btn('more').querySelector('.bar-badge')).toBeNull()
  })
})

describe('a sheet the bar opens', () => {
  it('lists its rows; a row runs; a disabled row doesn’t; Close and the backdrop close', () => {
    const run = vi.fn()
    const off = vi.fn()
    const onClose = vi.fn()
    act(() =>
      root.render(
        createElement(BarSheet, {
          title: 'More tools',
          rows: [
            { key: 'a', icon: '📍', label: 'First', action: run },
            { key: 'b', icon: '⬠', label: 'Second', note: 'Needs at least 3 points', disabled: true, action: off },
          ],
          onClose,
        }),
      ),
    )
    const rows = [...host.querySelectorAll<HTMLButtonElement>('.bar-sheet .tool-row')]
    expect(rows.map((r) => r.querySelector('.bar-row-text')!.firstChild!.textContent)).toEqual(['First', 'Second'])
    expect(rows[1].querySelector('small')!.textContent).toBe('Needs at least 3 points')
    expect(host.querySelector('[role=dialog]')!.getAttribute('aria-label')).toBe('More tools')
    click(rows[0])
    expect(run).toHaveBeenCalledTimes(1)
    expect(rows[1].disabled).toBe(true)
    click(host.querySelector('.sheet-close-btn'))
    click(host.querySelector('.sheet-backdrop'))
    expect(onClose).toHaveBeenCalledTimes(2)
    expect(off).not.toHaveBeenCalled()
  })
})

describe('the lists behind the buttons are the real ones', () => {
  it('More shows every GPS tool the hook lists, and the table of old tools names them as the hook does', () => {
    let tools: ToolEntry[] = []
    function Probe() {
      tools = useGpsTools({
        map: null, layers: [], features: [], ensureLayer: () => 'l', createPin() {}, onPlotted() {}, notify() {}, onBeforeTool() {},
      }).tools
      return null
    }
    act(() => root.render(createElement(Probe)))
    const listed = tools.map((t) => t.label)
    expect(listed).toEqual(['Plot GPS average', 'GPS info', 'View crosshair in Google Maps', 'Plot photos'])
    const none = () => {}
    const rows = moreRows({ actions: { pin: none, offline: none, import: none, sendArea: none, settings: none }, gpsTools: tools, download: '', unsaved: false })
    for (const label of listed) {
      expect(rows.map((r) => r.label)).toContain(label)
      expect(TOOL_HOMES.find((h) => h.was === label)).toMatchObject({ button: 'more', row: label })
    }
  })

  it('Go to lists the navigation tools and Find; End navigation only while navigating', () => {
    const none = () => {}
    const sheet = (navigating: boolean) =>
      act(() =>
        root.render(
          createElement(NavSheet, {
            features: [], hiddenLayerIds: new Set<string>(), crosshair: [-123.4, 48.4], from: null, navigating, draftCount: 0,
            onGoCrosshair: none, onGoCoordinates: none, onGoFeature: none, onFollowLine: none, onPlanRoute: none, onProject: none, onEnd: none, onClose: none,
          }),
        ),
      )
    const text = () => [...host.querySelectorAll('.nav-sheet .tool-row')].map((r) => r.textContent!)
    const has = (label: string) => text().some((t) => t.includes(label))
    sheet(false)
    expect(host.querySelector('.nav-sheet')!.getAttribute('aria-label')).toBe('Go to')
    for (const key of ['crosshair', 'find', 'feature', 'route', 'project'] as const) expect(has(GOTO_LABELS[key]), key).toBe(true)
    expect(has(GOTO_LABELS.end)).toBe(false)
    sheet(true)
    expect(has(GOTO_LABELS.end)).toBe(true)
    // Each row the table of old tools sends people to in Go to is on this sheet.
    for (const home of TOOL_HOMES) if (home.button === 'goto' && home.row) expect(has(home.row), home.was).toBe(true)
  })

  it('Find in Go to opens the same search as the coordinate bar', () => {
    const onGoCoordinates = vi.fn()
    const none = () => {}
    act(() =>
      root.render(
        createElement(NavSheet, {
          features: [], hiddenLayerIds: new Set<string>(), crosshair: null, from: null, navigating: false, draftCount: 0,
          onGoCrosshair: none, onGoCoordinates, onGoFeature: none, onFollowLine: none, onPlanRoute: none, onProject: none, onEnd: none, onClose: none,
        }),
      ),
    )
    click([...host.querySelectorAll('.nav-sheet .tool-row')].find((r) => r.textContent!.includes(GOTO_LABELS.find)))
    expect(onGoCoordinates).toHaveBeenCalledTimes(1)
  })
})

describe('a sheet over the bar', () => {
  const css = readFileSync('src/components/toolbar.css', 'utf8')
  // Colours are palette variables (src/theme.css): each has a value in the Dark look and one in Sunlight.
  const theme = readFileSync('src/theme.css', 'utf8')
  const sunlightAt = theme.indexOf("\n:root[data-theme='sunlight'] {")
  const looks = { dark: theme.slice(theme.indexOf('\n:root,\n.scanner-overlay,'), sunlightAt), sunlight: theme.slice(sunlightAt) }
  const themed = (look: keyof typeof looks, name: string) => looks[look].match(new RegExp(`\\n  ${name}: ([^;]+);`))?.[1]
  const SHEETS = '.app .tool-sheet, .app .feature-sheet, .app .layer-panel, .app .offline-sheet'
  /** The solid part's gradient in `block`: which way it runs, how far it is solid, where it has thinned to nothing. */
  const solid = (block: string) => {
    // The selector list one line per sheet in the file: read as one line.
    const joined = block.replace(/,\n\s*/g, ', ')
    const at = joined.indexOf(`${SHEETS} {`)
    expect(at, SHEETS).toBeGreaterThan(-1)
    const rule = joined.slice(at, joined.indexOf('}', at)).replace(/\s+/g, ' ')
    const m = rule.match(
      /background-image: linear-gradient\( to (top|right), var\(--bg\) calc\((\d+)px \+ env\(safe-area-inset-(bottom|left)\)\), var\(--bg-thin\) calc\((\d+)px \+ env\(safe-area-inset-(bottom|left)\)\) \);/,
    )
    expect(m, rule).not.toBeNull()
    return { to: m![1], solidTo: Number(m![2]), inset: m![3], goneAt: Number(m![4]), goneInset: m![5], rule }
  }
  const side = css.indexOf('@media (max-height: 480px) and (min-width: 560px) {\n  .map-container:not(.bar-away) {')
  const px = (decls: string, prop: string) => Number(decls.match(new RegExp(`(?:^|\\s)${prop}: (\\d+)px`))?.[1])
  const rule = (block: string, selector: string) => block.slice(block.indexOf(`${selector} {`), block.indexOf('}', block.indexOf(`${selector} {`)))

  it('upright, a sheet’s foot is solid as deep as the bar and its pad for the home indicator', () => {
    const upright = solid(css.slice(0, side))
    expect(upright.to).toBe('top')
    expect(upright.inset).toBe('bottom')
    expect(upright.goneInset).toBe('bottom')
    // The bar: its edge, its padding above and below, and a button.
    const bar = rule(css, '\n.tool-bar')
    expect(bar).toContain('border-top: var(--line-w) solid')
    expect(themed('dark', '--line-w')).toBe('1px')
    const pad = bar.match(/padding: (\d+)px [^;]*max\((\d+)px, env\(safe-area-inset-bottom\)\)/)!
    const barHeight = 1 + Number(pad[1]) + Number(pad[2]) + px(rule(css, '\n.bar-btn'), 'min-height')
    expect(barHeight).toBe(65)
    expect(upright.solidTo).toBeGreaterThanOrEqual(barHeight)
    // In the Sunlight look the bar's edge is a pixel thicker, and the foot still covers it.
    expect(upright.solidTo).toBeGreaterThanOrEqual(barHeight - 1 + parseFloat(themed('sunlight', '--line-w')!))
    expect(upright.goneAt).toBeGreaterThan(upright.solidTo) // thins out: no edge across the sheet
  })

  it('on its side, the sheet’s left edge is, as wide as the rail', () => {
    const sideways = solid(css.slice(side))
    expect(sideways.to).toBe('right')
    expect(sideways.inset).toBe('left')
    expect(sideways.goneInset).toBe('left')
    const rail = rule(css.slice(side), '\n  .tool-bar').match(/width: calc\((\d+)px \+ env\(safe-area-inset-left\)\)/)!
    expect(sideways.solidTo).toBeGreaterThanOrEqual(Number(rail[1]))
    expect(sideways.goneAt).toBeGreaterThan(sideways.solidTo)
  })

  it('the colour is the sheets’ own, less the see-through', () => {
    // Dark: the sheets' colour with nothing see-through, thinning to the same colour with nothing of it.
    expect(themed('dark', '--bg')).toBe('#1a1a1a')
    expect(themed('dark', '--bg-thin')).toBe('rgba(26, 26, 26, 0)')
    // Sunlight: a sheet is solid white, and so is its foot from end to end (no band across it).
    expect(themed('sunlight', '--bg')).toBe('#fff')
    expect(themed('sunlight', '--bg-thin')).toBe('#fff')
    for (const [file, selector] of [
      ['src/index.css', '\n.tool-sheet'],
      ['src/index.css', '\n.feature-sheet'],
      ['src/index.css', '\n.layer-panel'],
      ['src/components/OfflineMapsSheet.css', '\n.offline-sheet'],
    ]) {
      const fill = rule(readFileSync(file, 'utf8'), selector).match(/background: var\((--[\w-]+)\);/)?.[1]
      expect(fill, selector).toBeDefined()
      expect(themed('dark', fill!), selector).toMatch(/^rgba\(26, 26, 26, 0\.9[78]\)$/)
      expect(themed('sunlight', fill!), selector).toBe('#fff')
    }
  })

  it('every sheet the app opens from the bottom is one of the four kinds', () => {
    // The bar's own sheets, Go to, Layers, a pin, GPS tools, settings, export, a layer, Offline maps, location help.
    const kinds: [string, RegExp][] = [
      ['src/components/ToolBar.tsx', /className="tool-sheet bar-sheet"/],
      ['src/components/NavSheet.tsx', /className="tool-sheet nav-sheet"/],
      ['src/components/LocationHelp.tsx', /className="tool-sheet location-help"/],
      ['src/components/LayerPanel.tsx', /className="layer-panel"/],
      ['src/components/PagePicker.tsx', /className="layer-panel page-picker"/],
      ['src/App.tsx', /className="feature-sheet settings-sheet"/],
      ['src/components/FeatureReadView.tsx', /className="feature-sheet feature-read"/],
      ['src/components/FeatureSheet.tsx', /className="feature-sheet feature-edit"/],
      ['src/components/LayerSheet.tsx', /className="feature-sheet layer-sheet"/],
      ['src/components/ExportSheet.tsx', /className="feature-sheet export-sheet"/],
      ['src/components/GpsInfoPanel.tsx', /className="feature-sheet gps-sheet"/],
      ['src/components/GpsAverageSheet.tsx', /className="feature-sheet gps-sheet"/],
      ['src/components/OfflineMapsSheet.tsx', /className="offline-sheet"/],
    ]
    for (const [file, has] of kinds) expect(readFileSync(file, 'utf8'), file).toMatch(has)
  })
})

describe('the bar standing down the left edge', () => {
  const css = readFileSync('src/components/toolbar.css', 'utf8')
  /** The declarations of `selector` in the first block that opens with `media`. */
  const inMedia = (media: string, selector: string) => {
    const start = css.indexOf(media)
    expect(start, media).toBeGreaterThan(-1)
    const block = css.slice(start, css.indexOf('\n}\n', start))
    const rule = block.match(new RegExp(`\\n  ${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`))
    expect(rule, `${selector} in ${media}`).not.toBeNull()
    return rule![1]
  }
  const px = (decls: string, prop: string) => Number(decls.match(new RegExp(`(?:^|\\s)${prop}: (\\d+)px`))?.[1])
  /** What a button holds: its picture, the gap, the label's line, its padding and its edge (2 px a side). */
  const holds = (media: string) => {
    const btn = inMedia(media, '.bar-btn')
    const pad = btn.match(/padding: (\d+)px 0/)
    return {
      least: px(btn, 'min-height'),
      needs:
        px(inMedia(media, '.bar-btn .icon'), 'height') +
        (Number.isNaN(px(btn, 'gap')) ? 2 : px(btn, 'gap')) +
        (Number.isNaN(px(inMedia(media, '.bar-label'), 'line-height')) ? 16 : px(inMedia(media, '.bar-label'), 'line-height')) +
        2 * (pad ? Number(pad[1]) : 3) +
        4,
    }
  }
  const SIDE = '@media (max-height: 480px) and (min-width: 560px) {\n  .map-container:not(.bar-away) {'
  const SHORT = '@media (max-height: 340px) and (min-width: 560px) {\n  .tool-bar {'

  it('a button never gives way and is as tall as what it holds, so no label is cut', () => {
    expect(inMedia(SIDE, '.bar-btn')).toMatch(/flex: 1 0 auto;/)
    expect(inMedia(SIDE, '.bar-label')).toMatch(/flex: none;/)
    const side = holds(SIDE)
    expect(side.least).toBeGreaterThanOrEqual(side.needs)
    expect(inMedia(SIDE, '.tool-bar')).toMatch(/overflow-y: auto;/) // a short rail scrolls
  })

  it('with little height the buttons are the least a thumb needs, and still hold a whole label', () => {
    const short = holds(SHORT)
    expect(short.least).toBe(44)
    expect(short.least).toBeGreaterThanOrEqual(short.needs)
  })
})

