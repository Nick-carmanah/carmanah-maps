# When there's no signal, or one weak bar

Crews are out of signal for hours or days, or have one bar that connects and
then never answers. The map says what is going on in both cases, in plain
words, and carries on with what is on the phone.

## For crews

**No map saved here.** When the map has nothing to draw under the pins (no
signal, and nothing saved for this place), it says so under the map's
buttons. **Go to …** fits the map to the nearest saved area, with how far
away it is; **Offline maps** opens the list of saved areas. With a weak
signal there is also **Try again**. Pins, tracks, imported maps and the blue
dot carry on as usual. It isn't shown over an imported map, nor while the
map is still loading.

| Portrait, Dark | On its side, Sunlight |
|---|---|
| ![The map with a pin and the blue dot on a plain background, and under the map's buttons: "No map saved here. No signal. Save an area when you have signal." with "Go to Made-up fire, 104 km away" and "Offline maps"](no-signal/no-map-port-dark.jpg) | ![The same note on a phone on its side, in the Sunlight look, the buttons side by side](no-signal/no-map-land-sunlight.jpg) |

Zoomed out past what a saved area keeps (they start at zoom 6), it says
**Zoomed out past the saved map** with **Zoom in**.

**This view isn't saved for offline use.** While there is signal, a quiet
line appears when the map has stayed still for 4 s on a place that isn't
saved, zoomed in to 10 or closer: **Save it** opens Offline maps, **✕** puts
it away until the app is opened again. It goes by itself on a saved area.

![One line under the map's buttons: "This view isn't saved for offline use." with "Save it" and ✕](no-signal/hint-port-dark.jpg)

**One weak bar.** Every request to a server outside the phone gives up after
about 8 seconds without an answer, then says so:

| What | Says, and does |
|---|---|
| Satellite | "Satellite isn't loading: the signal is too weak. Showing streets." (no signal: "Satellite needs signal. Showing streets.") |
| Live fires | "Couldn't update live fires: … Showing the fires saved 3 h ago.", or, with none saved, "None are saved on this phone yet." |
| A fire link or QR code | "Couldn't download the map: the signal is too weak and the server didn't answer." No signal says no signal; a website that won't let apps download its files says so, and how to get the file anyway |
| Send this area as a map | Says what can be done: save the area in More → Offline maps when there's signal, or move the box onto a saved area. **Create map** is greyed out (Dark) or dashed (Sunlight) while it can't make a map |
| Heights on a pin | Left out after 8 s instead of waiting |
| Saving an area | A read that never answers counts as a dropped connection: "Waiting for signal…", then it carries on (these reads wait 20 s, as one is up to 2 MB) |

![Send this area as a map with no signal: the note says no map is saved on this phone yet and what to do, and Create map is greyed out](no-signal/send-area-port-dark.jpg)

**Plain words.** A full phone says "This phone is full. Free some space (old
photos and videos, or offline areas you no longer need), then try again."
A file that couldn't be imported says which file and why. Nothing on screen
shows the browser's own error text.

**If the map stops working.** A drawing error shows "The map stopped
working" with **Reload** (and **‹ Home** in the crew app), never a blank
page. What is saved on the phone is kept.

![The safety screen: "The map stopped working", Reload and ‹ Home, and the version line](no-signal/safety-port-dark.jpg)

**Which version.** The foot of More → Profile and settings says which build
this is, e.g. "Version 0.1.0 · built 26 Dec 2026 · 9ff44e0 · crew app". Read
it out to support.

![The foot of Profile and settings in the Sunlight look, with the version line](no-signal/settings-version-port-sunlight.jpg)

## How it's built

- **The time limit** is `fetchWithin()` in `src/lib/net.ts`: `ANSWER_WAIT_MS`
  (8 s) with no answer, or with no more of an answer, and it gives up. A slow
  answer that keeps coming is never cut off. Its errors carry `failure`:
  `offline`, `no-answer` or `server`. They are plain `Error` objects, as
  MapLibre only carries plain ones between its threads.
- **Map tiles.** MapLibre fetches tiles itself and has no time limit. Every
  outside tile (streets, terrain, Esri satellite) now goes through
  `carmanah-net://` (`src/lib/outside-tiles.ts`), or through the pack
  protocol when a saved area may hold it (`src/lib/packs/protocol.ts`), and
  both fetch within the limit. The net protocol fetches only the tile it
  names, from those three servers. The basemap's TileJSON keeps its shorter
  4 s wait, as a saved copy is ready.
- **No map here.** `MapView` feeds the base map's tile events to
  `BasemapWatch` (`src/lib/no-map.ts`). Once every base map tile in view has
  answered (`map.isSourceLoaded`), `mapNotice()` decides what to say, and
  `components/MapNotice.tsx` shows it. A coarser tile MapLibre still draws in
  place counts as drawn.
- **Two MapLibre habits that hid the map on a weak bar.** The map's own
  layers (pins, tracks, live fires, the grid) were added on `load`, which
  waits for every outside tile in view to answer: with a connection that
  never answered, they never appeared. They are now added on `style.load`.
  And MapLibre draws again (firing `load` and `idle`) only when something
  changed on screen, which a failed tile doesn't: `MapView` asks it to.
- **Plain words** are `plainError()` in `src/lib/plain-errors.ts`. The app's
  own messages pass through; the browser's are put into words.
- **The safety screen** is `components/SafetyScreen.tsx`, around `<App />` in
  `src/main.tsx`. It uses only the look's colours.
- **The version** is set when the app is built (`build/build-info.ts`): the
  package version, the date, and the short commit from git, or from
  `CARMANAH_MAPS_COMMIT` or `GITHUB_SHA` where the build has no git.

Tests: `test/net.test.ts` (the limit, against a real connection that never
answers), `test/outside-requests.test.ts` (each kind of request),
`test/no-map.test.ts`, `test/plain-words.test.ts`,
`test/safety-screen.test.ts`.

## Measured (2026-12-26)

Headless Chrome on a Mac, both builds, every outside address either
unreachable ("no signal") or accepting the connection and never answering
("one weak bar"). Seconds until the app said something, before and after
this change. "Never" is more than 45 s, with nothing said.

| | No signal, before | No signal, after | Weak bar, before | Weak bar, after |
|---|---|---|---|---|
| No map saved here (nothing saved) | never | 0.2–1.7 | never | 5.1–5.7 |
| Pins and tracks drawn | only once the map is moved | 0.3–0.8 | never | 0.0–0.2 |
| Satellite falls back to streets | 0.2 (once the map has loaded) | 0.8 | never | 8.1–9.7 |
| Live fires | 0 (wrong words) | 0–0.2 | 30 (wrong words) | 8.7–9.2 |
| A fire link | 0.1–0.3 (wrong words) | 0.4–0.7 | 30 (wrong words) | 8.5–9.1 |
| Send this area, Create map | 0 (wrong advice) | 0 | 35, or never on the website (wrong advice) | 7.2–7.3 |

## Not yet

- Our own Sentinel-2 satellite file (`pmtiles://`, not set up yet) is read
  by the PMTiles reader, which has no time limit of its own. Its first check
  does (`checkSentinelFile`).
- When the base map couldn't start at all (no signal on the very first
  start, nothing saved), it starts again only when the app is opened again.
