/**
 * An export's file name carries the phone's own date (src/lib/export.ts,
 * buildExport). Seen on an iPhone: an export made at 9:25 pm Pacific on
 * 29 December was named …-2026-12-30.kmz, the date in UTC.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildExport, localDay, type ExportInput, type ExportOptions } from '../src/lib/export'
import { newLayer } from '../src/lib/layers'

// One pin: an export with nothing in it makes no file at all.
const LAYER = newLayer('Placemarks')
const INPUT: ExportInput = {
  layers: [LAYER],
  features: [
    {
      id: 'pin-1',
      kind: 'pin',
      name: 'Pump site',
      notes: '',
      color: '#e11d1d',
      coordinates: [-121.3, 51.2],
      layerId: LAYER.id,
      createdAt: Date.parse('2026-12-29T17:00:00Z'),
      updatedAt: Date.parse('2026-12-29T17:00:00Z'),
    },
  ],
}

const OPTS: ExportOptions = {
  format: 'csv',
  layerIds: [LAYER.id],
  includePhotos: false,
  tracksAsLines: false,
  docName: 'Carmanah Maps export',
}

let tzBefore: string | undefined

beforeEach(() => {
  tzBefore = process.env.TZ
})

afterEach(() => {
  vi.useRealTimers()
  if (tzBefore === undefined) delete process.env.TZ
  else process.env.TZ = tzBefore
})

describe('export file names', () => {
  it('carry the local date in the evening, when UTC is already the next day', async () => {
    process.env.TZ = 'America/Vancouver'
    const evening = new Date('2026-12-30T05:25:00Z') // 9:25 pm on 29 December in BC
    expect(evening.getDate(), 'the test runs in BC time').toBe(29)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(evening)
    const file = await buildExport(INPUT, OPTS)
    expect(file.filename).toBe('carmanah-maps-export-2026-12-29.csv')
  })

  it('carry the local date in the morning, when UTC is still the day before', async () => {
    process.env.TZ = 'Asia/Tokyo'
    const morning = new Date('2026-12-29T22:30:00Z') // 7:30 am on 30 December in Tokyo
    expect(morning.getDate(), 'the test runs in Tokyo time').toBe(30)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(morning)
    const file = await buildExport(INPUT, { ...OPTS, format: 'gpx' })
    expect(file.filename).toBe('carmanah-maps-export-2026-12-30.gpx')
  })

  it('localDay pads the month and day', () => {
    expect(localDay(new Date(2027, 0, 5, 23, 59))).toBe('2027-01-05')
  })
})
