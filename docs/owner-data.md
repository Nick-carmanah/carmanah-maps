# Per-owner storage: what's kept where, and how to remove a person

Phase 0, item 3 of [the rebuild plan](avenza-rebuild-plan.md), for the
"shared phones" row of its §0 contract. Crews share phones, so everything
personal the map page keeps belongs to one **owner**. Another person signed in
on the same phone never sees it, and the crew app can remove one person's data
when their account is removed.

## The owner

`ownerId` comes from the crew app's read-only hand-off,
`carmanah.mapsContext.v1` in localStorage (`src/lib/storage/owner.ts`). With no
hand-off (the website, or a signed-out phone) the owner is `guest`.

- Owner ids are letters, digits, `-` and `_`, up to 64 characters, and
  **never start with `_`**. Names starting with `_` are reserved for things
  that belong to nobody (`maps/_packs/`). A hand-off with any other id runs as
  `guest`.
- The owner is read once per page load (`pageOwnerId()`) and every store uses
  that one id. If the hand-off changes while the page is open, the page
  reloads. It checks when another page changes the hand-off, and whenever the
  page comes back into view, including a restore from the back/forward cache.

## Where things live

| What | Where | Personal? |
|---|---|---|
| Layers, features (pins, lines, areas, tracks), photos, KMZ icons, personal flags. A feature brought in from outside (a file, a link, plotted photos, a built-in pin's copy) carries when it came in (`importedAt`), so it is never shared with the crew by itself | IndexedDB `carmanah-maps.<ownerId>` (stores `layers`, `features`, `photos`, `icons`, `kv`) | yes |
| Tracks being recorded, until saved or discarded ([navigation.md](navigation.md#recording-a-track)) | same database, `kv`: `recording/<id>` and `recording/<id>/<page>`, one set per recording | yes |
| Maps library records | same database, `maps` | yes |
| Which of their own tracks and marks they shared with the crew, and under which ids ([crew-app-handoff.md §16](crew-app-handoff.md#16-share-with-crew-crew-sharejs)) | same database, `kv`: `crew-share/<share id>`, one per share: the share id, the track's or mark's id, for a mark `kind: "mark"` and its type when shared, when, how it stands (sending, waiting, sent, removing, stopping, and a refusal while it is being cleared), a short mark of the track's line or of the mark as the crew sees it (its place and type, never its name or notes), for a new version the id of the share it replaces, the crew app's `crewKey` for the deployment it was shared on (compared only), and whether the person tapped Stop on it (then nothing of that mark goes again by itself) | yes |
| Which kinds of mark they keep shared ([crew-app-handoff.md §16.9](crew-app-handoff.md#169-sharing-by-kind-marks-as-well-as-tracks-a-proposal)) | same database, `kv`: `crew-kinds`: per kind the deployment's `crewKey` it holds on (compared only), since when, and the marks of it they stopped one by one | yes |
| Their changes of a shared danger tree (danger ↔ safe) | same database, `kv`: `crew-change/<change id>`: the tree's item id, the new state, the phone's clock and the page's own steady count at the tap, which page made it, the deployment, and how it stands: on its way (`sending`, with whether a try went unanswered), held by the crew app (`waiting`), `stored` (the app answered `sent`), `unsure` (no longer held and never answered `sent`), `refused` (with the crew app's words), or `overruled` (stored or unsure, and a list asked after says otherwise). Gone once a list asked after it says the tree is as it was changed to, once a refused or overruled one is dismissed, or once taken back | yes |
| Crew-mates' shared tracks | **nowhere**: drawn from the crew app's answers and kept in the page's memory only | n/a |
| Pre-layers imports (`overlays`) and pre-library GeoPDF images (`rasters`) | same database | yes |
| Imported map files: originals, PMTiles pyramids | Files under `maps/<ownerId>/`: Capacitor Filesystem `Directory.LibraryNoCloud` in the app (iOS `Library/NoCloud`: not backed up, not in the Files app), OPFS on the website, or the `files` store of the owner's database on browsers without OPFS | yes |
| Units of measurement, call-sign profile, look, navigation and QR settings, recent positions, built-in layers on/off, Crew layer on/off and its crew-mark types switched off, Mark's last type, and where the map was (its last centre and zoom, a place, so a reload opens there: `src/lib/map-view.ts`) | localStorage `carmanah-maps.<ownerId>.<name>` (`units`, `profile`, `theme`, `crew-layer`, `crew-layer-marks-off`, `mark-last`, `mapView`, …) | yes |
| The last points of a track being recorded, kept as Maps leaves the screen in case the database write doesn't finish | localStorage `carmanah-maps.<ownerId>.track-tail.<id>.<page>` (gone once the database has them) | yes |
| A recording discarded whose removal failed | localStorage `carmanah-maps.<ownerId>.track-gone.<id>` (gone once it is removed) | yes |
| Daily data: live fires (BC Wildfire Service) and heat detections (NASA FIRMS): the copy shown and five days of each ([daily-fire-data.md](daily-fire-data.md), [heat-detections.md](heat-detections.md)) | IndexedDB `carmanah-feeds` (stores `latest`, `days`, `dayMeta`; keys `<feed>` and `<feed>/<YYYY-MM-DD>`). Older versions kept one copy of the fires in `carmanah-maps` → `kv` (`livefires`); the page moves it over once, with no signal needed, and removes that key | no, shared; never touched by removing a person |
| Heat detections in test builds before the daily feeds (nothing writes it now) | IndexedDB `carmanah-maps` → `kv` (`heatdetections`) | no, shared |
| Offline map packs | `maps/_packs/<packId>/` | no, shared: nothing of any one person in them. "A drawn area" is saved as a box around the area, named by where it is (`src/lib/packs/my-area.ts`). One an older version saved (only on the test website) is renamed in place at the next start and its outline dropped; its map files and folder name stay, and an unfinished download of one finishes first |
| Display toggles: grid, basemap choice, live-fire layer on/off, heat detections on/off, GPS averaging | localStorage `carmanah-grid`, `carmanah-basemap`, `carmanah-live-*`, `carmanah-heat-enabled`, `carmanah-gps-average` | no, per phone |

`store.ts` and `mydata.ts` keep their exported functions. They now read and
write the page owner's database. `getCached`/`setCached` are personal, except
for keys listed in `SHARED_CACHE_KEYS` (`src/lib/storage/shared-db.ts`), which
go to the shared database. New personal stores go in
`src/lib/storage/owner-db.ts`: bump `DB_VERSION` and create the store by name.

## Moving the website's existing data (one time)

Before owners, the website kept everything in one shared database,
`carmanah-maps`. All of it was made by guests, so it moves to `guest` only
(`src/lib/storage/legacy-migration.ts`). The move runs the first time the
guest's My Data is read:

1. Read every old record not copied before: features, layers, photos, icons,
   overlays, rasters, and personal `kv` keys. The live-fire cache stays where
   it is.
2. Write them into `carmanah-maps.guest` in **one transaction**, so either all
   of them land or none do.
3. Read them back and compare each one to the original: fields deep-equal,
   photos and images the same size and type.
4. Only then mark the old database. `kv` → `migrated:owner-v1` records every
   key that was copied.

The old records stay **untouched, as a backup**. Nothing writes to them any
more. A later release may remove them, but only from a database that carries
the mark.

- **If the first copy fails**, nothing is marked, and My Data reports an error
  instead of showing an empty map ("…Your data is safe; reload to try
  again"). That error also stops a run from setting flags in the empty guest
  database that would later hide the old data. The next load tries again.
- **After the mark**, the guest database is the live one. A later load copies
  only records that appeared in the old database after the mark (an older tab
  of the app, still open, can write there). It never overwrites the guest's
  records and never brings back something the guest deleted.
- Unit settings and the call-sign profile move the same way: the guest adopts
  the old `carmanah-unit-settings` / `carmanah-profile` keys once. A marker
  (`carmanah-maps._legacy-prefs-adopted`) records that, so deleting the guest
  doesn't bring them back. The old keys stay.
- A database from an older release than the one before (no `layers` store
  yet) goes through the same copy. The existing layers migration in
  `mydata.ts` then runs in the guest database.

The crew app's maps page never had the old database (its origin is the app's
own), so on phones there is nothing to move.

## Removing a person

`deleteOwnerData(ownerId)` in `src/lib/storage/delete-owner.ts`, for the
crew app's account-removal step. The crew app reaches it without opening
the map: the crew app build has it as a small script of its own,
`/maps/remove-person.js` (`src/remove-person.ts`, built by
`build/embedded.ts`), which defines `window.carmanahMapsRemovePerson`:

```js
// From any crew app page, once /maps/remove-person.js has loaded:
await window.carmanahMapsRemovePerson('u123')
```

How the crew app loads it: [crew-app-handoff.md §5](crew-app-handoff.md#removing-a-person-from-the-phone).

It does four things:

1. **Files:** deletes `maps/<ownerId>/` recursively, in Capacitor Filesystem
   `LibraryNoCloud` (in the app) and in OPFS (on the website). In the store
   app, if Capacitor or its Filesystem plugin can't be reached (a page that
   hasn't loaded `/capacitor.js`), this step fails instead of being skipped,
   so the call rejects and can be retried.
2. **Settings:** removes every localStorage key starting with
   `carmanah-maps.<ownerId>.`.
3. **Database:** drops IndexedDB `carmanah-maps.<ownerId>`. If another page
   has it open, that page lets go and reloads. If something still holds it
   after 10 s, the call rejects, and the delete finishes once that page
   closes.
4. **Settings again**, in case a map page open as that person wrote one
   while it was closing.

A map page that is told to let go because the database is being deleted
writes nothing of that person's again until it reloads (`releaseOwner` in
`src/lib/storage/owner.ts`): no database write, which would create the
database again, and no setting. So a track being recorded at that moment
can't put any of its points back. Told to let go because a newer version of
the app is upgrading the database, it closes and reloads too, but may still
keep a track's last fixes in the settings on its way out.

What it guarantees:

- It never touches `maps/_packs/`, the shared `carmanah-maps` database, or
  anyone else's data. It refuses any id that isn't a valid owner id (for
  example `_packs` or `../x`).
- Every step runs even if an earlier one fails. It then rejects with what
  failed, and running it again is safe. It never resolves with any of the
  three left behind.
- Removing someone who has no data is not an error.
- Call it with no map page open as that person, or reload the page after.

What it doesn't reach: the crew app's own copy of what the person shared
([crew-app-handoff.md §16](crew-app-handoff.md#16-share-with-crew-crew-sharejs)).
This phone keeps only the notes in the table above (which shares, which
kinds, which changes), and they go with the database. A danger tree they
shared stays with the crew even after their account is deleted, then
without their name (the join gives it as `by: { left: true }`); the page
tells them so before they share one.

If the crew app would rather not load our code for this, the same three steps
by hand are: `Filesystem.rmdir({ path: 'maps/<ownerId>', directory:
Directory.LibraryNoCloud, recursive: true })`,
`indexedDB.deleteDatabase('carmanah-maps.<ownerId>')`, and remove the
localStorage keys with the prefix `carmanah-maps.<ownerId>.`. Settings in
localStorage are a third place on top of the contract's "database + folder".
They're kept there because units must be known before anything draws.

**`guest`:** `deleteOwnerData('guest')` removes the guest's data the same way.
On the website, the pre-owner backup in `carmanah-maps` stays until the
release that removes it, and it is never copied back.

## Native file store

The `native` backend of `FileStore` (`src/lib/storage/files.ts`) is chosen
automatically: native when `window.Capacitor.isNativePlatform()` is true, else
OPFS, else IndexedDB. A person whose files are already in a web backend keeps
it, so their files never seem to vanish. Following
[the spike](native-storage-spike.md) §5:

- **Filesystem without npm.** The store reaches Filesystem through
  `window.Capacitor` (`src/lib/storage/capacitor.ts`). It uses
  `Capacitor.Plugins.Filesystem` if the page registered it,
  `Capacitor.registerPlugin('Filesystem')` if `/capacitor.js` is loaded, or
  the native bridge's `nativePromise` otherwise. The main bundle has no
  Capacitor package.
- **Range reads.** `fetch(Capacitor.convertFileSrc(uri))` with
  `Range: bytes=a-b`. A response counts only if it is `206`, its
  `Content-Range` starts at the requested offset, and it holds exactly the
  bytes asked for (the iOS handler may overstate the range's end past the end
  of the file). When the store opens, it reads 3 known bytes of a 6-byte probe
  file. So a handler that ignores Range, or sends the wrong bytes, is caught
  on a tiny file, before any map or pack is read.
- **Fallback:** `Filesystem.readFile({ offset, length })` (Filesystem ≥
  8.1.0). It is used for the rest of the page load once a range response comes
  back wrong, without reading that response's body. The store never asks for
  `length: 0`, which the plugin would read to the end of the file.
- **Never a fetch without Range.** `read()` of a whole file (sharing an
  original) is range requests of 1 MB each. The iOS handler reads on the main
  thread, so each request stays small.
- **Writes** go to `<file>.writing` with `writeFile` and then `appendFile`,
  in 4 MB base64 chunks. The size is checked, then that file is renamed over
  the old one. A failed write leaves the previous file (or none), never half
  of one. (`.part` is kept for resumable pack downloads, [fire-packs.md](fire-packs.md).)
- `downloadFile` isn't used, so its LibraryNoCloud bug (spike §4.1) doesn't
  apply. Pack downloads (Phase 0.4) should use Range chunks + `appendFile`, or
  the `Directory.Library` + `NoCloud/…` workaround.

## Tests

- `test/remove-person.test.ts`: the built `remove-person.js`, run on its
  own with two people on one phone (`u1`, `u12`) and no signal: everything
  of `u1` goes, nothing of `u12`, the packs or the shared database does.
- `test/crew-share.test.ts`: `carmanahMapsRemovePerson('u1')` takes `u1`'s
  crew share notes and Crew layer setting, and leaves `u12`'s.
- `test/packs-my-area.test.ts`: an "A drawn area" pack writes neither the drawn
  shape nor its name anywhere in `maps/_packs/`.
- `test/owner-storage.test.ts`: old database → guest with nothing lost, run
  twice with nothing duplicated, the live-fire cache kept shared; owner
  isolation for My Data, `kv`, legacy maps, units, profile, library records
  and native files; `deleteOwnerData` removes one person and leaves others,
  packs and the shared database alone.
- `test/legacy-migration.test.ts`: a copy that was never marked, an old tab
  writing after the mark, an empty old database, a first-release database
  without `kv`.
- `test/native-file-store.test.ts`: the native backend against an in-memory
  Filesystem and scheme handler. Covers `206`, `200`, a 206 sending the whole
  file, a shifted 206, a 206 with a wrong `Content-Range`, a failing handler,
  chunked writes, a failed write, and a PMTiles pyramid read back tile by
  tile.
- In the iOS simulator: `native-harness/storage.html` runs the real code (see
  that folder's README).

## Verified (2026-11-18)

**iOS simulator** (iPhone 18 Pro, iOS 27.2; the harness's Capacitor 8.6.0 and
Filesystem 8.1.5; the app's real `src/lib/storage` and `src/lib/library`).
Run twice: once with only the native bridge, once with `@capacitor/core`
loaded as the crew app's `/capacitor.js` would be.

- The store picked `native`. The probe found range reads working. Files went
  to `<app>/Library/NoCloud/maps/<ownerId>/`, and nothing landed in
  `Documents`.
- A synthetic GeoPDF imported into the Maps library: 109 tiles, z8–15,
  731 kB, in 0.72–0.85 s. The original PDF read back byte for byte.
- All 109 tiles read back through PMTiles by range: 109 fetches, every one
  `206`, none without Range, the largest 11 kB, 32–34 ms in all. The same
  tiles read again through `readFile({ offset, length })`: 47–62 ms.
- A 9.4 MB file written in 3 chunks (`writeFile` + 2 × `appendFile` into
  `.part`, then renamed) in 38 ms. Ranges across the chunk boundaries and the
  whole file read back right. Replacing it worked and left no `.part` behind.
- `deleteOwnerData`: the owner's folder, database and settings keys were gone
  in 8–17 ms. `maps/_packs/sim-pack/pack.json` was untouched.

**Browser** (Chromium, same origin): the website's data upgraded in place.
The old code (`main` at d4c6e4f) seeded, through its own modules, a KML
import, a pin with a photo, a KMZ icon, the live-fire cache, a pre-library
GeoPDF image, a tiled library map (OPFS), and units and profile settings.
Then the new code loaded:

- Every personal record was in `carmanah-maps.guest`, identical to the
  original (hashes of each record, Blobs by size and type).
- The old database was unchanged apart from the `migrated:owner-v1` mark, and
  the live-fire cache was still shared.
- The same layers, features, units (chains, acres), 2 maps and live-fire
  status showed. The tiled map, the old GeoPDF image, the KML perimeter and
  the pins all drew.
- Another tab changing the hand-off reloaded this one, which then showed the
  new owner nothing. `deleteOwnerData` removed that owner's database, OPFS
  folder and keys, and left the guest's.

**Not proven here:** a real iPhone, Android (Range through
`WebViewLocalServer`, spike §7; the probe would switch Android to the
`readFile` fallback if ranges come back wrong), MapLibre drawing a library
map in the native app (tiles were read through the same PMTiles + `readRange`
path the `carmanah-map://` protocol uses, but not drawn on device), and the
crew app's real hand-off and account-removal code calling `deleteOwnerData`.
