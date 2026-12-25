import { describe, expect, it } from 'vitest'
import { formatCoord, identifyCoordinate, COORD_FORMATS, type CoordFormat } from '../src/lib/coords'
import {
  blankEntry,
  cleanField,
  entryFields,
  fillEntry,
  inBc,
  parseEntry,
  readEntry,
  separatorMoves,
  type EntryValues,
  doubtZone,
} from '../src/lib/coord-entry'
import { distanceM } from '../src/lib/geodesic'
import { sanitizeRecents, withRecent } from '../src/lib/recent-positions'

/** 49°02.536'N 122°17.908'W */
const SPOT: [number, number] = [-122.298467, 49.042267]

/** Type a run of digits the way the sheet does: each box hands over when full. */
function typeIn(format: CoordFormat, keys: string, start: EntryValues = blankEntry(format, SPOT)): EntryValues {
  const fields = entryFields(format)
  const values = { ...start }
  let i = fields.findIndex((f) => !values[f.key])
  for (const ch of keys) {
    const f = fields[i]
    if (ch === '.' || ch === ' ') {
      if (separatorMoves(f, values[f.key] ?? '', ch)) i++
      continue
    }
    values[f.key] = cleanField(f, (values[f.key] ?? '') + ch)
    if (f.full(values[f.key])) i++
  }
  return values
}

describe('typing a position part by part', () => {
  it('takes a radio call as digits only, North and West by default', () => {
    const r = readEntry('ddm', typeIn('ddm', '490253612217908'))
    expect(r.errors).toEqual({})
    expect(r.missing).toBeNull()
    expect(distanceM(r.position!, SPOT)).toBeLessThan(1)
  })

  it('the same place in every format, typed as the app shows it', () => {
    for (const format of COORD_FORMATS) {
      const filled = fillEntry(format, SPOT)
      const r = readEntry(format, filled)
      expect(r.position, format).not.toBeNull()
      expect(distanceM(r.position!, SPOT), format).toBeLessThan(2)
      // Read back exactly as it was typed.
      expect(formatCoord(r.position!, format), format).toBe(formatCoord(SPOT, format))
    }
  })

  it('digits run from box to box in each format', () => {
    expect(typeIn('dd', '490422712229847')).toMatchObject({ latD: '49', latF: '04227', lonD: '122', lonF: '29847' })
    expect(typeIn('dms', '490232212217545')).toMatchObject({
      ...{ latD: '49', latM: '02', latS: '32', latF: '2' },
      ...{ lonD: '122', lonM: '17', lonS: '54', lonF: '5' },
    })
    expect(typeIn('utm', '5513025432470')).toMatchObject({ zone: '10', e: '551302', n: '5432470' })
    expect(typeIn('mgrs', 'EV5130232470')).toMatchObject({ gzd: '10U', sq: 'EV', e: '51302', n: '32470' })
    expect(typeIn('bcalbers', '1270540453560')).toMatchObject({ e: '1270540', n: '453560' })
  })

  it('a digit that can only stand alone moves on: 7 minutes, 98 degrees', () => {
    expect(typeIn('ddm', '497536')).toMatchObject({ latM: '7', latF: '536' })
    expect(typeIn('ddm', '49025369817908')).toMatchObject({ lonD: '98', lonM: '17', lonF: '908' })
  })

  it('a point or space skips the rest of a box', () => {
    expect(typeIn('ddm', '49 2.5 122 17.9')).toMatchObject({ latM: '2', latF: '5', lonD: '122', lonM: '17', lonF: '9' })
    expect(typeIn('ddm', '49 02.536 122 17.908')).toMatchObject({ latM: '02', latF: '536', lonD: '122', lonF: '908' })
    // No decimals at all: a space goes past them.
    const none = typeIn('dms', '49 02 32 122 17 54')
    expect(none).toMatchObject({ latS: '32', lonD: '122', lonS: '54' })
    expect(none.latF).toBeUndefined()
  })

  it('S and E turn it round', () => {
    const v = { ...fillEntry('dd', SPOT), ns: 'S', ew: 'E' }
    expect(readEntry('dd', v).position).toEqual([122.29847, -49.04227])
    expect(fillEntry('ddm', [150.5, -33.25])).toMatchObject({ ns: 'S', ew: 'E', latD: '33', latM: '15' })
  })

  it('decimals can be left empty, the rest cannot', () => {
    const v: EntryValues = { ns: 'N', ew: 'W', latD: '49', latM: '02', lonD: '122', lonM: '' }
    expect(readEntry('ddm', v)).toMatchObject({ position: null, missing: { key: 'lonM' } })
    expect(readEntry('ddm', { ...v, lonM: '17' }).position![1]).toBeCloseTo(49 + 2 / 60, 9)
  })
})

describe('mistakes', () => {
  const errorsOf = (format: CoordFormat, v: EntryValues) => {
    const r = readEntry(format, { ns: 'N', ew: 'W', ...v })
    expect(r.position).toBeNull()
    return r
  }
  it('names the box and the reason', () => {
    expect(errorsOf('ddm', { latD: '49', latM: '72', lonD: '122', lonM: '17' }).errors.latM).toContain('59')
    expect(errorsOf('dms', { latD: '49', latM: '02', latS: '61', lonD: '122', lonM: '1', lonS: '1' }).errors.latS).toContain('59')
    expect(errorsOf('dd', { latD: '95', lonD: '122' }).errors.latD).toContain('90')
    expect(errorsOf('ddm', { latD: '49', latM: '1', lonD: '181', lonM: '1' }).errors.lonD).toContain('180')
    expect(errorsOf('utm', { zone: '61', e: '551302', n: '5432470' }).errors.zone).toContain('60')
    expect(errorsOf('utm', { zone: '10', e: '951302', n: '5432470' }).errors.e).toContain('900000')
    expect(errorsOf('mgrs', { gzd: 'U10', sq: 'EV', e: '1', n: '1' }).errors.gzd).toContain('10U')
    expect(errorsOf('mgrs', { gzd: '10U', sq: 'AA', e: '51302', n: '32470' }).errors.sq).toContain('no square')
    expect(errorsOf('bcalbers', { e: '9999999', n: '9999999' }).errors.e).toContain('outside BC')
  })
  it('says what is still needed', () => {
    expect(errorsOf('utm', { zone: '10', e: '5513', n: '' }).missing).not.toBeNull()
    expect(errorsOf('utm', { zone: '10', e: '5513', n: '5432470' }).missing!.message).toContain('6 digits')
    expect(errorsOf('mgrs', { gzd: '10U', sq: 'EV', e: '513', n: '32470' }).missing!.message).toContain('same number')
  })
  it('a short MGRS reference is fine', () => {
    const r = readEntry('mgrs', { gzd: '10U', sq: 'EV', e: '513', n: '324' })
    expect(distanceM(r.position!, SPOT)).toBeLessThan(200)
  })
})

describe('pasting a whole position', () => {
  const near = (text: string, m = 40) => {
    const r = parseEntry(text)
    expect(r, text).not.toBeNull()
    expect(distanceM(r!.position, SPOT), text).toBeLessThan(m)
    return r!
  }

  it('a radio call-in, with and without the letters', () => {
    expect(near('49 02.536N, 122 17.908W')).toMatchObject({ format: 'ddm', assumedWest: false })
    expect(near('49 02.536 122 17.908')).toMatchObject({ format: 'ddm', assumedWest: true })
    expect(near('49 02 32.2 122 17 54.5')).toMatchObject({ format: 'dms', assumedWest: true })
    near('49 degrees 02 decimal 536 minutes north, 122 degrees 17 decimal 908 minutes west')
    near('N49 02.536 W122 17.908')
  })

  it('Avenza’s formats', () => {
    near('49.04227, -122.29847')
    near("49° 2.536' N, 122° 17.908' W")
    near('49° 02\' 32.16" N, 122° 17\' 54.48" W')
    near('49° 02′ 32.16″ N 122° 17′ 54.48″ W')
    expect(near('10U 551290 5432362').format).toBe('utm')
    expect(near('10U EV 51290 32362').format).toBe('mgrs')
  })

  it('Google Maps: what it copies, and its links', () => {
    expect(near('49.042267, -122.298467')).toMatchObject({ format: 'dd', assumedWest: false })
    near('(49.0422670, -122.2984670)')
    near(`49°02'32.2"N 122°17'54.5"W`)
    near('https://www.google.com/maps/@49.0422,-122.2984,15z')
    near('https://www.google.com/maps/search/?api=1&query=49.042267%2C-122.298467')
    near('https://maps.google.com/?q=49.042267,-122.298467')
    // The pin, not the middle of the view.
    near('https://www.google.com/maps/place/X/@49.1,-122.5,12z/data=!3m1!4b1!4m4!3m3!8m2!3d49.042267!4d-122.298467')
    near('https://maps.apple.com/?ll=49.042267,-122.298467')
    near('geo:49.042267,-122.298467?z=15')
  })

  it('labels, line breaks and long dashes', () => {
    near('Lat: 49.042267\nLong: -122.298467')
    near('Latitude 49.042267 Longitude −122.298467')
    near('LON -122.298467 LAT 49.042267')
  })

  it('a position inside a message', () => {
    near('Smoke at 49 02.536N, 122 17.908W, 2 ha, rank 3')
    near('Helispot 4: 49.04227, -122.29847')
  })

  it('leaves names alone, numbers and all', () => {
    for (const name of ['Pin 12', 'WP 12 14', 'Hospital', 'K61067', 'Camp 3 north', '', '   ', 'https://example.com/49'])
      expect(parseEntry(name), name).toBeNull()
  })

  it('an East that was written stays East, and so does a longitude near Greenwich', () => {
    expect(parseEntry('49 02.536N 122 17.908E')!.position[0]).toBeGreaterThan(0)
    expect(parseEntry('50.1, 8.6')!.position).toEqual([8.6, 50.1])
  })

  it('says which format it read', () => {
    expect(identifyCoordinate('10U 551290 5432362')!.format).toBe('utm')
    expect(identifyCoordinate('1270540E 453560N')!.format).toBe('bcalbers')
    expect(identifyCoordinate('nothing')).toBeNull()
  })
})

describe('helpers', () => {
  it('fills in the grid zone of where the map is', () => {
    expect(blankEntry('utm', SPOT).zone).toBe('10')
    expect(blankEntry('mgrs', SPOT).gzd).toBe('10U')
    expect(blankEntry('mgrs', null).gzd).toBeUndefined()
  })
  it('knows BC', () => {
    expect(inBc(SPOT)).toBe(true)
    expect(inBc([122.3, 49])).toBe(false)
    expect(inBc([-122.3, 47.6])).toBe(false)
  })
  it('keeps recent positions once each, newest first, eight at most', () => {
    let list = withRecent([], SPOT, 'Camp')
    list = withRecent(list, [-123, 50])
    list = withRecent(list, [SPOT[0] + 1e-7, SPOT[1]])
    expect(list).toHaveLength(2)
    expect(list[0].lat).toBe(SPOT[1])
    for (let i = 0; i < 12; i++) list = withRecent(list, [-120 - i / 10, 50])
    expect(list).toHaveLength(8)
    expect(sanitizeRecents([{ lng: 1, lat: 200 }, null, { lng: -123, lat: 50, name: 5 }])).toEqual([{ lng: -123, lat: 50 }])
    expect(sanitizeRecents('x')).toEqual([])
  })
})

describe('a wrong grid zone', () => {
  // Near 120°W, where zones 10 and 11 meet. The map is in 10; the call-in is just over the line, in 11.
  const map = [-120.2, 50.7]
  const calledIn = [-119.8, 50.6]
  const typed = (over: Record<string, string> = {}) => ({ ...fillEntry('utm', calledIn), ...over })

  it('a UTM call-in typed with the map’s zone is far off, and the right zone is named', () => {
    expect(blankEntry('utm', map).zone).toBe('10')
    const doubt = doubtZone('utm', typed({ zone: '10' }), [map])!
    expect(doubt.farM! / 1000).toBeGreaterThan(380)
    expect(doubt.farM! / 1000).toBeLessThan(450)
    expect(doubt.better!.zone).toBe('11')
    expect(doubt.better!.distanceM / 1000).toBeLessThan(40)
  })

  it('far from everything in any zone: a warning with no other zone', () => {
    expect(doubtZone('utm', fillEntry('utm', [-120, 40]), [map])).toMatchObject({ better: null })
  })

  it('says nothing when the zone is right, or nothing is known to compare with', () => {
    expect(doubtZone('utm', typed(), [map])).toBeNull()
    expect(doubtZone('utm', typed({ zone: '10' }), [])).toBeNull()
    expect(doubtZone('utm', typed({ zone: '10', n: '' }), [map])).toBeNull() // still typing
    expect(doubtZone('ddm', fillEntry('ddm', [-100, 50]), [map])).toBeNull() // no zone in it
  })

  it('near the last GPS position is near enough, wherever the map is', () => {
    const vancouverIsland = [-125, 49.5]
    expect(doubtZone('utm', typed(), [vancouverIsland])).not.toBeNull()
    expect(doubtZone('utm', typed(), [vancouverIsland, map])).toBeNull()
  })

  it('works along the north of BC too, where zones are narrower', () => {
    const values = { ...fillEntry('utm', [-126.2, 59.9]), zone: '10' }
    expect(doubtZone('utm', values, [[-125.8, 59.9]])).toMatchObject({ better: { zone: '9' } })
  })

  it('MGRS: a square the zone doesn’t have, but its neighbour does', () => {
    const right = fillEntry('mgrs', calledIn)
    expect(right.gzd).toBe('11U')
    expect(doubtZone('mgrs', { ...right, gzd: '10U' }, [map])).toMatchObject({ farM: null, better: { zone: '11U' } })
    const north = fillEntry('mgrs', [-121, 56.05]) // the U band ends at 56°
    expect(north.gzd).toBe('10V')
    expect(doubtZone('mgrs', { ...north, gzd: '10U' }, [[-121, 55.9]])).toMatchObject({ better: { zone: '10V' } })
  })
})
