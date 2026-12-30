# Contour lines

Lines of equal height, drawn on the base map when **Layers → Contour lines**
is switched on. Off until someone turns it on; remembered on the phone after
that, like the other layer switches.

| Off | On |
|---|---|
| ![The streets map with hill shading only](contour-lines/off.jpg) | ![The same view with contour lines: a line every 50 m, heavier and labelled every 250 m](contour-lines/on.jpg) |

Every picture here is the public streets map (OpenStreetMap data, through
OpenFreeMap) and the public terrain tiles, in the Coast Mountains north of
Vancouver, taken at phone size in headless Chrome. Nothing imported is on
them. These two are at zoom 13.

## What a crew member sees

- **Thin lines, a heavier one every fifth, and the height written along the
  heavier ones**, with its unit: "1250 m", "4000 ft".
- **The step follows the zoom**, so the map never fills in solid. From each
  zoom in:

  | Zoom | Metres: every / heavier every | Feet: every / heavier every |
  |---|---|---|
  | under 10 | no lines | no lines |
  | 10 | 500 m / 2500 m | 2,000 ft / 10,000 ft |
  | 11 | 200 m / 1000 m | 1,000 ft / 5,000 ft |
  | 12 | 100 m / 500 m | 500 ft / 2,500 ft |
  | 13 | 50 m / 250 m | 200 ft / 1,000 ft |
  | 14 and closer | 20 m / 100 m | 100 ft / 500 ft |

  On a 45° slope at BC's latitude the lines are never closer than 6 px
  (`test/contours-steps.test.ts` works it out for every zoom).
- **Metres or feet** follow Profile and settings → Altitude. The steps are
  round numbers in the unit chosen: in feet the lines are at 100 ft, 200 ft…,
  not metre lines relabelled.
- **The row in Layers says what is on the map in this view**: "A line every
  20 m, a heavier one every 100 m." It changes as the map is zoomed.
- **On the streets map** the lines are brown, as on a paper map, and sit
  under the map's water, roads and names. **On Satellite** they are a light
  line on a dark casing, so they show over dark forest and over snow.
- **In 3D** they lie on the ground like the rest of the base map.

| In feet (zoom 13: every 200 ft) | In 3D | The row in Layers |
|---|---|---|
| ![Lines every 200 ft, heavier and labelled every 1,000 ft](contour-lines/feet.jpg) | ![Contour lines lying on the raised ground in 3D](contour-lines/3d.jpg) | ![Layers: Contour lines, "A line every 100 ft, a heavier one every 500 ft."](contour-lines/layers-row.jpg) |
- **Imported maps are drawn over them.** A fire map's own contours are not
  doubled by ours where the map covers the ground.

## Where there is no terrain

The lines are made from terrain heights. Where the phone has none for a
place (no signal, and no offline area saved that covers it), **no lines are
drawn there and nothing stands in for them**. The switch being on never
means lines are on the map; the row under it says what is:

| In this view | The row says |
|---|---|
| Zoomed out past zoom 10 | Zoom in to see them: none are drawn this far out. |
| Terrain for all of it | A line every 50 m, a heavier one every 250 m. |
| Terrain for part of it | A line every 50 m, a heavier one every 250 m. No terrain for part of this view: no lines there. (in the warning colour) |
| No terrain, with signal | No lines here yet: the terrain for this view hasn’t loaded. (warning colour) |
| No terrain, no signal | No lines here: no terrain is saved for this view, and there is no signal. They draw wherever an offline area is saved. (warning colour) |
| A custom map open on its own (no base map round it) | Not drawn while a map is open on its own: they belong to the base map. |

| Terrain for part of the view, no signal | No terrain anywhere in the view, no signal |
|---|---|
| ![Lines on the left where terrain was kept, bare map on the right; the row says so in the warning colour](contour-lines/no-signal-part.jpg) | ![No lines; the row says no terrain is saved for this view and there is no signal](contour-lines/no-signal-none.jpg) |

Both were taken with the web server stopped and every outside host
unreachable, after one visit with signal to the place on the left.

When terrain may have arrived (signal comes back, an offline area finishes
saving, or the map is moved 15 s or more later with signal), the places that
came out empty are made again without the person doing anything.

A tile whose own terrain is there but whose neighbour's is not (the edge of
a saved area) is drawn from its own terrain. Lines there can sit up to half
a terrain pixel (about 12 m at zoom 13) off at that one edge until the
neighbour arrives.

## Offline first

Contour lines are made **on the phone**, from the same terrain tiles the app
already uses for hill shading, the height under the crosshair and 3D
(Terrarium tiles, zooms 6 to 12). Nothing new is hosted, nothing more is
downloaded or saved for them, and the site's content security policy is
unchanged.

Terrain is read from where the rest of the app reads it
(`src/lib/elevation.ts` does the same):

1. an offline area saved on the phone (`terrain.pmtiles` in the area);
2. otherwise the network, within the app's time limit. On the website the
   service worker answers from the tiles it has kept when there is no signal.

So with an offline area saved, the lines draw in it at every zoom with no
signal. On the website, places only *looked at* with signal have the terrain
for the zooms they were looked at: lines draw there offline at those zooms.

A tile of lines at zoom *z* reads the terrain tile at zoom *z* − 1 that
covers it (zoom 12 for *z* 13 and closer), and up to three neighbours for the
one row of pixels beyond its edge, so that lines leave one tile exactly where
they enter the next.

## Zoomed in past the terrain

The terrain has one height for about every 25 m of ground (zoom 12 at BC's
latitude). Lines are made for zooms 10 to 15; closer than 15 the map
stretches the zoom 15 lines.

- Past zoom 13 the lines carry **no more detail**: they are the same heights,
  drawn larger. Between two heights the ground is taken as an even slope
  (bilinear), so a line doesn't turn into 25 m stair steps; but zoomed
  right in it is plainly made of straight runs with a corner about every
  25 m of ground, and fewer lines cross the screen. That is the terrain's
  own grain showing, and it is left showing: rounding the corners would
  draw a shape the heights don't hold.

  ![Zoom 16.5: three 20 m lines cross the screen, as straight runs with corners](contour-lines/zoom-16.jpg)
- 20 m (100 ft) is the finest step at any zoom. Finer lines would claim
  detail the heights don't have.
- Whatever is narrower than the 25 m between heights (a gully, a bench, the
  lip of a cliff) is not in the terrain, so it is not in the lines, at any
  zoom. They are for reading the shape of the country, not for placing a
  line on the ground.

## How it works

`src/lib/contours/` (no page, no map: it runs in a worker and under test):

| File | What it does |
|---|---|
| `steps.ts` | The step for each zoom, in metres and feet |
| `png.ts` | Opens a terrain tile's PNG byte by byte (fflate, already in the app) and gives its heights. A worker on iOS 15 has no canvas to read pixels with |
| `grid.ts` | Which terrain tiles a tile of lines reads, and its 129 × 129 heights (one every 4 px of screen) |
| `isolines.ts` | Marching squares: the lines through a grid of heights, joined into whole lines and rings |
| `tile.ts`, `mvt.ts` | Thins the lines (to half a pixel) and writes them as a vector tile |
| `engine.ts`, `contour-worker.ts` | The queue that makes tiles, one per turn, in a worker |
| `client.ts` | The page's side: gets the terrain, hands it to the worker, keeps what comes back |
| `status.ts` | The switch's remembered state, and what the row says |

`src/map/contour-layers.ts` gives MapLibre the tiles through the
`carmanah-contour://` protocol and adds one vector source and three layers
(casing, lines, heights) right above the hill shading. MapLibre then treats
them as any other vector lines: it draws, labels, drapes and stretches them.

**Off means off.** Until the switch is on, the source, the layers, the
protocol, the client and the worker do not exist
(`test/contours-switch.test.ts`). Switching off removes them and stops the
worker.

**Bounded.**

- The worker opens PNGs and traces lines; the page only waits for bytes. One
  tile is made per turn, so a tile the map no longer wants is dropped before
  it is made, and its terrain download is cancelled when nobody else waits
  for it.
- Where a worker can't start, or falls over, the same code runs on the page,
  still one tile per turn.
- At most 20 terrain tiles are held open (0.26 MB each: 5 MB), at most 96
  made tiles are kept (a few kB each), and a grid that would need more than
  400 levels or 200,000 pieces of line (noise, not ground) gives no lines.
- Sea level and below are never drawn: the terrain tiles carry the sea
  floor, which is no part of a fire map.

Colours are `--contour-*` in `src/theme.css`, the same in both looks (the
map under them doesn't change with the look).

## Measured

Headless Chrome 159 on a Mac (M4 Pro), phone-size window, the production
build with its service worker, CPU slowed 6x on the page. The same 13 s of
panning and zooming between zoom 12.2 and 14.5 over mountains, 7 runs each
way, medians:

| | Layer off | Layer on | Layer on, no worker (the page makes the lines) |
|---|---|---|---|
| Script time per frame | 8.2 ms | 8.5 ms | 10.4 ms |
| Frames over 50 ms, of about 790 | 1 | 0 | 2 |
| Frames over 100 ms | 0 | 0 | 0 |
| Longest frame | 50 ms | 50 ms | 100 ms |

Making a tile took the worker 1.2 ms (median) and 8.8 ms at most, at full
speed: Chrome won't slow a worker, so the last column, where the same work
runs on the slowed page, is the one that bounds it. The Mac was busy with
other work during these runs (load average over 80), so slow frames turn
up with the layer off too. Real phones have not been measured.

## Not done yet

- Contour lines on printed and exported maps, and in GeoPDFs.
- Slope or aspect shading.
- Contour lines in an exported KML.
- Terrain finer than zoom 12.
