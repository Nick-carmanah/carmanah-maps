# Field symbols

A pin can carry a picture of what it marks: a flame for a hotspot, a wasp for
a nest, a tower, a bridge, a locked gate. There are 67, drawn for this app,
the same on every phone, and a pin keeps its symbol whichever way it is sent
from one Carmanah Maps to another.

Shared with the crew (crew-app-handoff.md §16.9), a mark goes by its key,
and the crew app holds the same table and refuses any key not on it: **a new
key is a change to the join**, shareable with the crew only once the crew
app's script lists it (`markTypes`). The safe tree is never shared as a mark:
the crew sees one only as a danger tree someone marked safe.

![Every symbol at map size on a streets map, dark ground and a white map](symbols/contact-sheet.jpg)

| On the map | In the Layers list |
|---|---|
| ![Before and after on the map](symbols/map-before-after.jpg) | ![Before and after in the Layers list](symbols/layers-before-after.jpg) |

![The pin form and the picker, before and after](symbols/picker-before-after.jpg)

All pictures here show made-up data.

## Where the code is

| | |
|---|---|
| `src/lib/symbol-set/index.ts` | The list: key, name, group, search words, other names read from files. Name matching and search. |
| `src/lib/symbol-set/glyphs.ts` | The picture inside each badge, as SVG path data. |
| `src/lib/symbol-set/adapted.ts` | Outlines taken from Maki and Temaki (CC0). |
| `src/lib/symbol-set/draw.ts` | The one description of a finished symbol, and the two ways it is drawn: SVG for the lists, pin sheet and picker; canvas for the map, the printed map and the PNG a KMZ carries. |
| `src/lib/symbol-set/recent.ts` | The symbols a person used last. |
| `src/map/symbol-images.ts` | Symbols as map images, for the map on screen and the printed map; the grey stand-in and the tries that replace it. |
| `src/components/SymbolIcon.tsx` | Draws any symbol key (or a plain pin) in a list or a button. |
| `src/components/SymbolPicker.tsx` | The full-screen picker with search. |
| `src/components/SymbolField.tsx` | The "Symbol" part of the pin form. |
| `src/components/SymbolBoundary.tsx` | Catches an error while a pin's picture is drawn and shows a plain pin instead. |
| `src/lib/symbols.ts` | Reading a symbol's name from a file, how a file shows it is ours, what choosing a symbol changes on a pin, and the PNG for a KMZ. |
| `src/lib/own.ts` | Looking a name from a file up in a table (see "Names from files are not trusted"). |

## What a pin's symbol can be

`UserFeature.symbol` (and a layer's default, `LayerStyle.symbol`) holds one of:

- a **field symbol** key from the list below (`hotspot`, `wasp-nest`);
- an **NWCG** key (`nwcg-…`, the 51 official GeoOps icons in `src/lib/nwcg.ts`, unchanged);
- `icon-<id>`: a picture that came in an imported KMZ, kept in the `icons` store;
- a key this version of the app doesn't know, from a newer version. It is
  kept as it is, but only from a file this app wrote (see "A symbol this
  version doesn't know").

Empty means a plain pin in the pin's colour. What is actually drawn is always
`displaySymbol(feature)` in `src/lib/avenza-icons.ts`.

**A key is forever.** Pins on crews' phones and files already sent carry it.
Redraw a symbol or reword its name, but never rename or reuse a key.

## The symbols

Each group has one badge shape and one colour, so the kind of thing reads from
the outline before the picture does.

| Group | Badge | Colour | New pins are filed in |
|---|---|---|---|
| Fire | circle | orange-red `#d9420b` | Hotspots |
| Hazards | diamond | yellow `#fcd116`, black picture | Hazards |
| Access | square | brown `#6b4423` | Access |
| Water | drop | blue `#1565c0` | Water & pumps |
| Operations | hexagon | near-black `#1f2933` | Operations |
| Communications and weather | hexagon | purple `#6d28d9` | Communications & weather |
| Medical | shield | green `#15803d` | Safety |
| Values at risk | house shape | slate `#475569` | Values at risk |
| Other | circle | white, dark picture and rim | Placemarks |

Operations and Communications share the hexagon: there are seven outlines
that stay distinct at this size, and nine groups. Fire and Other share the
circle the same way. In both pairs the picture carries the meaning; nothing
depends on telling two colours apart.

"Drawn from" is `own` (drawn for this app) or the outline it was adapted
from. "Also found by" are the search words in the picker.

### Fire

| Key | Name | Also found by | Drawn from |
|---|---|---|---|
| `hotspot` | Hotspot | hot spot, heat, flame, fire, smoulder, smolder, burning, hot | Maki `fire-station` |
| `spot-fire` | Spot fire | spot, spotting, ember, embers, new start, slop over, slopover | own |
| `fire-origin` | Fire origin | origin, start, point of origin, cause, ignition, where it started | own |
| `smoke` | Smoke | smoke report, smoker, smoking, plume | own |
| `ash-pit` | Ash pit | ash, stump hole, burnt out stump, burned out stump, hole, deep ash, pit | own |

### Hazards

| Key | Name | Also found by | Drawn from |
|---|---|---|---|
| `hazard` | Hazard | danger, caution, warning, watch out, unsafe | own |
| `wasp-nest` | Wasp nest | wasp, bee, bees, bee nest, hornet, yellowjacket, yellow jacket, sting, stings, nest | own |
| `danger-tree` | Danger tree | hazard tree, snag, widowmaker, widow maker, leaner, dead tree, dt | Temaki `tree_leafless` |
| `power-line` | Power line | pole, telephone pole, phone pole, telephone line, phone line, hydro, hydro line, hydro pole, utility pole, power pole, wires, transmission, transmission line, transmission tower, tower, pylon | Temaki `utility_pole` |
| `downed-line` | Downed line | line down, wire down, fallen line, live wire, power line down, electrical, shock | own |
| `propane-tank` | Propane tank | propane, gas, tank, cylinder, lpg, explosion | Temaki `propane_tank` |
| `hazmat` | Hazmat | hazardous materials, chemical, chemicals, dangerous goods, poison, toxic, skull, explosives, fuel spill | Maki `danger` |
| `steep-ground` | Steep ground | cliff, rolling rock, rolling debris, rock fall, rockfall, steep, slope, bluff, drop off | Temaki `cliff_falling_rocks` |
| `washout` | Washout | wash out, washed out, road washed out, slide, slump, erosion, undercut | own |
| `bear` | Bear | wildlife, animal, grizzly, black bear, cougar, moose, paw | Maki `veterinary` |
| `aerial-hazard` | Aerial hazard | overhead wires, wires, cable, helicopter hazard, tower, span, flight hazard | own |

`danger-tree` files new pins in "Danger trees", as it always has.

### Access

| Key | Name | Also found by | Drawn from |
|---|---|---|---|
| `bridge` | Bridge | crossing, river crossing, span, load limit | Maki `bridge` |
| `culvert` | Culvert | pipe, drain, drainage, cross drain | own |
| `gate` | Gate | barrier, fence gate, open gate | own |
| `locked-gate` | Locked gate | lock, locked, key, padlock, combination, code | Temaki `lock` |
| `road-closed` | Road closed | closure, closed, blocked, barricade, no entry, deactivated, impassable | Maki `roadblock` |
| `checkpoint` | Checkpoint | check point, traffic control, flagger, security, road block, roadblock, check in | Maki `lift-gate` |
| `turnaround` | Turnaround | turn around, pullout, pull out, room to turn, wide spot | own |
| `no-turnaround` | No turnaround | dead end, no room to turn, tight, no turn around, back out | own |
| `parking` | Parking | park, trailhead, trail head, vehicles, trucks, pull off | Maki `parking` |
| `stream-crossing` | Stream crossing | ford, creek, creek crossing, wet crossing, river | own |
| `boat-launch` | Boat launch | boat, ramp, launch, dock, barge, landing | Maki `slipway` |

### Water

| Key | Name | Also found by | Drawn from |
|---|---|---|---|
| `water` | Water source | water, creek, lake, pond, river, draft, fill site, fill | own |
| `pump` | Pump site | pump, portable pump, water pump, mark 3, wajax, wick | Temaki `powered_pump` |
| `water-tank` | Water tank | tank, bladder, pumpkin, porta tank, relay tank, reservoir, cistern | Temaki `storage_tank` |
| `hydrant` | Hydrant | fire hydrant, standpipe, municipal water | Temaki `fire_hydrant` |
| `sprinkler` | Sprinkler | sprinklers, structure protection, sps, irrigation | own |
| `hose-lay` | Hose lay | hose, hoselay, nozzle, trunk line, lateral, wye | own |
| `dip-site` | Dip site | dip, dipping, bucket, bambi, helicopter bucket | own |

### Operations

| Key | Name | Also found by | Drawn from |
|---|---|---|---|
| `camp` | Camp | fire camp, base camp, spike camp, tents, sleep | Maki `campsite` |
| `staging` | Staging | staging area, muster, marshal, assembly | own |
| `drop-point` | Drop point | drop, drop off, supplies, delivery, dp | own |
| `helispot` | Helispot | heli spot, helipad, heli, helicopter, landing, lz, pad | Maki `heliport` |
| `safety-zone` | Safety zone | safe, safety, sz, refuge, the black | own |
| `lookout` | Lookout | look out, spotter, watch, viewpoint, binoculars | Temaki `binoculars` |
| `command-post` | Command post | incident command post, incident commander post, icp, command, incident command, ic, office, hq, flag | own |
| `fuel-cache` | Fuel cache | fuel, gas, diesel, jerry can, fuel site, tidy tank | Maki `fuel` |
| `equipment-cache` | Equipment cache | gear, tools, cache, equipment, supplies, tool cache | Temaki `toolbox` |
| `heavy-equipment` | Heavy equipment | dozer, bulldozer, cat, excavator, machine, skidder, iron, equipment | Temaki `bulldozer` |
| `water-tender` | Water tender | water truck, tender, tanker, truck, engine | own |
| `crew` | Crew | people, squad, firefighters, unit, crew location, personnel | own |

`safety-zone` is the one green hexagon, and files new pins in "Safety", as it
always has.

### Communications and weather

| Key | Name | Also found by | Drawn from |
|---|---|---|---|
| `radio-tower` | Radio tower | repeater, radio repeater, repeater or radio tower, tower, antenna, radio, comms, cell tower, mast | Maki `communications-tower` |
| `cell-signal` | Cell signal | cell phone service, cell service, phone service, cell, service, reception, bars, signal, phone, coverage | own |
| `no-signal` | No signal | dead zone, no service, no cell, no reception, no coverage, no bars | own |
| `weather-station` | Weather station | weather, wind, windsock, fire weather, wx, raws | Temaki `windsock` |
| `weather-unit` | Mobile weather unit | mwu, portable weather station, weather unit, quick deploy, remote weather, portable raws, fire weather, wx | own |
| `rain-gauge` | Rain gauge | rain gage, rain, rainfall, precipitation, precip, gauge, gage, mm | own |

The last two were added after the first 64, both drawn for this app:

- **Mobile weather unit** is the weather station a crew carries in and sets
  up on a fire: wind cups on a mast on a tripod. The cups follow the NWCG's
  own sign for a mobile weather unit, which is an anemometer; the tripod says
  it is the portable one. The fixed **Weather station** stays a windsock, and
  nothing in the new picture is a pole with something flying from it. Its key
  is `weather-unit`, not `mobile-weather-unit`: see "Adding a symbol".
- **Rain gauge** is rain falling into a gauge: three drops over a
  straight-sided tube with a wide rim, the water in it and two marks.

| On the map, in both looks | In the picker, in both looks |
|---|---|
| ![The two new symbols beside the windsock on the map, Dark and Sunlight](symbols/new-symbols-map.jpg) | ![The picker's Communications and weather group, Dark and Sunlight](symbols/new-symbols-picker.jpg) |

### Medical

| Key | Name | Also found by | Drawn from |
|---|---|---|---|
| `medical` | Medical | first aid, firstaid, medic, first aid kit, attendant, aid station, ofa | own |
| `hospital` | Hospital | clinic, emergency, er, health centre, health center, doctor | own |
| `medevac` | Medevac | medivac, evacuation, extraction, air ambulance, pickup, helicopter | Maki `heliport` |

White on green, never a red cross on white: that emblem is protected by law.

### Values at risk

| Key | Name | Also found by | Drawn from |
|---|---|---|---|
| `structure` | Structure | house, home, building, residence, dwelling | Maki `home` |
| `cabin` | Cabin | shed, outbuilding, shack, hut, trapper cabin, lodge | Temaki `cabin` |
| `beehive` | Beehive | beehives, apiary, bees, bee yard, hives, honey | own |
| `livestock` | Livestock | cattle, cows, horses, animals, ranch, range, pasture, corral | Maki `slaughterhouse` |
| `power-site` | Power site | substation, generator, electrical, hydro, transformer, power, utility | Temaki `power` |
| `cultural-site` | Cultural site | heritage, archaeological, arch site, sacred, culturally modified tree, cmt | own |
| `log-deck` | Log deck | logs, landing, timber, decked wood, wood, deck | own |

### Other

| Key | Name | Also found by | Drawn from |
|---|---|---|---|
| `photo-point` | Photo point | photo, camera, picture, view | Maki `attraction` |
| `note` | Note | info, comment, memo, text, sign | own |
| `sample-plot` | Sample plot | plot, survey, sample, monitoring, cruise | own |
| `question` | Question | unknown, check, confirm, unsure, verify, not sure | own |
| `safe-tree` | Safe tree | safe, felled, cleared, all clear | own |

`safe-tree` (added 2026-12-29) is what a shared danger tree turns into on the
crew's maps when someone on the crew marks it safe
([crew-app-handoff.md §16.9](crew-app-handoff.md#169-sharing-by-kind-marks-as-well-as-tracks-a-proposal)),
and a pin of its own like any other. It is a white circle with a standing,
leafy tree and a check mark, so it can't be taken for a danger tree (a yellow
diamond with a bare tree) by colour, shape or picture. New pins are filed in
"Safe trees". It travels in every file like every other symbol, by its key.

### Other names a symbol answers to

A file names a symbol by its key, by its name, or by one of the other names
below, however it is capitalised or punctuated ("Heli Spot", `heli_spot`,
`Heli spot.png`). The search words in the tables above do not count in a
file: a file has to name the symbol. In the picker's search these other
names rank as names do.

| Symbol | Also read from a file as |
|---|---|
| `wasp-nest` Wasp nest | Bee nest, Bees nest, Wasp or bee nest |
| `danger-tree` Danger tree | Hazard tree |
| `pump` Pump site | Pump (its name until it became "Pump site") |
| `helispot` Helispot | Heli spot |
| `command-post` Command post | Incident command post, Incident commander post, ICP |
| `radio-tower` Radio tower | Repeater, Radio repeater, Repeater or radio tower |
| `cell-signal` Cell signal | Cell phone service, Cell service, Phone service |
| `rain-gauge` Rain gauge | Rain gage |
| `medical` Medical | First aid |
| `beehive` Beehive | Beehives |

### The fourteen asked for by name

Crews asked for these fourteen by name in December 2026. Each one, typed
into the picker's search as it was written, shows its symbol first, and a
pin called that in a file (a GPX `<sym>`, a CSV cell, an icon's file name)
gets that symbol. `test/fixtures/symbol-names.ts` is the list the tests run.

| Asked for as | Symbol | How it gets there |
|---|---|---|
| Pump site | `pump` Pump site | its name now (it was "Pump") |
| Cell phone service | `cell-signal` Cell signal | another name |
| Staging | `staging` Staging | its name |
| Repeater or radio tower | `radio-tower` Radio tower | another name |
| Camp | `camp` Camp | its name |
| Bridge | `bridge` Bridge | its name |
| Culvert | `culvert` Culvert | its name |
| Hazard tree | `danger-tree` Danger tree | another name |
| Heli spot | `helispot` Helispot | another name |
| Incident commander post | `command-post` Command post | another name |
| Medical | `medical` Medical | its name |
| Mobile weather unit | `weather-unit` Mobile weather unit | new symbol |
| Rain gauge | `rain-gauge` Rain gauge | new symbol |
| Safety zone | `safety-zone` Safety zone | its name |

![Four of the names typed into the picker's search](symbols/asked-names-search.jpg)

### The thirteen the app had before

`drop-point`, `helispot`, `safety-zone`, `staging`, `water`, `pump`,
`medical`, `hazard`, `danger-tree`, `hotspot`, `structure`, `beehive` and
`camp` were letter badges ("HS", "DT"). They keep their keys and automatic
layers, and are redrawn as pictures. A pin made with an older version shows
the new picture as soon as the app is updated; nothing is converted.

They keep their names too, but for one: `pump` was "Pump" and is "Pump
site". The key is the same, so pins and files are untouched, and a file
that says "Pump" (an older version named symbols by their label in GPX and
CSV) still means it.

## Sources and licences

36 pictures are drawn for this app. 30 use an outline from one of two
public-domain icon sets:

- **Maki** (github.com/mapbox/maki), CC0 1.0 Universal: 16 symbols.
- **Temaki** (github.com/rapideditor/temaki), CC0 1.0 Universal: 14 symbols.

CC0 asks for no credit and puts no condition on use. Only the outline's path
data is taken; the badge around it, the colours and the sizes are ours. The
table above names the outline each symbol uses, and `adapted.ts` holds them.

Nothing here needs attribution. No emoji art from Apple, Google or anyone
else is used or shipped. The NWCG icons are the set the app already had.

## How a symbol is drawn

- Every symbol sits in the same 40 × 40 box. The badge is about 27 to 34 px
  across, with the picture inside it in one colour.
- Around the badge is a white ring, and outside that a thin dark edge. The
  ring lifts it off satellite imagery and burnt ground; the edge holds it on a
  white GeoPDF and on pale streets. A white badge ("Other") has them the
  other way round, a dark rim and a white edge, or it would vanish on paper.
- The picture and its badge always contrast by at least 4 to 1 (tested).
- It is all filled and stroked paths: no text, no fonts. That is why it is
  the same on an iPhone, an Android phone, on a printed map and in Avenza.
- One description (`symbolOps`), two outputs: `symbolSvg` and the canvas
  `drawSymbol`. A test holds the two to the same list of paths.

| Where | Size |
|---|---|
| Map, printed map | 40 px box (drawn at 3× for sharp edges); the name sits below it |
| Built-in layers on the map | the same, smaller when the whole province is in view |
| Layers list, pin sheet, go-to list | 26 to 34 px |
| Picker tiles | 40 px |
| PNG in a KMZ | 64 × 64 px, transparent background |
| NWCG icons | 32 px on the map, as before |
| A picture from an imported KMZ | 28 px on the map, as before |

Map images are made the first time a pin needs one (`styleimagemissing`), so
only the symbols in use are drawn.

### When a picture can't be made

A pin is never hidden for want of a picture. If one can't be made (a stored
icon that has gone missing or can't be read, an app file that didn't load), a
plain grey pin with a dark edge takes its place: the pin stays on the map
with its name and still opens.

The grey pin is a stand-in, not the answer. `symbol-images.ts` remembers which
images are stand-ins:

- **On the map on screen** a picture that failed to load is tried for again
  after 2 seconds, then 10, then 60, and after that whenever the phone comes
  back into signal or the app comes back on screen. The try that gets the
  picture puts it in the stand-in's place; nobody has to reload. A symbol
  with no picture at all (a key the app doesn't know, a stored icon that is
  gone) is not tried again: there is nothing to fetch.
- **"Send this area as a map"** tries twice before the first frame. If a
  symbol still has no picture, the map is made with the grey pin and the
  sheet says so, by name, under the finished file and as a notice: "Map
  made, but one symbol couldn't be drawn (Helibase), so pins with it show as
  plain grey pins. Making the map again may fix it."

In the lists and the pin sheet, drawing a pin's picture sits inside
`SymbolBoundary`: if it throws for any reason, that one pin shows a plain pin
and the row, the list and the rest of the app stay on the screen.

### Why drawn pictures and not phone emoji

Emoji were the first idea, and they would not have worked:

1. **They differ.** Every phone maker draws its own, and they change between
   system versions. A flame on an iPhone and on a Samsung are two pictures;
   an older phone may show an empty box for a newer emoji.
2. **There aren't any for most of this.** No emoji for a danger tree, a
   culvert, a hose lay, a dip site, a locked gate or a safety zone.
3. **Other apps need a picture file.** Avenza shows a pin's icon from a PNG
   in the KMZ. An emoji turned into a PNG on an iPhone would be Apple's
   artwork, which isn't ours to hand out in files.
4. **Colour and contrast are out of our hands.** Emoji have no edge or halo
   and can't be made to stand off a satellite photo or a white map.

One correction to the reasoning this started from: MapLibre's labels being
single-colour shapes from font files is true, but it isn't what rules emoji
out, because an emoji could be painted to a canvas and added as a map image.
The four reasons above are.

## A pin's colour once it has a symbol

**A symbol has its own colours, and the pin keeps its own colour underneath.**

- A pin with a symbol is drawn in the symbol's colours, always. Yellow means
  hazard and blue means water on every phone; a crew member can't recolour a
  hazard blue by accident.
- The pin's colour stays in its data and in every file. Choose "Plain pin" and
  the pin shows that colour again.
- The pin form shows colour swatches only when they do something: for a plain
  pin, a line or an area. With a symbol it says "A symbol has its own colours.
  Choose the plain pin to give this pin a colour."
- Another app that can't show our picture (a plain KML, an older version of
  this app meeting a newer symbol) shows a plain pin in the pin's colour.

## The picker

In the pin form the "Symbol" part shows the current symbol by name, a row of
one-tap buttons (the plain pin, then the symbols this person used last, filled
out with Hotspot, Hazard, Danger tree, Water source, Structure and Wasp nest),
and **All symbols**.

All symbols opens the picker over the whole screen:

- a search box that finds a symbol by its name or by everyday words: "bees"
  finds Wasp nest and Beehive, "tower" finds Radio tower (and Power line),
  "telephone pole", "phone line", "utility pole", "hydro pole" and "pole"
  find Power line, "house" finds Structure, "repeater" finds Radio tower and
  the NWCG Repeater (how it matches is under "How the search matches");
- "Plain pin and recently used" first, then the nine groups, then the NWCG
  set (each of those tagged "NWCG" in search results);
- Android Back or Escape closes the picker and leaves the pin form open;
- it is a dialog over everything else, so focus moves to it when it opens
  (to the dialog itself, not the search box, which would raise the keyboard
  over the symbols) and back to "All symbols" when it closes.

### How the search matches

`searchSymbols` in `src/lib/symbol-set/index.ts`:

- Every word typed has to fit the symbol: one of the words of its name, of
  its other names, of its key or of its search words. A word fits by its
  start ("rep" fits "repeater") or with a plural ending ("towers").
- **Joining words are let pass.** "or", "and", "the", "of", "a", "an",
  "for", "to", "at", "in", "on" and "with" never rule a symbol out, so
  "repeater or radio tower" finds Radio tower. Where one fits it still
  counts ("the black" is the Safety zone before the Bear).
- **Words typed apart or run together are the same.** A word also fits
  together with the word typed before it ("heli spot" fits "Helispot", "hot
  spot" fits "Hotspot"), and one word fits two of the symbol's that stand
  side by side ("hoselay" fits "Hose lay", "safetyzone").
- **Best first.** A fit on a name counts for more than a fit on a search
  word, and a symbol's other names count as names. So "hazard tree" puts
  Danger tree first and "repeater" puts Radio tower first, each just ahead
  of the NWCG symbol of that name; field symbols come before NWCG ones that
  fit equally well.

When a phrase finds nothing, look here first. A new search word is for a
word nobody could guess from the name, not for a spelling or a word order.

Recently used symbols are kept per person on the phone (`recent.ts`, the
owner preference `recent-symbols`, eight at most). They are a convenience and
never leave in a file. `SymbolPicker`, `SymbolIcon` and `recent.ts` have no
tie to the pin form, so another sheet can use them.

Phone checks: every button is at least 44 px, the search box is 16 px text
(no zoom on iPhone), the grid reflows from a 320 px phone to landscape, and
tile names grow with the large-text setting up to a cap so the grid keeps
three columns.

![The picker on the smallest phone and with Android's large text](symbols/phone-sizes.jpg)

![The picker with the phone on its side](symbols/picker-landscape.jpg)

## How each sharing route carries the symbol

From one Carmanah Maps to another the symbol arrives as the same key, so it
is the same picture. `test/symbol-roundtrip.test.ts` sends every field and
NWCG key through every route below and checks what comes back.

| Route | How the symbol travels |
|---|---|
| **KML** | By key, in our metadata in the document's `<ExtendedData>`: `<carmanah:feature ref="f2" sym="wasp-nest" color="#facc15"/>`. No pictures. The placemark's own style is a plain pin tinted to the pin's colour. |
| **KMZ** | The same metadata, plus the picture as `files/<key>.png` (`files/wasp-nest.png`, `files/nwcg-bridge.png`), which the placemark's style points at. |
| **GPX** | The key in the waypoint's `<sym>`: `<sym>wasp-nest</sym>`. |
| **CSV** | The key in the `Symbol` column; the pin's colour in `Color`. |
| **Send by QR** | The KML above, compressed: keys, not pictures, so a symbol costs a few bytes. It goes as KMZ only when a pin has a picture of its own to carry (an icon imported from another app, or a newer symbol's picture). `qrSendFormatFor` in `src/lib/qr/send.ts` decides. |
| **A layer's default symbol** | `<carmanah:layer ref="L1" sym="…"/>` in KML and KMZ. New pins in that layer start with it. GPX and CSV have no place for a layer's default. |
| **Copy to my layers** (from a built-in layer) | The pin is copied with the symbol it was showing. |
| **KMZ through Avenza and back** | See below. |

### Other apps

- **A KMZ in Avenza or Google Earth** shows our picture: it is an ordinary
  icon file in the archive.
- **A plain KML in Avenza or Google Earth** carries no pictures, so the app
  shows its own default pin. The style asks for it in the pin's colour
  (`<IconStyle><color>`). To have the symbols show in Avenza, send KMZ.
- **A KMZ that went through Avenza and comes back** has lost our metadata
  (Avenza writes its own file). The symbol is read from the icon's file
  name: `files/wasp-nest.png` is `wasp-nest` again, whatever the capitals or
  the extension. This is tested with our metadata stripped. What Avenza
  really does to icon file names when it exports is not known here (not
  tried against Avenza itself); if it renames them, the pin comes back with
  the same picture as an imported icon, not as the key.

### Older versions of the app

Versions from before this set know the thirteen first symbols and the NWCG
set. They hide a pin whose file names any other symbol in `symbol="…"`. So:

- a first-set or NWCG key is written as `symbol="hotspot"`, as it always was;
- every other key is written as `sym="wasp-nest"`, which older versions
  don't read. They show the picture in the file (KMZ) or a plain pin in the
  pin's colour (KML, QR). Checked against a build of the previous version.
- From this version on, a reader takes either attribute.

GPX and CSV written by an older version name a symbol by its label
("Medical"). Those still read.

### A symbol this version doesn't know

A file from a newer version of the app may name a symbol this one has no
picture for. The pin is never hidden and never loses its name:

- it keeps the key (`symbol: 'drone-launch'`), so a re-export in any format
  carries it on, and the picture appears by itself once the app is updated;
- if the file had a picture for it (a KMZ), that picture is kept
  (`symbolIcon`) and the pin is drawn with it; a KMZ re-export sends it on as
  `files/drone-launch.png`;
- otherwise it is a plain pin in the pin's colour;
- the pin form says what is going on, and picking any symbol replaces it.

Only text with the shape of a key counts (lower-case words joined by
hyphens, 2 to 64 characters); anything else in a file names no symbol.
Through Avenza and back an unknown key's picture survives as an imported
icon, but the key is lost with the metadata.

The first real use of this was `rain-gauge` and `weather-unit`, the two
symbols added after the first 64. Files written with them were given to a
build of the version before. Every pin kept its name, its place and its key.
From a KML, a GPX, a CSV or a QR code it was a plain pin; from a KMZ it was
drawn with the picture in the file; a layer whose default symbol was the new
one kept it. Sent on again from that version in each of the four formats and
read here, every pin had its symbol back.

**Only from a file this app wrote.** A key the app doesn't know is kept only
when the file shows it came from Carmanah Maps. In anyone else's file a word
that names none of our symbols is their own word ("campsite", "tree", "12"):
it is dropped, as it always was, and the pin is a plain pin. Kept, it would
be passed on in every export, the pin form would wrongly say a newer version
may have it, and those pins would all change picture the day a release
happened to add a key of that name. How the app tells:

| File | It is ours when | Where |
|---|---|---|
| KML, KMZ, QR | The key is in our own metadata: an element in the namespace `https://carmanahwildfire.com/ns/maps/1`. A key is never read from anywhere else in a KML. | `metaSymbolKey` in `src/lib/kml.ts` |
| GPX | The file's `creator` is `Carmanah Maps` (or that followed by a space and a version). | `isOwnGpxCreator` in `src/lib/symbols.ts` |
| CSV | The header row starts with exactly the nine columns this app writes, in order and spelling: `Name, Latitude, Longitude, Altitude, Description, Layer, Symbol, Color, Created`. A CSV has nowhere else to say who made it. | `isOwnCsvHeader` in `src/lib/symbols.ts` |
| GeoJSON, shapefile | Never: this app doesn't write them. | |

A name that is one of ours ("Wasp nest", `bridge`, `nwcg-repeater`) is read
as that symbol whoever wrote the file. A CSV made in a spreadsheet from our
export keeps our header, so it still counts as ours.

### Names from files are not trusted

A plain JavaScript object answers to names nobody wrote in it: `constructor`,
`__proto__`, `toString`. An icon called `__proto__.png`, looked up in a plain
table, used to come back as an object, and the lists then threw while drawing
it: one crafted placemark took the whole app off the screen. So:

- every table that is indexed by text from a file goes through `own()`
  (`src/lib/own.ts`) or is a `Map`: Avenza's icon names, the colour words in
  an icon's file name, file extensions. A lookup gives one of our own strings
  or nothing;
- what a pin is drawn with (`displaySymbol`) is text or undefined whatever
  the pin holds, and none of the symbol functions throws for a value that
  isn't text (a GeoJSON `marker-symbol` can be a number or an object);
- a name every object answers to is never a symbol key. `constructor` is
  otherwise the very shape of one, and an older version of the app, which
  looks keys up in a plain table, would take it for a symbol it has;
- the pin colour our KML metadata names is only taken when it is `#rrggbb`.

`test/symbol-hostile.test.ts` feeds each of these through import and through
what the components call.

### Names shared with the NWCG set

Nine of the field symbols added with the set have the same name as an NWCG
symbol: Aerial hazard, Bridge, Culvert, Dip site, Fire origin, Gate, Lookout,
Stream crossing and Water tank. Eight of the first thirteen always did: Camp,
Drop point, Hazard, Helispot, Medical, Pump, Safety zone and Water source.
Four more names were NWCG's alone until the names crews asked for were
added: **Mobile weather unit** (the new symbol's name), and **Repeater**,
**Hazard tree** and **Incident command post** (other names of Radio tower,
Danger tree and Command post). Where only a name is known, it means the
field symbol. Files from this version are exact, because they name an NWCG
symbol by its key (`nwcg-bridge`, `nwcg-repeater`), and the NWCG symbols are
all still in the picker.

What changes with a name: a GPX or CSV written by a version from before the
field symbols named an NWCG symbol by its label, so its NWCG "Bridge" or
"Repeater" pin now comes back as the field Bridge or Radio tower. So does a
pin in anyone's file whose icon is called `repeater.png` or
`hazard-tree.png`, the names the NWCG's own icon files have. Same meaning,
different picture. KML and KMZ from this app are not affected.

### Limits worth knowing

- An icon in someone else's file whose file name is one of our keys or
  names (`parking.png`, `gate.png`) is taken to be our symbol and drawn as
  ours. That was already so for the first thirteen; there are more names
  now. What happens to their own icon depends on where it is:
  - **an icon on the web** (`http://…/parking.png`): the pin keeps the link
    (`iconHref`) beside the symbol. Untouched, it goes out again with the
    icon it came with (and `sym="parking"` for us), so the other app gets
    its own icon back. Picking a symbol or the plain pin in the pin sheet
    lets go of the link (`symbolChoicePatch` in `src/lib/symbols.ts`);
  - **a picture inside a KMZ** (`files/parking.png`): it is not kept, and a
    re-export carries our picture under that name. This is the same reading
    that brings our own symbols back from Avenza, so it can't be told apart.
- A layer's default symbol read from another app's icon name keeps no link.
- Shapefile and GeoJSON carry no symbol of ours (GeoJSON's `marker-symbol`
  is read when it names one).

## Adding a symbol

1. **Pick a key**: lower-case words joined by hyphens, never used before, not
   starting with `nwcg-` or `icon-`, and **not a name an NWCG symbol answers
   to** (`nwcgSymbolFromName(key)` must find nothing). A version of the app
   that doesn't know the key yet first asks whether the text names an NWCG
   symbol. `mobile-weather-unit` does (`nwcg-mobile-weather-unit`): the
   version before this one kept it in a KML, but in a GPX or a CSV it made
   the pin the NWCG symbol for good, and in a KMZ it threw away the picture
   that came with it. So that symbol's key is `weather-unit`. Sixteen older
   keys (`bridge`, `gate`…) do answer; they came in with the reader that
   tells the two apart, and a test keeps the list from growing.
2. **Draw it** in `glyphs.ts`: one entry in `GLYPHS`, as `own([...])` in a
   24 × 24 box, or `from('maki:name')` after adding the outline to
   `adapted.ts`. Keep it bold: nothing thinner than about 2 units, nothing a
   thumb-sized picture can't show. Only take outlines that are CC0 or public
   domain, and name the source.
3. **List it** in `index.ts` with `sym(key, 'Name', group, 'search, words')`.
   The name is what crews call it, 19 characters at most. Add `aliases` only
   for other names a file might use for it; they are also names in the
   picker's search. A name may be reworded later (as "Pump" was); then the
   old one goes in `aliases`.
4. **Don't** add it to `FIRST_SET`. That list is the thirteen symbols older
   versions can draw, and it never changes.
5. **Look at it** on the dev server: in the picker (pin form, All symbols),
   in the Layers list, and as a pin on the streets map, on satellite imagery
   and on a white GeoPDF. The contact sheet at the top of this page came from
   a throwaway page that draws `symbolSvg(key)` for every key on three
   backgrounds; make one under the ignored `samples/` if you add several.
6. Add its row to the table above and run `npm test`. The tests check, for
   every symbol without naming them: a unique key, name and drawing; that the
   name, key and file name all read back as the key; no clash with another
   symbol's names; contrast; that the SVG and the canvas draw the same paths;
   and the whole round trip through KML, KMZ, GPX, CSV and QR.

A new group needs a badge shape in `draw.ts` (`SHAPES`) and a row in
`SYMBOL_GROUPS`.

## What was tested, and what wasn't

Tested:

- `npm test` (Node 22): `test/symbol-set.test.ts`, `test/symbol-draw.test.ts`,
  `test/symbol-roundtrip.test.ts`. Every field and NWCG key through KML, KMZ,
  KMZ with our metadata stripped, GPX, CSV, the QR pack and unpack (with a
  third of the codes never seen), layer defaults, Copy to my layers, and two
  hops in a row; the older-version attribute rule; unknown keys with and
  without a picture, kept from our own files and dropped from anyone else's;
  another app's web icon kept beside the symbol it names; what choosing a
  symbol in the pin sheet changes.
- `test/symbol-hostile.test.ts`: icons, keys, colours and extensions named
  `__proto__`, `constructor` and the like, and values that aren't text,
  through import and through every function the lists and the pin sheet
  call; and a picture that throws while it is drawn, in a list of pins.
- `test/symbol-images.test.ts`, against a stand-in for the map: a key with
  no picture, a load that fails and later succeeds, the waits between tries,
  coming back into signal, a map removed while a picture is on its way, and
  what the printed map reports.
- In Chromium at phone sizes (320 × 568, 375 × 812, 360 × 800 with Android's
  large text at 1.5 and 2, landscape): the map, the Layers list, the pin
  sheet, the pin form, the picker and its search, Android Back, the printed
  map renderer.
- In the app in Chromium: a crafted KML with those icon and key names
  imports as plain pins and the Layers list and pin form draw; an NWCG icon
  whose first load was made to fail showed the grey pin, then its own
  picture about two seconds later with no reload; the printed map with the
  same failure named the symbol, and with one failure then a success drew it.
- A build of the previous version reading a file from this one.
- A browser with the canvas `roundRect` removed, as on iOS 15: the previous
  version stopped with an error while adding the map's layers (its square
  badges used `roundRect`, which Safari has only from 16.0), so no pins,
  lines or areas were drawn there; this version draws them all. `roundRect`
  is now on the list `test/old-safari.test.ts` keeps out of `src/`.

For the two symbols added after the first 64 and the names crews asked for:

- `test/symbol-set.test.ts` and `test/symbol-roundtrip.test.ts`, from the
  list in `test/fixtures/symbol-names.ts`: each of the fourteen names, and
  thirteen other ways they are said, typed into the search (the right symbol
  first) and read from a file (a GPX `<sym>`, a CSV cell under three column
  names, a KML icon on the web, a KMZ picture's file name), then sent on by
  key; the two new keys through KML, KMZ, KMZ with our metadata stripped,
  GPX, CSV and QR; that no key added since the first 64 is a name an NWCG
  symbol answers to; that every older symbol keeps its key and layer, and
  that the name it had still means it.
- A build of the version before this one reading files this one wrote with
  the two new keys, in each format, and what it sent on read back here.
- In Chromium, in the Dark and the Sunlight look: at 375 × 667 the map, a
  pin's sheet, the pin form, the picker's group, the search with all those
  names, picking from the search, and the Layers list; at 320 × 568, at
  360 × 800 with Android's large text at 1.5 and 2, and on its side at
  667 × 375 and 568 × 320, the picker with the two new tiles (no button
  under 44 px, no name cut, nothing off the side). The printed map renderer
  drew both, with no symbol reported as not drawn.

Not tested:

- Avenza Maps itself, in either direction.
- A real iPhone or Android phone, the iOS simulator, the installed crew app.
- A real camera reading the QR codes (the frames are packed and unpacked in
  the tests).
- Real satellite imagery in a published picture (the dark panel in the
  contact sheet is a made-up texture).
