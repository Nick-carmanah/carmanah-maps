/**
 * Heat detections on the map: what is shown and how (src/map/heat-layers.ts),
 * what is said about it (src/lib/heat/layer.ts), what a tap opens
 * (src/map/tap-target.ts), and the credit. Getting the file: the daily feed
 * (test/heat-daily-feed.test.ts, test/heat-layer-switch.test.ts).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { convertFiles } from '../src/lib/heat/convert'
import { whenLabel } from '../src/lib/feeds/age'
import { FeedRejected } from '../src/lib/feeds/client'
import { HeatFileError, type HeatDetection, type HeatSet } from '../src/lib/heat/format'
import {
  AGE_STEPS,
  ageStep,
  agoText,
  confidenceText,
  detectionNotes,
  frpText,
  HEAT_CREDIT,
  HEAT_NOTE,
  heatNotSaved,
  heatPrintCredit,
  heatProblem,
  heatStatus,
  LANCE_DISCLAIMER_URL,
  localTimeText,
  satelliteText,
  squareText,
  thinnedText,
} from '../src/lib/heat/layer'
import { netError } from '../src/lib/net'
import { attributionLines } from '../src/lib/send-area'
import { formatDistance } from '../src/lib/units'
import {
  addHeatLayers,
  HEAT_COLOURS_DEFAULT,
  HEAT_LAYER_IDS,
  HEAT_POINTS_SOURCE,
  HEAT_SQUARES_SOURCE,
  heatSquares,
  setHeatData,
  HEAT_MAX_SQUARES,
  HEAT_SQUARE_ZOOM,
  HEAT_TAP_LAYERS,
  heatLayerSpecs,
  heatPointData,
  heatSquareData,
  squareRing,
} from '../src/map/heat-layers'
import { distanceM as geodesicDistance } from '../src/lib/geodesic'
import { pickTap, pickTapTarget, tapKind, tapRank } from '../src/map/tap-target'

const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures/heat', name), 'utf8')
const NOW = Date.UTC(2026, 6, 20, 12, 0)
const H = 3_600_000
const { set: SET } = convertFiles([fixture('firms-viirs.csv'), fixture('firms-modis.csv')], { madeAt: NOW })
const metres = (m: number) => formatDistance(m, { distance: 'metric' } as never)

const det = (over: Partial<HeatDetection> = {}): HeatDetection => ({
  lon: -121.5,
  lat: 50.5,
  t: NOW - H,
  sensor: 'viirs',
  sat: 'NOAA-20',
  conf: 'nominal',
  frp: 12.3,
  scanKm: 0.41,
  trackKm: 0.45,
  ...over,
})

describe('age: four steps, never colour alone', () => {
  it('puts a detection in its step by how old it is now, and leaves out what is older than 5 days', () => {
    expect([0, 11.9, 12, 23.9, 24, 47.9, 48, 119.9, 120, 500].map((h) => ageStep(NOW - h * H, NOW))).toEqual([0, 0, 1, 1, 2, 2, 3, 3, -1, -1])
    // A detection a little ahead of the phone's clock is new, not lost.
    expect(ageStep(NOW + 10 * 60_000, NOW)).toBe(0)
  })

  it('gives each step its own size, and the newest a white middle, so the age shows without colour', () => {
    const radii = AGE_STEPS.map((s) => s.radius)
    expect(radii).toEqual([...radii].sort((a, b) => b - a))
    expect(new Set(radii).size).toBe(4)
    expect(AGE_STEPS.map((s) => s.core)).toEqual([true, false, false, false])
    // Up close: the square gets fainter as it ages, and the oldest has a dashed edge.
    expect(AGE_STEPS.map((s) => s.fillOpacity)).toEqual([...AGE_STEPS.map((s) => s.fillOpacity)].sort((a, b) => b - a))
    expect(AGE_STEPS.map((s) => s.dashed)).toEqual([false, false, false, true])
    expect(AGE_STEPS.map((s) => s.label)).toEqual(['Last 12 hours', '12 to 24 hours ago', '1 to 2 days ago', '2 to 5 days ago'])
  })

  it('says how long ago in words', () => {
    expect([0, 0.4 * H, 25 * 60_000, 5 * H, 47 * H, 50 * H].map((ago) => agoText(NOW - ago, NOW))).toEqual([
      'just now',
      '24 min ago',
      '25 min ago',
      '5 h ago',
      '47 h ago',
      '2 days ago',
    ])
  })

  it('says the local time, with its zone', () => {
    expect(localTimeText(Date.UTC(2026, 8, 23, 10, 28), 'en-CA', 'America/Vancouver')).toMatch(/Wed.*Sep.*23.*3:28.*PDT/)
    expect(localTimeText(Date.UTC(2026, 8, 23, 10, 28), 'en-CA', 'America/Edmonton')).toMatch(/4:28.*MDT/)
  })
})

describe('one detection, in plain words', () => {
  it('says the fire is somewhere inside the square, and how big the square is', () => {
    expect(squareText(det(), metres)).toBe(
      "Heat somewhere inside this square, about 410 m by 450 m. The mark is the square's middle, not the fire.",
    )
    expect(squareText(det({ scanKm: 0.38, trackKm: 0.37 }), metres)).toMatch(/^Heat somewhere inside this square, about 375 m across\./)
    // A source that doesn't give the size: the sensor's own.
    expect(squareText(det({ scanKm: null, trackKm: null }), metres)).toMatch(/about 375 m across/)
    expect(squareText(det({ sensor: 'modis', scanKm: null, trackKm: null }), metres)).toMatch(/about 1.00 km across/)
  })

  it('names the satellite, the confidence and the heat', () => {
    expect(satelliteText(det())).toBe('VIIRS on NOAA-20')
    expect(satelliteText(det({ sensor: 'modis', sat: null }))).toBe('MODIS')
    expect(confidenceText('high')).toMatch(/^High/)
    expect(confidenceText('low')).toMatch(/may be something else/)
    expect(confidenceText(null)).toBe('Not given by this source')
    expect([frpText(57.6), frpText(4.44), frpText(null)]).toEqual(['58 MW', '4.4 MW', null])
  })

  it('writes the notes of a pin made from it: what, when, by which satellite, and that the fire is inside the square', () => {
    const notes = detectionNotes(det({ t: Date.UTC(2026, 6, 20, 9, 48) }), 'nasa-firms', metres)
    expect(notes).toContain('Satellite heat detection (NASA FIRMS), seen 2026-07-20 09:48 UTC by VIIRS on NOAA-20.')
    expect(notes).toContain('Heat somewhere inside this square')
    expect(notes).toContain('Confidence: nominal.')
    expect(notes).toContain('Fire radiative power: 12 MW.')
  })
})

describe('what the layer says', () => {
  it('has the note people need: not live, a few passes a day, cloud and smoke, not all wildfire, no mark isn’t no fire', () => {
    const note = HEAT_NOTE.join(' ')
    for (const words of ['Not live', 'a few times a day', 'Cloud and thick smoke hide heat', "aren't wildfire", "No mark doesn't mean no fire", 'not to make tactical calls']) {
      expect(note).toContain(words)
    }
  })

  it('says how old the set on the phone is, and how many are shown', () => {
    expect(heatStatus(null, NOW)).toEqual({ line: 'No heat data on this phone yet', warn: false, shown: 0 })
    expect(heatStatus(null, NOW, { reading: true })).toEqual({ line: 'Reading the heat kept on this phone…', warn: false, shown: 0 })
    expect(heatStatus(SET, NOW + 2 * H)).toEqual({ line: 'Updated 2 h ago · 8 shown', warn: false, shown: 8 })
    expect(heatStatus(SET, NOW, { refreshing: true }).line).toBe('Updating…')
  })

  it('says "updated" as of the daily job’s last look at NASA’s files, not when the detections were first fetched', () => {
    // The same detections all afternoon: the day file stays as it was, the job checks hourly.
    const checked = { ...SET, checkedAt: NOW + 5 * H }
    expect(heatStatus(checked, NOW + 5 * H + 20 * 60_000).line).toBe('Updated 20 min ago · 8 shown')
    expect(heatPrintCredit(checked)).toContain('as of 2026-07-20 17:00 UTC.')
    // Old by the last check, not by the first fetch.
    expect(heatStatus(checked, NOW + 26 * H).warn).toBe(false)
    expect(heatStatus(checked, NOW + 30 * H).line).toMatch(/^Old: updated 25 h ago/)
  })

  it('with the layer off, nothing is on the map: the row says off, and how old the heat is once read; never "shown"', () => {
    expect(heatStatus(null, NOW, { off: true })).toEqual({ line: 'Off · satellite heat, from NASA', warn: false, shown: 0 })
    expect(heatStatus(SET, NOW + 5 * 60_000, { off: true })).toEqual({ line: 'Off · updated 5 min ago', warn: false, shown: 0 })
  })

  it('says only what the phone holds: since when the data run, not "the last 5 days", when it holds less', () => {
    // One day file: from the start of the day before.
    const oneDay = { ...SET, hours: 30, covers: { from: NOW - 30 * H, gaps: [] } }
    expect(heatStatus({ ...oneDay, detections: [] }, NOW + H).line).toBe(`Updated 1 h ago · no heat seen since ${whenLabel(NOW - 30 * H)}`)
    expect(heatStatus(oneDay, NOW + H).line).toBe(`Updated 1 h ago · 8 shown, data from ${whenLabel(NOW - 30 * H)}`)
    expect(heatStatus(oneDay, NOW + H).warn).toBe(false)
    // Five days of it: as before.
    expect(heatStatus({ ...SET, detections: [], covers: { from: NOW - 120 * H, gaps: [] } }, NOW + H).line).toBe('Updated 1 h ago · no heat seen in the last 5 days')
  })

  it('says a gap no copy covers, in the warning colour: heat then has no mark', () => {
    const gap = { from: NOW - 50 * H, to: NOW - 37 * H }
    const status = heatStatus({ ...SET, covers: { from: NOW - 120 * H, gaps: [gap] } }, NOW + H)
    expect(status.line).toBe(`Updated 1 h ago · 8 shown · no data ${whenLabel(gap.from)} to ${whenLabel(gap.to)}`)
    expect(status.warn).toBe(true)
  })

  it('"in the last 5 days" is never said with a gap: "no heat seen" only since the gap, the gap still said', () => {
    // Last updated on the 23rd, today's file came, the days between didn't.
    const gap = { from: NOW - 69 * H, to: NOW - 12 * H }
    const held = { ...SET, detections: [], covers: { from: NOW - 120 * H, gaps: [gap] } }
    const status = heatStatus(held, NOW + 13 * 60_000)
    expect(status.line).not.toContain('in the last 5 days')
    expect(status.line).toBe(`Updated 13 min ago · no heat seen since ${whenLabel(gap.to)} · no data ${whenLabel(gap.from)} to ${whenLabel(gap.to)}`)
    expect(status.warn).toBe(true)
    // Old, with a gap: from the gap's end to the last check.
    expect(heatStatus(held, NOW + 30 * H).line).toMatch(new RegExp(`^Old: updated 30 h ago · no heat seen ${whenLabel(gap.to)} to ${whenLabel(NOW)} · no data `))
  })

  it('a copy 4 days old with nothing left: "no heat seen" only over the time it looked at, never "the last 5 days"', () => {
    const line = heatStatus({ ...SET, detections: [] }, NOW + 4 * 24 * H).line
    expect(line).toBe(`Old: updated 4 days ago · no heat seen ${whenLabel(NOW - 24 * H)} to ${whenLabel(NOW)}. Tap ↻ with signal.`)
  })

  it('a printed map says what it holds too', () => {
    const gap = { from: NOW - 50 * H, to: NOW - 37 * H }
    const held = { ...SET, covers: { from: NOW - 72 * H, gaps: [gap] } }
    expect(heatPrintCredit(held, {}, NOW + H)).toBe(
      'Heat detections: NASA FIRMS, as of 2026-07-20 12:00 UTC (data from 07-17 12:00, no data 07-18 10:00 to 07-18 23:00). Each square is the satellite pixel that saw heat. Not for tactical decisions.',
    )
    // The full 5 days: as before.
    expect(heatPrintCredit(SET, {}, NOW + H)).toBe(heatPrintCredit(SET))
  })

  it('with the phone’s clock set back: copies dated after it aren’t shown and it says to check the date; a check "later" than the clock is given as a time, not "just now"', () => {
    expect(heatStatus(null, NOW, { clockBehind: true })).toEqual({
      line: "Some are dated after this phone's clock and aren't shown: check its date and time.",
      warn: true,
      shown: 0,
    })
    expect(heatStatus(SET, NOW + 3 * H, { clockBehind: true }).line).toBe(
      "Some are dated after this phone's clock and aren't shown: check its date and time · 8 older shown, updated 3 h ago.",
    )
    const ahead = heatStatus({ ...SET, checkedAt: NOW + 5 * H }, NOW)
    expect(ahead.line).not.toMatch(/just now/)
    expect(ahead.line).toBe(`Updated on ${whenLabel(NOW + 5 * H)} · 8 shown`)
  })

  it('says when it is old, and when it is too old to show anything', () => {
    // A day and a half later: the oldest ones have passed 5 days.
    const old = heatStatus(SET, NOW + 36 * H)
    expect(old.warn).toBe(true)
    expect(old.line).toBe('Old: updated 36 h ago · 7 shown. Tap ↻ with signal.')
    const gone = heatStatus(SET, NOW + 6 * 24 * H)
    expect(gone).toEqual({ line: 'Nothing to show: updated 6 days ago, older than 5 days. Tap ↻ with signal.', warn: true, shown: 0 })
    expect(heatStatus({ ...SET, detections: [] }, NOW).line).toBe('Updated just now · no heat seen in the last 5 days')
  })

  it('says on the row itself, in the warning colour, when the file was cut to the newest: no mark mustn’t read as no heat', () => {
    const cut = { ...SET, thinned: 'oldest' as const, found: 300_000 }
    expect(heatStatus(cut, NOW + H)).toEqual({
      line: "Updated 1 h ago · 8 shown · only the newest 8 of 300,000: older heat isn't shown",
      warn: true,
      shown: 8,
    })
    expect(heatStatus(cut, NOW + 30 * H).line).toMatch(/^Old: .* only the newest 8 of 300,000: older heat isn't shown\. Tap ↻/)
    // Only repeats of one spot left out: every place with heat still has its mark.
    expect(heatStatus({ ...SET, thinned: 'repeats', found: 20 }, NOW).warn).toBe(false)
  })

  it('says when some were left out to keep the file small', () => {
    expect(thinnedText(SET)).toBeNull()
    expect(thinnedText({ ...SET, thinned: 'repeats', found: 211_865 })).toBe(
      'A busy few days: where a spot was seen more than once, only the newest is shown (8 of 211,865 detections kept).',
    )
    expect(thinnedText({ ...SET, thinned: 'oldest', found: 300_000 })).toMatch(/only the newest are shown.*there may still have been heat earlier/)
  })

  it('says why it couldn’t update, and whether a saved set is still on the map', () => {
    expect(heatProblem(netError('offline', 'x'), NOW - 3 * H, NOW)).toBe(
      "Couldn't update heat detections: there is no signal. Showing the ones saved 3 h ago.",
    )
    expect(heatProblem(netError('no-answer', 'x'), null, NOW)).toMatch(/^Couldn't load heat detections: the signal is too weak.*None are saved on this phone yet/)
    expect(heatProblem(netError('server', 'x', 503), null, NOW)).toMatch(/the server isn't working right now/)
    expect(heatProblem(new HeatFileError('The heat detections file is from a newer version of the app.'), null, NOW)).toMatch(
      /^Couldn't load heat detections: the heat detections file is from a newer version of the app\. None/,
    )
  })

  it('a server with no heat detections yet: says so, not "isn’t working", and not to wait for signal', () => {
    expect(heatProblem(netError('server', 'The fire data server answered 404', 404), null, NOW)).toBe(
      "Couldn't load heat detections: the server doesn't have them yet. None are saved on this phone yet.",
    )
  })

  it('a copy that wasn’t taken: plain words, never the console’s (sizes, checksums)', () => {
    const big = new FeedRejected('the 2026-07-21 file is over the 16777216 bytes this app takes')
    expect(heatProblem(big, NOW - H, NOW)).toBe("Couldn't update heat detections: what came from the server couldn't be used. Showing the ones saved 1 h ago.")
    const newer = new FeedRejected("the 2026-07-21 file's data is broken", undefined, { cause: new HeatFileError('The heat detections file is from a newer version of the app. Update the app to read it.') })
    expect(heatProblem(newer, NOW - H, NOW)).toMatch(/: the heat detections file is from a newer version of the app\. Update the app to read it\. Showing/)
    expect(heatProblem(new FeedRejected('x', 'NASA was down.'), NOW - H, NOW)).toMatch(/: NASA was down\. Showing/)
  })

  it('a saved copy dated after the phone’s clock: given as its time, not "just now"; one the phone couldn’t keep: said', () => {
    expect(heatProblem(netError('offline', 'x'), NOW + 5 * H, NOW)).toBe(`Couldn't update heat detections: there is no signal. Showing the ones saved on ${whenLabel(NOW + 5 * H)}.`)
    expect(heatNotSaved()).toBe("Heat detections updated, but this phone couldn't save them: it may be full. They're shown until the app closes.")
  })
})

describe('the credit', () => {
  it('NASA FIRMS: "NASA FIRMS", linked, with the LANCE disclaimer', () => {
    expect(HEAT_CREDIT['nasa-firms'].replace(/<[^>]+>/g, '')).toBe('Heat detections: NASA FIRMS (disclaimer)')
    expect(HEAT_CREDIT['nasa-firms']).toContain(`href="${LANCE_DISCLAIMER_URL}"`)
  })

  it('NRCan CWFIS: the citation CWFIS asks for and the Open Government Licence – Canada, linked', () => {
    const text = HEAT_CREDIT['nrcan-cwfis'].replace(/<[^>]+>/g, '')
    expect(text).toContain(
      'Canadian Forest Service. Canadian Wildland Fire Information System (CWFIS), Natural Resources Canada, Canadian Forest Service, Northern Forestry Centre, Edmonton, Alberta.',
    )
    expect(text).toContain('Contains information licensed under the Open Government Licence – Canada')
    expect(HEAT_CREDIT['nrcan-cwfis']).toContain('href="https://open.canada.ca/en/open-government-licence-canada"')
  })

  it('goes on both of the map’s heat sources, which are hidden with nothing to show', () => {
    const src = readFileSync(join(import.meta.dirname, '../src/map/heat-layers.ts'), 'utf8')
    expect(src).toContain("map.addSource(HEAT_POINTS_SOURCE, { type: 'geojson', data: EMPTY, attribution: credit })")
    expect(src).toContain("map.addSource(HEAT_SQUARES_SOURCE, { type: 'geojson', data: EMPTY, attribution: credit })")
    expect(src).toContain('setHeatVisible(map, shownCount(set, now) > 0)')
  })

  it('is printed on a sent map with the time the set is from', () => {
    expect(heatPrintCredit(SET)).toBe(
      'Heat detections: NASA FIRMS, as of 2026-07-20 12:00 UTC. Each square is the satellite pixel that saw heat. Not for tactical decisions.',
    )
    const lines = attributionLines({ features: { type: 'FeatureCollection', features: [] }, liveFires: null, heat: { set: SET, at: NOW } })
    expect(lines[lines.length - 1]).toBe(heatPrintCredit(SET))
    expect(heatPrintCredit(SET)).not.toMatch(/only the newest/)
    expect(attributionLines({ features: { type: 'FeatureCollection', features: [] }, liveFires: null }).join(' ')).not.toContain('Heat')
    expect(heatPrintCredit({ ...SET, source: 'nrcan-cwfis' })).toContain('Open Government Licence – Canada')
  })
})

describe('on the map', () => {
  it('draws one mark per detection, the newest last (on top), with its place in the set and when it was seen', () => {
    const fc = heatPointData(SET)
    expect(fc.features).toHaveLength(8)
    expect(fc.features[fc.features.length - 1].properties).toEqual({ i: 0, t: SET.detections[0].t / 60_000 })
    expect(fc.features[0].properties).toEqual({ i: 7, t: SET.detections[7].t / 60_000 })
    expect(heatPointData(null).features).toEqual([])
  })

  /** What a layer's style makes of a detection seen `ago` before the clock: [shown, colour, radius]. */
  const styled = (ago: number) => {
    const specs = heatLayerSpecs(HEAT_COLOURS_DEFAULT, NOW)
    const pt = specs.find((s) => s.id === 'heat-pt') as { filter: unknown[]; paint: Record<string, unknown> }
    const t = (NOW - ago) / 60_000
    const age = NOW / 60_000 - t
    // The style's own expressions, worked by hand: ['<', age, 7200] and ['step', age, v0, 720, v1, …].
    const [, , limit] = pt.filter as [string, unknown, number]
    const step = (expr: unknown[]) => {
      const [, , first, ...rest] = expr as [string, unknown, unknown, ...unknown[]]
      let v = first
      for (let k = 0; k < rest.length; k += 2) if (age >= (rest[k] as number)) v = rest[k + 1]
      return v
    }
    return [age < limit, step(pt.paint['circle-color'] as unknown[])]
  }

  it('works out each mark’s age from the clock: newer marks red, then orange, yellow and grey; gone after 5 days', () => {
    expect(styled(H)).toEqual([true, '#ef4444'])
    expect(styled(13 * H)).toEqual([true, '#f97316'])
    expect(styled(30 * H)).toEqual([true, '#facc15'])
    expect(styled(100 * H)).toEqual([true, '#a8a29e'])
    expect(styled(121 * H)[0]).toBe(false)
    // Ahead of the phone's clock: new.
    expect(styled(-10 * 60_000)).toEqual([true, '#ef4444'])
  })

  it('draws up close the square the satellite saw, its own size, around the reported middle', () => {
    const ring = squareRing(det())
    expect(ring).toHaveLength(5)
    expect(ring[0]).toEqual(ring[4])
    const ew = geodesicDistance(ring[0], ring[1])
    const ns = geodesicDistance(ring[1], ring[2])
    expect(ew).toBeGreaterThan(405)
    expect(ew).toBeLessThan(415)
    expect(ns).toBeGreaterThan(445)
    expect(ns).toBeLessThan(455)
    // MODIS with no size given: 1 km.
    const modis = squareRing(det({ sensor: 'modis', scanKm: null, trackKm: null }))
    expect(geodesicDistance(modis[0], modis[1])).toBeGreaterThan(990)
    expect(geodesicDistance(modis[0], modis[1])).toBeLessThan(1010)
  })

  it('makes squares only for what is in view, newest on top, at most HEAT_MAX_SQUARES', () => {
    const near = heatSquareData(SET, NOW, [-121.6, 50.4, -121.4, 50.6])
    expect(near.features.map((f) => f.properties!.i)).toEqual([7, 6, 3, 2, 1])
    expect(near.features[near.features.length - 1].properties).toEqual({ i: 1, t: SET.detections[1].t / 60_000, ago: '2 h' })
    // Three days on, the two oldest there are past 5 days: no squares.
    expect(heatSquareData(SET, NOW + 3 * 24 * H, [-121.6, 50.4, -121.4, 50.6]).features.map((f) => f.properties!.i)).toEqual([3, 2, 1])
    expect(heatSquareData(SET, NOW, [-121.6, 50.4, -121.4, 50.6], 2).features.map((f) => f.properties!.i)).toEqual([2, 1])
    expect(heatSquareData(SET, NOW, [0, 0, 1, 1]).features).toEqual([])
    expect(HEAT_MAX_SQUARES).toBe(20_000)
  })

  it('shows marks zoomed out and squares from HEAT_SQUARE_ZOOM in, with a white ring under a dark edge', () => {
    const specs = heatLayerSpecs(HEAT_COLOURS_DEFAULT, NOW)
    const byId = Object.fromEntries(specs.map((s) => [s.id, s]))
    for (const id of ['heat-pt-halo', 'heat-pt', 'heat-pt-core']) expect(byId[id].maxzoom).toBe(HEAT_SQUARE_ZOOM)
    for (const id of ['heat-sq-fill', 'heat-sq-halo', 'heat-sq-line', 'heat-sq-line-old']) expect(byId[id].minzoom).toBe(HEAT_SQUARE_ZOOM)
    // The ring is drawn under the mark, the white middle over it.
    const order = specs.map((s) => s.id)
    expect(order.indexOf('heat-pt-halo')).toBeLessThan(order.indexOf('heat-pt'))
    expect(order.indexOf('heat-pt')).toBeLessThan(order.indexOf('heat-pt-core'))
    expect(order.indexOf('heat-sq-halo')).toBeLessThan(order.indexOf('heat-sq-line'))
    expect(JSON.stringify(byId['heat-sq-line-old'])).toContain('line-dasharray')
    expect(HEAT_LAYER_IDS).toEqual(order)
    // The printed map's are its own.
    expect(heatLayerSpecs(HEAT_COLOURS_DEFAULT, NOW, 'print-').every((s) => s.id.startsWith('print-heat-') && 'source' in s && String(s.source).startsWith('print-heat-'))).toBe(true)
  })

  it('says on a printed map what it left out: a file cut to its newest, or squares past the most one map draws', () => {
    const cut = { ...SET, thinned: 'oldest' as const, found: 300_000 }
    expect(heatPrintCredit(cut)).toBe(
      'Heat detections: NASA FIRMS, as of 2026-07-20 12:00 UTC, only the newest 8 of 300,000: there may have been heat where there is no square. Each square is the satellite pixel that saw heat. Not for tactical decisions.',
    )
    expect(heatPrintCredit(SET, { squaresCapped: true })).toContain('as of 2026-07-20 12:00 UTC, only the newest 20,000 squares drawn here.')
    const lines = attributionLines({ features: { type: 'FeatureCollection', features: [] }, liveFires: null, heat: { set: cut, at: NOW } }, { heatSquaresCapped: true })
    expect(lines[lines.length - 1]).toMatch(/only the newest 8 of 300,000: .*; only the newest 20,000 squares drawn here\./)
    // A file cut only of repeats loses no place: nothing to say.
    expect(heatPrintCredit({ ...SET, thinned: 'repeats', found: 20 })).toBe(heatPrintCredit(SET))
  })

  it('knows when there were more squares than it draws', () => {
    const all = [-121.6, 50.4, -121.4, 50.6] as [number, number, number, number]
    expect(heatSquares(SET, NOW, all).capped).toBe(false)
    const two = heatSquares(SET, NOW, all, 2)
    expect(two.capped).toBe(true)
    expect(two.data.features.map((f) => f.properties!.i)).toEqual([2, 1])
    expect(heatSquares(SET, NOW, all, 5).capped).toBe(false)
  })

  it('takes its colours from src/theme.css', () => {
    const theme = readFileSync(join(import.meta.dirname, '../src/theme.css'), 'utf8')
    AGE_STEPS.forEach((s, i) => expect(theme).toContain(`--heat-${s.key}: ${HEAT_COLOURS_DEFAULT.steps[i]};`))
    expect(theme).toContain(`--heat-edge: ${HEAT_COLOURS_DEFAULT.edge};`)
    expect(theme).toContain(`--heat-halo: ${HEAT_COLOURS_DEFAULT.halo};`)
  })
})

describe('on a map, as time passes', () => {
  /** Just enough of a MapLibre map to count what is sent to it. */
  function fakeMap(zoom = 8) {
    const sources = new Map<string, { attribution?: string; data: unknown; sent: number }>()
    const layers = new Map<string, { visibility?: string; filter?: unknown; paint: Record<string, unknown> }>()
    const map = {
      getSource: (id: string) => {
        const src = sources.get(id)
        return (
          src && {
            setData: (data: unknown) => {
              src.data = data
              src.sent++
            },
          }
        )
      },
      addSource: (id: string, spec: { attribution?: string; data: unknown }) => void sources.set(id, { ...spec, sent: 0 }),
      removeSource: (id: string) => void sources.delete(id),
      getLayer: (id: string) => layers.get(id),
      addLayer: (spec: { id: string; filter?: unknown; paint?: Record<string, unknown> }) => void layers.set(spec.id, { filter: spec.filter, paint: { ...spec.paint } }),
      removeLayer: (id: string) => void layers.delete(id),
      setLayoutProperty: (id: string, _name: string, value: string) => void (layers.get(id)!.visibility = value),
      setFilter: (id: string, filter: unknown) => void (layers.get(id)!.filter = filter),
      setPaintProperty: (id: string, name: string, value: unknown) => void (layers.get(id)!.paint[name] = value),
      getZoom: () => zoom,
      getBounds: () => ({ getWest: () => -122, getEast: () => -121, getSouth: () => 50, getNorth: () => 51 }),
    }
    return { map: map as unknown as Parameters<typeof setHeatData>[0], sources, layers }
  }

  it('sends the points to the map once per set, and only re-ages them as the clock moves', () => {
    const { map, sources, layers } = fakeMap()
    addHeatLayers(map, NOW)
    expect(layers.get('heat-pt')!.visibility).toBe('none')
    setHeatData(map, SET, NOW)
    expect(sources.get(HEAT_POINTS_SOURCE)!.sent).toBe(1)
    expect(layers.get('heat-pt')!.visibility).toBe('visible')
    const filterThen = JSON.stringify(layers.get('heat-pt')!.filter)
    setHeatData(map, SET, NOW + 5 * 60_000)
    setHeatData(map, SET, NOW + 10 * 60_000)
    expect(sources.get(HEAT_POINTS_SOURCE)!.sent).toBe(1)
    expect(JSON.stringify(layers.get('heat-pt')!.filter)).not.toBe(filterThen)
    // A new set goes to the map.
    setHeatData(map, { ...SET }, NOW + 10 * 60_000)
    expect(sources.get(HEAT_POINTS_SOURCE)!.sent).toBe(2)
  })

  it('hides the layers, and so the credit, with nothing to show: off, or all older than 5 days', () => {
    const { map, layers } = fakeMap()
    addHeatLayers(map, NOW)
    setHeatData(map, SET, NOW)
    setHeatData(map, SET, NOW + 6 * 24 * H)
    expect(layers.get('heat-pt')!.visibility).toBe('none')
    setHeatData(map, null, NOW)
    expect(HEAT_LAYER_IDS.every((id) => layers.get(id)!.visibility === 'none')).toBe(true)
  })

  it('credits the set’s own source, and changes the credit when the source does', () => {
    const { map, sources } = fakeMap()
    addHeatLayers(map, NOW)
    setHeatData(map, SET, NOW)
    expect(sources.get(HEAT_POINTS_SOURCE)!.attribution).toBe(HEAT_CREDIT['nasa-firms'])
    setHeatData(map, { ...SET, source: 'nrcan-cwfis' }, NOW)
    expect(sources.get(HEAT_POINTS_SOURCE)!.attribution).toBe(HEAT_CREDIT['nrcan-cwfis'])
    expect(sources.get(HEAT_SQUARES_SOURCE)!.attribution).toBe(HEAT_CREDIT['nrcan-cwfis'])
  })

  it('makes squares only when zoomed in', () => {
    const out = fakeMap(8)
    addHeatLayers(out.map, NOW)
    setHeatData(out.map, SET, NOW)
    expect((out.sources.get(HEAT_SQUARES_SOURCE)!.data as { features: unknown[] }).features).toEqual([])
    const close = fakeMap(12)
    addHeatLayers(close.map, NOW)
    setHeatData(close.map, SET, NOW)
    expect((close.sources.get(HEAT_SQUARES_SOURCE)!.data as { features: unknown[] }).features.length).toBeGreaterThan(0)
  })
})

describe('a tap', () => {
  const hits = (...layerIds: string[]) => layerIds.map((id) => ({ layer: { id } }))
  /** Found beside the finger, `px` away (the map's square around a tap found them: in reach). */
  const nearby = (hs: { layer: { id: string } }[], px = 8) => hs.map((hit) => ({ hit, px }))
  const opened = (...layerIds: string[]) => pickTapTarget(hits(...layerIds))?.layer.id

  it('opens a heat detection’s details', () => {
    for (const id of HEAT_TAP_LAYERS) expect(tapKind(id)).toBe('heat')
    expect(tapRank('heat-sq-label')).toBeNull()
    for (const id of ['heat-pt-halo', 'heat-pt-core', 'heat-sq-halo', 'heat-sq-line']) expect(tapRank(id), id).toBeNull()
  })

  it('opens a detection inside one of the person’s areas, under a line, or inside a fire’s perimeter', () => {
    expect(opened('uf-fill', 'heat-sq-fill')).toBe('heat-sq-fill')
    expect(opened('uf-line', 'heat-pt')).toBe('heat-pt')
    expect(opened('live-perim-fill', 'heat-pt')).toBe('heat-pt')
  })

  it('leaves the person’s own pins, built-in pins and a fire’s point to win over the heat around them', () => {
    expect(opened('heat-pt', 'uf-sym')).toBe('uf-sym')
    expect(opened('heat-sq-fill', 'ref-pts')).toBe('ref-pts')
    expect(opened('heat-pt', 'live-pts')).toBe('live-pts')
  })

  describe('a finger’s width off a heat mark', () => {
    /** What opens for a tap with `under` under the finger and a heat mark beside it. */
    const beside = (...under: string[]) => pickTap(hits(...under), () => nearby(hits('heat-pt')))?.layer.id
    /** The same with no heat mark within the allowance. */
    const noHeatNear = (...under: string[]) => pickTap(hits(...under), () => [])?.layer.id

    it('nothing that opens under the finger: the heat mark', () => {
      expect(beside()).toBe('heat-pt')
    })
    it('only the base map under the finger: the heat mark', () => {
      expect(beside('roads', 'water', 'grid-lines')).toBe('heat-pt')
    })
    it('one of the person’s own lines under the finger, a saved track included: the line', () => {
      expect(beside('uf-line')).toBe('uf-line')
    })
    it('the drawn edge of one of the person’s areas under the finger: the area', () => {
      // On the edge the map finds the area's outline (uf-line) above its fill.
      expect(beside('uf-line', 'uf-fill')).toBe('uf-line')
    })
    it('the inside of one of the person’s areas under the finger: the heat mark', () => {
      expect(beside('uf-fill')).toBe('heat-pt')
    })
    it('a live fire’s perimeter under the finger, inside: the heat mark', () => {
      expect(beside('live-perim-fill')).toBe('heat-pt')
    })
    it('a live fire’s perimeter under the finger, on its edge: the heat mark', () => {
      expect(beside('live-perim-line', 'live-perim-fill')).toBe('heat-pt')
    })
    it('the inside of an area within a fire’s perimeter: the heat mark', () => {
      expect(beside('uf-fill', 'live-perim-fill')).toBe('heat-pt')
    })
    it('the person’s own pin under the finger: the pin', () => {
      expect(beside('uf-sym')).toBe('uf-sym')
      expect(beside('uf-pts', 'uf-fill')).toBe('uf-pts')
    })
    it('a built-in pin under the finger: the built-in pin', () => {
      expect(beside('ref-sym')).toBe('ref-sym')
      expect(beside('ref-pts', 'live-perim-fill')).toBe('ref-pts')
    })
    it('a live fire’s point under the finger: the fire', () => {
      expect(beside('live-pts', 'live-perim-fill')).toBe('live-pts')
    })
    it('no heat mark within the allowance: whatever is under the finger, by the usual order', () => {
      expect(noHeatNear('uf-fill')).toBe('uf-fill')
      expect(noHeatNear('live-perim-fill')).toBe('live-perim-fill')
      expect(noHeatNear('uf-line', 'uf-fill')).toBe('uf-line')
      expect(noHeatNear('roads')).toBeUndefined()
      expect(noHeatNear()).toBeUndefined()
    })
    it('a tap right on a heat mark: the usual order', () => {
      expect(pickTap(hits('heat-pt', 'uf-fill'), () => [])?.layer.id).toBe('heat-pt')
      expect(pickTap(hits('heat-sq-fill', 'uf-line'), () => [])?.layer.id).toBe('heat-sq-fill')
      expect(pickTap(hits('heat-pt', 'live-pts'), () => [])?.layer.id).toBe('live-pts')
      expect(pickTap(hits('heat-pt', 'uf-sym'), () => [])?.layer.id).toBe('uf-sym')
    })
    it('asks the map for heat near the finger only when it is needed', () => {
      let asked = 0
      const near = () => {
        asked++
        return nearby(hits('heat-pt'))
      }
      pickTap(hits('uf-line'), near)
      pickTap(hits('ref-sym'), near)
      expect(asked).toBe(0)
      pickTap(hits('uf-fill'), near)
      expect(asked).toBe(1)
    })
    it('is how the map takes a tap', () => {
      const view = readFileSync(join(import.meta.dirname, '../src/map/MapView.tsx'), 'utf8')
      expect(view).toContain('pickTap(map.queryRenderedFeatures(e.point), () => nearTap(map, e.point))')
    })
  })
})

describe('with nowhere to get them from', () => {
  it('isn’t offered at all: no row in Layers, nothing on the map', () => {
    const app = readFileSync(join(import.meta.dirname, '../src/App.tsx'), 'utf8')
    expect(app).toMatch(/heat=\{\s*heat\.configured && \(/)
    const hook = readFileSync(join(import.meta.dirname, '../src/hooks/useHeatDetections.ts'), 'utf8')
    // Configured = the feeds' bucket (or the test site's own copy) is set: a phone can't fetch NASA's files itself.
    expect(hook).toContain('const configured = feedAvailable(heatSource as FeedSource<unknown, unknown>)')
    expect(hook).toContain("const [enabled, setEnabled] = useState(() => configured && localStorage.getItem(ENABLED_KEY) === '1')")
  })
})

// A set shaped as the app keeps it, for the type checker.
export const _typed: HeatSet = SET
