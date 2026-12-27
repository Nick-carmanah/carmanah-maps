# Heat detections

Satellites in orbit see heat. When one sees a patch of ground that is hotter
than the ground around it, it flags that pixel: a square about 375 m across
(VIIRS) or 1 km across (MODIS). These are the "hotspots" Gaia GPS and Windy
show. Carmanah Maps shows them as **Heat detections**, a layer under Layers,
beside Live fires.

| In Layers | Up close | Tapped |
|---|---|---|
| ![The Heat detections row in Layers, its key and its note](heat-detections/layers-key.jpg) | ![Heat squares on the streets map](heat-detections/squares-up-close.jpg) | ![What a tapped detection says](heat-detections/tapped-detection.jpg) |

The pictures are NASA's own public detections from 26 December 2026 on the
streets map. The squares by the Peace River at Taylor sit on a gas plant:
not every heat detection is a wildfire.

## What a crew member sees

- **Layers → Heat detections.** A switch, "Updated 2 h ago · 258 shown", and
  ↻ to get a new set with signal. While it is on: a key to the marks, and a
  note on what they are and aren't.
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
  by 590 m. The mark is the square's middle, not the fire." Navigate, Add to
  route, and **Mark as a hotspot**, which saves a Hotspot pin of your own at
  the square's middle with all of that in its notes, and opens it to change.
  A tap within about 14 px of a mark counts, for gloves. It opens the mark
  unless something under the finger is itself something you aim at: one of
  your own lines (a saved track included) or an area's drawn edge, one of your
  pins, a built-in pin, or a fire's point. Inside one of your areas or a
  fire's perimeter, where most heat lies, the mark beside the finger opens.
- **Send this area as a map** prints the detections on the map as the screen
  shows them, with a line in the credits: "Heat detections: NASA FIRMS, as of
  … UTC. Each square is the satellite pixel that saw heat. Not for tactical
  decisions." If the file was cut to its newest detections, or the area held
  more than the 20,000 squares one map draws, the line says so ("only the
  newest 100,000 of 211,865: there may have been heat where there is no
  square"; "only the newest 20,000 squares drawn here"). The notes beside the
  scale bar get smaller (from 5.6 pt down to 4.4 pt) only when they wouldn't
  otherwise all fit: a letter page standing up with the grid, live fires and
  heat on needs it.

  | Page, with the UTM grid and live fires on | No heat | NASA heat | NRCan heat, cut, squares capped |
  |---|---|---|---|
  | Letter or Legal, standing up | 5.6 pt | 4.8 pt | 4.4 pt |
  | Letter or Legal on its side; Tabloid either way | 5.6 pt | 5.6 pt | 5.6 pt |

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

## Offline

The last set downloaded stays on the phone (the shared cache, beside Live
fires) and is shown with its age. After a day the row says "Old: updated
36 h ago … Tap ↻ with signal." in the warning colour; after 5 days nothing
is left to show and it says so. A file dated more than a day after the
phone's clock isn't read ("Couldn't update heat detections: the heat
detections file is dated in the future. Check the phone's date and time.
Showing the ones saved 3 h ago."): its heat would all show as new. The heat
already on the phone stays, and so does a saved copy if the phone's clock is
later set back: it is checked against when it was saved. The marks re-age every few minutes as the
clock moves, with no download. The download uses the app's time limit
(docs/no-signal.md): one weak bar gives up after about 8 s of silence and
says so ("Couldn't update heat detections: the signal is too weak…
Showing the ones saved 3 h ago."); a slow download that keeps coming is
never cut off.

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

A detection reaches NASA's files about 3 hours after the pass. The layer is
then as fresh as the job's schedule: hourly in fire season gives 3 to 4 hours
behind the satellite; once a day gives up to about 27 hours. On the phone it
is as old as its last download, and it says so.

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
The usual December day: 258 detections, 12 KB.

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
| `src/lib/heat/feed.ts` | Heat detections as a daily feed: BC days, a fetch's day file (from the start of yesterday in BC), reading one back, putting the kept days together on the phone, and what makes a fresh copy unbelievable (NASA's files empty an hour after a busy copy). Shared by the phone and the job. |
| `src/lib/heat/layer.ts` | What is shown and said: the four age steps, the card's lines, the row's status, the note, the credit, the printed line. |
| `src/lib/heat/load.ts` | Getting the file (with the app's time limit and the size cap) and reading back the saved copy. |
| `src/hooks/useHeatDetections.ts` | The switch, the saved copy, ↻, re-ageing as the clock moves. |
| `src/map/heat-layers.ts` | The map's layers: marks, squares made only for what is in view, the credit on the sources. |
| `src/map/tap-target.ts` | What a tap opens. Heat comes after the person's own pins, built-in pins and a fire's point, and before the person's own lines and areas, so a detection inside a drawn area opens. A fire's point now also wins over a drawn area, as a built-in pin does. A tap a finger's width off a heat mark opens it unless a line, an area's edge, a pin or a fire's point is under the finger (`pickTap`). |
| `src/components/HeatLayerRow.tsx`, `HeatSheet.tsx`, `HeatDetections.css` | The row and key in Layers, and the card. |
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

## Setting it up, and what is not built here

The app reads the file from one address, set when the app is built:
`VITE_HEAT_DETECTIONS_URL`. It is public data, not a secret. **Unset, the
layer isn't offered at all**: no row in Layers, nothing on the map. That is
how the test site and the crew app ship today.

Not built here, on purpose: the job that downloads FIRMS's files and runs the
converter on a schedule, the place it puts the file, and the phone-side store
for fire data. The "Daily fire updates" work is building those as **daily
feeds** (its `src/lib/feeds/`): one file per British Columbia day in the
bucket, the newest copy fetched that day, five days kept, the job running
every source hourly, and a phone keeping one copy a day. Heat detections are
shaped to be one of those feeds, `heat`, through a thin source file added once
the feeds are on `main` (`src/lib/heat/feed.ts` has what it needs).

### The daily feed

- **Each fetch keeps the detections from the start of the BC day before it**
  up to the fetch (`feedWindowStart`): a day's file overlaps the day before.
  A phone that fetched a day at noon gets the rest of that day (the
  afternoon's passes, NASA's late postings) in the next day's file, which it
  gets as the newest, or as a day it missed. So nothing is lost whether or not
  a phone fetches a kept day again after it changed, and a phone and the job
  disagreeing by an hour about where a BC day starts (their time zone rules
  differ for BC in late 2026) can't drop anything either.
- **On the phone the kept days are put together** (`mergeHeatDays`): each
  detection once, the last 5 days by the newest copy's time, at most 100,000,
  only copies from the newest one's source (the map credits one).
- **The fallback** is the rolling 5-day set the converter makes by default:
  one file with everything, if a feed can only hold "the latest".
- A day file is about 45 bytes a detection: 5.3 KB for 26 December 2026's
  116 detections; at most 100,000 detections (about 4.5 MB).

The source file is to be about this much (`src/lib/feeds/heat.ts`, not
written yet):

```ts
export const heatSource: FeedSource<HeatFileJson, HeatFileJson> = {
  id: HEAT_FEED_ID, // 'heat'
  name: 'heat detections',
  publisher: 'NASA FIRMS',
  credit: 'Heat detections: NASA FIRMS. Not for tactical decisions (LANCE disclaimer).',
  // No fetchDirect for phones: FIRMS sends no CORS header. The job fetches
  // FIRMS_CANADA_7D as text (each up to FIRMS_FILE_MAX_BYTES) and calls
  // heatFeedData(texts, Date.now()).data.
  parse: parseHeatFeedData,
  implausible: (next, prev, now) =>
    heatImplausible(decodeHeatFile(next).set, prev && { data: decodeHeatFile(prev.data).set, fetchedAt: prev.fetchedAt }, now),
  history: (data) => data, // earlier days keep every detection
  parseHistory: parseHeatFeedData,
  maxBytes: HEAT_FEED_MAX_BYTES,
}
```

On the phone, `useHeatDetections` then takes the feed's newest copy and its
kept days, `mergeHeatDays([latest, ...days].map((d) => decodeHeatFile(d).set))`,
shows the feed's `checkedAt` as "updated", and gives up its own fetch, saved
copy (`heatdetections` in the shared cache) and ↻ to the feed's. Until then
it reads the one file at `VITE_HEAT_DETECTIONS_URL`.

What the feeds have to allow for this (raised with that work): fetching
CSV text, three files a fetch, each with its own byte cap; a source with no
key that phones still can't fetch ("job only"); a credit that can differ by
copy (a CWFIS fallback copy credits NRCan); and a phone keeping every
detection of earlier days, not a summary.

### Trying it on this Mac

1. Download the three FIRMS Canada 7-day files into their own empty folder
   under the gitignored `samples/`, for example
   `samples/heat-detections/firms-7d/` (from
   `https://firms.modaps.eosdis.nasa.gov/data/active_fire/noaa-20-viirs-c2/csv/J1_VIIRS_C2_Canada_7d.csv`,
   `…/noaa-21-viirs-c2/csv/J2_VIIRS_C2_Canada_7d.csv` and
   `…/modis-c6.1/csv/MODIS_C6_1_Canada_7d.csv`).
2. `node scripts/heat/convert.ts samples/heat-detections/firms-7d/*.csv`
3. `VITE_HEAT_DETECTIONS_URL=/samples/heat-detections/heat.json npm run dev`
   (the dev server serves `samples/`), open the base map, Layers → Heat
   detections.

## Follow-ups

- The daily job and the phone-side store (above).
- If Nick creates a free FIRMS MAP_KEY for the job (in its secrets, never in
  the app or this repository), the job can use the area API instead and get
  detections 5 to 30 minutes after a pass over parts of the US and southern
  Canada, plus Landsat's 30 m detections. The converter reads the API's CSV
  as it is.
- GOES-West detections for new starts between polar passes: a separate look.
- Measure loading 100,000 detections on an old iPhone and a slow Android.
