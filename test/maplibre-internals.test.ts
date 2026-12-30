/**
 * What the app reads of MapLibre beyond its documented API
 * (hooks/useBasemapStatus.ts, the tiles held and drawn; map/locate.ts, the follow),
 * checked against the installed library itself: a MapLibre update that
 * renames any of it fails here, not quietly on a phone. (useBasemapStatus
 * falls back without them, but "No map saved here" would then go by its own
 * record of tiles instead of what is drawn. Without the location control's
 * camera hook, Locate would follow as MapLibre does: test/locate-follow.)
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const DIST = join(import.meta.dirname, '..', 'node_modules', 'maplibre-gl', 'dist')
const js = readFileSync(join(DIST, 'maplibre-gl-dev.js'), 'utf8')
const types = readFileSync(join(DIST, 'maplibre-gl.d.ts'), 'utf8')

/** The body of a class in the library's own code. */
function classBody(name: string): string {
  const start = js.indexOf(`class ${name} `)
  expect(start, `class ${name}`).toBeGreaterThan(-1)
  return js.slice(start, js.indexOf('\nclass ', start + 10) > 0 ? js.indexOf('\nclass ', start + 10) : start + 200_000)
}

describe('the installed MapLibre', () => {
  it('keeps each source’s tiles in style.tileManagers', () => {
    // 5.24.0: `{}`; 5.24.2: `Object.create(null)` (read the same way, by source id).
    expect(classBody('Style')).toMatch(/this\.tileManagers\s*=\s*(\{\}|Object\.create\(null\))/)
    expect(types).toMatch(/\btileManagers: (\{\s*\[_: string\]: TileManager;|Record<string, TileManager>;)/)
  })

  it('a tile manager lists what it is drawing, every tile it holds, and each tile by its id', () => {
    const tm = classBody('TileManager')
    expect(tm).toMatch(/\n {4}getRenderableIds\(/)
    expect(tm).toMatch(/\n {4}getIds\(\) \{/)
    expect(types).toMatch(/getIds\(\): string\[\];/)
    // A failed tile is held as 'errored', and stays so: MapLibre doesn't ask for it again by itself.
    expect(js).toMatch(/tile\.state = 'errored';/)
    expect(tm).toMatch(/\n {4}getTileByID\(id\)/)
    expect(types).toMatch(/getRenderableIds\(symbolLayer\?: boolean\): string\[\];/)
    expect(types).toMatch(/getTileByID\(id: string\): Tile \| undefined;/)
  })

  it('a tile has its canonical z/x/y and the zoom it is drawn for, and a refreshed tile counts as having data (why retries fetch first)', () => {
    expect(types).toMatch(/canonical: CanonicalTileID;/)
    // Past the source's last zoom, the view's own tiles are drawn for the zoom on screen; the coarser one drawn in a failed one's place, for a zoom less.
    expect(types).toMatch(/\n\toverscaledZ: number;/)
    expect(js).toMatch(/new (?:\w+\.)?OverscaledTileID\(it\.zoom === maxZoom \? overscaledZ : it\.zoom, it\.wrap, it\.zoom, x, y\)/)
    expect(js).toMatch(/hasData\(\) \{\s*return this\.state === 'loaded' \|\| this\.state === 'reloading' \|\| this\.state === 'expired';/)
    expect(js).toMatch(/_reloadTile\(id, 'expired'\)/)
  })

  it('has the documented calls the app relies on: refreshTiles, isSourceLoaded, setUrl, a source’s tiles', () => {
    expect(types).toMatch(/refreshTiles\(sourceId: string, tileIds\?: Array<\{/)
    expect(types).toMatch(/isSourceLoaded\(id: string\): boolean;/)
    expect(types).toMatch(/setUrl\(url: string\): this;/)
    expect(types).toMatch(/\n\ttiles: string\[\];/)
  })

  it("the location control moves the map only through its _updateCamera, which Locate's follow takes over", () => {
    const gc = classBody('GeolocateControl')
    // Its one camera move: a fly to the fix, fitted to its accuracy, marked as its own (kept for the tap).
    expect(gc.match(/fitBounds\(/g)).toHaveLength(1)
    expect(gc).toMatch(/this\._updateCamera = \(position\) => \{[\s\S]{0,600}?this\._map\.fitBounds\(newBounds, options, \{\s*geolocateSource: true/)
    expect(types).toMatch(/_updateCamera: \(position: GeolocationPosition\) => void;/)
    // Called at each fix while following, and by the tap that comes back to you.
    expect(gc).toMatch(/this\._updateCamera\(position\);/)
    expect(gc).toMatch(/this\._updateCamera\(this\._lastKnownPosition\);/)
    // A move marked as its own, or any zoom, doesn't stop following; a pan by hand does, and says so.
    expect(gc).toMatch(/if \(!event\.geolocateSource && this\._watchState === 'ACTIVE_LOCK' && !fromResize && !this\._map\.isZooming\(\)\) \{[\s\S]{0,600}?this\.fire\(new symbol_layout\.Event\('trackuserlocationend'\)\)/)
  })
})
