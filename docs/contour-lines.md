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

- **Thin lines, heavier ones among them, and the height written along the
  heavier ones**, with its unit: "1250 m", "4000 ft".
- **The step follows the zoom**, so the map never fills in solid. From each
  zoom in:

  | Zoom | Metres: every / heavier every | Feet: every / heavier every |
  |---|---|---|
  | under 10 | no lines | no lines |
  | 10 | 500 m / 1000 m | 1,000 ft / 2,000 ft |
  | 11 | 200 m / 400 m | 500 ft / 1,000 ft |
  | 12 | 100 m / 500 m | 500 ft / 2,500 ft |
  | 13 | 50 m / 250 m | 200 ft / 1,000 ft |
  | 14 and closer | 20 m / 100 m | 100 ft / 500 ft |

  On a 45° slope at BC's latitude the lines are never closer than 6 px
  (`test/contours-steps.test.ts` works it out for every zoom). From zoom 12
  every fifth line is heavier; at zooms 10 and 11 every second is, because
  with every fifth an ordinary mountain view had no height written on it
  (see Measured).
- **Metres or feet** follow Profile and settings → Altitude. The steps are
  round numbers in the unit chosen: in feet the lines are at 100 ft, 200 ft…,
  not metre lines relabelled.
- **One step for the whole view**, flat or in 3D: every line on the screen
  is at the step the row under the switch states, "A line every 20 m, a
  heavier one every 100 m." When the map comes to rest at a zoom with
  another step, the lines are all made again with it.
- **On the streets map** the lines are brown, as on a paper map, and sit
  under the map's water, roads and names. **On Satellite** they are a light
  line on a dark casing, so they show over dark forest and over snow.
- **In 3D** they lie on the ground like the rest of the base map, at the
  same step as flat. Turning the map in 3D costs more with the lines on
  (see Measured). Tilted, MapLibre draws far ground from coarser tiles,
  where that step would run together into a solid mass: tiles more than one
  zoom coarser than the view's own get no lines, and the row adds "None on
  the far ground, where they would crowd."
- **Imported maps are drawn over them.** A fire map's own contours are not
  doubled by ours where the map covers the ground.

| In feet (zoom 13: every 200 ft) | In 3D (zoom 14.2, tilted 55°: every 20 m) | The row in Layers |
|---|---|---|
| ![Lines every 200 ft, heavier and labelled every 1,000 ft](contour-lines/feet.jpg) | ![Contour lines lying on the raised ground in 3D, every one 20 m apart, running on from tile to tile](contour-lines/3d.jpg) | ![Layers: Contour lines, "A line every 100 ft, a heavier one every 500 ft."](contour-lines/layers-row.jpg) |

## What the row says

The switch being on never means lines are on the map; the row under it says
what is, for the view on the screen:

| In this view | The row says |
|---|---|
| Zoomed out past zoom 10 | Zoom in to see them: none are drawn this far out. |
| No tile of lines made yet (the terrain still coming) | Drawing the lines for this view… |
| Lines for all of it | A line every 50 m, a heavier one every 250 m. |
| Lines for part of it, no terrain for the rest | A line every 50 m, a heavier one every 250 m. No terrain for part of this view: no lines there. (in the warning colour) |
| No terrain, with signal | No lines here yet: the terrain for this view hasn’t loaded. (warning colour) |
| No terrain, no signal | No lines here: no terrain is saved for this view, and there is no signal. They draw wherever an offline area is saved. (warning colour) |
| Tilted, far ground left without lines | … None on the far ground, where they would crowd. |
| Terrain there, but some tiles couldn't be made (a phone short of memory, say) | … Some of the lines here couldn’t be made. (warning colour); none made at all: The lines for this view couldn’t be made. |
| A custom map open on its own (no base map round it) | Not drawn while a map is open on its own: they belong to the base map. |

A step is said only once a tile on the screen has been made with it.

## Where there is no terrain

The lines are made from terrain heights. Where the phone has none for a
place (no signal, and no offline area saved that covers it), **no lines are
drawn there and nothing stands in for them**.

| Terrain for part of the view, no signal | No terrain anywhere in the view, no signal |
|---|---|
| ![Lines on the left where terrain was kept, bare map on the right; the row says so in the warning colour](contour-lines/no-signal-part.jpg) | ![No lines; the row says no terrain is saved for this view and there is no signal](contour-lines/no-signal-none.jpg) |

Both were taken with the web server stopped and every outside host
unreachable, after one visit with signal to the place on the left.

When terrain for a place arrives later (signal back and the base map's own
retry, or the map moved there), the tiles of lines that lacked it are made
again without the person doing anything. A tile is never given up on while
the map holds terrain for it that the lines haven't read: after waiting
12 s for the map (a slow connection, a long flight), the map's terrain for
the view is read again before the tile is made. And each time the map comes
to rest, terrain the map holds that a tile lacked (let go of here, or a read
of it that failed a while ago) is read, and the tile made again: a moment
after the map stops, once it has stopped loading terrain, and never a tile
the map is asking for (new ground at the screen's edge is the map's to
load). The switch never needs turning off and on.

Terrain the map failed to get while the switch was on is never read by the
lines: it comes when the map gets it. Failures from before the switch was
turned on aren't known to the lines. Switched on where the map has already
failed (a server error, no signal), the lines ask for that tile again at
each rest at least 15 s apart: one request per tile per rest, not a loop
(six rests gave five or six requests in the reviewer's run). It can help:
when the server came back, one rest drew 32 lines while the hill shading
there was still blank.

## Offline first: the map's own terrain

Contour lines are made **on the phone**, from **the terrain tiles the map
itself loads** for hill shading and 3D (Terrarium tiles, zooms 6 to 12), at
the zoom the map chose for each place. Every terrain tile MapLibre asks for
goes through one of the app's own tile protocols (a saved area first, then
the network, where on the website the service worker answers from its copy
when there is no signal), and while the switch is on a copy of each is kept
for the lines (`src/lib/map-terrain.ts`). Nothing done there for the lines
can hold up or fail the map's own tile: the hook catches whatever the lines'
side throws (a copy that can't be made, a worker that won't take a
message), and the lines are planned and made a moment later, outside the
map's request. A failure on the lines' side costs only the lines of that
tile, and the row says so.

So:

- **The lines draw wherever the map has terrain for the view**, with signal
  or without, at every zoom from 10 up: in a saved offline area, and on the
  website wherever terrain was kept from looking with signal.
- **The layer adds no terrain request of its own** (except the two cases
  below and above: a view already on screen when the switch is turned on,
  and terrain the map failed to get before it was on). Over the same eight
  views from zoom 10.3 to 16.4, with the browser's cache and the service
  worker bypassed, the map asked for the same terrain tiles with the layer
  off and with it on (20 requests, 1.48 MB, both ways), and on a slow connection, 24
  eased pans asked for each tile once either way (1.5 s delay, 60 kB/s: 8 requests for 8 tiles both ways).
- The one read of its own: when the switch is turned on with a view already
  on screen, the map has that view's terrain and asks for none, so the
  terrain tiles the map uses for the view are read once more from where the
  map got them (the saved area, else the same address, which the phone's
  cache or service worker usually answers). Nothing else is ever read.

A tile of lines (512 px) at zoom *z* covers the ground of the 256 px terrain
tile at zoom *z*. Flat, below zoom 12, the map's terrain is one or two zooms
finer than its tiles of lines, so a tile is read from four or sixteen
terrain tiles; from zoom 12 on, from one terrain tile or a part of one; in
3D, often from a coarser one. A tile waits for the terrain the map is
loading, and its neighbours' too where they are in view. Where a neighbour
isn't there (the edge of what the map loaded), the samples on that edge are
the mean of this side's terrain alone; when the neighbour comes, the tile is
made again.

**Where lines join exactly, and where they can step.** Two tiles side by side
read from terrain of the same zoom work out the same heights along their
shared edge, so a line leaves one exactly where it enters the next: always
on a flat map (0 crossings off by more than 1 px over fresh views in the
reviewer's runs), and between tiles of the same zoom in 3D. In 3D,
neighbouring tiles at different distances are drawn from terrain of
different zooms, and there a line can step sideways at the tile edge. Over
five places tilted 55° (reviewer's measures):

| Map zoom | Crossings off by more than 1 px | Largest | Median where tiles meet at different zooms |
|---|---|---|---|
| 11.5 | 1 to 23 of 45 to 67 | 36 px (Mount Robson) | 0.5 to 2.7 px |
| 12.5 | up to 20 of 68 | 80 px (Robson, near-flat ground) | 0.5 to 2.7 px |
| 13.3 and closer | nearly none (three at Whistler) | 15 px | under 2 px |

The large steps are on near-flat ground, where a small difference in height
moves a line far. Going from 3D back to flat at zooms 10.6 and 11.5 left
steps of up to 1.9 px until the tiles were made again.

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
| `steps.ts` | The steps for each zoom, in metres and feet |
| `png.ts` | Opens a terrain tile's PNG byte by byte (fflate, already in the app) and gives its heights. A worker on iOS 15 has no canvas to read pixels with. Every chunk's checksum and the packed rows' own are checked, and nothing but 256 × 256 is opened, so a damaged tile is refused, never read as wrong heights. Terrarium's "no height here" (0, 0, 0) is left out of every sum |
| `grid.ts` | Which terrain tiles a tile of lines reads at each zoom, and its 129 × 129 heights (one every 4 px of screen), each the mean of the terrain under it |
| `isolines.ts` | Marching squares: the lines through a grid of heights, joined into whole lines and rings; none through ground with no heights |
| `tile.ts`, `mvt.ts` | Thins the lines (to half a pixel) and writes them as a vector tile |
| `engine.ts`, `contour-worker.ts` | The queue that makes tiles, one per turn, in a worker |
| `client.ts` | The page's side: keeps the map's terrain, picks the zoom of it for each tile, hands it to the worker, keeps what comes back, and asks the map for a tile again when terrain for it arrives |
| `status.ts` | The switch's remembered state, and what the row says |

`src/lib/map-terrain.ts` is where the app's tile protocols
(`src/lib/packs/protocol.ts`, `src/lib/outside-tiles.ts`) tell the client of
each terrain tile the map loads. `src/map/contour-layers.ts` gives MapLibre
the tiles through the `carmanah-contour://` protocol and adds one vector
source and three layers (casing, lines, heights) right above the hill
shading. The tiles' address carries the unit, the view's steps and the
coarsest tile drawn, so every tile on the screen is made the same way; a new
address (another step, unit or tilt) has every tile made again. MapLibre
then treats them as any other vector lines: it draws, labels, drapes and
stretches them.

**Off means off.** Until the switch is on, the source, the layers, the
protocol, the client and the worker do not exist, and no terrain is copied
or kept (`test/contours-switch.test.ts`, `test/map-terrain.test.ts`).
Switching off removes them and stops the worker.

**Bounded.**

- The worker opens PNGs and traces lines; the page only keeps bytes. One
  tile is made per turn, so a tile the map no longer wants is dropped before
  it is made.
- Where a worker can't start, or falls over, the same code runs on the page,
  still one tile per turn. The page keeps its own copy of every terrain tile
  it hands over, so nothing is lost when a worker falls over.
- At most 128 of the map's terrain PNGs are kept (16 MB at most, about 10 MB
  in practice), at most 40 terrain tiles are held open in the engine (0.26 MB
  each), at most 192 made tiles are kept (a few kB each), and a grid that
  would need more than 400 levels or 200,000 pieces of line (noise, not
  ground) gives no lines. A tile waits no more than 12 s for terrain.
- Sea level and below are never drawn: the terrain tiles carry the sea
  floor, which is no part of a fire map.

Colours are `--contour-*` in `src/theme.css`, the same in both looks (the
map under them doesn't change with the look).

## Measured

Headless Chrome 159 on a Mac (M4 Pro), phone-size window, the production
build with its service worker. Scripts and logs are kept with the project's
working notes, not in the repo.

**No signal, where the map has the terrain.** With signal and the layer
off, four places were looked at; then the web server was stopped, every
outside host made unreachable, `navigator.onLine` set false, and the layer
turned on:

| View | Lines on screen | The row |
|---|---|---|
| -123.03, 49.9 at zoom 12.4 | 20 | A line every 100 m, a heavier one every 500 m. |
| -122.2, 50.4 at zoom 10.4 | 9 | A line every 500 m, a heavier one every 1,000 m. |
| -122.2, 50.0 at zoom 11.3 | 33 | A line every 200 m, a heavier one every 400 m. |
| -122.5, 49.75 at zoom 13.3 | 30 | A line every 50 m, a heavier one every 250 m. |
| A place never looked at, zoom 13 | 0 | No lines here: no terrain is saved for this view, and there is no signal. … |

**Terrain requests.** Eight views from zoom 10.3 to 16.4, browser cache and
service worker bypassed: 20 terrain requests (1.48 MB) with the layer off,
the same 20 with it on. On a slow connection (1.5 s delay, 60 kB/s), 24
eased pans into new ground: 8 requests for 8 tiles with the layer off, the
same 8 with it on, none asked twice.

**3D.** At -122.5, 49.75, zoom 14.2, tilted 55° and 60° with the 3D
button's terrain: every line on screen at a multiple of 20 m (the smallest
gap between two heights on screen: 20 m), the row "A line every 20 m, a
heavier one every 100 m. None on the far ground, where they would crowd."
At rest there (the 3D button pressed, nothing happening), the map drew 0
frames in 10 s with the layer off and 0 with it on, and made no tile of
lines: the lines and the 3D crosshair's watcher don't set each other off.

**Old phones: CPU slowed 6x.** The same 13 s of panning and zooming between
zoom 12.2 and 14.5 over mountains, tiles from the service worker's cache, 7
runs each way, medians:

| | Layer off | Layer on | Layer on, no worker (the page makes the lines) |
|---|---|---|---|
| Script time per frame | 4.5 ms | 5.2 ms | 5.9 ms |
| Frames over 50 ms, of about 800 | 0 | 0 | 0 |
| Frames over 50 ms, all 7 runs | 0 of 5,554 | 0 of 5,667 | 2 of 5,692 |
| Frames over 100 ms, all 7 runs | 0 | 0 | 0 |

**Turning the map in 3D costs more with the lines on.** At 6x slower CPU,
tilted 55° with the 3D button's terrain, the reviewer's runs (12 or 8
interleaved runs each way, medians):

| Turn | Layer off | Layer on |
|---|---|---|
| ±40° over 4.5 s at Whistler, zoom 14.2 | 33.3 ms of script a frame; 7.4% of frames over 50 ms | 39.0 ms; 21.6% |
| The same at -122.5, 49.75, zoom 14.2 | 24.9 ms; 2.4% | 29.8 ms; 7.1% |
| 90°, 180° and back over 9 s, the same place | 24.7 ms; 4.2% | 29.6 ms; 6.6% |

So about 4 to 8 ms more script a frame (15 to 25%) while turning in 3D at
6x slow-down (a later round measured 7.5 ms, 23%, at Whistler and 3.8 ms,
14%, at the second place); flat
maps are unchanged (5.0 against 5.6 ms a frame panning and zooming, see
above). That is the price of an optional layer, accepted. A profile shows no
contour code among the costs: each tile of lines that arrives makes MapLibre
draw the 3D ground under it again, and a turn brings about 30 new tiles in
9 s. Hiding the lines or the heights changed nothing measurable. Holding new
tiles back while the tilted map moved saved 0 to 1.3 ms, and left newly
seen ground bare while a finger was down: it was taken out. Taking the cost
lower would mean fewer tiles of lines when tilted (coarser near the camera,
less detail), or MapLibre drawing them into the 3D ground less often.

Making a tile took the worker 0.8 ms (median) and 3.8 ms at most, at full
speed: Chrome won't slow a worker, so the last column, where the same work
runs on the slowed page, is the one that bounds it. Real phones have not
been measured.

**The worker's file missing** (answering 404): 4 of 4 loads drew the same 62
lines as with the worker, every tile made on the page.

**Heights written** (the heavier lines' labels on screen), five BC places,
in a phone's view, metres / feet:

| Place | Zoom 10.2 | 11.2 | 12.2 | 13.2 | 14.2 |
|---|---|---|---|---|---|
| Whistler | 2 / 3 | 6 / 4 | 7 / 3 | 5 / 5 | 4 / 3 |
| Revelstoke | 2 / 6 | 5 / 8 | 3 / 2 | 2 / 1 | 1 / 1 |
| Kamloops | 1 / 1 | 2 / 3 | 0 / 0 | 0 / 1 | 2 / 1 |
| Smithers | 1 / 3 | 1 / 3 | 1 / 1 | 2 / 1 | 1 / 0 |
| Golden | 2 / 4 | 4 / 5 | 1 / 0 | 0 / 1 | 1 / 0 |

Before (a heavier line every fifth at zooms 10 and 11, a label bending no
more than 30° between letters, one every 320 px along a line), Kamloops and
Golden had none at either zoom in metres. At 45°, Kamloops at zoom 10.2
still had none: lines traced from real ground wiggle. A view with no height written from zoom 12 on has no heavier
line in it, or only short pieces of one (Golden at 13.2: the valley floor,
800 to 950 m, between the 750 m and 1000 m lines).

## Not done yet

- Contour lines on printed and exported maps, and in GeoPDFs.
- Slope or aspect shading.
- Contour lines in an exported KML.
- Terrain finer than zoom 12.
- Heights written on thinner lines: a view with no heavier line in it (a
  valley floor at zoom 13, say) has none written.
