# Layers that round-trip with Avenza Maps

Written 2026-11-18 with the change that made imported data editable (plan
§5, Phases A2, A3 and the Phase B data model). This is the reference for how
we read and write layer files. In December 2026 the reader was checked
against real Avenza Maps KML exports (five layers, 92 placemarks): what that
confirmed is under "What an Avenza KML export looks like", and what still
needs a real file or a real phone is under "Still to confirm".

## The model

`src/lib/layers.ts`. One model for drawn and imported data ("My Data"):

| Layer field | Meaning |
|---|---|
| `id`, `name` | |
| `parentId` | Sublayers. Undefined = top level. |
| `order` | Position among siblings. |
| `visible` | Saved show/hide. A layer is drawn only if it and every parent are visible. |
| `style` | Default for new features: `color`, `width`, `fill`, `fillOpacity`, `symbol`. |
| `schema` | Typed attributes: `{ name, type: string \| boolean \| integer \| real, picklist? }`. |
| `source` | Where an imported layer came from (file, link, format, date). |

Each feature (`UserFeature`, `src/lib/features.ts`) has a `layerId`, its own
style (`color`, `width`, `fill`, `fillOpacity`, `symbol`, `iconHref`), area
`holes`, track `times`, and `attributes` as ordered text values. Keys in the
layer schema are typed fields; any other key is a per-feature field (Avenza
has both).

A field can't be given the name `Description` or `pdfmaps_photos`, in any
case: in a KML or KMZ file these hold the pin's notes and photos, and readers
(Avenza, this app) take a value under either name as just that, so it would
arrive as the notes of a pin with none, or not at all (`fieldNameProblem`).
Nor can a pin's own field take a name another of its fields has, or a layer
field another field of the layer's, spaces before or after a name not
counting (a phone's keyboard adds one after a word it suggests, and a CSV's
reader takes "Crew " and "Crew" as one column): two values under one name
don't both survive a file. The layer sheet and a pin's "+ Add field" row say why while
the name is typed, and the name typed is never stored: when its box is left
it shows the name the field had when the box was entered (blank for a new
one), and a value already typed stays.

Names typed are stored without spaces before or after them (the box shows
them while it is typed in), and a name that matches one of the layer's
fields that way is stored as that field's exact name (a file's field can be
"Crew "; a field named exactly as typed comes first). Names stored with spaces before this, or from a file (KML and
GeoJSON keep names as they are), stay as they are until changed: the name
exactly as it was is always kept, and changing it is checked like any other
name, so taking the space off "Crew " beside another "Crew" is refused. A
layer field with nothing in it on a pin doesn't hold on to its name: a name
typed by hand for it joins that field, rather than being refused because an
empty entry was left there earlier. A field of the pin's own with no value
is still a field, and its name is still taken. A name refused because of
another row is taken once that row is removed, if its box still has the
focus; once the box was left, the field keeps the name it had, and only the
sentence goes. A sentence about a refused name goes whenever it no longer
holds (the other row removed, or the field it clashed with emptied).

A pin can hold one name more than once (from a file, or from before). Each
entry then shows: a layer field's box is the first one and changes only
that one; every later one has a row of its own saying "This pin has "Crew"
more than once: another app may show only one of them. Rename or remove
one." This app's files keep every value: a KML or KMZ writes a layer
field's first value in its `<SchemaData>` and any other under that name as
a `<Data>`, and the reader keeps every value under one name (the same value
twice is one); a CSV has a column for each.

A value with no name is kept on the phone, but exported files leave it out.
Once its row is left, the pin's form says so: "No exported file has a place
for a value with no name." (or, for a name of only spaces from before, which
a KML keeps, "A CSV has no place for a value whose field name is only
spaces.").

Renaming a layer field to a name some feature in the layer has as a field of
its own makes them one field on that feature, holding the value that isn't
blank (`renameAttribute`). If a feature would end up with two different
values for it (its own field and the renamed one, two of its own that differ
only by spaces, or the renamed field twice), the layer sheet refuses the
rename and says how many features do (`renameClashes`). A feature without the
field being renamed isn't changed by it and doesn't count. A new name is
also refused when another of the layer's fields has it, spaces around it
not counting.

A field that already has one of these names keeps it, and its values, on this
phone. In a file it travels as before. A CSV keeps the value (a `Description`
field's column is headed "Description (attribute)", read back by this app as
`Description`). In a KML or KMZ a `Description` value (any case) arrives as
the notes of a pin with none, and as a field of a pin with notes; a
`pdfmaps_photos` value is lost, unless the pin's photos go with it in a KMZ.

Storage: two new stores, `layers` and `icons` (KMZ icon images), in the
existing database via `src/lib/store.ts` (DB v6). Photos stay in `photos`.
`writeBatch` writes an import, the migration or a layer delete in one
transaction. All access goes through `store.ts`, so moving these stores into
the per-owner database (`carmanah-maps.<ownerId>`, from the maps-library
work) only touches that file.

**Migration** (`src/lib/mydata.ts`, runs once, flag `migrated:layers-v1`):
each old layer *name* becomes a top-level layer; each old read-only overlay
(`overlays` store) becomes a layer of editable features with its attributes
and KML styles. The overlay records are left untouched as a backup and
nothing writes to that store any more.

**Read API** for anything that draws My Data elsewhere (the send-area-as-
GeoPDF writer): `visibleStyledFeatures(layers, features)` in `layers.ts`,
`loadVisibleStyledFeatures()` in `mydata.ts`, and `symbolPng(symbol)` in
`symbols.ts` for pin icons.

## Reading (`src/lib/kml.ts`, `src/lib/importers.ts`)

Everything lands in editable layers: KML, KMZ, GPX, CSV, zipped shapefile,
GeoJSON. The extension is a hint only: archives and text are sniffed (a KML
inside a `.zip` works; a shapefile `.zip` with several `.shp` becomes a layer
with one sublayer each).

KML/KMZ:
- `<Folder>` (or nested `<Document>`) → layer; nesting → sublayers. Hidden
  folders (`<visibility>0`) come in hidden. Placemarks directly under the
  Document go into a layer named after the Document. A folder with nothing
  in it (no placemarks, no attribute fields of its own, no sublayer with
  something in it) makes no layer, and neither does a CSV layer path whose
  rows have no usable coordinates or an empty shapefile in a zip. An empty
  folder *with* attribute fields still makes a layer: that's Avenza's
  "schema only" export, a form to fill in. Fields named like Avenza's seven
  photo fields don't make a form, since every Avenza layer has them, and
  neither do its two built-ins, `Description` and `pdfmaps_photos`, which
  are read as notes and photos, not as fields. Exports ask exactly the same
  question (`isFormField`), so a layer that goes out as a form arrives as
  one. (`layersThatHold` in `layers.ts`, `ImportBuilder.dropEmptyLayers`.)
- Attributes from `<SchemaData>/<SimpleData>` (typed by the `<Schema>`'s
  `SimpleField type`) and from `<ExtendedData><Data>` (per-feature, text).
  A schema that only placemarks point at (QGIS, ArcGIS) becomes the layer's.
- Picklists from Avenza's `<avenza:picklist>` (Document `ExtendedData`).
- Geofences from our own `<carmanah:feature fence="…" fenceOn="…">`: a
  fence keeps its shape and distance, but its alerts always arrive off,
  whatever `fenceOn` says and whichever way the file came in, so nothing
  that comes in switches on location or notifications by itself. Those the
  file had on (`ImportResult.fencesSwitchedOff`) are offered in the note
  that confirms the import ("Its geofence alert is off." and a "Turn on
  alert" button, `src/lib/fence-offer.ts`); that tap is what asks. Export
  still writes `fenceOn` as it is, so a backup taken to another phone comes
  in with its fences off and the tap offered.
- Notes: the `Description` field if present, else `<description>` as plain
  text (HTML stripped, line breaks kept).
- Styles: shared `<Style>`, `<StyleMap>` (normal pair) and inline `<Style>`;
  line colour and width, fill colour and opacity (`<fill>0` = none,
  `<outline>0` = no outline), icon colour, icon href.
- Icons: an icon file inside the KMZ is stored and drawn as the pin symbol;
  one whose name matches our symbol set (field symbols or NWCG, by key,
  file name or label) becomes that symbol (`docs/symbols.md`). A remote
  icon (Avenza's own pins, Google's pushpins) is never fetched: the colour
  word in its name colours the pin and the URL is kept so a re-export shows
  the same icon. A remote icon named like one of our symbols is drawn as
  that symbol and keeps its URL too, so an untouched pin still goes out
  with the icon it came with. A few of Avenza's built-in icons are drawn as
  one of our symbols ("Avenza's built-in icons" below). An icon's name is
  text from a file: it is only ever looked up with `own()` (`src/lib/own.ts`),
  so a name such as `__proto__.png` finds nothing.
- Names: layer, placemark and file names are trimmed. Avenza's file names
  end in a space ("Name of layer .kml") and so do its folder names.
- Photos: images in `pdfmaps_photos`, images in `<description>`, older
  Avenza "Photo Name" lists; resolved against any path in the KMZ
  (`images/`, `files/`, URL-encoded names, case-insensitive, by file name).
- Geometry: Point, LineString, LinearRing, Polygon with holes, MultiGeometry
  (split into one feature per part), `gx:Track` and `gx:MultiTrack` with
  their timestamps. "lon, lat" with spaces, altitude kept; an altitude of 0
  on every vertex is dropped (many tools write 0 for "none").
- Skipped with a warning: ground/screen/photo overlays, network links,
  placemarks with no usable coordinates.

What a file is, is decided by its content, because a phone's picker lets
any file through and names don't always have an extension (see "File pickers
on phones"): a zip is opened and looked into, JSON is GeoJSON, `<gpx` is GPX,
other XML is tried as KML, and a file with "%PDF-" in its first 1024 bytes
(or a name ending in ".pdf") goes to the GeoPDF importer instead. Anything
else gets one message: "This isn't a map file the app can read. It reads KML,
KMZ, GPX, GeoJSON, CSV, zipped shapefiles and GeoPDF." A file *named* `.kml`,
`.csv`, `.geojson` or `.shp` keeps that format's own, more exact errors.

GPX: waypoints → pins (name, description, time, `<sym>` matched to our
symbols; a `<sym>` that names none of ours is dropped unless the GPX's
`creator` is this app, see `docs/symbols.md`), tracks → lines with per-point
times, routes → lines. CSV: latitude
and longitude columns detected by name (lat/latitude/y…, lon/lng/long/x…,
also "Nom"), or a single coordinates / WKT `POINT` / MGRS / UTM column, or
zone + easting + northing; decimal comma, DMS and DDM values; swapped
columns fixed; `;`/tab delimiters; other columns become attributes with
inferred types. Headers are trimmed, and a name that comes again gets " (2)",
" (3)"… (`Crew`, `Crew (2)`), so two columns of one name (this app writes a
column per value when a pin has a name twice, and "Crew" and "Crew " are one
name trimmed) arrive as two fields, each value in view. A column with no
header keeps its values as "Column 5" (its place; "Column 5 (2)" if a
column is really headed "Column 5"); an empty one makes no field. Our own pre-layers CSV (`kind,measurement,attributes`) is
read too. Shapefile: DBF types become the schema.

Where an import shows (`importDestination`, `src/lib/library/viewer.ts`):
the new layers are fitted on screen, and a GeoPDF is shown on its own, so
layers that reach past the open GeoPDF's frame would sit on blank grey. From
My Maps, or with a GeoPDF open that doesn't cover everything imported, the
base map is shown. A GeoPDF that covers it all stays open, and so does any
GeoPDF with "base map around the map" switched on, since the base map then
fills what the GeoPDF doesn't. This is the same for a picked file, a scanned
QR code, a link, `?kml=` and a file handed over by another app
(`src/lib/receive-files.ts`). At launch the decision waits until the map
that was open last is back from the library (`viewerSettled`), so a `?kml=`
link or a received file isn't judged against an empty screen.

## What an Avenza KML export looks like

Checked against real exports from Avenza Maps (December 2026). Structure
only: the real files are not in this repo and never will be. The synthetic
fixture `test/fixtures/avenza-export.ts` has exactly this shape with invented
values, and `test/avenza-export.test.ts` runs the reader and writer on it.

```xml
<kml xmlns="http://www.opengis.net/kml/2.2">
<Document>                                        no <name>
  <Schema id="schema0" name="schema0">            one schema, every field a string
    <SimpleField name="Description" …/>           the notes
    <SimpleField name="pdfmaps_photos" …><displayName>Photos</displayName></SimpleField>
    <SimpleField name="Photo Name" …/>            then seven photo fields, always:
    …                                             Photo Name, Photo Date, Photo Timestamp,
    <SimpleField name="Device Type" …/>           Photo Location, Photo Altitude,
                                                  Photo Orientation, Device Type
    <SimpleField name="Type" …/>                  then the fields the person added
  </Schema>
  <Folder>                                        one per layer
    <styleUrl>#style0</styleUrl>
    <name>Layer name </name>                      ends in a space
    <ExtendedData><SchemaData schemaUrl="#schema0"/></ExtendedData>
    <Placemark>
      <name>…</name>                              plain, CDATA, or with a space in front
      <TimeStamp><when>2026-03-02T09:14:07-07:00</when></TimeStamp>
      <styleUrl>#style1</styleUrl>
      <ExtendedData><SchemaData schemaUrl="#schema0">
        <SimpleData name="Description">several lines of plain text</SimpleData>
        <SimpleData name="Type">…</SimpleData>     added fields: on some pins only
      </SchemaData></ExtendedData>
      <Point><coordinates>
        lon,lat,elevation                         line breaks around it; elevation may be 0
      </coordinates></Point>
    </Placemark>
  </Folder>
  <Style id="style0">…</Style>                    styles come after the folder
  <Style id="style1">…</Style>
</Document></kml>
```

- **Notes live in the `Description` field only.** There is no `<description>`
  element. In the files checked the notes were the whole content of a pin
  (five to ten lines: phone numbers, opening hours, access notes), so the pin
  sheet's notes box grows to fit its text, up to about eight lines.
- **The layer style** (`style0`) has an `IconStyle` with a half-transparent
  colour and Avenza's red pin, a `LineStyle` (width 4) and a `PolyStyle`.
  **The pin style** (`style1`) is an `IconStyle` with one of Avenza's built-in
  icons by remote URL, a `hotSpot`, and no colour.
- **The seven photo fields are in every schema**, and empty on pins without
  photos. We keep them in the layer's schema (an export writes the same
  `<Schema>` back) but an imported layer doesn't show them on a pin that has
  no value for them, and the Layers panel doesn't count them ("3 attributes",
  not 10). A field with one of those names that someone adds to their own
  layer is theirs and is shown (`isAvenzaPhotoField` in `layers.ts`).
- **The file name ends in a space** before the extension.
- These were KML exports: no photos, no tracks, no areas, no picklists and no
  typed fields were in them. Those parts of the reader still rest on the
  public evidence below.

### Avenza's built-in icons

Avenza names its built-in icons by remote URL,
`http://download.avenza.com/images/pdfmaps_icons/<Name>.png`. We never fetch
them (offline first). The colour pins (`red_pin.png` …) become a dot in that
colour. For the others there is a small table, `AVENZA_ICON_SYMBOLS` in
`src/lib/avenza-icons.ts`, from Avenza's icon name to one of our symbols:

| Avenza icon | Drawn as |
|---|---|
| `FirstAid.png` | `medical` (Medical, a field symbol) |

**Add names as real exports show them.** Don't guess other names: a wrong
match draws the wrong symbol on a fire map, and an unknown icon is safely a
dot in the layer's colour.

The alias is only how the pin is drawn (map, printed map, Layers list, pin
sheet). The pin keeps its `iconHref` and has no `symbol`, so an untouched pin
goes back out with Avenza's own link and Avenza shows its own icon again.
Picking a symbol in the pin sheet replaces it as usual, and so does picking
the plain pin (the pin then takes a colour of its own). GPX and CSV can't
carry the link, so they name the symbol by its key (`medical`).

## File pickers on phones

The import button is one `<input type="file">`. Its `accept` attribute has to
differ by platform (`src/lib/import-accept.ts`, `test/import-accept.test.ts`):

| Platform | `accept` | Status |
|---|---|---|
| iPhone, iPad | the extension list + `application/octet-stream` | **Verified** in iOS Safari (simulator) |
| Android, browser | `application/*,text/*` + the extension list | **Verified** in Chrome 133 (Android 16 emulator) |
| Android, crew app | none | Reasoned from Capacitor's source |
| Anything else | `.kml,.kmz,.gpx,.zip,.shp,.csv,.geojson,.json,.pdf` | As before |

- **iPhone and iPad.** With only the extension list, every `.kml`, `.kmz`
  and `.gpx` file, and every file with no extension, is greyed out in the
  Files picker: WebKit drops the extensions it can't map to a type it knows.
  Adding `application/octet-stream` goes straight to Files and makes every
  file selectable. An iPad that asks for desktop sites says it is a Mac, so
  it is told apart by `navigator.maxTouchPoints > 1`.
- **Android, in a browser.** No `accept` at all made Chrome ask "Allow
  Chrome to take pictures and record video?" before the picker every time:
  it offers the camera as a source whenever `accept` is empty or names
  pictures or video. Refused twice, Android stops asking, and Scan QR can
  then only say the camera is off. Now: `application/*,text/*` and then the
  extensions. No picture or video type, so no camera question. Chrome turns
  an extension Android has no type for (`.gpx`, `.geojson`) into
  `application/octet-stream` and then filters nothing; the broad types keep
  every map file pickable should it ever filter. Checked on an Android 16
  emulator in Chrome 133 with a page trying each value: with none, the
  camera question; with this one, none, and all of a `.kml`, `.kmz`, `.gpx`,
  `.geojson`, `.json`, `.csv`, `.zip`, `.shp`, `.pdf`, a KML with no
  extension, one named `.xml` (`text/xml`) and one named `.txt` could be
  picked from Downloads. Chrome 87, the oldest we support, may still list
  the camera among the sources when it already has the camera permission;
  it asks nothing.
- **Android, in the crew app.** No `accept`, as before. Capacitor's
  `BridgeWebChromeClient` asks for the camera only for an input with
  `capture` (the import input has none), and it turns `accept` into a strict
  type filter: a file whose provider reports a type outside it
  (`binary/octet-stream`, or none at all, from some chat and drive apps)
  would be greyed out. With no `accept` every file can be picked. Still to
  check on a real phone, in a browser and in the crew app: a `.kml` and a
  `.kmz` from Google Drive and from a messaging app.
- **The camera refused.** The scanner's message says where the switch is
  (`cameraOffMessage`, src/lib/qr/scan.ts), for iOS 15 on (iOS 18 moved
  apps under Settings, then Apps), naming an iPad as an iPad:
  - crew app on an iPhone or iPad: Settings, then Privacy & Security
    (Privacy on iOS 15), then Camera, then Carmanah;
  - crew app on Android: Settings, Apps, Carmanah, Permissions, Camera, as
    for location;
  - in a browser tab: where an iPhone or iPad browser sends Safari's own
    user agent, Safari's steps, said as Safari's (Brave sends the same):
    the button beside the web address, then Website Settings, then Camera
    (and Safari's own setting: Settings, then Safari, or on iOS 18 and
    later Apps, then Safari, then Camera); in Chrome, Firefox, Edge,
    DuckDuckGo or Opera there (told apart by CriOS, FxiOS, EdgiOS,
    DuckDuckGo or Ddg, OPiOS or OPT), what to look for by the web address
    in that browser, then its own switch, said the same two ways; in a
    browser there not told apart, the same, with its switch to be found in
    Settings (under Apps on iOS 18 and later); in Chrome on Android
    (Chrome's own user agent, with nothing after it), the button to the
    left of the web address, then Permissions, then Camera (and Chrome's own
    permission in the phone's Settings); in Samsung Internet, Firefox, Edge,
    DuckDuckGo, Opera (OPR) or Brave (Brave by `navigator.brave`, not
    checked on a phone) on Android, or a
    browser not told apart, what to look for, in plain words. Some browsers
    built on Chrome send Chrome's user agent unchanged (Vivaldi, Kiwi) and
    are told Chrome's steps; on a computer, the button beside the web
    address;
  - inside another app's own view (Facebook, Messenger, Instagram, the
    Google app, or an iPhone view without Safari's name or an Android web
    view that doesn't say whose), where there is often no web address: look
    for a way out to a browser, or allow the camera for that app in the
    phone's Settings;
  - added to the home screen or installed, where there is no address bar:
    on an iPhone or iPad, where to look for Safari's camera setting (not
    checked on every iOS); in Chrome on Android, its Settings, then Site
    settings, then Camera; in another Android browser, what to look for; on
    a computer, the browser's Settings, then Privacy and security, then
    Site settings.
  Paths known to hold (the crew app on each phone, Chrome on Android,
  Safari's own switch before and after iOS 18, a site installed on a
  computer) are said as steps; the others as what to look for.
- Not yet verified on a real iPhone, or inside the Capacitor app on either
  platform.

![Android 16 emulator, Chrome 133: before, "Allow Chrome to take pictures and record video?" before the picker; after, straight to Downloads with every file pickable](phone-ui/android-picker-and-mark-scrollbar.jpg)

Since any file can now be picked, the importer goes by content (see
"Reading"). Receiving a file from another app (share sheet, AirDrop, "Open
in") is separate work.

## Writing (`src/lib/export.ts`)

Export sheet: pick layers (a parent ticks its sublayers), format, include
photos (KMZ), tracks as lines. The ✎ row's **Share** sends that layer and its
sublayers as KMZ with photos. Sharing goes through `shareOrDownload` (Web
Share → AirDrop on iPhone, download elsewhere). The Web Share call carries
the file alone: Safari turns a `title` into a second item (a `text.txt`
beside the file in "Save to Files").

A ticked layer that holds nothing (the same rule as reading: no features, no
attribute fields that make a form, no sublayer with something in it) is left
out of every format and of Send by QR, so ticking **All** doesn't send the
default "Placemarks" layer empty. The export sheet says "empty, not sent" on
its row. A ticked row also says when what the layer itself holds (the
features it counts, and its fields; its sublayers' rows speak for theirs)
won't all be in the file the Share button makes:

- CSV (placemarks only, and a layer's fields are columns only beside its own
  placemarks): "not in a CSV" when none of its own goes (lines, areas, a
  form), and on a layer with nothing of its own when no placemark beneath it
  goes either; "lines and areas not in a CSV" when only its placemarks go. A
  layer with nothing of its own over sublayers with placemarks says nothing:
  its name is in their Layer column.
- GPX (every feature, no fields of any kind): "fields not in a GPX" for a
  layer with features and fields, its own or its pins' (a pin's "+ Add
  field" values, Avenza's photo fields when they hold a value), "not in a
  GPX" for a form, and on a layer with nothing of its own when nothing
  beneath it goes either.
- KML, KMZ: with only forms ticked and no features anywhere, every ticked
  row says "sent only along with features" (a form goes in a KML or KMZ only
  beside a feature; a CSV or GPX never takes one, so there the rows say
  "not in a CSV" / "not in a GPX").

Send by QR, on the same sheet, is always KML or KMZ.

A form (a layer with attribute fields and no features yet) goes in a KML, a
KMZ or Send by QR only alongside at least one feature from another ticked
layer. It never goes in a GPX (no layers or fields) or a CSV (placemarks
only, so its fields aren't columns). A form can't be sent on its own: every
file needs a feature, so the sheet's buttons stay disabled, and if the ticked
layers hold no features (no placemarks, for CSV) `buildExport` makes no file
and the app says there is nothing to export.

KMZ = `doc.kml` (first entry) + `files/` (icons) + `images/` (photos):

```xml
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"
     xmlns:avenza="http://www.avenza.com" xmlns:carmanah="https://carmanahwildfire.com/ns/maps/1">
<Document>
  <name>…</name>
  <Style id="style0">…</Style> …                 one per distinct look
  <ExtendedData>
    <avenza:picklist schemaUrl="schema0" avenza:field="Crew"><avenza:picklistvalue><![CDATA[Alpha]]></avenza:picklistvalue>…</avenza:picklist>
    <carmanah:feature ref="f2" symbol="helispot" color="#1d4ed8"/>   symbol keys, geofences
    <carmanah:feature ref="f3" sym="wasp-nest" color="#facc15"/>      a symbol older versions can't draw (docs/symbols.md)
  </ExtendedData>
  <Schema id="schema0" name="schema0">          one per layer, Avenza's built-ins first
    <SimpleField type="string" name="Description"/>
    <SimpleField type="string" name="pdfmaps_photos"><displayName>Photos</displayName></SimpleField>
    <SimpleField type="bool" name="Done"/>        string / bool / int / double
  </Schema>
  <Folder id="L1">
    <name>Day 3</name>
    <styleUrl>#style7</styleUrl>                   layer default style
    <ExtendedData><SchemaData schemaUrl="#schema0"/></ExtendedData>
    <Placemark id="f1">
      <name/><description>notes + <img> for Google Earth</description>
      <TimeStamp><when>created</when></TimeStamp>
      <styleUrl>#style0</styleUrl>
      <ExtendedData>
        <Data name="per-feature field"><value>…</value></Data>
        <SchemaData schemaUrl="#schema0">
          <SimpleData name="Description">notes</SimpleData>
          <SimpleData name="pdfmaps_photos"><![CDATA[<img src="images/White_pin.jpg" /><br />]]></SimpleData>
          <SimpleData name="Done">true</SimpleData>
        </SchemaData>
      </ExtendedData>
      <Point|LineString|Polygon(+innerBoundaryIs)|gx:Track/>
    </Placemark>
    <Folder>…sublayer…</Folder>
  </Folder>
</Document></kml>
```

Plain KML 2.2 in schema element order. The only extensions are `gx:Track`
(Google's, read by Avenza and Google Earth) and namespaced elements inside
the Document's `<ExtendedData>`, which KML 2.2 allows for any XML in another
namespace; Avenza writes its picklists there itself. Plain-dot pins use a
white `files/dot.png` tinted by `IconStyle/color`; symbol pins embed their PNG,
named by the symbol's key (`files/helispot.png`, `files/nwcg-….png`; imported
icons too). KML export is the same without photos or icon files, so there a
symbol pin's style is a plain pin tinted to the pin's colour and the symbol
travels in the metadata alone. `docs/symbols.md` has every route. GPX:
waypoints, lines/tracks (with times unless "tracks as lines"), areas as
closed tracks. CSV: placemarks only;
Name, Latitude, Longitude, Altitude, Description, Layer (path), Symbol (its
key), Color, Created, then one column per attribute. Names that differ
only by spaces around them ("Crew" and "Crew ") share one column, headed by
the trimmed name and holding the value that isn't blank (a CSV's reader
trims headers), unless a pin holds two different values among them: then
each name keeps a column of its own, and a name a pin has twice with two
values gets a column for each, so no value is left out.

## Evidence used (no decompiling)

- Avenza help centre: *Attribute Schema*, *Working with Attribute Schemas*,
  *Exporting and sharing map features*, *Importing Map Features*. Types are
  String, Boolean, Real, Integer, each with an optional pick list; schemas
  travel only as KML; export options are data/schema-only, photo size and
  "convert tracks to lines".
- Publicly posted KML files exported by Avenza (found with GitHub code search
  for `pdfmaps_photos`), studied for structure only, and two open-source
  tools that read Avenza KMZ (the `avenza_kmz_importer` QGIS plugin and a KMZ
  image extractor). These show: `schemaN` schemas with built-in `Description`
  and `pdfmaps_photos` fields; types `string`/`bool`/`int`/`double`;
  `avenza:picklist` elements; one `<Folder>` per layer with a `styleUrl` and
  an empty `<SchemaData>`; placemark `<TimeStamp>`; `gx:Track` tracks with a
  `track_schema` (speed, accuracy); built-in pins as remote
  `download.avenza.com/images/pdfmaps_icons/<colour>_pin.png` hrefs; photos
  in `images/` listed as `<img src="images/NAME.jpg" /><br />` HTML.
- KML 2.2 (OGC 07-147r2) for element order and `ExtendedData`.
- Real KML exports from Avenza Maps (December 2026), read for structure and
  described above. They confirmed: one `schema0` with the built-in
  `Description` and `pdfmaps_photos` fields; one `<Folder>` per layer with a
  `styleUrl` and an empty `<SchemaData>`; a `<TimeStamp>` on every placemark;
  built-in icons as remote `pdfmaps_icons` links. New from them: the seven
  photo fields, styles after the folder, no Document name, names and file
  names ending in a space, notes only in `Description`.
- Test fixtures are synthetic (`test/fixtures/`). Real files stay out of the
  repo; the gitignored `samples/` is the place for them on a dev machine.

## Still to confirm

The real KML exports settled the structure above. These need a KMZ export
with photos, a layer with typed fields or picklists, or an import of one of
our files into Avenza:

1. **Photos go in `images/`, not `files/`.** Avenza's own KMZs use `images/`
   and the `pdfmaps_photos` field, so we write photos that way; icons go in
   `files/` (Google Earth's convention). We read photos from any folder.
2. **Notes in both places.** Avenza's own files carry the notes only in the
   `Description` field (confirmed). We write them there and also in
   `<description>` with the photos, for Google Earth. If Avenza then shows
   the notes twice, drop them from `<description>` (one line in `export.ts`).
3. **Where Avenza puts custom icons inside a KMZ** is unknown; we resolve any
   relative href, so this only matters for what we write (`files/`).
4. **Booleans** are written `true`/`false`; we read true/false/yes/no/y/n/1/0.
5. **Per-feature fields** (not in the layer schema) are written as `<Data>`.
   If Avenza ignores `<Data>`, promote them into the layer schema on export.
6. **Avenza ignores our `carmanah:` elements** in the Document `ExtendedData`
   (it keeps its own picklists there, so its reader tolerates that element).
7. **Hidden layers** are written with `<visibility>0</visibility>`; Avenza
   may show them anyway.
8. **Track extras** (Avenza's speed and accuracy arrays) are not imported and
   not written; times and altitudes are.
9. **Photo size** (Avenza's Small/Medium/Large) isn't offered: originals go
   out as they are, with their own extension (`.jpg`, `.png`, `.heic`).
   Avenza may only show JPEGs.
10. **GPX areas**: Avenza's GPX has no areas; we write them as closed tracks.
11. **CSV column names** in Avenza's own CSV export are unknown; the reader
    detects coordinates broadly.

## How it was verified

`npm test` (and so the PR check) runs these as Vitest tests under `test/`,
on synthetic fixtures (`test/fixtures/layers.ts`), with jsdom for the XML
parser and fake-indexeddb for storage:

- `kml-import.test.ts`: Avenza-style KMZ and Google Earth-style KML, KMZ
  photos from `images/` and `files/`, custom icons, zipped shapefiles.
- `avenza-export.test.ts`: the fixture shaped like a real Avenza KML export
  (`test/fixtures/avenza-export.ts`): counts, multi-line notes, dates,
  elevation (0 = none), added fields, trimmed names, the photo fields kept
  in the schema but not listed, the first-aid icon drawn as Medical and
  written back as Avenza's link, KML and KMZ round trips.
- `import-detect.test.ts`: files told apart by content: a PDF with no
  extension, files that are no map file, and everything that already worked
  by content (KML with a byte order mark, UTF-16, GPX, GeoJSON, zips).
- `import-accept.test.ts`: the picker's `accept` per platform, on real
  user-agent strings.
- `layers-roundtrip.test.ts`: export → import through KMZ, KML, GPX and CSV;
  the written schema uses Avenza's type names and picklists; togeojson reads
  our KML; the visible-features read API.
- `csv-import.test.ts`: latitude/longitude detection across delimiters,
  decimal commas, column names, DMS, WKT, MGRS, UTM and our old CSV.
- `layers-migration.test.ts` (`planMigration`) and
  `layers-migration-db.test.ts` (a seeded v5 IndexedDB upgraded and migrated
  by the real storage code).

They cover what the original browser harness checked:

- Avenza-style KMZ import: folder tree, typed schema and picklists (empty
  picklists ignored), folder default style, notes from `Description`,
  attributes, Avenza pin colours with href kept, altitude, created time,
  photos (3, bytes intact, right placemarks), custom icon (bytes intact),
  `gx:Track` times, area style.
- Google Earth-style KML: StyleMap, `<Data>`, HTML description, "lon, lat"
  with a space, polygon hole, MultiGeometry split, warnings for overlays and
  empty placemarks.
- Round trip our KMZ → our import: identical layers (tree, visibility,
  schema with types and picklists, default style) and features (geometry
  including holes and altitude, notes with `< & " ]]>` and newlines, styles,
  symbols, remote icon hrefs, attributes, track times, geofences (shape
  and distance; their alerts arrive off, see below), created
  time), photos byte-identical in order, imported icon byte-identical.
- KML-only round trip (no files), GPX and CSV round trips (what each format
  holds), five CSV dialects, our old CSV, zipped shapefiles through `shpjs`.
- `@tmcw/togeojson` reads our `doc.kml`: same feature count, typed
  SchemaData values, notes, colours, `gx:Track` times, polygon hole, folder
  tree.
- Migration on a real v5 IndexedDB seeded with old records: layers from old
  names, every field kept, overlay → editable features with styles and
  attributes, photo still linked, overlay kept as backup, flag set, second
  load adds nothing.
- In the app: drop a KMZ → layers, map fit, pins, icon, photo on the edit
  sheet, typed attribute form, layer editor, export sheet → KMZ that
  re-imports with 7 layers, 11 features, 4 photos, 1 icon.
- In the app at phone size (375×812 and 320×568), with the Avenza-shaped
  fixture: imported from My Maps, the base map opens fitted to the pins,
  drawn with the Medical symbol; the pin sheet shows the whole note (the box
  is as tall as its text, up to about eight lines, then scrolls inside),
  only the added fields, and "Done" stays in reach while the sheet scrolls;
  My Maps' base map row says "My data: 5 features in 1 layer". (Since then a
  tapped pin opens to read, with the form behind "Edit": `docs/pin-sheet.md`.)

| Imported from My Maps | Pin sheet | Layers | My Maps |
|---|---|---|---|
| ![Base map fitted to the imported pins](avenza-layers/phone-import-map.jpg) | ![Pin sheet with the whole note](avenza-layers/phone-pin-sheet.jpg) | ![Layers list with symbols](avenza-layers/phone-layers.jpg) | ![My Maps with the My data line](avenza-layers/phone-my-maps.jpg) |
