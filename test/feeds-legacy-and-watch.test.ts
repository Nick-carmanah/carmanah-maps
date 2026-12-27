/**
 * Two joins between the daily fire data and what was there before:
 *  - a phone updated from an older version keeps its fires offline: the one
 *    copy it kept (shared `carmanah-maps` → `kv` → `livefires`) moves once
 *    into the feed's store, and only that key is removed;
 *  - the watch the Offline maps sheet reads (src/lib/packs/fire-watch.ts)
 *    works out each fire map's state when the fires or the maps change.
 * Made-up fires; in-memory IndexedDB.
 */
import 'fake-indexeddb/auto'
import { describe, expect, it, vi } from 'vitest'
import { legacyLiveFires } from '../src/lib/livefires'
import { readFeed, readFeedDays } from '../src/lib/feeds/client'
import { firesSource } from '../src/lib/feeds/fires'
import { getSharedCache, setSharedCache } from '../src/lib/storage/shared-db'
import { FireAreaWatch } from '../src/lib/packs/fire-watch'
import { perimeterOf, type PackManifest } from '../src/lib/packs/manifest'
import { areaBbox, type LonLat } from '../src/lib/packs/area'
import { squareRing } from './helpers/fake-bcws'

describe('the copy an older version kept', () => {
  it('moves into the feed’s store once; only its own key is removed', async () => {
    const fetchedAt = Date.parse('2026-12-20T18:00:00Z')
    const ring = squareRing(-121.5, 50.5, 2)
    await setSharedCache('livefires', {
      fetchedAt,
      points: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [-121.5, 50.5] }, properties: { FIRE_NUMBER: 'K10000', FIRE_URL: 'x', OBJECTID: 7 } }] },
      perimeters: { type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Polygon', coordinates: [ring] }, properties: { FIRE_NUMBER: 'K10000', SOURCE: 'x' } }] },
    })
    await setSharedCache('pack-catalog', { kept: true })
    const copy = await legacyLiveFires()
    expect(copy).toMatchObject({ feed: 'fires', day: '2026-12-20', fetchedAt, checkedAt: fetchedAt, from: 'direct' })
    expect((await readFeed(firesSource))!.data.points.features[0].properties).toMatchObject({ FIRE_NUMBER: 'K10000' })
    expect((await readFeedDays(firesSource)).map((d) => d.day)).toEqual(['2026-12-20'])
    expect(await getSharedCache('livefires')).toBeUndefined()
    expect(await getSharedCache('pack-catalog')).toEqual({ kept: true })
    expect(await legacyLiveFires()).toBeNull()
  })
})

describe('the watch the Offline maps sheet reads', () => {
  it('works each fire map out again when the fires change, and says so', async () => {
    vi.useFakeTimers()
    try {
      const ring = squareRing(-121.5, 50.5, 4)
      const rings = [ring.slice(0, -1)]
      const pack = {
        format: 'carmanah-pack', version: 1, id: 'k10000-20261220', name: 'Madeup Creek (K10000)', fireNumber: 'K10000', created: '2026-12-20T18:00:00Z',
        bbox: areaBbox({ rings, bufferM: 2000 }), bufferKm: 2, perimeter: perimeterOf(rings), areaHa: 1600, bytes: 5_000_000, attribution: '', madeBy: 'app',
        files: [{ name: 'basemap.pmtiles', source: 'basemap', format: 'mvt', minzoom: 6, maxzoom: 14, tiles: 10, bytes: 5_000_000, sha256: 'a'.repeat(64), attribution: '' }],
      } as PackManifest
      const view = { ...pack, id: 'map-view-50-500-121-500-20261220', fireNumber: undefined, name: 'Map view 50.500, -121.500' }
      const listeners: (() => void)[] = []
      const registry = { packs: [pack, view], subscribe: (fn: () => void) => (listeners.push(fn), () => {}) }
      const watch = new FireAreaWatch(registry, () => Date.parse('2026-12-23T18:00:00Z'))
      const told = vi.fn()
      watch.subscribe(told)
      const fires = (r: LonLat[]) => ({
        points: { type: 'FeatureCollection' as const, features: [] },
        perimeters: { type: 'FeatureCollection' as const, features: [{ type: 'Feature' as const, geometry: { type: 'Polygon' as const, coordinates: [r] }, properties: { FIRE_NUMBER: 'K10000' } }] },
        checkedAt: Date.parse('2026-12-23T17:00:00Z'),
      })
      watch.setFires(fires(ring))
      await vi.runAllTimersAsync()
      expect(watch.states.get(pack.id)?.kind).toBe('covered')
      expect(watch.states.has(view.id)).toBe(false)
      watch.setFires(fires(ring.map(([x, y]) => [x > -121.5 ? x + 0.1 : x, y] as LonLat)))
      await vi.runAllTimersAsync()
      expect(watch.states.get(pack.id)?.kind).toBe('grown')
      expect(told).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })
})
