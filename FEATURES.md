# Avenza Pro Parity Tracker

Target: everything in Avenza Maps **Pro** (their top tier), plus our
wildfire-specific features. Sources: Avenza app-features, pro-features, and
compare-plans pages (fetched 2026-07-11).

Legend: ✅ done · 🟡 partial · ⬜ todo · ➕ ours (no Avenza equivalent)

## Maps & basemaps

| Feature | Avenza tier | Status | Notes |
|---|---|---|---|
| Offline maps | Free | ✅ | Save-offline view packs (z6–14 vector basemap + terrain, sharp at any zoom) + SW tile cache. Where nothing is saved and there's no signal the map says "No map saved here", with the nearest saved area and Offline maps; with signal a quiet line says the view isn't saved yet (docs/no-signal.md) |
| My Maps: pick a map, then view it | Free | ✅ | Avenza's model (2026-11-18): the app opens on My Maps (or back in the last map, per person). First row is the base map (Streets/Satellite), then imported maps by fire folder with thumbnail, name, date and size; "You are here" on maps containing the GPS position, distance to the others, sort by fire or nearest. "+" imports from Files, a QR code or a link. Tapping a map shows only that map, fitted to its extent, with plain grey outside its edge (Layers → "Show base map around this map", remembered per person) and its opacity; layers, GPS, readout and tools work on every map. Top bar: ‹ Maps and the map's name (plus ‹ Home in the crew app) |
| Basemap layers (satellite) | Plus | ✅ | OSM-style OpenFreeMap vector basemap ↔ Esri World Imagery toggle; hillshade stays on top; cached offline by SW |
| 3D terrain / hillshade | — | ➕ ✅ | Beyond Avenza — terrain toggle + hillshade |
| Map store / catalogue | Free | ⬜ | Our version: curated wildfire map-pack library (PMTiles regions) |
| Organize maps in folders/collections | Free | ✅ | Layer tree with sublayers (imported KML folders keep their nesting); auto-layers by symbol/track type for features still in an automatic layer; move features between layers in the sheet |
| Import KML/KMZ | Free | ✅ | Button, drag-drop, QR scan, ?kml= deep link. Lands in **editable** layers: folders → sublayers, Avenza schemas + picklists and `<Data>` → attributes, styles, KMZ photos and icons restored, gx:Track times kept (docs/avenza-layers.md) |
| Import GPX | Free | ✅ | Editable layer; waypoints, tracks with per-point times, routes |
| Import GeoTIFF | Pro (unlimited) | ⬜ | Client-side: geotiff.js → canvas source; large files need server tiling |
| Import geospatial PDF / GeoPDF | Pro (unlimited) | ✅ | Client-side only, no GDAL/server needed: files with embedded ISO-32000 georeferencing (ArcGIS/ArcMap "include georeference info" exports) parse GCPs with pdf-lib (any key order, compressed object streams, Acrobat re-saves), render via pdf.js, crop to the map region, and drape as a MapLibre image quad. Verified 2026-11-17 on a BCWS thermal-scan hotspot map (ArcMap 10.8), a fuel-treatment unit map (ArcMap 10.7 re-saved in Acrobat), and an object-stream-compressed copy: upright labels, road intersections match OSM, image tilt matches each projection's grid convergence. NB: imports made before this fix (July–Nov 2026) render upside-down — re-import them. Maps library (2026-11-18): the original PDF is kept byte for byte and re-shareable to Avenza (share sheet/AirDrop, download fallback); folders per fire; show/hide, opacity, rename, move, delete, map info (pages, corners, projection, scale); page picker for multi-page PDFs; per-owner storage (OPFS, IndexedDB fallback). Crisp rendering (2026-11-18): each map frame is drawn at import into a Web Mercator tile pyramid (512 px tiles, top zoom ≈ 255–510 DPI of the paper map) stored as one PMTiles file per map and served to MapLibre through a custom protocol, so printed grid labels stay legible zoomed in; import shows progress and can be cancelled; older single-image maps get a Sharpen action. Still todo: TerraGo LGIDict. Plain/scanned PDFs with no embedded geo data still need the server-GDAL path (rare in practice — most agency map exports carry it) |
| Import JPG + reference file | Pro | ⬜ | Low priority |
| Shapefile import | Pro | ✅ | Zipped .shp via shpjs (lazy-loaded) into editable layers (one sublayer per .shp); DBF types → typed schema. CSV (lat/lon, DMS, WKT, MGRS, UTM columns detected) and GeoJSON import too |
| Layer visibility management | Free | ✅ | Show/hide per layer and sublayer, saved across reloads |

## GPS, navigation & orientation

| Feature | Avenza tier | Status | Notes |
|---|---|---|---|
| Real-time GPS position on map | Free | ✅ | Locate button (56 px): finding, following, no fix and off all look different; if location is off, a tap says how to turn it on |
| Record GPS tracks (distance/time/speed/elevation) | Free | ✅ | Foreground recording, live stats banner. Kept on the phone as it records and offered back (Carry on, Save, Discard) after a close, reload, Home or crash, to the person who recorded it. Screen kept on where the web view allows it, asked again after every unlock. No fix is lost at Stop (a lone fix joins the line across a gap, and stays as a point of its own after a Pause); a position the phone kept is timed by when it was taken, and a clock set back is noticed. Each recording is kept on its own; two windows never destroy each other's fixes. Breaks the line after a gap in the fixes; drops cell-tower and impossible fixes. A save the phone refuses keeps the track and says so; Discard asks twice. **Pauses while the phone is locked or Maps is in the background**, and says so: recording in the background needs native code in the crew app (Nick's decision). See [docs/navigation.md](docs/navigation.md#recording-a-track) |
| Pause / resume a track | Free | ✅ | Pause leaves a gap (no straight jump); distance, time, speed and climb leave the gap out. Saved as one track with segments: gx:MultiTrack in KML, one `<trkseg>` per segment in GPX, read back as one track |
| GPS info panel | Free | ✅ | More → GPS info: position in the chosen format, accuracy, altitude ± accuracy, speed, heading, time of last fix; all in the unit settings |
| Plot GPS average | Pro | ✅ | More → Plot GPS average: stop manually, after 30/60 s or 20/60 fixes; discards fixes worse than a limit (default 20 m) and multipath jumps; live count, accuracy, spread; saves a placemark with fix count, mean accuracy, spread, start/end time |
| View in Google Maps | Free | ✅ | Crosshair (More) or any feature (its sheet); says "needs signal" offline |
| Convert tracks to areas | Pro | ✅ | Save-as-area in the stop/review step |
| Navigation/path tools (navigate to placemark: bearing, distance, ETA) | Free | ✅ | Go to (tool bar), or a feature's sheet: go to a placemark/feature, the crosshair (coordinates via Find), a projected point, or follow a saved line. Readout stays at the top of the map: distance, bearing (°/mils, true or magnetic via offline WMM2025), ETA at the current speed, speed, a pointer from the way you face. Survives the app being closed. See [docs/navigation.md](docs/navigation.md) |
| Routes (ordered waypoints, leg by leg) | Free | ✅ | Plan a route: tap placemarks or the map, add the crosshair, your position or a placemark from a list; ▲▼✕ buttons (no drag), reverse, save as a line. Follow it leg by leg, advancing on arrival; Back / Skip / edit while navigating |
| Project a point (bearing + distance) | Free | ✅ | From you, the crosshair or a placemark; bearing in the angle unit and north reference (quadrant like N45E too), distance in m/km/ft/mi/NM/chains; previews on the map; save as a placemark, go to it, or add it to the route |
| Arrival and approach alerts | Free | ✅ | Arrival radius and an approach heads-up (Settings → Navigation); message + vibration (Android) + beep (Web Audio, offline) + notification when in the background; each alert once per waypoint |
| Map rotation & compass | Free | ✅ | Compass button (56 px): north-up ↔ course-up. Course-up turns the map to the phone's compass (DeviceOrientation, iOS asks once from the tap), else the GPS course while moving; GPS course wins above 18 km/h. Heading cone on the location dot |
| Map orientation lock | Pro | 🟡 | Course-up locks turning gestures while on; north-up is a tap on the compass. Screen orientation lock is the phone's own |
| Coordinate search (go to coordinates) | Free | ✅ | Accepts DD, DDM, DMS (symbols or spaces, hemisphere before/after, signed), UTM (with or without band), MGRS and BC Albers, whatever the display setting. Tap the coordinate bar: a box per part with number keys, N/S and E/W buttons, paste (Avenza, Google Maps link, a texted position), read-back in the other formats, preview on the map, recent ones; then Go to, Drop pin or Navigate |
| Map feature search (POI) | Free | ✅ | Universal search: My Data + imported KML features + live fires; dropdown for multi-match. Place-name gazetteer later |
| Coordinate formats: DD/DMS/UTM | Free | ✅ | Live center readout w/ crosshair; DDM default (BCWS standard), DD/DDM/DMS/UTM/MGRS/BC Albers (EPSG:3005), set in ⚙ or cycled on the coordinate bar |
| MGRS / BNG grids | Pro | ✅ | MGRS done (UTM math verified ±1 m vs mgrs lib); BNG skipped (UK-only) |
| what3words | Free | ⬜ | Optional; API-based, defer |
| Measurement units switching | Free | ✅ | Avenza-style per-metric units in ⚙: distance (metric/imperial/nautical/chains), area (ha/m²/km²/ac/mi²), coordinates, speed (km/h/mph/kn/m/s), angle (°/mils, true/magnetic north via offline WMM2025), altitude (m/ft), pace (min/km, min/mi). Applies to readout, measure, tracks, navigation, feature sheet (incl. pin elevation from terrain tiles), grid and scale bar |

## Plotting & data collection

| Feature | Avenza tier | Status | Notes |
|---|---|---|---|
| Placemarks (drop/edit/move/color/notes) | Free | ✅ | Mark (tool bar) saves a pin in one tap; More → Pin at a place on the map → tap map → edit sheet (name/notes/color); move pending |
| One-tap Mark | — | ➕ ✅ | Mark saves a pin where you are (location on, a position received no more than 15 s ago and ±30 m or better), otherwise at the crosshair, and says which and why. The map never moves for it: the sheet stands in the bar's place and the pin stays under the crosshair. Then eighteen big type buttons with the symbol's picture set the symbol, the layer and the name ("Hotspot 3"): Hotspot, Hazard, Danger tree, Pump site, Structure and Pin show at once, and twelve more (Cell signal, Staging, Radio tower, Camp, Bridge, Culvert, Helispot, Command post, Medical, Mobile weather unit, Rain gauge, Safety zone) by scrolling; a drag never chooses one; Undo, Photo, Edit, Done never move. The last type is used again for 30 minutes, so a row of the same thing is two taps each. See [docs/tool-bar-and-mark.md](docs/tool-bar-and-mark.md) |
| Tool bar (Mark, Measure, Track, Go to, More) | — | ➕ ✅ | Along the bottom of the map (down the left edge with the phone on its side); replaces the Tools menu and the Offline button. A recording or paused track, navigation and an offline download show on its buttons. No tap on the bar throws away a drawing being measured |
| Draw & save lines and areas | Free | ✅ | Measure sketch → Save line / Save area |
| Measure distance & area | Free | ✅ | Geodesic km + hectares |
| Geotagged photos on placemarks | Free | ✅ | Camera/photo picker per feature; thumbnails + full-screen viewer; blobs in IndexedDB |
| Plot photos (geotagged photos → placemarks) | Free | ✅ | More → Plot photos: EXIF GPS position, time and direction read offline (JPEG, HEIC, PNG; own reader, no library) → placemarks in a "Photo Library" layer with the photo attached; photos without GPS are listed and skipped |
| Attribute schema management (custom fields) | Free/Pro | ✅ | Typed per-layer schema (text, whole number, decimal, yes/no) with pick lists, edited in the layer sheet; per-feature extra fields too. Exported as Avenza `<Schema>`/`<SchemaData>` + `avenza:picklist` |
| Custom symbol sets | Pro | ✅ | 67 built-in field symbols, drawn for the app and the same on every phone: fire, hazards (wasp nest, danger tree, power line…), access (bridge, gate, culvert…), water, operations, communications and weather (repeater, rain gauge, mobile weather unit…), medical, values at risk. Each answers to the other names crews use for it ("Hazard tree", "ICP", "Heli spot"). A pin keeps its symbol through KML, KMZ, GPX, CSV and QR. List and rules: `docs/symbols.md`. User-imported sets later |
| Customize symbols/colors per feature | Free | ✅ | Symbol picker in the edit sheet: pictures in groups, search by everyday words ("bees", "tower", "hydro"), the ones used last first. Colour swatches for plain pins, lines and areas; a symbol has its own colours |
| Geofences on features | Pro (unlimited) | ✅ | Per-feature toggle + radius; entry/exit toast, vibration, system notification; dashed outline on map |
| Geofences on layers / map boundaries / global alerts | Pro | 🟡 | Feature fences unlimited; layer/boundary fences later |

## Sharing & export

| Feature | Avenza tier | Status | Notes |
|---|---|---|---|
| Export KML | Free | ✅ | Export sheet: pick layers, KMZ (photos + icons, Avenza layout) or KML; folder per layer, typed schema, style per look |
| Export GPX | Free | ✅ | Waypoints + tracks (with times, or "tracks as lines") |
| Export CSV | Free | ✅ | Placemarks, one column per attribute (like Avenza) |
| Shapefile export | Pro | ⬜ | For agency GIS shops |
| Send this area as a map (georeferenced PDF for Avenza) | — | ➕ 🟡 | More → "Send this area as a map": frame a box over the map; Letter/Legal/11×17, portrait/landscape, 150/300 DPI, editable title (fire number + date). Streets basemap + hillshade + every visible layer with its own style (imported layers included, with their KMZ icons) and live fires; UTM grid with edge labels, scale bars and corner coordinates in the chosen units, north arrow, credits. Drawn offline from saved tiles (warns before making it when some aren't saved). ArcGIS-style ISO 32000 georeferencing in Web Mercator; re-imports into this app with 0 m corner error. Shares through the phone's share sheet (AirDrop, Quick Share, Open in Avenza). Satellite is left out: Esri's terms don't allow its imagery in an exported file. Still to confirm in Avenza on a phone |
| Share map features (link/file) | Free | 🟡 | OS share sheet w/ download fallback; ?kml= link sharing todo |
| Send layers phone to phone with no signal (QR) | — | ➕ 🟡 | Export sheet → "Send by QR (no signal needed)": the chosen layers (no photos) play as a loop of QR codes on one screen and the other phone's Scan QR collects them, in any order, checks them and imports them. iPhone ↔ Android, no network of any kind. About 2 s for a 30 KB layer file in a simulated-camera test; limit 100 KB compressed (about a minute). Bigger files and whole maps: AirDrop / Quick Share / USB stick (docs/offline-sharing.md). Still to confirm with two real phones |
| Share a track with the crew | — | ➕ 🟡 | In the crew app only (needs its `/crew-share.js`, docs/crew-app-handoff.md §16). A saved track's sheet: **Share with crew** → who will see it and what is sent (the line, its start and end time and its length; never its name, notes or photos) → Shared / Waiting for signal, Stop sharing. Layers → **Crew tracks**: crew-mates' tracks, "<who>'s track, <time>", read-only, a colour and pattern per person and their name at the start of each track, with how old the list is. ‹ Home shows how many things saved in the crew app aren't sent yet. Only what you choose to share; no live position. Built against a stand-in; waiting for the crew app's script. Keeping a copy and printing crew tracks: Nick's to decide |
| Share with the crew by kind: tracks, hotspots, danger trees and every other mark type | — | ➕ 🟡 | 2026-12-28/29, docs/crew-app-handoff.md §16.9 (a proposal to the crew app: its `status()` says `kinds: ["track", "mark"]`; one that doesn't shares tracks as before). One **Share with crew** screen (Layers → Crew, or "Share more with crew…" on a track's or mark's sheet) lists only the kinds the person has, with counts: all their finished tracks now (never by themselves, never one being recorded), or a kind of mark **kept shared**: the person's own switch, off to start, on one deployment, sharing the ones they have and each new one (Nick, 2026-12-29: "new hotspots go automatically"). Marks go 100 at a time; when a limit refuses some, it says which went and why the rest didn't. Every mark's sheet has the Crew part a track's has. A mark sends its type, place and time only: its name, notes and photos stay on the phone (no typed text at first, Nick, 2026-12-29). A move or new type goes as a new version when its sheet closes; deleting a hotspot stops sharing it, while a **danger tree stays with the crew**, even after its maker's account is deleted, then without their name (Nick, 2026-12-29), and anyone on the crew the crew app allows can **mark it safe** (and back) for everyone from its sheet: it then shows on every phone as a **safe tree** (its own symbol), "Marked safe by <name>, <time>", never before the crew's list says so. Layers → Crew: a switch per kind of crew-mates' marks there is, on your map only; a crew mark is the same symbol in its person's colour ring with their name, read-only. Crew-mates' marks come whole in the crew app's list, a page at a time, oldest first, only of the types switched on, danger trees as a run of their own first and drawn as soon as it comes (§16.9 item 9, agreed with the crew app's side). A newer kind of mark shows as a plain pin that says to update the app. **Marks brought in** (a file, a link or QR code, plotted photos, a built-in pin's copy) never go by themselves, whatever kind is kept shared: the import asks once, by kind with counts (Share, or Not now), and the share screen counts them apart with a way to share them (Nick, 2026-12-29: "ask at the import"). Built against the stand-in; waiting for the crew app's script |
| Map distribution to teams | Pro | ⬜ | Carmanah account layer sync (v1.5) |
| Subscription/org management | Pro | ⬜ | Later, with Carmanah auth |

## Wildfire-specific (ours)

| Feature | Status | Notes |
|---|---|---|
| Live BCWS fire points + perimeters, status-colored, offline-cached w/ age | ✅ | 2026-12-26: keep themselves current (at start, when signal returns, hourly while open) while the layer is on or a fire's offline map needs them; every fire past the services' 1,000-a-request limit; checked before they replace the copy shown. docs/daily-fire-data.md |
| Daily fire data: an hourly job keeps one copy a day, five days, older ones deleted; fails closed, size-capped; each source on its own schedule and caps; fires and heat detections | ➕ ✅ | 2026-12-26, `scripts/feeds/`. On the test site now (`deploy.yml`, no secrets); in the bucket once it exists and Nick sets its secrets (`daily-feeds.yml`, docs/hosting-r2.md §9) |
| Fire's edge on an earlier day (last 5), dashed with its date, against today's | ➕ ✅ | 2026-12-26, Layers → Live BC fires → Fire perimeters → Edge on an earlier day |
| Offline maps that follow their fire: says when the fire has outgrown a saved map and by how much; Update in one tap, the old map kept until the new one is complete; says when a fire is out and the space its map frees (never deletes by itself) | ➕ ✅ | 2026-12-26, docs/daily-fire-data.md §4. Updating by itself on Wi-Fi: Nick's decision |
| Grid overlay (1 km / 10 km) with MGRS-style cell refs, toggleable; UTM, or BC Albers when coordinates are set to BC Albers | ➕ ✅ | International standard; BCWS lettered ops-grid labels possible if spec found |
| Auto-layers by feature type + per-layer sharing | ➕ ✅ | The danger-tree-assessor → faller workflow |
| QR scan → fire KML in one step | ✅ | Camera needs real-device test |
| Heat detections (NASA FIRMS hotspots): marks zoomed out, the satellite's own square up close, age in four steps by colour, size and a white middle; tap for when, which satellite, confidence, heat and "somewhere inside this square"; Mark as a hotspot; printed on sent maps; offline with its age | ➕ ✅ | 2026-12-26, docs/heat-detections.md. 2026-12-27: the daily feed `heat` (hourly, five days, offline): on the test site; in the crew app once it reads the bucket. Converter by hand `scripts/heat/convert.ts` |
| FWI / fire danger layers | ⬜ | v1.5 |
| Radio repeater overlay from Carmanah app | ⬜ | v1.5 |
| One weak bar: a request gives up once its server has sent nothing for about 8 s, and says so (satellite falls back to streets, live fires say whether saved fires are shown, fire links say "still waiting" and wait 30 s, Send this area); a slow connection that works isn't cut off | ➕ ✅ | 2026-12-26, docs/no-signal.md. Pins and tracks draw at once even when the map's servers never answer; Try again restarts a map that never started |
| Messages in plain words: a full phone, a failed import, no signal vs. a weak one; switched-off buttons look it | ➕ ✅ | 2026-12-26, `src/lib/plain-errors.ts` |
| Safety screen (Reload, ‹ Home in the crew app) instead of a blank page; the build's version in Profile and settings | ➕ ✅ | 2026-12-26 |
| Photos/placemarks into Carmanah forms | ⬜ | v1.5 |

## From the Avenza workshop materials (2026-07-11)

Nick's BCWS "Advanced Avenza Workshop" (lesson plan + deck) — insights adopted
or queued. Core thesis: Avenza is a *communication* tool; its failures are all
collaboration failures (uncoordinated per-person maps, "Track 657" naming,
layer/link confusion, OneDrive as a makeshift hub).

| Insight | Status |
|---|---|
| DDM (degree decimal minutes) is the BCWS field standard | ✅ Added to formats + search |
| Naming convention What_When_Where_Who, GIS-safe (no spaces/punctuation) | ✅ Profile (callsign + fire number) auto-names new features, e.g. Edge_JUL11_K61067_2P14 |
| Track colors: red = fire edge, black = machine guard, orange = general | ✅ One-tap track types set color + name; black added to palette |
| "North is up!" — orientation discipline | ⬜ North-lock toggle |
| Slope estimate via rise-over-run for heavy equipment ops | ⬜ We have DEM — auto slope/elevation profile along any drawn line beats manual method |
| Compass bearing deduction ("saw smoke, shoot bearing, draw line") | ⬜ Draw-line-by-bearing tool |
| NWCG Fire Ops symbol set is the standard import | ✅ Full NWCG GeoOps 2022 set (51 official icons) bundled, searchable picker, lazy-loaded, auto-layer per symbol. Generic .avenzasymbols import later |
| Master/Day/Specialty layers; copy features into layers to share | ⬜ Layer/folder system with an "active day layer" for new features |
| OneDrive/Teams as shared hub; "layer not linked to map" pain | ⬜ Solved properly by Carmanah account layer sync (v1.5) |
| Geofences for airspace management / aviation safety | ✅ Already built |
| Plot drone photos to reconstruct a track | 🟡 Plot photos places each geotagged photo; joining them into a track is not done |

## Avenza tutorial audit (2026-07-12)

Walked all 7 official Avenza tutorials (support.avenzamaps.com → Tutorials).
New gaps found, beyond what the parity tables already track:

| Tutorial feature | Status |
|---|---|
| Multi-point routes + navigate *along* a route (compass follows route) | ✅ Plan a route, or follow any saved line (an Avenza line, a track) point by point; leg by leg with arrival alerts; course-up follows your heading |
| Selective export (pick individual features / "Custom" data) | ✅ Per-layer Share (KMZ) + per-layer scoping of all formats |
| KMZ export with photos embedded | ✅ KMZ bundles doc.kml + photos; per-layer or all data |
| GPX track export with timestamps/velocity | ✅ Recorded tracks keep per-point times; exported as <time> |
| GeoPackage import (Pro) | ⬜ gpkg via sql.js or server; low priority |
| Import from web URL (in-app paste) | ✅ My Maps → + → From a link (GeoPDF links go to My Maps, KML/KMZ/GPX/CSV to layers); ?kml= deep link too |
| "Import as geofences" option | ⬜ Auto-arm fences on imported features — great for div boundaries |
| Typed attribute schemas per layer (String/Bool/Real/Int, picklists) + active layer | 🟡 Typed per-layer schemas with pick lists ✅; active layer and lock still todo |
| OSM place-name search (gazetteer) creating a feature | ⬜ Already tracked — confirms it's core Avenza UX |
| Map details panel (publisher, projection, import date) | 🟡 We show feature count + date; fine for now |
| Folders + Collections (auto-transition between adjacent maps) | Folders ✅ (one per fire on My Maps); collections ⬜ — one map is viewed at a time now, so moving into an adjacent map is a later step |

Where the tutorials show Avenza friction we simply don't have: linking layers
to maps (all our data renders on the one continuous map), per-map
georeferencing checks ("On Map"), custom-map backup warnings (our overlays
persist in IndexedDB and later sync via accounts).

## Suggested build order (v1 parity push)

1. ~~Placemarks~~ ✅
2. ~~Save drawn lines/areas + GPX import~~ ✅
3. ~~Export KML/GPX/CSV~~ ✅ (share links todo)
4. ~~GPS track recording + convert-track-to-area~~ ✅ (foreground; background = v2/Capacitor)
5. ~~Coordinate readout/search (DD/DDM/DMS/UTM/MGRS) + units toggle~~ ✅
6. ~~Navigate-to-placemark~~ ✅ — plus routes, project a point, arrival alerts, compass course-up (2026-11-19; compass still to be checked on real phones)
7. ~~Geotagged photos, attribute fields, fire-ops symbol set~~ ✅
8. ~~Geofences on features~~ ✅ (layer/boundary fences later)
9. ~~Satellite basemap + feature search~~ ✅ (folders later)
10. 🟡 Shapefile import ✅, GeoPDF import ✅ (client-side, no server needed) — still todo: GeoTIFF import, shapefile export
