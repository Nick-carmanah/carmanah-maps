# Built-in layers

Built-in layers are reference pins that ship with the app: the medical centres
of each fire centre are the first set. They work with no signal from the first
launch after install, can be switched on and off in the Layers panel, and
can't be edited. They are not part of My Data: they aren't counted there, no
delete removes them, and they are never in an export of your own layers.

A pack is one KML file, exactly as Avenza Maps exported it, plus an entry in a
small index file. There is no database and no server: both are static files
the app is built with.

## The medical centre packs are public

The five medical centre packs (Cariboo, Coastal, Kamloops, Northwest and
Southeast fire centres; 92 pins) are committed to this repo, in
`public/reference/`. **These packs are public by the owner's decision of
2026-12-25.** They are in every build: the public test site and the crew
app.

They are the only real data in the repo. Each file is the Avenza Maps export
byte for byte; only the file name was changed. They hold facility names,
addresses, phone numbers, hours and access notes, and were read through
before they were committed: no private person's name, no email address.

## The local folder: trying a pack on your own machine

`public/reference/local/`, with its own `index.json`, is for trying a pack
on your own machine: the dev server (`npm run dev`) shows what is in it,
beside the other packs. Git ignores the folder. For anything put there:

- **Never commit it.** `.gitignore` has `public/reference/local/`, so
  `git add -A` can't pick it up, and `npm test` asks git to confirm that.
- **No build ships it.** `npm run build` (the website) and
  `npm run build:embedded` (the crew app) both leave `reference/local/` out
  of their output, even on a machine that has the folder: none of its files,
  no entry of its index, and the built app is never told it exists
  (`localWanted` in `build/reference.ts`). `test/reference-build.test.ts`
  and `test/embedded-build.test.ts` build with a made-up pack in the folder
  and find nothing of it in either build.
- **Anything in a build is public.** A store app can be unpacked by anyone
  who installs it, and a web page's files can be fetched by anyone who has
  their address. So a pack put into any build is public, whichever build it
  is and wherever it is served.
- **There is no safe way to ship a private pack yet.** It would need a way
  in that asks who the person is before the pack is handed over, and no such
  way exists. Until one does, a pack ships only once it may be public, from
  `public/reference/`.

There are no private packs today.

Code: `src/lib/reference-layers.ts` (index, loading, on/off settings),
`src/map/reference-layers.ts` (drawing), `src/hooks/useReferenceLayers.ts`,
`src/components/ReferenceLayers.tsx` (the panel rows),
`src/components/ReferencePinSheet.tsx` (a pin's details), `build/reference.ts`
(which files a build has).

## Where the files go

```
public/reference/
  index.json            committed: the public packs
  medical-cariboo.kml
  medical-coastal.kml
  medical-kamloops.kml
  medical-northwest.kml
  medical-southeast.kml
  local/                NOT in the repo (.gitignore), in no build: packs being tried
    index.json
    <pack>.kml
  sample/               committed: one invented pack, for tests
    index.json
    sample-medical-centres.kml
```

- **`public/reference/`** holds the public packs and the index that lists
  them. Everything here is public: only add a pack once its owner has agreed
  to that.
- **`public/reference/local/`** holds packs being tried on this machine,
  with their own `index.json`, as above. The dev server shows them; no build
  ships them.
- **`public/reference/sample/`** is invented data (made-up places, 555 phone
  numbers) in the same shape as an Avenza export. The unit tests read it. It
  is left out of every build and of the dev server, so invented places never
  sit beside real ones, unless one is started with `REFERENCE_SAMPLE=1` to
  test with it.

The three indexes are merged in that order. If two list the same `id`, the
later one wins, so on the dev server a pack in `local/` stands in for a
committed pack with the same id (a way to try a new version of one).

A build with no packs at all (an empty index and no local folder) shows no
"Built-in layers" section in the Layers panel.

## The index file

`index.json`, in the same folder as the pack files it lists:

```json
{
  "version": 1,
  "packs": [
    {
      "id": "medical-cariboo",
      "title": "Cariboo Fire Centre",
      "group": "Medical centres",
      "file": "medical-cariboo.kml",
      "symbol": "medical",
      "asOf": "2024-10",
      "pins": 8
    }
  ]
}
```

| Field | | |
|---|---|---|
| `id` | required | Lower-case letters, digits and `-`. Never change it: each person's on/off choice is saved by id. |
| `title` | required | The pack's row in the Layers panel. |
| `file` | required | The KML file's name. Same folder, no sub-folders. Letters, digits, spaces, `.`, `_`, `-`; must end in `.kml`. It's also the name the file has when shared. |
| `group` | optional | Packs with the same group share one master checkbox ("Medical centres"). Default "Other". |
| `symbol` | optional | Pin symbol for every pin in the pack: one of the app's symbol keys (`medical`, `hospital`, `helispot`, … listed in `docs/symbols.md`, or an `nwcg-…` key from `src/lib/nwcg.ts`). Without it each pin is drawn as an imported pin would be: Avenza's first-aid icon as `medical` (`src/lib/avenza-icons.ts`), anything else as a plain dot. |
| `asOf` | optional | When the information was last checked: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Shown on every pin: "information as of October 2024 · confirm before relying on it". |
| `credit` | optional | One line on where the information came from, shown under the pack's name. The medical centre packs have none. |
| `pins` | optional | How many placemarks the file has, so the panel can show the count before the pack is loaded. `npm test` checks it. |

An entry the app can't use is skipped and explained in the browser console
(`[built-in layers] …`); the other packs still load.

## The pack file

A KML file as Avenza Maps exports a layer (Layers → Export → KML): one
`<Folder>` of `<Placemark>`s, each with a `<Point>`. The app reads each
placemark's name, position and elevation, its notes (Avenza's `Description`
field, or `<description>`), its date, and any other fields that have a value.
Don't edit the file: "Share" in the Layers panel sends it on unchanged, so it
opens in Avenza again.

Only placemarks are used; lines and areas in a pack are ignored. KMZ isn't
supported (export KML, without photos).

## Add or update a pack

1. Export the layer from Avenza Maps as KML.
2. Put the file in `public/reference/` if the pack may be public, or in
   `public/reference/local/` to try it on the dev server first (it goes no
   further from there). A short plain name is best,
   e.g. `medical-cariboo.kml`; the name Avenza gave it works too. Copy the
   file; don't open and save it, so it stays the original.
3. Add an entry to the `index.json` in the same folder (create the file from
   the example above if it isn't there). To update a pack, replace its file
   and change `asOf` and `pins`; keep the `id`.
4. Run `npm test`. It loads every pack on this machine, the `local/` ones
   included (`test/reference-packs.test.ts`), and fails if an index is wrong,
   a listed file is missing, a `.kml` in the folder isn't listed, or `pins`
   doesn't match.
5. `npm run dev` to look at it (restart the dev server after adding the
   `local/` folder or an index file for the first time).
6. Build as usual: `npm run build` for the website, `npm run build:embedded`
   for the crew app. Both ship the packs in `public/reference/` and nothing
   from `local/`. A pack tried in `local/` reaches a build only by moving it
   to `public/reference/`, which makes it public.

Before a public pack is committed, read the file through: it must hold only
what may be public (no private person's name, personal phone number or email
address). `git status` must never show anything under
`public/reference/local/`.

## What a build ships

| | Public packs (`reference/index.json`, `reference/*.kml`) | Packs being tried (`reference/local/`) | `reference/sample/` |
|---|---|---|---|
| Website, `npm run build` (CI, the public test site, or any machine) | **yes** | **never** | no |
| Crew app, `npm run build:embedded` (any machine, one with `public/reference/local/` too) | **yes** | **never** | no |
| Dev server, `npm run dev` | yes | yes, if the machine has them | no |
| Any of the above started with `REFERENCE_SAMPLE=1` | as above | as above | yes |

Both builds work with no signal:

- **Website**: the files are in `dist/reference/`, and the service worker
  precaches every index and pack file the build has
  (`reference/**/*.{json,kml}` in `vite.config.ts`), so they work offline
  after the first visit. The site is served under `/carmanah-maps/` on GitHub
  Pages; the app asks for the files under that path.
- **Crew app**: the files are in `dist-embedded/reference/`, the app asks for
  them under `/maps/`, and they are listed in `precache-manifest.json` like
  every other file, so the crew app's own offline cache picks them up with no
  change on its side (this build has no service worker of its own). Their
  names have no content hash. A pack keeps the file name it was given, which
  can have spaces: use each manifest entry's `url` (percent-encoded), not its
  `path`.

`test/reference-build.test.ts` (the website) and
`test/embedded-build.test.ts` (the crew app) make the two builds, each from
a public folder with a made-up pack in `local/`, and check each has the
index and the five packs, at the right path, unchanged, and listed for
offline use, and nothing of the made-up pack.

The app is told at build time which index files the build has, so it never
asks for one that isn't there. Each pack file is fetched and read the first
time its layer is on, then kept in memory.

## In the app

- Layers panel → **Built-in layers**: a row per group ("Medical centres")
  with a master checkbox and the pin count, opening to a checkbox per pack
  (one per fire centre). A build with no packs has no such section.
  Everything is on until switched off. The choice is saved per person, with
  their other settings (`carmanah-maps.<ownerId>.reference-layers` holds the
  ids switched off).
- On the map the pins are small when zoomed out; names show from zoom 9.
  They draw just under your own pins and above everything else: your areas
  and lines, live fire perimeters, the grid and an opened GeoPDF. So a
  built-in pin stays in view inside a drawn area or on an opened map.
- A tap right on things opens, in this order: your own pin, a built-in pin
  or a crew-mate's mark, a live fire's point, a heat detection, your line or
  area, a crew-mate's track, a live fire's perimeter. So a built-in pin
  opens when it lies inside one of your areas, under a line or inside a fire
  perimeter, and your own pin on the same spot still wins
  (`src/map/tap-target.ts`). Beside the finger: a heat detection first,
  then, on the flat map, a pin (a built-in one too) whose drawn mark is
  within 8 px of the finger, then the nearest line; with 3D hills on, and
  where too much is beside the finger to measure, only the heat detection,
  the nearest (of several squares, before, the first listed). While planning a route, a tap within 20 px
  of a built-in pin adds it to the route, as before.
- Tapping a pin opens its details in the pin sheet's read view
  ([pin-sheet.md](pin-sheet.md)), with nothing that edits: name, coordinates
  and elevation, the whole note with its phone numbers as links that call,
  and the fields that have a value (not Avenza's place id, nor the type its
  place search adds). Navigate and **Copy to my layers** stay in view under
  the part that scrolls, and under them the line "Built-in layer ·
  information as of October 2024 · confirm before relying on it" (from the
  pack's `asOf`). View in Google Maps and Add to route are in the part that
  scrolls.
- **Copy to my layers** makes an ordinary pin of your own, in a layer named
  after the pack's group, and opens it in the form: yours to edit, export
  and delete. It sits on top of the built-in pin, so a tap there now opens
  your copy.
- While planning a route, tapping a built-in pin adds it as a route point.
- **Share** on a pack's row sends the original KML file, under the pack's
  file name (`medical-cariboo.kml`).
- If the index or a pack can't be read when the page opens (no signal and no
  saved copy yet), nothing is kept from the failed try. It is asked for again
  when the page comes back into view, when the phone finds signal, and when
  the Layers panel opens; a missing index at most once every five seconds. A
  page that stays open for days never needs a reload to get its packs.

Screenshots (the medical centre packs, at phone size):

| | | | |
|---|---|---|---|
| ![Built-in pins on the map, zoomed out](built-in-layers/phone-map.jpg) | ![Names show from zoom 9](built-in-layers/phone-labels.jpg) | ![Built-in layers in the Layers panel](built-in-layers/phone-layers.jpg) | ![A built-in pin's details: the read view, with nothing that edits](built-in-layers/phone-pin.jpg) |
