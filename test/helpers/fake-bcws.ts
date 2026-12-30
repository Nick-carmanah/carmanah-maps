/**
 * A stand-in for BC Wildfire Service's two public feature services, as
 * src/lib/feeds/fires.ts asks them: `returnCountOnly`, then pages of at most
 * 1,000 features in OBJECTID order with `exceededTransferLimit` while more
 * remain. Made-up fires only.
 *
 * `trouble` makes it go wrong the ways a real one can:
 *  - 'error-json'  200 with {"error": …} (ArcGIS does this)
 *  - 'empty'       the count says there are fires; the pages come back empty
 *  - 'gone'        count 0 and no features (a view being rebuilt)
 *  - 'http-500'    every request fails with 500
 *  - 'changing'    the first count is one off (a layer updated between count and pages)
 */
import type { LonLat } from '../../src/lib/packs/area.ts'

export interface FakeFire {
  number: string
  name?: string
  status?: string
  lon: number
  lat: number
  /** Outer ring, open or closed; none = no perimeter. */
  ring?: LonLat[]
  ha?: number
  /** More fields for its point, or other values for the usual ones. */
  extra?: Record<string, unknown>
}

export type Trouble = 'error-json' | 'empty' | 'gone' | 'http-500' | 'changing'

/** A square fire `km` across, centred on lon/lat, with a point every `stepM` metres along its edge. */
export function squareRing(lon: number, lat: number, km: number, stepM = 0): LonLat[] {
  const dLat = km / 2 / 111.2
  const dLon = km / 2 / (111.32 * Math.cos((lat * Math.PI) / 180))
  const corners: LonLat[] = [
    [lon - dLon, lat - dLat],
    [lon + dLon, lat - dLat],
    [lon + dLon, lat + dLat],
    [lon - dLon, lat + dLat],
  ]
  if (!stepM) return [...corners, corners[0]]
  const out: LonLat[] = []
  const n = Math.max(1, Math.round((km * 1000) / stepM))
  for (let c = 0; c < 4; c++) {
    const [a, b] = [corners[c], corners[(c + 1) % 4]]
    for (let i = 0; i < n; i++) out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n])
  }
  out.push(out[0])
  return out
}

export function fakeFires(n: number, opts: { perimeters?: number } = {}): FakeFire[] {
  return Array.from({ length: n }, (_, i) => {
    const lon = -126 + (i % 50) * 0.15
    const lat = 50 + Math.floor(i / 50) * 0.1
    return {
      number: `K${String(10000 + i)}`,
      name: `Madeup Creek ${i}`,
      status: i % 3 ? 'Out of Control' : 'Being Held',
      lon,
      lat,
      ha: 50 + i,
      ...(i < (opts.perimeters ?? 0) ? { ring: squareRing(lon, lat, 1) } : {}),
    }
  })
}

export function fakeBcws(initial: FakeFire[], opts: { trouble?: Trouble } = {}) {
  const state = { fires: initial, trouble: opts.trouble ?? null as Trouble | null, counted: 0 }
  const calls: string[] = []

  const pointFeature = (f: FakeFire, i: number) => ({
    type: 'Feature',
    id: i + 1,
    geometry: { type: 'Point', coordinates: [f.lon, f.lat] },
    properties: {
      OBJECTID: i + 1,
      FIRE_NUMBER: f.number,
      INCIDENT_NAME: f.name ?? f.number,
      FIRE_STATUS: f.status ?? 'Out of Control',
      CURRENT_SIZE: f.ha ?? 10,
      FIRE_CAUSE: 'Lightning',
      GEOGRAPHIC_DESCRIPTION: 'Made-up place',
      IGNITION_DATE: 1_790_000_000_000,
      FIRE_OF_NOTE_IND: 'N',
      FIRE_URL: 'https://example.test/not-kept',
      ...f.extra,
    },
  })
  const perimeterFeature = (f: FakeFire, i: number) => {
    const ring = f.ring!
    const closed = ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring : [...ring, ring[0]]
    return {
      type: 'Feature',
      id: i + 1,
      geometry: { type: 'Polygon', coordinates: [closed] },
      properties: { OBJECTID: i + 1, FIRE_NUMBER: f.number, FIRE_STATUS: f.status ?? 'Out of Control', FIRE_SIZE_HECTARES: f.ha ?? 10, TRACK_DATE: 1_790_000_000_000, SOURCE: 'not kept' },
    }
  }

  const fetch = async (input: RequestInfo | URL): Promise<Response> => {
    const url = new URL(String(input))
    calls.push(url.toString())
    if (state.trouble === 'http-500') return new Response('down', { status: 500 })
    if (state.trouble === 'error-json') return Response.json({ error: { code: 400, message: 'Cannot perform query. Invalid query parameters. <script>' } })
    const perims = url.pathname.includes('FirePerimeters')
    const live = state.fires.filter((f) => f.status !== 'Out')
    const features = perims
      ? live.flatMap((f, i) => (f.ring ? [perimeterFeature(f, i)] : []))
      : live.map((f, i) => pointFeature(f, i))
    if (url.searchParams.get('returnCountOnly') === 'true') {
      state.counted++
      if (state.trouble === 'gone') return Response.json({ count: 0 })
      const off = state.trouble === 'changing' && state.counted <= 2 ? 1 : 0
      return Response.json({ count: features.length + off })
    }
    if (state.trouble === 'gone' || state.trouble === 'empty') return Response.json({ type: 'FeatureCollection', features: [] })
    const offset = Number(url.searchParams.get('resultOffset') ?? 0)
    const count = Number(url.searchParams.get('resultRecordCount') ?? 1000)
    const page = features.slice(offset, offset + Math.min(count, 1000))
    const more = offset + page.length < features.length
    return Response.json({ type: 'FeatureCollection', features: page, ...(more ? { properties: { exceededTransferLimit: true } } : {}) })
  }
  return { fetch, calls, state }
}
