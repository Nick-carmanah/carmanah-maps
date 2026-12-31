# The maps page in the crew app: hand-over

For the Carmanah App master. This is Phase 0.2 of
[the rebuild plan](avenza-rebuild-plan.md), built to the integration contract
in its §0. It covers what this repo hands over, how to put it into the crew
app, and what both sides must keep stable.

## 1. Build it

Node 22 or newer, from the root of this repo:

```bash
npm ci
```

```bash
npm run build:embedded
```

**Satellite imagery.** Once our Sentinel-2 file is on R2, give its public
URL to the build:

```bash
VITE_SATELLITE_PMTILES_URL=https://<bucket address>/imagery/s2-quarterly/bc/2026-q3.pmtiles npm run build:embedded
```

Without it, satellite is Esri World Imagery, online only
(`src/map/satellite-source.ts`, `scripts/imagery/README.md`). Use the same
URL as the website: its repository variable `VITE_SATELLITE_PMTILES_URL`.

**Hosts the page may talk to.** The page's Content-Security-Policy (§7
item 9) lets it fetch only from its own address and the hosts on one list
in code (`src/lib/hosts.ts`), which the build completes from the settings
above and `VITE_PACKS_URL` (§8). Two more settings are for this build only:

- `CARMANAH_MAPS_LINK_HOSTS`: websites a link, a fire's QR code or a
  `?kml=` link may download a map file from, besides the map bucket, as
  https addresses separated by commas (a folder covers what is under it).
  Unset: links download only from the bucket; any other website gets "The
  crew app doesn't download maps from …: open the link in your phone's
  browser, save the file, then use Import", and is never asked. `https:`
  alone allows any https website, and with it lets the page talk to any.
- `CARMANAH_MAPS_CREW_HOSTS`: if your `/crew-share.js` (§16) calls a server
  itself from inside the map page, that server's https address. Unset: the
  page's policy refuses such calls.

A setting that isn't an https address, or that has a `*` in it (a policy
reads `*` as "any host"), stops the build with its name.

**Which build.** More → Profile and settings ends with the version, the
short commit and that commit's date, so support can tell which one a phone
has (`build/build-info.ts`). The commit is this repo's, from git, even when
your own workflow runs the build; the date is the commit's, so building the
same commit again gives the same files. When building from a copy without
git, give it:

```bash
CARMANAH_MAPS_COMMIT=<commit> npm run build:embedded
```

The output is `dist-embedded/`. It differs from the website build
(`npm run build`) in these ways only:

| | Website (`dist/`) | Crew app (`dist-embedded/`) |
|---|---|---|
| Base path | `/carmanah-maps/` | `/maps/` |
| Service worker | Its own (`sw.js`, workbox) | **None.** Nothing is registered and no worker file is written. |
| Web app manifest, `registerSW.js`, home-screen icons, demo KML | Yes | No |
| First script in `index.html` | — | `<script src="/capacitor.js"></script>` |
| Content-Security-Policy, as `<meta>` in `index.html` (§7 item 9) | Yes; links may download from any https website | Yes; links only from its list |
| `precache-manifest.json` | — | Yes, listing every other file |
| `remove-person.js` (§5) | — | Yes |
| `open-source-notices.txt` (§13) | Yes | Yes |
| Offline maps (fire packs, [fire-packs.md](fire-packs.md)) | Yes, in OPFS | Yes, in Filesystem `maps/_packs/` |

Everything else is the same app, from the same source.

`npm test` builds the embedded bundle into a temporary folder and checks it
(`test/embedded-build.test.ts`):

- the manifest lists every file exactly once, with the right size and sha256;
- there's no service worker or registration;
- `/capacitor.js` comes first;
- every other address is under `/maps/`;
- the label fonts and icons are in the bundle, and nothing asks a font or
  icon server for them;
- `remove-person.js` and `open-source-notices.txt` are there and listed, and
  the notices name every package the scripts are made from;
- the policy is the first thing in `<head>`, made from the host list and the
  inline scripts' hashes, with no `unsafe-inline` or `unsafe-eval`, and the
  manifest carries the same policy and list;
- the app's own scripts need nothing newer than Chrome 86, and its style
  sheets no selector that Chrome 87 or iOS 15.0 can't read (§14).

## 2. What goes into `public/maps/`

Replace the whole folder with the contents of `dist-embedded/`. Delete the
old folder first: JS and CSS names carry content hashes, so old files would
otherwise linger.

| Path | What | Size |
|---|---|---|
| `index.html` | The page | 4 kB |
| `assets/` | App code, styles, the PDF reader and its worker, and "Share with crew" (`page-*.js` and `.css`, loaded only when your hand-off asks for sharing, §16). File names are content-hashed. | 4.6 MB in 10 files |
| `basemap/fonts/<font>/<range>.pbf`, `basemap/fonts/OFL.txt` | Label fonts: Noto Sans Regular, Bold and Italic, 6 character ranges each, plus their licence | 1.7 MB in 19 files |
| `basemap/sprites/ofm*.{json,png}` | Map icons (1× and 2×) | 0.22 MB in 4 files |
| `nwcg/*.png` | Fire-ops symbols for pins | 0.07 MB in 51 files |
| `reference/` | The built-in layers (medical centres) | 0.08 MB in 6 files |
| `remove-person.js` | Removes one person's map data, loaded from your own page (§5) | 6 kB |
| `old-safari-workers.js` | What iOS 15.0 to 15.3 lacks, loaded by the map's workers on such a phone (§7 item 9) | 1 kB |
| `open-source-notices.txt` | The licences of everything the page ships (§13) | 0.14 MB |
| `precache-manifest.json` | The list below | |

That's 94 files and 7.0 MB (6,979,153 bytes) in all, as built on
2026-12-30 with "Share with crew". The largest are the main script (2.0 MB) and the PDF worker
(1.2 MB). The manifest's `files` and `bytes` are always the exact numbers.

The built-in layers (`reference/`) ship in this build too and are listed in
`precache-manifest.json`: see [built-in-layers.md](built-in-layers.md#what-a-build-ships).

Nothing is private. No data, no keys, no crew-only material: it's the same
code as the public website. Outside scripts: none. The page loads only its own
files, `/capacitor.js`, and, when your hand-off says `"crewShare": 1`, your
own `/crew-share.js` (§16). At run time it fetches map tiles, terrain, satellite
imagery and live fire data from public map services, as the website does:
the hosts in the manifest's `hosts` (§3). The page's policy (§7 item 9)
refuses any other address for the page and its map workers. Two limits of
any such policy: the PDF reader's worker is a file of its own, which the
page's tag doesn't govern (it reads only the file it is handed and fetches
nothing), and where a listed host redirects a request, browsers check only
the host of the new address, not the folder.
Never cache satellite tiles (`server.arcgisonline.com`) in the crew app's
service worker: Esri's terms don't allow keeping them offline outside Esri
software. Without signal the page shows streets instead.

Names without a hash: `index.html`, `remove-person.js`,
`old-safari-workers.js`, `open-source-notices.txt`, `basemap/**`, `nwcg/**`
and `reference/**`. Their content
rarely changes, but when it does the name stays the same. So fetch every file
past the browser's HTTP cache when you build a new cache
(`cache: 'reload'`). The manifest's `revision` changes whenever any file does.

**Font folder names contain spaces** (`basemap/fonts/Noto Sans Regular/…`),
because the map asks for fonts by name. Use each entry's `url`, which is
percent-encoded the way browsers request it (`Noto%20Sans%20Regular`), not
its `path`.

## 3. `MAPS_FILES` from the manifest

```json
{
  "version": 1,
  "base": "/maps/",
  "appVersion": "0.1.0",
  "revision": "56c1e9b669e4c802",
  "bytes": 6065486,
  "inlineScripts": ["'sha256-…'", "'sha256-…'"],
  "hosts": [
    { "source": "https://tiles.openfreemap.org/", "for": "Street map: tile list and map tiles (OpenFreeMap)", "from": "fixed" },
    { "source": "https://s3.amazonaws.com/elevation-tiles-prod/", "for": "Terrain: hill shading and heights (…)", "from": "fixed" },
    { "source": "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/", "for": "Satellite, online only, …", "from": "fixed" },
    { "source": "https://services6.arcgis.com/ubm4tcTYICKBpist/", "for": "Live fires: …", "from": "fixed" },
    { "source": "https://<bucket address>/", "for": "Our map bucket: …", "from": "VITE_PACKS_URL", "links": true }
  ],
  "contentSecurityPolicy": "default-src 'none'; script-src 'self' 'sha256-…' 'sha256-…'; … connect-src 'self' blob: https://tiles.openfreemap.org/ …",
  "files": [
    { "url": "/maps/assets/index-CEqlLrPD.js", "path": "assets/index-CEqlLrPD.js", "bytes": 1667660, "sha256": "7177a9ba…" },
    { "url": "/maps/basemap/fonts/Noto%20Sans%20Bold/0-255.pbf", "path": "basemap/fonts/Noto Sans Bold/0-255.pbf", "bytes": 81170, "sha256": "…" },
    { "url": "/maps/index.html", "path": "index.html", "bytes": 707, "sha256": "…" }
  ]
}
```

- `files` holds every file in the folder except `precache-manifest.json`
  itself, sorted by `path`.
- `revision` is the first 16 hex digits of a sha256 over every path and hash.
  It's handy in `CACHE_NAME`.
- `inlineScripts`: one `script-src` source for each script written into
  `index.html` itself (today two: the look, §12, and the old-browser check,
  §14). They are already in the page's policy.
- `hosts`: every address outside the page's own files that it may fetch
  from, with what each is for (`for`), and where it came from (`from`:
  `fixed` in code, or the build setting that gave it). `links: true` marks
  the ones a link or QR code may download a map file from. A `source` is an
  origin and folder ending in `/` (that folder and everything under it) or
  one file's address. On the website, where links may download from any
  https website, the list also holds `https:`, which allows every https
  host, so there the named hosts only say what the page uses them for. It
  is made at build time from the one list in
  `src/lib/hosts.ts`, the same one the policy's `connect-src` is made from.
- `contentSecurityPolicy`: the page's policy, exactly as written in its
  `<meta>` tag (§7 item 9). A server that sends headers may send the same
  policy as a `Content-Security-Policy` header too. A header can also carry
  what a tag can't: `frame-ancestors`, `sandbox`, and where to send reports
  (`report-uri`, `report-to`). Neither limits where the page navigates.
- The manifest has no timestamps. The same source gives the same manifest.

The generator script can be this small (CommonJS, like the crew app's
scripts):

```js
const manifest = require('../public/maps/precache-manifest.json');
const MAPS_FILES = manifest.files.map((file) => file.url);
```

Suggested test on your side:

1. Every file under `public/maps/` except the manifest appears in
   `manifest.files` with the same `bytes` and `sha256`, and nothing else
   does.
2. `MAPS_FILES` in `sw.js` equals `manifest.files.map(f => f.url)`.

Cache the files one at a time, like `FIELD_FILES`, so a slow or failed maps
file never blocks the crew app's install. Every maps release is a crew
release with a new `CACHE_NAME`.

**An address under `/maps/` that has no file must get a real 404**, not the
crew app's home page. The crew website answers addresses it has no file for
with its home page and status 200; a service worker that saves what it gets
could then keep that page in place of a missing map file.

### 3.1 How a maps release becomes a crew-app release

1. Here: the change is merged to `main` with its check green. Build it from
   that commit with `npm ci` and `npm run build:embedded` (§1), with the same
   `VITE_SATELLITE_PMTILES_URL` and `VITE_PACKS_URL` as the last release.
2. In the crew app: delete `public/maps/`, copy `dist-embedded/` there, and
   run your test against `precache-manifest.json` (§3). A new `CACHE_NAME`,
   and `MAPS_FILES` from the new manifest.
3. Nothing to do for the page's Content-Security-Policy: it is in the new
   `index.html` (§7 item 9). If your server or service worker also sends it
   as a header for `/maps/`, take it from the new manifest's
   `contentSecurityPolicy`, never from an older release.
4. Bring the open-source notices across (§13): your notices page includes
   the new `open-source-notices.txt`.
5. The website: deploy as usual; the new `CACHE_NAME` fetches the new files.
6. The store app: your bundle script takes all of `public/`, so
   `public/maps/` goes in with the rest. Sync, build and submit as for any
   crew release: the map's files are inside the app, so a maps change reaches
   phones only with a store update.

Nothing in a maps release needs a change to native code unless the release
notes say so (a new plugin call or a new file type, §6 and §11).

## 4. `/capacitor.js` and opening the page

- **The page loads `/capacitor.js` first**: a plain script, from the root,
  before the app's module script. In the store app it must be @capacitor/core's
  `dist/capacitor.js` (your `mobile/native-runtime/capacitor.js`). The page
  uses its `Capacitor.isNativePlatform`, `isPluginAvailable` and
  `registerPlugin`, the same lookup as your `_nativePlugin`. The tag is already
  in our `index.html`, so your bundle script doesn't need to add it. Please
  don't rewrite the file: its sha256 is in the manifest.
- **On the website** there is no `/capacitor.js` file. Today the crew
  website answers that address the way it answers any address it has no file
  for: with its home page and status 200, not a 404. The browser can't run an
  HTML page as a script, so it does nothing, and the map page then takes the
  website paths (Web Share, downloads). But it is a render-blocking script:
  the browser waits for the whole home page first, and with no signal it
  waits for the request to fail. Please answer `/capacitor.js` on the website
  with an empty script, in the server (`Content-Type: text/javascript`, empty
  body) and in the website's service worker, e.g.
  `new Response('', { headers: { 'Content-Type': 'text/javascript' } })`, so
  the page opens at once offline. The store app registers no service worker
  and has its own `/capacitor.js`, so this never touches it.
- **Open the page as `/maps/index.html`, never `/maps/`.** Capacitor's iOS
  scheme handler answers any address without a file extension with the app's
  root `index.html`, so `/maps/` would load the crew app again.
- **Getting back:** the page has no browser chrome in the store app, so the
  embedded build shows a **‹ Home** link in its top bar that goes to `/`. Tell
  us if Home should go somewhere else.
- **Android's back button** closes what is open (a sheet, a tool), then goes
  from the map to My Maps, then leaves the maps page for the crew page it was
  opened from. It uses the page's own history: one entry per open thing
  (`history.state.carmanahOpen`), and Capacitor's default, which goes back in
  the web view's history while it can. **Nothing to do on your side**, even
  though your pages listen to `backButton`: opening `/maps/index.html` is a
  full page load, and Capacitor drops every plugin listener when a page
  starts loading (`BridgeWebViewClient.onPageStarted` → `Bridge.reset()` →
  `removeAllListeners()`, Capacitor 8.x), so on the maps page the App
  plugin has no `backButton` listener and takes its default. Don't add a
  listener from native code that outlives the page. Read in Capacitor's
  source, not yet tried in an Android web view (§8).
- **Android's font size setting** makes text in a web view bigger. The page
  allows for it (up to 2×), so please leave the web view's text zoom alone.
- **The page needs its whole bottom edge.** The map's tool bar (Mark,
  Measure, Track, Go to, More: [tool-bar-and-mark.md](tool-bar-and-mark.md))
  runs along the bottom of the page and pads itself for the home indicator
  and the Android gesture bar (`env(safe-area-inset-bottom)`; the page sets
  `viewport-fit=cover`). Please don't draw a tab bar or a floating button of
  the crew app over the maps page. If the web view is ever made shorter than
  the screen, the inset it reports must be the one that is really left.

## 5. The hand-off: `carmanah.mapsContext.v1`

The crew app writes it to `localStorage` before it opens the page, and clears
it at sign-out. The page only ever reads it
(`src/lib/storage/owner.ts`).

```json
{ "ownerId": "u123", "fireNumber": "K61067", "callSign": "2P14", "receivesFiles": true, "name": "…", "crew": "…", "asOf": "2026-11-18T17:00:00Z" }
```

| Field | Read? | Rule |
|---|---|---|
| `ownerId` | Yes | Letters, digits, `-`, `_`, 1–64 characters, not starting with `_`. Names the person's storage (`carmanah-maps.<ownerId>`, `maps/<ownerId>/`). Anything else, or no hand-off, means `guest`. |
| `fireNumber` | Yes | Text, trimmed, at most 40 characters. `fire_number` and `fire` are also accepted. |
| `callSign` | Yes | Text, trimmed, at most 40 characters. `call_sign` and `callsign` are also accepted. |
| `receivesFiles` | Yes | The boolean `true`, and only from a build that declares the file types in §11 and whose pages collect `carmanah.mapsOpenedLinks.v1` (§11.4). It's a fact about the app, not the person: send it whoever is signed in, or nobody. Leave it out until then. |
| `crewShare` | Yes | The number `1`: your app serves `/crew-share.js` at version 1 of the join in §16. The page then loads that script (never for `guest`). Anything else, or leaving it out, means no sharing anywhere on the page. A fact about the app, like `receivesFiles`. |
| `name`, `crew`, `asOf`, anything else | No | Ignored. Never put sign-in tokens here. |

Where the page uses them:

- Owner: whose maps, tracks and layers open.
- Fire number and call sign together:
  - "Send this area as a map" titles a map "K61067 2P14 2026-11-18" by
    default.
  - New features are named the BCWS way, e.g. `Edge_NOV18_K61067_2P14`.
- Fire number alone: the default maps-library folder.
- Settings shows the call sign and fire number it received.
- `crewShare`: "Share with crew" on a saved track, the Crew layer under
  Layers, and the count on ‹ Home (§16).
- `receivesFiles`: the page listens for files opened in the app while it is
  showing, and stops telling people to save a received file first (§11.1).

Both win over the call sign and fire number typed into the page's own
profile, field by field: the hand-off is what the crew app knows about the
person signed in right now. That profile is per person too.

If the hand-off changes while the page is open (someone signs out or in),
the page reloads as the new owner.

### Removing a person from the phone

When the crew app removes a person (your account-removal step), remove their
map data too, from your own page, with no map page open and no signal
needed:

**Load `/capacitor.js` first.** In the store app the person's files are in
the phone's own storage, which the script reaches through Capacitor's
Filesystem plugin. Your pages already load `/capacitor.js` before anything
else; keep it that way on the page that removes people. If Capacitor or its
Filesystem plugin isn't there, the call removes the database and settings,
then rejects (`files: the phone's file storage can't be reached …`), so you
know to try again; it never reports success with the files left behind.
It knows it is in the store app by the address: `capacitor://localhost` on an
iPhone (any address that isn't http, https or file counts) and `https://localhost`
in Android's web view, the app's `server` settings today (§7 item 4). If the
app were ever served from another https host name and a page called it
without Capacitor, it couldn't tell it was in the app, and would remove the
database and settings but not the files: keep `/capacitor.js` first.

```js
// Once per page, or just before you need it: a plain script, no imports.
await new Promise((resolve, reject) => {
  const script = document.createElement('script')
  script.src = '/maps/remove-person.js'
  script.onload = resolve
  script.onerror = () => reject(new Error('remove-person.js did not load'))
  document.head.appendChild(script)
})

await window.carmanahMapsRemovePerson('u123') // the ownerId your hand-off gave them
```

`/maps/remove-person.js` is a file of the build (§2), listed in
`precache-manifest.json` like the rest, so it is on the phone in the store
app and in your website's service worker once you save the map's files
(§3). It defines one function, `carmanahMapsRemovePerson(ownerId)`, and
nothing else (`carmanahMapsRemovePerson.version` is `1`; it goes up only
for a change that breaks callers). `await import('/maps/remove-person.js')`
works too. It is the same code the map page uses
(`src/lib/storage/delete-owner.ts`), built as one small script.

It removes, for that one person:

- their files, `maps/<ownerId>/` in Filesystem `LibraryNoCloud` in the store
  app (and in the browser's own file storage, OPFS, on the website);
- their settings, the localStorage keys starting with
  `carmanah-maps.<ownerId>.` (dot included, so removing `u1` never touches
  `u12`);
- their database, IndexedDB `carmanah-maps.<ownerId>`.

What it promises:

- **Nothing shared:** never `maps/_packs/` (the offline maps everyone on
  the phone uses), the shared `carmanah-maps` database (caches; an older
  version's live-fire copy), the `carmanah-feeds` database (live fires and
  five days of their edges, public data: [daily-fire-data.md](daily-fire-data.md))
  or anyone else's data. The offline maps hold nothing of any one person: a
  map of "A drawn area" is saved as a box around the area, named by where it is.
  (One an older version saved kept the person's outline and name. The map
  page renames it in place when it next starts and drops the outline, never
  touching its map files, and says so once; its folder keeps the name an
  older version gave it, and a download of one that hasn't finished is left
  to finish first. Only the test website has any: the crew app has never
  shipped the map.)
- It refuses anything that isn't an owner id (`_packs`, `../u1`, `u1.`,
  empty) and rejects with `not an owner id`, touching nothing.
- Removing someone with nothing on the phone, or removing them twice, is not
  an error.
- Every step runs even if an earlier one fails; it then rejects with what
  failed (e.g. `couldn't remove all of u1's map data (files: …)`), and
  running it again is safe. Retry it at the next start if you keep a list.
- If a map page is open as that person elsewhere (another tab on the
  website), that page lets go and reloads; if something still holds the
  database after 10 s, it rejects and the database goes once that page
  closes. In the store app there is only one page, yours.

Tested with two people on one phone (`u1` and `u12`), the built script run on
its own with no map code loaded and every request failing: in the store app's
file storage and in OPFS, with Capacitor or its Filesystem plugin missing,
and with another page holding the database (`test/remove-person.test.ts`). The same three steps by hand, if you'd rather
not load our script, are in
[owner-data.md](owner-data.md#removing-a-person).

## 6. Native plugins

The page uses the plugins through `window.Capacitor`. This repo has no
Capacitor package in its main bundle.

| Plugin | Calls | Version |
|---|---|---|
| @capacitor/core (as `/capacitor.js`) | `isNativePlatform`, `convertFileSrc`, `registerPlugin` | 8.x; tested with 8.6.0 |
| @capacitor/filesystem | Sharing: `writeFile`, `appendFile`, `rmdir` in `Cache`. Personal files: `writeFile`, `appendFile`, `readFile` with `offset`/`length`, `stat`, `deleteFile`, `rmdir`, `rename`, `getUri`, `readdir` in `LibraryNoCloud` under `maps/<ownerId>/` ([owner-data.md](owner-data.md#native-file-store)). Offline map packs: the same calls under `maps/_packs/` ([fire-packs.md](fire-packs.md#5-in-the-app)). Received files (§11): `deleteFile` with the copy's full `file://` address and no directory | **≥ 8.1.0**, for `readFile` by offset. Tested with 8.1.5. |
| @capacitor/share | `share({ title, files: [uri] })` | Tested with 8.0.3 |
| @capacitor/app | `addListener('appUrlOpen')`, for files opened in the app while the maps page is showing (§11), and only once the hand-off says `receivesFiles: true`. Until then the page doesn't touch the plugin, so the crew pages keep every link. Not needed for anything else. | 8.x. Not run yet. |
| `CarmanahKeepAwake` (yours; optional) | `keepAwake()`, `allowSleep()`, to hold the screen on (below) | Not run yet. |
| `Geolocation` (Capacitor's own, major 8; optional) | `checkPermissions()`, `requestPermissions()`, `watchPosition()`, `clearWatch()`, `getCurrentPosition()`, for positions ("Location", below) | Not run yet. |

Send by QR needs no plugin, but it does need the camera permission. Its
screen is held on through `CarmanahKeepAwake` where the app has it, else
through the web's lock: see "In the crew app" in
[offline-sharing.md](offline-sharing.md#in-the-crew-app).

**`CarmanahKeepAwake`: holding the screen on (optional).** The terms:

- A Capacitor plugin registered as `CarmanahKeepAwake`, with two calls:
  `keepAwake()` and `allowSleep()`. No arguments. Each answers once done.
  Calling either twice in a row is harmless.
- Its presence is the signal. Nothing about it travels in the hand-off
  (`carmanah.mapsContext.v1`).
- The app lets the screen sleep again by itself whenever the map page is
  left and at each start, so a missed `allowSleep()` cannot leave the screen
  on elsewhere.
- It does nothing beyond the screen: recording in the background or with
  the screen off is not part of it.

What the page does with it (`src/lib/keep-awake.ts`): four things hold the
screen on, Send and receive by QR, navigation's "Screen on", track
recording and GPS averaging, and several can at once. The page calls
`keepAwake()` when the first starts and `allowSleep()` when the last ends,
and `keepAwake()` again whenever the page comes back into view while one
still holds. It sends each call once the one before has answered or run
out of time. A call that hasn't answered within 5 seconds of being asked
counts as refused. If `keepAwake()` refuses, the page holds the screen with
the web's Screen Wake Lock instead, quietly. An answer that comes after its
time ran out is put right: a late `keepAwake()` with nothing holding any
more is followed by `allowSleep()`, and a late `allowSleep()` while
something holds is followed by `keepAwake()`. A plugin without both calls
isn't used, nor one whose lookup fails. With no plugin, the page uses the
web's lock, as before.

All plugin lookups go through `src/lib/storage/capacitor.ts`. It tries a
plugin already in `Capacitor.Plugins`, then `registerPlugin`, then the native
bridge alone.

In the store app, the person's imported maps and other files go to native
Filesystem storage (`Library/NoCloud/maps/<ownerId>/` on iOS). Their pins,
lines, tracks and layers go to IndexedDB `carmanah-maps.<ownerId>`.

What the page keeps for everyone on the phone, nobody's own: offline maps
in `Library/NoCloud/maps/_packs/`; IndexedDB `carmanah-feeds`, the daily
fire data (live fires and five days of their edges, public data,
[daily-fire-data.md](daily-fire-data.md)); and IndexedDB `carmanah-maps`,
caches. Removing a person never touches them (§5). All the names the page
uses are in [owner-data.md](owner-data.md#where-things-live).

**How a share works in the store app** (`shareNatively` in
`src/lib/export.ts`). It's used for KMZ, KML, GPX and CSV exports, layer
shares, "Send this area as a map" PDFs and map originals from the library:

1. The page writes the file to the Cache directory as
   `shared/maps-<random id>/<file name>`. It goes in 3 MB base64 pieces
   (`writeFile`, then `appendFile`), so a large map original never becomes
   one huge string on the bridge.
2. It calls `Share.share` with the file's `file://` URI. This brings up
   AirDrop, Quick Share, Save to Files and "Open in …". The `title` it
   passes too is only the subject line (iOS sets the sheet's `subject`,
   Android `EXTRA_SUBJECT`) and adds no item, unlike a title given to the
   website's Web Share API, which Safari shares as a second, text item.
3. It deletes the folder. That's at once if the share was cancelled or
   failed, and 2 minutes after a completed share, because on Android the
   receiving app may read the file after the person comes back.

On the website it uses the Web Share API, and a download where that's
missing.

**Please keep clearing Cache `shared/`** at sign-out and when the app starts,
so a copy left by a closed page doesn't wait for the next person. Not on
every page load, though, or skip copies less than two minutes old: after a
completed share the copy is kept 2 minutes because the receiving app may
still be reading it, and someone who taps ‹ Home right after sharing loads
one of your pages within that time.

### Compass (motion and orientation)

The compass button and navigation read the phone's heading through the web
DeviceOrientation API; no plugin ([navigation.md](navigation.md)). On iOS
the page calls `DeviceOrientationEvent.requestPermission()` from the tap on
the compass button or on Go/Start. To check in the store app:

- WKWebView asks its `WKUIDelegate` (iOS 15+,
  `requestDeviceOrientationAndMotionPermissionFor`). With no delegate method
  the system shows its own prompt. If Capacitor's web view answers "deny",
  course-up still works from the GPS course while moving, and the page says
  so once.
- Android's WebView gives `deviceorientationabsolute` without asking.
- Nothing is sent anywhere: heading, routes and alerts stay on the phone.

### Location

The page takes positions from your `Geolocation` plugin where the app has it
(below), else from the web Geolocation API. It asks
only after a tap that needs one, or by itself where the Permissions API
already answers `granted` for geolocation (an answer that takes over a
second counts as none). The taps: Locate; the compass button, to course-up;
Mark's "Turn on location"; Nearest or "Where am I?" in My Maps; recording a
track (starting it, resuming it, or carrying on one brought back); opening
the GPS panel, GPS averaging, the route sheet or the project-a-point sheet;
starting navigation, or Back on a finished navigation brought back with the
page; switching on a mark's geofence alerts, in its sheet or with the
import's "Turn on alert" (below).

**`Geolocation`: positions through the app (optional).** Not run yet. The
terms:

- Capacitor's own Geolocation plugin, major 8, registered as `Geolocation`
  and listed in the app's plugin list with all five calls above. Without it,
  or without one of the calls, the page uses the web API as before.
- The page counts on no position while the app isn't in front or the phone
  is locked, with the plugin or without; it holds the screen on where it
  needs positions to go on (recording, navigation).

What the page asks of it, and does with each answer
(`src/lib/app-geolocation.ts`). Not run yet:

- **Every position** the page uses (its one watch, Locate, Mark, recording,
  navigation, geofences) comes through the plugin; the web API is not
  called while it serves.
- **Allowed or refused?** `checkPermissions()`, which never prompts, given
  5 s; either kind of location granted counts as allowed, and precision is
  read from each fix's accuracy. **Asking:** `requestPermissions()`, with no
  time limit, only where the page would ask (the taps above, and the
  carry-overs below).
- **A watch:** `watchPosition()` with the page's own options, `timeout` 30 s
  where the page sets none (always a positive number), and on Android
  `interval` and `minimumUpdateInterval` 1000 ms. One fix:
  `getCurrentPosition()` the same, with no interval.
- **A fix:** a course, speed or heading below 0 is none, as is an altitude
  whose accuracy is below 0. The direction of travel is `course`; on iOS
  never `heading` (a compass value there); elsewhere `heading` where
  `course` isn't 0 or more.
- **Refused, or location off** (`OS-PLUG-GLOC-0003`, `-0007`, `-0008`,
  `-0009`, `-0017`, the words "Location services are not enabled." with no
  code, or `denied`): said as today; the web API is not asked behind the
  person's back.
- **No fix in time** (`-0010`) or **no position** (`-0002`) from a watch:
  "no fix yet", the page's watch kept, and the plugin's watch started again
  2 s later (`clearWatch`, then `watchPosition` with the same options; the
  permission not asked again). So is a watch that has said nothing for its
  `timeout` and 15 s more while the page is in view. From one fix, the same two are "no fix yet",
  and nothing is started again.
- **Anything else** (a rejection with another code or none, a call that
  throws, `checkPermissions()` with no answer in 5 s, a watch that won't
  start for such a reason): the web API at once and quietly, for the rest
  of the visit, the watches running moving across.

Two things ask with no tap in the visit. Navigation that was under way, and
geofences armed in an earlier visit, carry on as the page opens, each saying
why on screen: "Still navigating to …", and "Geofence alerts are on: they
need your location." (unless location is already allowed or refused). A
navigation that had finished before the page opened asks for nothing; one
that finishes during the visit goes on listening until End.

A geofence that comes in from a file or a link arrives with its alerts off,
whatever the road (`window.carmanahMaps.importFiles`, a file opened into the
page, a picked or dropped file, a `?kml=` link, a link typed or scanned) and
whatever the file says, even the page's own export (`fenceOn="1"`). It keeps
its shape and distance. The note that confirms the import says so ("Its
geofence alert is off.", or how many) and offers one tap, "Turn on alert",
which is what asks for location and for notifications. So a backup brought
to a new phone comes in with its fences off and that tap offered. A mark
already on the phone is never changed by an import.

## 7. What must never change on your side

1. `/capacitor.js` stays at the root, as @capacitor/core's `dist/capacitor.js`
   8.x.
2. `public/maps/` is served exactly as built, at `/maps/`: no rewriting,
   minifying or re-encoding. The manifest hashes must match.
3. The Home button opens `/maps/index.html`.
4. The maps page and the crew app share one origin (`capacitor://localhost`
   on iOS, `https://localhost` on Android), because the hand-off travels in
   `localStorage`. Keep `server.hostname` and the schemes as they are.
5. The hand-off key and field names, the `ownerId` format, no tokens in it,
   and clearing it at sign-out.
6. @capacitor/filesystem stays ≥ 8.1.0, and @capacitor/share stays in the
   app.
7. Cache `shared/` is cleared at sign-out and at app start, never a copy
   less than two minutes old (§6).
8. Account removal calls `carmanahMapsRemovePerson(ownerId)` from
   `/maps/remove-person.js`, or does its three steps by hand (§5).
9. The page carries its own Content-Security-Policy, written by the build
   (`build/csp.ts`) into `index.html` as
   `<meta http-equiv="Content-Security-Policy">`, the first tag in `<head>`
   after `<meta charset>` and above every script, `/capacitor.js`
   included. The policy is the page's own, in its own file; please don't
   rewrite it (item 2: its bytes are in the manifest). It allows:
   - scripts from the page's own address only (`'self'`, which covers
     `/capacitor.js` and `/crew-share.js`: they are the only scripts the
     page loads from outside `/maps/`, and a test of the build keeps it
     so, §16.7), and the two inline scripts in `<head>` by their sha256
     (`inlineScripts`). No `'unsafe-inline'`, no `'unsafe-eval'`, no
     WebAssembly on the page, no `blob:` scripts;
   - styles from the page's own stylesheets only: no inline styles;
   - images from its own files, `data:` and `blob:` (map icons, photos and
     pictures from imported files, pages of a PDF: all made on the phone);
   - `connect-src`: its own address, `blob:` addresses (made by the page
     itself, as when another app hands over a file, §11), and the
     manifest's `hosts` (§3);
   - workers from its own files (the PDF reader) and `blob:` (MapLibre
     starts its map workers from its own code in memory); `child-src` says
     the same for Safari before 15.5. The map workers take the page's
     policy, so on iOS 15.0 to 15.3 they load the page's own
     `old-safari-workers.js`, never a script made in memory;
   - no plugins (`object-src 'none'`), no frames, no form sending, and
     `<base>` only to its own address.

   The policy changes whenever the inline scripts or the hosts do, so it is
   rebuilt at every maps release and comes with the files: nothing to copy
   by hand. If you also send it as a header, take it from the manifest
   (§3.1 step 3) and don't add `'unsafe-inline'`, `'unsafe-eval'` or `*`.
   `npm run policy:run` in this repo runs both builds under their policy in
   headless Chrome through every main path and fails on any violation
   (`scripts/policy-run/run.ts`).
10. Every maps release is a crew release with a new `CACHE_NAME`.
11. The open-source notices travel with the app (§13): your notices page
    includes `/maps/open-source-notices.txt` as it is at each maps release.
12. Once files can be received (§11): the hand-off's `receivesFiles`, the
    list's key `carmanah.mapsIncoming.v1` and its fields, the key
    `carmanah.mapsOpenedLinks.v1` for links the page kept for you,
    `window.carmanahMaps.importFiles`, the Android copy folder
    `cache/incoming/` in the app's own cache dir, and clearing the list, the
    kept links and the received copies at sign-out.
13. Once tracks can be shared (§16): the address `/crew-share.js` at the
    root, `window.carmanahCrew` with `version: 1` and its six calls, the
    hand-off's `"crewShare": 1`, and the item's shape. A change to any of
    them goes through both masters.


## 8. Known limits in this build

- **Offline basemaps are packs on the phone** ([fire-packs.md](fire-packs.md)):
  "Offline maps" saves a fire's perimeter plus a buffer into
  `Library/NoCloud/maps/_packs/`. The packs are shared by everyone on the
  phone and stay when a person is removed. Whole fires need the bucket
  ([hosting-r2.md](hosting-r2.md); its address is in §3.3 there) and the
  build setting `VITE_PACKS_URL=<bucket URL> npm run build:embedded`.
  Without it, only
  areas up to 3,000 tiles can be saved. Labels and map icons are bundled,
  and the person's own data and imported maps are on the phone (§6), so
  none of them need signal.
- **Downloads run while the map page is open.** They pause when iOS
  suspends the app and carry on when it's back, or at the next start.
  Downloading in the background would need `@capacitor/file-transfer`
  (a crew-app change; not needed for Phase 0).
- **Not yet run in an Android app.** The public test site has been run in
  Chrome on an Android emulator. Nothing of the maps page has been run in an
  Android web view inside an app, and nothing on a physical Android phone, so
  your app's web view will be the first. The build Mac has the Android SDK
  (platform 36, Android 16), emulators and Android Studio's Java.
- **Old Android web views**: below Android System WebView 86 the page shows
  a message instead of the map (§14).
- **Carmanah isn't offered for files from other apps yet** (AirDrop,
  WhatsApp, "Open in"). The page is ready for them; the store app has to
  declare the file types first (§11). Until then a received file is saved to
  Files and imported with My Maps → + → Files, and the import menu says so.
  That line stays until the hand-off says `receivesFiles: true` (§5); having
  @capacitor/app in the app for another reason doesn't remove it.
- **No size limit on a received file**, as the file picker has none either.
  The page reads the copy into memory whole before importing it. A file that
  stops the app twice running is given up with a message (§11.1).
- **Navigation alerts need the map page open and the screen on.** A web
  page can't vibrate an iPhone, and the silent switch mutes its beep, so on
  iOS an arrival shows as a message (and a notification if the page is
  hidden but still running). Alerts with the phone locked or the app in the
  background need background location plus `@capacitor/haptics` and
  `@capacitor/local-notifications`: Phase D specs, not needed now.
  "Keep the screen on while navigating" (Settings → Navigation, off by
  default) uses your `CarmanahKeepAwake` plugin where the app has it (§6),
  else the Wake Lock API where the WebView has it.

## 9. One line for `/privacy`

> Map tracks, pins, photos and imported maps stay on your phone. They leave it
> only when you share them yourself, for example by AirDrop or Quick Share, and
> none of it is sent to Carmanah.

Once "Share with crew" (§16) is switched on with `"crewShare": 1`, that line
is no longer true for what is shared. The line to use from then on:

> Map tracks, pins, photos and imported maps stay on your phone. They leave it
> only when you share them yourself: by AirDrop or Quick Share, or a track or
> mark you choose to share with your crew, which goes to Carmanah so the
> people on your deployment can see it. A shared mark carries its type, place
> and time; its name, notes and photos stay on your phone. A kind of mark you
> keep shared sends each new one you make; marks you bring in from a file or
> link go only when you say so. A danger tree you share stays with your crew
> even after your account is deleted, then without your name. The map never
> sends where you are as you move.

Nick's to approve, and the crew app's to publish, before the first build that
sends `"crewShare": 1`.

## 10. What was tested in the iOS simulator

Setup: iPhone 18 Pro simulator on iOS 27.2, with the dev harness in
[`native-harness/`](../native-harness/) (`npm run sync:maps`). The harness
pins the crew app's versions: Capacitor 8.6.0, Filesystem 8.1.5, Share
8.0.3. The page was served from the app bundle at
`capacitor://localhost/maps/index.html`, with `/capacitor.js` taken from
@capacitor/core 8.6.0's `dist`, as the crew app does.

| Check | Result |
|---|---|
| The page renders, with labels and map icons | Yes |
| The page sees the store app (`Capacitor` present, `isNativePlatform`, Filesystem and Share available) | Yes |
| A stand-in hand-off (`ownerId u123`, `K61067`, `2P14`) | Map title "K61067 2P14 2026-11-18" |
| Share a 2.0 MB map | The iOS share sheet opened with the PDF. Copy written to `Library/Caches/shared/maps-<id>/`. |
| Cancel | "Share canceled" came back, and the copy was deleted at once |
| Save to Files | `activityType` `SaveToFiles`. The file in Files is byte-identical to the copy, which was deleted 2 minutes later. |
| Share an 11.7 MB map | 1 `writeFile` + 3 `appendFile`. Byte-identical in Files, and every PDF cross-reference offset is intact. |
| **‹ Home** | Back to the app's root page |

Not proved here:

- AirDrop: the simulator has none.
- Quick Share, and anything else in an Android app: not run (§8).
- "Open in Avenza": not installed in the simulator.
- Memory and speed for very large files on a real phone.
- The KMZ, GPX, CSV and map-original shares. They use the same function, and
  unit tests cover it with fake plugins (`test/native-share.test.ts`).

On a desktop browser, `dist-embedded/` served under `/maps/` showed:

- no service worker registered;
- fonts and icons fetched only from `/maps/basemap/`, never from a font or
  icon server;
- the map drawn;
- `/capacitor.js` returning 404 from that test server (the crew website answers differently, §4).

## 11. Receiving files from other apps

Someone AirDrops a perimeter, sends a KMZ on WhatsApp or emails a GeoPDF. The
person should be able to pick **Carmanah** and land on the map with it,
offline. The map page's half is built. The phone only offers Carmanah once
the store app declares the file types, which is the crew app's half and
needs a store update (rebuild plan, Phase D).

Declaring file types is a store-reviewed change (rebuild plan §0). Nothing
new is collected: a received file stays on the phone like any imported map,
so we believe the `/privacy` line in §9 already covers it. That's yours to
confirm.

How each line below was checked:

- **Documented**: read in Apple's, Android's or Capacitor's own documentation
  or source, linked.
- **Simulator**: seen in the iOS simulator with the dev harness (§11.8).
- **To verify on a device**: not written down there, or it depends on what
  the sending app does.

Nothing in this section has been run on a phone, and none of it on
Android. The iPhone half was run in the iOS simulator as far as it goes without
the share sheet, AirDrop or WhatsApp (§11.8). The page's half is covered by
unit tests with stand-ins for the plugins (`test/receive-files.test.ts`,
`test/receive-files-import.test.ts`), and was run in a desktop browser by
calling `window.carmanahMaps.importFiles` from the console with synthetic
files (a KML, a GPX and a GeoPDF, as bytes and as same-origin addresses, and
the list in way 2, at a cold start too): what §11.6 says is what showed.

### 11.1 What the page does

Code: `src/lib/receive-files.ts`. Three ways in, one path after that: the
page's ordinary import, as if the file had been picked with "+ → Files".

**1. A call, once the page is loaded.**

```js
await window.carmanahMaps.importFiles([
  { url: 'file:///…/Documents/Inbox/K61067%20perimeter.kmz' },
])
```

```js
await window.carmanahMaps.importFiles([{ name: 'Track.gpx', bytes: arrayBufferOrBlob }])
```

| Field | For | Rule |
|---|---|---|
| `url` | A copy saved on the phone | A `file://` address, a `content://` address (Android), what `Capacitor.convertFileSrc` returns for either, or any address on the page's own scheme and host. Anything else is refused without a request being made. |
| `bytes` | A file already in memory | `ArrayBuffer`, typed array, `Blob` or `File`. Use `url` for anything large: bytes can't cross the native bridge cheaply. |
| `name` | Both | The file's name as the sender had it. Optional with `url` (the address's last part is used). |
| `type` | Both | The sender's MIME type, optional. A hint only. |
| `remove` | `url` with a `file://` address | Leave it out: the page decides what it deletes ("What the page deletes" below). `false` keeps even a copy the page would delete. `true` changes nothing. |

- `window.carmanahMaps` exists as soon as the page's script has run. Calls
  made before the app has started wait and run in order, one import at a
  time.
- The call never rejects. It resolves to
  `{ accepted: string[], rejected: { name, reason }[] }` when the page has
  finished with the files. `accepted` names the files that were imported;
  `rejected` gives the others with the reason the person was shown. A copy
  you made somewhere other than the two folders the page cleans up itself is
  yours to delete after that.
- A call isn't remembered if the page reloads before it has finished; the
  list in way 2 is. For a file that must not be missed, use the list.
- `window.carmanahMaps.version` is `1`. It goes up only for a change that
  breaks callers.

**2. A list left before the page opens.** For a file that arrives while
another crew-app page is showing: write the list, then open
`/maps/index.html`. Same origin, same idea as the hand-off (§5).

```js
localStorage.setItem('carmanah.mapsIncoming.v1', JSON.stringify([
  { url: 'file:///…/Documents/Inbox/K61067%20perimeter.kmz' },
]))
```

Entries are the `url` form above. The page takes the list up at start, and
an entry stays on it until the page has dealt with that file: imported it,
or told the person why not. So if the page reloads or the phone closes the
app in the middle of an import (a large GeoPDF), the file is imported at the
next start. The page keeps a count in the entry (`tries`); a file it has
started on twice without finishing is given up with a message, so one bad
file can't stop the page at every start. Append to the list; don't replace
it.

**3. While the maps page is showing, it listens itself, once you say so.**
The crew app's own script isn't running then. When the hand-off says
`receivesFiles: true` (§5), the page adds its own `appUrlOpen` listener
(Capacitor App plugin). Without that, it doesn't touch the plugin at all.

- A `file:` or `content:` address is imported. It goes on the list in way 2
  first, so it has the same protection against a page that stops halfway.
- **Any other link is yours, and is kept for you.** The plugin gives an
  opened link to whichever page is listening, so while the maps page shows,
  a sign-in or invite link would reach this page and nobody else. The page
  appends each one to `localStorage` key `carmanah.mapsOpenedLinks.v1` (a
  JSON array of addresses, oldest first, the newest 20) and does nothing
  else with it. Your pages read and remove that key when they load (§11.4).

**What the page deletes.** Only a copy made for it, only by where the file
is, and only after that file's import has succeeded:

| Phone | A copy made for the page is a file directly in… |
|---|---|
| iPhone | `…/Containers/Data/Application/<id>/Documents/Inbox/` or `…/tmp/<bundle id>-Inbox/`: the app's own Inbox, where iOS puts "Open in" and AirDrop copies |
| Android | `<the app's cache dir>/incoming/` or one folder below it (`/data/user/<n>/<package>/cache/incoming/…`) |

- Nothing else is ever deleted, whatever `remove` says: not an original
  opened in place from Files or iCloud Drive, not a file in the app's own
  storage, not a `content://` address. The check is made on the address's
  path after decoding it (so `%2F` and `%2e%2e` are seen for what they are),
  without query or fragment, and any `.` or `..` part means "not ours". The
  address given to Filesystem `deleteFile` is rebuilt from the path that was
  checked. Code: `ourCopyPath` and `removeCopy` in `src/lib/receive-files.ts`.
- A copy whose import failed, was cancelled or was given up stays where it
  is, for your clean-up (§11.5). The person has been told.
- The copy is deleted after the entry has come off the list, so stopping in
  between leaves a stray copy, never a second import.

What the page decides for itself:

- **Name and type aren't trusted.** The import reads the content, as it does
  for a file picked with "+ → Files". A PDF goes to My Maps; KML, KMZ, GPX,
  GeoJSON, CSV and zipped shapefiles become layers; anything else gets the
  importer's "not a map file" message. A file that came without a usable
  name gets one, such as `Shared file.kml`.
- **Where it shows.** Layers are fitted on screen. From My Maps, or when a
  GeoPDF is open on its own and the layers reach past its frame, the base
  map is shown, so nothing lands on blank grey. With "base map around the
  map" switched on, the GeoPDF stays open. A received GeoPDF is opened. At a
  cold start the page first waits for the map that was open last, so the
  file is placed against that map and not against an empty screen.
- **Only files on this phone.** A web link never comes in this way. "From a
  link" has its own checks.
- **Whose data.** The file is imported for whoever the hand-off (§5) names
  when the page imports it, or `guest`.
- The same address reported twice within 3 seconds, or again while it is
  still waiting its turn, is imported once.
- **No size limit.** The copy is read into memory whole, as a picked file
  is (§8).

### 11.2 iPhone checklist

- [ ] **Declare the document types** in `Info.plist`. This is what puts
  Carmanah in the share sheet's app row and in AirDrop's "Open with…" list.
  Documented: [Registering the file types your app supports](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/DocumentInteraction_TopicsForIOS/Articles/RegisteringtheFileTypesYourAppSupports.html),
  [`CFBundleDocumentTypes`](https://developer.apple.com/documentation/bundleresources/information-property-list/cfbundledocumenttypes).
  `LSHandlerRank` `Alternate` means "a secondary viewer", so Carmanah is
  offered without becoming the default opener
  ([Core Foundation keys](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/CoreFoundationKeys.html)).

  ```xml
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeName</key><string>Map layers</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>LSItemContentTypes</key>
      <array>
        <string>com.google.earth.kml</string>
        <string>com.google.earth.kmz</string>
        <string>com.topografix.gpx</string>
        <string>public.geojson</string>
      </array>
    </dict>
    <dict>
      <key>CFBundleTypeName</key><string>Georeferenced PDF map</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>LSItemContentTypes</key>
      <array><string>com.adobe.pdf</string></array>
    </dict>
    <dict>
      <key>CFBundleTypeName</key><string>Points table or zipped shapefile</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>LSItemContentTypes</key>
      <array>
        <string>public.comma-separated-values-text</string>
        <string>public.zip-archive</string>
        <string>public.json</string>
      </array>
    </dict>
  </array>
  ```

  The last two entries put Carmanah on the list for every PDF, CSV, zip and
  JSON file on the phone, as Avenza is for PDFs. PDF is needed (it's the map
  format). The third entry is optional: leave it out if that's too much, and
  those files are still importable from Files.

  Simulator: with exactly these declarations iOS opened KML, KMZ, GPX,
  GeoJSON and CSV files in the app when asked to open each by its address. A
  PDF asked for the same way went to the system's own viewer, which is what
  `Alternate` is for: for a PDF the person picks Carmanah in the share sheet.
  The share sheet itself wasn't looked at.

- [ ] **Declare KML, KMZ and GPX as imported types.** Apple's system doesn't
  define them (not found among its system-declared types), so an app that
  opens them declares them itself, with the owner's identifier. Documented:
  [`UTImportedTypeDeclarations`](https://developer.apple.com/documentation/bundleresources/information-property-list/utimportedtypedeclarations),
  [Defining file and data types for your app](https://developer.apple.com/documentation/uniformtypeidentifiers/defining-file-and-data-types-for-your-app).
  PDF, CSV, zip, JSON and GeoJSON are Apple's own and must not be redeclared.
  `public.geojson` exists from iOS 18
  ([`UTType.geoJSON`](https://developer.apple.com/documentation/uniformtypeidentifiers/uttype-swift.struct/geojson));
  on older versions a `.geojson` file won't offer Carmanah.

  ```xml
  <key>UTImportedTypeDeclarations</key>
  <array>
    <dict>
      <key>UTTypeIdentifier</key><string>com.google.earth.kml</string>
      <key>UTTypeDescription</key><string>KML map layers</string>
      <key>UTTypeConformsTo</key><array><string>public.xml</string></array>
      <key>UTTypeTagSpecification</key>
      <dict>
        <key>public.filename-extension</key><array><string>kml</string></array>
        <key>public.mime-type</key><array><string>application/vnd.google-earth.kml+xml</string></array>
      </dict>
    </dict>
    <dict>
      <key>UTTypeIdentifier</key><string>com.google.earth.kmz</string>
      <key>UTTypeDescription</key><string>KMZ map layers</string>
      <key>UTTypeConformsTo</key><array><string>public.data</string><string>public.content</string></array>
      <key>UTTypeTagSpecification</key>
      <dict>
        <key>public.filename-extension</key><array><string>kmz</string></array>
        <key>public.mime-type</key><array><string>application/vnd.google-earth.kmz</string></array>
      </dict>
    </dict>
    <dict>
      <key>UTTypeIdentifier</key><string>com.topografix.gpx</string>
      <key>UTTypeDescription</key><string>GPX tracks and waypoints</string>
      <key>UTTypeConformsTo</key><array><string>public.xml</string></array>
      <key>UTTypeTagSpecification</key>
      <dict>
        <key>public.filename-extension</key><array><string>gpx</string></array>
        <key>public.mime-type</key><array><string>application/gpx+xml</string></array>
      </dict>
    </dict>
  </array>
  ```

  Simulator: with these three declarations `.kml`, `.kmz` and `.gpx` files
  were recognised and opened in the app. To verify on a device: that they
  also put Carmanah in the share sheet's app row and AirDrop's list (KMZ's
  conformance is our choice; Apple documents only that a type should conform
  to `public.data`, and to `public.content` to be shared over AirDrop).

- [ ] **Ask for a copy, not the original**: `LSSupportsOpeningDocumentsInPlace`
  set to `NO`. With `YES` the app gets the original file under a
  security-scoped address
  ([Launch Services keys](https://developer.apple.com/library/archive/documentation/General/Reference/InfoPlistKeyReference/Articles/LaunchServicesKeys.html)),
  which the web view can't read. Documented: files sent by AirDrop or
  "Open in" are placed in the app's `Documents/Inbox`
  ([Apple](https://developer.apple.com/documentation/uikit/uiapplicationdelegate/application(_:open:sourceapplication:annotation:))),
  where the app may read and delete but not write
  ([File System Programming Guide](https://developer.apple.com/library/archive/documentation/FileManagement/Conceptual/FileSystemProgrammingGuide/FileSystemOverview/FileSystemOverview.html)).
  Simulator: with `NO`, each file opened in the app arrived as a copy at
  `Documents/Inbox/<the sender's file name>`, with "open in place" false.
  To verify on a device: that every route (AirDrop, WhatsApp, Mail, Files)
  does the same. To verify at upload: App Store Connect is
  reported to warn (ITMS-90737) when document types are declared and this
  key is missing altogether; that's from developer forums, not Apple's
  reference.

- [ ] **The scene delegate passes opened addresses to Capacitor.** iOS
  delivers the file to `scene(_:openURLContexts:)` when the app is running
  and in `scene(_:willConnectTo:options:)` when it launches the app
  ([Apple](https://developer.apple.com/documentation/xcode/defining-a-custom-url-scheme-for-your-app)).
  Both must call `SceneDelegateProxy.shared` (in Capacitor since 8.5.0), as
  Capacitor's current 8.x template does and as
  `native-harness/ios/App/App/SceneDelegate.swift` in this repo does. An app delegate's `application(_:open:options:)` alone is
  deprecated from iOS 26, and apps built with the iOS 27 SDK must use scenes
  ([TN3187](https://developer.apple.com/documentation/technotes/tn3187-migrating-to-the-uikit-scene-based-life-cycle)).
  Documented in Capacitor's source (8.7.2): the proxy posts
  `capacitorOpenURL`, and the App plugin turns it into `appUrlOpen` with the
  address as text, kept until the first listener is added.
  Simulator: the first file launched the app and its address was in
  `connectionOptions.urlContexts`; later ones arrived in
  `scene(_:openURLContexts:)` while it ran. The harness has no App plugin, so
  the `appUrlOpen` event itself wasn't seen.

- [ ] **@capacitor/app is in the app**, and the crew pages listen (§11.4).

- [ ] **Say so in the hand-off**: `receivesFiles: true` (§5), from the first
  build that has everything above. Not before: until then the page tells
  people to save a received file to Files, which is the only way in.

- [ ] **Clean up** (§11.5).

To verify on a device, all of it, and these in particular:

- Carmanah appears when a KML, KMZ, GPX or GeoPDF arrives by AirDrop. Some
  reports say recent iOS versions save AirDropped files to Files → Downloads
  instead of offering apps; we couldn't confirm either way from Apple's
  documentation.
- Carmanah appears from WhatsApp: tap the document, then the share button
  (WhatsApp's own steps aren't documented anywhere we can cite).
- Carmanah is in the share sheet's app row for a PDF, where it isn't the
  default.
- A file that launches the app from cold reaches the `appUrlOpen` listener
  (the simulator showed it reaching the scene delegate).

### 11.3 Android checklist

Nothing here has been run on Android yet (the Mac has the SDK and
emulators, §8). The references are Android's and Capacitor's own.

- [ ] **Intent filters on the main activity** for opening (`VIEW`) and
  sharing (`SEND`, `SEND_MULTIPLE`). Documented:
  [Receive simple data from other apps](https://developer.android.com/training/sharing/receive),
  [`<data>`](https://developer.android.com/guide/topics/manifest/data-element).
  A filter with MIME types and no scheme matches `content:` and `file:`
  addresses. The activity needs `android:exported="true"` on Android 12 and
  later, and Capacitor's template already has `launchMode="singleTask"`, so a
  file sent to a running app arrives in `onNewIntent`.

  ```xml
  <intent-filter>
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <data android:mimeType="application/vnd.google-earth.kml+xml" />
    <data android:mimeType="application/vnd.google-earth.kmz" />
    <data android:mimeType="application/gpx+xml" />
    <data android:mimeType="application/geo+json" />
    <data android:mimeType="application/pdf" />
    <data android:mimeType="text/csv" />
    <data android:mimeType="text/comma-separated-values" />
    <data android:mimeType="application/zip" />
    <!-- What senders say when they don't know the type. -->
    <data android:mimeType="application/octet-stream" />
    <data android:mimeType="text/xml" />
    <data android:mimeType="application/xml" />
    <data android:mimeType="application/json" />
  </intent-filter>
  <intent-filter>
    <action android:name="android.intent.action.SEND" />
    <action android:name="android.intent.action.SEND_MULTIPLE" />
    <category android:name="android.intent.category.DEFAULT" />
    <!-- the same <data> lines -->
  </intent-filter>
  ```

  The last four types are the price of WhatsApp and file managers handing
  over KML and GPX as "unknown" or as plain XML: Carmanah is then offered
  for any file of those types, and the page says so when one isn't a map.
  **Don't rely on the file name.** A `content://` address often ends in an id
  (`…/item/1234`), and path patterns only work together with a scheme and a
  host. An extra filter with `android:scheme="content"`, `android:host="*"`,
  `android:mimeType="*/*"` and `android:pathSuffix=".kml"` (API 31; one per
  extension) can catch odd types when the address does carry the name. To
  verify on a device: which types WhatsApp, Gmail, Files, Drive and Quick
  Share really send, and whether this list is too wide.

- [ ] **Copy what arrives into the app's cache**, as
  `<cache dir>/incoming/<random>/<display name>`, off the main thread. The
  address is in `intent.getData()` for `VIEW` and in `Intent.EXTRA_STREAM`
  (a list for `SEND_MULTIPLE`) for sharing. Read the bytes with
  `ContentResolver.openInputStream` and the name with a query for
  `OpenableColumns.DISPLAY_NAME`
  ([Retrieving file information](https://developer.android.com/training/secure-file-sharing/retrieve-info)).
  Use only the name's last part. Permission to read the address lasts only
  while the receiving activity's task does, which is why a copy is safer than
  passing the address on. The cache dir is one of the places Capacitor's web
  view will serve files from (from 8.6.3 on, only the app's files, cache and
  external-storage folders).

- [ ] **Tell the page with the same event as iOS.** Capacitor's App plugin
  fires `appUrlOpen` only for `VIEW` with an address; a share does nothing on
  its own (documented in its source,
  [`AppPlugin.java`](https://github.com/ionic-team/capacitor-plugins/blob/8.x/app/android/src/main/java/com/capacitorjs/plugins/app/AppPlugin.java)).
  The smallest change: in `MainActivity.onNewIntent`, for each copy, pass
  `new Intent(Intent.ACTION_VIEW, Uri.fromFile(copy))` to
  `super.onNewIntent` instead of the original intent. The plugin then
  reports a `file://…/cache/incoming/…` address, kept until a listener is
  added, and everything after that is the same script as on iPhone (§11.4).
  Capacitor runs `onNewIntent` for the launch intent too, so a cold start
  takes the same path. To verify on a device: that it does, and that
  several files in one share arrive as several events.

  The page can also read a `content://` address directly (the web view serves
  it through the app's content resolver), so a `VIEW` passed through
  untouched works. The file then has no name, only `Shared file` plus the
  extension its content calls for. Copying is the better route.

- [ ] **Keep the copies in the app's own cache dir** (`getCacheDir()`), in
  `incoming/` or one folder below it. That's the only place on Android the
  page deletes from (§11.1); a copy anywhere else is read and left for you.

- [ ] **Say so in the hand-off**: `receivesFiles: true` (§5), as on iPhone.

- [ ] **Clean up** (§11.5).

### 11.4 The crew pages' script

On every crew-app page that can be showing when a file arrives (the home
page at least), on both phones:

```js
function openedLink(url) {
  // your other links, as today
}

App.addListener('appUrlOpen', ({ url }) => {
  if (!/^(file|content):/i.test(url)) return openedLink(url)
  const key = 'carmanah.mapsIncoming.v1'
  const list = JSON.parse(localStorage.getItem(key) || '[]')
  list.push({ url })
  localStorage.setItem(key, JSON.stringify(list))
  location.href = '/maps/index.html'
})

// Links that arrived while the maps page was showing (§11.1, 3).
const kept = JSON.parse(localStorage.getItem('carmanah.mapsOpenedLinks.v1') || '[]')
localStorage.removeItem('carmanah.mapsOpenedLinks.v1')
kept.forEach(openedLink)
```

- Write the hand-off (§5) first, as for any visit to the maps page, with
  `receivesFiles: true`.
- The entry is the address and nothing else. Whether the file is deleted is
  the page's decision, by where the file is (§11.1).
- Decide what happens when nobody is signed in: hold the file until someone
  is, or let it import as `guest`. The page does whatever the hand-off says.
- While the maps page is showing, do nothing: it hears the event itself
  (§11.1, 3). If the crew app would rather call the page from native code,
  `window.carmanahMaps.importFiles` is the call.
- A kept link is acted on when the person next comes back to a crew page,
  not while they are on the map. If a link must interrupt the map (a sign-in
  link that expires), have native code bring the crew page forward for it
  instead of relying on `appUrlOpen` there.

### 11.5 Shared phones and clean-up

A received file is a copy sitting on the phone until it has been imported.

- The page deletes each copy in `Documents/Inbox` and `cache/incoming/` once
  it has imported it (§11.1). A copy is left when the page never got to it,
  when the import failed or was cancelled, or when the file was given up
  after stopping the app twice.
- **At sign-out**, remove `carmanah.mapsIncoming.v1` and
  `carmanah.mapsOpenedLinks.v1`, and delete what's left in `Documents/Inbox`
  (iOS) and `cache/incoming/` (Android), as for Cache `shared/` (§6), so one
  person's file or link doesn't wait for the next.
- Don't clear those folders at app start: a file that launched the app is
  already in there. On Android, clear old entries in the native code just
  before it copies a new one.
- Account removal needs nothing new: once imported, the file is in the
  person's own storage, which `remove-person.js` removes (§5).

### 11.6 What the person sees

| What arrived | Result |
|---|---|
| KML, KMZ, GPX, GeoJSON, CSV, zipped shapefile | The map shows with the new layer fitted on screen, and the message `Added "North flank": 12 features — saved for offline use`. It's the base map, unless a GeoPDF is open that covers the whole layer, or is shown with the base map around it: then that map stays. |
| Georeferenced PDF | The import progress ("Reading the file", then drawing; a page picker for a PDF with several maps), then the new map opens, whichever screen was showing. It's also in My Maps. |
| Something that isn't a map (a photo, a Word file) | The importer's message, as from Files: `IMG_2041.jpg: This isn't a map file the app can read. It reads KML, KMZ, GPX, GeoJSON, CSV, zipped shapefiles and GeoPDF.` |
| An empty file | `"Perimeter.kml" is empty. Ask the sender to send it again.` |
| A copy that has gone or can't be read | `"Perimeter.kml" couldn't be read (HTTP 404). Try sending it again.` |
| A map file the importer can't make sense of | The importer's own message, as from Files, e.g. `Perimeter.kml: …`. |
| A PDF with no georeferencing | The Maps library's own message for that, as from Files. |
| A GeoPDF the person cancels | `Import cancelled`, as from Files. The copy is left for clean-up. |
| A file that has stopped the app twice | `"Big map.pdf" wasn't imported: the app stopped twice while reading it. It may be too large for this phone.` It isn't tried again. |

While a saved copy is being read the page shows `Opening "North flank.kmz"…`.

### 11.7 The website, today

- **iPhone and iPad:** a website can't be offered for a file, installed to
  the Home Screen or not. Safari supports neither of the two web features
  for it ([file handlers](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/file_handlers),
  [share target](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest/Reference/share_target)).
  The way in is: save the file to Files, then My Maps → + → Files. The import
  menu says so under Files, on a phone, wherever another app can't hand the
  file over (the website; the store app until its hand-off says
  `receivesFiles: true`).
- **Computer (Chrome or Edge, website installed):** KML, KMZ, GPX, GeoJSON
  and PDF files offer "Open with → Carmanah Maps" (`file_handlers` in the web
  manifest, `OPEN_WITH_TYPES` in `vite.config.ts`). The browser asks before
  the first file is opened. Not run on an installed copy yet.
- **Android (website installed from Chrome):** no share target, on purpose.
  A shared file arrives as a POST to the site, which a static site can only
  answer from its service worker
  ([Chrome's guide](https://developer.chrome.com/docs/capabilities/web-apis/web-share-target)).
  That means custom code in the generated worker that keeps the whole app
  working offline, for a test website, when the store app gets proper intent
  filters instead. Save the file and pick it with + → Files; the import menu
  says so there too.

### 11.8 What was run in the iOS simulator

Setup, 2026-12-25: a throwaway iPhone simulator on iOS 27.2 with the dev
harness in [`native-harness/`](../native-harness/) (Capacitor 8.6.0,
Filesystem 8.1.5, as the crew app pins them). The harness's `Info.plist`
carries exactly the declarations in §11.2, and its scene delegate also writes
down what iOS hands it. Synthetic files sat in the Files app's storage. Each
was opened by its address from the Mac
(`xcrun simctl openurl <udid> file://…`), which asks iOS to open the file in
whichever app it picks. Then the harness's `inbox` page ran the page's real
receiver (`installFileReceiver` from `src/lib/receive-files.ts`) with a
stand-in that records what the importer would be given and, like the
importer, turns a photo away.

There were two runs. The first opened six files. The second, after the
delete rules in §11.1 were tightened, opened three again and ran the page's
half with the receiver as it is now; the rows about deleting are from it.

| Check | Result |
|---|---|
| KML, KMZ, GPX, GeoJSON and CSV opened by address (KML, KMZ and GPX in both runs) | iOS opened each in the harness app |
| What the app was handed | A copy at `file://…/Containers/Data/Application/<id>/Documents/Inbox/<name>` under the sender's file name (spaces as `%20`), "open in place" false. The first launched the app; the rest arrived while it was running. |
| A PDF opened by address (first run) | Went to the system's viewer, not the app (rank `Alternate`) |
| Copies left in `carmanah.mapsIncoming.v1` (the address alone), and one reported the way `appUrlOpen` reports it | Each was fetched at `capacitor://localhost/_capacitor_file_/…/Documents/Inbox/<name>`, the page's own scheme and host, and handed on under its own name with its bytes intact. All five addresses were recognised as copies made for the page. |
| When a copy is deleted | Each copy was still in `Documents/Inbox` while its import was running and gone once it had succeeded: the folder held 5, 4, 3, 2 files as they were taken one at a time. The list still held the files before the app was ready and was empty afterwards. |
| A PDF and a photo placed in `Documents/Inbox` from the Mac | The PDF was handed on as `application/pdf` and its copy deleted. The photo was turned away, and its copy was the one file left in the Inbox at the end. |
| A file that isn't a copy, handed over with `remove: true` | A file in the app's `Documents/`, by its own address and through the Inbox as `Inbox/../<name>`, `Inbox/%2e%2e/<name>` and `Inbox/..%2F<name>`. The web view served all four, the page read them, and the file was still there after each. |
| Deleting | Filesystem `deleteFile` with the full `file://` address, rebuilt from the checked path, removed each imported copy. |
| A web link handed to `importFiles` | Refused with its message, no request made |

Not shown by these runs:

- The share sheet's app row, AirDrop and WhatsApp. The simulator has no
  AirDrop or WhatsApp, and the runs were driven from the command line only.
- iOS handing a PDF to the app (the PDF copy was put in the Inbox by hand).
- The App plugin's `appUrlOpen` event, and with it the `receivesFiles`
  switch and the kept links: the harness doesn't include @capacitor/app, so
  the receiver was told directly.
- The import itself. The stand-in only records the files; reading them is
  the unit tests' job (`test/receive-files-import.test.ts` runs the real
  parsers on files with no usable name or type).
- A page that stops in the middle of an import. That is unit-tested
  (`test/receive-files.test.ts`: the copy and the list entry are still there
  mid-import, the next start imports the file, the third gives it up).

To run it again: [`native-harness/README.md`](../native-harness/README.md#receiving-files-from-other-apps).

### 11.9 Not proved

- Everything in §11.2 and §11.3 on a real phone: AirDrop, WhatsApp, Mail,
  Files, Quick Share.
- On Android, that the web view reads a cache copy through `convertFileSrc`
  and that Filesystem `deleteFile` removes it. Both follow from Capacitor's
  documentation
  ([Filesystem](https://capacitorjs.com/docs/v8/apis/filesystem): "full
  `file://` paths" with no directory). On iPhone the simulator showed both
  (§11.8).
- Memory for a very large PDF: the copy is read in one piece, as a file
  picked from Files is, and there is no size limit (§8). What a phone does
  when a file is too large for it (whether the page is reloaded, and whether
  the second attempt then also stops) hasn't been seen.
- That nothing else in the crew app depends on `appUrlOpen` reaching a crew
  page while the maps page is showing. Links that arrive then are kept, not
  acted on, until a crew page loads (§11.4).
- The Android folders in "What the page deletes" (§11.1): they are the
  documented locations of an app's cache dir, matched by pattern, not seen
  on a device.
- "Open with" on a computer with the website installed.

## 12. Dark and Sunlight

The page has two looks. **Dark** is the one it always had, and the default.
**Sunlight** is black on white with thick lines, for reading the screen
outdoors in direct sun. The person picks **Dark**, **Sunlight** or **Match
phone** (Sunlight while the phone is in its light mode, Dark while it is in
its dark mode) in three places: Settings → Display, the "Screen" row under
Layers on the map, and the foot of My Maps.

Nothing here needs a change in the crew app. What you may want to know:

- **Where the choice is kept.** `localStorage`, one word per person:
  `carmanah-maps.<ownerId>.theme` is `dark`, `sunlight` or `system`. No key,
  or any other word, means Dark. With no hand-off the person is `guest`
  (§5). It is one of the person's settings, so removing the person (§5)
  removes it with the rest. It stays on the phone; nothing is sent anywhere.
- **How it is applied.** `<html data-theme="dark|sunlight">`. A few lines of
  inline script in `<head>` (`src/lib/theme-boot.ts`, written into
  `index.html` by `build/theme-boot.ts`) read the hand-off and that key and
  set the attribute and `<meta name="theme-color">` before the first paint,
  so the page never flashes the other look. It has no `src`, so
  `/capacitor.js` is still the first script the page loads (§4). The app
  sets it again when it starts, and keeps it right while the page stays
  open: when the phone changes mode, and each time the page comes back in
  front it reads the key again, so a choice written while it was behind
  another page or app shows without a reload. See §7 item 9 for a
  Content-Security-Policy.
- **The status bar is yours.** A web page can't change the colour of the
  phone's clock and battery. Today the dark top bar sits under them. In
  Sunlight the top bar is white, so the page keeps a black strip as tall as
  `env(safe-area-inset-top)` under the status bar: whatever status-bar style
  works on the dark top bar today still works. While the keyboard is up the
  strip stays with the visible part of the page, like the rest of the app
  (`src/lib/keyboard-fit.ts`). If you would rather have a
  white strip with dark status-bar text while Sunlight is on, that is a
  native call on your side (`@capacitor/status-bar`, style Light) plus one
  rule to drop on ours (`body::before` in `src/sunlight.css`): tell us.
- **The keyboard and the phone's own pickers** are drawn by the phone. On
  the website Sunlight declares `color-scheme: light`, which browsers follow.
  In the store app the keyboard follows the app's own light or dark mode,
  not the page. Dark declares no `color-scheme`, as before, so nothing about
  the dark look changed.
- **Android.** A web view ignores `theme-color`; the bars around the page are
  native. "Match phone" asks the web view for `prefers-color-scheme`, which
  follows the phone only if the app's theme does (a DayNight theme). If the
  web view always says "light", Match phone always gives Sunlight; Dark and
  Sunlight themselves don't depend on it.

### If the crew app gets a look of its own

Not built. Two ways, both small:

1. **Write the page's key.** Before opening the page, set
   `carmanah-maps.<ownerId>.theme` to `dark`, `sunlight` or `system`. Same
   origin, so the page reads it at start with no change on our side, and
   again each time it comes back in front if you keep it alive behind your
   own pages. It is then one setting with two places to change it: the last
   one to write wins. Your pages can also read the key to match the maps
   page.
2. **A field in the hand-off.** `"theme": "dark" | "sunlight" | "system"` in
   `carmanah.mapsContext.v1`, winning over the page's own setting the way
   `callSign` wins over the page's profile. On our side that is a few lines
   in `src/lib/theme-boot.ts` and `src/lib/theme.ts`, and the page's three
   setting rows would say the crew app decides. Better if the crew app's
   setting should be the only one.

### Not tried

On a phone, or inside the store app: the black strip under a real status
bar, the keyboard, Android's bars and its `prefers-color-scheme`. The looks
were checked in desktop Chrome at phone sizes (see the pull request).

## 13. Open-source notices

Every build writes `open-source-notices.txt` next to `index.html`
(`/maps/open-source-notices.txt` in yours). It lists everything the map
page ships: every npm package its scripts are made from, including the ones
compiled into MapLibre and pdf.js; the code from other projects inside those
packages (pdf.js's Brotli, qcms, OpenJPEG and JBIG2 decoders and webpack's
runtime, files from other projects in pdf-lib, proj4 and MapLibre, and
webpack's runtime in jsQR); and the fonts, map style, icons and symbols.
After those lists come the credits of the map data the page shows, then
each licence text, in the order of the lists. The page opens it from
**Profile and settings → About → Open-source notices**, with no signal.

- **On your side:** your own notices page (`public/notices/`) should include
  it, as the store listings link there. Either link to
  `/maps/open-source-notices.txt` from that page, or copy its text in at each
  maps release (§3.1). It is plain UTF-8 text with Unix line ends; show it in
  a `<pre>` or as a download. It changes when a package does, so take it from
  each release, never by hand.
- **What stops a build** (`build/notices.ts`), so nothing ships without its
  notice:
  - a shipped package with no licence text, or a licence that isn't on the
    short list (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0, 0BSD, Zlib,
    CC0-1.0, OFL-1.1, CC-BY-3.0, CC-BY-4.0, and United States Government
    works). A licence is added there only after someone has read it;
  - anything a package's sourcemap names that is neither that package's own
    code, an npm package, nor a part listed and credited there;
  - a shipped script with no sourcemap that nobody has read and listed, or a
    sourcemap a script names that is missing or can't be read;
  - a copyright line in the shipped code that no notice names.
- Licence texts this repo supplies, from the upstream projects, are in
  `build/licences/`: for packages with no usable licence file (pmtiles,
  murmurhash-js, core-js), for the code from other projects above, and for
  Vite's helpers.

## 14. Oldest phones the page runs on

- **iPhone:** the page runs from iOS 15.0 (`src/lib/old-safari.ts`). The
  store app's own floor is iOS 16.4 (its Xcode project,
  `IPHONEOS_DEPLOYMENT_TARGET`), so every iPhone that can install it runs
  the map.
- **Android:** the page needs **Android System WebView 86** (Chrome 86) or
  newer. Worked out from the built scripts: they use `??=` and `||=`, which a
  web view reads from 85 (older ones can't read the main script at all, which
  is a blank page), and MapLibre's credit box calls `Element.replaceChildren`,
  from 86, as the map loads. `test/embedded-build.test.ts` keeps the app's own
  scripts at that floor.
- **Style sheets:** a browser that can't read one selector of a rule drops
  the whole rule. The built style sheets use no selector that Chrome 87 or
  iOS 15.0 can't read (`:is()` and `:where()` need Chrome 88, as does a
  `:not()` of a list), so every rule holds on the oldest web view too;
  `test/embedded-build.test.ts` and `test/notices.test.ts` read both builds'
  CSS for them (`test/helpers/css-floor.ts`). One rule is kept from those
  that can't read it, by `@supports selector(:where(a))`: in the Sunlight
  look, an outline for a field with no style of its own, which must stay
  weaker than any field's own rule. No field relies on it today.
- **Importing a GeoPDF** uses pdf.js, its own files, which needs more: about
  Chrome 98 (`structuredClone`). On a web view between 86 and 97 the rest of
  the page works and the import says it failed.
- **Below 86, a message, not a blank page.** An inline script in `<head>`
  (`src/lib/browser-check.ts`) tests for what 86 brought and, if it's
  missing, covers the page with: "This phone's web browser is too old for the
  map. The map needs Android System WebView version 86 or newer. This phone
  has version N. Open the Google Play Store, update Android System WebView and
  Google Chrome, then open the map again", with **‹ Back to the Carmanah app**
  (to `/`). It needs no change on your side.
- Capacitor's own floor for the whole app is `android.minWebViewVersion`,
  60 by default; you could raise it to 86 (or 98, for GeoPDF import) so the
  whole app refuses older web views the same way. Your call: it affects the
  crew pages too.

## 15. Map credits on screen

The map credits each data source the way its terms ask, in the map's
corner: shown in full when the map opens, then folded behind the "i" after
6 seconds, which OpenStreetMap's guidelines allow. Only the sources on
screen are credited (live fires only while they are on).

- OpenStreetMap, OpenMapTiles and OpenFreeMap: from the tiles themselves.
- Terrain: "Mapzen and others", linked to the full list of sources, and
  Canada's statement word for word ("Canada terrain data contains
  information licensed under the Open Government Licence – Canada"). The
  full list (USGS, NOAA, ArcticDEM and the rest) is also in the notices
  (§13). Saved offline maps and printed maps, which cover BC, name the
  sources for BC: USGS, NOAA and Canada's statement.
- Live fires: "BC Wildfire Service. Contains information licensed under the
  Open Government Licence – British Columbia", linked to the licence.
- Heat detections, while that layer is on: "Heat detections: NASA FIRMS
  (disclaimer)", linked to FIRMS and NASA's LANCE disclaimer; or, if the
  file comes from NRCan, CWFIS's citation and the Open Government Licence –
  Canada ([heat-detections.md](heat-detections.md#the-credit)).
- Satellite: "Powered by Esri" and its sources; or, where the app has our
  own imagery of BC, "Contains modified Copernicus Sentinel data" and its
  year, from the file.

Each of these is in the notices too (§13), with its links.

Measured on the smallest phones the page runs on (320 px wide), with
satellite and live fires on, the opening credits stay below the crosshair:

| 320 px, Dark, satellite and fires | 320 px, Sunlight | 320 px, street map | 375 px, Sunlight |
|---|---|---|---|
| ![](crew-handoff/credits-320-dark-satellite-fires.jpg) | ![](crew-handoff/credits-320-sunlight-satellite-fires.jpg) | ![](crew-handoff/credits-320-dark-streets-fires.jpg) | ![](crew-handoff/credits-375-sunlight-satellite-fires.jpg) |


## 16. Share with crew: `/crew-share.js`

Nick asked for "a simple button that allows you to share your tracks with
the whole crew". A crew is the people on one deployment. Nothing goes phone
to phone: a shared track goes to the company's server through the crew app,
and crew-mates get it the next time their app has signal. The crew app does
all the talking to the company's server; the map page talks only to the
crew app's script. Nothing is shared by itself, and there is no live
position: only what the person chooses to share.

This section is our half, built against a stand-in for your script
(§16.6). The join below was agreed between the two masters on 2026-12-26:
any change to it goes through both. Sharing marks as well as tracks (§16.9:
`kinds` in `status()`, a seventh call `shareMany(items)` for batches, marks,
and a danger tree's condition) is a proposal to add to it, not agreed yet,
except §16.9 item 9 (marks whole in the list) and item 10 (writes name their
deployment), agreed on 2026-12-29.

### 16.1 The script and when it loads

- **Address:** `/crew-share.js` at the root of the app's own origin, fixed in
  our code (`src/lib/crew/bridge.ts`), never read from data.
- **When:** on every open of the map page, after the page has started (an
  `async` script added from code, never a tag in `index.html`), only when the
  hand-off carries `"crewShare": 1` (§5) and the owner is not `guest`, and
  only in this build (the website build hasn't even got the loader). It stays
  for the life of the page.
- **What it defines:** `window.carmanahCrew` with `version: 1` and the six
  calls below, before its `load` event (proposed in §16.9: a seventh,
  `shareMany(items)`, and `kinds` in `status()`'s answer). It may run timers
  and listen for signal and visibility; it draws nothing and touches only
  its own storage.
- **Under the page's policy** (§7 item 9): the script runs inside the map
  page, so anything it fetches from there must be on the page's host list.
  If it calls your server itself, give that address to the build as
  `CARMANAH_MAPS_CREW_HOSTS` (§1); calls it hands to native code, or leaves
  for the crew pages, need nothing. It may not add inline scripts or styles.
- **Missing, failed, too slow (10 s), another version, or a call missing:**
  no sharing anywhere on the page (no button, no layer, no count), and
  nothing else changes. Arriving after the 10 s changes nothing until the
  next open.

### 16.2 The calls

Each returns a promise. The page puts its own **10 s limit** around every
call and treats silence as "not available right now"; it never waits on one.
Each call is asked **at most once at a time**, and no more often than its
pace: `list()` once a minute, `status()` and `waiting()` once every 5 s. An
ask inside the pace is answered when it is up, so a script that sends its
change event from inside a call, or before every answer, can't make the
page spin. One exception (§16.9), at most once a minute: once a `waiting()`
answer shows something of this person's has left the queue, once the
person switches a type of crew-mates' marks on, or once `status()` first
says the script takes marks, `list()` is asked 5 s after the last one
rather than at the minute's pace. So `list()` runs at most twice in any
minute.

| Call | Answer | What the page does with it |
|---|---|---|
| `status()` | `{ canShare, why?, audience?, crewKey, asOf, appWaiting, syncNote? }` | `audience` on the confirm sheet; `why` when `canShare` is false; `appWaiting` is the count on ‹ Home; `syncNote` beside the Crew layer's "as of"; `crewKey` compared only. |
| `share(item)` | `{ id, state: "waiting" \| "sent" }` | Shows "Shared" or "Waiting for signal". |
| `list()` | `{ asOf, fromServer, crewKey, items: [{ id, kind, by: { label, key, me }, sharedAt, madeAt, state }] }` (agreed in §16.9 item 9: `list({ kinds, markTypes })`, later pages `list({ next })`, marks whole, danger trees as a run of their own first) | The Crew layer's list. Asked once a minute at most, plus at most one sooner ask a minute (above): never more than twice in any minute, whatever asks for it (one ask is the danger trees' run and the rest's, each of pages, and counts once). |
| `get(id)` | `{ id, kind, geojson }` | Only for crew-mates' tracks about to be drawn, one at a time. Never for a mark. |
| `remove(id)` | `{ id, state: "waiting" \| "removed" }` | Stop sharing, own items only. |
| `waiting()` | `[{ id, kind, action: "share" \| "remove", since, refused? }]` | Whether this person's shares and removals have gone yet, and which were refused after they were taken. |

What the script promises the page (answered by the crew app on 2026-12-29):

- **`window.carmanahCrew`** is a plain frozen object, the six calls its own
  properties.
- **Refusals** reject with `{ code, message }`, `code` one of `unavailable`,
  `not-on-a-crew`, `too-big`, `not-allowed`, `gone`, `not-valid`, `full`
  (and, proposed in §16.9 for a mark's new version, `nothing-to-replace`;
  agreed in §16.9 item 10, `crew-changed`).
  The page shows `message` as it is, as text. Anything else thrown or
  rejected counts as `unavailable` and the page says so in its own words, so
  a script's own error text never reaches a crew member.
- **A share refused after it was taken** (it waited for signal, and was
  refused when it was sent) stays in `waiting()` with
  `refused: { code, message }` (a code from the list above) until the page
  calls `remove(id)` for it, which takes it off the phone and answers
  `removed`. The page says the refusal on the item, in those words, then
  clears it.
- **`remove(id)`** on a share that is queued or on its way cancels it and
  answers `removed`, never `gone` with the share landing afterwards. With no
  signal it queues and answers `waiting`, never `gone`. After it answers
  `removed`, the script's kept list no longer holds the item; a crew-mate's
  phone drops it at its next fresh list, and with no signal may still draw
  its kept copy, whose "as of" says how old it is.
- **For a mark**, what `remove(id)` answers, a refused entry's clearing
  too, is as §16.9 item 6 says.
- **`carmanahcrewchange`** on `window`: sent only when the list, the waiting
  set or `crewKey` really changed; never from inside `status()` or
  `waiting()`, nor on every answer. The page asks again then, and when a
  track's sheet or the Layers panel opens, on `online`, and when the page
  comes back into view. Nothing polls, but for one timer: after a passing
  refusal (`unavailable`) of what goes by itself, `status()` is asked again
  after 30 s, then 1, 2, 4 … up to 15 minutes while the hold stays (§16.9),
  whatever it answers or fails with in between.
- **`crewKey`** is in every `status()`: a text every time, a fixed one when
  the person is on no crew. It is an opaque label for one person on one
  deployment, the same for that pair every time. When it changes, the page
  drops everything it was drawing and asks for the list again. It is
  compared, never read into, and kept beside the person's own share notes,
  to tell which deployment each share was made on (accepted by the crew
  app). The page still takes an answer without one as no change.
- **The same id twice is one item.** The page keeps the id before it calls
  `share()`, so a share that got no answer is sent again under the same id
  (Try again). An id is used once: after `remove()`, sharing the track again
  makes a new id. There is no update: a changed track is a new share.
- **Long waits are normal.** `share()` may answer `waiting`, and the crew app
  sends it later; `list()` may come from the phone with an old `asOf`. The
  page says so plainly and never blocks.

### 16.3 The item

```json
{
  "id": "<UUID the page made>",
  "kind": "track",
  "crewKey": "<the crewKey of the status() the person's confirm showed>",
  "madeAt": "2026-08-02T18:00:00.000Z",
  "geojson": {
    "type": "Feature",
    "geometry": { "type": "LineString", "coordinates": [[-120.5, 50.5], [-120.49991, 50.50012]] },
    "properties": { "kind": "track", "startedAt": "…", "endedAt": "…", "lengthM": 3712, "pointCount": 414, "v": 1 }
  }
}
```

- One GeoJSON Feature, WGS84. `LineString`, or `MultiLineString` for a
  paused recording (one line per leg, none across a pause).
- `crewKey` names the deployment the write is for (§16.9 item 10); your
  script takes it off before the item is kept or sent as content.
- Positions `[lon, lat]` rounded to 5 decimals, or `[lon, lat, elevation]`
  (metres, 1 decimal) when every position has an elevation from -500 to
  9,000 m; one outside that sends no heights at all, never a mix. No time
  on each position.
- Properties exactly these six. `startedAt` and `endedAt` are the first and
  last fix; `lengthM` the recorded line's length in whole metres, gaps left
  out (what the track's sheet shows); `pointCount` the positions in this
  item. No name, notes, attributes, colour, layer or photo: the person is
  told that, and the server refuses anything else.
- **Thinning** (`src/lib/crew/item.ts`): Douglas-Peucker measured on the
  ground at **2 m**, then rounding (about a metre). A phone's GPS is good to
  3 to 10 m and the recorder already ignores moves under 3 m, so the line a
  crew-mate sees is the recorded one to within what the phone itself can
  tell. A made-up 8-hour walk, one fix a second (28,800 fixes), goes as 3,352
  positions, 72 KB, no recorded fix more than 2.4 m from the line sent; one
  hour is 414 positions, 9 KB. A track still over 6,000 positions or 200 KB
  is thinned again at 3, 4, then 5 m, and no further: past 5 m it would cut
  corners a crew-mate could walk. Over the join's ceiling (1 MB or 50,000
  positions) even at 5 m it isn't sent, and the person reads "This track is
  too long to share in one piece". Thinning never stalls the page: a line
  that would make Douglas-Peucker slow is thinned in one pass instead, with
  the same promise.

**What the crew app refuses, whole, and how the page keeps to it** (agreed
with the crew app on 2026-12-27). Each is checked before anything is sent,
so a person never sends something to be refused, and a refusal is said once,
never retried by itself:

| The crew app refuses | On the map page |
|---|---|
| A time (`startedAt`, `endedAt`, `madeAt`) before 2020 or more than a day ahead, or an end before the start. Times are ISO UTC text with milliseconds and `Z`. | A track whose times are before 2020 or run past tomorrow (an old import, a phone clock set wrong) has no button; its sheet says why. A phone whose clock says before 2020 shares nothing and says to set the clock. The start and end are the earliest and latest fix, so the end is never before the start. A line without a time on every position is never offered. |
| Anything but one Feature of exactly `type`, `geometry`, `properties`; a line with fewer than 2 positions. | After thinning, rounding and dropping repeated positions, a leg left with one position (a pause where the person stood still) is dropped; with nothing left of 2 positions, the sheet says the track is too short. |
| Positions other than `[lon, lat]` or `[lon, lat, height]` with at most 5 decimals and heights from -500 to 9,000 m. | As above: 5 decimals; heights only when all are in range. |
| Properties other than the six; `lengthM` outside 0 to 10,000 km; `pointCount` other than the positions sent. | A track over 10,000 km has no button and says why. |
| More than 50,000 positions or 1 MB of JSON text. | Measured on the UTF-8 text of the whole item, which is larger than the Feature alone. With heights, 1 MB comes first (about 35,000 positions). |
| More than 100 tracks, or about 20 MB, shared at once by one person on one deployment (`full`). | The app's words, then "To make room, stop sharing one of your tracks: Layers → Crew tracks → Shared by you." |
| An id other than 8 to 64 letters, digits, dashes or underscores, or one used before. | A new UUID for every share, a share again after Stop sharing too; the same id only for Try again after no answer. |

### 16.4 What the page shows

- **A saved track's sheet** has a "Crew" part: **Share with crew**, with
  "Only what you choose to share. Nothing is shared by itself, and never
  where you are now." Tapping it opens a sheet that asks the app's `status()`
  and says who will see it (`audience`), what is sent ("the line, its start
  and end time and its length. Not its name, notes or photos") and that with
  no signal it waits until Home. Then the sheet says only what is known:
  - **Sending** while the call is on its way;
  - **Waiting for signal** while the crew app holds it to send;
  - **Shared** only once confirmed: `share()` answered `sent`, or a fresh
    list from the server has it as sent. Who has it ("everyone on …") only
    when that list is for the deployment shown now;
  - **Not confirmed** otherwise (no answer, or it left the app's queue
    without showing up as sent): **Try again** sends the same id, and a Try
    again that is refused keeps the note, since the first try may have gone;
  - **Stopping…** while `remove()` is on its way; **Stopping** while the crew
    app holds the removal; **Stopping not confirmed** when Stop got no
    answer, or the removal left the app's queue unconfirmed, with **Stop
    again**. The note goes only when `remove()` answered `removed`, or `gone`
    (counted only once the share itself isn't still on its way, and only on
    the deployment the share was made on: from another one the note stays,
    and the page says the crew app can't find it from this deployment and it
    may still be shared on the one it was made on), or a list proves the
    share gone: from the server, asked after the note last changed, whole,
    for the deployment it was shared on, with the app's queue read whole and
    not holding it. After a confirmed Stop nothing says "Shared" until a
    list from the server asked afterwards does; a share with no note on this
    phone is listed only from the server's list, never from the phone's
    copy, which may be from before a Stop.
  - Only one of the join's refusals means "not done". An answer that never
    comes, can't be read, or a script that throws, leaves a share "Not
    confirmed" and a Stop "Stopping not confirmed".

  **Stop sharing** takes two taps; **Stop again** one. Under each state: when Share was tapped
  ("Shared <time>" once sent), and that deleting the track keeps it with the
  crew until it is stopped (deleting one says so again, with where to stop
  it). A track changed since it was shared says so, with **Share this
  version**: a new id, and the old one comes off only once the new one is
  confirmed; if taking the old one off fails, the sheet says the earlier
  version is still shared, with a way to stop it. A track still recording
  isn't a saved track, so it has no button. Drawn lines and areas have
  none. A mark (a pin) has the same Crew part when your script takes marks
  (§16.9), and whenever it has a share note.
- **The Crew layer**, under Layers after the built-in layers: "Crew tracks"
  with a switch (on unless the person switches it off), its "as of" time
  always shown (from the app, or "the crew app's copy on this phone, as of
  …"), `syncNote` beside it, and each crew-mate's track as "<who>'s track,
  <time>". Read-only. Each person has a colour and a line pattern (solid,
  dashed, dotted), and where each track starts the map shows a dot in their
  colour with "<name>'s track" beside it (from zoom 11 in, where heat marks
  are squares, so a dot can't pass for one), so colour is never the only
  way to tell people apart; the colours are the same in Dark and Sunlight,
  on a dark casing, like the map's own track colours. A track that can't be
  had right now is counted ("2 crew tracks can't be shown right now") and
  asked for again, one at a time: on a newer list and on the change event no
  sooner than 30 s after it failed (an ask inside that wait is kept for when
  it is up), and at once when the phone finds signal. One that never answers
  is passed over for the round, not waited on. The newest 100 tracks are
  drawn, 300,000 positions in all at most, newest first; older ones are said
  apart ("3 older crew tracks aren't drawn"), and a newly shared track always
  gets its place. "Shared by you" lists this person's own shares, from their
  own notes as well as the crew's list, so they can always see and stop what
  they shared: with no list, on another deployment, or after the track was
  deleted. Each row is named by its track while it is on the phone (two
  alike are numbered), says how it stands, whether it's missing from the
  crew's list or shared on another deployment, and what its Stop came to;
  a share stopped here is said as stopped. Deleting a shared track, or a
  layer holding some, says as far as is known what the crew still has. A tap on a
  crew track on the map opens it read-only; the person's own things,
  built-in pins, a fire's point and heat detections win the tap.
- **‹ Home** shows a small count when `appWaiting` is above 0, and tells a
  screen reader "N things saved there not sent yet": something saved in the
  crew app with no signal, a medical report say, must not sit unseen while
  someone works on the map.
- **No bridge** (the website, an older app, a guest): none of the above.

### 16.5 What the page keeps, and what it doesn't

- Per person, in their own database (§5, [owner-data.md](owner-data.md)):
  one record per share, `kv` key `crew-share/<share id>`, holding the share
  id, which track, when, how it stands, a short mark of the track's line
  (to tell that it changed), for a new version the id it replaces, and the
  `crewKey` it was shared under (compared only). If the phone can't read
  them, the sheet says so and offers no new Share. And the Crew layer's switch,
  `carmanah-maps.<ownerId>.crew-layer`. Both go with
  `carmanahMapsRemovePerson` (tested).
- Nothing of anyone else's: crew-mates' tracks are drawn from `get()` and
  kept in the page's memory only, dropped when `crewKey` changes or the page
  closes.
- Everything from the script is untrusted data: words are cleaned (no
  controls, no text-reversing marks) and cut short (names 48 characters, who
  will see it 120, messages 240), and shown as text, never markup. Ids and
  keys are checked. A track from `get()` is checked as strictly as a file
  being imported (a Feature; a LineString or MultiLineString of real
  `[lon, lat(, elevation)]` positions, 50,000 at most, 500 lines at most) and
  copied before it is drawn. At most 1,000 headers of `list()` and
  `waiting()` are read. A script that never answers, answers nonsense or
  throws costs the page nothing but the sharing.

### 16.6 What we need from your script

- Define `window.carmanahCrew` when the script runs, with `version: 1`.
- Treat the same `id` twice as one item.
- `by.label` and `audience` are shown to crews: your wording, short.
- Your script runs inside the map page, so **whatever it fetches is under
  the map page's Content-Security-Policy**, if you give it one: its
  `connect-src` must include whatever your script talks to (yours to fill
  in; this public repository doesn't name it). Our page itself needs nothing
  new: `script-src 'self'` covers `/crew-share.js` (§7 item 9).
- Answer `/crew-share.js` on the crew website as on the store app, and keep
  it in the website's service worker, so the page finds it offline. Where it
  is missing the page simply has no sharing.

**Open point for the crew app**, still open after its answers of 2026-12-29:

- Whether `remove(id)` reaches a share made on another deployment than the
  one shown, and what `gone` means there. Not promised yet; a later version
  of the script is meant to promise that `gone` means the person has no
  share under that id anywhere. Until the join says so, the page takes
  `gone` as proof only on the deployment the share was made on.

The rest raised in the review of #44 are answered and now part of the join
(§16.2): own properties of a frozen object; `remove(id)` cancels a share on
its way; a share refused later stays in `waiting()` until `remove(id)`;
`crewKey` in every `status()`; the change event only on a real change.

**Open points on marks** (§16.9), for the crew app's side; the page assumes
none of them:

- The final limits by kind, as words the page can show (it shows the app's
  words when one refuses, and has no number of its own on screen). Working
  numbers: about 2,000 marks per person per deployment beside the 100 tracks.
- The shapes §16.9 proposes for what is new: `kinds` and `markTypes` in
  `status()`, `shareMany(items)`, a mark's `type` and a new version's
  `replaces`, a mark's `type` in `list()`, a tree's `condition`, `changes`
  (the last one stands) and `canChange` in `list()`, the change item (kind
  `"change"`, with `waitedMs`), and a name no longer available as
  `by: { left: true }`. Marks whole in a paged list, with the kinds and
  types the page wants named, are agreed (§16.9 item 9, 2026-12-29): to be
  built on your side.
- Whether an item could name the deployment it is meant for (its `crewKey`),
  so that your script refuses one for another deployment. The page asks
  `status()` just before each batch that goes by itself and sends only on
  the deployment the person switched it on for, but a deployment that
  changes between that answer and the batch can't be seen from the page.
- What `remove(id)` answers for a change already stored (the page reads
  anything but `removed` as *may have gone*, and the list says what the tree
  is).
- Whether your own pages show crew marks; if they do, by the same type keys
  (docs/symbols.md), which never change meaning.

### 16.7 Tested

- `test/crew-share-item.test.ts`: the item's shape (exactly six
  properties, nothing typed, 5 decimals, elevation all or none, MultiLineString
  for a paused track), thinning (the walks above, the 5 m cap, the ceiling,
  a line that would stall Douglas-Peucker), everything the crew app refuses
  (times before 2020 and past tomorrow, a phone clock before 2020, a leg that
  rounds to one position, heights at -501, -500, 9,000 and 9,001 m, 10,000 km,
  1 MB before 50,000 positions with heights, ids), and 22 kinds of hostile
  track refused.
- `test/crew-share.test.ts`, against the stand-in through the real wrapper:
  the 10 s limit on every call; refusals of each code with the app's words;
  nonsense, throwing and never-answering scripts; with signal, with no signal
  then sent, waiting then sent by itself, not on a crew, Try again under the
  same id, Stop sharing with and without signal, a changed track; the Crew
  layer drawing crew-mates' tracks only, `get()` one at a time and only while
  the layer is on, bodies that can't be had asked again on each newer list, `list()` never more
  than once a minute over ten minutes of constant asking, a `crewKey` change
  dropping what was drawn, hostile labels and tracks, nothing of anyone else's
  stored; "full" at 100 shared tracks with the way out, and stopping one to
  make room; a new id for every share; and `carmanahMapsRemovePerson` removing
  one person's share notes and setting and leaving another's. The stand-in
  refuses, whole, what the crew app refuses (the table above).
- `test/crew-share-ui.test.ts` (jsdom): when the script is loaded and when it
  never is (website, guest, no `crewShare`, `crewShare` other than `1`; missing,
  failed, unusable, too slow), the sheet's states and wording, the confirm
  sheet, two-tap Stop sharing, the app's words as text, the Crew layer's rows
  and "as of", ‹ Home's count.
- `test/crew-share-states.test.ts`: from the review of PR #44, a test for
  each: a Stop with no answer, a removal let go of, a page closed mid-Stop;
  "Shared" only when confirmed (a share that left the queue unsent, an
  unreadable or cut-off `waiting()`, a list item not yet sent); a refused Try
  again keeping its note; crew tracks asked for again (newer list, signal,
  change event; a list during a `get()`); past the limits said apart; "Shared
  by you" from the person's own notes; a script that makes the page spin
  (stand-in mode `spin`); "Share this version" taking the old one off only
  once confirmed; a missing `crewKey`; the list's wait when the clock goes
  back; reasons that follow the clock; unreadable notes; over 500 parts.
- `test/crew-share-words.test.ts` (jsdom): the words fit the state (Sending,
  when Share was tapped, "as it was then" only when sent, who has it only from
  a fresh list for this deployment, no old result under a new state, the
  delete note), "Shared by you" rows with what Stop did and their names to a
  screen reader, an unreadable empty list, a list from the future, the map's
  "<name>'s track", and this section's wording.
- `test/crew-layer-map.test.ts`: where the layer sits, the tap order, one look
  per person.
- `test/crew-share-kinds.test.ts` (§16.9), against the stand-in: a script that
  says which kinds it takes and one that doesn't (tracks only, nothing of a
  mark reaches it, marks shared before still shown and never proven gone by
  its list); share one mark (exactly the four properties `kind`, `type`,
  `markedAt` and `v`, plain text, photos never); a kind (tracks now and never later; a kind of mark kept shared, a
  new one only once its sheet closes, another kind's never; the rule switched
  off); a recording never; no signal then signal; stop one (stays stopped),
  stop a kind, with no signal; edits (a new version naming the newest handed
  over, never a take-back, a refused change said and not resent);
  deletes (stopped, waiting, not confirmed, a track untouched); the proof
  rules for marks; "full" holding the rule; the Crew layer's switch per kind;
  hostile marks; and `carmanahMapsRemovePerson` taking the kinds with the
  person.
- `test/crew-share-kinds-ui.test.ts` (jsdom): the share screen (only the
  kinds there are, with counts; tracks only; the plain words before a kind is
  kept shared; the rule off; all tracks; stop a kind in two taps), a mark's
  Crew part, a crew mark's sheet (their words as text, read-only), and the
  Crew layer's switches.
- `test/crew-share-kinds-safety.test.ts` (jsdom): a tree's change kept in the
  person's own database through a reopen; their change back to danger a
  danger tree on their phone until a list asked after says otherwise (a saved
  copy never stands for it, nor a list from before a reopen); a refused change
  said until dismissed; a change taken back with one tap; `waitedMs` only when
  the page can stand behind it; a shared danger tree given another type left
  as it is, and a safe tree never sent as a mark; a run that ends when the
  kind is stopped, the deployment changes or a mark is deleted; a switch-off
  that can't be saved; nothing sent by itself to another deployment, a late
  list included; counts per deployment; the maker's sheet saying only what
  the list says; the kept line only while marks go, and a passing hold
  lifting; the last change standing; *no name given*; danger trees drawn
  first; a list longer than the page reads said; the maker's own safe tree
  shown at a glance; the screen's sizes.
- `test/crew-share-kinds-join.test.ts`, `-versions.test.ts`, `-truth.test.ts`
  and `-stops.test.ts` (jsdom): the crew app's answers to §16.9, a mark's
  versions, and every state of a sheet saying only what it proves.
- `test/crew-share-kinds-list.test.ts` (jsdom, §16.9 item 9): a mark whole in
  its entry, never a `get()` for a mark; pages with `next` handed back; the
  kinds and types named, a type switched off not asked for and its switch
  kept; danger trees as a run of their own first, drawn through a cut run; a
  list given the old way; a
  run broken half way or a deployment changed between pages, which prove and
  remove nothing; a change settled only by a whole run across pages; the
  kept copy drawing after a reopen with no signal; hostile entries; 2,000
  marks timed.
- `test/crew-list-review.test.ts`, `test/crew-list-third-review.test.ts`
  and `test/crew-list-fourth-review.test.ts` (jsdom, §16.9 item 9): an ask
  whose first pages fail asked again by itself, with the wait growing after
  three, back to the pace on a change event or ↻; "up to date" only for the
  latest ask's whole danger-tree run from the server and by that run's age,
  the kept copy said with its time; the person's own tree read from the
  newer run; with both danger-tree switches off, their own trees read from
  the rest's run, or from a danger trees' run newer than it; the person's ↻ in
  the longer wait; marks drawn once a slow first `status()` says they're
  taken; nothing said of
  tracks from the danger trees' run alone; a newer type the script names
  asked for with a switch off; the first list on opening beginning with the
  danger trees' run; another origin or another deployment between pages.
- `test/crew-writes-deployment.test.ts` (jsdom, §16.9 item 10): every write
  (a share, a batch of a kind, a danger tree's change) naming the deployment
  shown, and nothing stored or listed carrying it; the stand-in's refusals
  (none named, two in a batch, another deployment, with the event that
  follows); `crew-changed` on a tap (the confirm stays, showing who would get
  it now), on a batch (none kept, nothing more sent, no mark said refused)
  and on a change (said until read), none tried again by itself; and a
  script that doesn't take the field yet, where the tap's own check keeps a
  tap after a change event from reaching the new deployment.
- `test/crew-held-notes.test.ts` (jsdom, §16.9 item 6): a refused version
  in the middle joining the versions on either side; a resend's Stop
  keeping a first share not confirmed from going again by itself; a share
  whose Stop wasn't confirmed staying on its sheet; a Stop for a note on
  another deployment said as such; a new version letting go of its own
  share's notes only (and of a leftover note only when a fresh, whole list
  from the server doesn't carry it), never another deployment's, across a
  reopen, and nothing before the deployment is known;
  deleting a pin that holds a tree beside another share saying the tree
  stays, here and on another deployment, each tree's share counted; and
  an older version's note never taking the crew's tree off, however a
  link broke (notes kept by an older page, an answer arriving after a
  clear, two refused versions in the middle) or the tree's note stands
  (stored, on its way, not confirmed, naming no deployment), a Stop held
  back for it changing nothing and saying why, and deleting a pin asking
  for each of its shares apart; an old danger tree's own row held back by
  a newer tree beside it, here and from another deployment; `gone` before
  the deployment is known keeping the note; a link to a note of another
  deployment, or one naming none, never exempting a tree; a note naming no
  deployment let go only as a version of the same share; a list carrying
  a note as waiting, or not whole, letting nothing go; a Try again noting
  the type it sent; a Try again of a mark sending what its
  first try sent (its Feature and `madeAt`, whatever the pin is now) and
  answered as the same item, re-pointed `replaces` too (item 3); an older
  separate hotspot beside a live danger tree held back even with a list
  showing both stored, and a note such a list (asked after the note last
  changed) doesn't carry let go with nothing asked; a `removed` ending the
  Stop (nothing older asked), and the tree's own Stop never held by
  itself, nor by a tree its own Stop has just taken off; "not there" only
  for a note noted as stored, and never from a cut list; a table of chains
  (a tree below a hotspot's version, older notes) whose calls, outcomes and
  words are the version before's, taken case by case from it, but where
  the version before asked the tree's version below a hotspot's and took
  the tree off (there only the hotspot's is asked, and the tree stays,
  said so), or said stopped after a refused entry was cleared while V1 was
  live (there V1 is asked next); a retyped danger tree never sent as a version naming the
  tree, by `shareChanged` too, nor a version naming a separate share's
  tree (the pin a hotspot or a tree), while everywhere else the version
  named is the one before; a row tapped just after its note was let go
  (replaced, or proven gone by a list) asking nothing, while a row of a
  list never noted here, or shown again by a list asked since, asks as
  before, and so does a list row whose Stop was refused; a share and
  shareChanged never calling each other without end (another deployment
  shown, or older notes on this one); with a
  stand-in that answers `remove(id)` as a Stop of the mark, as item 6
  says (every held version cancelled and the stored one's take-off asked;
  `waiting` with no signal, listed under the first id asked and decided
  when it goes, its entry then leaving `waiting()` with the change event,
  or staying refused until `remove(id)` clears it (`gone`); a danger tree off only through its own live version or a held
  tree version naming it, any other version answered `gone`; a held new
  mark `removed` at once; a repeat while a take-off is held answering
  `waiting` and adding nothing, or `gone` through a version that couldn't
  take the mark off, the held take-off standing; a held tree version
  resting on what it names, so that another phone's newer tree stays;
  sharing again under an id whose take-off is held refused), a refused
  entry cleared at the call and nothing else changed (`gone` when it named
  a stored version, `removed` when it named nothing), a Stop clearing the
  mark's refused entries, a list entry naming the version it actually took the place of
  (item 9), held calls carried out in the order made, and the same id sent
  again as item 3 says; a run in which a moved mark comes twice, the new
  version naming one never stored, never held with both; a row with no
  note answered `gone` saying nothing was taken off, letting go of nothing
  held, and asking the list again, at its pace, so the tree's own row
  shows; a tree moved offline and stopped (one call, `waiting` with no
  signal and every note on its way off until it goes, `removed` with
  signal), also with the deployment not known yet and T1's answer lost,
  and a refused newer version not read yet; a tree's own Stop where every
  id answers `gone` (another phone's newer tree stored, or all already
  off), from its sheet and its row, alone or with a held newer version,
  and a second Stop after a held take-off went: never said taken off, the
  list read again; a hotspot whose newest version was refused, unread,
  stopped from its sheet, its row, its kind and by deleting the pin before
  `status()` and `waiting()` answer (never, or late): the refused entry
  cleared, then V1 asked and taken off, said stopped only then; a second
  Stop while a take-off is held still on its way; a take-off that left
  `waiting()` said as nothing until a list from the server comes (one
  from the phone changes nothing, nor one asked before it left, nor one for
  another deployment; held again, what left before says nothing), then its
  notes let go; a take-off refused when carried out, its words on the sheet
  until a Stop of the mark is answered, cleared with `remove(id)` (its
  share's notes on their way off while that gets no answer), its notes then
  not confirmed off, and Stop again taking it off; the clearing reaching
  the crew app with its answer lost: no `remove(id)` asked again, in that
  session or the next, nor on a read from before it, the notes not
  confirmed off and the mark with the crew (a tree and a hotspot); every
  `remove(id)` checked as made: on a tap, or for an entry the page's own
  read shows refused; the notes saved as not confirmed off before the
  clearing is asked, a page closed after the save and before the ask
  asking nothing (the next one clearing it), a save that fails asking
  nothing, the app closed right after a clearing that reached the crew app,
  and a moved mark's clearing answer lost: the stored version's note never
  let go, its kind's Stop and deleting the pin reaching it; a deletion
  while the clearing hasn't reached it being only the clearing (`gone`,
  not confirmed); after "took nothing off", no note let go on a list with
  rows it couldn't read, cut short or for another deployment; a refused
  share's note kept on a `waiting()` read not whole; no clearing beside
  the person's own Stop on its way, nor of a take-off held again; the
  refusal's words on the row of a note on its way off only; a mark moved
  twice offline and stopped, a list while its take-off is held, then
  refused: the never-stored middle version and the stored one kept; a
  Stop whose answer is lost while a read shows no entry and a list comes:
  the mark never left live with no note here; a Stop tapped while the
  clearing's save is written with a slow store: the clearing asks nothing
  after it (a tree and a hotspot, each); the clearing's save writing every
  note on its way off when an earlier write of one failed; the row's words
  in "Shared by you"; a take-off that left with the mark's own id still on
  a whole list: not confirmed off, Stop again (its row) taking it off
  through that id (a tree and a hotspot), another phone's version under
  another id letting it go, a list cut short or with rows it couldn't read
  letting nothing go, the note reading not confirmed off, and a whole one
  then letting it go; a Stop's own save, the older version reading not
  confirmed off while the Stop's answer is out; a danger tree under a held hotspot version (older
  notes): its own Stop leaving it with the crew and not confirmed off,
  Stop again from its row taking it off, the hotspot's kind, row or
  deletion never taking it off; a share of a type that doesn't
  stay answered only `gone` said not shared any more, never stopped by
  this Stop, on its sheet, its row, the kind's Stop and deleting the pin;
  a take-off on its way (or an earlier Stop with no answer), or a row
  with no note asked again after a Stop with no answer, answered only
  `gone`: this Stop took nothing off, counted as not confirmed by a kind's
  Stop and a deletion, its notes kept and a second kind's Stop taking it
  off; a hotspot whose take-off was refused stopped by the kind's Stop,
  with two pins or one, and by deleting the pin, across a reopen too, its
  notes kept as not confirmed; the refusal's words on its sheet ending
  once the mark is stopped or a list from the server proves its notes
  gone, not on one from the phone, cut short or for another deployment;
  "Stopped sharing" only for a share that ended on `removed`; deleting the
  pin or the tree
  kind's Stop on that road asking nothing; a hotspot version held over a
  tree (older notes), stopped from its sheet with and without signal, and
  by the hotspots kind's Stop: the tree's version never asked, the tree
  and its note staying as they were and said so, never as taken off,
  while the tree's own row still takes it off; a version above the tree
  noted as stored answering `gone`: the tree not asked, said only perhaps
  to be with the crew, and not counted as staying; a version let go as stopped keeping the ones on either
  side one share.
- `test/crew-trees-stay.test.ts` (jsdom, §16.9 items 6 and 10): a danger
  tree given another type here and shared again stays with the crew when
  the pin's newer share is stopped (its remove answering gone, or failing)
  and when the pin is deleted, its own Stop unchanged; the tree's own button
  (its sheet, its row) naming the tree whatever state the other share is
  in; a plain Share of a queued or unconfirmed share never making a second
  id, and of a changed unconfirmed one going as one new share.
- `test/crew-sharing-follow-ups.test.ts` (jsdom, §16.9 items 9 and 10): a
  track shared on another deployment never "the earlier version" here; the
  remembered trees drawn when the danger trees' run ends without a list; a
  tree retyped to a plain mark, never held, not drawn again from an older
  copy; marks whose notes were dropped by a move going once back on their
  deployment; the page's own late check said as `crew-changed`; a plain
  Share never doubling what is shared there; and the stand-in's items kept
  per deployment.
- `test/crew-writes-deployment-review.test.ts` (jsdom, §16.9 item 10): a
  share noted for the deployment its write named; a Try again and "Share
  this version" across a deployment change (through the rendered sheet);
  a kind kept shared and a followed edit going once back on their
  deployment; several tracks stopped at the first `crew-changed`; the
  stand-in's queue; and nothing written with no deployment named.
- `test/crew-list-follow-ups.test.ts` (jsdom, §16.9 item 9): with both
  danger-tree switches off crew-mates' trees not counted or listed, and
  when switched on said as asked for, then drawn once the first ask ends
  (failed too, and with a script naming no types); a tree gone or replaced not
  brought back by an older run; a run no longer asked for not counting
  against a newer one; every run cut, a tree taken off kept and said so; a
  kept copy with no time never over one with a time.
- `test/crew-list-newer-run.test.ts` and `test/crew-list-kept-copy.test.ts`
  (jsdom, §16.9 item 9): a held run not replaced by an older kept copy that
  names no more (the danger trees' run, for the person's own tree and a
  crew-mate's, and the rest's run); a type switched on with no signal drawn
  from the kept copy, every tree by its newest word; a later server run
  taking the held run's place whatever the times say; a run of before a
  deployment change let go; "asking" said only while an ask is going or
  due; a kept copy with no time never newer than a server run; the own tree's time from the run its word
  came from; a run naming no deployment hiding nothing; "up to date" by the
  run's age as drawn and off as a kept copy comes; own trees from a cut run;
  a sheet or a wait ended unwanted in the longer wait.
- `test/crew-list-fixes.test.ts` (jsdom, §16.9 item 9): a run broken by an
  empty page with `next`, a `next` handed back twice, 60 pages, three minutes,
  a `next` it can't read (and one of 1,024 characters read), and pages of a
  deployment `status()` no longer names, each with the number of calls; the
  page giving way between pages; a change of a tree not settled by a run that
  didn't ask for danger trees; no types named with none switched off, a type
  the page doesn't know drawn, an empty `markTypes` only with every type off;
  a broken run asked again by itself, and said with nothing from before; a
  run holding still while a tree is marked danger or an item removed between
  pages; an id twice reading danger; sooner asks at most one a minute; a
  switch's row kept while it is asked for.
- `test/embedded-build.test.ts`: this build asks for no script or stylesheet
  outside its own files except `/capacitor.js` and `/crew-share.js`, and has
  none of the stand-in. `test/notices.test.ts`: the website build has no
  `/crew-share.js` and none of the stand-in. `test/crew-share-build.test.ts`:
  a build that pulls in anything from `dev/` fails.

**Trying it without the crew app.** `npm run dev`, open
`/crew-standin.html`, pick Person A and what the stand-in plays (signal, no
signal, waiting then sent, each refusal, a new `crewKey`, bodies unavailable,
never answering, throwing, nonsense, hostile), then Open the map. Person B
sees Person A's shares in the Crew layer. The stand-in
(`dev/crew-share-standin.ts`) answers at `/crew-share.js` on the dev server
only (`build/crew-share-dev.ts`); the dev server has no ‹ Home, so the count
is seen in this build with a script of yours.

**Not proved here:** your real script; any phone, iOS or Android; a real
Content-Security-Policy; hours-long waits on a real phone.

### 16.8 Not decided yet (Nick's)

- Whether a crew-mate may keep a copy of a shared track in their own map. If
  yes, it is a button on the crew track's sheet that saves the line into the
  person's own layers as "Crew track, <date>", with no one's name.
- Whether crew tracks print in "Send this area as a map". If yes, they are
  drawn without names.

The Crew layer is view-only until then; both are small additions. The same
two questions stand for crew-mates' marks.

On sharing by kind (§16.9):

- **Decided** (Nick, 2026-12-29, to the maps master): "new hotspots go
  automatically, danger trees stay until someone removes them, but they get
  uploaded the same way hotspots do". So a kind of mark the person switches
  on keeps sharing each new one (built: `KEEP_SHARING_NEW_MARKS = true`, one
  rule in `src/lib/crew/kinds.ts`), danger trees the same way, and a shared
  danger tree stays with the crew.
- **Decided** (Nick, 2026-12-29, to the maps master): "Instead of removing
  danger trees, anybody can change it from a danger tree to a safe tree."
  So no crew-mate takes a danger tree off; anybody on the crew can mark it
  safe, and it stays on the crew's map as a safe tree, with who and when.
- **Decided** (Nick, 2026-12-29, relayed by the crew app's master): no typed
  text at first. A shared mark carries its type, place and time; its name
  and notes stay on its maker's phone.
- **Open, built as the first answer:** can a safe tree be changed back to a
  danger tree by anybody? Built: yes, the same way, with who and when (a
  wrong "safe" must be easy to put right).
- **Open, built as the first answer:** can the maker still take their own
  danger tree off the crew's map (marked by mistake, wrong place)? Built:
  yes, the maker only, as for other marks; nobody else takes one off.
- **Open, built as the first answer:** does a safe tree stay on the crew's
  map until the deployment's shared items are cleared? Built: yes, and the
  Crew layer has its own switch for safe trees, so a person can hide them
  and keep danger trees showing.
- **Open:** the words for a tree marked safe. Proposed: *Marked safe by
  <name>, <time>* and *Marked safe on the map isn't a danger tree
  assessment*; never "assessed".
- **Open:** which other mark types should stay like danger trees (hazards
  that outlast a shift: `downed-line`, `power-line`, `washout`, `wasp-nest`,
  `hazmat`, `propane-tank`, `steep-ground`, `aerial-hazard`, `hazard`).
  None of them is built as staying.
- **Decided** (Nick, 2026-12-29, to the maps master): "ask at the import".
  A mark brought in never goes to the crew by itself, whatever kind is kept
  shared: one that didn't come from the person using Mark or the drawing
  tools on this phone (a file opened, dropped, received from another app or
  handed over by the crew app; a link, a QR code or a `?kml=` link; plotted
  photos; a copy of a built-in pin; and some things imported before this
  was built, §16.9 *Brought in*). An import asks once, by kind with counts.
  Built: `src/lib/arrived.ts`, and the one rule in `src/lib/crew/kinds.ts`.
- **Decided** (Nick, 2026-12-29, to the maps master): "the tree stays". A
  shared danger tree stays on the crew's map whatever its maker does, after
  the crew app has removed them too, then without their name (the join's
  `by: { left: true }`, §16.9 item 5). The page says so before one is shared
  and wherever it says what stays.
- **Open:** types that say little without their text: `note`, `question`,
  `photo-point` (its photo stays on the phone), `sample-plot`, and the
  general `hazard`. Shared as they are today; Nick may prefer them left out.
  Plain pins are not shared at all (a dot and nothing else).
- **Open:** who may take off a safety mark whose maker has left the crew
  (for danger trees, answered: nobody takes one off; anybody can mark it
  safe).

### 16.9 Sharing by kind: marks as well as tracks (a proposal)

Nick asked on 2026-12-28 to share "in layers": tracks (all or one),
hotspots, danger trees and the other marks. This is the map page's half,
built against the stand-in. The change to the join below is a proposal to
your side, shaped by your answers of 2026-12-29: nothing of it is fixed until
both masters agree (item 9, marks whole in the list, is agreed), and a script
of version 1 as first agreed keeps working
for tracks. As everywhere in §16, it says only what the script promises the
page.

**What the page does**

- **One "Share with crew" screen**, from Layers → Crew → *Share with crew…*
  and from *Share more with crew…* under the Crew part of a track's or a
  mark's sheet. It lists only the kinds the person has, with counts: Tracks,
  then each mark type they have (in the Mark sheet's order, then any other
  by its name). Each row says how its things stand ("3 shared, 1 waiting for
  signal, 2 not shared"). It says who will see it (your `audience`), what is
  sent, that a mark's name, notes and photos stay on the phone, and that
  with no signal they wait in the crew app. Plain pins, symbols the join
  doesn't name (NWCG ones), pictures that came in a file, drawn lines and
  areas aren't listed, and the screen says so. No share button per kind
  anywhere else.
- **One item is the building block.** Every mark's sheet has the Crew part a
  track's has: Share with crew (who will see it and what is sent, first), how
  it stands, Stop sharing in two taps. Before the first share it says: *the
  crew gets the type, place and time; the name and notes stay on this phone*.
- **Tracks never share by themselves.** *Share N tracks…* shares the finished
  tracks the person has at the tap, one at a time. A track being recorded
  isn't one of the person's saved things and is never shared. Where the
  person is now is never shared.
- **A kind of mark kept shared**: the person's own switch, off to start, on
  one deployment (one rule in one place: `keptShared` and
  `KEEP_SHARING_NEW_MARKS` in `src/lib/crew/kinds.ts`). *Keep Hotspot marks shared…* first says, every time: it
  shares the ones on the map now and each new one made here, on this
  deployment, until switched off, and that it ends by itself when the
  deployment changes; that marks brought in aren't part of it (*Brought in*,
  below); what is sent, and that the name, notes
  and photos aren't; what a change and a delete do; that a mark made where
  you stand shows the crew where you were then; that with no signal they
  wait. While it is on and marks go, Layers → Crew says *Sharing new Hotspot
  marks as you make them, on this deployment.*; while none goes (the crew
  app can't share, a refusal holds it, the phone can't read its notes) it
  says *…kept shared on this deployment, but none goes now:* and why. A hold
  for something passing (`unavailable`) lifts by itself once `status()` says
  the app can share; the share screen offers *Try again* for the rest.
  Before each batch that goes by itself the page asks `status()` and sends
  only if it can share and names the deployment the kind was switched on
  for; a list for another deployment than the one `status()` named (a saved
  copy, a late answer) is never shown for it. A switch-off the phone can't
  save is said, and holds while the page is open. A new mark goes once the person has
  finished with it, never while its Mark sheet or its own sheet is open (so
  Mark's Undo or a type changed in the sheet never sends a wrong one), in
  the order made. When `crewKey` changes the switch reads as ended; a mark
  made then stays on the phone unshared, and nothing says it went. A mark
  stopped on its own sheet stays stopped while the kind stays kept.
- **Brought in** (decided: "ask at the import", §16.8). A mark that didn't
  come from the person using Mark or the drawing tools on this phone (a
  file, a link or QR code, plotted photos, a copy of a built-in pin) never
  goes by itself: not at the import, nor after a restart, an edit, a move,
  or its kind switched off and on. This is a rule for marks: a track from a
  file is a track like any other (never shared by itself, shared by the
  Tracks row's *Share N tracks…*), and lines and areas aren't shared at all.
  An import asks once, only for kinds your
  script takes and only when `status()` says the person can share on the
  deployment shown, by kind with counts: who will see them, what goes (type,
  place, time), that danger trees stay with the crew once there, and one
  line that a file a crew-mate made may already be on the crew's map (the
  page doesn't match them up). The files of one pick are asked about
  together; an ask that comes while another is open waits its turn, and an
  open ask never changes. Two answers: *Share N*, sent as a batch is
  (above), after which they are ordinary shared marks; or *Not now*, as is
  closing it any other way. Nothing is asked where the person can't share
  at all (the website, a guest, a script that takes tracks only, not on a
  crew). Plotted photos and a built-in pin's copy aren't asked about
  (photos are plain pins; a copy opens in its sheet to be changed). After
  *Not now*, and for those, each can still be shared from its own sheet,
  and the share screen counts them apart (*2 imported, not shared*: shared
  nowhere) with *Share the 2 brought in…*, which also takes those still
  shared on another deployment and says so. An ask that waited its turn is
  counted again when it comes to the front (marks shared or deleted
  meanwhile go; with none left it isn't shown). When the crew app doesn't
  answer as an import finishes, the page says the marks weren't asked about
  and how to share them.
  - **The person's own Share** (any confirm: a mark's, a kind's, a
    track's, the import's ask, *Share the 2 brought in…*) goes only to the
    deployment the confirm showed, and a confirm whose `status()` names no
    deployment offers no Share. At the tap the page takes a `status()`
    answer: one from the last 5 s, unless the page has been told of a change
    since it was asked (your change event, or a `status()` or `list()`
    answer naming another deployment), and then the next one asked after
    it, at the pace. If it
    names another deployment or can't share, nothing is sent and the confirm
    shows it as it is now. Just before each batch (or each one item) goes,
    after its notes are kept, the deployment the page knows is compared with
    the one shown: a mismatch sends nothing and keeps no note. Before each
    later batch of marks the page asks `status()` again and stops, saying
    why, if it names another deployment, can't share or doesn't answer;
    tracks, which go one at a time, are each compared that way just before
    they go, with no `status()` of their own. A hold on what goes by itself (above) doesn't
    stop it; a refusal for the rest in its own run does. Whatever stops a
    run part way, the page says how many weren't tried and why; when nothing
    is sent for a reason, it says the reason. A move the page hasn't been
    told of yet can't be seen from the page (§16.6, whether an item could
    name its deployment).
  - **Things imported before this was built** get the mark once, on the
    first load of the build that has it, and keep it: a mark still in a
    layer an import made (a file or link of KML, KMZ, GPX, GeoJSON, CSV or a
    shapefile, or a pre-layers overlay) and made no later than that import.
    Not covered: plotted photos and copies of built-in pins from before,
    imports already moved out of their layer, and pins whose file gave a
    time later than the import. No build that shares had shipped before, so
    none of those could have gone by itself; a mark made since is never
    taken for one brought in.
- **All of a kind, in batches.** Marks go through `shareMany` up to 100 at a
  time, one batch after another. Each item has its own outcome; when a
  limit refuses some, the page says how many went and why the rest didn't,
  in your words, and each refused mark says it on its sheet. A refusal that
  holds for the rest (`full`, `not-on-a-crew`, `not-allowed`, `unavailable`)
  stops what is left and nothing more is sent by itself until something
  changes. No limit's number is written on screen but in your words.
  Before each batch, and again just before it goes, the run checks it hasn't
  ended (the kind stopped, sharing held) and that each mark is still on the
  phone and not shared on this deployment; *Stop sharing these* during a run
  waits for the batch on its way and stops what it took.
- **Another deployment.** The share screen counts only what is shared on the
  deployment shown; what is shared on another one is said as that (*3 shared
  on another deployment, not this one*) and can be shared here by the
  person's choice. A mark's sheet says so too, with *Share with this crew*
  and no Stop (which couldn't reach it from here). An edit of something
  shared on another deployment sends nothing by itself.
- **A shared mark that changes** (moved, or another type) is never changed
  in place: once its sheet closes, the page shares it as it is now under a
  new id naming the newest version it handed over, sent or not (`replaces`,
  item 3); your side swaps out whichever version is live as it stores the
  new one. The page never takes a version back as part of an edit. Once the
  new one is stored, the page lets go of every earlier version's note. On
  `nothing-to-replace` it says the mark isn't shared any more and offers
  *Share it as it is now*. A new name or note changes nothing the crew has,
  so nothing is sent.
- **Stop on a mark's sheet**, and deleting a mark that doesn't stay, is one
  `remove(id)` on its newest version (item 6): taken off is said only on
  `removed` (item 6 says what `gone` brings), *Stopping* on `waiting`, and each
  note keeps that the person asked to stop it, so nothing of it goes again
  by itself, across a reopen too.
- **A shared mark that is deleted** stops being shared, said only as far as
  it is known (*Deleted, and stopped sharing it* only on `removed`, or
  `gone` on the deployment it was shared on). **A danger tree is the
  exception**: deleting it here, switching its kind off, or leaving the crew
  leaves it with the crew, and the page says so each time. The maker can
  take it off from its sheet (*Take it off for the crew*, two taps); nobody
  else takes one off.
- **Receiving.** Layers → Crew has a switch per kind of crew-mates' mark
  there is (*Crew: Hotspot · 2 shared, shown on your map*), beside Crew
  tracks; switching one off hides it *on your map only*. A crew mark is the
  same symbol an own mark of that type has, in a ring of its person's colour
  (their tracks' colour), with their name under it from zoom 11, drawn just
  under the person's own pins; a tap opens it with the built-in pins' rank.
  Its sheet: *<who>'s Hotspot*, where, when it was marked and shared, and
  that only its type, place and time are shared. A danger tree's sheet says
  it is not a danger tree assessment. Marks come whole in the list (item 9),
  of the types switched on, with no `get()` for a mark; 500 are drawn: danger trees not marked
  safe first (never pushed out by newer marks), then the newest. Nothing of
  anyone else's is stored.
- **Marking a danger tree safe** (Nick, 2026-12-29: "anybody can change it
  from a danger tree to a safe tree"): a crew danger tree's sheet offers
  *Mark it safe for the crew…* only where your list says this person may
  (`canChange`), and the maker's own sheet the same. Asked once (*Every
  crew-mate's map will show it as a safe tree, marked safe by you, with the
  time. Marked safe on the map isn't a danger tree assessment.*), then said
  only as far as it is known: no phone shows it safe before the crew's list
  says so, this one neither. With no signal: *Waiting for signal. Until it
  goes, it is a danger tree to everyone, here too.*, and *Don't send this
  change* takes it back with one tap (taken back only when `remove(id)`
  answers `removed`). No answer: not confirmed (*it may or may not have
  gone*), with Try again (the same change id) and *Don't send this change*.
  Stored: said, and nothing more to tap until a list asked after it says
  what the tree is. Refused: said in your words until the person dismisses
  it. Once the list says safe,
  it is drawn as a **safe tree** (`safe-tree`: a white circle with a
  standing, leafy tree and a check mark, unlike the danger tree's yellow
  diamond and bare tree, in shape, colour and picture) with *Marked safe by
  <name>, <time>* on every phone; a change with no name, or one whose name is
  no longer available, as *a crew-mate (no name given)*.
  *Mark it a danger tree again…* works the same way back; that one shows as
  danger on this phone at once (the safe way to be wrong) and stays danger
  here, through a reopen too, until a list from the server asked after it
  was stored says what the tree is; a saved copy of the list never does. The
  Crew layer has a switch for safe trees of their own. The tree's item
  (place, type, time made) never changes. On the maker's own map, a danger
  tree of theirs the list says is safe shows a small safe tree beside their
  pin; their pin itself is left as they made it.
- **A shared danger tree given another type on the maker's phone** is left
  as it is for the crew: nothing is sent and nothing taken off by itself,
  and its sheet says the two real choices (mark it safe for the crew, or
  take it off for the crew). A safe tree is never sent as a mark: the crew
  sees one only through a recorded change, with who and when. **A shared
  danger tree moved** goes as a new danger tree at the new place (a new item
  starts as danger, the safe way, whatever the old one had been marked) and
  the old one comes off once the new one is sent.
- **How long a change waited** (`waitedMs`): the time before the page hands
  the change to your script, and only when the page can stand behind it: on
  the page it was made on, the page's own steady count (`performance.now()`,
  which no clock change moves but which can stop while a phone sleeps),
  sent only when the phone's clock from the tap agrees with it within a flat
  2 s (the larger of the two is sent), never negative and at most a week; otherwise `null`, a reopen
  included, and then danger stands. The time in your script's own queue is
  your script's to add. The change note (id, tree, state, the tap's clock
  time and steady count, the page it was made on, the deployment) is kept in
  the person's own database: while on its way, once stored until a list
  asked after says what the tree is, and once refused until read.
- **A maker with no name** (none given, or `by: { left: true }`: the name is
  no longer available at all): the mark is shown as shared by *a crew-mate
  (no name given)*, never an empty space, and never as *no longer on the
  crew* (someone who has only come off the crew keeps their name).
- **A stored change that doesn't stand** (`sent` means stored): once a list
  asked after it says the tree is otherwise, the sheet says so plainly
  (*Your "safe" was stored, but it doesn't stand…*), with *Dismiss*; a change
  answered `gone` is said in the page's own words, one answered `full` in
  yours.
- **Mark types this crew app doesn't take** (`markTypes`): not offered, not
  counted, never sent; the share screen says *2 Structure marks: not
  shareable with this crew app yet*, and with no list at all *…hasn't said
  which kinds, so none is shared from here yet*.
- **Proof** is §16.4's, for marks as for tracks. A list from a script that
  doesn't take marks carries none, so it says nothing of a mark.
- **What the page keeps**, per person (owner-data.md): a share note per mark
  as per track (`crew-share/<id>`, with `kind: "mark"`, its type, and a
  refusal while one is being cleared), in `kv` `crew-kinds` the kinds kept
  shared (with their deployment's `crewKey`, since when, and the marks
  stopped one by one), and in `kv` `crew-change/<id>` each change of a tree's
  condition the person made, until a list asked after it says what the tree
  is, or they have read a refusal. All go with `carmanahMapsRemovePerson`
  (tested).

**The join, proposed: additive**

1. **Kinds** come from a fixed list the join names: `"track"` and `"mark"`.
   `status()` says which this script takes: `kinds: ["track", "mark"]`. An
   answer without it is a script of version 1 as first agreed: tracks only.
   A new kind is a new entry in the join, never free text. A script that
   takes marks also says which types: `markTypes: ["hotspot", …]`, keys of
   item 2's list. **The type list binds both sides**: your side holds the
   same table and refuses any key not on it. The page offers, counts and
   sends only the types listed; one not listed is said on the share screen
   as not shareable with this crew app yet, never sent and never counted as
   waiting. A script that takes marks and lists no types: the page shares
   none and says so, since anything else could be refused in bulk.
2. **A mark** is one kind, `"mark"`, whose `type` is one of a fixed list: the
   app's field symbols by key (docs/symbols.md). A key is forever; a new key
   is a change to the join, shareable only once the script lists it in
   `markTypes`.

   | Group | Types |
   |---|---|
   | Fire | `hotspot`, `spot-fire`, `fire-origin`, `smoke`, `ash-pit` |
   | Hazards | `hazard`, `wasp-nest`, `danger-tree`, `power-line`, `downed-line`, `propane-tank`, `hazmat`, `steep-ground`, `washout`, `bear`, `aerial-hazard` |
   | Access | `bridge`, `culvert`, `gate`, `locked-gate`, `road-closed`, `checkpoint`, `turnaround`, `no-turnaround`, `parking`, `stream-crossing`, `boat-launch` |
   | Water | `water`, `pump`, `water-tank`, `hydrant`, `sprinkler`, `hose-lay`, `dip-site` |
   | Operations | `camp`, `staging`, `drop-point`, `helispot`, `safety-zone`, `lookout`, `command-post`, `fuel-cache`, `equipment-cache`, `heavy-equipment`, `water-tender`, `crew` |
   | Communications and weather | `radio-tower`, `cell-signal`, `no-signal`, `weather-station`, `weather-unit`, `rain-gauge` |
   | Medical | `medical`, `hospital`, `medevac` |
   | Values at risk | `structure`, `cabin`, `beehive`, `livestock`, `power-site`, `cultural-site`, `log-deck` |
   | Other | `photo-point`, `note`, `sample-plot`, `question` |

   Never a mark type: `safe-tree`. A safe tree reaches the crew only as a
   recorded change of a shared danger tree (item 7), with who and when.

3. **The item** of kind `"mark"`, through `share(item)` or `shareMany`:

   ```json
   {
     "id": "<UUID the page made, once>",
     "kind": "mark",
     "madeAt": "2026-08-02T18:00:00.000Z",
     "replaces": "<the id of the version it replaces, only for a moved or retyped mark>",
     "geojson": {
       "type": "Feature",
       "geometry": { "type": "Point", "coordinates": [-120.61, 50.41] },
       "properties": { "kind": "mark", "type": "hotspot", "markedAt": "2026-08-02T17:58:00.000Z", "v": 1 }
     }
   }
   ```

   One Feature, a Point `[lon, lat]` with at most 5 decimals (the page sends
   no height). Properties exactly these four: no name, no note, not even an
   empty one; nothing anyone typed; no photo, attribute, colour, layer or
   icon link. `markedAt` is when the mark was made on the phone, `madeAt`
   when it was shared; both ISO UTC with milliseconds and `Z`, from 2020 to a
   day ahead. Each item is built from these named fields alone, never passed
   through as a file brought it in.

   **A moved or retyped mark, in one step:** its new version carries
   `replaces`, an id only, beside `madeAt` and outside the Feature's four
   properties. The page names the newest version of that mark it handed to
   the script, sent or not (it never needs to know which), and never calls
   `remove()` as part of an edit. What the script promises the page:
   - **Once the newest version is stored, the crew has exactly that one;
     until then, the last stored one. Never two, never none.**
   - `replaces` may name any earlier version of the mark: the swap takes out
     whichever version is live (naming v1 after v2 went in still swaps v2
     out).
   - Versions go in the order handed over, each id once; one sent with no
     answer is sent again under the same id before anything after it. A
     queued version that hasn't started going may be skipped: the new one
     takes its place and what it named. When a queued version is refused or
     cancelled, the one after it takes over what it named.
   - A swap is one in, one out: it never counts against a limit, so an edit
     of a shared mark is never refused as `full`.
   - **`nothing-to-replace`**: what `replaces` names, and every version
     after it, is no longer shared (stopped, cleared, or on another
     deployment) or was never this person's. Nothing is stored. It can come
     at once or after queuing, in `waiting()` with `refused`. The page says
     so in its own words and offers *Share it as it is now*: a plain share,
     with no `replaces`.
   - The same id sent again answers the same as the first time, `replaces`
     and all; it may instead name an earlier version of the same mark (the
     one a refused version named), and is still the same item. Everything
     else is as the first time: a different Feature or `madeAt` under an id
     already used is refused as not valid, and nothing held changes. The
     answer is what `share()` answers for that id at that moment (`waiting`,
     `sent`, or the refusal the item already has), never a second item and
     never a refusal for the changed `replaces` alone: if the first try was
     stored, `sent`, and the new `replaces` changes nothing; if the script
     never got it, it is an ordinary edit, answered `nothing-to-replace` if
     what it names is no longer shared by then. The page's Try again sends
     the first try's Feature and `madeAt` again, whatever the pin is now (a
     change made meanwhile follows as a new version once that one is
     settled), and names in `replaces` what its note names now.

   A shared danger tree given another type is not sent at all (the page
   behaviour above), and no new version names a danger tree it isn't a
   version of: neither a tree from a version that isn't one, nor the tree
   of a separate share beside the one changed. When the pin is a danger
   tree and no note of the changed share is here (it is on another
   deployment, or its note went), its new version names the pin's newest
   tree here, as before. Nothing carries over to a new place: a tree moved
   starts as a danger tree, and a change of a tree never follows to its new
   version (item 7).
4. **`shareMany(items)`**: up to 100 items in one call, each with its own id.
   It answers one outcome per item: `{ id, state: "waiting" | "sent" }` as
   `share()` does, or `{ id, refused: { code, message } }`. A limit takes
   what fits and refuses the rest item by item, never all or nothing. The
   page sends batches one after another, never side by side; a script
   without it gets marks one at a time through `share()`.
5. **`list()`**: a mark's entry also carries `type` (the same value). A
   maker whose name is no longer available at all comes
   as `by: { left: true }`, with no name or key; someone who has only come
   off the crew keeps their name on what they shared and changed. The page
   says neither that flag nor a missing name as *no longer on the crew*:
   only that no name is given. A mark entry with no usable `by` (no `by`, or
   no `key` in it) is still shown, as *a crew-mate (no name given)*, never as
   this person's own: a danger tree never goes missing for a name or key. A
   track entry without a key is left out, as first agreed.
6. **Types that stay** with the crew, whatever their maker does, are named
   here one by one: `danger-tree`. Only its maker takes one off
   (`remove(id)`, as for every item).

   **`remove(id)` on any version of a mark** takes off whichever version is
   live and cancels the held ones, but a danger tree only as said below: it
   is a Stop of the mark, whichever of its versions the id names (an entry
   the script refused is no version: see after this paragraph). `removed`
   has one meaning, with no exception: every version of that mark is off,
   none held on that phone and none stored; the script never answers
   `removed` while a stored version of the mark may still be live. A Stop
   cancels at the call every version of the mark held on that phone (never
   to be sent) and the mark's refused entries on that phone, and asks the
   take-off of the stored one (the one the held versions rest on; the id's
   own, if it is stored; for an older version, whichever is live). With
   signal the answer is that take-off's; with none the take-off is held and
   the answer is `waiting`, decided when it is carried out, as things stand
   then: whichever version of the mark is live then comes off (`removed`);
   one already off answers `gone`. Once the Stop is decided, `waiting()`
   holds nothing of the mark. A held version that names nothing (a new mark
   never sent) is cancelled: `removed` at once. A version on its way when
   the Stop is asked is followed: the take-off is of it if it was stored,
   of what it names if not. A held take-off is listed in `waiting()` once,
   under the first id asked, for as long as it is held, never under the
   stored version's. When it is carried out and answered `removed` or
   `gone`, its entry leaves `waiting()` and the change event fires; the
   entry and the event are as agreed (`{ id, kind, action, since, refused?
   }`, and nothing), with no field for the answer. On `removed` the mark
   leaves the script's kept copy in the same step, so a list answered from
   the phone right after doesn't show it; on `gone` the kept copy is
   unchanged. Refused when it is carried out, it stays in `waiting()` as a
   remove entry with `refused: { code, message }`, under the first id
   asked, until `remove(id)`, which only clears it, asks nothing and
   answers `gone`; anything passing (no signal, no answer) is no refusal,
   and the take-off stays held. Held calls from one phone are carried out
   in the order they were made.
   While a take-off of the mark is held, a Stop asked again, through the id
   it was asked under or through the live version, answers `waiting` and
   adds nothing: there is one held take-off of the mark, listed once in
   `waiting()`, its outcome told once, under the first id asked. Asked again
   through a version that could not itself take the mark off (an older
   version, or a version of another type than a live danger tree), it
   answers `gone`, and the held take-off stands. **A danger tree with the
   crew comes off only by a Stop asked through a danger-tree version of
   that mark that is the live one, or a held one newer than it naming it
   (directly, or through other held versions), by its maker**: a tree moved
   offline and stopped comes off. A held tree version rests on the version
   it names, not on whatever is live when it is held: if another version of
   the tree has been stored since (from another phone), a Stop through the
   held one takes nothing off. A Stop asked through any other version of
   the mark (an older one, or one of a type that doesn't stay) cancels that
   version if it is held, takes nothing stored off, and answers `gone`: at
   once when the script can tell, otherwise `waiting` first and `gone` when
   it is carried out; never `removed`. With a version of a type that doesn't
   stay stored and a danger-tree version held naming it, the held tree is
   cancelled and the take-off of the stored one is asked, as for any mark.
   So a held remove's final answer can differ from the one expected when
   Stop was tapped (`gone` where `removed` was expected). The three answers
   mean the same everywhere: `removed`, every version of the mark is off;
   `waiting`, a take-off is held; `gone`, this call took nothing off and
   holds nothing.
   **`remove(id)` acts by what the id is at that moment: an entry the script
   refused is cleared by it and by nothing else changed**: `removed` if it named nothing (a new mark refused, or one
   naming only versions refused too), `gone` if it named a stored version,
   which stays as it was. Nothing stored is taken off, no held version is
   cancelled and no take-off is asked; the same for a danger tree and for a
   type that doesn't stay. The page asks `remove(id)` only on a tap that
   asks a Stop, or to clear an entry that its own current `waiting()` read
   shows as refused under that id, a read asked after any clearing of it
   the page asked before; never from a note it saved. A whole read that no
   longer holds the entry means it was cleared, and nothing is asked. A
   refused entry never cleared does no harm: it isn't sent again, holds
   nothing back and never counts in `appWaiting`.
   **What the page does with a Stop.** It asks first the newest version of
   the share its button showed. Only on `removed` does it say the mark is
   taken off for the crew. On `waiting` it says the take-off is still to
   go, and every note of the share stays on its way off (a remove held
   under one version's id stands for its whole share). On `gone` it asks
   the next older version, as the one that may be with the crew: a newest
   version the script refused, not yet read as such, answers `gone` when it
   named a stored version, and that version is asked next. For a type that
   doesn't stay, a share whose every version asked answered `gone` was off
   already: the page says it isn't shared any more, never that this Stop
   took it off (on its sheet, its row, a kind's Stop and deleting the pin;
   it shows in no "Stopped sharing" row), and asks the crew's list again.
   A share whose take-off was on its way before the Stop (refused when
   carried out, or carried out, and not yet read as such), or whose
   earlier Stop got no answer, that gets only `gone` (a danger tree's too):
   the page says this Stop took nothing off, keeps the share's notes as not
   confirmed off (with Stop again), and asks the list again; a whole list
   from the server for its deployment without them then lets them go,
   `gone` having said nothing of it is held; so too a row with no note
   asked again after a first Stop that got no answer (its note, made only
   for the call, goes). A share's
   versions are named under "Stopped sharing" only when its Stop ended on
   `removed`. For a danger tree's share, `gone` from every
   version is never said taken off: the page says nothing was taken off
   from here and this phone's share of the tree is gone, lets its notes go,
   and asks the crew's list again, so that the tree's row shows what the
   crew has. A Stop of a version of another type never asks a danger
   tree's version below it (next paragraph). When a row the page holds no
   note for (a row that is no longer the live version) is answered `gone`,
   the page says nothing was taken off, lets go of nothing it holds, and
   asks the list again, so that the live version's own row shows. `gone` is
   proof only for the deployment shown, as in §16.4; before the crew app
   has said which deployment is shown it proves nothing: the note stays,
   and the next older version is asked. When a take-off it was waiting on
   leaves `waiting()`, the page says nothing new until a list from the
   server, asked after that, comes; then it lets go of its notes of that
   mark that were on their way off, saying nothing, except a version that
   list still carries, which reads as not confirmed off (Stop again asks it
   through that id), and shows what the list holds (nothing, or a newer
   version's own row). On a list from the server that isn't whole (cut
   short, or with rows it couldn't read) nothing is let go: those notes
   read as not confirmed off. A list answered from the phone changes
   nothing. It never says taken off for a Stop that went
   later: the crew's list is the only word on what the crew has. A
   take-off refused when it was carried out: the page says the crew app's
   words on the pin's sheet and row, as its own `waiting()` read gives them
   (nothing of the refusal is saved on the note), and clears the entry with
   `remove(id)`. As soon as its read shows the refusal, the page saves the
   share's notes on their way off as not confirmed off (with Stop again),
   and it asks the clearing only once that is written; while the entry is
   shown refused, none of those notes is let go as proven gone, nor while a
   take-off of the share is held. A Stop keeps the share's notes on their
   way off as not confirmed off before its own call; a clearing whose save
   is written while a Stop is asked asks nothing after it. So, cleared or
   not, answered or not, the app closed at any moment, Stop again asks the
   version with the crew, and for a type that doesn't stay so do its
   kind's Stop and deleting the pin, across a reopen too.
   The words end once a Stop of the mark is answered, or a list from the
   server proves its notes gone; they aren't kept across a reopen.

   **Stopping or deleting a pin never takes off a danger tree the crew has
   unless the person asked for the tree itself.** This holds for every note
   the page makes today, and for notes of an older shape (a danger tree
   retyped and sent as a new version of the same mark, which the page no
   longer sends, and a test pins that): a Stop of a version of another type
   (its sheet, its row, deleting the pin, a kind's Stop; on the deployment
   shown or another) never asks a danger tree's version below it in its
   share, whatever the versions above it answered (`gone`, or nothing). The
   tree's note is left as it is (never marked as being stopped), and the
   page says the tree is still with the crew, as its note says, or that it
   may be (when it isn't noted as stored, or a version above it noted as
   stored took its place: then it isn't counted as staying either). A Stop
   whose button showed the tree's own note is that tree's own Stop: it asks
   the share's versions down to the tree's. When a danger tree has
   been given another type here and then shared again (as a new share: the
   crew's tree stays), the pin has two shares. Two notes of a pin are one
   share when one replaces the other, directly or through others (a mark
   moved, or given another type, follows as a new version naming the one
   before); otherwise they are separate shares. When a version's note goes,
   a note that named it names what it named, so the versions left stay one
   share. A Stop acts on the share
   its button showed (its sheet, or its row in "Shared by you"): all its
   versions, as for any mark (coming off together, the next older asked on
   `gone`, but never a tree's version below a Stop of another type's, as
   above, none of it going again by itself), never a separate share of the
   same pin; a sheet's Stop whose share isn't among the pin's notes here
   any more does nothing and says so (one on another deployment, that it
   can only be stopped there), while a row in "Shared by you" for a note on
   another deployment, like deleting the pin there, asks `remove(id)` for
   it by id, unless a newer danger tree holds it back (next). A row tapped
   just after the page let its note go (replaced, stopped, or proven gone),
   before any list asked since shows it again, asks nothing and says it
   isn't shared here any more. However the
   page's notes link versions, no Stop, row or deletion asks `remove(id)`
   for a mark's note (a danger tree's too) older than a danger tree of the
   same pin outside that note's own share (a link counts only between notes
   naming the same deployment, or both none), that the page holds a note of,
   stored or not yet (on its way, or not confirmed) and not already on its
   way off, on the same deployment or one it can't tell apart (on the crew
   app's side it may be a version of that tree's mark): that Stop does nothing and
   says why, and that the newer tree's own Stop comes first; only a tree's
   own Stop takes that tree off. When a fresh, whole list from the server
   for the note's deployment, asked after the note last changed, doesn't
   carry it at all, the crew has nothing under its id: its Stop asks
   nothing, and the note goes. The page lets go of such a note too once
   such a list doesn't carry it, as a new version is stored; a note naming
   no deployment, only as a version of the same share as the stored version
   that replaced it, by that version's deployment.
   The one other `remove(id)` the page asks for a mark's version is to
   clear an entry `waiting()` showed refused (asked again after a reopen if
   no answer came): by the terms above it only clears that entry, which is
   no version of the mark.
   Deleting the pin: when its newest share is a
   danger tree, everything of it stays with the crew, as for any danger
   tree; otherwise each share whose newest version isn't a type that stays
   is stopped, and a danger tree's share beside it stays, with its note,
   and the page says so. A row reads as its share: the tree's reads "Take off
   for crew" whatever the pin's type is now. "The earlier version" is said
   only of a note in the same share. A pin that is a danger tree is
   as before: its own "Take it off for the crew" takes the tree off, and
   deleting it leaves the tree with the crew.
7. **A tree's condition.** A danger tree's item never changes. Its condition
   is a list of changes that is only ever added to. Its list entry carries:
   - `condition`: `"danger"` or `"safe"` (a fixed list), the state the crew
     sees; an entry without it is a danger tree;
   - `changes`: `[{ state, by: { label } | { left: true } | {}, madeAt, storedAt }]`,
     no typed text, **in the order your script decides: the last one stands**,
     and `condition` always equals the last change. An entry with no changes
     is a danger tree; a safe tree never arrives without the change that made
     it safe. The page never sorts them, and reads a tree as safe only when
     `condition` is `"safe"` and the last change says `"safe"` too, with that
     change's who and when; anything else reads as danger. Every allowed
     change is stored, one that repeats the standing state too (two people
     marking the same tree safe both show). A tree takes a bounded number of
     changes, then answers `full` (the page reads up to 500 changes of a tree;
     a longer list reads as danger, since its last change isn't read). A
     change with no name (`by: {}`, or
     `by: { left: true }` for a name no longer available) is said as *a
     crew-mate (no name given)*;
   - `canChange`: this person may change it (anyone on that deployment's crew
     for as long as they may share, as the crew app decides per item).

   A change is an item of its own kind, through `share(item)` or
   `shareMany`, with an id the page makes once:

   ```json
   { "id": "<UUID, once>", "kind": "change", "item": "<the tree's id>", "state": "safe", "waitedMs": 1200 }
   ```

   `waitedMs` covers only the time before the page handed the change to the
   script: how long it waited on the phone before the page's `share()` or
   `shareMany()` call. The page sends a number only when it can stand behind
   it (on the page the change was made on, with the page's own steady count
   and the phone's clock agreeing, never negative, at most a week) and `null`
   otherwise, a reopen included. **The script adds the time the change spends
   in its own queue** and sends the total. A `null` from the page, a clock
   that went back while it was queued, or a total over 30 days all go as
   *not known*. In the list, of two changes the later-made stands; a change
   to danger of unknown age counts as made when it arrives, so it stands; a
   change to safe of unknown age stands only when no change back to danger
   is among the tree's changes, and otherwise comes behind that change and
   doesn't stand.

   The same id again changes nothing and answers the same. It answers
   `waiting` while it is queued (shown in `waiting()` as a queued share, kind
   `"change"`; `remove(id)` cancels one not yet sent), `sent` once the server
   has stored it, or a refusal: `not-allowed`, `gone` (the tree was taken
   off, or isn't on this deployment: the page says so in its own words) or
   `full` (the tree has taken all the changes it can: the page shows your
   words). **A change does not follow a mark's versions:** a change naming a
   tree that has since been moved or replaced answers `gone` and is not
   applied to the new one; the page says so (*That tree was moved, replaced
   or taken off, so the change wasn't applied. A tree moved is a danger tree
   at its new place until someone marks it.*). **`sent` means stored, never "this is the tree's state now"**: a
   stored change may not stand. The page reads the state only from the list:
   once a list asked after the change was stored says otherwise, it says so
   plainly (*Your "safe" was stored, but it doesn't stand: the crew's list has
   this tree as a danger tree*), never that it is still waiting, until the
   person dismisses it.
8. **Limits** are by kind, the crew app's to set (working numbers: about
   2,000 marks per person per deployment beside the 100 tracks); a refusal
   carries the words the page shows. The page never asks `get(id)` for a
   mark: a mark comes whole in the list (item 9).
9. **Marks come whole in the list, so the page needs few calls.** What the
   script promises the page, as agreed with the crew app's side
   (2026-12-29):
   - **A mark's entry carries all of it**: `type`, `by`, `sharedAt`, and for
     a danger tree `condition`, `changes` and `canChange`, as above, plus
     `geojson`: the mark's Feature exactly as it was shared (its Point, and
     `kind`, `type`, `markedAt`, `v`), the same as `get(id)` would have
     answered. The page reads it with the same checks and draws it; it never
     calls `get()` for a mark. `get(id)` stays for tracks. A list whose
     crew-mates' mark entries carry no `geojson` is one given the old way
     (below).
   - **What is asked**: `list({ kinds, markTypes })`, `kinds` the kinds the
     page wants (those `status()` says the script takes), `markTypes` the
     mark types it wants. The person's own items come whatever is named.
     **`markTypes` left out** means every type the server holds, also ones
     newer than the page; the page leaves it out while none of its Crew
     layer's type switches is off. **Named**, those types only: once some
     switch is off, the page names every type the script's `markTypes` names
     (this page's or newer), its own table's, and any type it has seen in
     the list on this deployment, less those switched off: a danger tree
     for either its danger or its safe switch, a type newer than the page
     for the plain pin's switch (with that switch on and the script naming
     none of its types, none is named, so newer ones still come). **An empty `markTypes`** means none of
     crew-mates' marks (the person's own still come); the page sends it only
     when every type is switched off. A crew-mate's mark of a type the page
     doesn't know is drawn as a plain pin that says the app needs updating
     to show what it is.
   - **Pages**: an answer with more carries `next`, a text of at most 256
     characters of letters, digits, `-` and `_` (the page reads one of up to
     1,024); the page asks `list({ next })` for the
     following page, one page at a time (the page
     reads at most 1,000 entries of one page; past that the run isn't
     whole), until an answer has no `next` (or `next: null`). `next` only
     goes forward: never the same `next` twice in a run, and never an empty
     page that carries `next`.
   - **One run, one origin**: every page of a run carries the same
     `crewKey` and the same `fromServer`, all from the server or all from
     the phone's kept copy, never mixed. If signal drops during a run, the
     script fails that call with `unavailable`; a new run may then come whole
     from the kept copy, with its older `asOf`.
   - **A run holds still**: it goes in the order things were stored, oldest
     first, and that order never changes (a change of condition never moves
     a tree). Every item that exists for the whole of a run appears in it
     exactly once; one stored while the run is going appears in it too, at
     the end; one taken off while it is going may or may not appear. A mark
     moved during a run can appear twice: the old version and, later in the
     same run, the new one, which carries `replaces`; the page keeps the
     newer and drops the one it names, so a moved mark is never missing from
     a whole run. A mark's entry carries in `replaces` the id of the version
     it actually took the place of, which need not be the one the page named
     (sent naming a version that was never stored, it takes the place of the
     live one before that, and names that one); a version that was never
     stored is named in no list. An id that comes twice in one run with
     different bodies (which the script doesn't do) reads danger over safe.
   - **Danger trees as a run of their own, first.** For one ask the page
     asks `list({ kinds: ["mark"], markTypes: ["danger-tree"] })` first, and
     draws its danger trees as soon as that run comes whole, then asks for
     the rest as above. The two runs count together as one ask for the
     minute's pace. On opening, the first list waits for the first
     `status()` answer, 3 s at most, so that it too begins with the danger
     trees' run; a script that hasn't answered by then gets a list naming
     nothing. When `status()` then first says it takes marks, what is
     already held is drawn at once (danger trees first), and if the list
     held didn't carry marks it is asked for again within a minute (the one
     sooner ask). Each run proves something only about what it named: the
     danger-tree run settles changes of danger trees and takes off only
     danger trees; the other run, when it doesn't name danger trees, does
     neither for them. A danger tree is read by the newest word the page
     was given of it (with nothing switched off the other run names no
     types, so trees come twice): of two runs, the one asked later when it
     came from your server, whatever the times say; one from your kept copy
     only when its `asOf` is later than the other's, and with no time, never
     over one from your server or a kept copy that has a time. A crew-mate's
     tree is read only from runs that named danger trees, the person's own
     from any run (they come in every run), whichever run is otherwise
     shown. A tree goes when a newer run that would have carried it comes
     uncut without it, or when a newer run names it in `replaces` (from a
     cut run too); gone is a word as well, so an older run doesn't bring it
     back (the page remembers up to 2,000 trees gone, and as many earlier
     versions it didn't know as trees, apart). When every run comes with
     entries the page can't read, whether a tree was taken off can't be
     told: it stays, and the page says some of the list couldn't be read, so
     something taken off may still show (a run cut only at the page's
     reading limit is said as that instead). These words live only while the page is open: after a
     reopen the first run given (your kept copy of before, say) is the
     first word, whatever it says. While both danger-tree switches are off,
     crew-mates' trees aren't asked for, counted or listed; switched on
     again, they are said as being asked for, and drawn by their newest word
     once a whole run naming them answers, or else as soon as the first
     danger trees' run asked with a switch on ends without one (with no such
     run asked, the first such ask), however long the rest's run pages. A change of a tree is settled only when what the page then shows of it
     is that change. For one deployment (a run that names none counts as
     the same), a whole run from your server always takes the place of the
     run of its kind the page holds; one from your kept copy does too,
     unless it is older and the run held named everything it names: then it
     changes nothing shown, removes nothing and settles nothing, and the
     ask counts as answered. So a type switched on with no signal is drawn
     from the kept copy, older or not, and the page says it shows the copy
     on the phone, as of its time. A run asked before the deployment
     changed is let go, whatever it names. The sheet of the person's own
     tree gives the time of the run its word came from. Nothing is said of tracks or of other
     kinds of mark (none shared, say) until a whole run that named them is
     held: the danger trees' run says nothing of them. The first whole and the second broken:
     danger trees as the first says, the rest as before, and the page says
     so: danger trees are said up to date only when this ask's own run of
     them came whole, uncut and from the server, within the list's pace,
     judged as the line is drawn (older than that, with its time, or as
     from before when it had none; from the crew app's kept copy, with its
     time, said as soon as a later ask's run of them comes from it). The first broken and the second whole: the second stands for
     everything it named (unless refused, above). The drawing order is the page's (danger trees not
     marked safe first). No danger-tree run when both its switches are off,
     or when the script's `markTypes` leaves danger trees out; each of the
     person's own trees is still read by its newest word (above), a newer
     run that came cut takes none away, and a danger trees' run no longer
     asked for doesn't count against a newer whole run's proof.
   - **Limits.** The page reads at most 20,000 entries in one run, more
     than a deployment holds (your side caps a deployment's marks so a whole
     run always fits, refusing the next share as `full`, in words); past
     that it stops, draws what it has and says the newest aren't shown. A
     run is broken (below) by a `next` the page can't read (not a text,
     empty, or over 1,024 characters), an empty page that carries `next`, a
     `next` already handed back in that run, more than 60 pages, more than
     three minutes, or pages of a deployment other than the one `status()`
     names now. Between pages the page gives the phone its turn.
   - **What the page relies on, with pages.** A run stands as one list only
     when every page came, in order, for one deployment and one origin. A
     run broken half way (a page refused or not answered, or another
     `crewKey` or another `fromServer` between pages, or a limit above)
     proves nothing and removes nothing: the list before it stands (or, with
     none, nothing of the crew's is shown), the page says the list couldn't
     be read whole, and asks again by itself, until one comes whole: at the
     pace, and after three asks in a row without a whole list, waiting
     longer each time (doubling, to 10 minutes), back to the pace on a whole
     list, a change event, signal coming back, or the person's ↻ (which
     asks at once, at the pace, whatever wait stands); opening the panel or
     the layer again asks too, when the list had stopped being wanted while
     it waited. It says "asked for again" only while an ask is waiting to
     go. What it said, and any longer wait, go
     when the deployment changes. A run is continued with `list({ next })`
     alone: what it asked for goes with its first page. Only a whole run
     from the server for the deployment can show that something is no
     longer shared, and only of what that run asked for: a type not named
     proves nothing by its absence. A change of a tree is settled only by a
     run asked after it that asked for danger trees. With no signal the
     script answers its kept copy the same way, pages and all
     (`fromServer: false`): after a reopen the crew's marks draw from it,
     and so does a type switched on with no signal; while the page is open,
     no danger tree there reads with an older word than the newest it was
     given.
   - **A list given the old way** (crew-mates' mark entries without
     `geojson`): tracks as before; for marks the page says plainly that this
     crew app can't list crew-mates' marks yet and draws none of them, with
     no `get()` in their place. A script of version 1 (no `kinds`) answers
     tracks as first agreed and ignores what is named.

10. **Writes name their deployment** (agreed on 2026-12-29). Every write the
   page makes, `share(item)`, each item of `shareMany(items)` and a danger
   tree's change, carries `crewKey`: a text, the `crewKey` of the `status()`
   the person's confirm showed (for marks that go by themselves, the one the
   kind was switched on for). What the script promises the page:
   - A write with no `crewKey`, or one that isn't a text: refused
     `not-valid`. `remove(id)` takes none (by id alone).
   - It compares the write's `crewKey` at the call with the one it holds
     then. Different: refused `crew-changed`, nothing kept on the phone,
     nothing sent; if the page hadn't had a change event for that move, one
     follows.
   - A batch carries one `crewKey`: items naming different ones are refused
     whole as `not-valid`, before anything is compared or kept; a mismatch
     refuses the whole batch as `crew-changed`, never part of it.
   - The field is taken off before the item is kept or sent as content: no
     `list()` or `get()` carries it, the page's own items included. The page
     keeps its own note of the deployment.
   - Once taken, a share belongs to that deployment for good (sent only
     there, however late). If that deployment no longer takes it, it is a
     refused entry in `waiting()` with its outcome (`crew-changed` can be
     one), cleared by `remove(id)`.
   - A replacement names its `crewKey` like any share; one whose earlier
     version sits on another deployment is refused `nothing-to-replace` (to
     stop the earlier one, `remove(id)`).
   - `status()` asked right after a change event already has the new
     `crewKey`.

   What the page does with it: `crew-changed` is a refusal of the whole
   call, never a hold that tries again by itself, and nothing is noted as
   shared. On one item's sheet the confirm stays open, showing who would get
   it now, to be asked again; a Try again or "Share this version" made for
   another deployment than the one shown goes as a new share to the one
   shown, nothing of the other copy named or taken off. The share-by-kind
   and import confirms close, saying the crew app names another deployment
   now (one outcome, the rest counted as not sent, no item said refused).
   For marks that go by themselves, and a followed edit, nothing more is
   sent and nothing is said refused, whether `crew-changed` or the page's
   own check stopped them (the deployment moving while their notes were
   kept, or after): they go the next time the page's own round runs on
   their deployment, that is when `status()` names it after naming another,
   a mark is added or changed, or a kind is switched on. A script that
   answers `crew-changed` while its next `status()` still names the same
   deployment starts no such round by itself. The page's own late check
   (the deployment moving while one item's note is kept) has the outcome of
   `crew-changed`. A plain Share of what is already shared on the
   deployment shown, where that share stands (live there, not asked to
   stop, and, for one the crew app said it stored, not missing from a
   fresh, whole list; a queued or unconfirmed one never counts as
   missing), never makes a second
   copy there: unchanged, it stands as it is (not confirmed: Try again under
   its id); changed, its new version goes, except for a danger tree given
   another type here, which goes as a new share while the crew's tree
   stays, and for one not confirmed, which goes as one new share (what its
   new version would name may never have arrived). Otherwise it goes as a
   new share. A danger tree's change is said refused until read. A
   share is noted for the deployment its write named, whatever the page
   knows when the answer comes. A write never goes without a `crewKey`: with none named yet, the
   page waits for `status()`, and with none then, nothing goes. The tap's own
   check stays (a `status()` asked after the last change the page was told
   of, up to about 5 s of "Sharing…"): the page can't tell a script that
   checks `crewKey` from one that doesn't yet, and with one that doesn't,
   that check is what keeps a tap from reaching another deployment. Such a
   script gets the field all the same, and the page's checks are as before.

The stand-in plays all of this (`dev/crew-share-standin.ts`), items 9 and 10
too: a write naming no deployment, or a batch naming two, refused `not-valid`;
one for another deployment `crew-changed`, whole, with a change event if none
was fired for the move; the field taken off before anything is kept; what is
queued goes only to the deployment it was taken for, and what it keeps is
kept per deployment (listed, got and changed there only; `remove(id)` by id
alone; a `replaces` naming a version on another deployment refused
`nothing-to-replace`; and, the stand-in's own choice rather than anything
the script promises, an id taken for one deployment refused as not valid
for another); and with
`ignoresCrewKey`, a script that doesn't take it yet. For item 9:
pages of `pageSize` with `next`, the kinds and types asked for, runs in the
order things were stored, oldest first, that hold still (one stored during a
run at its end, a moved mark's new version with `replaces`), marks whole (or,
with `oldList`, the old way), a run broken at a page (`breakAtPage`), and a
deployment changed between pages;
`kinds` and `markTypes` in `status()` (its own copy of the type table,
refusing any key not on it; *The crew app takes only Hotspot and Danger tree
marks* on `/crew-standin.html`), `shareMany`, `replaces`, the checks above,
2,000 marks per person, made-up crew-mates' marks, a share refused after it
was queued, conditions and changes of danger trees in the order above (its
queue time added, 30 days at most, 50 changes a tree), a crew-mate marking
one of yours safe, leaving the deployment (names kept), a name no longer
available, and *An older crew app: tracks only*.

**Checked against the page on `main`** (answers 1, 2, 5 and 7 of 2026-12-29):

- 1 (a refusal stays in `waiting()`): **a mismatch on `main`**, which reads
  no refusal there and keeps saying *Waiting for signal* for a share refused
  after it was queued. Fixed here: the page reads `refused`, says it on the
  item, and clears it with `remove(id)`.
- 2 (`remove(id)` cancels a share on its way): no mismatch; the page relies
  on it for Stop, never as part of an edit (a new version names what it
  replaces).
- 5 (the change event only on a real change): no mismatch; the page paces
  its calls either way.
- 7 (after `removed` the kept list no longer holds it): no mismatch; the page
  already never brings "Shared" back from a list made before a confirmed
  Stop, and shows the list's "as of" with crew-mates' items.

**Not in this proposal:** photos, any typed text (on a mark or a change),
drawn lines and areas, plain pins, pins whose picture came in a file, crew
marks on printed maps or kept as copies (§16.8).


## 17. Text from files and data: shown as text only

The page's main job is opening files other people send. Whatever a file or
a feed says, it reaches the page as text and nothing else:

- **Names, descriptions, notes, attributes and file names** from KML, KMZ,
  GPX, GeoJSON, CSV, shapefiles and GeoPDFs, files handed over by other
  apps, files sent by QR, and BC Wildfire Service's fire data are shown as
  text (React text, MapLibre labels drawn on the map's canvas, the live-fire
  popup built from text nodes). A KML description written in HTML becomes
  plain text: its tags are taken out by their shape (when in doubt, the
  text is shown; only what is inside `<script>`, `<style>` and `<template>`
  is left out), and the browser's own reader then decodes its character
  references, from text in which no tag is left. A map label is cut to 120
  characters (`mapLabel` in `src/lib/features.ts`); the lists and the pin
  sheet keep the whole name.
- **Colours** from a file are kept only as `#rrggbb`; anything else gives
  the layer's colour. They reach the page through the style properties of
  elements, never as CSS text.
- **Pictures** inside a KMZ (icons and photos) are kept as bytes and shown
  only as pictures (`<img>` from a `blob:` address, or a decoded bitmap on
  the map). An SVG among them is never put into the page.
- **Addresses** in a file (an icon's link, a network link, a ground
  overlay, a link in a description or an attribute) are never fetched and
  never made into a link. The only links the page makes from data are
  `tel:` links built from the digits of a phone number, and the map
  credits: those come from the app itself, from OpenFreeMap's tile list
  and from our own satellite file, never from an imported file, and
  MapLibre's own sanitiser keeps only `http`, `https` and `mailto` links
  in them.
- **A link, a fire's QR code or a `?kml=` link** downloads a map file only
  from a whole https address on a host the build's list allows for links
  (§1, `CARMANAH_MAPS_LINK_HOSTS`), written plainly: `javascript:`,
  `data:`, `blob:`, `file:`, plain `http:`, a user name, a backslash,
  spaces or control characters inside it, an encoded slash in its path,
  and addresses relative to the page are refused before anything is asked.
  (The website alone lets a `?kml=` link name one of its own files by a
  short address, as its demo does; this build has none and refuses them.)
- **The XML of a KML or GPX file** may not carry a document type with an
  internal part (where entities, attribute lists, elements and notations
  are declared), wherever in the prolog it stands and whatever comes before
  it. The prolog is read as an XML parser reads it, and the parser gets
  exactly what was read: the XML declaration, a plain document type and any
  byte-order mark are dropped, and anything else that can't be read there
  is refused. A file that only mentions a document type in its text is read
  as usual. Nothing in the XML can set the parsed document's address.
- **Turning a description into text, and the checks made before a file's
  XML is parsed,** take time in step with its length, whatever it holds:
  half-written tags or a crafted document type can't hold the page.

What holds it, in the repo: `test/hostile-files.test.ts` imports crafted
files (script tags, event-handler attributes, `javascript:` and `data:`
links, an SVG with a script, styles, frames, `<base>`, very long text,
control and right-to-left override characters) through every importer and
draws them with the layer list, the pin's read view and edit sheet, the
layer sheet and the icons, and fails if anything of them becomes an
element, an event handler, an address, a style, a fetch or a script. The
same files go through both built pages in headless Chrome in
`npm run policy:run` (§7 item 9), with the page's policy on and its
violations counted; there the whole page is checked after each import,
messages, My Maps and the map credits included.
