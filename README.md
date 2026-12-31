# Carmanah Maps

Wildfire-focused offline field mapping. Avenza-class functionality with fire-ops
workflows, built to pair with the Carmanah Wildfire crew platform
(app.carmanahwildfire.com). Target home: **maps.carmanahwildfire.com**.

## What works today (MVP)

- **Map engine** — MapLibre GL JS with an OpenStreetMap-style vector basemap
  (OpenFreeMap "Liberty", recoloured to match the standard OSM map) under
  terrain hillshade, full **3D terrain** toggle (mountain icon) using AWS open
  elevation tiles. In 3D the coordinate readout, Mark and everything done at
  the crosshair are the ground drawn under it, and Go to and Locate end with
  the place under the crosshair once its terrain has come. At the 3D tilt
  nearer ground can hide the place (a ridge in front, or a slope falling away
  steeper than about 28°): the camera still looks at it, but the crosshair is
  drawn on the ground in front, and the readout and Mark give that ground,
  not the typed position. A line under the coordinate bar then says the
  place is behind the slope in front, and to tilt less or turn the map; Go
  to's ring isn't drawn meanwhile (it would sit on the crosshair). Nothing
  moves by itself; the line goes once the map comes to rest with the place
  in view (when the fingers lift, after tilting or turning) or is moved off
  it, and never shows on the flat map. Where the line has no room on the map
  (a short screen with the navigation panel or the recording banner up) it
  waits unseen, and a dot on the coordinate bar says so; Go to's sheet says
  why when opened (`src/components/HiddenPlaceNote.tsx`;
  [before and after](docs/phone-ui/3d-hidden-place.jpg)). Zoomed in close
  on a steep slope MapLibre can stand the camera on the slope: the readout
  and everything at the crosshair are then the ground MapLibre draws under
  it (its own pick), and only where nothing of the ground is drawn there
  does the readout say "Too close: zoom out", and Mark, Pin at the
  crosshair and the other tools at the crosshair refuse. A place with no terrain
  (no signal, not saved) is drawn flat, and the readout is still the point
  under the crosshair (`src/map/ground-under-crosshair.ts`;
  [before and after](docs/phone-ui/3d-crosshair-ground.jpg)). The fix to
  MapLibre's camera that puts the place under the crosshair is made for
  MapLibre 5.24: on another version Go to and Locate in 3D can miss the place
  as before, and the readout and pins stay the ground under the crosshair.
- **Contour lines** — Layers → Contour lines draws lines of equal height on
  the base map (streets or satellite, flat or 3D): thin lines and heavier
  labelled ones, in metres or feet with the Altitude setting, one step for
  the whole view (500 m at zoom 10 down to 20 m from zoom 14; 1,000 ft down
  to 100 ft). Made on the phone from the terrain tiles the map itself loads,
  so they draw with no signal wherever the map has terrain, and nowhere
  else; they add no terrain tile to what the map asks for:
  [docs/contour-lines.md](docs/contour-lines.md).
- **KML / KMZ import** — "Import KML" button or drag-and-drop. Styles (colors,
  line widths) carry over from the KML. Tap any feature for its name/description.
- **Fire QR codes** — "Scan fire QR" opens the camera; scanning a fire's QR code
  (which encodes a URL to its KML) downloads and displays the map in one step.
  Also supports deep links: `/?kml=<url>` imports on open.
- **Send by QR, no signal needed** — Export → "Send by QR" plays the chosen
  layers as a loop of QR codes; another phone's "Scan QR" (iPhone or Android)
  collects them and imports the layers. No network of any kind. How it works,
  its limits, and the options for whole maps:
  [docs/offline-sharing.md](docs/offline-sharing.md).
- **Live BC fires** — active fire points and perimeters from the BC Wildfire
  Service (CORS-open ArcGIS feature services), color-coded by status (red =
  out of control, orange = being held, green = under control). Cached in
  IndexedDB with a data-age readout so crews know how fresh it is offline.
- **Measure** — tap-to-measure distance (km) and area (hectares) with
  geodesic math; Undo/Done chip.
- **Offline maps** — saves a whole fire for offline use: a live BCWS
  perimeter, an area from My Data, or the view, plus a buffer (default 5 km).
  Shows the exact size first (a 1,000,000 ha fire is ~30 MB), downloads in
  resumable pieces that survive dropped signal and restarts, checks each file
  (sha256), and draws from it with no network. Fires are cut from our own
  hosted BC-wide map files ([docs/fire-packs.md](docs/fire-packs.md),
  [docs/hosting-r2.md](docs/hosting-r2.md)); small areas can come straight
  from OpenFreeMap.
- **Offline** — imported maps persist in IndexedDB across restarts; visited map
  tiles are cached by the service worker; the app shell is a fully installable
  PWA (production build).
- **GPS** — locate/track position with the geolocate control (needs HTTPS or
  localhost + location permission).
- **Layer panel** — show/hide, zoom-to, and delete imported maps.

## Develop

```sh
npm install
npm run dev       # http://localhost:5173
npm run build     # production build + service worker in dist/
npm run build:embedded  # the crew app's map page in dist-embedded/ (docs/crew-app-handoff.md)
npm test          # unit tests (also run by the PR check)
```

The GeoPDF tests (`test/geopdf.test.ts`) build synthetic GeoPDFs at test
time, so no real field maps are ever committed. Add a fixture there for any
new map layout before changing `src/lib/geopdf.ts`.

`public/test-fire.kml` is a mock fire (perimeter, drop points, helispot,
division break) near Lytton BC. Load it with:
`http://localhost:5173/?kml=test-fire.kml`

## Deploy

Pushing to `main` deploys to GitHub Pages via
[.github/workflows/deploy.yml](.github/workflows/deploy.yml) (the build uses
base `/carmanah-maps/` in CI, `/` locally). Production home will be
maps.carmanahwildfire.com once DNS is pointed.

## Roadmap

1. **v1 — Avenza parity**: GeoTIFF/shapefile import, geospatial PDF via
   server-side GDAL conversion, regional PMTiles map packs (replacing raw
   tile downloads), drawing/waypoint tools, attribute collection + geotagged
   photos, custom symbol sets, geofences, export (KML/GPX/SHP).
2. **v1.5 — Wildfire + Carmanah**: FWI/danger layers, NASA FIRMS hotspots,
   fire-ops symbol library, shared auth with app.carmanahwildfire.com,
   photos/placemarks into Carmanah forms, radio repeater overlay, KML relay
   endpoint for servers that block in-app downloads (CORS).
3. **v2 — App Store**: Capacitor wrap for iOS/Android — background GPS,
   guaranteed offline storage, push notifications.

## Notes & constraints

- Google Earth imagery can't legally be cached offline; 3D terrain here is
  self-hosted-friendly. KML exports open directly in Google Earth when online.
- The basemap comes from OpenFreeMap's public instance: free, no API key,
  commercial use allowed. Its [terms](https://openfreemap.org/tos/) cap each
  offline download at 3,000 tiles / 50 MB and 4 parallel requests (Save
  offline stays inside both) and ask for a User-Agent naming the app, which a
  web page can't set; a Capacitor build can. If the public instance goes away,
  the same tiles can be self-hosted from their weekly planet downloads with no
  style changes. (openstreetmap.org's own tiles can't be used: their policy
  forbids app traffic and bulk offline downloads.)
- `src/map/openfreemap-liberty.json` is a copy of
  https://tiles.openfreemap.org/styles/liberty (refresh by re-downloading);
  the OSM recolouring lives in `src/map/basemap.ts`. Its label fonts and icons
  ship in `public/basemap/` (refresh with `scripts/fetch-basemap-assets.mjs`),
  so labels draw offline from the first launch. Tile URLs carry a
  weekly build version; the service worker and `src/lib/mappacks.ts` strip it
  from cache keys so saved areas keep working after it rolls over.
- `src/main.tsx` shims `requestAnimationFrame` with a timer fallback so the map
  keeps loading in backgrounded/embedded tabs.
