# Hosting offline map packs on Cloudflare R2

Phase 0.4 of [the rebuild plan](avenza-rebuild-plan.md): offline basemaps for
a whole fire, up to 1,000,000+ ha. This page sets up the storage they're
downloaded from, step by step, and says what goes in it.

**Why we host them.** OpenFreeMap's free tile server allows an app to save at
most **3,000 tiles or 50 MB per download, 4 requests at a time**
([terms](https://openfreemap.org/tos/)). A 1M ha fire needs about 6,100 tiles
and 50–65 MB ([spike §3.4](native-storage-spike.md#34-what-a-real-fire-pack-weighs)).
So we cut the map data once, put it in our own bucket, and phones read it
from there.

**Why R2.** Downloads (egress) are free, it serves byte ranges, and there's
no server of ours to run: the app reads PMTiles files straight from the
bucket with `Range` requests.

---

## 1. What we host, and are we allowed to

| Data | Where it comes from | Terms |
|---|---|---|
| Vector basemap (roads, water, labels…) | OpenFreeMap's **weekly full-planet PMTiles**, `https://btrfs.openfreemap.com/areas/planet/<build>/tiles.pmtiles` (list: [files.txt](https://btrfs.openfreemap.com/files.txt)) | OpenFreeMap publishes these so people can take them elsewhere: "We also provide weekly full planet downloads both in Btrfs, MBTiles and PMTiles formats … allowing you to use the processed planet tiles with any other tool of your choice" ([README](https://github.com/hyperknot/openfreemap#readme)). The 3,000-tile cap and the ban on automated collection in the [terms](https://openfreemap.org/tos/) are about their tile server (`tiles.openfreemap.org`), which we stop using for big areas. The data is © OpenStreetMap contributors under the **ODbL**, tile schema © OpenMapTiles (**CC BY 4.0**). Attribution required: "© OpenMapTiles" and "Data from OpenStreetMap" (README, "Attribution"). Our copies are unchanged ODbL extracts, so we offer them under the ODbL too (`LICENSE.txt` in the bucket says so). |
| Terrain (hillshade, elevation) | [Terrain Tiles on AWS](https://registry.opendata.aws/terrain-tiles/), Terrarium PNG, `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png` | AWS Open Data, free to fetch. Licence depends on the source behind each area; in BC that's mainly Canada's CDEM (**Open Government Licence – Canada**) plus SRTM/GMTED (USGS, public domain, credit asked). Credits: [attribution.md](https://github.com/tilezen/joerd/blob/master/docs/attribution.md). |
| Satellite imagery | Copernicus Sentinel-2 quarterly cloud-free mosaics, built into one BC file by `scripts/imagery/` ([README](../scripts/imagery/README.md), [options](satellite-imagery-options.md)) | Copernicus Sentinel data: free, full and open, commercial use included. Credit required: "Contains modified Copernicus Sentinel data <year>". Given per file in `catalog.json` and in the file's metadata. |

The app already shows these credits on the map (MapLibre's attribution
button). `scripts/packs/bucket-LICENSE.txt` is uploaded to the bucket as
`LICENSE.txt` so anyone who finds the files knows the terms.

**Courtesy note to OpenFreeMap.** Not required by their terms, but worth a
two-line email to info@openfreemap.org saying we cut a BC extract from the
weekly planet file about once a month for an offline field app, and credit
them. They've asked people with large offline needs to talk to them.

### What it costs

R2's free tier each month: **10 GB stored, 1 million writes (Class A),
10 million reads (Class B), unlimited egress** ([pricing](https://developers.cloudflare.com/r2/pricing/)).
Above that: $0.015/GB-month, $4.50 per million writes, $0.36 per million reads.

| | Size | Notes |
|---|---|---|
| BC vector archive, z0–14 | ~1–2 GB | one per refresh; keep the last 2 |
| BC terrain archive, z0–12 | ~1.5–2 GB | terrain doesn't change; build once |
| One fire pack (ready-made) | 20–150 MB | optional |
| One fire download from a phone | ~50–150 range reads | each read = 1 Class B operation |
| Daily fire data (`feeds/`) | ~1 MB today, ~42 MB at a 2023-like peak | five days kept; the job refuses past 500 MB ([daily-fire-data.md §6](daily-fire-data.md#6-the-numbers)) |

Basemap and terrain for all of BC fit in the free 10 GB with room to spare.
Satellite imagery for BC (Sentinel-2 to z13, ~1.5–2 GB a quarter) fits in
the free 10 GB as well.
10 million free reads is ~70,000 fire downloads a month.

---

## 2. Bucket layout

One bucket, **`carmanah-maps`**, public read. Everything except
`catalog.json` (and `LICENSE.txt`) is **immutable**: a new build gets a new
name and is never written over, so phones and Cloudflare's cache can keep
files for a year, and a download that resumes after a dropped connection
can't end up with half of one build and half of another.

```
catalog.json                          what the app reads first: which archives and packs exist
LICENSE.txt                           data licences and credits (bucket-LICENSE.txt)
basemap/<area>/<build>.pmtiles        area-wide vector archive, e.g. basemap/bc/20261115_080022_pt.pmtiles
terrain/<area>/<version>.pmtiles      area-wide terrain archive, e.g. terrain/bc/v1.pmtiles
packs/<packId>/pack.json              a ready-made pack: manifest with sha256 per file
packs/<packId>/basemap.pmtiles
packs/<packId>/terrain.pmtiles
imagery/<product>/<area>/<period>.pmtiles
                                      satellite imagery (scripts/imagery), e.g.
                                      imagery/s2-quarterly/bc/2026-q3.pmtiles; listed in catalog.json "sources.imagery"
feeds/<feed>/index.json               daily data (fires): when last checked, which days exist (§9)
feeds/<feed>/<YYYY-MM-DD>.json        that feed day's copy (the date at UTC−7); five days kept, older ones deleted by the job
```

Upload headers (set by `scripts/packs/upload.ts` from `scripts/packs/layout.ts`):

| Keys | Content-Type | Cache-Control |
|---|---|---|
| `*.pmtiles`, `packs/*/pack.json` | `application/vnd.pmtiles`, `application/json` | `public, max-age=31536000, immutable` |
| `catalog.json`, `imagery/**/*.json`, `feeds/*/<day>.json` | `application/json` | `public, max-age=300` |
| `feeds/*/index.json` | `application/json` | `public, max-age=60` |
| `LICENSE.txt` | `text/plain; charset=utf-8` | `public, max-age=3600` |

**How the app uses it.** "Download this fire" takes the perimeter plus a
buffer (5 km by default), reads the area-wide archive's PMTiles index, and
fetches only the tiles inside that area with `Range` requests, a few
megabytes at a time, resuming after a dropped connection. It writes one pack
on the phone. So any fire, any imported or drawn area, works the moment a
crew needs it; nobody has to build a pack first. Ready-made packs under
`packs/` download whole, then are checked against the sha256 in `pack.json`.

### `catalog.json`

```json
{
  "format": "carmanah-catalog",
  "version": 1,
  "updated": "2026-11-18T20:00:00Z",
  "sources": {
    "basemap": [{ "area": "bc", "url": "basemap/bc/20261115_080022_pt.pmtiles", "build": "20261115_080022_pt",
                  "bounds": [-139.1, 48.2, -114.0, 60.1], "minzoom": 0, "maxzoom": 14, "bytes": 0 }],
    "terrain": [{ "area": "bc", "url": "terrain/bc/v1.pmtiles", "version": "v1",
                  "bounds": [-139.1, 48.2, -114.0, 60.1], "minzoom": 0, "maxzoom": 12, "bytes": 0 }],
    "imagery": []
  },
  "packs": [{ "id": "c40983-20261118", "name": "…", "fireNumber": "C40983",
              "bbox": [-127.1, 53.2, -126.0, 53.9], "bytes": 0, "created": "2026-11-18T20:00:00Z",
              "url": "packs/c40983-20261118/pack.json" }]
}
```

URLs are relative to the catalog. Nobody edits it by hand, except to
repair it ([§6](#6-publishing-packs), "To put it right"): the pack
publish writes and updates it ([§6](#6-publishing-packs)), and the
satellite imagery publish adds and takes out `sources.imagery` entries
([§6.1](#61-publishing-satellite-imagery)).

---

## 3. Set up R2, click by click

Everything here is in the Cloudflare dashboard, <https://dash.cloudflare.com>.
Allow 20 minutes.

### 3.1 Account and R2

1. Sign up or sign in at <https://dash.cloudflare.com>. Turn on two-factor
   authentication: **My Profile → Authentication → Two-Factor Authentication**.
2. In the left sidebar choose **R2 object storage**. The first time, Cloudflare
   asks you to turn R2 on and may ask for a payment method even for the free
   tier; nothing is charged inside the free amounts in §1.

### 3.2 The bucket

1. **R2 object storage → Overview → Create bucket**.
2. **Bucket name:** `carmanah-maps`.
3. **Location:** *Provide a location hint* → **North America West (WNAM)**
   (closest to BC). *Automatic* is fine too.
4. **Default storage class:** Standard.
5. **Create bucket**.

### 3.3 Public read access

The bucket needs a public web address. There are two kinds; start with the
first, move to the second before crews rely on it.

**A. Testing: the r2.dev address (5 minutes)**

1. **R2 object storage → Overview → carmanah-maps → Settings**.
2. Under **Public Development URL**, select **Enable**.
3. Type `allow` in the box and select **Allow**.
4. **Public URL Access** now says **Allowed**, and the page shows the address,
   like `https://pub-<long id>.r2.dev`. That's the base URL for the checks
   below and for a test build of the app.

Cloudflare rate-limits r2.dev addresses and doesn't cache them. They're for
testing only ([docs](https://developers.cloudflare.com/r2/buckets/public-buckets/)).

**B. Production: a custom domain**

An R2 custom domain must be a domain **whose DNS is run by Cloudflare, in the
same Cloudflare account**. Today `carmanahwildfire.com` uses Google's DNS
(`ns-cloud-b1…b4.googledomains.com`), so `tiles.carmanahwildfire.com` can't
be connected as things stand. (Cloudflare's CNAME-only "partial" setup, which
would avoid moving DNS, needs its Business plan.) Choose one:

| Option | What changes | When |
|---|---|---|
| **B1. A separate domain for map files** (recommended) | Register one through **Domain Registration → Register Domains** in Cloudflare (~US$10/year), e.g. a `carmanah-maps` name. Nothing about carmanahwildfire.com changes. | Any time |
| **B2. Move carmanahwildfire.com's DNS to Cloudflare** (free plan) | **Add a domain**, let Cloudflare copy the records, check every record (website, `app.`, email MX/SPF/DKIM) against Google's before switching the nameservers at the registrar. Affects the website, the crew app and email. | After the Dec 15 store launch |

Then connect it:

1. **R2 object storage → Overview → carmanah-maps → Settings**.
2. Under **Custom Domains**, select **Add**.
3. Enter `tiles.<your domain>` (e.g. `tiles.carmanahwildfire.com` after B2) and select **Continue**.
4. Check the DNS record Cloudflare will add, then **Connect Domain**.
5. Wait until the status reads **Active** (a few minutes). If it stays
   *Initializing*, use **…** next to the domain → **Retry connection**.
6. Once the custom domain works, go back to **Public Development URL** and
   **Disable** the r2.dev address.

The app's base URL is a build setting (§8), so moving from r2.dev to the
custom domain is a rebuild. Packs already on phones aren't affected.

**Our bucket today.** Its custom domain is **`https://data.carmanahmaps.com/`**,
on a separate domain for map files (B1), and the test site's
`VITE_PACKS_URL` points at it (§8). The bucket's first public address, its
r2.dev one, still answers too (step 6 hasn't been done), with the same
files.

### 3.4 CORS: let the map page read the files

The map page runs on several origins: the test website, the crew app's
website, and inside the iOS app (`capacitor://localhost`) and Android app
(`https://localhost`). The browser only lets it read ranges, ETags and sizes
if the bucket allows those origins.

1. **R2 object storage → Overview → carmanah-maps → Settings**.
2. Under **CORS Policy**, select **Add CORS policy**.
3. Choose the **JSON** tab, delete what's there, and paste the whole of
   [`scripts/packs/r2-cors.json`](../scripts/packs/r2-cors.json):

   ```json
   [
     {
       "AllowedOrigins": [
         "https://nick-carmanah.github.io",
         "https://app.carmanahwildfire.com",
         "capacitor://localhost",
         "https://localhost",
         "http://localhost:5173",
         "http://localhost:4173"
       ],
       "AllowedMethods": ["GET", "HEAD"],
       "AllowedHeaders": ["range", "if-range", "if-match", "if-none-match"],
       "ExposeHeaders": ["ETag", "Content-Range", "Content-Length", "Accept-Ranges", "Last-Modified", "Cache-Control"],
       "MaxAgeSeconds": 86400
     }
   ]
   ```

4. **Save**. Changes take up to 30 seconds.

The policy belongs to the bucket, so it holds at both of its addresses
(§3.3). Only reading is allowed (GET, HEAD). If the dashboard ever refuses
`capacitor://localhost` as an origin, replace the whole `AllowedOrigins` list
with `["*"]`: the bucket holds only public map data and is read-only to the
world, so allowing every origin gives nothing away. When a new origin needs
access (another website), add it to `r2-cors.json` in the repo first, then
paste the file again.

### 3.5 Caching (custom domain only)

Cloudflare's cache doesn't keep `.pmtiles` or `.json` files unless told to.
With the cache on, the first phone to fetch a ready-made pack pulls it from
R2 and the next ones get it from the nearest Cloudflare data centre.

1. In the dashboard, open the **domain** you connected (not R2).
2. **Caching → Cache Rules → Create rule**.
3. **Rule name:** `Tile bucket`.
4. **If incoming requests match… → Custom filter expression:**
   Field **Hostname**, operator **equals**, value `tiles.<your domain>`.
5. **Cache eligibility:** **Eligible for cache**.
6. **Edge TTL:** *Use cache-control header if present, use default Cloudflare
   caching behavior if not*.
7. **Browser TTL:** *Respect origin TTL*.
8. **Deploy**.
9. Optional: **Caching → Tiered Cache → Smart Tiered Caching** on, so one
   data centre near the bucket fills the others.

Cloudflare caches files up to **512 MB** on the free plan. The area-wide
archives are bigger, so phones read their ranges from R2 directly; that's
expected and still free to download. After editing the CORS policy, purge
the cache for the domain (**Caching → Configuration → Purge Everything**) so
cached files pick up the new headers.

### 3.6 An upload key, for this Mac only

The pack tools upload with a key that can only touch this one bucket.

1. **R2 object storage → Overview**. Under **Account Details**, next to
   **API Tokens**, select **Manage**.
2. **Create Account API token**.
3. **Token name:** `carmanah-maps upload (Nick's Mac)`.
4. **Permissions:** **Object Read & Write**.
5. **Specify bucket(s):** **Apply to specific buckets only** → `carmanah-maps`.
6. **TTL:** **Forever**, or a year with a reminder set. Either has to be
   deleted by hand if it leaks (§7). The difference: a Forever key never
   stops working by itself; a year's key stops uploads from this Mac the
   day it lapses.
7. **Create Account API Token**.
8. The next page shows an **Access Key ID**, a **Secret Access Key** and the
   **S3 endpoint** `https://<ACCOUNT_ID>.r2.cloudflarestorage.com`. The secret
   is shown **once**. Keep the page open and go straight to §4, which puts
   them into rclone on the Mac.

Never paste the keys into a chat, an email, a note, the repo or a PR. The
tools in this repo never ask for them, print them or store them: they use
rclone's own configuration on your Mac. This key can't create or delete
buckets, change settings, or reach any other bucket.

---

## 4. rclone on the Mac

rclone does the uploading (it handles the multi-gigabyte area archives in
parts).

```bash
brew install rclone
```

```bash
rclone config
```

Answer the prompts (type the bold values):

| Prompt | Answer |
|---|---|
| `e/n/d/r/c/s/q>` | **n** (new remote) |
| `name>` | **carmanah-r2** |
| `Storage>` | **s3** |
| `provider>` | **Cloudflare** |
| `env_auth>` | **false** (just press Enter) |
| `access_key_id>` | paste the **Access Key ID** |
| `secret_access_key>` | paste the **Secret Access Key** (hidden) |
| `region>` | **auto** (or Enter) |
| `endpoint>` | the S3 endpoint, `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` |
| `Edit advanced config?` | **n** |
| `y/e/d>` | **y** (keep) |
| `e/n/d/r/c/s/q>` | **s** to set a password on the config file (recommended), or **q** to quit |

The keys now live only in `~/.config/rclone/rclone.conf` (encrypted if you
set a password). Close the Cloudflare page. Check it works:

```bash
rclone lsf carmanah-r2:carmanah-maps
```

No output on an empty bucket is right; an error means a wrong key or
endpoint (run `rclone config` again and edit the remote).

To use other names, set `R2_REMOTE` and `R2_BUCKET` before the upload
commands (defaults `carmanah-r2`, `carmanah-maps`).

---

## 5. First upload and check

From the repo folder (`npm ci` done once):

```bash
node scripts/packs/upload.ts scripts/packs/bucket-LICENSE.txt LICENSE.txt
```

Then check the bucket from outside, the way phones see it (no keys needed;
use your r2.dev or custom-domain address):

```bash
npm run packs:check -- https://pub-XXXX.r2.dev/ --key LICENSE.txt
```

It checks, for every origin in `r2-cors.json`: the CORS preflight, a
`Range` read answered with `206` and the exact bytes, the ETag, and the
cache headers. There is no `catalog.json` to make by hand: the first
publish (§6) starts it. Once that has put up an archive and the catalog,
run the check without `--key`: it then also reads the catalog and tests the
first archive it lists, including that it really is a PMTiles file. Run it
again after any change in §3.

`upload.ts` refuses to overwrite an immutable file (a different size under
the same name stops it; the same size is skipped), and checks the size in
the bucket after each upload. If it can't list the folder a file goes in,
it stops without uploading: it never takes "couldn't look" for "not there".

---

## 6. Publishing packs

The pack builder ([fire-packs.md §4](fire-packs.md#4-the-builder)) cuts the
area-wide archives and fire packs; `scripts/packs/publish.ts` uploads them
with `upload.ts` and updates `catalog.json` last, so a phone never sees a
catalog entry before its files:

```bash
node scripts/packs/build-pack.ts --area bc
```

```bash
node scripts/packs/publish.ts --area samples/packs/area-bc
```

**The first publish** to a bucket with no `catalog.json` starts one. Every
publish after that changes the catalog in the bucket as it is: only the
entry it publishes, replaces or removes (and the `updated` time) changes;
everything else in the file goes back exactly as it was, satellite imagery
entries included. It reads the catalog before uploading anything, and again
just before writing it, so a publish that finished meanwhile is kept.

**If publish stops** because `catalog.json` is there but can't be read
whole (empty, cut short, not a catalog, or with an entry or list the app
couldn't read), or because rclone can't list the bucket, it says why and
stops there: nothing more is uploaded, and `catalog.json` stays as it is.
It never writes a catalog from one it couldn't read whole: that would drop
what it couldn't read. If it stops after the uploads (the catalog became
unreadable meanwhile), the files are up and `catalog.json` wasn't changed:
publishing again skips the files and finishes. `--remove-pack` with an id
the catalog doesn't list says so and changes nothing.

If `catalog.json` was there before the uploads and is **gone** after them,
publish stops too and writes no catalog: a new one would list only this
publish. The files are up. **Don't publish again until `catalog.json` is
back:** a publish now would find no catalog at all, count as the first
publish, and write one listing only itself. See "catalog.json is missing"
below.

**To put it right.** If rclone couldn't reach the bucket, try again later.
If the catalog itself is broken, look at it in the dashboard (**R2 →
carmanah-maps → Objects → catalog.json**). While you repair it by hand, run
no publish (and no other upload of `catalog.json`): one that finished in
between would be lost when your copy goes up.

- Publish named one entry or list: download the file, put that part right,
  upload it with `node scripts/packs/upload.ts <file> catalog.json`, then
  publish again. (This repair, and putting back a copy below, are the only
  times `catalog.json` is changed by hand.)
- It should list nothing yet: delete it and publish again.
- **catalog.json is missing** (it was there, and now isn't): put the last
  copy back if you have one (one you downloaded for a repair, say), with
  `node scripts/packs/upload.ts <file> catalog.json`, then publish again.
  If there is no copy, publish the base map and terrain (`--area`) and then
  every pack (`--pack`) again from the builder's output, one after another,
  never two at once. The first of them starts the new catalog and each one
  after adds to it; their files are already up and are skipped. Then list
  satellite imagery again (§6.1):
  `node scripts/imagery/publish.ts <its .pmtiles> --publish` skips the file
  and adds the entry its build wrote.
- It listed maps but can't be read at all: delete it, then publish the base
  map, terrain and each pack again from the builder's output (`--area`,
  `--pack`). Their files are already up and are skipped, and the new
  catalog lists them. Then list satellite imagery again, after them, with
  `node scripts/imagery/publish.ts <its .pmtiles> --publish` (§6.1): it
  stops on a catalog without the base map and terrain, so it can't go
  first.

Refresh rhythm: the vector archive monthly in fire season (OSM edits to
roads and trails show up), terrain never. Keep the previous vector archive
for a month after a new one, so phones mid-download can finish, then delete
it (**R2 → carmanah-maps → Objects**, select, **Delete**; deleting is free).

### 6.1 Publishing satellite imagery

Satellite imagery is built on the Mac by `scripts/imagery/` and published
with its own command, which reads, changes and writes `catalog.json` with
the pack publish's own code. Without `--publish` it is a dry run that
changes nothing and shows the file it would upload and the
`sources.imagery` entry before and after:

```bash
node scripts/imagery/publish.ts samples/bucket/imagery/s2-quarterly/bc/2026-q3.pmtiles
```

```bash
node scripts/imagery/publish.ts samples/bucket/imagery/s2-quarterly/bc/2026-q3.pmtiles --publish
```

It checks the file and the entry the build wrote for it, uploads the file,
checks the bucket has it at its size, reads `catalog.json` again (and stops
if anything changed it since the first read), then changes only that
entry, in place of the one for the same area and product (every one, should
there be more than one: the dry run shows each). A bucket with no
`catalog.json`, one that can't be read whole, or one that doesn't list the
base map and terrain stops it before anything is uploaded: imagery is never
put into a new catalog. The build's `samples/bucket/catalog.json` is never
uploaded. `--remove imagery/<product>/<area>/<period>.pmtiles` takes an
entry back out the same way (a dry run first; `--publish` to do it).
**Never start a second publish until the first has ended:** R2, through
rclone, can't write anything only if nothing else has meanwhile. An upload
checks the name is free when it begins and then sends the whole file, so
another build of the same period published meanwhile can have its file
replaced by this one's under the same name (the publish then stops and
says what to check), and a `catalog.json` written in the second or two
before this one's write isn't seen.

Then check it from outside (§5):

```bash
npm run packs:check -- https://pub-XXXX.r2.dev/ --key imagery/s2-quarterly/bc/2026-q3.pmtiles
```

With `--key`, the check also checks that `catalog.json` lists the file at
the size the bucket serves: for an `imagery/…` key, a file it doesn't list
(or no `catalog.json` at all) fails. The key is the file's name in the
bucket, as above: a whole address, a leading `/` or `./`, or an empty key is
refused. A second build of a period already published goes up under a new
name (the build's `--revision`), never over the first. Every step, what each prints, and what
to do when it stops: [scripts/imagery/README.md](../scripts/imagery/README.md),
"Publish".

---

## 7. If a key leaks, or a person leaves

1. **R2 object storage → Overview → API Tokens → Manage**.
2. Find the token, **…** → **Delete** (or **Roll** for a new secret).
3. Make a new one (§3.6) and update rclone: `rclone config` → **e** (edit)
   → `carmanah-r2`.

A leaked upload key can change files in this bucket only; it can't read
anything private (there's nothing private in it) or touch the rest of the
Cloudflare account. Re-upload from the builder's output if anything looks
wrong.

---

## 8. Pointing the app at the bucket

The map page reads `catalog.json` from one base URL, set when the app is
built: `VITE_PACKS_URL`, e.g.
`VITE_PACKS_URL=https://pub-XXXX.r2.dev/ npm run build:embedded`. Unset,
the app saves small areas only, straight from OpenFreeMap
([fire-packs.md §5](fire-packs.md#5-in-the-app)).

**The test site** takes it from a repository variable of the same name,
which the deploy workflow (`.github/workflows/deploy.yml`) passes to its
build:

1. Publish first (§6), and check the bucket from outside with
   `npm run packs:check` without `--key` (§5). Only then set the variable:
   set before the bucket has a catalog the app can read, the app says
   "Hosted offline maps can’t be reached right now, so only small areas can
   be saved", and saves small areas only.
2. Open <https://github.com/Nick-carmanah/carmanah-maps> → **Settings** →
   **Secrets and variables** → **Actions** → **Variables** tab.
3. **New repository variable**: name `VITE_PACKS_URL`, value the bucket's
   public address ending in `/`, e.g. `https://pub-XXXX.r2.dev/`. The test
   site's is the custom domain, `https://data.carmanahmaps.com/` (§3.3).
4. The next deploy uses it. To deploy now: **Actions → Deploy to GitHub
   Pages → Run workflow**.

Not set, or empty: the site is built exactly as before, without hosted
maps. The variable changes where maps come from, not the daily fire data:
while `PAGES_FEEDS` is on, the site still carries its own copy of that.
With `PAGES_FEEDS` off, phones read the fire data from this same bucket
(§9.4), so turn it off only once the bucket's own job is running (§9.3);
before that, fires would come straight from BC Wildfire Service and heat
detections would stop updating. The site's origin,
`https://nick-carmanah.github.io`, is already in `r2-cors.json` (§3.4), so
a bucket set up as there lets it read the files.

For local testing without R2, `npm run packs:serve` serves a folder laid out
like the bucket (default `samples/bucket/`, which git ignores) on
<http://localhost:8787/> with the same ranges, ETags, headers and CORS
rules. `--throttle-kbps 300` slows it to field-LTE speeds for resume tests.

---

## 9. The daily fire data

Every hour, a job on GitHub fetches BC Wildfire Service's current fires,
checks them, and keeps one file a day under `feeds/`, five days of them
([daily-fire-data.md](daily-fire-data.md)). Phones read the fires from
there first. Until the bucket exists, the test site carries these files
itself (no setup needed); the crew app's build fetches the fires from BC
Wildfire Service itself, as it does now.

Allow 15 minutes, after the bucket exists (§3).

### 9.1 A key for GitHub

A key of its own, so it can be cancelled without touching the Mac's.

1. In Cloudflare: **R2 object storage → Overview**. Under **Account
   Details**, next to **API Tokens**, select **Manage**.
2. **Create Account API token**.
3. **Token name:** `carmanah-maps daily fire data (GitHub)`.
4. **Permissions:** **Object Read & Write**.
5. **Specify bucket(s):** **Apply to specific buckets only** → `carmanah-maps`.
6. **TTL:** **Forever**, or a year with a reminder set. Either has to be
   deleted by hand if it leaks (§9.7). The difference: a Forever key never
   stops working by itself; a year's key stops the daily fire data the day
   it lapses.
7. **Create Account API Token**. Keep the page open: it shows the **Access
   Key ID**, the **Secret Access Key** (once only) and the **S3 endpoint**.

The job only ever writes and deletes under `feeds/`, but a key can't be
limited to a folder: this one could change anything in the bucket. If you'd
rather the key GitHub holds couldn't reach the map archives at all, give
the fire data a bucket of its own (§9.6).

### 9.2 Put it in GitHub

1. Open <https://github.com/Nick-carmanah/carmanah-maps> → **Settings** →
   **Secrets and variables** → **Actions**.
2. On the **Secrets** tab, **New repository secret**, three times:

   | Name | Secret |
   |---|---|
   | `R2_ACCESS_KEY_ID` | the Access Key ID |
   | `R2_SECRET_ACCESS_KEY` | the Secret Access Key |
   | `R2_ENDPOINT` | the S3 endpoint, `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` |

3. On the **Variables** tab, **New repository variable**: name
   `FEEDS_ENABLED`, value `true`.
4. Close the Cloudflare page.

GitHub hides secrets in its logs, and the job never prints them. Nobody,
including us, can read a secret back out of GitHub.

### 9.3 Try it once

1. **Actions** → **Daily fire data** → **Run workflow** → **Run workflow**.
2. In a minute or two it shows a green tick. Open it to see what it did:
   `fires: new copy for 2026-…`.
3. In a browser, open `https://<bucket address>/feeds/fires/index.json`. It
   names today's date.

From then on it runs every hour at 17 minutes past.

### 9.4 Point the app at it

Nothing more, if the app is already built with `VITE_PACKS_URL` (§8): the
fire data is read from the same address. To read it from somewhere else,
build with `VITE_FEEDS_URL` set to that address.

For the test site: add a repository variable `PAGES_FEEDS` = `false` (so it
stops carrying its own copy and redeploying hourly), and give its build
`VITE_PACKS_URL` (§8).

### 9.5 A run in red

GitHub emails when a run fails. Open it: the last lines say why, in words.
Nothing in the bucket changed. For fires, phones use BC Wildfire Service
directly once the bucket's copy is three hours old, so crews aren't left
behind. Heat detections (which a phone can't fetch from NASA itself) stay as
they were, shown with their age.

- **"couldn't fetch from NASA FIRMS"**: one of NASA's three files didn't come,
  came back with no rows at all, or with rows that couldn't be read; the
  line names which. A gap at NASA usually passes within the hour. If NASA
  says that satellite has stopped, it has to be taken off the list in the
  code (`FIRMS_CANADA_7D` in `src/lib/heat/feed.ts`). Until then every run
  stays red, and accept_drop can't override it: meanwhile no new heat goes
  out at all, from the other satellites either, so whoever gets the emails
  should make that change the same day.

- **"couldn't fetch from BC Wildfire Service"**: their service was down or
  slow. The next hour usually works.
- **"not believable, so nothing was changed"**: far fewer fires than an hour
  before (for example, none where there were 40), or heat detections where
  NASA's files lost 20 or more the last copy had (none at all in BC, or none
  from one satellite). Look at BC Wildfire Service's own map for fires, NASA
  FIRMS's for heat (the line says which source). If it's right (many fires
  declared out at once; NASA really withdrew them), run it by hand with
  **accept_drop** ticked: **Actions → Daily fire data → Run workflow**, tick
  it, **Run workflow**. It takes every refused source on that run.
- **"over the cap"**: the fire data would pass 500 MB. Tell us.
- **GitHub turned the schedule off**: it does that after 60 days without a
  change to the repository, and emails to say so. **Actions → Daily fire
  data → Enable workflow**.

### 9.6 Optional: a bucket of its own

So that the key GitHub holds can't reach the map archives: create a second
bucket (§3.2, e.g. `carmanah-fire-data`), give it a public address (§3.3)
and the same CORS policy (§3.4), make the §9.1 key for that bucket instead,
and add a repository variable `FEEDS_BUCKET` with its name. Build the app
with `VITE_FEEDS_URL` set to its address.

### 9.7 If the GitHub key leaks

As §7: delete the `carmanah-maps daily fire data (GitHub)` token in
Cloudflare, make a new one (§9.1), and replace the three secrets (§9.2:
each secret's **Update**).

