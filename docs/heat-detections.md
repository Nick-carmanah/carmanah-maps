# Heat detections

Satellites in orbit see heat. When one sees a patch of ground that is hotter
than the ground around it, it flags that pixel: a square about 375 m across
(VIIRS) or 1 km across (MODIS). These are the "hotspots" Gaia GPS and Windy
show. Carmanah Maps shows them as **Heat detections**, a layer under Layers,
beside Live fires.

| In Layers | Up close | Tapped |
|---|---|---|
| ![The Heat detections row in Layers, its key and its note](heat-detections/layers-key.jpg) | ![Heat squares on the streets map](heat-detections/squares-up-close.jpg) | ![What a tapped detection says](heat-detections/tapped-detection.jpg) |

The first two pictures are NASA's own public detections from 26 December
2026 on the streets map. The squares by the Peace River at Taylor sit on a
gas plant: not every heat detection is a wildfire. The third is a made-up
detection on the streets map (29 December 2026), as the card is now, with
nothing on it that saves.

## What a crew member sees

- **Layers → Heat detections.** A switch, "Updated 2 h ago · 258 shown", and
  ↻ to get a new set with signal. While it is on: a key to the marks, and a
  note on what they are and aren't. While it is off the row says "Off" and,
  once read, when the heat was updated ("Off · updated 5 min ago"; before
  that "Off · satellite heat, from NASA"), and nothing is downloaded for it
  by itself. The key comes in under the row as it is switched on, so the
  rows below it move: unlike Fire perimeters (always there, greyed while
  Live BC fires is off), it isn't kept while off, because off, the row says
  nothing about what is shown, and the key (its steps, since when the data
  run, what was thinned) does.
- **It says only what the phone holds.** When the phone has less than the 5
  days (the first days after the feed started, earlier days that didn't
  download, a day the job was down), the row says since when ("13 shown,
  data from Dec 26, 00:00"; "no heat seen since Dec 26, 00:00") and any gap
  in the warning colour ("no data Dec 22, 10:17 to Dec 23, 00:00"); the key
  shows only the steps the data reach, with the same words under it; a
  printed map's credit says it too ("as of … UTC (data from 12-26 07:00)").
  While the days kept on the phone are read it says "Reading the heat kept
  on this phone…", nothing about "no heat".
- **Zoomed out**, each detection is a round mark. Its age shows in four
  steps, by colour **and** by size, and the newest have a white middle:

  | Mark | Age (from the phone's clock) |
  |---|---|
  | red, biggest, white middle | last 12 hours |
  | orange | 12 to 24 hours ago |
  | yellow | 1 to 2 days ago |
  | grey, smallest | 2 to 5 days ago |

  Older than 5 days isn't shown (Nick: "I don't think it would be longer
  than 4 or 5 days"). Each mark has a dark edge and a white ring, so it shows
  on streets, satellite, a white GeoPDF and forest alike.
- **Up close** (from zoom 11, where a 375 m pixel is about 15 px across),
  each detection is the square the satellite saw, at its real size: the
  source gives each pixel's width and height, which grow toward the edge of
  the satellite's sweep (a VIIRS pixel can be 800 m wide there; MODIS up to
  4.8 km). The squares fade as they age and the oldest have a dashed edge.
  From zoom 13 each square says its age ("9 h").
- **Tap one**: when it was seen
  (local time and "x hours ago"), which satellite, how sure it is, how much
  heat, and one plain line: "Heat somewhere inside this square, about 380 m
  by 590 m. The mark is the square's middle, not the fire." Navigate and Add
  to route.
  A tap within about 14 px of a mark counts, for gloves. It opens the mark
  unless something under the finger is itself something you aim at: one of
  your own lines (a saved track included) or an area's drawn edge, one of your
  pins, a built-in pin, or a fire's point. Inside one of your areas or a
  fire's perimeter, where most heat lies, the mark beside the finger opens.
  On the flat map, pins and lines beside the finger count too (a pin whose
  drawn mark is within 8 px, a line within 22 px of its drawn edge), but
  never before a heat mark: with a mark and a pin or line both beside the
  finger, the mark opens, as it did before they had a reach, inside one of
  your areas near its edge too. Of many marks beside the finger, the
  nearest, a square measured to its nearest side (before, of several
  squares beside the finger, the first the map listed opened). With 3D hills
  on, and where too much is round the finger to measure (a few dozen long
  tracks from one camp are enough, two dozen can be), only heat counts
  beside the finger.
- **A heat square can't be turned into a hotspot.** Nothing on the card
  saves a pin (Nick, 2026-12-29: in a front, a pin for every detection
  would bury the map, and a square's middle can be a couple of hundred
  metres from the heat, hours old). A crew member who finds the heat marks
  it with **Mark → Hotspot**, where they stand. Hotspot pins made from a
  square by an earlier version (it had a "Mark as a hotspot" button) stay
  as they are: ordinary pins of their own, changed by nothing.
- **Send this area as a map** prints the detections on the map as the screen
  shows them, with a line in the credits: "Heat detections: NASA FIRMS, as of
  … UTC. Each square is the satellite pixel that saw heat. Not for tactical
  decisions." If the file was cut to its newest detections, or the area held
  more than the 20,000 squares one map draws, the line says so ("only the
  newest 100,000 of 211,865: there may have been heat where there is no
  square"; "only the newest 20,000 squares drawn here"). The notes beside the
  scale bar get smaller (from 5.6 pt down to 4.4 pt) only when they wouldn't
  otherwise all fit: a letter page standing up with the grid, live fires and
  heat on needs it. "As of" is when the set was last confirmed current
  against NASA's files (the daily job's last look, the row's "updated"), not
  when a satellite last passed: the newest detection can be hours older,
  since passes are a few a day and NASA posts about 3 hours after one.

  | Page, with the UTM grid and live fires on | No heat | NASA heat | NRCan heat, cut, squares capped |
  |---|---|---|---|
  | Letter or Legal, standing up | 5.6 pt | 4.8 pt | 4.4 pt |
  | Letter or Legal on its side; Tabloid either way | 5.6 pt | 5.6 pt | 5.6 pt |

  `test/pdf-credits.test.ts` holds this table, and that every credit line is
  on the page whole, on each page size both ways.

  The smallest, rendered at 232 dpi (a made-up page: a plain grey map):

  ![The footer's notes at 4.4 pt](heat-detections/print-footer-smallest.png)

### The note, word for word

> Up close, each is the square the satellite saw: the fire is somewhere
> inside it.
> Not live: satellites pass over a few times a day, and the data arrive hours later.
> Cloud and thick smoke hide heat.
> Some marks aren't wildfire: a gas flare, a slash pile, a hot roof.
> No mark doesn't mean no fire.
> Use it to know where to look, not to make tactical calls.

A tapped detection says the short form along its foot: "Not live: seen from
orbit, hours ago. Cloud and smoke hide heat, some marks aren't wildfire, and
no mark doesn't mean no fire."

## The limits, in plain words

- **Not live.** The satellites that see small fires (VIIRS on NOAA-20 and
  NOAA-21, MODIS on Aqua) circle the poles. Each passes over BC about twice a
  day, so BC gets a look every few hours, with long gaps. NASA posts what
  they saw within about 3 hours of the pass. Then the file has to reach the
  phone.
- **Hidden by cloud and thick smoke**, and by tree canopy over a ground fire.
- **Not always wildfire.** Gas flares, plants, slash piles, a hot roof, a
  volcano. The near-real-time data doesn't say which.
- **No mark is not no fire.** A fire that started and died between passes,
  one under cloud, or one too small or too cool isn't seen.
- **The fire is somewhere in the square**, not at the dot. A 375 m square
  is 14 ha; a MODIS square at the edge of its sweep is several km².
- **Smoke can fool it at night.** Over very large, intense fires NASA warns
  that a hot plume can be flagged a pixel or two off the fire.
- **NASA's own disclaimer** (LANCE): "Due to the spatial resolution and other
  characteristics of these data, their use for tactical decision-making or
  informing about conditions at a local scale are not advised." That is why
  the note says to use it to know where to look.

## Offline, and keeping it current

Heat detections are the daily feed `heat`
([daily-fire-data.md](daily-fire-data.md)): the hourly job reads NASA's
files, and a phone keeps the newest copy and one copy a day for the last
five days, in the same shared store as the fire data (`carmanah-feeds`).
The map puts those days together, so what the phone holds of the last five
days stays on it without signal, shown with its age. Each day's file reaches
back to the start of the day before, so a phone holds the full five days
only once it has five days' files: not in the first days after the feed
starts, nor when an earlier day didn't download (the row then says so).

- **While the layer is on** it keeps itself current as Live fires does: on
  opening, when the app comes back to the front, and when the phone gets
  signal back, if the copy is over 15 minutes old; and every hour while the
  app stays open. ↻ asks at once. An hour with nothing new costs one small
  file (the index: about 1 kB with five days in it).
- **While it is off** nothing is read or downloaded by itself: the copy on
  the phone can be a few MB, and isn't read at every start for a layer
  nobody looks at. Switched off part way through an update, no earlier day
  starts downloading (one already coming finishes) and nothing is said.
  Switched on, it is read and, if it is over 15 minutes old, refreshed; with
  nothing on the phone, or earlier days left when it was switched off, it is
  asked for at once.
- **"Updated"** is when the job last looked at NASA's files, not when the
  detections were first fetched: NASA's files often don't change for hours
  between passes, and the day's file is then left as it is.
- **Old:** after a day the row says "Old: updated 36 h ago … Tap ↻ with
  signal." in the warning colour; after 5 days nothing is left to show and it
  says so.
- **Our copy at any age.** A phone can't fetch NASA's files itself (NASA's
  server doesn't let a web page read them), so it takes our copy however old
  it is: if the job stops, the phone still gets the newest copy there is,
  with its age. (Live fires, which a phone can fetch from BC Wildfire Service
  itself, goes there instead once our copy is 3 hours old.)
- **The phone's clock.** A copy made more than a day after the phone's
  clock isn't shown, as before: its heat would all show as new. The row says
  "Some are dated after this phone's clock and aren't shown: check its date
  and time." Nothing is deleted: with the clock set right they show again. A
  check "later" than the clock is given as a time ("Updated Jul 20, 14:17"),
  not "just now", and the automatic checks carry on.
- **One weak bar.** Downloads use the app's time limit
  ([no-signal.md](no-signal.md)): a weak bar gives up after about 8 s of
  silence and says so ("Couldn't update heat detections: the signal is too
  weak… Showing the ones saved 3 h ago."); a slow download that keeps coming
  is never cut off. A day file is refused past 16 MiB, counted as it
  arrives, whatever the server says its size is.

The marks re-age every few minutes as the clock moves, with no download.

## The source, and why

Researched 26 December 2026 from the sources' own pages and files. Nothing
from Gaia or Windy was used or called.

| | NASA FIRMS regional files | NASA FIRMS area API | NRCan CWFIS daily hotspots | GOES (geostationary) |
|---|---|---|---|---|
| What | `…/data/active_fire/<sensor>/csv/<name>_Canada_{24h,48h,7d}.csv` for VIIRS NOAA-20, NOAA-21 and MODIS | `/api/area/csv/[MAP_KEY]/[SOURCE]/[w,s,e,n]/[1–5 days]` | `cwfis.cfs.nrcan.gc.ca/downloads/hotspots/YYYYMMDD.csv`, one per UTC day | GOES-18 (West) Fire Detection and Characterization |
| Key | none | a free MAP_KEY (email sign-up), 5,000 requests per 10 min | none | none (NOAA's open bucket) |
| A phone can fetch it (CORS) | **no** | not with a key in the app | **yes** (`Access-Control-Allow-Origin: *`) | — |
| How fresh | NASA posts within about 3 h of the pass; the files are rewritten hourly; near-real-time only | the same, plus "real-time" (within 30 min) and "ultra real-time" (within 5 min over most of the US and southern Canada), kept up to 6 h | the day's file is rewritten during the day and finished about 06:00 UTC the next; files go missing in their outages (none for 12–14 Dec 2026) | every 10 min, in FIRMS 20–30 min later |
| Size, BC plus margin | the Canada 7-day file was 65 KB on 26 Dec | per request | the whole continent in each file: 7.3 MB for 15 Jul 2026, of which 381 rows were in BC plus the margin | — |
| Fields | time (UTC, to the minute), satellite, confidence (low/nominal/high; MODIS 0–100), fire radiative power, pixel width and height | the same | time, sensor (VIIRS or MODIS) and fire-weather model outputs; **no satellite, confidence, heat or pixel size** in the daily files | 2 km pixels under the satellite, far bigger at BC's latitude |
| Terms | open: "NASA promotes full and open sharing of data"; cite "NASA FIRMS"; read the LANCE disclaimer | the same | Open Government Licence – Canada, with CWFIS's citation | open; NOAA asks for attribution |

**Chosen: NASA FIRMS's regional Canada files, read by the daily job.** They
have everything the layer shows, they need no key, and the "Canada" file
already reaches from about 40°N to past 61°N and out to 141.7°W, so it covers
BC and every border margin by itself. They can't be fetched by a phone
(no CORS), so they go through the job.

**Fallback: NRCan CWFIS's daily files.** No key, and a phone may fetch them
directly, as Live fires fetches BC Wildfire Service. But they are thin (no
satellite, confidence, heat or pixel size: the card says "Not given by this
source" and the squares take the sensor's own size), each one is all of North
America, which is a lot to pull over one bar on a bad day, and they have
gaps. The converter reads them; the app credits them properly.

**GOES: not now.** BC is far from where GOES-West looks straight down, so its
pixels there are several km wide, FIRMS filters them for false alarms, and
FIRMS doesn't offer them in its files or API. They come every 10 minutes,
which could make them worth a separate look for "a new start since this
morning", not for drawing squares.

Since November 2026 two satellites have stopped: Suomi NPP (its Canada file
has been empty since 12 Nov) and Terra (NASA: observations ceased 1 Dec).

### What it means for freshness

A detection reaches NASA's files about 3 hours after the pass. The job reads
them every hour, so the layer is 3 to 4 hours behind the satellite, and a
phone with the layer on and signal is within the hour after that. On the
phone it is as old as its last check, and it says so.

## How big it gets

On the worst day of 2023 (23 September, Donnie Creek and northwest Alberta)
there were **139,629** detections in BC plus the margin; the worst 5 days had
**211,865** (NRCan's 2023 archive, four satellites then). The file keeps at
most **100,000**. Over that, where one spot was seen more than once only the
newest stays, and if that is still too many, the newest 100,000. Leaving out
repeats loses no place: every spot with heat keeps its newest mark, and the
key says so. Cutting to the newest does lose places seen only earlier, so
then the row itself says so in the warning colour ("… · only the newest
100,000 of 300,000: older heat isn't shown"), and the key adds that where
there is no mark there may still have been heat earlier. A cut file never
reads as "no heat here". The worst 2023 week came out at **63,795**
detections, **2.9 MB** (476 KB compressed): repeats left out, nothing cut.
The usual December day: 258 detections, 12 KB. On the daily feed each
day's file holds that day and the day before: 13 detections, 990 bytes, at
08:28 UTC on 27 December 2026 (the job's first run against NASA's own
files).

A phone reads a day file whole before keeping the newest 100,000: the
JSON is parsed first, up to the 16 MiB a phone takes at all, then cut. The
job's own files stay at most about 4.5 MB; a file near 16 MiB would take an
old phone a second or more to read.

In a busy season NASA's files change with each pass, a few times a day, so
a phone with the layer on downloads that day's file a few times a day (at
most about 4.5 MB, about 0.7 MB compressed), plus the day before's last copy
once. Between passes an hourly check costs about 1 kB (the index).

Measured on a Mac, not yet on a phone: reading a file of 100,000 detections
takes 0.08 s; handing them to the map makes one pause of about 0.4 s, from
the switch to "100,000 shown" in 0.7 s in all. Making the squares for a
close-up view over the densest part of 2023's worst day (about 5,000
squares) takes 0.007 s. The points go to the map once per download; as the
clock moves only the map's style changes. An old phone will be several times
slower: still to be measured.

## The credit

Shown in the map's corner while the layer is on, the way the others are
(docs/crew-app-handoff.md §15), and on printed maps:

- NASA FIRMS: "Heat detections: NASA FIRMS (disclaimer)", linked to FIRMS
  and to the LANCE disclaimer.
- NRCan CWFIS, when it is the source: "Heat detections: Canadian Forest
  Service. Canadian Wildland Fire Information System (CWFIS), Natural
  Resources Canada, Canadian Forest Service, Northern Forestry Centre,
  Edmonton, Alberta. Contains information licensed under the Open Government
  Licence – Canada", linked to the licence. It is long: on the smallest phones
  it covers more of the map until the credits fold away after 6 seconds.

## How it is built

| File | What is in it |
|---|---|
| `src/lib/heat/format.ts` | The file the phone reads: its shape, writing it, and reading it as untrusted (a size cap, the shape checked, rows that make no sense skipped, at most 100,000). |
| `src/lib/heat/convert.ts` | The converter: FIRMS VIIRS and MODIS CSVs and CWFIS daily and yearly CSVs in; BC plus the margin (47.5–61.5°N, 141–112°W) and the last 5 days kept; the same detection in two files once; too many thinned. Pure functions. |
| `scripts/heat/convert.ts` | The converter by hand: `node scripts/heat/convert.ts J1_VIIRS_C2_Canada_7d.csv J2_VIIRS_C2_Canada_7d.csv MODIS_C6_1_Canada_7d.csv` writes `samples/heat-detections/heat.json` and says what it kept and left out. `--now`, `--hours`, `--bbox=`, `--max`, `--out`. |
| `src/lib/feeds/heat.ts` | The daily feed `heat`: NASA's three files read by the job (each judged on its own, all three or nothing, one retry each), job only, no key; its caps, schedule and credit. Listed in `src/lib/feeds/sources.ts`. |
| `src/lib/heat/feed.ts` | The heat side of it: feed days (UTC−7), a fetch's day file (from the start of yesterday), reading one back, "the same detections as before", what makes a fresh copy unbelievable (NASA's files empty while the last copy's heat should still be in them), and what the phone shows of the days it keeps (`heatOnPhone`). Shared by the phone and the job. |
| `src/lib/heat/layer.ts` | What is shown and said: the four age steps, the card's lines, the row's status, the note, the credit, the printed line. |
| `src/hooks/useHeatDetections.ts` | The switch, the feed (`useFeed`, read only while the layer is on), the kept days put together, ↻, re-ageing as the clock moves. |
| `src/map/heat-layers.ts` | The map's layers: marks, squares made only for what is in view, the credit on the sources. |
| `src/map/tap-target.ts` | What a tap opens. Heat comes after the person's own pins, built-in pins and a fire's point, and before the person's own lines and areas, so a detection inside a drawn area opens. A fire's point now also wins over a drawn area, as a built-in pin does. A tap a finger's width off a heat mark opens it unless a line, an area's edge, a pin or a fire's point is under the finger (`pickTap`); pins and lines a finger's width off count too, but a heat mark beside the finger opens before them. |
| `src/components/HeatLayerRow.tsx`, `HeatSheet.tsx`, `HeatDetections.css` | The row and key in Layers, and the card. The card saves nothing: `test/heat-sheet.test.ts` lists every button on it. |
| `src/theme.css` | `--heat-h12`, `--heat-h24`, `--heat-d2`, `--heat-d5`, `--heat-edge`, `--heat-halo`: the same in both looks, since the map under them doesn't change. test/theme.test.ts checks each mark shows over satellite, streets, forest and a white GeoPDF. |

### The file

JSON, one detection to a line, newest first, about 45 bytes each:

```json
{"format":"carmanah-heat-detections","version":1,"source":"nasa-firms",
 "madeAt":"2026-12-27T05:48:15.166Z","hours":120,"bbox":[-141,47.5,-112,61.5],
 "found":258,"thinned":"none","t0":29963400,"sats":["Aqua","NOAA-21","NOAA-20"],
 "rows":[
[-122.0378,52.4789,2308,1,0,1,57.6,1.32,1.14],
…]}
```

Each row: longitude, latitude, minutes after `t0`, sensor (0 VIIRS, 1 MODIS),
satellite (index into `sats`, or -1), confidence (0 low, 1 nominal, 2 high,
or -1), fire radiative power in MW, pixel width and height in km (or null).
`source` says which credit to show; a source the app doesn't know is refused.

## Setting it up

Nothing to set up, and no key. Heat detections come with the daily fire
data ([daily-fire-data.md](daily-fire-data.md)): the same job, the same
five days, the same fail-closed rules and workflows.

- **The test site** carries them from the merge on: its hourly run
  (`deploy.yml`) fetches NASA's files with the fire data and publishes
  `feeds/heat/`, and the site reads its own copy
  (`VITE_FEEDS_URL=/carmanah-maps/`). The row is in Layers there.
- **The crew app** gets them once its build reads a bucket (`VITE_FEEDS_URL`,
  or `VITE_PACKS_URL`) and the bucket's job is on (`daily-feeds.yml`,
  [hosting-r2.md §9](hosting-r2.md#9-the-daily-fire-data)). Until then the
  layer isn't offered: no row in Layers, nothing on the map, since a phone
  can't fetch NASA's files itself.
- **No key.** NASA's regional files need none. A free FIRMS MAP_KEY would
  only matter for the area API (detections 5 to 30 minutes after a pass over
  parts of the US and southern Canada, and Landsat): this code doesn't use
  it. If that is ever wanted, the job would read it from a repository secret
  named `FIRMS_MAP_KEY`, set by the repository's owner, never in the app or
  this repository.

### The daily feed

- **The job** (`src/lib/feeds/heat.ts`) reads NASA's three Canada 7-day
  files, keeps BC plus the margin from the start of yesterday, and writes
  today's file. Hourly. Each of NASA's answers is capped at 128 MB, a day
  file at 16 MiB. A file that fails is asked for once more after 20 s, then
  the run fails, naming the file in the job's log ("NASA FIRMS's NOAA-21
  file: the server answered 503"), never by its address.
- **Each file judged on its own**, so a satellite missing can't pass for less
  heat. The run fails, heat stays as it was, and the log names the file,
  when one of them:
  - isn't one of NASA's hotspot files (a web page in its place);
  - has no rows at all. NASA's Canada 7-day files are never empty while
    their satellite flies: on 26 December 2026, deep winter, NOAA-20's had
    571 rows, NOAA-21's 584 and MODIS's 38 (gas flares and plants burn all
    year). The one that was empty, Suomi NPP's, was a satellite that had
    stopped. So an empty file is a gap at NASA, or a satellite that has
    stopped: then it is taken off the list (`FIRMS_CANADA_7D` in
    `src/lib/heat/feed.ts`) by a change to the code. Until then every run
    stays red and says so, and accept_drop can't override it: meanwhile no
    new heat goes out at all, from the other satellites either, so whoever
    gets the emails should make that change the same day;
  - has mostly rows that can't be read (NASA changed the layout);
  - gives none of 20 or more detections the last copy had from its satellite
    that should still be in it (NASA's 7-day files keep a detection for 7
    days). Fewer gone is believable: NASA reprocesses a pass now and then and
    withdraws a detection or a few, and one withdrawn must not hold the heat
    back for two days of red runs. Not when either copy was thinned (a busy
    week), since thinning keeps the newest of a spot whichever satellite saw
    it.
- **Nothing at all in BC** where the last copy had 20 or more that should
  still be in NASA's files is not believable either, thinned or not.
- **Refused as not believable**, the log line says how to take it anyway,
  after looking at NASA FIRMS's own map: run the workflow by hand with
  **accept_drop** ticked. The next run compares with the copy taken.
- **Feed days** are the date at UTC−7: day N runs from 07:00 UTC on N to
  07:00 UTC on N+1, worked out the same on the job and every phone.
- **Each day's file overlaps the day before**: it keeps the detections from
  the start of yesterday. NASA posts a detection about 3 hours after the
  pass, sometimes later. One seen at 15:00 on day N and posted at 01:00 on
  day N+1 isn't in day N's file (finished before it was posted) but is in
  day N+1's, and reaches phones from there.
- **The limit:** the job writes only today's file, and today's reaches back
  only to the start of yesterday. A detection posted after day N+1 has ended
  (24 to 48 hours after a pass on day N) is in no file, and never reaches a
  phone. NASA's near-real-time data normally arrive within about 3 hours.
  `test/heat-daily-feed.test.ts` holds both cases.
- **Nothing new, nothing written.** When NASA's files hold the same
  detections as an hour ago, today's file is left as it is and only the
  index's check time moves (the feed's `sameData`): phones download only the
  index.
- **Not believable** either, so the run fails, nothing changes and phones
  keep what they have: a copy dated in the future, or older than the last.
- **On the phone** the kept days are put together (`heatOnPhone`): each
  detection once, the last 5 days by the newest copy's time, at most
  100,000, only copies from the newest one's source (the map credits one).
  What they cover together, and any gap between them, goes with the set
  (`covers`): the row, the key and a printed map say no more than that.
- **The credit** travels with each copy: NASA FIRMS (a CWFIS fallback copy
  would carry NRCan's citation).
- **The fallback** source, NRCan CWFIS, is read by the converter and
  credited by the app, but the feed doesn't fetch it yet.

### Trying it on this Mac

```bash
node scripts/feeds/daily.ts --out samples/bucket --feed heat
```

```bash
VITE_FEEDS_URL=/samples/bucket/ npm run dev
```

The first fetches NASA's three files once and writes
`samples/bucket/feeds/heat/` (git ignores `samples/`); the second serves the
app with that folder as its bucket. Open the base map, Layers → Heat
detections. The converter by hand is still there for files you already
have: `node scripts/heat/convert.ts <csv files>`.

## Follow-ups

- On a first run, or after the job was down, write the earlier days too:
  NASA's 7-day files hold them, and phones would have the full five days at
  once (today the job writes only today's file, and the row says what is
  missing).
- A saved copy that can't be read looks like none on the phone: the toast
  then says none are saved.
- A detection NASA withdraws stays on phones until its day is past (up to
  five days).
- Fetch NRCan CWFIS when NASA's files stay unreachable (the converter reads
  them already).
- If Nick creates a free FIRMS MAP_KEY for the job (in its secrets, never in
  the app or this repository), the job can use the area API instead and get
  detections 5 to 30 minutes after a pass over parts of the US and southern
  Canada, plus Landsat's 30 m detections. The converter reads the API's CSV
  as it is.
- GOES-West detections for new starts between polar passes: a separate look.
- Measure loading 100,000 detections on an old iPhone and a slow Android.
