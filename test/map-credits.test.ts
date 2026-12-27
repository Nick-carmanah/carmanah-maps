/**
 * The credit each map data source asks for, where it asks for it.
 *
 *  - OpenStreetMap, OpenMapTiles, OpenFreeMap: from the tiles' own TileJSON,
 *    and the same text when the map starts offline from a saved pack.
 *  - Terrain (Mapzen terrain tiles on AWS): the source credits their
 *    attribution page lists, with Canada's licence statement word for word.
 *  - BC Wildfire Service: the Open Government Licence – British Columbia
 *    statement and a link to the licence, while fires are shown.
 *  - Esri World Imagery: "Powered by Esri" and the layer's sources.
 *  - Printed maps: OpenStreetMap's copyright address (test/pdf-credits.test.ts
 *    checks they all fit).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAP_STYLE, TERRAIN_CREDIT } from '../src/map/basemap'
import { ESRI_ATTRIBUTION, satelliteSource } from '../src/map/satellite-source'
import { LIVE_FIRES_CREDIT } from '../src/lib/livefires'
import { TERRAIN_ATTRIBUTION } from '../src/lib/packs/manifest'
import { MAP_DATA_CREDITS } from '../build/notices'

const OGL_CANADA = 'Canada terrain data contains information licensed under the Open Government Licence – Canada'
const OGL_BC_PAGE = 'https://www2.gov.bc.ca/gov/content/data/policy-standards/open-data/open-government-licence-bc'

describe('map credits', () => {
  it('terrain: Canada’s statement word for word on the map, the full list a tap away, in packs and in the notices', () => {
    expect((MAP_STYLE.sources.terrain as { attribution?: string }).attribution).toBe(TERRAIN_CREDIT)
    expect(TERRAIN_CREDIT).toContain(OGL_CANADA)
    expect(TERRAIN_CREDIT).toContain('Terrain: Mapzen and <a ')
    expect(TERRAIN_CREDIT).toContain('href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md"')
    // Short enough not to cover the crosshair on a small phone in the first seconds.
    expect(TERRAIN_CREDIT.replace(/<[^>]+>/g, '').length).toBeLessThan(160)
    for (const text of [TERRAIN_ATTRIBUTION, MAP_DATA_CREDITS.join(' ')]) {
      expect(text).toContain(OGL_CANADA)
      expect(text).toContain('3DEP, SRTM and GMTED2010 courtesy of the U.S. Geological Survey')
      expect(text).toContain('ETOPO1: U.S. National Oceanic and Atmospheric Administration')
      expect(text).toContain('Mapzen')
    }
    expect(MAP_DATA_CREDITS.join(' ')).toContain('ArcticDEM')
  })

  it('live fires: the Open Government Licence – British Columbia statement, linked, on both fire layers', () => {
    expect(LIVE_FIRES_CREDIT).toContain('BC Wildfire Service')
    expect(LIVE_FIRES_CREDIT.replace(/<[^>]+>/g, '')).toContain(
      'Contains information licensed under the Open Government Licence – British Columbia',
    )
    expect(LIVE_FIRES_CREDIT).toContain(`href="${OGL_BC_PAGE}"`)
    const view = readFileSync(join(import.meta.dirname, '../src/map/MapView.tsx'), 'utf8')
    for (const source of ['live-perimeters', 'live-points']) {
      expect(view).toContain(`map.addSource('${source}', { type: 'geojson', data: EMPTY_FC, attribution: LIVE_FIRES_CREDIT })`)
    }
    // Hidden with live fires off, so they aren't credited for nothing.
    expect(view).toContain("map.setLayoutProperty(layerId, 'visibility', data ? 'visible' : 'none')")
  })

  it('Esri satellite: "Powered by Esri" and the layer’s own sources', () => {
    expect(ESRI_ATTRIBUTION.replace(/<[^>]+>/g, '')).toBe(
      'Powered by Esri. Imagery: Esri, Vantor, Earthstar Geographics, and the GIS User Community',
    )
    expect(satelliteSource('esri', '')).toMatchObject({ attribution: ESRI_ATTRIBUTION })
  })

  it('a map started offline from a pack credits OpenFreeMap, OpenMapTiles and OpenStreetMap, linked', () => {
    const protocol = readFileSync(join(import.meta.dirname, '../src/lib/packs/protocol.ts'), 'utf8')
    for (const href of ['https://openfreemap.org', 'https://www.openmaptiles.org/', 'https://www.openstreetmap.org/copyright']) {
      expect(protocol).toContain(`href="${href}"`)
    }
  })
})
