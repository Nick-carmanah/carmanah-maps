# When there's no signal, or one weak bar

Crews are out of signal for hours or days, or have one bar that connects and
then never answers. The map says what is going on in both cases, in plain
words, and carries on with what is on the phone.

## For crews

**No map saved here.** When the map has nothing to draw under the pins (no
signal, and nothing saved for this place), it says so under the map's
buttons. **Go to …** fits the map to the nearest saved area, with how far
away it is; **Offline maps** opens the list of saved areas. With a weak
signal, or when the map couldn't start at all, there is also **Try again**:
it asks again only for what failed (never for what is already drawn), or
starts the map again; signal coming back does the same by itself. Pins,
tracks, imported maps and the blue dot carry on as usual. It isn't shown
over an imported map, nor while the map is still loading (moving to a new
place takes it back until that place's tiles have answered). When the phone
is slow to read a saved map (10 s or more with Maps in front), the note says
**The saved map is still opening** instead, with no advice to save it, and
goes when the map shows; there is nothing to try again. While it is still
reading its list of saved maps, it can't know yet whether one covers the
place, so it says **Still looking through the saved maps** and promises
nothing. A very coarse
map drawn in place (more than two zooms out, such as a saved area's
zoom-6 tile seen at zoom 11) counts as no map. While a track's banner is up
(recording, paused, or offered back after Maps closed), the note keeps to one
line ("No map here." with one way on, and Offline maps), so on a small phone
it doesn't push the map's buttons up under the banner. If the map's credits
are opened in full (their "i") meanwhile, the note steps aside until they
fold: on a 320 px phone it leaves them too narrow, and they would reach up
under the banner.

| Portrait, Dark | On its side, Sunlight |
|---|---|
| ![The map with a pin and the blue dot on a plain background, and under the map's buttons: "No map saved here. No signal. Save an area when you have signal." with "Go to Made-up fire, 104 km away", "Try again" and "Offline maps"](no-signal/no-map-port-dark.jpg) | ![The same note on a phone on its side, in the Sunlight look, the buttons side by side](no-signal/no-map-land-sunlight.jpg) |

Zoomed out past what a saved area keeps (they start at zoom 6), it says
**Zoomed out past the saved map** with **Zoom in**.

**This view isn't saved for offline use.** While there is signal, a quiet
line appears when the map has stayed still for 4 s on a place that isn't
saved, zoomed in to 10 or closer: **Save it** opens Offline maps, **✕** puts
it away until the app is opened again. It goes by itself on a saved area. It
lies beside the map's buttons, over the scale bar, so coming or going it
moves none of them: a tap aimed at Layers never lands on its ✕ (it once sat
under them and pushed them all up). Where it is narrow (a 320 or 375 px
phone upright) its words take a row of their own above its two buttons. It
shows only where all of it is on the map and can be used: 8 px or more from
the crosshair, its words and buttons whole inside it, and over or under
nothing else on the map (the coordinate bar, the map's buttons, the
recording banner, the navigation panel, Go to a position). Otherwise it
waits, unseen in its place, and shows again when there is room
(`src/lib/map-note.ts`): with a list docked under the map (Plan a route,
Project a point), the map credits open, a short map (a phone on its side
under about 320 px tall), the recording banner or navigation over it, or
Go to a position open over it. It is checked again whenever one of these
changes size, comes or goes, or moves without changing size (the recording
banner moves down when the navigation panel above it grows a line, as for a
weak fix; Go to a position follows the keyboard). While it
waits, a yellow dot on More says the view isn't saved (in the button's
name for a screen reader, and under Offline maps inside); ✕ on the note
puts both away. While a list is docked the bar is away, and its dot with
it, until the list closes; so is it while the phone's keyboard is up (the
bar stands down for it at any size, as when typing in Go to a position,
which the note waits under at 320 × 568 and 360 × 640 too), until the
keyboard goes.

![Beside the map's buttons, over the scale bar: "This view isn't saved for offline use." with "Save it" and ✕](no-signal/hint-port-dark.jpg)

**One weak bar.** A request to a server outside the phone gives up once that
server has sent nothing at all over the network for about 8 seconds, to it
or to any other request, then the app says so. On a slow connection that
still works, requests waiting their turn behind others (for their answer to
start, or for their part of a shared connection) aren't given up on while
the server is sending; only one stuck for 90 s while everything else arrives
is. Tiles that did fail while a server was slow are asked for again once it
answers, a few at a time: fetched first, and handed to the map only if they
came, so a retry never takes the map off the screen.

| What | Says, and does |
|---|---|
| Satellite | "Satellite isn't loading: the signal is too weak. Showing streets." (no signal: "Satellite needs signal. Showing streets.") |
| Live fires | "Couldn't update live fires: … Showing the fires saved 3 h ago.", or, with none saved, "None are saved on this phone yet." |
| A fire link or QR code | At 8 s: "Still waiting for example.org. The signal may be weak, or the website slow." It waits up to 30 s (a website can be slow to start sending), then "Couldn't download the map: example.org didn't answer in 30 s. The signal may be too weak, or the website busy." No signal says no signal; a website that won't let apps download its files says so, and how to get the file anyway |
| Send this area as a map | Says what can be done: save the area in More → Offline maps when there's signal, or move the box onto a saved area. Streets and terrain are checked apart: with only terrain's server down it says the map won't have hill shading and makes it without (in about 9 s, not stuck waiting for terrain). **Create map** is greyed out (Dark) or dashed (Sunlight) while it can't make a map |
| Heights on a pin | Left out after 8 s instead of waiting |
| Saving an area | A read that never answers counts as a dropped connection: "Waiting for signal…", then it carries on (these reads wait 20 s, as one is up to 2 MB) |

![Send this area as a map with no signal: the note says no map is saved on this phone yet and what to do, and Create map is greyed out](no-signal/send-area-port-dark.jpg)

**Locate on the move.** A tap on Locate brings the map to you as before: at
street level (zoom 15), or as close as the first position allows, coming
closer once the GPS is surer. After that each new position slides the map
to you and leaves the zoom alone: zoom in or out while it follows (a pinch
or the zoom buttons) and the map stays at that zoom; course-up keeps turning
it. Dragging the map stops following, and a tap on Locate starts it again
at street level. Driving, on a quad or in a helicopter, the map's tiles that
are on their way keep coming, so on one weak bar the map fills in as you go
(before, it waited until you stopped), and with no signal "No map saved
here" shows while it follows.

**Plain words.** A full phone says "This phone is full. Free some space (old
photos and videos, or offline areas you no longer need), then try again."
A file that couldn't be imported says which file and why. Nothing on screen
shows the browser's own error text.

**If the map stops working.** A drawing error shows "The map stopped
working" with **Reload** (and **‹ Home** in the crew app), never a blank
page. What is saved on the phone is kept.

![The safety screen: "The map stopped working", Reload and ‹ Home, and the version line](no-signal/safety-port-dark.jpg)

**Which version.** The foot of More → Profile and settings says which build
this is: the commit it was built from and that commit's date, e.g.
"Version 0.1.0 · 9ff44e0 of 26 Dec 2026 · crew app". Read it out to support.

![The foot of Profile and settings in the Sunlight look, with the version line](no-signal/settings-version-port-sunlight.jpg)

## How it's built

- **The time limit** is `fetchWithin()` in `src/lib/net.ts`. It gives up when
  the server has sent nothing over the network for `ANSWER_WAIT_MS` (8 s), to
  this request or any other, whether the answer hasn't started or has stopped
  part way; or when this request alone has heard nothing of its own for
  `REQUEST_CAP_MS` (90 s) while its server kept sending to others. Requests
  to one server take turns: over HTTP/1.1 (the terrain and Esri servers) the
  browser opens about six connections and the rest wait for their answer to
  start; over HTTP/2 (OpenFreeMap) all answers start at once and their bodies
  share one connection. Either way a request can hear nothing of its own for
  a long while as the others arrive, and isn't failed for it. A slow answer
  that keeps coming is never cut off. Strict waits keep their own limit
  whatever the server is doing: the map's TileJSON (4 s, so a saved copy is
  used and saved areas draw), reads while downloading a saved area (20 s),
  and links (30 s,
  saying "still waiting" at 8 s through `onSlow`). Time comes from
  `performance.now()`, which only moves forward (the phone's date can be
  changed). Coming back to the front gives requests in flight a fresh wait,
  twice at most; so does a timer that runs long after it was due (the app
  was asleep), which can happen before the page hears it is back. An answer
  the website's service worker took from its own cache is marked
  (`FROM_CACHE_HEADER`, set in `vite.config.ts`) and never counts as hearing
  from the server. The browser giving up by itself after a long silence (30 s
  for a secure connection that never finishes) counts as no answer. Errors
  carry `failure`: `offline`, `no-answer` or `server`. They are plain `Error`
  objects, as MapLibre only carries plain ones between its threads.
- **Map tiles.** MapLibre fetches tiles itself and has no time limit. Every
  outside tile (streets, terrain, Esri satellite) now goes through
  `carmanah-net://` (`src/lib/outside-tiles.ts`), or through the pack
  protocol when a saved area may hold it (`src/lib/packs/protocol.ts`), and
  both fetch within the limit. The net protocol fetches only the tile it
  names, from those three servers. The basemap's TileJSON keeps its shorter
  4 s wait, as a saved copy is ready.
- **No map here.** `hooks/useBasemapStatus.ts` watches the map's tile
  events (attached the moment the map is made). What is drawn is what
  MapLibre says it is drawing (its renderable tiles), at most two zooms
  coarser. Once every streets tile in view has answered, `mapNotice()`
  (`src/lib/no-map.ts`) decides what to say, and
  `components/MapNotice.tsx` shows it. What says every tile has answered
  is MapLibre's list of the tiles it holds (`getIds`), and of those, the
  view's own: each tile it holds that isn't drawn in place of another it
  holds (an ancestor of one). Those are the tiles it asked for to draw the
  view, at whatever zoom: flat, the view's zoom (past zoom 14 the server's
  zoom-14 tile drawn for the zoom on screen); in 3D (terrain, or tilted past
  about 60°) a zoom for each tile by its distance, so the ground at the
  centre is often a zoom out and far ground several. The coarser tiles it
  asks for to draw in place of failed ones don't count: it asks for those
  at each move, one zoom at a time, each with its own wait, and Locate
  following moves the map at every fix (past zoom 14 one of them is the
  same server tile, drawn for a zoom less). Every own tile must be loaded,
  holding data, or failed; only one still `loading` holds the note back,
  so a state MapLibre may add or rename later can't keep the note from
  being said. A tile it let go of and asks for again hasn't answered,
  whatever happened to it before. Once another of the view's tiles has
  failed, a tile on its way for 20 s (counted from when it was first seen
  on its way; each tile MapLibre asks for afresh is a new one to it, so
  one let go of and asked for again starts afresh) no longer holds the
  note back: network tiles fail at the 8 s limit, but one whose server
  keeps sending to others can wait up to 90 s, and a read from a saved
  area on the phone has no limit: once one has taken 10 s the note says
  the saved map is still opening instead (see "Not yet"). "No map" means an own
  tile in view has failed (at any zoom) and nothing is drawn. MapLibre
  also draws a tile it is loading again (`expired` after Try again's
  refresh, `reloading` when the source is loaded again), even a failed
  one with nothing in it, so a drawn tile counts as a map only when it is
  `loaded` or was heard to load (its `sourcedata` event), whatever
  happened to other copies of the same server tile. Past zoom 14 the one
  drawn for 14 stays a map while Try again loads the server tile again,
  until MapLibre next updates its tiles (a move): then it lets go of it,
  as the copy for 15 being loaded again counts as holding data, and the
  screen is blank until that one answers: with the note, unless another
  copy of the same server tile loaded meanwhile (the one for 15 is then
  taken to be on its way). The app's tile protocols hand
  MapLibre only the data, with no cache time, so it never loads a streets
  tile again by itself; a tile whose loading again fails is failed and
  leaves the screen.
  MapLibre takes up a new view's tiles as it next draws, a frame after a
  move without animation has ended (Locate following, closing Go to after
  a preview, any move with Reduce Motion), so its list at `moveend` is
  still of the view before: right after a move the note goes only if a
  tile there is on its way, and otherwise the hook looks again once
  MapLibre has drawn (the screen shows the view before until then). It
  does the same after a style change (streets shown again after
  satellite) and when the streets map's description comes after it failed
  to start. Through a move, the note stays while the own tile at the
  view's centre has failed: Locate following moves the map at every fix,
  and new ground asked for at the edges (or, in 3D, far ground handed to
  another zoom) doesn't make "no map here" untrue. `map.isSourceLoaded` is
  not the same thing: after any failure (a tile's, or the map's
  description's) it says every tile has answered until MapLibre next asks
  for a tile, others still on their way or not.
  It decides only where the list can't be read, or holds no streets tiles
  at all (streets hidden, or the map not started). What the hook says is
  kept in a store read with `useSyncExternalStore`, so a change made in
  one of MapLibre's events is on screen in the map's own frame: as React
  state it showed only a task later, and on a busy page the note stayed
  for a moment over a map that had moved on. Try again, and the phone's
  `online`, ask again only for tiles that failed, or call the streets
  source's `setUrl()` when it never started. Each failed tile is fetched
  first, away from the map (`src/lib/tile-prefetch.ts`): MapLibre counts a
  tile it is asked to load again as drawable while it waits, which hides the
  coarser tile drawn in its place and lets it go, so only tiles that came are
  handed to it as each comes, and the tile protocols give it them from
  memory. One tile from the server can be several tiles to MapLibre (above
  zoom 14, the one on screen and its zoom-14 copy), all loaded again at
  once, so every one gets it from memory: a tile is kept 5 s after the
  first takes it, each take a copy (MapLibre hands it to its worker, which
  empties it), at most 64 tiles and 16 MB in all. Only tiles MapLibre still
  holds as failed are asked for: the view's own, and the coarser ones it
  holds for them (it asks one zoom coarser at a time for a tile it lacks).
  Streets, terrain and (while it shows) satellite, at most 12 per source a
  round, 4 at a time: the least tried first, then the finest, so the view's
  own come before coarser ones. A move doesn't drop them (Locate following moves the map at every
  fix): each tile is looked at again just before it is fetched, one the map
  has let go of is skipped, and those still held finish and are drawn.
  Tiles that failed are also asked for again once a tile arrives over the
  network from their server (not from a saved area or the website's cache),
  at most every 10 s, and again 10 s after a round that brought some but not
  all. On its own the app asks for each tile five times at most, counted
  until it loads or MapLibre lets go of it (a tile being loaded again keeps
  its count; one that leaves the view and fails again later starts afresh);
  Try again and the phone's `online` always ask, and don't count. Either,
  while a round runs, gets a round of its own when that one ends, for the
  view as it is then ("Trying again…" shows for up to 12 s from the tap, and
  again when that round starts).
  Where the map is looking follows the map whenever it settles, but
  changes only on a move of 32 px or more, so redraws (a track point, the
  blue dot) don't restart the "not saved" line's 4 s wait.
- **Two MapLibre habits that hid the map on a weak bar.** The map's own
  layers (pins, tracks, live fires, the grid) were added on `load`, which
  waits for every outside tile in view to answer: with a connection that
  never answered, they never appeared. They are now added on `style.load`.
  And MapLibre draws again (firing `load` and `idle`) only when something
  changed on screen, which a failed tile doesn't: the hook asks it to.
- **Send this area** counts failed tiles per source after making the map
  (`tilesFailedUnwarned()`), so a terrain outage it warned about doesn't hide
  streets that dropped part way. Its hidden map leaves hill shading out when
  terrain's server was found not answering (the whole page, even where some
  terrain is saved: when terrain's server isn't answering, the page has no
  hill shading), says so on the finished map's screen too, and draws again
  after a failed tile, so it never waits out its 90 s limit for terrain.
- **Plain words** are `plainError()` in `src/lib/plain-errors.ts`. The app's
  own messages pass through; the browser's are put into words.
- **The safety screen** is `components/SafetyScreen.tsx`, around `<App />` in
  `src/main.tsx`. It uses only the look's colours.
- **The version** is set when the app is built (`build/build-info.ts`): the
  package version, this repo's commit from git (`CARMANAH_MAPS_COMMIT`
  overrides it; `GITHUB_SHA` only where there is no git, so another project's
  build running ours still shows ours), and that commit's date, so the same
  commit always builds the same files. Without git the date comes from
  `SOURCE_DATE_EPOCH`, or is left out.
- **Locate following** is MapLibre's location control with its camera taken
  over once the map has been brought to you (`followWithoutZooming()` in
  `src/map/locate.ts`, through the control's `_updateCamera`). MapLibre's
  own follow flies to every fix; a flight longer than a frame dips a hair
  under the zoom it ends at, and for that frame MapLibre wants the coarser
  tiles, so it cancels the ones on their way and asks for them again a
  frame later (above zoom 14 the same streets tile, under another zoom).
  Now the tap's move is still MapLibre's flight (fitted to the fix's
  accuracy, at most zoom 15), and every fix after it is one `jumpTo` of the
  middle: no frames in between, the zoom and the turn kept. A fix that
  allows a closer zoom than the map's (cell towers first, then the GPS)
  takes it in the same jump until the person zooms; a move under way (a
  pinch, the tap's flight) is left alone and the next fix catches up. The
  jumps are marked as the control's own (`geolocateSource`), like
  course-up's turns, so neither stops following; a pan by hand still does.

Tests: `test/net.test.ts` (the limit, against a real connection that never
answers, and a slow one), `test/outside-requests.test.ts` (each kind of
request), `test/no-map.test.ts`, `test/basemap-status.test.ts` (the hook,
on a stand-in map that, as MapLibre, says every tile has answered once
one fails, and takes up a view's tiles when it next draws, not at
`moveend`), `test/mapview-wiring.test.ts` (MapView on a stand-in
MapLibre: layers at `style.load`, the repaint, Try again),
`test/plain-words.test.ts`, `test/safety-screen.test.ts`, and
`test/maplibre-internals.test.ts`, which checks what the app reads of
MapLibre's internals (`style.tileManagers`, `getRenderableIds`,
`getIds`, `getTileByID`, a tile's `overscaledZ` and states, the
location control's `_updateCamera`) and what the hook leans on (a
stand-in is an ancestor of the tile it stands for; in 3D the view's tiles
are at several zooms; a move or style change reaches the tiles before
`render`; `isSourceLoaded` after a failure; the `metadata` event) against
the installed library, and `test/locate-follow.test.ts` (Locate following on
MapLibre's own map, camera and location control, with a stand-in worker
that writes down every tile asked for and cancelled: fixes a second 5, 30
and 300 m apart at zoom 15, 13.5 and 16.2, the tap, a pan by hand,
course-up).

## Measured (2026-12-26)

Headless Chrome on a Mac, the built crew-app and website builds, every
outside address either unreachable ("no signal") or accepting the
connection and never answering ("one weak bar"). Seconds until the app said
something, before and after this change. "Never" is more than 45 s, with
nothing said.

| | No signal, before | No signal, after | Weak bar, before | Weak bar, after |
|---|---|---|---|---|
| No map saved here (nothing saved) | never | 0–0.4 | never | 5.5–5.7 |
| Pins and tracks drawn | only once the map is moved | 0–0.4 | never | 0.5–0.6 |
| Satellite falls back to streets | 0.2 (once the map has loaded) | 0.8–1.0 | never | 9.8 |
| Live fires | 0 (wrong words) | 0 | 30 (wrong words) | 8.4–8.9 |
| A fire link | 0.1–0.3 (wrong words) | 0–0.1 | 30 (wrong words) | "still waiting" at 8.8–9.0, gives up at 30.2 |
| Send this area, Create map | 0 (wrong advice) | 0 | 35, or never on the website (wrong advice) | 7.3 |

A slow connection that works, and the cases around it: a local stand-in for
every server, sending 40 kB/s in all after 0.8 s, made-up content. "First
try" is the first version of this change, which counted time a request
spent waiting its turn.

| | Before | First try | After |
|---|---|---|---|
| Satellite, 20 tiles of 32 kB | all in 22.5 s | switched to streets; 2 tiles failed; 91 s | all in 22.6 s, none failed |
| Live fires (60 kB) | 9.9 s | 9.9 s | 9.9 s |
| A fire link (70 kB) | 11.4 s | 11.4 s | 11.4 s |
| A website that starts sending after 12 s | 12.3 s, nothing said meanwhile | failed at 8.4 s, blaming the signal | "still waiting" at 8 s, then 12.4 s |
| A drawn map, then the signal flaps and nothing answers | stays drawn | blanked, "No map saved here" | stays drawn |
| Weak first start, then Try again once signal improves | no note | note at 4.3 s; Try again did nothing | note at 4.1 s; map drawn 0.3 s after Try again |
| Send this area, terrain's server not answering | "13 map tiles will download" (no word about hill shading) | blocked, "no signal" | "13 map tiles will download, but hill shading won't be on it", Create allowed |
| Send this area, streets' server failing | blocked, "Save it offline when you have signal" | "13 map tiles will download" (a map with no streets) | "the map server isn't working right now", Create switched off |

Asking again for failed tiles, in a real browser with MapLibre (half the
zoom-12 tiles never answer, zoom 10 drawn in their place, then one tile
arrives from the server). "Second try" is the version before the tiles were
fetched first. The colour on screen was read where each failed tile is.

| | Second try | After |
|---|---|---|
| No saved area underneath | the map asked to reload 2 tiles; both went from map to plain ground for 7–8 s | the tiles fetched first, got no answer; the map untouched, nothing went blank |
| A saved area's coarser tile underneath | 1 tile blank for 7.25 s | nothing went blank |
| The signal is back, so the retry succeeds | no blank frame | no blank frame; tiles handed to the map from memory, no second download |
| 12 kB/s, 20 satellite tiles | (main: all in 67.2 s) | all in 67.2 s, none failed |

The tile servers' protocols (2026-12-26): OpenFreeMap answers over HTTP/2,
the terrain tiles (S3) and Esri satellite over HTTP/1.1. Over HTTP/2 every
answer starts at once and the bodies share one connection: a stand-in that
starts all answers at once and sends the bodies strictly one after another
over one slow link, 20 satellite tiles of 32 kB. "Third try" is the version
that counted only an answer's own bytes once it had started.

| | Before (main) | Third try | After |
|---|---|---|---|
| 40 kB/s | all 20 in 20.2 s | switched to streets at 8.6 s | all 20 in 20.2 s, none failed |
| 12 kB/s | all 20 in 64.5 s | switched to streets at 8.6 s | all 20 in 64.5 s, none failed |
| Send this area, Create with terrain's server not answering | — | failed after 98 s ("the map style never finished loading") | map made in 8.7 s, without hill shading |

Asking again while the map moves: the streets tiles in view failed while the
server was silent; it answers again, each answer starting 2.5 s after its
request, and the map is nudged 3 px every second. "Fourth try" dropped the
retry whenever the map moved.

| | Fourth try | After |
|---|---|---|
| Nothing else drawn, the note up, Try again tapped | the failed tile still failed 40 s later | drawn 4 s after the tap |
| A coarser tile drawn, no note (asked again once a tile arrived) | all 4 failed tiles still failed 40 s later | all 4 drawn within 10 s of the server answering |

Locate following (2026-12-27): one fix a second for 30 s, the stand-in
streets server either answering each tile 2.5 s after its request or never
answering, the crew-app build unless it says so, counted from when the
tap's flight had landed. "Before" is `main` at b76e237. Requests per tile
are those for the tiles in view.

| | Before | After |
|---|---|---|
| Slow server, 30 m a fix, zoom 15: the view drawn | not while following (at 32 s, once stopped) | from 2 s, all the way |
| … requests per tile; cancelled while on screen | 54 and 57; 110 | 1; 0 |
| The same, 5 m a fix | drawn from 4 s; 12 and 19 requests; 30 cancelled on screen | drawn from 2 s; 1 request; none |
| The same, 300 m a fix | not while following; up to 17 requests a tile; 91 cancelled on screen | drawn from 3 s (new ground every second); 1 request a tile; none |
| The same at the person's own zoom, 13.5 or 16.2 | pulled back to 15 at the next fix; not drawn while following | stays at 13.5 / 16.2; drawn from 3 s |
| Server never answers, 30 m a fix | no tile ever failed; no note | tiles fail at the 8 s limit; "No map saved here" from 8 s, up for 21 of the 23 s after |
| The same, 300 m a fix | no tile failed; no note | tiles fail at 8 s; new ground every second holds the note back (up 2 s of 30) |
| A saved area, no network, 30 m a fix | 2 tiles read, each twice | each once |
| Website build, its server over HTTP/2 as OpenFreeMap's, slow | drawn from 2 s (its service worker finishes what MapLibre cancels, and the next ask finds it cached) | drawn from 3 s; 1 request |
| The same, never answers | no note (55 requests for 2 tiles) | note from 8 s, up for 22 of 23 s |

## Not yet

- Our own Sentinel-2 satellite file (`pmtiles://`, not set up yet) is read
  by the PMTiles reader, which has no time limit of its own. Its first check
  does (`checkSentinelFile`).
- A request that hears nothing of its own for 90 s while its server keeps
  sending to others gives up; on a connection slower than about 6 kB/s with
  many tiles in view that can be an honest wait. Failed tiles in view are
  asked for again when the server answers.
- Coming back to the front renews a request's wait twice at most, counted
  per request, not per silence: a third lock during one long download fails
  it.
- The late-timer rule also applies to the TileJSON's strict 4 s wait: a page
  too busy to run its timers for several seconds at start can delay the
  saved copy by another 4 s, twice at most.
- The failed terrain and satellite tiles the app remembers (to ask again)
  have no size limit; each is a few bytes, and where MapLibre's list of
  tiles can be read they are let go of once the map stops holding them.
- Locate's tap is still MapLibre's own flight to you: on the way it asks for
  tiles it then drops (the flight's, not the view's at the end), and a tap
  after a pan goes back to zoom 15 (or as close as the fix allows) whatever
  zoom the map was at. Only following after the tap keeps the zoom.
- In 3D (terrain, tilted), far tiles are drawn coarser than near ones by
  their distance, so moving forward hands some far ground to another zoom,
  as any move of a tilted map does. While the ground at the centre has
  failed the note stays through it; when the centre's own tile is asked
  for at another zoom, the note waits for it (up to the 8 s limit on a
  weak bar). Not measured on a phone.
- Through a move the note stays while the ground at the centre has
  failed, even if new ground at the edges is still on its way and then
  comes (it is drawn, and that takes the note back).
- Once another of the view's tiles has failed, a tile on its way for 20 s
  stops holding the note back, so on a server that answers some tiles
  slowly and keeps the 8 s limit from running out, the note can show while
  one of them is still coming. With every tile on its way and none
  failed, nothing is said until they answer or fail: network tiles at the
  8 s limit (up to 90 s while their server keeps sending to others).
- A tile read from a saved area on the phone has no time limit: the
  phone's storage has none, and the first tile also waits for the list of
  saved areas to be read (`registry.load()`: opening storage and reading
  every saved area's `pack.json`, many calls one after another, over the
  native bridge in the crew app). Failing such a read by a clock was
  tried and is wrong: a slow saved map then stays blank, as MapLibre never
  asks again for a tile that failed. So the read goes on however long it
  takes, the map protocol keeps the streets map's reads under way
  (`SavedReads` in `src/lib/packs/protocol.ts`, each from when the map
  asked for the tile, the wait for the list included, and ended when the
  read ends, with the tile, with nothing or with an error, or the map lets
  the tile go), and once one has been under way 10 s with the app in
  front, the note says the saved map is still opening, in place of "No map
  saved here". Time put away doesn't count towards the 10 s: the note is
  never put up while the page is hidden (a hidden page can go on running
  its timers), and coming back to the front starts the 10 s again; a note
  already up stays up through time away while its read lasts, so coming
  back never shows a blank map with no word. While a read still waits for
  the list of saved areas, nobody can know whether one covers the place,
  so the note says "Still looking through the saved maps" and promises
  nothing; once the list is read and a saved area's map is being read, it
  says the saved map is still opening. The hook looks a task after the
  reads change, so the list coming and the read then ending with nothing
  (the place isn't saved after all) never shows the promise between. When
  the read ends, the tile is drawn and the note goes once the map has
  looked at what the read brought (its next look after a streets tile
  answers or the map moves; 2 s at most), so where part of the view isn't
  saved, "No map saved here" doesn't flash up (0.1 to 0.3 s in headless
  Chrome) while MapLibre reads the tile. A read that never ends keeps the
  note up for as long as it lasts. Before 10 s nothing is said, as for any
  tile on its way.
- The map's description offline (`savedTileJson()`) also waits for the
  list of saved areas and for a read from the phone's database, with no
  limit: if those hang, no tile is ever asked for and nothing is said. So
  with the list of saved areas slow and no description kept from a visit
  with signal, nothing is said until the list is read: no tile's read is
  under way to count. Elevation and the PDF export's check for a saved
  tile have no limit either.
- After a minute or so of "still opening", the note could suggest closing
  and opening the app again. Not done.
- Not checked: a saved area removed while one of its reads is under way;
  and the PDF export's own map (`src/map/print-render.ts`), whose streets
  tiles go through the same protocol and so count in the same reads, which
  could have the map's note say "still opening" for the export's reads.
- Panning to new ground every few seconds while tiles hang keeps the map
  blank with no note for as long as it lasts (60 s in a headless Chrome
  run): each pan asks for new tiles, and they really are on their way.
- In fast 3D travel these waits can follow one another, as each move asks
  for new ground. Measured in headless Chrome with MapLibre 5.24.2, moving
  a tilted map at a steady speed over streets tiles that fail, the longest
  stretch with no note and nothing drawn was 18 to 21 s at 25 m/s, 30 to
  40 s at 60 m/s, and up to 94 s when tiles took 12 to 19 s to fail.
- When the map's description comes after it failed to start, it holds no
  tiles yet, so its tiles are asked for afresh and no note shows while
  they load. Failed tiles MapLibre still holds when its description is
  loaded again would become `expired`, and the note would stay until they
  load, as it does through Try again (the app loads it again only when the
  map never started).
- Right after a move the note about the view before stays until MapLibre
  draws the new view: a frame, or, with the page in the background, until
  it is shown again.
- A fix that comes during a pinch or the tap's flight is left out; the next
  one catches up, so after a long flight the map can jump a few seconds'
  travel.
- Where MapLibre's list of tiles can't be read (an update that renames it,
  which `test/maplibre-internals.test.ts` catches first), the note goes by
  `map.isSourceLoaded` as before, so it can show for a moment once one
  tile has failed while others are still on their way, and after a move
  without animation back to where tiles failed, until one of them answers.
- On a slow server the note can show once the view's own tiles have failed
  and be taken back when a coarser tile then arrives and is drawn.
- A move the app makes that changes the zoom while Locate follows (Show
  area, Go to from far out) doesn't end following: it takes the zoom as
  the person's, so the next fix brings the map back to the person at that
  zoom, which can be very wide. Before, it came back too, at 15. The app
  showing something should end following: that is for another change.
- With a fix's accuracy worse than about 250 m (the map still short of
  zoom 15), a course-up turn changes the zoom that fits it, so a fix can
  take the map a step closer.
- Following at 300 m a fix (about 1,000 km/h), new ground comes into view
  faster than the 8 s limit, so with no answer "No map" is mostly held
  back as still on its way.
- On the website, the service worker finishes fetching tiles MapLibre has
  let go (it doesn't pass the cancel on). From a server that speaks
  HTTP/1.1 (terrain, Esri satellite) those hold the browser's six
  connections, so after a long move (Locate's tap from far away, Go to) the
  view's own tiles can wait behind them and fail at the 8 s limit while the
  server is in fact sending: the page doesn't hear the worker's answers.
  Seen with a stand-in streets server over HTTP/1.1, standing still, before
  this change and after it alike; OpenFreeMap answers over HTTP/2, where it
  didn't happen.
- Try again has no minimum gap between taps (a tap while a round runs waits
  for it, so taps don't pile up requests).
- When streets' server and terrain are both unreachable, Send this area's
  map can be missing hill shading with no line saying so on the finished
  screen.
- One unsaved terrain tile that fails its check drops hill shading for the
  whole of Send this area's page.
- "Go to" with a long saved-area name can take the one-line note (while a
  track's banner is up) onto two lines.
- "Trying again…" is taken down 12 s after the tap even when the round
  already running takes longer; it comes back when the round asked for
  starts.
- While the track banner is up and the credits are open in full, the
  hidden note takes its Try again and Offline maps with it. If the credits
  first appear after their 6 s fold, they stay open, so the note stays
  hidden until the map is dragged or their "i" is tapped.
- A tile that arrives but can't be drawn is still tried five times, and
  each try can hide the coarser map drawn in its place for a moment.
