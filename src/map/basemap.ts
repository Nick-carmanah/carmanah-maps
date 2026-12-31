import type maplibregl from 'maplibre-gl'
import libertyStyle from './openfreemap-liberty.json'
import spriteIndex from '../../public/basemap/sprites/ofm.json'
import { initialSatelliteKind, satelliteSource } from './satellite-source'

// Basemap: OpenFreeMap's "Liberty" style over OpenFreeMap vector tiles —
// free, no API key, commercial use and offline downloads allowed
// (openfreemap.org/tos). The style is a copy of
// https://tiles.openfreemap.org/styles/liberty kept in the bundle so it loads
// offline; refresh it by re-downloading that URL. Its design is CC BY 4.0
// (OpenMapTiles), credited by the attribution in the tiles' TileJSON.

/** TileJSON for the vector tiles; its tile URLs carry a weekly build version. */
export const TILEJSON_URL = 'https://tiles.openfreemap.org/planet'

// Label fonts (glyph PBFs) and map icons (sprites) ship with the app in
// public/basemap/ instead of coming from Liberty's OpenFreeMap URLs, so labels
// and symbols draw offline from the first launch, on the website and in the
// crew app alike. Refresh them with scripts/fetch-basemap-assets.mjs.
// Absolute URLs: MapLibre fills in {fontstack} and {range} itself, and
// new URL() would percent-encode the braces.
const ASSETS = `${
  typeof location === 'undefined'
    ? import.meta.env.BASE_URL
    : new URL(import.meta.env.BASE_URL, location.href).href
}basemap/`
export const GLYPHS_URL = `${ASSETS}fonts/{fontstack}/{range}.pbf`
export const SPRITE_URL = `${ASSETS}sprites/ofm`
/** Glyph ranges bundled for each font: Latin, Latin extended A/B, IPA and
 * spacing modifiers, combining marks (First Nations place names), Latin
 * extended additional, punctuation. MapLibre draws anything else with a
 * system font. */
export const GLYPH_RANGES = ['0-255', '256-511', '512-767', '768-1023', '7680-7935', '8192-8447']

// Recolour toward the standard OpenStreetMap map this app started with — green
// forest, OSM-blue water, pink/salmon/orange/yellow roads by class, dark rail.
const ROAD_COLOR = [
  'match',
  ['get', 'class'],
  'motorway', '#e892a2',
  'trunk', '#f9b29c',
  'primary', '#fcd6a4',
  'secondary', '#f7fabf',
  '#ffffff',
]
const ROAD_CASING_COLOR = [
  'match',
  ['get', 'class'],
  'motorway', '#dc2a67',
  'trunk', '#c84e2f',
  'primary', '#a06b00',
  'secondary', '#707d05',
  '#8f8f8f',
]
const PAINT_OVERRIDES: Record<string, Record<string, unknown>> = {
  background: { 'background-color': '#f2efe9' },
  landcover_wood: { 'fill-color': '#add19e', 'fill-opacity': 0.9 },
  landcover_grass: { 'fill-color': '#cdebb0', 'fill-opacity': 0.8 },
  water: { 'fill-color': '#aad3df' },
  waterway_tunnel: { 'line-color': '#aad3df' },
  waterway_river: { 'line-color': '#aad3df' },
  waterway_other: { 'line-color': '#aad3df' },
}
for (const prefix of ['road', 'bridge']) {
  for (const kind of ['motorway', 'trunk_primary', 'secondary_tertiary', 'motorway_link', 'link']) {
    PAINT_OVERRIDES[`${prefix}_${kind}`] = { 'line-color': ROAD_COLOR }
    PAINT_OVERRIDES[`${prefix}_${kind}_casing`] = { 'line-color': ROAD_CASING_COLOR }
  }
}
for (const prefix of ['road', 'bridge', 'tunnel']) {
  for (const kind of ['major_rail', 'major_rail_hatching']) {
    PAINT_OVERRIDES[`${prefix}_${kind}`] = { 'line-color': '#707070' }
  }
}

/** The icons in the sprite that ships with the app (public/basemap/sprites/). */
export const SPRITE_NAMES: readonly string[] = Object.keys(spriteIndex)

/**
 * An icon worked out from the tiles' data, asked for only if the sprite has
 * it. Liberty names a place's icon after its class in the tiles, and the
 * sprite has none for many classes (office, atm, gate, bicycle_parking…):
 * MapLibre then drew the label alone and said "Image … could not be loaded"
 * for each. Now those ask for no icon (""), which draws the same. Icons that
 * step with the zoom are left as they are: their names are fixed, and
 * test/basemap-sprite.test.ts checks each is in the sprite.
 */
export function iconInSprite(image: unknown): unknown {
  if (!Array.isArray(image) || JSON.stringify(image).includes('["zoom"]')) return image
  return ['let', 'icon', image, ['match', ['var', 'icon'], [...SPRITE_NAMES], ['var', 'icon'], '']]
}

// Our own hillshade replaces Liberty's low-zoom Natural Earth relief.
const BASE_LAYERS = (libertyStyle.layers as unknown as maplibregl.LayerSpecification[])
  .filter((layer) => layer.id !== 'natural_earth')
  .map((layer) => {
    const paint = PAINT_OVERRIDES[layer.id]
    const icon = (layer.layout as { 'icon-image'?: unknown } | undefined)?.['icon-image']
    const guarded = iconInSprite(icon)
    return {
      ...layer,
      ...(paint ? { paint: { ...layer.paint, ...paint } } : {}),
      ...(guarded !== icon ? { layout: { ...layer.layout, 'icon-image': guarded } } : {}),
    } as maplibregl.LayerSpecification
  })

/** Basemap layer ids — hidden while satellite imagery is showing. */
export const BASEMAP_LAYER_IDS = BASE_LAYERS.map((layer) => layer.id)

/** Every font stack any label uses — basemap and our own layers alike. */
export const MAP_FONTSTACKS = [
  ...new Set([
    'Noto Sans Regular',
    ...BASE_LAYERS.flatMap((layer) => {
      const font = (layer.layout as { 'text-font'?: unknown } | undefined)?.['text-font']
      return Array.isArray(font) ? [font.join(',')] : []
    }),
  ]),
]

// Satellite sits right above the background; the hillshade goes over the land
// fills but under water, roads and labels.
const [background, ...rest] = BASE_LAYERS
const reliefAt = rest.findIndex((layer) => layer.id === 'waterway_tunnel')

/**
 * The terrain's credit in the map's corner. The tiles mix many sources, and
 * their attribution page (github.com/tilezen/joerd/blob/master/docs/attribution.md)
 * lists a credit for each, to be shown "in a place that is reasonable to the
 * medium". On a phone the corner shows, word for word, the statement Canada's
 * licence asks for (BC's terrain is Canada's) and links "others" to that
 * page (USGS, NOAA, ArcticDEM and the rest). The full list is also in the
 * open-source notices (build/notices.ts); saved packs and printed maps, which
 * cover BC, name the sources for BC (USGS, NOAA and Canada's statement).
 * Measured: with satellite and live fires on, the opening credits on a 320 px
 * phone stay below the crosshair.
 */
export const TERRAIN_CREDIT =
  'Terrain: Mapzen and <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank">others</a>. ' +
  'Canada terrain data contains information licensed under the Open Government Licence – Canada'

export const MAP_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  glyphs: GLYPHS_URL,
  sprite: SPRITE_URL,
  sources: {
    openmaptiles: { type: 'vector', url: TILEJSON_URL },
    // Our own Sentinel-2 PMTiles when configured, else Esri online only
    // (src/map/satellite-source.ts).
    satellite: satelliteSource(initialSatelliteKind()),
    // AWS open elevation tiles (terrarium encoding) for 3D terrain and hillshade.
    terrain: {
      type: 'raster-dem',
      tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'],
      encoding: 'terrarium',
      tileSize: 256,
      // z12 (~25 m pixels in BC), stretched smoothly above that: what offline
      // packs keep (docs/fire-packs.md), so hillshade looks the same with or
      // without signal. z13–14 would make a 1M ha pack ~0.5 GB bigger.
      maxzoom: 12,
      attribution: TERRAIN_CREDIT,
    },
  },
  layers: [
    background,
    { id: 'satellite', type: 'raster', source: 'satellite', layout: { visibility: 'none' } },
    ...rest.slice(0, reliefAt),
    {
      id: 'hillshade',
      type: 'hillshade',
      source: 'terrain',
      paint: { 'hillshade-exaggeration': 0.35 },
    },
    ...rest.slice(reliefAt),
  ],
}
