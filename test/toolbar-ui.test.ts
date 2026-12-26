// @vitest-environment jsdom
/** The bar and its sheets as drawn: the buttons, their live status, and the real lists behind Go to and More. */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import NavSheet from '../src/components/NavSheet'
import ToolBar, { BarSheet } from '../src/components/ToolBar'
import { useGpsTools, type ToolEntry } from '../src/hooks/useGpsTools'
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
    root.render(createElement(ToolBar, { measuring: false, track: 'idle' as TrackPhase, trackElapsed: '0:00', navigating: false, download: '', ...h, ...over })),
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
    const rows = moreRows({ actions: { pin: none, offline: none, import: none, sendArea: none, settings: none }, gpsTools: tools, download: '' })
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
