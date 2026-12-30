/** The tool bar: nothing from the old Tools menu was lost, and each tool is within two taps. */
import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'
import {
  barSheetShown,
  BAR_BUTTONS,
  downloadBadge,
  downloadNote,
  GOTO_LABELS,
  measureTap,
  MORE_LABELS,
  moreRows,
  tapsTo,
  TOOL_HOMES,
  TRACK_LABELS,
  trackButton,
  trackRows,
  type BarRow,
  type OwnMoreRow,
  type TrackAction,
  type TrackPhase,
} from '../src/lib/toolbar'

/** The Tools menu as it was before the bar (main at 37e33c9), top to bottom, and the Offline map button. */
const OLD_TOOLS = [
  'Drop a pin',
  'Draw and measure',
  'Record GPS track',
  'Stop GPS track',
  'Find by coordinates or name',
  'Plot GPS average',
  'GPS info',
  'View crosshair in Google Maps',
  'Plot photos',
  'Navigate: go to, routes, project a point',
  'Import KML/KMZ, GPX, CSV, shapefile or GeoPDF',
  'Send this area as a map',
  'Profile and settings',
  'Offline (map button)',
]
/** As hooks/useGpsTools.tsx lists them (test/toolbar-ui.test.ts checks these against the hook itself). */
const GPS_TOOLS = ['Plot GPS average', 'GPS info', 'View crosshair in Google Maps', 'Plot photos']

const spy = () => vi.fn<() => void>()
const moreActions = () =>
  Object.fromEntries((Object.keys(MORE_LABELS) as OwnMoreRow[]).map((k) => [k, spy()])) as Record<OwnMoreRow, ReturnType<typeof spy>>
const trackActions = () =>
  Object.fromEntries((Object.keys(TRACK_LABELS) as TrackAction[]).map((k) => [k, spy()])) as Record<TrackAction, ReturnType<typeof spy>>
const more = (download = '') =>
  moreRows({ actions: moreActions(), gpsTools: GPS_TOOLS.map((label) => ({ icon: '•', label, action: vi.fn() })), download, unsaved: false })

describe('the bar', () => {
  it('five buttons: Mark, Measure, Track, Go to, More', () => {
    expect(BAR_BUTTONS.map((b) => b.label)).toEqual(['Mark', 'Measure', 'Track', 'Go to', 'More'])
    expect(BAR_BUTTONS.map((b) => b.id)).toEqual(['mark', 'measure', 'track', 'goto', 'more'])
  })
})

describe('where the Tools menu went', () => {
  it('every old entry has a home', () => {
    expect(TOOL_HOMES.map((h) => h.was)).toEqual(OLD_TOOLS)
  })

  it('each is within two taps of the map', () => {
    for (const home of TOOL_HOMES) expect(tapsTo(home), home.was).toBeLessThanOrEqual(2)
  })

  it('a home on a button the bar has', () => {
    const ids = BAR_BUTTONS.map((b) => b.id)
    for (const home of TOOL_HOMES) expect(ids, home.was).toContain(home.button)
  })

  it('the row named is a row that sheet really has', () => {
    const rowsOf: Record<string, string[]> = {
      more: more().map((r) => r.label),
      // Every phase a track can be in: Stop is there while one runs.
      track: (['recording', 'paused'] as TrackPhase[]).flatMap((p) => trackRows(p, trackActions(), 5).map((r) => r.label)),
      goto: Object.values(GOTO_LABELS),
    }
    for (const home of TOOL_HOMES) if (home.row) expect(rowsOf[home.button], `${home.was} → ${home.button}`).toContain(home.row)
  })

  it('what the buttons do themselves needs no row: measuring, starting a track, the navigation list', () => {
    const direct = TOOL_HOMES.filter((h) => !h.row).map((h) => `${h.was} → ${h.button}`)
    expect(direct).toEqual([
      'Draw and measure → measure',
      'Record GPS track → track',
      'Navigate: go to, routes, project a point → goto',
    ])
  })

  it('pin at a chosen place, Import, Send this area, settings and Offline maps are all in More', () => {
    const labels = more().map((r) => r.label)
    for (const label of ['Pin at a place on the map', 'Offline maps', 'Import KML/KMZ, GPX, CSV, shapefile or GeoPDF', 'Send this area as a map', 'Profile and settings'])
      expect(labels).toContain(label)
  })
})

describe('More', () => {
  it('lists its own rows around the GPS tools, in this order', () => {
    expect(more().map((r) => r.label)).toEqual([
      'Pin at a place on the map',
      'Offline maps',
      ...GPS_TOOLS,
      'Import KML/KMZ, GPX, CSV, shapefile or GeoPDF',
      'Send this area as a map',
      'Profile and settings',
    ])
  })

  it('a GPS tool added to the hook shows up without touching the bar', () => {
    const rows = moreRows({ actions: moreActions(), gpsTools: [{ icon: '🛰', label: 'A new GPS tool', action: vi.fn() }], download: '', unsaved: false })
    expect(rows.map((r) => r.label)).toContain('A new GPS tool')
  })

  it('every row does its own thing', () => {
    const actions = moreActions()
    const gps = GPS_TOOLS.map((label) => ({ icon: '•', label, action: vi.fn() }))
    const rows = moreRows({ actions, gpsTools: gps, download: '', unsaved: false })
    for (const row of rows) row.action()
    for (const fn of Object.values(actions)) expect(fn).toHaveBeenCalledTimes(1)
    for (const tool of gps) expect(tool.action).toHaveBeenCalledTimes(1)
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length)
  })

  it('an offline download in progress is said on the Offline maps row, and only then', () => {
    const note = (rows: BarRow[]) => rows.find((r) => r.key === 'offline')!.note
    expect(note(more(''))).toBeUndefined()
    expect(note(more('45%'))).toBe('Saving a map now: 45%')
    expect(note(more('Waiting'))).toBe('Saving a map: waiting for signal')
    expect(note(more('Saving'))).toBe('Saving a map now')
    // No other row carries a second line: the list has to fit a small phone.
    expect(more('45%').filter((r) => r.note).map((r) => r.key)).toEqual(['offline'])
  })
})

describe('the tag on More while a map is being saved', () => {
  it('a percentage, or one short word: it sits on the corner of a button 60 px wide', () => {
    expect(downloadBadge('')).toBe('')
    expect(downloadBadge('0%')).toBe('0%')
    expect(downloadBadge('45%')).toBe('45%')
    expect(downloadBadge('100%')).toBe('100%')
    expect(downloadBadge('Waiting')).toBe('Wait')
    expect(downloadBadge('Saving')).toBe('0%') // started, nothing counted yet
    for (const status of ['0%', '45%', '100%', 'Waiting', 'Saving']) expect(downloadBadge(status).length).toBeLessThanOrEqual(4)
  })

  it('the Offline maps row says the rest in words', () => {
    expect(downloadNote('')).toBeUndefined()
    expect(downloadNote('45%')).toBe('Saving a map now: 45%')
    expect(downloadNote('Waiting')).toBe('Saving a map: waiting for signal')
    expect(downloadNote('Saving')).toBe('Saving a map now')
  })
})

describe('a tap on Measure', () => {
  it('starts measuring', () => {
    expect(measureTap(false, 0)).toBe('start')
    expect(measureTap(false, 3)).toBe('start') // nothing is being drawn while it is off
  })

  it('stops it again while nothing is drawn', () => {
    expect(measureTap(true, 0)).toBe('stop')
  })

  it('never throws away a drawing that has points', () => {
    for (const points of [1, 2, 3, 40]) expect(measureTap(true, points)).toBe('keep')
  })
})

describe('Track', () => {
  const labels = (phase: TrackPhase, points = 5) => trackRows(phase, trackActions(), points).map((r) => r.label)

  it('rows for each phase', () => {
    expect(labels('idle')).toEqual(['Record a track'])
    expect(labels('recording')).toEqual(['Pause', 'Stop'])
    expect(labels('paused')).toEqual(['Resume', 'Stop'])
    expect(labels('review')).toEqual(['Save track', 'Save as area', 'Discard'])
  })

  it('each row calls its own action', () => {
    for (const phase of ['idle', 'recording', 'paused', 'review'] as TrackPhase[]) {
      const actions = trackActions()
      const rows = trackRows(phase, actions, 5)
      for (const row of rows) row.action()
      for (const row of rows) expect(actions[row.key as TrackAction], `${phase}: ${row.label}`).toHaveBeenCalledTimes(1)
      expect(Object.values(actions).filter((f) => f.mock.calls.length).length).toBe(rows.length)
    }
  })

  it('an area needs three points', () => {
    const area = (n: number) => trackRows('review', trackActions(), n).find((r) => r.key === 'saveArea')!
    expect(area(2)).toMatchObject({ disabled: true, note: 'Needs at least 3 points' })
    expect(area(3).disabled).toBeUndefined()
  })

  it('the button shows a running track without opening anything', () => {
    expect(trackButton('idle', '0:00')).toEqual({ label: 'Track', title: 'Track: record where you walk' })
    expect(trackButton('recording', '12:34')).toMatchObject({ label: '12:34', state: 'recording' })
    expect(trackButton('paused', '12:34')).toMatchObject({ label: 'Paused', state: 'paused' })
    expect(trackButton('review', '12:34')).toMatchObject({ label: 'Save?', state: 'review' })
    for (const phase of ['recording', 'paused', 'review'] as TrackPhase[]) expect(trackButton(phase, '1:00').title).toMatch(/Tap to/)
  })
})

describe('the bar’s sheet that is on screen', () => {
  it('More whatever the track is doing; Track only while there is a track', () => {
    for (const phase of ['idle', 'recording', 'paused', 'review'] as const) {
      expect(barSheetShown('more', phase)).toBe('more')
      expect(barSheetShown(null, phase)).toBeNull()
      expect(barSheetShown('track', phase)).toBe(phase === 'idle' ? null : 'track')
    }
  })

  it('App draws the sheets, and gives Android’s Back its step, by that one answer', () => {
    const app = readFileSync('src/App.tsx', 'utf8')
    expect(app).toContain('const shownBarSheet = barSheetShown(barSheet, track.phase)')
    expect(app).toContain('useBackLayer(shownBarSheet != null, () => setBarSheet(null))')
    expect(app).toContain("{shownBarSheet === 'more' && (")
    expect(app).toContain("{shownBarSheet === 'track' && (")
    // Nothing still asks the stored choice directly.
    expect(app).not.toMatch(/\{barSheet === '(more|track)'/)
    expect(app).not.toContain('useBackLayer(barSheet != null')
    // A sheet that went with its track does not come back with the next one.
    expect(app).toMatch(/if \(barSheet && !shownBarSheet\) setBarSheet\(null\)/)
  })
})

