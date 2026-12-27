/**
 * Heat detections: the converter (src/lib/heat/convert.ts) and the file it
 * writes (src/lib/heat/format.ts). The fixtures in test/fixtures/heat are
 * made up, in the shape of NASA FIRMS's and NRCan CWFIS's own files.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  confidenceOf,
  convertFiles,
  cwfisTime,
  firmsTime,
  inputKind,
  MAX_INPUT_BYTES,
  readSourceFile,
  satelliteName,
  splitCsvLine,
  thin,
} from '../src/lib/heat/convert'
import {
  BC_WITH_MARGIN,
  decodeHeatFile,
  encodeHeatFile,
  HEAT_FORMAT,
  HeatFileError,
  MAX_AGE_HOURS,
  MAX_DETECTIONS,
  MAX_FILE_BYTES,
  type HeatDetection,
  type HeatSet,
} from '../src/lib/heat/format'

const ROOT = join(import.meta.dirname, '..')
const fixture = (name: string) => readFileSync(join(import.meta.dirname, 'fixtures/heat', name), 'utf8')
const NOW = Date.UTC(2026, 6, 20, 12, 0)
const VIIRS = fixture('firms-viirs.csv')
const MODIS = fixture('firms-modis.csv')
const CWFIS = fixture('cwfis-daily.csv')

const at = (iso: string) => Date.parse(iso)

describe('reading the sources’ files', () => {
  it('knows each source by its first line, whatever the spacing and case', () => {
    expect(inputKind(splitCsvLine(VIIRS.split('\n')[0]))).toBe('firms-viirs')
    expect(inputKind(splitCsvLine(MODIS.split('\n')[0]))).toBe('firms-modis')
    expect(inputKind(splitCsvLine(CWFIS.split('\r\n')[0]))).toBe('cwfis')
    expect(inputKind(['LATITUDE', ' longitude', 'ACQ_DATE', 'acq_time', 'bright_ti4'])).toBe('firms-viirs')
    // Anything else is refused, not guessed at.
    expect(inputKind(['name', 'lat', 'lon'])).toBeNull()
    expect(inputKind(['latitude', 'longitude', 'acq_date', 'acq_time'])).toBeNull()
    expect(() => readSourceFile('<html><body>Not found</body></html>', { madeAt: NOW })).toThrow(/isn't a NASA FIRMS or NRCan CWFIS/)
  })

  it('reads FIRMS’s times as UTC, with or without the leading zero', () => {
    expect(firmsTime('2026-07-20', '0948')).toBe(at('2026-07-20T09:48:00Z'))
    expect(firmsTime('2026-07-20', '450')).toBe(at('2026-07-20T04:50:00Z'))
    expect(firmsTime('2026-07-20', '5')).toBe(at('2026-07-20T00:05:00Z'))
    for (const [d, t] of [['2026-07-20', '2500'], ['2026-07-20', '1260'], ['2026-13-40', '0948'], ['20260720', '0948'], ['2026-07-20', 'ab']]) {
      expect(firmsTime(d, t), `${d} ${t}`).toBeNull()
    }
  })

  it('reads CWFIS’s times as UTC', () => {
    expect(cwfisTime('2026-07-15 09:23:00')).toBe(at('2026-07-15T09:23:00Z'))
    expect(cwfisTime(' 2026-07-15 09:23')).toBe(at('2026-07-15T09:23:00Z'))
    expect(cwfisTime('15/07/2026')).toBeNull()
  })

  it('names the satellites as people know them', () => {
    expect(['N', 'N20', 'N21', 'A', 'T', 'S-NPP', 'NOAA-20', 'Aqua', '1'].map(satelliteName)).toEqual([
      'Suomi NPP',
      'NOAA-20',
      'NOAA-21',
      'Aqua',
      'Terra',
      'Suomi NPP',
      'NOAA-20',
      'Aqua',
      'NOAA-20',
    ])
    expect(satelliteName('')).toBeNull()
    expect(satelliteName('constructor')).toBeNull()
  })

  it('puts confidence in three classes: VIIRS as written, MODIS’s percent as its user guide does', () => {
    expect(['l', 'n', 'h', 'low', 'nominal', 'HIGH'].map(confidenceOf)).toEqual(['low', 'nominal', 'high', 'low', 'nominal', 'high'])
    expect(['0', '29', '30', '79', '80', '100'].map(confidenceOf)).toEqual(['low', 'low', 'nominal', 'nominal', 'high', 'high'])
    expect(['', '101', '-5', 'maybe'].map(confidenceOf)).toEqual([null, null, null, null])
  })

  it('splits quoted fields properly, and a quote that never closes ends at the line’s end', () => {
    expect(splitCsvLine('a,"b,c",d')).toEqual(['a', 'b,c', 'd'])
    expect(splitCsvLine('a,"say ""hi""",d')).toEqual(['a', 'say "hi"', 'd'])
    expect(splitCsvLine('a,"never closed,d')).toEqual(['a', 'never closed,d'])
  })
})

describe('converting', () => {
  it('keeps BC plus the margin and the last 5 days, and counts what it left out', () => {
    const { set, counts } = convertFiles([VIIRS, MODIS], { madeAt: NOW })
    expect(counts).toEqual({ rows: 13, bad: 3, outside: 1, tooOld: 1, tooNew: 0, repeated: 0, otherSensor: 0 })
    expect(set.source).toBe('nasa-firms')
    expect(set.hours).toBe(MAX_AGE_HOURS)
    expect(set.bbox).toEqual(BC_WITH_MARGIN)
    expect(set.found).toBe(8)
    expect(set.thinned).toBe('none')
    // Newest first.
    expect(set.detections.map((d) => new Date(d.t).toISOString().slice(5, 16))).toEqual([
      '07-20T11:05',
      '07-20T09:48',
      '07-20T04:50',
      '07-19T21:30',
      '07-19T20:10',
      '07-19T20:10',
      '07-18T10:00',
      '07-16T20:00',
    ])
  })

  it('keeps what the layer shows: time, satellite, confidence, heat and the pixel’s size', () => {
    const { set } = convertFiles([VIIRS, MODIS], { madeAt: NOW })
    expect(set.detections[1]).toEqual({
      lon: -121.50001,
      lat: 50.50001,
      t: at('2026-07-20T09:48:00Z'),
      sensor: 'viirs',
      sat: 'NOAA-20',
      conf: 'high',
      frp: 57.6,
      scanKm: 0.41,
      trackKm: 0.45,
    })
    expect(set.detections[2]).toMatchObject({ sensor: 'modis', sat: 'Aqua', conf: 'high', frp: 98.5, scanKm: 1.3, trackKm: 1.1 })
    expect(set.detections.filter((d) => d.sat === 'Terra')[0]).toMatchObject({ conf: 'nominal' })
  })

  it('reads CWFIS’s daily files, spaces after commas and Windows line ends included; it doesn’t say the satellite or confidence', () => {
    const { set, counts } = convertFiles([CWFIS], { madeAt: NOW })
    expect(set.source).toBe('nrcan-cwfis')
    expect(counts).toMatchObject({ rows: 4, outside: 1, otherSensor: 1, bad: 0 })
    expect(set.detections).toEqual([
      { lon: -121.5, lat: 50.5, t: at('2026-07-20T09:48:00Z'), sensor: 'viirs', sat: null, conf: null, frp: null, scanKm: null, trackKm: null },
      { lon: -122, lat: 51, t: at('2026-07-20T04:50:00Z'), sensor: 'modis', sat: null, conf: null, frp: null, scanKm: null, trackKm: null },
    ])
  })

  it('reads CWFIS’s yearly archive, which has the satellite and the heat', () => {
    const archive = 'rep_date,satellite,sensor,source,lat,lon,frp\n2026-07-20 10:28:00,NOAA-20,VIIRS-I,NASA,58.1,-120.2,5.3\n'
    expect(convertFiles([archive], { madeAt: NOW }).set.detections[0]).toMatchObject({ sat: 'NOAA-20', frp: 5.3, sensor: 'viirs' })
  })

  it('takes the same detection once when two files overlap (FIRMS’s Canada and USA files)', () => {
    const { set, counts } = convertFiles([VIIRS, VIIRS], { madeAt: NOW })
    expect(counts.repeated).toBe(5)
    expect(set.found).toBe(5)
  })

  it('doesn’t mix two sources: the map credits one', () => {
    expect(() => convertFiles([VIIRS, CWFIS], { madeAt: NOW })).toThrow(/two different sources/)
    expect(() => convertFiles([], { madeAt: NOW })).toThrow(/No files/)
  })

  it('leaves out a detection later than the file’s own time by more than an hour (a clock gone wrong)', () => {
    const { counts } = convertFiles([VIIRS], { madeAt: Date.UTC(2026, 6, 20, 8, 0) })
    // 09:48 and 11:05 are later than 08:00 + 1 h.
    expect(counts.tooNew).toBe(2)
  })

  it('takes another window and another area when asked', () => {
    const { set } = convertFiles([VIIRS, MODIS], { madeAt: NOW, hours: 24, bbox: [-122, 50, -121, 51] })
    expect(set.detections.map((d) => d.lat)).toEqual([50.50001, 50.49, 50.504])
  })

  it('refuses a file bigger than it reads', () => {
    expect(MAX_INPUT_BYTES).toBe(256 * 1024 * 1024)
    const big = { length: MAX_INPUT_BYTES + 1 } as unknown as string
    expect(() => readSourceFile(big, { madeAt: NOW })).toThrow(/too big/)
  })

  it('skips hostile rows and keeps going: huge numbers, impossible places, a negative heat, a pixel 50 km wide', () => {
    const head = VIIRS.split('\n')[0]
    const rows = [
      '1e400,-121,330,0.4,0.4,2026-07-20,0948,N20,high,2.0NRT,290,20,D',
      '95,-121,330,0.4,0.4,2026-07-20,0948,N20,high,2.0NRT,290,20,D',
      '50.5,-200,330,0.4,0.4,2026-07-20,0948,N20,high,2.0NRT,290,20,D',
      '50.5,-121.5,330,50,0.4,2026-07-20,0948,N20,high,2.0NRT,290,-3,D',
      '50.5,-121.5',
      '',
      '50.7,-121.7,330,0.4,0.4,2026-07-20,0948,<script>,"high",2.0NRT,290,20,D',
    ]
    const { set, counts } = convertFiles([[head, ...rows].join('\n')], { madeAt: NOW })
    expect(counts.bad).toBe(4)
    expect(set.detections).toHaveLength(2)
    // A pixel size or a heat that makes no sense is left out, not the row.
    expect(set.detections.find((d) => d.lat === 50.5)).toMatchObject({ scanKm: null, frp: null })
    // A satellite it doesn't know is "not said".
    expect(set.detections.find((d) => d.lat === 50.7)).toMatchObject({ sat: null, conf: 'high' })
  })
})

describe('keeping the file small on a bad week', () => {
  const at0 = Date.UTC(2026, 6, 20, 0, 0)
  const det = (lon: number, lat: number, minutes: number): HeatDetection => ({
    lon,
    lat,
    t: at0 - minutes * 60_000,
    sensor: 'viirs',
    sat: 'NOAA-20',
    conf: 'nominal',
    frp: 1,
    scanKm: 0.4,
    trackKm: 0.4,
  })

  it('keeps all when there are few enough', () => {
    const list = [det(-120, 55, 0), det(-120, 55, 60)]
    expect(thin(list, 2)).toEqual({ kept: list, thinned: 'none' })
  })

  it('first keeps only the newest detection of a spot seen more than once', () => {
    // The same spot (within a pixel) seen three times, and two other spots.
    const list = [det(-120, 55, 0), det(-120.001, 55.001, 60), det(-120.5, 55, 90), det(-120, 55, 120), det(-121, 56, 200)]
    const { kept, thinned } = thin(list, 4)
    expect(thinned).toBe('repeats')
    expect(kept.map((d) => d.t)).toEqual([list[0].t, list[2].t, list[4].t])
  })

  it('then the newest, if that is still too many', () => {
    const list = [0, 1, 2, 3, 4].map((i) => det(-120 - i, 55, i * 60))
    const { kept, thinned } = thin(list, 3)
    expect(thinned).toBe('oldest')
    expect(kept).toEqual(list.slice(0, 3))
  })

  it('caps the file at MAX_DETECTIONS by default', () => {
    expect(MAX_DETECTIONS).toBe(100_000)
  })
})

describe('the file the phone reads', () => {
  const { set } = convertFiles([VIIRS, MODIS], { madeAt: NOW })

  it('comes back as it went, to the 11 m and the minute it keeps', () => {
    const text = encodeHeatFile(set)
    const back = decodeHeatFile(text)
    expect(back.skipped).toBe(0)
    expect(back.set).toMatchObject({ source: 'nasa-firms', madeAt: NOW, hours: 120, bbox: BC_WITH_MARGIN, found: 8, thinned: 'none' })
    expect(back.set.detections).toHaveLength(8)
    back.set.detections.forEach((d, i) => {
      const was = set.detections[i]
      expect(d.lon).toBeCloseTo(was.lon, 4)
      expect(d.lat).toBeCloseTo(was.lat, 4)
      expect({ ...d, lon: 0, lat: 0 }).toEqual({ ...was, lon: 0, lat: 0 })
    })
  })

  it('is plain JSON with a row to a line, and names its format and version', () => {
    const text = encodeHeatFile(set)
    const json = JSON.parse(text)
    expect(json.format).toBe(HEAT_FORMAT)
    expect(json.version).toBe(1)
    expect(json.sats.sort()).toEqual(['Aqua', 'NOAA-20', 'NOAA-21', 'Terra'])
    expect(text.split('\n').length).toBe(set.detections.length + 3)
  })

  it('writes an empty set too', () => {
    const empty: HeatSet = { ...set, detections: [], found: 0 }
    expect(decodeHeatFile(encodeHeatFile(empty)).set.detections).toEqual([])
  })
})

describe('reading the file on the phone: it is untrusted', () => {
  const { set } = convertFiles([VIIRS, MODIS], { madeAt: NOW })
  const json = () => JSON.parse(encodeHeatFile(set)) as Record<string, unknown> & { rows: unknown[][] }

  it('refuses what isn’t one, in plain words', () => {
    for (const bad of ['', 'not json', '[]', '{"format":"something else"}', JSON.stringify({ ...json(), version: 0 })]) {
      expect(() => decodeHeatFile(bad), bad.slice(0, 30)).toThrow(HeatFileError)
    }
    expect(() => decodeHeatFile(JSON.stringify({ ...json(), version: 2 }))).toThrow(/newer version of the app/)
    expect(() => decodeHeatFile(JSON.stringify({ ...json(), source: 'someone-else' }))).toThrow(/where it came from/)
    expect(() => decodeHeatFile(JSON.stringify({ ...json(), madeAt: 'yesterday' }))).toThrow(/when it was made/)
    expect(() => decodeHeatFile(JSON.stringify({ ...json(), rows: 'lots' }))).toThrow(HeatFileError)
    expect(() => decodeHeatFile(JSON.stringify({ ...json(), t0: 1.5 }))).toThrow(HeatFileError)
  })

  it('refuses a file bigger than it reads', () => {
    expect(() => decodeHeatFile(' '.repeat(MAX_FILE_BYTES + 1))).toThrow(/too big/)
  })

  it('skips rows that make no sense, and keeps the rest', () => {
    const file = json()
    const good = file.rows.length
    const t = file.rows[0][2] as number
    file.rows.push(
      [200, 50, t, 0, 0, 1, 1, 0.4, 0.4], // no such longitude
      [-121, 50, t + 0.5, 0, 0, 1, 1, 0.4, 0.4], // half a minute
      [-121, 50, t, 7, 0, 1, 1, 0.4, 0.4], // no such sensor
      [-121, 50, t, 0, 99, 1, 1, 0.4, 0.4], // no such satellite
      [-121, 50, t, 0, 0, 5, 1, 0.4, 0.4], // no such confidence
      [-121, 50, t, 0, 0, 1, -1, 0.4, 0.4], // negative heat
      [-121, 50, t, 0, 0, 1, 1, 80, 0.4], // an 80 km pixel
      [-121, 50, t, 0, 0, 1, 1, 0.4, '0.4'], // a word, not a number
      [-121, 50, t + 60 * 24 * 40, 0, 0, 1, 1, 0.4, 0.4], // weeks after the file
      [-121, 50, -1e6, 0, 0, 1, 1, 0.4, 0.4], // long before the window
      'a row?' as unknown as unknown[],
      [-121, 50],
    )
    const { set: back, skipped } = decodeHeatFile(JSON.stringify(file))
    expect(skipped).toBe(12)
    expect(back.detections).toHaveLength(good)
  })

  it('takes a missing satellite, confidence, heat or size as "not said"', () => {
    const file = json()
    file.rows = [[-121, 50, file.rows[0][2], 1, -1, -1, null, null, null]]
    expect(decodeHeatFile(JSON.stringify(file)).set.detections[0]).toMatchObject({ sat: null, conf: null, frp: null, scanKm: null, sensor: 'modis' })
  })

  it('keeps a satellite’s name only if it looks like one', () => {
    const file = json()
    file.sats = ['<img src=x onerror=alert(1)>', 'NOAA-20']
    file.rows = [
      [-121, 50, file.rows[0][2], 0, 0, 1, null, null, null],
      [-121, 50, file.rows[0][2], 0, 1, 1, null, null, null],
    ]
    expect(decodeHeatFile(JSON.stringify(file)).set.detections.map((d) => d.sat)).toEqual([null, 'NOAA-20'])
  })

  it('keeps at most MAX_DETECTIONS, the newest, and says the oldest were left out', () => {
    const file = json()
    const row = file.rows[0]
    file.rows = Array.from({ length: MAX_DETECTIONS + 10 }, () => row)
    const { set: back } = decodeHeatFile(JSON.stringify(file))
    expect(back.detections).toHaveLength(MAX_DETECTIONS)
    expect(back.thinned).toBe('oldest')
  })

  it('keeps the newest of a file too big and in any order, and calls it cut even if the file said only repeats were left out', () => {
    const file = json()
    const [newest] = file.rows
    const t = newest[2] as number
    // The oldest first: 10 more than are kept, an hour older than the newest, then the newest.
    file.rows = [...Array.from({ length: MAX_DETECTIONS + 10 }, (_, k) => [-121 - (k % 1000) * 0.001, 50, t - 60, 0, 0, 1, null, null, null]), newest]
    file.thinned = 'repeats'
    file.found = 5
    const { set: back } = decodeHeatFile(JSON.stringify(file))
    expect(back.detections).toHaveLength(MAX_DETECTIONS)
    expect(back.detections[0].t).toBe((file.t0 as number) * 60_000 + t * 60_000)
    expect(back.thinned).toBe('oldest')
    expect(back.found).toBe(MAX_DETECTIONS + 11)
  })

  it('refuses a file dated in the future by more than a day, or before there were such satellites, or at the edge of time', () => {
    const at = (madeAt: string) => () => decodeHeatFile(JSON.stringify({ ...json(), madeAt }), NOW)
    expect(at(new Date(NOW + 25 * 3_600_000).toISOString())).toThrow(/dated in the future\. Check the phone's date and time/)
    expect(at(new Date(NOW + 23 * 3_600_000).toISOString())).not.toThrow()
    expect(at('2001-01-01T00:00:00Z')).toThrow(/doesn't say when it was made/)
    expect(at('+275760-09-13T00:00:00.000Z')).toThrow(HeatFileError)
    expect(at('-271821-04-20T00:00:00.000Z')).toThrow(HeatFileError)
    expect(at('2026-07-20T12:00:00Z'.padEnd(60, ' '))).toThrow(/doesn't say when it was made/)
  })

  it('skips a row more than an hour later than the file says it was made', () => {
    const file = json()
    const t = file.rows[0][2] as number
    const made = (Date.parse(file.madeAt as string) / 60_000) - (file.t0 as number)
    file.rows = [
      [-121, 50, made + 59, 0, 0, 1, null, null, null],
      [-121, 50, made + 61, 0, 0, 1, null, null, null],
      [-121, 50, t, 0, 0, 1, null, null, null],
    ]
    const { set: back, skipped } = decodeHeatFile(JSON.stringify(file), NOW)
    expect(skipped).toBe(1)
    expect(back.detections).toHaveLength(2)
  })

  it('puts the detections newest first, whatever order the file had them in', () => {
    const file = json()
    file.rows.reverse()
    const back = decodeHeatFile(JSON.stringify(file)).set.detections.map((d) => d.t)
    expect(back).toEqual([...back].sort((a, b) => b - a))
  })

  it('takes an area or a window that makes no sense as the usual one', () => {
    const back = decodeHeatFile(JSON.stringify({ ...json(), bbox: [10, 10, 5, 5], hours: -3 })).set
    expect(back.bbox).toEqual(BC_WITH_MARGIN)
    expect(back.hours).toBe(MAX_AGE_HOURS)
  })
})

describe('the command', () => {
  it('converts files by hand and says what it kept', () => {
    const dir = mkdtempSync(join(tmpdir(), 'heat-'))
    try {
      const out = join(dir, 'heat.json')
      const said = execFileSync(
        process.execPath,
        [
          join(ROOT, 'scripts/heat/convert.ts'),
          '--now',
          new Date(NOW).toISOString(),
          '--out',
          out,
          join(import.meta.dirname, 'fixtures/heat/firms-viirs.csv'),
          join(import.meta.dirname, 'fixtures/heat/firms-modis.csv'),
        ],
        { encoding: 'utf8' },
      )
      expect(said).toContain('Rows read: 13')
      expect(said).toContain('In the window: 8. Kept: 8 (all)')
      expect(decodeHeatFile(readFileSync(out, 'utf8')).set.detections).toHaveLength(8)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
