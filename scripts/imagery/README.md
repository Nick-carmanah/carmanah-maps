# Satellite imagery build (Sentinel-2 → PMTiles)

These scripts build the app's own satellite basemap, Copernicus Sentinel-2 for
BC, as **one PMTiles file** of WebP tiles at zoom 0–13. The file is hosted on R2
([docs/hosting-r2.md](../../docs/hosting-r2.md)) and read by the app with HTTP
Range requests. The reasons for this source are in
[docs/satellite-imagery-options.md](../../docs/satellite-imagery-options.md).
In short, it's the only free source that is recent and clearly allowed offline
and in exported maps.

- **Source:** the [Copernicus Sentinel-2 quarterly cloudless mosaics](https://documentation.dataspace.copernicus.eu/Data/SentinelMissions/Sentinel2.html)
  (STAC collection `sentinel-2-global-mosaics`). Each one is three months of
  Sentinel-2 L2A with clouds removed, at 10 m, in 100 km UTM squares. The build
  uses the red, green and blue bands.
- **Licence:** Copernicus Sentinel data is free, full and open, commercial use
  included. Wherever the imagery appears, it must carry this credit (`year` is
  the mosaic's year):

  > **Contains modified Copernicus Sentinel data 2026**

  The build writes this into the file's metadata (`attribution`). The app's
  map shows it from there, so a new quarter brings its own year.
- **Zoom:** 0–13. At z13 a pixel is 12.5 m at 49°N and 9.6 m at 60°N, which
  matches the 10 m data. A z14 level would have 4× the tiles and no extra
  detail. Past z13 the map enlarges the z13 tiles.

## Setup

Node 22.18 or newer. Node runs the `.ts` files directly.

```bash
npm ci
```

```bash
npm ci --prefix scripts/imagery
```

The second command installs `geotiff` (reads the COG band files by byte
range) and `sharp` (encodes WebP). They're kept out of the app's own
dependencies.

### Copernicus Data Space keys (needed for the real build only)

The mosaic files sit in the Copernicus Data Space S3 store, which needs a
**free account**:

1. Register at <https://dataspace.copernicus.eu> (Copernicus General user).
2. Create S3 keys at <https://eodata-s3keysmanager.dataspace.copernicus.eu>
   and pick an expiry date. The secret is shown once.
3. Put them in your shell environment, not in the repo:

   ```bash
   export CDSE_S3_ACCESS_KEY=…   # in ~/.zshrc or a password manager's CLI
   export CDSE_S3_SECRET_KEY=…
   ```

The scripts read these two variables and nothing else. They never print them
or write them to disk. Each request for a band file is signed as it is sent,
in its headers (AWS Signature Version 4, `lib/s3-sign.ts`): the signature
goes to Copernicus, the secret never leaves the Mac. Copernicus refuses
presigned addresses (a signature in the address itself), so the build makes
none. Nothing the build prints shows a key, a signature or a refused
request's error body (those can echo the key's id).

Free-account limits: 4 connections at 20 MB/s each, 2,000 requests a minute,
and 12 TB a month ([quotas](https://documentation.dataspace.copernicus.eu/Quotas.html)).
The build stays within them (`lib/range-reader.ts`): 4 connections at most,
and a busy answer (HTTP 429, 408 or 5xx), a dropped connection or an
answer cut short is waited out and tried again, 10 times. Each wait doubles
from one second up to two minutes, or is what the server's `Retry-After`
asks (in seconds or as a date), cut to two minutes: about eight minutes in
all before a request gives up, twenty at most. Each retry is a `retry` line in the log. A refused file
(403, 404) stops the build at once with the file, the HTTP status, the S3
error code and what to check: for a 403, that the two keys are a pair and
not past their end date, or that the Mac's clock is right. After a stop,
`--resume` carries on from the tiles already made.

## Build

Run each command from the repo folder.

**Size estimate.** No keys are needed: it counts the tiles and asks the
public catalogue how big the source files are.

```bash
node scripts/imagery/build-satellite.ts --estimate
```

**All of BC, newest quarter.** This needs the keys. Expect a few hours,
mostly reading about 80 GB of band files.

```bash
node scripts/imagery/build-satellite.ts
```

If a run stops, start it again with `--resume` and it carries on from the
tiles already made. A `--revision` build resumes with the same `--revision`
as well: without it, it starts again under the first build's name.

**A small test area without an account.** This uses single Sentinel-2 L2A
scenes from the [AWS Open Data registry](https://registry.opendata.aws/sentinel-2-l2a-cogs/)
instead of the mosaic: same Copernicus data and licence, but one day's
image, not a cloud-free mosaic.

```bash
node scripts/imagery/build-satellite.ts --source aws-l2a --bbox=-121.70,50.17,-121.45,50.33 --name lytton
```

Options:

| Option | Default | |
|---|---|---|
| `--source` | `cdse` | `cdse` (quarterly mosaic) or `aws-l2a` (single scenes, testing) |
| `--area` / `--bbox=w,s,e,n` + `--name` | `bc` | BC is the Natural Earth outline (`bc-boundary.geojson`, public domain) plus 10 km |
| `--quarter` | `latest` | e.g. `2026-Q3` |
| `--fill-quarters` | `1` | earlier quarters that fill pixels the main one never saw clearly (read only for tiles with gaps) |
| `--dates`, `--max-cloud` | Jul–Sep 2026, 5 % | `aws-l2a` only |
| `--max-zoom` | `13` | |
| `--format`, `--quality` | `webp`, `80` | `jpeg` has no transparency at the BC edge |
| `--out` | `samples/bucket` | a local copy of the bucket (git ignores `samples/`) |
| `--revision` | none | `2`, `3`…: a second build of a period already published, under a new name (`2026-q3-r2`); see "Publish" |
| `--concurrency` | 4 (cdse), 8 | HTTP connections |
| `--cache-mb` | 1500 | decoded band blocks kept in memory |

Output goes to `samples/bucket/`, a local copy of the R2 bucket
([docs/hosting-r2.md](../../docs/hosting-r2.md)):

- **The file**, at the key it will have in the bucket:
  `imagery/<product>/<area>/<period>.pmtiles`. For example
  `imagery/s2-quarterly/bc/2026-q3.pmtiles`; test builds use product
  `s2-l2a` and the scene date as the period.
- **Its entry in `catalog.json` → `sources.imagery`**, the same shape as the
  basemap and terrain entries: `area`, `product`, `period`, `url`, `bounds`,
  `minzoom`, `maxzoom`, `bytes`, `format`, `attribution` and `licence`.
  The bucket's `LICENSE.txt` points to this entry for each imagery file's
  credit. A new build replaces the entry for the same area and product and
  leaves everything else in the catalog alone.

The file is a clustered PMTiles v3: tiles in tile-id order, about 9 KB
each, with no tile or directory compression. So the fire-packs code can cut
a fire's area out of it on the phone with Range reads, as it does for the
basemap and terrain.

## How it works

1. **Find the imagery** (`lib/sources.ts`): a STAC search for the mosaic
   squares that touch the area.
2. **Walk the tile pyramid** (`build-satellite.ts`) from z0 down, skipping
   tiles outside the area (`lib/area.ts`).
3. **Draw each z13 tile** (`lib/render.ts`) from the UTM band files:
   - Each pixel goes Web Mercator → lon/lat → UTM, through a 9 × 9 grid of
     exact points.
   - Each pixel is a bilinear sample.
   - Where squares overlap, the one in the pixel's own UTM zone wins, and
     nodata falls through to the next square.
   - `lib/raster.ts` reads the band blocks by byte range and caches them.
4. **Colour** (`lib/stretch.ts`): reflectance 0–0.3 maps to 0–255 with a
   gamma of 1.7, so forest, burns and cutblocks aren't black.
5. **Lower zooms** are 2 × 2 averages of the tiles below, weighted by alpha,
   not resampled from the source.
6. **Write** (`lib/pmtiles-out.ts`): tiles are spooled to disk as they're
   made, then written as a clustered PMTiles v3 file with the app's own
   writer (`src/lib/pmtiles-writer.ts`). Empty tiles are left out.

## Test it in the app

Serve the local bucket copy the way R2 serves it: byte ranges, ETags,
and the bucket's real CORS rules ([docs/hosting-r2.md](../../docs/hosting-r2.md)).

```bash
npm run packs:serve
```

In a second terminal, start the app on port 5173, an origin the CORS rules
allow:

```bash
VITE_SATELLITE_PMTILES_URL=http://localhost:8787/imagery/s2-l2a/lytton/2026-09-18.pmtiles npm run dev
```

Then choose Satellite and go to Lytton.

## Publish

`scripts/imagery/publish.ts` puts a finished build in the bucket: the file
first, then its entry into the bucket's own `catalog.json`. Nobody edits
`catalog.json` by hand. It uploads with the fire-packs tools and the Mac's
rclone remote ([docs/hosting-r2.md](../../docs/hosting-r2.md) §4), and
never reads, asks for or prints a key.

Run it from the repo folder, once the build has printed `Wrote …` and
`Catalog: …`. Without `--publish` it is a **dry run**: it checks and reads,
and changes nothing.

1. **Dry run.**

   ```bash
   node scripts/imagery/publish.ts samples/bucket/imagery/s2-quarterly/bc/2026-q3.pmtiles
   ```

   Safe to go on when it prints, in this order:
   - `Checked samples/bucket/imagery/…`, a line like
     `PMTiles v3, webp tiles, zoom 0–13, 176,642 tiles, 1712.3 MB (…bytes)`,
     and `matches its entry in samples/bucket/catalog.json (sources.imagery)`.
   - `Target: carmanah-r2:carmanah-maps` and
     `File:  upload imagery/s2-quarterly/bc/2026-q3.pmtiles …`.
   - `catalog.json: read whole; lists 1 base map, 1 terrain, …`.
   - The bucket's `sources.imagery` entry for area `"bc"`, product
     `"s2-quarterly"`: **before** (`none` the first time, or the last
     quarter's entry) and **after** (the build's entry: check the period,
     `bytes` and the credit).
   - `Dry run: nothing was uploaded and catalog.json wasn't changed.`, and
     the command to publish.

   Anything wrong ends with what it was and `Nothing was published.` (exit
   code 1). Put that right first; the dry run can be run any number of
   times.

2. **Publish**: the same command with `--publish`.

   ```bash
   node scripts/imagery/publish.ts samples/bucket/imagery/s2-quarterly/bc/2026-q3.pmtiles --publish
   ```

   It shows the same plan, then, in order:
   - `upload  imagery/s2-quarterly/bc/2026-q3.pmtiles (… MB, …)` and
     rclone's progress (the long part: 1.5–2 GB), then
     `checked imagery/s2-quarterly/bc/2026-q3.pmtiles is in carmanah-r2:carmanah-maps: … bytes, as built`;
   - `upload  catalog.json`, then
     `checked catalog.json read back: sources.imagery lists imagery/s2-quarterly/bc/2026-q3.pmtiles`;
   - `Published imagery/s2-quarterly/bc/2026-q3.pmtiles to carmanah-r2:carmanah-maps.`

3. **Check it from outside**, as phones see it, with the bucket's public
   address (no keys needed):

   ```bash
   npm run packs:check -- https://pub-XXXX.r2.dev/ --key imagery/s2-quarterly/bc/2026-q3.pmtiles
   ```

   Give the key as the bucket names it, as here: not the file's whole
   address, and no leading `/` or `./` (it refuses those). Every line `ok`
   (byte ranges, the ETag, the year-long cache header, CORS
   from every app origin, a real PMTiles file, and
   `listed in catalog.json (sources.imagery), at the size it lists`), then
   `All checks passed.` An imagery file `catalog.json` doesn't list, lists
   at another size, or no `catalog.json` at all, is a `FAIL`.

4. **Point the app at the file** with `VITE_SATELLITE_PMTILES_URL`, its
   public URL. The map reads the file from this setting, not from
   `catalog.json`. It's a build setting, never in a committed `.env` (the
   repo is public):
   - **Website:** the repository variable `VITE_SATELLITE_PMTILES_URL`
     (GitHub → **Settings** → **Secrets and variables** → **Actions** →
     **Variables**), which the deploy passes to its build, as it does
     `VITE_PACKS_URL` ([docs/hosting-r2.md](../../docs/hosting-r2.md) §8).
     The next deploy uses it. Unset or empty: Esri, online only.
     **After the deploy, open the site and choose Satellite** on a good
     connection, at the area the file covers. Imagery should show, **and
     the map's credits should say "Contains modified Copernicus Sentinel
     data", not Esri**. Credited to Esri, the address names a file that
     isn't there (a wrong path at the right host): the bucket answers 404
     with its CORS headers, so the app reads the file as missing and falls
     back to Esri, and imagery still shows. If it says "Satellite needs
     signal" instead, the address is wrong another way (`http://` instead
     of `https://`, the wrong host, or a host the bucket's CORS doesn't
     allow), and there is no Esri fall-back. Either way, put it right and
     deploy again.
   - **Crew app:**
     `VITE_SATELLITE_PMTILES_URL=https://… npm run build:embedded`
     ([docs/crew-app-handoff.md](../../docs/crew-app-handoff.md) §1).

`--to <folder>` does all of this into a local folder laid out like the
bucket instead of R2, for trying it out (`npm run packs:serve -- --root <folder>`
serves one). Not into the build's own `--out` folder: it refuses that.

### What it checks, and where it stops

Before anything is uploaded, it stops, with nothing changed, unless:

- the file is a whole PMTiles v3 archive of the kind the build makes:
  tiles in tile order, WebP or JPEG, nothing compressed, not cut short and
  nothing after its tiles;
- the entry the build wrote for it (`sources.imagery` in the
  `catalog.json` beside it) matches the file: its key (product, area,
  period), size, zooms, bounds, tile format, and the credit in the file's
  own metadata;
- the bucket's `catalog.json` reads whole, the way the packs publish reads
  it ([docs/hosting-r2.md](../../docs/hosting-r2.md) §6), and lists the
  base map and terrain the app needs. With no `catalog.json` at all it
  stops: imagery is never put into a new catalog;
- nothing is at the file's key in the bucket yet, or the same size is (it
  is then skipped). A file there is never replaced: see below for what to
  do when one is there at another size.

Then it uploads the file and checks the bucket has it at its size. It reads
`catalog.json` again; if it isn't what it read the first time (a pack
publish, say, ran meanwhile), it stops. Only then does it change
`catalog.json`: the entry for the same area and product is replaced in its
place (or the new one goes at the end of `sources.imagery`), `updated` is
set, and every other key and entry is written back as it was. (Should
`catalog.json` list more than one entry for that area and product, the
dry run shows every one under "before": all of them make way for the
one.) It reads the
file back to check.

**Never start a second publish until the first has ended.** R2, through
rclone, can't write a file, or `catalog.json`, only if nothing else has
meanwhile. An upload checks that the name is free when it begins, then
sends the whole file: 1.5–2 GB, the long part. Another build of the same
period published from another window meanwhile can land, be listed, and
then have its file replaced by this upload's bytes under the same name. If
that happens, this publish stops, says the other build's file may have been
replaced, and says what to check. A `catalog.json` written by another
publish in the second or two between this one's last read and its write
isn't seen either.

**If it stops after the upload,** the file is up. If it stopped before
writing `catalog.json`, it says `catalog.json was not changed`, and it
wasn't. If it stopped while writing it or reading it back, it may or may
not have been written. Either way, **look at the dry run** (the same
command without `--publish`) before anything else:

- it shows `catalog.json already lists it so: it is not changed.`: the
  publish is done, this build's entry and its file both there. ("before"
  showing this build's name and period isn't enough: another build of the
  same period has the same name, and other bytes. And if it says the file
  is not there, it isn't done: phones have no file. Run the same command
  again.)
- it shows none, or the entry your first dry run showed there: run the
  same command again. The file is skipped, and the entry goes in;
- it shows an entry for **another build** that your first dry run didn't
  show: another publish wrote `catalog.json` meanwhile. **Don't run this
  again** until you have decided which build should be listed: a run would
  replace that entry, since there is one entry per area and product.

If it says `catalog.json` can't be read, see
[docs/hosting-r2.md](../../docs/hosting-r2.md) §6 before anything else.

**If it says the file is already in the bucket at another size,** never
put another file under that name: phones and caches keep a file there as
unchanging for a year. What else to do depends on whether `catalog.json`
lists that file, and it says which:

- **Listed:** that file is live: leave it as it is, don't delete it. To
  publish this build, build it again with `--revision 2` (the next number
  free; it says which), which names it `…/2026-q3-r2.pmtiles`, and publish
  that: its entry takes the place of the live one, and the live file stays
  for app builds that point at it.
- **Not listed:** either a broken or unfinished upload, or an earlier
  build whose entry a newer one replaced, kept on purpose (app builds made
  while it was listed have its address built in), or another publish's,
  still running, whose file is up and not yet listed. Delete it (**R2 →
  carmanah-maps → Objects**; with `--to`, from that folder) and run the
  command again **only** if it was never published, no app build in use
  points at it (`VITE_SATELLITE_PMTILES_URL`) and no other publish is
  running. Otherwise leave it, and build this one again with `--revision`,
  as above.

Only the check before any upload says this: a dry run, or `--publish`
when that same check refuses at the start. When a publish's own upload
stops, or leaves another size at the name, it says to run the dry run and
to delete nothing on its word: the file there may be another publish's, listed or
about to be (two builds of one period published at overlapping times, say).
The dry run reads what is there now.

A name `catalog.json` lists for another build, whose file is gone, isn't
used again either: the publish refuses it and names the `--revision` to
build instead. The build takes `--revision 2` to `99`; past that, it says
there is none left.

**`samples/bucket/catalog.json` is never uploaded**, by this tool under any
flag, or by hand. It lists this build and not the base map, terrain or
packs the bucket's lists; uploaded over the bucket's, it would drop them
from the live app.

### Taking a build back out

If a published build turns out bad, take its entry out of the bucket's
`catalog.json`, a dry run first:

```bash
node scripts/imagery/publish.ts --remove imagery/s2-quarterly/bc/2026-q3.pmtiles
```

```bash
node scripts/imagery/publish.ts --remove imagery/s2-quarterly/bc/2026-q3.pmtiles --publish
```

The same checks of the bucket's `catalog.json`; only that file's entry goes
(every one, should it be listed twice: the dry run shows each), and it
prints `checked catalog.json read back: … is no longer listed`. The
file stays in the bucket. The map still shows it while
`VITE_SATELLITE_PMTILES_URL` points at it: point that at the previous
quarter's file (or empty it, for Esri online only) and deploy, then, once
no app build in use points at it, delete the file in the dashboard. Never
put another file under its name: a fixed build goes up with `--revision`.

If the removal stops while writing `catalog.json` or reading it back, run
the same `--remove` command again: if it says there is nothing to take
out, the entry is gone, and that is the end of it; otherwise it takes it
out.

The removal leaves no entry for that area and product. To list the
previous quarter again, publish its build: its entry must be in the
`catalog.json` beside it, and a new build replaces the one for the same
area and product there. So before building a new quarter, or a
`--revision` of one (it replaces the first build's entry there too), keep a
copy of `samples/bucket/catalog.json`.

Each quarter (and each revision) is a new, immutable file. Keep the
previous one while any app build in use points at it
(`VITE_SATELLITE_PMTILES_URL`, built into each crew app release), and
never put another file under its name. Delete it only once none does.
