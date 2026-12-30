# The pin sheet: read first, then edit

Written 2026-12-25. The sheet that opens for a pin, line or area
(`src/components/FeatureSheet.tsx`) used to be an edit form only. Imported
pins are mostly read, not edited: a clinic's pin holds its address, hours and
phone numbers in the notes, and in an emergency someone wants to read them
and call. So the sheet now opens as a read view, and the form is one tap
away.

| Read view | Further down | Edit form | 320 × 568 |
|---|---|---|---|
| ![Read view: notes with phone numbers to tap](pin-sheet/read-view.jpg) | ![Read view: fields and actions](pin-sheet/read-view-fields.jpg) | ![Edit form](pin-sheet/edit-form.jpg) | ![Read view on a small phone](pin-sheet/read-view-320.jpg) |

Everything in the screenshots is invented (made-up clinic, fictional 555
numbers, a pin on a remote icefield).

## What opens when

| How the sheet is opened | What shows | "Done" in the form |
|---|---|---|
| Tap a pin, line or area on the map | Read view | back to the read view |
| ✎ next to a feature in Layers | Edit form | closes the sheet |
| A feature just made (dropped pin, saved measurement, recorded track, projected point, GPS average) | Edit form | closes the sheet |

Tapping another feature while a sheet is open starts again with that
feature's read view.

A line or a recorded track opens from beside it too, not only from its few
drawn pixels: on the flat map, a tap within 22 px of its drawn edge (a 44 px
finger touching it) opens it (for a line up to 16 px wide, the widest the
app draws being 8; a wider one, which only an imported file can set,
reaches less far past its edge). That counts for everything of your own drawn
as a line, imported lines, tracks and areas' edges included, and for
crew-mates' shared tracks. Something right under the finger still wins (a
pin, a fire's point or its drawn perimeter, a heat mark, another line).
Beside the finger, a heat mark comes first, then a pin whose drawn mark is
within 8 px of the finger (yours, a built-in one, a crew-mate's mark, a
danger tree among them, a fire's point), then the nearest line. So a danger
tree marked on your track opens from up to about 28 px from its middle, a
plain pin about 16, before the track; further along, and right on the
track's drawn line, the track. Of two lines beside the finger the nearer
opens, yours on a tie. Inside one of your areas the area still opens,
except beside a line nearer than the area's edge; another area's edge never
takes a tap from inside one of yours. An area is measured to its whole
outline as you drew or imported it, never to the pieces the map cuts it into
(cutting a horseshoe-shaped area adds an edge across its gap that is never
drawn).

With 3D hills on, and while planning a route, a tap opens what it is right
on, or the nearest heat mark beside it: in 3D a line behind a ridge can lie
beside the finger on the screen though the ridge hides it, so only what the
finger is on opens. The same where there is too much round the finger to
measure: the work for one tap is counted, and every corner of every line
the map finds round the finger counts, however far off the rest of the line
runs, so a few dozen long tracks walked from one camp are enough, and two
dozen that spent long at one camp can be. Each feature in your list counts
too, on a tap beside a line of yours, so a list of more than about 120,000
features (of any kind) gives the reach up beside lines. Past a set amount
the tap opens what is right under the finger, or a heat mark beside it, as
before lines had a reach. A double tap to zoom beside a line opens it on the
first tap, as a double tap right on a pin or line always has. The whole rule
is at the top of `src/map/tap-target.ts`.

## The read view (`src/components/FeatureReadView.tsx`)

Top to bottom: the name with **Edit** and **Close**; coordinates (or length,
or area and perimeter) and elevation; the notes as plain wrapped text, all of
them, with the sheet scrolling when they are long; the attributes that have a
value, as label and value rows (a yes/no field reads "Yes" or "No"); photos
(tap to enlarge); then View in Google Maps and the navigation actions (Add to
route, Project from here, Follow line).

Under the part that scrolls, and so always in view: **Navigate**, any extra
actions, and **Delete** at the right. On a screen too short for all of it (a
small phone held sideways) the scrolling part gives way; the name, the
action row and the footer line stay.

Adding and removing photos, and everything else that changes the feature, is
in the form.

Phone links and the action buttons are 44 px tall, Edit and Close 40 px,
Copy 36 px.

### Fields left out

Avenza Maps' place search fills three fields on a pin it places: `Type` (the
search's category, often wrong: "bus_stop" on a hospital), `Address`, and
`PlaceId` (the search's own id). The read view shows the address and leaves
the other two out. A pin counts as one of these if it has a `PlaceId` value;
a `Type` on any other pin (typed in by a person, or a GPX waypoint's type) is
shown. Nothing is removed from the pin: the edit form lists both fields and
an export writes them back. One function decides, `readAttributes` in
`src/lib/layers.ts`, so a built-in pin gets the same treatment as an imported
one.

### Elevation

A pin can have two elevations, and the sheet names them when both show:

- **recorded elev**: the third coordinate of the pin, from the imported file
  or the GPS fix. An import drops the `0` that tools write for "none"
  (`stripFlatAltitude` in `src/lib/layers.ts`), so a pin has one only if it
  was given.
- **terrain elev**: read from the map's terrain tiles at the pin
  (`src/lib/elevation.ts`); works offline in a saved area.

A pin with no recorded elevation shows the terrain's as plain "elev", as
before. The edit form shows the same line (`FeatureStatLine.tsx`).

### Phone numbers (`src/lib/phone-links.ts`)

Numbers in the notes and in attribute values become `tel:` links. The rule
is: when in doubt, don't link. A wrong link on this screen is worse than a
missing one.

Linked (North American numbers; area code and exchange both start 2 to 9):

| Written | Dials |
|---|---|
| `250 555 0100`, `250-555-0100`, `250.555.0100`, `(250) 555-0100`, `250 555-0100` | `+12505550100` |
| `1-800-555-0100`, `1 (800) 555-0100`, `+1 250 555 0100`, `+12505550100` | with the `+1` |
| `250-555-0100 ext 12`, `x12`, `ext. 12`, `extension 12`, `local 12` | the number; the extension is part of the link's text but is **not dialled** |
| `555-0100` or `555 0100` (seven digits) | `5550100`, as written: no area code is added, and the link says **no area code** |
| `2505550100` (no separators) | `+12505550100` |

The last two are linked only where the text says they are phone numbers: an
extension after the number; a word such as Phone, Tel, Cell, Call, After
hours or Emergency room straight before it on the same line; a line that
says to call somebody and then gives the number ("Call security @ 555-0100",
"call the duty nurse at 555-0100": a word for calling, up to three words,
then the number); or a field whose name says it holds phone numbers
(`isPhoneLabel`: Phone, Tel, Cell, Mobile, Contact; not Fax).

A seven-digit number does not connect where ten digits are needed (British
Columbia). The link stays, because a phone's dialler lets the caller add the
area code, and it carries the words "no area code" under the number so the
reason is plain before the tap.

#### Numbers written with spaces

Spaces are the weakest way to write a number, because spaces also sit
between numbers that have nothing to do with each other. `250 555 0100` and
`250 555-0100` are linked on a line of their own, after a word for "phone",
and after a word for who answers ("ER 250 555 0100", "Emergency room 250 555
0100", "Sample Valley health unit 250 555 0100"). They are **not** linked
where the text around them says the groups are separate things:

- **A word before that takes a number of its own**: "Room 204 555-0100" is
  room 204 and a local number; "Elev 800 950 1200", "Ch 250 555 0100", "km
  204 555-0100". The words are in `NUMBER_LABELS` (numbered places,
  measurements, radio, positions and roads, reference numbers, numbered
  resources). "Emergency room" and "health unit" are whole phrases for who
  answers and are not caught by "room" and "unit".
- **A unit after**: "800 950 1200 m", and ft, km, MHz, kHz, ha, L and the
  like. A capital and a full stop ("250 555 0100 L. Sample") is an initial.
- **More numbers either side**: "650 800 950 1200", "Hwy 97 250 555 0100",
  "250 555 0100 8-4". Not counted: a phone number straight before, and "24
  h" or "24/7" after.

A word for "phone" straight before, `+1`, brackets round the area code, or a
phone field settle it, and the number is linked whatever follows. None of
this touches numbers written with dashes or dots: "Room 204-555-0100" is
linked.

One thing these rules cannot tell: three separate numbers of three, three
and four digits after an ordinary word, with no unit ("Benches at 800 950
1200"), look exactly like "Reach the nurse at 250 555 0100" and are linked.

#### Lists

"250-555-0100,250-555-0101" is two numbers, as is "…/…". A comma after any
other digits still joins ("1,250").

#### Long notes

A note is somebody's file and can be anything, including one line of a
hundred thousand digits. The rules look at most 40 characters before a
candidate and 24 after, and never past its line, so the time taken grows in
step with the text (200 KB on one line: a few milliseconds). `LinkedText`
looks through a text once, not on every draw of the sheet.

Not linked: coordinates (`49 02.536N`, `122 17.908 W`, `-123.1207`, UTM,
MGRS), postal codes, times (`0830-1630`, and `830-1630` even after "Call"),
dates, radio frequencies (`122.2`), plain counts, a number that is part of a
longer run of digits, oddly grouped numbers (`201-250 0800`), numbers that
break the North American pattern (`123-456-7890`), and numbers after another
country's code (`+44 …`). `test/phone-links.test.ts` holds the full list.

iPhone Safari links number-shaped text by itself, hours and coordinates
included. `index.html` turns that off (`format-detection: telephone=no`), so
these rules are the only ones.

The patterns use no lookbehind, which Safari before 16.4 cannot parse.

### Copying the notes

The **Copy** button next to the notes, or a long press on the notes text
(finger or pen, half a second; the box turns yellow), copies all of the
notes. A long press on a phone number is left to the phone (its own Call /
Copy menu). With a mouse the text can be selected instead.

`src/lib/clipboard.ts`: the Clipboard API, falling back to the old copy
command through a hidden text box, so it needs no plugin in the crew app and
no network.

## A sheet for a feature that cannot be edited

For layers that ship with the app. `readOnly` gives the read view only: no
Edit, no Delete, no form, and none of the editing props.

```tsx
<FeatureSheet
  readOnly
  feature={pin}            // a UserFeature (name, notes, coordinates, attributes)
  layers={[]}              // or the layers to find pin.layerId in, for the order of its fields
  photos={[]}
  onClose={close}
  onNavigate={goTo}        // optional: leave out and there is no Navigate button
  navigation={…}           // optional: more navigation buttons
  actions={<button className="btn">…</button>}   // optional: main actions, next to Navigate
  footer="Built-in layer"  // optional: a line along the bottom of the sheet
/>
```

`actions` go in the row with Navigate, under the scrolling part, so they are
always in reach. The `footer` line sits under that row and stays in view
however long the notes are: the place for something the reader must not
miss, such as how old a built-in pin's details are.

`actions` and `footer` work on an editable sheet's read view too. Anything
added to the read view later that changes the feature (a Move button, say)
belongs behind `onEdit` / `onDelete` in `FeatureReadView`, so that
`readOnly` keeps hiding it.

## How it was verified

- `test/phone-links.test.ts`: every format above, the notes of a made-up
  clinic, 127 things that must not be linked, comma lists, the "no area
  code" mark, and 200 KB of nine kinds of text on one line, each looked
  through in under a second.
- `test/feature-read.test.ts`: which attributes the read view lists (and the
  place-search fields it leaves out), and the recorded elevation.
- `test/feature-sheet.test.ts`: the sheet as first drawn: read view for a
  tapped feature, the form for a new one, the read-only sheet (no Edit, no
  Delete, no inputs, the extra line and buttons present), Navigate and Delete
  under the scrolling part, and the "no area code" link.
- On the real lists kept on one machine (never in the repo; counts only):
  every number the first version of the rules linked is still linked, and
  the one seven-digit number in them is now linked too, with its mark.
- By hand in a browser at 375 × 812 and 320 × 568, with a synthetic layer
  (two clinics and a road): read view, Edit and Done, Close, the ✎ in
  Layers, a newly dropped pin, tapping a second feature while a sheet is
  open, two-tap Delete, Copy, and the long press (sent as touch events).
  Nothing runs off the side of the screen in either view.

## Still to confirm on real phones

- That a `tel:` link opens the dialler from inside the crew app's web view
  on iPhone and on Android. Capacitor hands links it doesn't own to the
  system, so it should; it has not been tried on a phone.
- The long press on an iPhone. Safari allows copying only from inside a
  touch handler, so the copy is tried again when the finger lifts; this was
  checked in Chromium only. The Copy button is the certain way.
- Whether dialling an extension automatically is wanted (a pause and the
  digits can be added to a `tel:` link, but phones differ in how they take
  it).
