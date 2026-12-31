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
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAP_STYLE, TERRAIN_CREDIT } from '../src/map/basemap'
import { ESRI_ATTRIBUTION, satelliteSource } from '../src/map/satellite-source'
import { LIVE_FIRES_CREDIT } from '../src/lib/livefires'
import { HEAT_CREDIT } from '../src/lib/heat/layer'
import { BASEMAP_ATTRIBUTION, TERRAIN_ATTRIBUTION } from '../src/lib/packs/manifest'
import { STREET_MAP_CREDIT } from '../src/lib/packs/protocol'
import { MAP_DATA_CREDITS } from '../build/notices'

const ROOT = join(import.meta.dirname, '..')
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8')

/** Our own satellite file's credit, as scripts/imagery writes it into the file (the year follows). */
const SENTINEL_CREDIT = /const attribution = `([^`$]+)\$\{year\}`/.exec(read('scripts/imagery/build-satellite.ts'))![1]

/** Every credit the map can show in its corner, by what it credits. */
function creditsOnTheMap(): Record<string, string> {
  const packs = JSON.parse(read('public/reference/index.json')).packs as { id: string; credit?: string }[]
  return {
    // Online, the tiles' own TileJSON gives the street map's credit; these are its words.
    'street map (online)': BASEMAP_ATTRIBUTION,
    'street map (started offline)': STREET_MAP_CREDIT,
    terrain: TERRAIN_CREDIT,
    'live fires': LIVE_FIRES_CREDIT,
    ...Object.fromEntries(Object.entries(HEAT_CREDIT).map(([source, credit]) => [`heat detections (${source})`, credit])),
    'satellite (Esri)': ESRI_ATTRIBUTION,
    'satellite (our own)': SENTINEL_CREDIT,
    ...Object.fromEntries(packs.filter((p) => p.credit).map((p) => [`built-in pack ${p.id}`, p.credit!])),
  }
}

/** A credit's words (tags left out) and the addresses it links to. */
function partsOf(credit: string) {
  return {
    words: credit.replace(/<[^>]+>/g, ' ').replace(/&copy;/g, '©').match(/[\p{L}\p{N}]+/gu) ?? [],
    links: [...credit.matchAll(/href="([^"]+)"/g)].map((m) => m[1]),
  }
}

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

  it('every credit the map can show is in the notices: its words and its links, on one line', () => {
    const lines = MAP_DATA_CREDITS.map((line) => ({
      line,
      words: new Set((line.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => w.toLowerCase())),
    }))
    const credits = Object.entries(creditsOnTheMap())
    expect(credits.length).toBeGreaterThanOrEqual(7)
    const missing = credits
      .filter(([, credit]) => {
        const { words, links } = partsOf(credit)
        return !lines.some(
          (l) => words.every((w) => l.words.has(w.toLowerCase())) && links.every((link) => l.line.includes(link)),
        )
      })
      .map(([what]) => what)
    expect(missing, 'credits with no line in the notices holding all their words and links').toEqual([])
  })

  it('every credit the map is handed is one of those: a new one has to be added there, and to the notices', () => {
    const known = ['TERRAIN_CREDIT', 'LIVE_FIRES_CREDIT', 'ESRI_ATTRIBUTION', 'STREET_MAP_CREDIT', 'credit']
    const files = [
      ...readdirSync(join(ROOT, 'src/map'), { recursive: true })
        .map(String)
        .filter((f) => /\.tsx?$/.test(f))
        .map((f) => `src/map/${f}`),
      'src/lib/packs/protocol.ts',
    ]
    const handed = files.flatMap((f) => [...read(f).matchAll(/\battribution:\s*([^\s,}]+)/g)].map((m) => `${f}: ${m[1]}`))
    for (const h of handed) expect(known, h).toContain(h.split(': ')[1])
    // heat-layers' `credit` is the set's HEAT_CREDIT, all of which are listed above.
    expect(read('src/map/heat-layers.ts')).toContain('HEAT_CREDIT[set.source] : HEAT_CREDIT[')
    expect(handed.length).toBeGreaterThanOrEqual(6)
  })

  it('a map started offline from a pack credits OpenFreeMap, OpenMapTiles and OpenStreetMap, linked', () => {
    const protocol = readFileSync(join(import.meta.dirname, '../src/lib/packs/protocol.ts'), 'utf8')
    for (const href of ['https://openfreemap.org', 'https://www.openmaptiles.org/', 'https://www.openstreetmap.org/copyright']) {
      expect(protocol).toContain(`href="${href}"`)
    }
  })
})
