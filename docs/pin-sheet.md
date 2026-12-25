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

## The read view (`src/components/FeatureReadView.tsx`)

Top to bottom: the name with **Edit** and **Close**; coordinates (or length,
or area and perimeter) and elevation; the notes as plain wrapped text, all of
them, with the sheet scrolling when they are long; the attributes that have a
value, as label and value rows (a yes/no field reads "Yes" or "No"); photos
(tap to enlarge); then View in Google Maps, the navigation actions, Navigate
and Delete. Adding and removing photos, and everything else that changes the
feature, is in the form.

Phone links and the action buttons are 44 px tall, Edit and Close 40 px,
Copy 36 px.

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
| `555-0100` or `555 0100` (seven digits) | `5550100`, as written: no area code is added |
| `2505550100` (no separators) | `+12505550100` |

The last two are linked only where the text says they are phone numbers: an
extension after the number, a word such as Phone, Tel, Cell, Call or After
hours straight before it on the same line, or a field whose name says it
holds phone numbers (`isPhoneLabel`: Phone, Tel, Cell, Mobile, Contact; not
Fax).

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
  actions={<button className="btn">…</button>}   // optional: next to "View in Google Maps"
  footer="Built-in layer"  // optional: a line along the bottom of the sheet
/>
```

The `footer` line sits under the scrolling part of the sheet, so it stays in
view however long the notes are: the place for something the reader must not
miss, such as how old a built-in pin's details are.

`actions` and `footer` work on an editable sheet's read view too. Anything
added to the read view later that changes the feature (a Move button, say)
belongs behind `onEdit` / `onDelete` in `FeatureReadView`, so that
`readOnly` keeps hiding it.

## How it was verified

- `test/phone-links.test.ts`: every format above, the notes of a made-up
  clinic, and 69 things that must not be linked.
- `test/feature-read.test.ts`: which attributes the read view lists, and the
  recorded elevation.
- `test/feature-sheet.test.ts`: the sheet as first drawn: read view for a
  tapped feature, the form for a new one, and the read-only sheet (no Edit,
  no Delete, no inputs, the extra line and buttons present).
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
