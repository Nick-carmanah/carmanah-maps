# Built-in layers

Built-in layers are reference pins that ship with the app: the medical centres
of each fire centre are the first set. They work with no signal from the first
launch after install, can be switched on and off in the Layers panel, and
can't be edited. They are not part of My Data: they aren't counted there, no
delete removes them, and they are never in an export of your own layers.

A pack is one KML file, exactly as Avenza Maps exported it, plus an entry in a
small index file. There is no database and no server: both are static files
the app is built with.

Code: `src/lib/reference-layers.ts` (index, loading, on/off settings),
`src/map/reference-layers.ts` (drawing), `src/hooks/useReferenceLayers.ts`,
`src/components/ReferenceLayers.tsx` (the panel rows),
`src/components/ReferencePinSheet.tsx` (a pin's details), `build/reference.ts`
(which files a build has).

## Where the files go

```
public/reference/
  index.json            committed: packs cleared for the public repo
  <pack>.kml
  local/                NOT in the repo (.gitignore): packs on this machine only
    index.json
    <pack>.kml
  sample/               committed: one synthetic pack, for development
    index.json
    sample-medical-centres.kml
```

- **`public/reference/`** is for packs that may be public. The repo and the
  test site are public, so only put a file here once its owner has agreed.
- **`public/reference/local/`** is for packs that may not be public (yet). The
  folder is git-ignored. A build made on a machine that has it ships those
  packs; a build made anywhere else (CI, the public test site) has none, asks
  for none and shows no "Built-in layers" section at all.
- **`public/reference/sample/`** is invented data (made-up places, 555 phone
  numbers) in the same shape as an Avenza export. It shows on the dev server
  (`npm run dev`) and is left out of every build, unless the build is made
  with `REFERENCE_SAMPLE=1` to test one.

The three indexes are merged in that order. If two list the same `id`, the
later one wins, so a pack in `local/` stands in for a committed pack with the
same id.

To publish a pack later, move its file and its index entry from `local/` to
`public/reference/` and commit. No code changes.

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
      "credit": "Compiled by …",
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
| `symbol` | optional | Pin symbol for every pin in the pack: one of the app's symbol keys (`medical`, `helispot`, … in `src/lib/features.ts`, or an `nwcg-…` key from `src/lib/nwcg.ts`). Without it each pin is drawn as an imported pin would be: Avenza's first-aid icon as `medical` (`src/lib/avenza-icons.ts`), anything else as a plain dot. |
| `asOf` | optional | When the information was last checked: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. Shown on every pin: "information as of October 2024 · confirm before relying on it". |
| `credit` | optional | One line on who compiled it, shown under the pack's name. |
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
2. Put the file in `public/reference/local/` (or `public/reference/` if it may
   be public). A short plain name is best, e.g. `medical-cariboo.kml`; the
   name Avenza gave it works too.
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
   for the crew app.

Before committing, `git status` must not show anything under
`public/reference/local/`.

## What a build ships

Whatever is in `public/reference/` when the build runs, minus the sample:

- **Website** (`npm run build`): the service worker precaches every index and
  pack file (`reference/**/*.{json,kml}` in `vite.config.ts`), so they work
  offline after the first visit.
- **Crew app** (`npm run build:embedded`): the files are in `dist-embedded/reference/`
  and listed in `precache-manifest.json` like every other file, so the crew
  app's own offline cache picks them up with no change on its side. To ship
  packs that aren't public, make this build on the machine that has
  `public/reference/local/`.

The app is told at build time which index files exist, so a build without
`local/` never asks for it. Each pack file is fetched and read the first time
its layer is on, then kept in memory.

## In the app

- Layers panel → **Built-in layers**: a row per group with a master checkbox
  and the pin count, opening to a checkbox per pack. Everything is on until
  switched off. The choice is saved per person, with their other settings
  (`carmanah-maps.<ownerId>.reference-layers` holds the ids switched off).
- On the map the pins draw under My Data, small when zoomed out; names show
  from zoom 9.
- Tapping a pin opens its details read-only: name, coordinates and elevation,
  the whole note, the fields that have a value, and the line "Built-in layer ·
  information as of October 2024 · confirm before relying on it" (from the
  pack's `asOf`). With View in Google Maps, Navigate, Add to route, and
  **Copy to my layers**, which makes an ordinary pin of your own, in a layer
  named after the pack's group, that you can edit, export and delete.
- While planning a route, tapping a built-in pin adds it as a route point.
- **Share** on a pack's row sends the original KML file.

Screenshots (the synthetic sample pack: invented places, 555 phone numbers):

| | | | |
|---|---|---|---|
| ![Built-in pins on the map, zoomed out](built-in-layers/phone-map.jpg) | ![Names show from zoom 9](built-in-layers/phone-labels.jpg) | ![Built-in layers in the Layers panel](built-in-layers/phone-layers.jpg) | ![A built-in pin's read-only details](built-in-layers/phone-pin.jpg) |
