/**
 * The fires source (src/lib/feeds/fires.ts) and the feed file format
 * (src/lib/feeds/format.ts), which the daily job and the phone share.
 *
 * BC Wildfire Service is played by test/helpers/fake-bcws.ts: made-up fires,
 * its real paging (1,000 a request) and the ways a real answer goes wrong.
 */
import { describe, expect, it } from 'vitest'
import { firesImplausible, firesSource, parseFires, PERIMETER_TOLERANCE_M, type FiresData } from '../src/lib/feeds/fires'
import {
  dayOf,
  daysBetween,
  FEED_DAY_KEY_RE,
  isDay,
  isKept,
  keptDays,
  parseFeedDoc,
  parseFeedIndex,
} from '../src/lib/feeds/format'
import { nodeGetJson } from '../scripts/feeds/get'
import { fakeBcws, fakeFires, squareRing } from './helpers/fake-bcws'
import type { LonLat } from '../src/lib/packs/area'

const getVia = (f: ReturnType<typeof fakeBcws>) => nodeGetJson({ fetchImpl: f.fetch as typeof fetch })

describe('a feed day: the date at UTC−7, the same on every machine', () => {
  it('turns over at 07:00 UTC, summer and winter alike', () => {
    expect(dayOf(Date.parse('2026-07-01T06:59:59.999Z'))).toBe('2026-06-30')
    expect(dayOf(Date.parse('2026-07-01T07:00:00Z'))).toBe('2026-07-01')
    expect(dayOf(Date.parse('2026-12-27T06:59:59.999Z'))).toBe('2026-12-26')
    expect(dayOf(Date.parse('2026-12-27T07:00:00Z'))).toBe('2026-12-27')
    expect(dayOf(Date.parse('2027-01-01T06:30:00Z'))).toBe('2026-12-31')
    expect(dayOf(new Date('2026-03-08T07:00:00Z'))).toBe('2026-03-08') // the night clocks used to change
  })

  it('doesn’t depend on the machine’s time zone or its time-zone data', async () => {
    const at = Date.parse('2026-12-27T06:30:00Z')
    const before = process.env.TZ
    try {
      for (const tz of ['America/Vancouver', 'UTC', 'Asia/Tokyo', 'America/St_Johns']) {
        process.env.TZ = tz
        expect(dayOf(at), tz).toBe('2026-12-26')
      }
    } finally {
      process.env.TZ = before
    }
    const src = (await import('node:fs')).readFileSync(new URL('../src/lib/feeds/format.ts', import.meta.url), 'utf8')
    expect(src).not.toMatch(/timeZone|Intl\./)
  })

  it('five days are kept: today and the four before it', () => {
    expect(keptDays('2026-03-02')).toEqual(['2026-03-02', '2026-03-01', '2026-02-28', '2026-02-27', '2026-02-26'])
    expect(isKept('2026-02-26', '2026-03-02')).toBe(true)
    expect(isKept('2026-02-25', '2026-03-02')).toBe(false)
    expect(isKept('2026-03-03', '2026-03-02')).toBe(false)
    expect(daysBetween('2026-12-31', '2027-01-02')).toBe(2)
    expect(isDay('2026-02-30')).toBe(false)
    expect(isDay('2026-2-3')).toBe(false)
  })

  it('the job can delete only a feed’s dated files', () => {
    expect(FEED_DAY_KEY_RE.test('feeds/fires/2026-12-26.json')).toBe(true)
    for (const key of ['feeds/fires/index.json', 'catalog.json', 'packs/c1-20261201/pack.json', 'feeds/fires/2026-12-26.json.bak', 'feeds/Fires/2026-12-26.json', 'feeds/fires/../2026-12-26.json', 'feeds/2026-12-26.json', 'basemap/bc/2026-12-26.json']) {
      expect(FEED_DAY_KEY_RE.test(key), key).toBe(false)
    }
  })
})

describe('feed files are read without trusting them', () => {
  const doc = { format: 'carmanah-feed', version: 1, feed: 'fires', day: '2026-12-26', fetchedAt: '2026-12-26T18:00:00Z', credit: 'c', data: {} }
  const entry = { day: '2026-12-26', bytes: 10, sha256: 'a'.repeat(64), fetchedAt: '2026-12-26T18:00:00Z' }
  const index = { format: 'carmanah-feed-index', version: 1, feed: 'fires', checkedAt: '2026-12-26T18:00:00Z', days: [entry] }

  it('refuses another feed’s file, a bad day, a newer version, no data', () => {
    expect(parseFeedDoc(doc, 'fires').day).toBe('2026-12-26')
    expect(() => parseFeedDoc(doc, 'heat')).toThrow()
    expect(() => parseFeedDoc({ ...doc, day: '2026-13-01' }, 'fires')).toThrow()
    expect(() => parseFeedDoc({ ...doc, version: 2 }, 'fires')).toThrow()
    const { data: _, ...noData } = doc
    expect(() => parseFeedDoc(noData, 'fires')).toThrow()
  })

  it('an index: newest first, five at most, each with a size and sha256', () => {
    const days = ['2026-12-20', '2026-12-26', '2026-12-22', '2026-12-25', '2026-12-21', '2026-12-24'].map((day) => ({ ...entry, day }))
    expect(parseFeedIndex({ ...index, days }, 'fires').days.map((d) => d.day)).toEqual(['2026-12-26', '2026-12-25', '2026-12-24', '2026-12-22', '2026-12-21'])
    expect(() => parseFeedIndex({ ...index, days: [entry, entry] }, 'fires')).toThrow()
    expect(() => parseFeedIndex({ ...index, days: [{ ...entry, sha256: 'x' }] }, 'fires')).toThrow()
    expect(() => parseFeedIndex({ ...index, days: [{ ...entry, bytes: -1 }] }, 'fires')).toThrow()
    expect(() => parseFeedIndex({ ...index, checkedAt: 'yesterday' }, 'fires')).toThrow()
  })
})

describe('fetching every fire, past the 1,000 a request the services answer', () => {
  it('reads every page, each fire once, and agrees with the count', async () => {
    const bcws = fakeBcws(fakeFires(2345, { perimeters: 1200 }))
    const data = await firesSource.fetchDirect!(getVia(bcws))
    expect(data.points.features).toHaveLength(2345)
    expect(data.perimeters.features).toHaveLength(1200)
    expect(new Set(data.points.features.map((f) => f.properties!.FIRE_NUMBER)).size).toBe(2345)
    const offsets = bcws.calls.filter((u) => u.includes('ActiveFires') && u.includes('resultOffset')).map((u) => new URL(u).searchParams.get('resultOffset'))
    expect(offsets).toEqual(['0', '1000', '2000'])
  })

  it('asks for only the fields the app uses, and keeps only those', async () => {
    const bcws = fakeBcws(fakeFires(3, { perimeters: 1 }))
    const data = await firesSource.fetchDirect!(getVia(bcws))
    const asked = new URL(bcws.calls.find((u) => u.includes('ActiveFires') && u.includes('outFields'))!).searchParams.get('outFields')
    expect(asked).not.toContain('*')
    expect(Object.keys(data.points.features[0].properties!)).not.toContain('FIRE_URL')
    expect(Object.keys(data.perimeters.features[0].properties!)).not.toContain('SOURCE')
    expect(data.points.features[0].properties).toMatchObject({ FIRE_NUMBER: 'K10000', INCIDENT_NAME: 'Madeup Creek 0', FIRE_STATUS: 'Being Held' })
  })

  it('a layer that changed between its count and its pages is asked again, once', async () => {
    const bcws = fakeBcws(fakeFires(30, { perimeters: 3 }), { trouble: 'changing' })
    const data = await firesSource.fetchDirect!(getVia(bcws))
    expect(data.points.features).toHaveLength(30)
  })

  it('"no fires in January": the count says none too, so none it is', async () => {
    const bcws = fakeBcws(fakeFires(4).map((f) => ({ ...f, status: 'Out' })))
    const data = await firesSource.fetchDirect!(getVia(bcws))
    expect(data.points.features).toHaveLength(0)
    // The copy before it, yesterday, had the last two fires.
    const prev = { data: parseFires({ points: { type: 'FeatureCollection', features: [] }, perimeters: { type: 'FeatureCollection', features: [] } }), fetchedAt: Date.now() - 24 * 3600_000 }
    prev.data.points.features.push(...(await firesSource.fetchDirect!(getVia(fakeBcws(fakeFires(2))))).points.features)
    expect(firesImplausible(data, prev, Date.now())).toBeNull()
  })

  it('"nothing by mistake": the count says 40 but nothing came, so it fails', async () => {
    await expect(firesSource.fetchDirect!(getVia(fakeBcws(fakeFires(40), { trouble: 'empty' })))).rejects.toThrow(/counted 40 but sent 0/)
  })

  it('an error answered as 200 fails, without repeating the server’s words', async () => {
    const err = (await firesSource.fetchDirect!(getVia(fakeBcws(fakeFires(3), { trouble: 'error-json' }))).catch((e: unknown) => e)) as Error
    expect(err).toBeInstanceOf(Error)
    expect(err.message).toMatch(/answered with an error \(400\)/)
    expect(err.message).not.toMatch(/Invalid query|script/)
  })

  it('a server that is down fails', async () => {
    await expect(firesSource.fetchDirect!(getVia(fakeBcws(fakeFires(3), { trouble: 'http-500' })))).rejects.toThrow(/500/)
  })
})

describe('believable, next to the copy before it', () => {
  const copyOf = async (n: number, perimeters = 0) => firesSource.fetchDirect!(getVia(fakeBcws(fakeFires(n, { perimeters }))))
  const now = Date.parse('2026-08-15T18:00:00Z')

  it('a view being rebuilt (count 0, nothing sent) is caught by the copy 3 hours before', async () => {
    const prev = { data: await copyOf(40, 8), fetchedAt: now - 3 * 3600_000 }
    const gone = await firesSource.fetchDirect!(getVia(fakeBcws(fakeFires(40), { trouble: 'gone' })))
    expect(firesImplausible(gone, prev, now)).toBe('BC Wildfire Service listed no fires, where it listed 40 3 h before')
    // Against a copy three days old, nothing can be said.
    expect(firesImplausible(gone, { ...prev, fetchedAt: now - 72 * 3600_000 }, now)).toBeNull()
  })

  it('perimeters vanishing, or fires dropping to under a quarter, are caught too', async () => {
    const prev = { data: await copyOf(40, 8), fetchedAt: now - 3600_000 }
    expect(firesImplausible(await copyOf(40, 0), prev, now)).toMatch(/no fire perimeters, where it listed 8/)
    expect(firesImplausible(await copyOf(9, 8), prev, now)).toMatch(/listed 9 fires, where it listed 40/)
    // Fires going out a few at a time is how a season ends.
    expect(firesImplausible(await copyOf(31, 8), prev, now)).toBeNull()
  })
})

describe('reading fires from anywhere', () => {
  const point = (lon: number, lat: number, props: Record<string, unknown> = {}) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lon, lat] },
    properties: { FIRE_NUMBER: 'K10001', FIRE_STATUS: 'Being Held', ...props },
  })
  const fc = (features: unknown[]) => ({ type: 'FeatureCollection', features })

  it('leaves out a few broken fires, and refuses an answer that is mostly broken', () => {
    const good = Array.from({ length: 60 }, (_, i) => point(-121 + i * 0.01, 50))
    const broken = [point(10, 50), point(-121, 50, { FIRE_NUMBER: 'K1 <b>' }), { type: 'Feature', geometry: { type: 'LineString', coordinates: [] } }]
    expect(parseFires({ points: fc([...good, ...broken]), perimeters: fc([]) }).points.features).toHaveLength(60)
    expect(() => parseFires({ points: fc([...good.slice(0, 5), ...broken]), perimeters: fc([]) })).toThrow(/broken/)
    expect(() => parseFires({ points: { features: [] }, perimeters: fc([]) })).toThrow()
  })

  it('keeps plain values only, text capped', () => {
    const data = parseFires({ points: fc([point(-121, 50, { INCIDENT_NAME: 'x'.repeat(5000), CURRENT_SIZE: { evil: true }, FIRE_CAUSE: Infinity })]), perimeters: fc([]) })
    const p = data.points.features[0].properties!
    expect((p.INCIDENT_NAME as string).length).toBe(300)
    expect(p.CURRENT_SIZE).toBeNull()
    expect(p.FIRE_CAUSE).toBeNull()
  })

  it('a perimeter is kept within 2 m of BC Wildfire Service’s line, and read again it doesn’t change', () => {
    // A 3 km fire with a point every 4 m and a wobble of up to 1 m.
    const dense: LonLat[] = squareRing(-121.5, 50.2, 3, 4).map(([x, y], i) => [x + Math.sin(i) * 0.00001, y + Math.cos(i * 1.7) * 0.000006] as LonLat)
    dense[dense.length - 1] = dense[0]
    const raw = { points: fc([]), perimeters: fc([{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [dense] }, properties: { FIRE_NUMBER: 'K10001' } }]) }
    const once = parseFires(raw, PERIMETER_TOLERANCE_M)
    const ring = (once.perimeters.features[0].geometry as unknown as { coordinates: LonLat[][] }).coordinates[0]
    expect(ring.length).toBeLessThan(dense.length / 4)
    // Every point BCWS drew is within 2 m (plus rounding to 5 decimals) of the kept line.
    const m = (a: LonLat, b: LonLat) => Math.hypot((a[0] - b[0]) * 71_500, (a[1] - b[1]) * 111_200)
    const toSegment = (p: LonLat, a: LonLat, b: LonLat) => {
      const [ax, ay, bx, by, px, py] = [a[0] * 71_500, a[1] * 111_200, b[0] * 71_500, b[1] * 111_200, p[0] * 71_500, p[1] * 111_200]
      const len2 = (bx - ax) ** 2 + (by - ay) ** 2
      const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * (bx - ax) + (py - ay) * (by - ay)) / len2)) : 0
      return Math.hypot(px - (ax + t * (bx - ax)), py - (ay + t * (by - ay)))
    }
    let worst = 0
    for (const p of dense) worst = Math.max(worst, Math.min(...ring.slice(1).map((b, i) => toSegment(p, ring[i], b))))
    expect(worst).toBeLessThan(PERIMETER_TOLERANCE_M + 1.2)
    expect(m(ring[0], ring[ring.length - 1])).toBe(0)
    // Read back (the bucket, the phone's store): exactly the same.
    const again = parseFires(JSON.parse(JSON.stringify(once)))
    expect(again).toEqual(once)
  })

  it('what an earlier day keeps: the outlines, with three fields', async () => {
    const data: FiresData = await firesSource.fetchDirect!(getVia(fakeBcws(fakeFires(5, { perimeters: 2 }))))
    const h = firesSource.history(data)
    expect(h.features).toHaveLength(2)
    expect(Object.keys(h.features[0].properties!).sort()).toEqual(['FIRE_NUMBER', 'FIRE_SIZE_HECTARES', 'TRACK_DATE'])
    expect(firesSource.parseHistory(JSON.parse(JSON.stringify(h)))).toEqual(h)
  })
})
