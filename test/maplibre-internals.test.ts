/**
 * What the app reads of MapLibre beyond its documented API
 * (hooks/useBasemapStatus.ts, the tiles held and drawn and when MapLibre
 * takes them up; map/locate.ts, the follow),
 * checked against the installed library itself: a MapLibre update that
 * renames any of it fails here, not quietly on a phone. (useBasemapStatus
 * falls back without them, but "No map saved here" would then go by its own
 * record of tiles instead of what is drawn. Without the location control's
 * camera hook, Locate would follow as MapLibre does: test/locate-follow.)
 *
 * These are text matches on the library's code: they catch a rename or a
 * rewrite of the lines they name, not a change of behaviour made elsewhere
 * in the library.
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
    expect(types).toMatch(/\n\toverscaledZ: number;/)
    expect(js).toMatch(/hasData\(\) \{\s*return this\.state === 'loaded' \|\| this\.state === 'reloading' \|\| this\.state === 'expired';/)
    expect(js).toMatch(/_reloadTile\(id, 'expired'\)/)
  })

  it('a tile carries its id (`tileID`) and state, and a tile that fails says which (the hook tells a failed tile from a map that never started by it)', () => {
    const tile = types.slice(types.indexOf('export declare class Tile {'), types.indexOf('\n}', types.indexOf('export declare class Tile {')))
    expect(tile).toMatch(/\n\ttileID: OverscaledTileID;/)
    expect(tile).toMatch(/\n\tstate: TileState;/)
    expect(classBody('TileManager')).toMatch(/this\._source\.fire\(new symbol_layout\.ErrorEvent\(symbol_layout\.ensureError\(err\), \{ tile \}\)\);/)
  })

  it('a tile is one object while held: a tile asked for afresh is a new one, its load is heard with it, and loading again never makes it "loading" (the hook keys its 20 s wait and "has loaded" on it)', () => {
    const tm = classBody('TileManager')
    expect(tm).toMatch(/\n {4}getTileByID\(id\) \{\s*return this\._inViewTiles\.getTileById\(id\);/)
    expect(tm).toMatch(/tile = new Tile\(tileID, this\._source\.tileSize \* tileID\.overscaleFactor\(\)\);/)
    expect(tm).toMatch(/this\._source\.fire\(new symbol_layout\.Event\('data', \{ dataType: 'source', tile, coord: tile\.tileID \}\)\);/)
    expect(tm).toMatch(/if \(tile\.state !== 'loading'\) \{\s*tile\.state = state;/)
    // Loading the source again makes every tile that hasn't failed 'reloading', one with nothing in it included.
    expect(tm).toMatch(/else if \(tile\.state !== 'errored'\) \{\s*this\._reloadTile\(id, 'reloading'\);/)
  })

  it('a tile taken back from MapLibre’s cache is the same object, its data and state kept; a tile is set to "loading" only when made; an aborted tile’s load is never heard; the map passes a tile’s load on as `sourcedata`', () => {
    const tm = classBody('TileManager')
    // From the cache: the same object, its state untouched (its fade, reload timer, id and feature state only).
    const fromCache = /tile = this\._outOfViewCache\.getAndRemove\(tileID\);\s*if \(tile\) \{([\s\S]*?)\n {8}\}\n\s*const cached = tile;/.exec(tm)
    expect(fromCache).not.toBeNull()
    expect(fromCache![1]).not.toMatch(/\.state\s*=/)
    // 'loading' is set in one place in the whole library: a new tile's constructor.
    expect(js.match(/\.state = 'loading'/g)).toHaveLength(1)
    expect(classBody('Tile')).toMatch(/constructor\(tileID, size\) \{[\s\S]*?this\.state = 'loading';/)
    // An aborted tile's load is never heard.
    expect(tm).toMatch(/if \(!tile\.aborted\) \{\s*this\._source\.fire\(new symbol_layout\.Event\('data', \{ dataType: 'source', tile, coord: tile\.tileID \}\)\);/)
    // The map passes each 'data' event on as `${dataType}data`: a tile's load as `sourcedata`, with the tile.
    expect(classBody('Map')).toMatch(/this\.on\('data', \(event\) => \{[\s\S]{0,120}?this\.fire\(new symbol_layout\.Event\(`\$\{event\.dataType\}data`, event\)\);/)
  })

  it('a tile is in one of six states; only "loading" is on its way (the hook counts any other name as answered, so a new one can’t keep "No map" from being said)', () => {
    expect(types).toMatch(/type TileState = "loading" \| "loaded" \| "reloading" \| "unloaded" \| "errored" \| "expired";/)
  })

  it('the view’s own tiles are those not drawn in place of another: a stand-in is an ancestor (scaledTo), and in 3D they are at several zooms', () => {
    const tm = classBody('TileManager')
    // A tile with no data is drawn from its parents, one zoom less at a time, or from loaded children kept.
    expect(tm).toMatch(/const parentId = tileID\.scaledTo\(overscaledZ\);/)
    expect(tm).toMatch(/this\._retainLoadedChildren\(retainTileMap, idealTilesWithoutData\)/)
    // scaledTo, as the hook's parentOf: past the server's last zoom the same server tile, else the canonical parent.
    expect(js).toMatch(
      /scaledTo\(targetZ\) \{[\s\S]{0,200}?const zDifference = this\.canonical\.z - targetZ;\s*if \(targetZ > this\.canonical\.z\) \{\s*return new OverscaledTileID\(targetZ, this\.wrap, this\.canonical\.z, this\.canonical\.x, this\.canonical\.y\);\s*\}\s*else \{\s*return new OverscaledTileID\(targetZ, this\.wrap, targetZ, this\.canonical\.x >> zDifference, this\.canonical\.y >> zDifference\);/,
    )
    // With terrain, or tilted past about 60°, each tile's zoom goes by its distance: no single zoom is the view's.
    expect(js).toMatch(/return \(!!options\.terrain \|\| transform\.pitch > maxConstantZoomPitch\);/)
  })

  it('a move, or a style change, takes effect on the tiles as MapLibre next draws, before it says `render` (why the hook looks again then)', () => {
    const map = classBody('Map')
    expect(map).toMatch(/this\.on\('moveend', \(\) => this\._update\(false\)\);/)
    expect(map).toMatch(/_update\(updateStyle\) \{[\s\S]{0,200}?this\._sourcesDirty = true;/)
    const render = map.slice(map.indexOf('_render(paintStartTimeStamp) {'))
    const at = (code: string) => {
      const i = render.indexOf(code)
      expect(i, code).toBeGreaterThan(-1)
      return i
    }
    // The ease's last frame (and its moveend) first; then the style (and styledata), then the tiles, then `render`.
    expect(at('this._renderTaskQueue.run(paintStartTimeStamp);')).toBeLessThan(at('this.style.update(parameters);'))
    expect(at('this.style.update(parameters);')).toBeLessThan(at('this.style._updateSources(this.transform);'))
    expect(at('this.style._updateSources(this.transform);')).toBeLessThan(at("this.fire(new symbol_layout.Event('render'));"))
  })

  it('isSourceLoaded says every tile has answered once any has failed, until it next asks for a tile (why the hook goes by the list where it can)', () => {
    const tm = classBody('TileManager')
    expect(tm).toMatch(/this\.on\('dataloading', \(\) => \{\s*this\._sourceErrored = false;/)
    expect(tm).toMatch(/this\.on\('error', \(\) => \{[\s\S]{0,120}?this\._sourceErrored = this\._source\.loaded\(\);/)
    expect(tm).toMatch(/loaded\(\) \{\s*if \(this\._sourceErrored\) \{\s*return true;/)
  })

  it('the streets map’s description arriving is a `metadata` sourcedata event (how the hook hears that a map that failed to start has started)', () => {
    expect(classBody('VectorTileSource')).toMatch(/sourceDataType: 'metadata'/)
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

  it('is 5.24: map/ground-under-crosshair.ts reaches into its camera and is made for it alone (on an update, check MapLibre’s own 3D, upstream #8543 and #8514, and take that out rather than widen it)', () => {
    const { version } = JSON.parse(readFileSync(join(DIST, '..', 'package.json'), 'utf8')) as { version: string }
    expect(version, 'keepCrosshairOnGround does nothing on another MapLibre: see its comment').toMatch(/^5\.24\./)
    expect(classBody('Map')).toMatch(/get version\(\) \{\s*return version(\$1)?;/)
  })

  it('in 3D its animated moves set each frame from the camera state asked for, ease to the place asked for, and leave the height frozen when they end (what map/ground-under-crosshair.ts makes up for: upstream #8543, #8514)', () => {
    const camera = classBody('Camera')
    // easeTo and flyTo: the frame's height is worked out on `transform`, then the frame is set from the state asked for…
    const frame = /if \(this\.terrain && !options\.freezeElevation\)\s*this\._updateElevation\(k\);\s*this\._applyUpdatedTransform\(tr\);/g
    expect(camera.match(frame)).toHaveLength(2)
    expect(camera).toMatch(/_applyUpdatedTransform\(tr\) \{[\s\S]*?this\.transform\.apply\(finalTransform, false\);/)
    expect(camera).toMatch(/_getTransformForUpdate\(\) \{[\s\S]{0,200}?this\._requestedCameraState \|\| \(this\._requestedCameraState = this\.transform\.clone\(\)\);/)
    expect(camera).toMatch(/this\.on\('moveend', \(\) => \{\s*delete this\._requestedCameraState;/)
    expect(camera).toMatch(/_updateElevation\(k\) \{[\s\S]{0,1200}?this\.transform\.setElevation\(/)
    expect(camera).toMatch(/_updateElevation\(k\) \{[\s\S]{0,400}?this\.transform\.setMinElevationForCurrentTile\(/)
    // …the requested state takes the height by these two setters (copied into it each frame)…
    const transform = classBody('MercatorTransform')
    for (const setter of ['setElevation(elevation)', 'setMinElevationForCurrentTile(elevation)']) expect(transform).toContain(`\n    ${setter} {`)
    // …easeTo eases to the ground of the place its helper names, the place asked for…
    expect(camera).toMatch(/const easeHandler = this\.cameraHelper\.handleEaseTo\(tr, \{\s*bearing,\s*pitch,\s*roll,\s*padding,\s*around,\s*aroundPoint,\s*offsetAsPoint,\s*offset: options\.offset,\s*zoom: options\.zoom,\s*center: options\.center,\s*\}\);/)
    expect(camera).toMatch(/this\._prepareElevation\(easeHandler\.elevationCenter\);/)
    const helper = classBody('MercatorCameraHelper')
    expect(helper).toMatch(/handleEaseTo\(tr, options\) \{[\s\S]{0,4000}?elevationCenter: center,/)
    // …and where its middle will end is worked out from the transform as upstream does.
    for (const part of ['clone()', 'setLocationAtPoint(lnglat, point)', 'screenPointToLocation(p, terrain)', 'setZoom(zoom)', 'setRoll(roll)', 'setPitch(pitch)', 'setBearing(bearing)', 'setPadding(padding)']) {
      expect(transform, part).toContain(`\n    ${part} {`)
    }
    expect(transform).toMatch(/get centerPoint\(\) \{/)
    expect(transform).toMatch(/this\.applyConstrain = \(lngLat, zoom\) => \{/)
    // Each style load makes a new camera helper, and says so ('projectiontransition').
    expect(classBody('Style')).toMatch(/this\.map\.migrateProjection\(projectionObjects\.transform, projectionObjects\.cameraHelper\);/)
    expect(camera).toMatch(/migrateProjection\(newTransform, newCameraHelper\) \{[\s\S]{0,200}?this\.cameraHelper = newCameraHelper;/)
    expect(classBody('Map')).toMatch(/migrateProjection\(newTransform, newCameraHelper\) \{[\s\S]{0,300}?this\.fire\(new symbol_layout\.Event\('projectiontransition', \{\s*newProjection: this\.style\.projection\.name,/)
    // The height is frozen for the move, and let go only by a move made with freezeElevation (a finger's fling).
    expect(camera).toMatch(/_prepareElevation\(center\) \{[\s\S]{0,300}?this\._elevationFreeze = true;/)
    expect(camera.match(/if \(this\.terrain && options\.freezeElevation\)\s*this\._finalizeElevation\(\);/g)).toHaveLength(2)
    // While it is not frozen, each frame puts the middle on the ground, from the terrain there.
    expect(classBody('Map')).toMatch(/if \(!this\._elevationFreeze && this\._centerClampedToGround\) \{\s*this\.transform\.setElevation\(this\.terrain\.getElevationForLngLatZoom\(this\.transform\.center, this\.transform\.tileZoom\)\);/)
    // A finger on the map freezes it and lets it go, the middle put on the ground under the crosshair.
    expect(classBody('HandlerManager')).toMatch(/this\._map\._elevationFreeze = false;\s*this\._terrainMovement = false;/)
    // crosshairGround reads the terrain tiles on screen and their heights as the pick of a point does.
    expect(types).toMatch(/getRenderableTiles\(\): Tile\[\];/)
    expect(types).toMatch(/getElevation\(tileID: OverscaledTileID, x: number, y: number, extent\?: number\): number;/)
    expect(types).toMatch(/getCameraLngLat\(\): LngLat;/)
    expect(types).toMatch(/getCameraAltitude\(\): number;/)
    expect(classBody('Terrain')).toMatch(/this\.getElevation\(tile\.tileID, x, y, coordsSize\)/)
  })

  it('in 3D it draws nothing nearer the camera than a fiftieth of the screen’s height, stands a camera that would be inside the ground on the ground at its own place, and sets the middle’s height before drawing each frame (what crosshairSight and the height set as a move ends follow)', () => {
    // The near plane, in the transform as nearZ (crosshairSight reads it; NEAR_PART if not), with the camera's distance.
    expect(classBody('MercatorTransform')).toContain('this._helper._nearZ = this._helper._height / 50;')
    expect(types).toMatch(/get nearZ\(\): number;/)
    expect(types).toMatch(/get cameraToCenterDistance\(\): number;/)
    // A camera under the ground at its own place is lifted only to the ground there, by tilting less (why `tooClose`).
    const camera = classBody('Camera')
    expect(camera).toMatch(/_elevateCameraIfInsideTerrain\(tr\) \{[\s\S]{0,400}?const minAltitude = this\.terrain \? this\.terrain\.getElevationForLngLatZoom\(cameraLngLat, tr\.zoom\) : 0;\s*if \(cameraAltitude < minAltitude\) \{\s*const newCamera = this\.calculateCameraOptionsFromTo\(cameraLngLat, minAltitude, tr\.center, tr\.elevation\);/)
    expect(camera).toMatch(/modifiers\.push\(tr => this\._elevateCameraIfInsideTerrain\(tr\)\);/)
    // A frame: its moves' steps first (moveend among them), then the middle's height from the terrain, then the drawing,
    // then `render`; heightNow sets the same two, the same way, as a move ends.
    const map = classBody('Map')
    const render = map.slice(map.indexOf('_render(paintStartTimeStamp) {'))
    const steps = [
      'this._renderTaskQueue.run(paintStartTimeStamp);',
      'this.transform.setMinElevationForCurrentTile(this.terrain.getMinTileElevationForLngLatZoom(this.transform.center, this.transform.tileZoom));',
      'if (!this._elevationFreeze && this._centerClampedToGround) {\n                this.transform.setElevation(this.terrain.getElevationForLngLatZoom(this.transform.center, this.transform.tileZoom));',
      'this.painter.render(this.style, {',
      "this.fire(new symbol_layout.Event('render'));",
    ]
    const at = steps.map((step) => render.indexOf(step))
    expect(at.every((i) => i >= 0), JSON.stringify(at)).toBe(true)
    expect([...at].sort((a, b) => a - b)).toEqual(at)
    expect(types).toMatch(/getCenterClampedToGround\(\): boolean;/)
    // MapLibre's pick of a pixel in 3D: drawn again first when its depth is marked dirty (crosshairSight marks it).
    expect(classBody('Painter')).toContain('this.terrainFacilitator = { depthDirty: true, coordsDirty: false, matrix: symbol_layout.identity(new Float64Array(16)), renderTime: 0 };')
    expect(classBody('Painter')).toMatch(/maybeDrawDepth\(requireExact\) \{[\s\S]{0,500}?let doUpdate = this\.terrainFacilitator\.depthDirty;/)
    expect(classBody('Terrain')).toMatch(/pointCoordinate\(p\) \{[\s\S]{0,200}?this\.painter\.maybeDrawDepth\(true\);\s*this\.painter\.maybeDrawCoords\(\);/)
    expect(classBody('Terrain')).toMatch(/const tile = tileID && this\.tileManager\.getTileByID\(tileID\);\s*if \(!tile\) \{\s*return null;/)
    expect(types).toMatch(/pointCoordinate\(p: Point\): MercatorCoordinate;/)
  })
})
