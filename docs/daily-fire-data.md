# Fire data that keeps itself current

BC Wildfire Service's fires and perimeters on the map now update by
themselves, a copy of each day is kept for five days, and an offline map
saved from a fire says when the fire has outgrown it. Nothing a person made
on the phone is touched by any of it.

The data is BC Wildfire Service's two public feature services, "Fire
Locations - Current" and "Fire Perimeters - Current" (BC Data Catalogue,
Open Government Licence – British Columbia): the Province's published open
data, never the BC Wildfire app or its web pages. The map credits it in its
corner as before.

| | Where |
|---|---|
| The fires source: fetch, check, what's kept | `src/lib/feeds/fires.ts` |
| Feed files and days | `src/lib/feeds/format.ts` |
| What a source is (for adding one, §7) | `src/lib/feeds/source.ts`, `src/lib/feeds/sources.ts` |
| The phone: refresh, store | `src/lib/feeds/client.ts`, `src/lib/feeds/store.ts`, `src/hooks/useFeed.ts` |
| The daily job | `scripts/feeds/`, `.github/workflows/daily-feeds.yml` |
| Maps that follow their fire | `src/lib/packs/follow.ts`, `src/lib/packs/fire-watch.ts` |
| Tests | `test/feeds-*.test.ts`, `test/packs-follow.test.ts`, `test/packs-update*.test.ts`, `test/fire-data-keeps-person-data.test.ts` |

---

## 1. On the phone: current by itself

Nobody has to tap ↻ (it's still there). The fires refresh:

- **when the app starts**, and **when it comes back to the front**, if the
  copy on the phone is over 15 minutes old;
- **when signal comes back** (the phone says it is online again), same rule;
- **every hour while the app stays open** and in front, with our bucket
  (§2); **every three hours** without it, straight from BC Wildfire Service.

Why those: BC Wildfire Service changes a fire's status and size through the
day, and its perimeters mostly once a day after the night's mapping flights.
Hourly means a crew sees a change within an hour or two. With the bucket an
hour with nothing new costs one request of about 1 kB, so hourly is cheap.
Straight from BC Wildfire Service each check downloads every fire in BC
(about 54 kB today; up to ~4 MB in a season like 2023, §6), so it checks
less often.

**Only while it's wanted.** It refreshes while the Live BC fires layer is
on, or while the phone has an offline map saved from a fire (that map needs
the latest perimeter to say whether the fire has outgrown it, §4). Someone
who uses neither spends no data on it.

**With the layer off, only our own copy.** Kept current for a saved fire
map alone, the automatic checks go to our copy (the bucket, or the test
site's) and never to BC Wildfire Service itself. BC Wildfire Service is
asked directly only while the layer is on, or when the person asks (↻ in
Layers, or **Check now** in Offline maps). With no copy of ours set up or
reachable, nothing is fetched by itself: the Offline maps sheet says how
old its comparison is and offers **Check now**. Switching the layer on asks
BC Wildfire Service at once if our copy couldn't be reached or is old.
(The master's decision for now; widening it is Nick's, §9.)

**Today's fires first.** A refresh shows the latest copy as soon as it is
fetched and checked; earlier days are fetched after it and can neither
delay it nor fail it.

**A full phone.** If the phone won't keep a copy just fetched (no space,
private browsing), it is still shown, until the app closes, and a message
says the phone couldn't save it. A later refresh that fails never puts the
older saved copy back over it: the newer fires stay, with their own age.
After a restart the saved copy shows, dated as it is. The copy an older version kept is shown
even when it can't be moved into the new store, and stays where it was.

**Quietly.** A refresh you asked for (↻), or the first one when the app
opens with the layer on, says how it went, as before. The ones that happen
by themselves say nothing; the Layers row shows the age ("updated 40 min
ago") and, when the last try failed, why ("no signal to update").

**Offline**, the last copy shows with its age, as before. A refresh that
fails changes nothing.

**What the age means.** "Updated 40 min ago" is when the fires shown were
last confirmed current: by the phone, or by the job's last check of a copy
the phone already has.

### Our bucket first, BC Wildfire Service as the fallback

With a bucket set up (§2, `VITE_FEEDS_URL`), the phone reads the fires from
it; otherwise, and whenever that doesn't work, it goes to BC Wildfire
Service itself, as the app always has. Why the bucket first:

- **One host**, the one the offline maps come from, and a small file that
  says whether anything changed. On one bar of signal, fewer and smaller
  requests matter.
- **Already checked.** The job has read the data without trusting it,
  checked it is believable (§3), and kept only what the app uses.
- **The days a phone missed.** A phone out of signal for three days gets the
  three days' edges when it's back (§5).

The phone goes straight to BC Wildfire Service when there is no bucket,
when the bucket doesn't answer, or when the job's last
check is **over 3 hours old**: a job that has stopped never leaves crews
with an older picture than the Province's own. What comes straight from BC
Wildfire Service is checked the same way the job checks it (§3). A source a
phone can't fetch itself (heat detections: NASA's server doesn't let a web
page read its files) takes our copy at any age instead: it is still the
newest there is, and it is shown with its age.

A copy on the phone is only ever replaced by one checked later. An index
checked before the phone's own copy was (the phone fetched straight from
BC Wildfire Service since, or the site serves an older run again, or a
cache's edge) leaves the phone's copy as it is, on screen and in storage,
and the earlier days it holds too; earlier days it doesn't hold at all are
still taken from it (better than none, and by the next run the phone may
be out of signal). Which is older is told by the job's own clock where it
can be: each copy keeps the job's check time of the newest index the phone
had read when it kept it (`indexAt`), and an index checked no later is
older, even when the phone's clock is slow (one that is slow stamps the
copies it fetches itself too early). A check time more than a day ahead of
the phone's clock is never kept as the newest seen, so one job run with a
wrong clock can't hold phones off later copies (heat detections have no
other way in). So on a phone whose clock is more than a day behind, no
check time is kept at all (every index looks more than a day ahead of it),
and an older index served again can be taken again there; it never gets
stuck, as any newer index is still taken. An earlier day the phone took from the bucket is replaced
only by a copy the job fetched later. A check time ahead of the phone's
clock (stamped while the clock was fast) counts for nothing, so it can't
hold newer copies off once the clock is right.

### Every fire, past 1,000

Both of BC Wildfire Service's services answer at most 1,000 fires a request.
The app used to ask once (and `main` still does), so at the height of a big
season it could miss fires without saying so: 2026 had 1,482 fires in all. It now reads every page, and first asks how
many there are: the two must agree (§3).

### Perimeters within 2 m

Perimeters are kept within 2 m of BC Wildfire Service's own line. Their
lines carry a point every few metres; 2 m is under a pixel up to zoom 16 and
well inside a phone's GPS error, and it more than halves the data: the 2026
season's 322 perimeters go from 159,180 points to 66,461
(`PERIMETER_TOLERANCE_M` in `src/lib/feeds/fires.ts`). The bucket's copy and
one fetched straight from BC Wildfire Service are simplified by the same
code, once, so they are alike; reading a copy again never changes it.

---

## 2. The bucket's files

Same bucket as the offline maps ([hosting-r2.md](hosting-r2.md)), under
`feeds/`, and, until the bucket exists, on the test site itself (§3):

```
feeds/<feed>/index.json          the "latest": when the job last checked, and which days exist
feeds/<feed>/<YYYY-MM-DD>.json   that feed day's newest copy
```

**A feed day** is the date at UTC−7: day N runs from 07:00 UTC on N to
06:59:59 UTC on N+1 (`dayOf` in `src/lib/feeds/format.ts`). A fixed offset,
not a time zone, so the job and every phone agree whatever time-zone data
each has: Node 22 has BC at UTC−8 in winter, newer browsers have it on
UTC−7 all year. UTC−7 is BC's clock all through fire season under either
rule. Times shown to people ("as of 14:00") are in the phone's own time.

`index.json` is small (about 300 bytes) and read on every refresh:

```json
{
 "format": "carmanah-feed-index",
 "version": 1,
 "feed": "fires",
 "checkedAt": "2026-12-27T05:37:24Z",
 "days": [
  { "day": "2026-12-26", "bytes": 160393, "sha256": "030c6b80…", "fetchedAt": "2026-12-27T05:37:24Z" }
 ]
}
```

A day file is that day's last copy:

```json
{ "format": "carmanah-feed", "version": 1, "feed": "fires", "day": "2026-12-26",
  "fetchedAt": "2026-12-27T05:37:24Z", "credit": "Fires: BC Wildfire Service. Contains information licensed under …",
  "data": { "points": { "type": "FeatureCollection", … }, "perimeters": { "type": "FeatureCollection", … } } }
```

- Five days are kept: today and the four before it. The job deletes older
  ones.
- `credit` travels with each copy: a source with more than one publisher
  gives each copy its own.
- Today's file is rewritten through the day, only when the data changes.
  When it hasn't, only `index.json` is rewritten (its `checkedAt`).
- The day file is written before the index, so the index never names a file
  that isn't there. The phone asks for `<day>.json?v=<sha256 prefix>`, so no
  cache along the way can hand it an older copy, and checks the sha256.
- Cache-Control: `index.json` 60 s, day files 300 s
  (`scripts/packs/layout.ts`).

`VITE_FEEDS_URL` is the base URL the feeds are read from: the bucket, or
`/carmanah-maps/` for the test site's own copy. Unset, it is
`VITE_PACKS_URL` (the same bucket); both unset (the crew-app build today),
the phone fetches fires straight from BC Wildfire Service.

---

## 3. The daily job

`scripts/feeds/daily.ts`, every hour at :17, by `.github/workflows/deploy.yml`
for the test site and by `.github/workflows/daily-feeds.yml` for the bucket,
or by hand on the Mac. For each source (fires, and heat detections) that is
due (a source says how often it wants fetching, `jobEveryMinutes`: both
every hour; one that isn't due is left exactly as it is). For fires (heat
detections: NASA FIRMS's three files, each judged on its own,
[heat-detections.md](heat-detections.md#the-daily-feed)):

1. **Fetch** from BC Wildfire Service: the count, then every page, within a
   time limit (90 s a request) and a size cap (60 MB an answer).
2. **Read without trusting it**: GeoJSON of the right shape, coordinates
   inside BC (with a wide margin), a fire number that looks like one, plain
   values only, text capped, at most 20,000 fires and 4 million perimeter
   points. A few broken fires are left out; more than one in twenty means
   the answer itself is broken.
3. **Believable?** (below)
4. **Within the caps**: the day file at most the source's `maxBytes` (fires
   40 MB), its own folder at most `maxFolderBytes` (fires 240 MB), all of
   `feeds/` at most 500 MB, counted before anything is written.
5. **Write** today's file (only if the data changed), drop days past five,
   write the index; then, with `--r2`, upload in that order and delete the
   bucket's old days.

**Fails closed.** A fetch that fails, an answer that's broken, too big or
not believable changes nothing: the earlier files stay, and the run fails in
red with the reason. Phones carry on from the bucket's copy, and go to BC
Wildfire Service themselves once it is 3 hours old (§1); heat detections,
which a phone can't fetch from NASA itself, stay as they were, shown with
their age. One source failing doesn't stop another.

### "No fires in January" or "nothing by mistake"?

Two checks tell them apart.

1. **The count must agree with what came.** The services are asked how many
   fires there are, then for the fires. "There are 40" followed by nothing is
   a mistake; "there are none" and nothing is believed, as far as the
   service goes. A layer that changed between the two (BC Wildfire Service
   updates through the day) gets one second try.
2. **Against the copy before it**, if that is under 36 hours old: no fires
   where there were 10 or more, no perimeters where there were 5 or more,
   or fewer than a quarter of the fires where there were 20 or more, is not
   believed. That catches the service itself answering "none" by mistake (a
   view being rebuilt, say), count and all. Fires go out over weeks, so in
   January the copy before an empty one was nearly empty too, and the empty
   one is believed.

If a real drop is refused (BC Wildfire Service closing many fires at once
at the end of a season), the fires it closed stay on maps for up to about
36 hours: the job refuses the drop (red), and phones that go to BC Wildfire
Service themselves run the same check against their own copy, so they keep
it too. What a person sees meanwhile: the fires as they were, with their age
in Layers ("updated 5 h ago · last update didn't look right, kept this
one"). After 36 hours the copy before says nothing about the next one, and
the drop is taken. To take it sooner, check BC Wildfire Service's own map,
then run the workflow by hand with **accept_drop** ticked: Actions → Daily
fire data → Run workflow (the bucket's), or Actions → Deploy to GitHub
Pages → Run workflow (the test site's). It applies to every source refused
on that run: if heat detections were refused too (the log says), check
NASA FIRMS's map for them first, or wait for a run where only the fires are
refused.

### On the Mac (no credentials)

```bash
node scripts/feeds/daily.ts --out samples/bucket
```

```bash
npm run packs:serve
```

The first writes into `samples/bucket/feeds/` (git ignores `samples/`); the
second serves that folder as the bucket on <http://localhost:8787/>. A build
with `VITE_FEEDS_URL=http://localhost:8787/` then reads it.

With the bucket (Nick's rclone remote, [hosting-r2.md §4](hosting-r2.md#4-rclone-on-the-mac)):

```bash
node scripts/feeds/daily.ts --r2
```

It copies the bucket's `feeds/` to a temporary folder first, so the checks
compare with what phones have. Options: `--feed <id>`, `--force` (fetch
sources that aren't due), `--accept-drop`, `--max-bytes <n>`.

### On the test site, until the bucket exists

The test site carries `feeds/` itself, so the fire data, and heat detections
(which a phone can't fetch from NASA itself), work there with no bucket and
no secrets. `.github/workflows/deploy.yml` runs on every push to `main`, by
hand, and now every hour at :17:

1. **The `feeds` job** reads the repository and nothing more: no Pages
   permission, no token, no secret. It copies the site's current
   `feeds/<feed>/` as the starting point
   (`daily.ts --out site-feeds --pull https://nick-carmanah.github.io/carmanah-maps/`):
   the index (with a cache-buster) and each listed day, every file read and
   checked before any is kept. A day file that doesn't match a cached index
   (one from before a deploy) is taken if it reads whole and is as new as
   the index says or newer; an older one is refused, so older data is never
   republished as just checked. The index is rebuilt from the files. A
   passing failure is tried again, three tries in all. Then it runs the
   job, and hands the folder on as an artifact only if the site's copy was
   read whole, or the site positively has none (every try's index answers
   404 while the site itself answers).
2. **The `deploy` job** runs the tests, builds the site as before with
   `VITE_FEEDS_URL=/carmanah-maps/`, puts the artifact's files into
   `dist/feeds/` (refusing any file that isn't `<feed>/index.json` or
   `<feed>/<day>.json`), and deploys. It runs no code on fetched data.
3. **A site without its earlier days is never published** (except by the
   step by hand below, start_fire_data_afresh). If the site's
   copy still can't be read, or the feeds job didn't finish, nothing is
   deployed: a scheduled run does nothing; a push run fails red before
   deploying, and its changes go live with the next run that can read the
   site (within the hour, if the fault passes). This holds for every
   source: a heat detections copy on the site that can't be read stops the
   fires and the app's own changes from deploying too, as a fires copy
   would. A source that couldn't be updated (BC Wildfire Service or NASA
   down, or a drop refused) keeps the site's copy and the site
   deploys. Either way a last job turns the run red and says which.
4. **An hourly run never cancels a deploy in progress**, and with
   `PAGES_FEEDS` = `false` it does nothing at all and cancels nothing.

**If every run stays red because the site can't be read** (a listed day
file that keeps answering 404, or a change of the feed format), no push
reaches the site. The way out is a step by hand, after looking at the
feeds job's log: **Actions → Deploy to GitHub Pages → Run workflow**, tick
**start_fire_data_afresh**, **Run workflow**. That publishes without the
site's earlier days (they are lost; phones keep the days they already
have) and fetches today's new. It is off by default and touches nothing
else. The red message says the same.

- It acts only when the site's copy can't be read: on a run that can read
  it, ticking it changes nothing.
- It does nothing while `PAGES_FEEDS` is `false` (no fire data is
  published then).
- If BC Wildfire Service can't be read on that run either, nothing is
  deployed (a site with no fire data at all is never published), and the
  run says so: try again later.
- If what came was refused as not believable rather than unreachable
  (the job tells the workflow, `refused`), the red message says so:
  running it again won't help by itself; check that publisher's own map,
  and if it shows the same, run it again with both start_fire_data_afresh
  and accept_drop ticked.
- Look at the map afterwards: a fresh start has no earlier copy to check a
  mistaken "no fires" against.

**Use Run workflow, not "Re-run failed jobs"** on an old run: a re-run can
reuse that run's fire data and put older data back on the site.

The feed files go in after the build, so the service worker never precaches
them, and the app's own files are byte for byte the same from one hourly
deploy to the next (checked: two builds of one commit), so phones don't
download the app again each hour. GitHub Pages serves files with a 10-minute
cache, so the site's copy can be up to ~70 minutes old.

When the bucket exists, set the repository variable `PAGES_FEEDS` to
`false`: the hourly deploys stop, and the website build reads the bucket
(`VITE_PACKS_URL`, [hosting-r2.md §8](hosting-r2.md#8-pointing-the-app-at-the-bucket)).

### The bucket's workflow

`.github/workflows/daily-feeds.yml`: hourly and by hand, nothing else; reads
the repository and nothing more (`permissions: contents: read`); actions
pinned as the other workflows pin them; `npm ci --ignore-scripts`. rclone
is pinned too: the version the Mac uses, from rclone's GitHub release,
checked against its published SHA-256 before it is installed (Ubuntu's own
rclone, 1.60.1, made every upload log a failed first try against R2: it
followed each upload with a HEAD naming the object's version id, which R2
answers "501 NotImplemented"). So an `ERROR` line in the log is a real one.
The R2 secrets reach rclone only, as its own environment variables, in one step;
nothing prints them. The job never prints a URL (a publisher's key could be
in one), and anything fetched that it prints is made one line with no
GitHub workflow commands in it. It runs only once the repository variable
`FEEDS_ENABLED` is `true`: Nick's steps are in
[hosting-r2.md §9](hosting-r2.md#9-the-daily-fire-data).

Deleting in the bucket can only name a feed's dated files
(`feeds/<feed>/YYYY-MM-DD.json`): nothing else can be deleted from the job.

GitHub turns off scheduled workflows in a public repository after 60 days
without a commit (both of these), and emails to say so. Turn them back on in
the Actions tab. Meanwhile phones fetch fires from BC Wildfire Service
directly.

---

## 4. Offline maps that follow their fire

A map saved from a fire (Offline maps → A fire) already remembers the fire's
number, the perimeter it was cut around and its buffer. Each time the fire
data updates, each such map is compared with that fire's perimeter today,
and the Offline maps sheet says, under the map:

- **Covers fire K10000 as it is now (1,240 ha).**
- **Fire K10000 has grown: 1,000 ha when saved, 1,300 ha now.** Then either
  "This map no longer reaches as far around it" (the fire is still inside the
  map, but the buffer around it isn't) or "Part of the fire is outside this
  map". And a button: **Update: see the size first**. It states no figure:
  what an update downloads is the whole map again, at every zoom the map
  holds, and only the next step counts that. (A figure worked out from the
  deepest zoom alone, tried first, was about six times too much for a small
  map, whose bytes are mostly its coarse tiles, which an update barely adds
  to: 5.5 MB said, 0.7 MB planned, 0.9 MB downloaded.)
- **Fire K10000 is out. You can delete this map to free 9.8 MB; nothing is
  deleted unless you do.** "Out" means BC Wildfire Service no longer lists
  the fire, in fire data from the last two days. A map is never deleted by
  itself.

"Now" is said only while the fire data is fresh (checked within 3 hours).
With older data each line gives its date instead ("Covered fire K10000 as
it was on Dec 21, 14:05 … the newest fire data on this phone"; "1,300 ha
on Dec 21, 14:05"), and above the list the sheet says when the fire data
is from, with **Check now**. Someone five days out of signal reads that the
comparison is five days old.

The first time a refresh finds a fire has outgrown a saved map, the app also
says so once in a message at the bottom of the screen, again with no
figure: "Update it in Offline maps: it shows the size before anything
downloads."

The comparison is made in map tiles at the deepest zoom (z14). Both outlines
are simplified alike (~20 m, as `pack.json` stores them) and today's buffer
is taken 100 m smaller, so a line redrawn a few metres differently never
reads as growth.

| Grown past the map (Dark) | The same (Sunlight) | Update, step two: what really downloads | Updating | Updated |
|---|---|---|---|---|
| ![Offline maps: "Madeup Ridge (K19999), 5.8 MB, Dec 22, 2026. Fire K19999 has grown: 1237 ha when saved, 5405 ha now. Part of the fire is outside this map." and a button "Update: see the size first"](daily-fire-data/offline-dark.jpg) | ![The same sheet in the Sunlight look](daily-fire-data/offline-sunlight.jpg) | ![After the first tap: "Downloads about 2.4 MB: the whole map again, around the fire as it is now and all this map covers. It needs 2.4 MB free on the browser while both are kept; this map (5.8 MB) is removed once the new one is complete. 260 tiles from the map server." with Download and Cancel](daily-fire-data/offline-update-confirm-dark.jpg) | ![The old map: "Updating: this map stays until the new one is complete", and the new one below it downloading](daily-fire-data/offline-updating-dark.jpg) | ![One map left, dated Dec 26: "Covers fire K19999 as it is now (5405 ha)"](daily-fire-data/offline-updated-dark.jpg) |

A made-up fire, in the website build at phone size. The Dec 22 map was
put on the phone by hand for the pictures, with made-up file sizes. The
step-two picture is from the version before the button lost its figure;
its words are unchanged. The last two pictures are from the first version
of this page, whose
"Updating" and "Covers" lines are unchanged; that update was real (tile by
tile, there being no bucket on this test).

**Update**, with signal, is two taps. The first works out the update (it
reads the hosted maps' index, a few hundred kB) and shows what it really
downloads: the whole map again, its exact size, that it needs that much
free while both are kept, and, as the ordinary download does, when part of
it is outside the hosted maps. **Download** starts it; **Cancel** doesn't.
The step is kept by the download manager, not the sheet: close Offline
maps and open it again, and it is where it was (still working out the
size, or the size with Download and Cancel). If it can't start, the map is
let go and the reason shown.

**A download takes its name when it starts.** A size worked out (Check
size, or an update's first step) comes with a name for the new map
(`k10000-20261228`), and the download may start much later. As it starts,
on every path (Download an area, Update, a ready-made map), its name is
checked again and held until it is on the list
(`claimId` in `src/lib/packs/manager.ts`); if a map has been saved, updated
or is downloading under it since, it starts under a free one (`-2`, `-3`…).
A ready-made map's name is its own: if it is downloading or saved, or its
folder holds a download the list shows (a paused or failed download, of
that map or another the same name: the builder names maps the same way), it
doesn't start, and says so; that folder is left exactly as it is. A job file
the list wouldn't show (empty, broken, or naming another folder: a first
write cut short by a full phone or a stop) is no download: the ready-made map
starts over it. If reading the folder fails, it doesn't start, and says
that. So a size panel left open while the same fire's
map was updated under that name downloads beside the update, never over
it. A name picked for an update being planned is held for it, and a name
is never handed out while a download has it. "Downloading" and "Updating"
are said once the download is on the list, never before: one that didn't
start says why instead, and the size panel stays, with **Try again**.

The update covers the fire as it is now with the same buffer, everything
the old map covered (its outline, with 500 m more margin), **and every tile
the old map holds**, read from the old map itself and planned in by name
(`keepTilesOf` in `src/lib/packs/follow.ts`; kept in the download's job, so
a resumed download plans the same). It also carries, from the moment it is
planned, the maps kept beside the old map's line (below), in its job and
then its `pack.json` (`keptBeside`): so it keeps them even if the old map
is deleted while the update downloads. So however each map was made (cut
from the hosted maps, or tile by tile), however its outline was
simplified at each zoom, and however many times it has been updated, the
new map holds all of the old one. Before the old map is removed, that is
checked tile by tile, zoom by zoom, from both maps' own directories. If
the new map can't hold it all (part of the old map lies outside the hosted
maps), the old map stays beside the new one, and the confirmation says so
before anything downloads.

The new map downloads beside the old one and names it in its `pack.json`
(`replaces`). The old map keeps drawing, offline too, until the new one is
complete and checked (every file's sha256, `pack.json` written last). Then
the old one's `pack.json` goes, so it leaves the list at once; a small file
in the new map's folder (`replaced.json`, "removed" or "kept") marks the
update done, so no later start can remove any map on its account; then
the old map's folder goes. The new map's `pack.json` is never rewritten, so
it can't drop off the list. If the app stops at any point, the next start
finishes the job (`finishReplacements`): an old map that has left the list
is removed, and a folder left behind after the update was marked done goes
too. On a phone too full to write `replaced.json`, the old map's space is
given back all the same: its map files go, and only its own small record of
what its line kept stays, for the next start to write the update's record
from (with nothing kept, its whole folder goes). An update that kept its old
map and can't record it leaves both maps on the list, where either can be
deleted, and the next start tries again.

`replaced.json` also lists the maps **kept beside the update's line**
(`beside`, each by id and date): the old map, if it was kept, and every map
the old map's own record listed. So the list travels from each update to
the next:

```json
{ "replaces": "k10000-20261226", "outcome": "removed", "beside": [{ "id": "k10000-20261220", "created": "2026-12-20T18:02:11Z" }] }
```

It is written twice, first as `replaced.json.first`, then as
`replaced.json`, and both are kept. A file being written can be there,
empty, from the moment it is created (the website's own storage does that),
so this way, whenever the app stops, either there is no `replaced.json`
(the update isn't done: the next start works it out again and writes it) or
one of the two copies is whole; and if one is damaged later, or reading it
fails, the other answers. Nothing ever writes over a record that can't be
read. With neither copy readable (an earlier version's, cut short; damaged
storage) how the update ended is "not known", never "not kept": the record
is left exactly as it is, and nothing is removed or changed on its
account.

A map is called **kept beside its update** (no Update, no message when
its fire grows, a row saying why both are there and what deleting it
frees) only when a map on the phone lists that very map (the same id and
date) as kept beside its line, of the same fire. Ids come back (a fire's
maps are named by its number and the day, and a ready-made map always has
the same name), so being named proves nothing; and a new map is never given
a name that a map on the phone gives as the one it replaced. It stays kept
however many times its update is updated in turn, whether each later update
removed the map before it or kept it too, and its row names the newest map
of the line, which follows the fire now, with its date. It is compared with
its fire like any other again only once no map on the phone comes from the
update that kept it (the person deleted them). In every other case (the
update removed the old map, or ended with neither recorded) a map is
compared with its fire like any other. (A record from before `beside`, or
one that can't be read, counts for the map its update replaced, if no newer
than the update.)

| A kept, B removed by C, C removed by D | A kept by B, B kept by C |
|---|---|
| A is kept beside D. Delete D: A is compared with its fire again. | A and B are kept beside C. Delete B: A stays kept beside C. Delete C too: A is compared again. |

One update of a map at a time: while one is planned, downloading, paused
or interrupted (its job names the map, which survives a restart), Update
isn't offered for that map and a second can't start; the row says
"Updating" instead, even after a step that found it already being updated.

While a small map downloads tile by tile its row counts tiles ("Downloading
10% of 520 tiles"): its size isn't known until it is written. A map cut
from the hosted maps counts megabytes, as before.

It never downloads by itself. Crews may well want "update fire maps by
themselves on Wi-Fi", but the map page can't tell Wi-Fi from a metered
connection on an iPhone (the browser doesn't say); it would need the crew
app's native network plugin. That's a decision for Nick (§9).

---

## 5. The edge on an earlier day

The phone keeps one copy of the fire edges a day, for five days (the
outlines only), and drops older ones by itself. Layers → Live BC fires →
Fire perimeters → **Edge on an earlier day** offers the days it has: Off,
Thu 24, Wed 23… Choosing one draws that day's edge as a dashed black line
on a white casing over today's coloured edge, with its date ("Dec 24") at
the north and south tips of each part, so it reads on streets and
satellite, in Dark and Sunlight. The row says which day and when that copy
was taken. It and Fire perimeters are always in the list, greyed and not to
be changed while Live BC fires (or, for this row, Fire perimeters) is off,
so switching those on or off moves no other row at the tap. Off, this row
says nothing is drawn ("Thu 24 picked: drawn with Live BC fires and Fire
perimeters on."), and its line keeps room for two lines, which each of its
sentences fits at 320 px wide. What can still move the rows below, later:
the day buttons come as days are kept (the first time, a moment after the
fire data lands; a fifth day may start a second row of buttons; keeping
their room would mean a drop-down list instead of one-tap day buttons), and
Live BC fires' own line ("updating…", "updated 5 min ago", why an update
failed) can change length after a refresh and wrap to another line.

| Layers (Dark) | The map (Dark) | Layers (Sunlight) | The map (Sunlight) |
|---|---|---|---|
| ![Layers: Live BC fires on, Fire perimeters on, "Edge on an earlier day: Dashed: the edge on Tue, Dec 22, as of 14:00. Solid: today." with buttons Off, Fri 25, Thu 24, Wed 23 and Tue 22 (chosen)](daily-fire-data/layers-dark.jpg) | ![A made-up fire: today's edge solid red, Dec 22's edge dashed black on white inside it, "Dec 22" at its top and bottom](daily-fire-data/map-dark.jpg) | ![The same Layers in the Sunlight look: the chosen day yellow with a heavy black frame](daily-fire-data/layers-sunlight.jpg) | ![The same map in the Sunlight look](daily-fire-data/map-sunlight.jpg) |

A made-up fire growing over five days, written by the real job into a
local stand-in for the bucket; the app filled the four days it had missed
from it (one request each) when Live fires was switched on.

Days fill in as the phone gets fire data, after the latest copy is shown. With the bucket (or the test
site's copy), the days a phone missed are fetched when it's back in signal,
and so is a kept day that changed there since the phone took it (a day's
file is rewritten until the day ends, so a copy from noon is replaced by the
day's last). Each is fetched by its sha256, so an unchanged day never twice.
Without either, only days the phone itself was online.

---

## 6. The numbers

### One day's fire data today (2026-12-26)

4 fires, 3 perimeters (one of them 165,909 ha), 7,264 points along the
edges once simplified.

| | Size |
|---|---|
| Day file in the bucket | 160 kB (42 kB as sent, gzipped) |
| `index.json` | 0.3 kB |
| Straight from BC Wildfire Service, all fields, unsimplified | 208 kB (54 kB gzipped) |

### At the height of a big season (estimated)

The services list only fires burning now, so the peak was estimated from a
whole season:

1. **2026 season, measured.** The perimeter service still holds all 322 of
   2026's perimeters (434,219 ha): 159,180 points, 3.7 MB of JSON, 23 bytes a
   point. A fire's edge grows with the square root of its area, and across
   those 322 the number of points is 42.7 × √ha on average.
2. **2023, the record season.** BC's historical fire perimeters (BC Data
   Catalogue) list 676 perimeters for 2023, 3.86 million ha. At 42.7 × √ha
   each: about **751,000 points**, 4.7 times 2026.
3. **Upper bound**: every one of them listed on the same day. (On a peak day
   in August most of a season's large fires are still burning; the small
   ones are out within days.)

| | 2023-like peak day |
|---|---|
| Perimeters at full detail | 17.3 MB |
| Perimeters within 2 m (as kept: 42% of the points, measured on 2026) | 7.3 MB |
| Fire locations (2,300 at ~420 bytes) | 1 MB |
| **Day file** | **~8.3 MB** (~2 MB gzipped) |

### The phone's store, by the caps

The phone keeps, per source, its latest copy (never expires: there is one)
and up to five earlier days (past five are dropped at each refresh, so a
phone that never refreshes keeps them until it does). Fires at the caps'
limit (40 MB a day file) would be ~240 MB; the 2023-like estimate is
~45 MB, today ~1 MB.

### Times five days

| | Today | 2023-like peak |
|---|---|---|
| **Bucket**: 5 day files + index | 0.8 MB | ~42 MB |
| **Phone**: today's copy + 5 days of outlines (IndexedDB) | ~1 MB | ~45 MB |
| **Data**, bucket, an hour with nothing new | ~1 kB | ~1 kB |
| **Data**, bucket, a day whose data changed every hour, app open 12 h | ~0.5 MB | ~24 MB |
| **Data**, bucket, yesterday's last copy fetched the next morning | ~40 kB | ~2 MB |
| **Data**, straight from BC Wildfire Service, 8 checks a day | ~0.4 MB | ~32 MB |

The job refuses to let `feeds/` pass **500 MB**, the fires folder 240 MB,
and any fires day file 40 MB. Each source sets its own day and folder caps.

Heat detections keep every detection of each earlier day: 990 bytes for
the first real day file (27 December 2026), up to ~4.5 MB a day file and
~20 MB on a phone in a bad week ([heat-detections.md](heat-detections.md#how-big-it-gets)).
The phone's store takes that in its stride: a refresh tells which days
changed from a few bytes a day (`dayMeta`), without loading them, and a
phone with the heat layer off doesn't read them at all.

### The bucket against R2's free 10 GB

| | |
|---|---|
| BC basemap + terrain archives | ~3.4 GB |
| Satellite (when built) | ~2 GB |
| A second basemap build during a monthly refresh | ~1.2 GB |
| `feeds/`, every source, at its cap (fires at a 2023-like peak are ~0.04 GB of it) | 0.5 GB |
| **Total at the very most** | **~7.1 GB of 10 GB** |

Writes: the job writes about 3 files an hour, ~2,200 a month, against R2's
free million.

---

## 7. Adding a source

Heat detections plug in here (`src/lib/feeds/heat.ts`,
[heat-detections.md](heat-detections.md#the-daily-feed)); any later source
does the same:

1. Write `src/lib/feeds/<id>.ts` exporting a `FeedSource`
   (`src/lib/feeds/source.ts` says what each field is). No DOM, no Node,
   imports ending in `.ts`: the job and the phone run the same file.
   - `fetchDirect(get, key?, now?)`: how the job fetches it. `get(url, what)`
     gives JSON, `get.text(url, what)` text (CSV); call either as often as
     needed (several files, several pages). Each answer is capped at the
     source's `maxFetchBytes` (else `maxBytes`), and errors name `what`,
     never the URL. `now` is the run's time, the one its day file is dated
     by, for data dated itself (heat detections keep "since the start of
     yesterday").
   - `phoneFetch`: left out, a phone fetches it the job's way when it must;
     `false`, job only (a server with no CORS headers, or a key): with no
     bucket such a source is "not set up" on the phone, said nowhere as a
     problem, and with one its copy is taken at any age (§1); a function, the
     phone's own way (another publisher).
   - `keyEnv`: the repository secret a publisher key comes from.
   - `credit`, or `creditOf(data)` when copies can come from different
     publishers: the credit travels with each copy.
   - `parse` (strict, and the same copy read twice comes back the same),
     `implausible`, `history`/`parseHistory` (what a phone keeps per day).
   - `sameData(next, prev)`: is a fresh copy the same data as today's file?
     Then the file is left as it is and only the index's check time moves.
     Default: the same JSON. Heat detections say yes when only the time they
     were fetched differs.
   - `maxBytes` (an answer, and a day file), `maxFolderBytes` (its folder,
     default six day files), `jobEveryMinutes` (a number, or a function of
     the time: hourly in fire season, say; default 60).
2. List it in `src/lib/feeds/sources.ts`.
3. In the app: `useFeed(source, { wanted })` (`src/hooks/useFeed.ts`; with
   `read: false` the phone's copy isn't read until it is wanted, for a big
   copy shown only while its layer is on) gives
   the copy (`copy.credit` with it), its age (`copy.checkedAt`), whether it
   is refreshing, why it couldn't, and whether the phone can get it at all
   (`available`); `feedDayList`/`readFeedDay` (`src/lib/feeds/client.ts`)
   the earlier days, one at a time.

The job then runs it on its schedule into `feeds/<id>/`, on the test site
and in the bucket, under the same five days, fail-closed rules and
workflows, with no change to them unless it needs a key (one `env:` line for
its secret in `daily-feeds.yml`).

---

## 8. Nothing a person made is touched

Everything here is public data, kept where nobody's own things are:

| | Where | Cleared by |
|---|---|---|
| The fires shown, and five days of edges | IndexedDB `carmanah-feeds` (shared by everyone on the phone; stores `latest`, `days`, `dayMeta`) | `expireDays`: deletes only from `days` and `dayMeta`, only keys `<feed>/<date>` of the one feed it is given, only days past five. Removing a person never touches it (`test/remove-person.test.ts`) |
| The old copy older versions kept | shared `carmanah-maps` → `kv` → `livefires` | moved into `carmanah-feeds` once when the app starts, on the phone, no signal needed (a phone updated out of signal still shows its fires), then that one key removed |
| Offline maps | `maps/_packs/` | an update removes only the map of the same fire that the new, complete map names; nothing is removed because a fire is out |
| Bucket, test site | `feeds/` | the job deletes only `feeds/<feed>/YYYY-MM-DD.json`; on the test site, days past five are simply not deployed again |

A person's pins, tracks, drawn lines and areas, photos, imported maps and
layers, and settings live in their own database (`carmanah-maps.<ownerId>`),
their own folder (`maps/<ownerId>/`) and their own settings
([owner-data.md](owner-data.md)). None of the code above opens them. A line
drawn along an old edge stays exactly where it was drawn: fire data never
moves anything of anyone's.

`test/fire-data-keeps-person-data.test.ts` seeds two people's data on one
phone (each with a layer, pin, track, area, a line drawn along the fire's
Dec 20 edge, a photo, a track being recorded, an imported map and its
original, and settings), then: eight days of refreshes from the bucket and
from BC Wildfire Service with the fire growing, so Dec 20's edge is dropped;
an offline map of the fire updated; and that update stopped at each of its
writes in turn, then the app started again. After each, every byte of both
people's data is compared with what was seeded: all identical. At every
stopping point a whole map of the fire was still on the phone, and after
the restart exactly one whole map of it, nothing left half-done.

---

## 9. Not proven yet, and decisions for Nick

**Not proven:**

- **On a real phone.** The tests and a browser at phone size cover it; it
  hasn't run on an iPhone or in the crew app yet.
- **The workflows on GitHub.** The test site's hourly run starts once this
  is merged; its first run will show whether GitHub Pages takes an hourly
  deploy as planned. The bucket's can't run until the bucket exists and the
  secrets are set. The job itself ran here against BC Wildfire Service, into
  a local folder and from a local stand-in for the site; the R2 upload path
  follows `upload.ts`, whose rclone commands are already in use, but hasn't
  touched R2.
- **The peak figures** are an estimate (§6): the services only list fires
  burning now. The first summer will tell.

**Also known, for a later change:** a few broken fires in an answer (up
to 2, or 1 in 20) are left out without a word in the job's log; one bad
ring leaves out that fire's whole perimeter. The job should log how many it
left out.

**Also known: a slow phone clock.** A copy the phone fetched itself is
stamped with the phone's time. An index the phone had never read, checked
after the newest one it had read but before the phone fetched its own
copy, still looks newer to a phone whose clock is slow, so its older copy
is taken (and so are earlier days the phone fetched itself). Telling that
apart needs the server's time with each answer (the bucket would have to
expose its `Date` header to the page); not done.

**For Nick:**

1. **Nothing to do for the test site**: once merged, it carries the fire
   data by itself, hourly. When the bucket exists, turn the bucket's job on
   (three secrets and one variable,
   [hosting-r2.md §9](hosting-r2.md#9-the-daily-fire-data)) and the test
   site's off (`PAGES_FEEDS` = `false`).
2. **Updating fire maps by themselves** on Wi-Fi: wanted? It needs the crew
   app's native network plugin to tell Wi-Fi from mobile data.
3. **Perimeters within 2 m** of BC Wildfire Service's line (§1): fine, or
   keep every point (more than twice the data on phones and in the bucket)?
4. **With Live fires off**, should the automatic checks for saved fire maps
   also go to BC Wildfire Service itself when our copy can't answer? For
   now they don't (the master's decision): our copy only, BC Wildfire
   Service only when asked. Data each way, with a fire map saved and the
   layer off: our copy, an unchanged hour ~1 kB, a changed day file ~42 kB
   today and ~2 MB at a 2023-like peak (up to ~24 MB on a day it changes
   every hour with the app open 12 h); BC Wildfire Service directly, ~54 kB
   a check today and ~4 MB at peak, 8 a day (~0.4 MB today, ~32 MB at peak).
