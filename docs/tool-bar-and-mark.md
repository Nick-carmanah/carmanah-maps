# The tool bar and one-tap Mark

The map screen has a bar of five buttons along its bottom edge, where the
thumb is: **Mark, Measure, Track, Go to, More**. It replaces the Tools menu
and the Offline map button. Locate and Layers stay on the right of the map.

![The bar on a small Android phone and an iPhone, before and after](phone-ui/toolbar-portrait.jpg)

## Where everything is

Nothing from the Tools menu was dropped, and everything is one or two taps
from the map. `src/lib/toolbar.ts` holds this table (`TOOL_HOMES`) and
`test/toolbar.test.ts` checks it against the old menu.

| Before (Tools menu) | Now | Taps |
|---|---|---|
| Drop a pin | **Mark** saves one where you are, or at the crosshair. To choose the place by tapping the map: **More → Pin at a place on the map** | 1 or 2 |
| Draw and measure | **Measure** (tap again to put it away while nothing is drawn) | 1 |
| Record GPS track | **Track** | 1 |
| Stop GPS track | **Track → Stop** (Pause and Resume are there too) | 2 |
| Find by coordinates or name | **Go to → Find by coordinates or name**, or tap the coordinate bar as before | 2 or 1 |
| Navigate: go to, routes, project a point | **Go to** | 1 |
| Plot GPS average, GPS info, View crosshair in Google Maps, Plot photos | **More** | 2 |
| Import KML/KMZ, GPX, CSV, shapefile or GeoPDF | **More** | 2 |
| Send this area as a map | **More** | 2 |
| Profile and settings | **More** | 2 |
| Offline (its own map button) | **More → Offline maps** | 2 |

![The Tools menu before; More, Go to and Track now](phone-ui/toolbar-sheets.jpg)

**Track never pauses or stops on one tap.** With no track running, a tap
starts one. While one is running, paused or waiting to be saved, a tap opens
its choices (Pause or Resume, Stop; then Save track, Save as area, Discard).
A stray thumb on the bar can't lose part of a track.

**No tap on the bar throws away a drawing.** While a line or an area being
measured has points, a tap on Measure keeps it and says "Still drawing. Save
it, or tap Done to finish." Its own bar ends it (Save line, Save area, Done).
Mark, Track, Go to and More leave it alone too: it is only put away when
another tool that needs the map's taps is then chosen (a route, a projected
point, a pin at a place).

## What is going on shows on the bar

| | Shows as |
|---|---|
| A track recording | Track turns into a red pulsing dot with the time it has been recording ("12:34"), counted from the tap, pauses left out. The banner at the top of the map shows the same time |
| A track paused | Track reads "Paused", in yellow |
| A track stopped, not saved yet | Track reads "Save?" |
| A track that never started (location refused before its first point) | Track is as it was. If its sheet was open it goes with the track, and with it its step in Android's Back (`barSheetShown` in `src/lib/toolbar.ts`) |
| Navigating | Go to is yellow |
| Measuring | Measure is outlined yellow |
| An offline map downloading | A yellow tag on More: a percentage, or "Wait" while it waits for signal. The Offline maps row inside says it in words ("Saving a map now: 45%", "Saving a map: waiting for signal") |

![A recording track and a download in progress](phone-ui/toolbar-status.jpg)

## How the bar and everything else stack

One rule set, written at the top of `src/components/toolbar.css`:

1. **The bar is part of the map's frame, not on the map.** The map ends
   where the bar begins. So the scale bar, the map credits, the crosshair,
   the coordinate bar, Locate and Layers, and a tool's own controls
   (measuring, pin mode) can never be under it.
2. **Sheets open over the bar.** A sheet is one job at a time: Layers, a
   pin, More, Offline maps, settings. Sheets are a few percent see-through,
   for the map; over the bar that let its white labels be read through a
   sheet's own words. So the part of a sheet that lies over the bar is
   solid: its foot, as deep as the bar and the pad under it, or its left
   edge with the phone on its side (one rule in `toolbar.css` for every
   sheet that opens from the bottom; in the Sunlight look a sheet is solid
   white already and the rule draws nothing, see
   [sunlight-theme.md](sunlight-theme.md#the-tool-bar-and-the-mark-sheet)).
   The bar itself is not touched, so where a short sheet leaves some of it
   clear (on its side), those buttons show and work as they did.
3. **A job that takes the bottom of the screen replaces the bar** while it
   is open: a list docked under the map (planning a route, projecting a
   point), which needs the room and has its own buttons; **the Mark sheet**,
   which stands in the bar's place with the map drawn above it (see below);
   and **Send this area as a map**, whose box is measured against the whole
   map (with the bar left in, the box shrank and on a small phone there was
   no room to frame anything). The map's frame carries the class `bar-away`
   then.
4. **The keyboard hides the bar.** It would otherwise sit on top of the
   keyboard and take a quarter of what is left. This holds both where the
   app fits itself to the keyboard (Safari, Chrome) and where the web view
   makes the page shorter itself (the crew app on Android): there the
   keyboard is known by the page having got shorter while a field has the
   typing. A field that merely has the focus does not hide the bar (the
   keyboard put away with Back, a phone with a keyboard attached).
5. **Phone on its side: the bar stands down the left edge**, so the map
   keeps its height. The banners at the top (navigation, a track) start
   beside it. The Mark sheet stands down the left too, in the bar's place,
   and the map is the rest. A button there is never smaller than what it
   holds, so no label is cut: with little height (340 px or less: a phone's
   browser with its own bars showing) the buttons are the least a thumb
   needs, 44 px, with the picture and label a size smaller, and five fit a
   rail of 226 px. On a shorter rail than that the buttons stay whole and
   the rail scrolls.

The bar pads itself for the iPhone home indicator and the Android gesture
bar (`env(safe-area-inset-bottom)`), and on its side for the notch. Its
labels stop growing with the large text setting at 14 px, or five of them
would no longer fit a 360 px phone.

![Phone on its side](phone-ui/toolbar-landscape.jpg)

![The large text setting, 1.3× and 2×](phone-ui/toolbar-large-text.jpg)

## One-tap Mark

Tap **Mark**. The pin is saved at once, then a sheet asks what it is. Doing
nothing leaves a saved pin.

![The Mark sheet: where you are, a row of hotspots, and at the crosshair](phone-ui/mark-sheet.jpg)

### Where the pin goes

**Where you are**, when all three are true:

- location is on: the Locate button is on, or a tool is using GPS (a track
  recording, navigation, GPS info);
- the newest position is **no more than 15 seconds old**;
- its accuracy is known and is **±30 m or better**.

**Otherwise at the crosshair**, and the sheet says which and why:

| The sheet says | When |
|---|---|
| Marked where you are, ±5 m | All three above |
| Marked at the crosshair: location is off | Locate is off and no tool is using GPS |
| Marked at the crosshair: location is blocked | Location is refused for the app |
| Marked at the crosshair: still finding where you are | Locate was just tapped, no position yet |
| Marked at the crosshair: no GPS position yet | A tool is waiting for its first position |
| Marked at the crosshair: the last GPS position is 40 s old | Older than 15 s |
| Marked at the crosshair: GPS is only good to ±80 m here | Worse than ±30 m |
| Marked at the crosshair: the phone can't say how good its GPS position is | No accuracy reported |

Why these limits (`src/lib/mark.ts`):

- **15 seconds.** At a walk that is about 20 m. A phone with a GPS signal
  reports about once a second, so a position older than this means the
  signal is gone, not that the phone is slow.
- **±30 m.** In the open a phone reports 3 to 10 m, under trees 10 to 30 m.
  Worse than that it is usually guessing from cell towers, and the pin could
  be on the wrong side of a road or a creek. (Plot GPS average throws away
  fixes worse than 20 m by default; Mark is a little more forgiving because
  it is one fix, taken while walking.)

**Mark never asks the phone for a position.** It only uses one that a
running tool already has. So it can never leave someone looking at a
permission question, and a phone with location off for the site gets a pin
at the crosshair in one tap.

**How old a position is, is counted by the phone itself**, from the moment
the app received it. The time stamp on the position is not used: a phone
stamps a GPS position with the GPS's clock, and a phone that has been off
the network for days can be many seconds out, so a live position would look
old (`fixAgeMs` in `src/lib/position.ts`).

**A position the phone had kept is not taken as new.** Unlocked after a
walk, a phone may first hand over where it was when it was locked. Two
signs give that away, and neither sets a time stamp against the phone's
clock (stamps are only compared with each other, so a GPS clock that is out
changes nothing): the same reading arriving again, and the first position
after a break of 5 seconds or more whose stamp is not as much later than
the last one's as the break was long. Such a position counts as old by that
much, and the next real one is used at once (`lateOnArrival`). Not covered:
the very first position of a session, which has nothing to be compared
with, so a kept one handed over in the first second after Locate is turned
on is taken as new until the next arrives.

**"Blocked" is forgotten as soon as a position comes in**, whichever way
round. If location was refused when a track asked for it and then allowed
from the Locate button, Mark goes by the Locate button, which is live. If it
was refused at the Locate button, allowed in the phone's settings since, and
a track is now recording, Mark goes by the track's position.

The sheet has one extra button when there is something better to do. It
looks again each second, so a button appears when a position comes in or
the map is moved:

| Button | When |
|---|---|
| Turn on location | Location is off. The phone may ask. It can only turn location on, never off |
| How to turn it on | Location is blocked. Opens the steps for this phone |
| Move it to where you are | The pin went to the crosshair and a good position has come in since |
| Move it to the crosshair | The pin went to where you are and the crosshair is somewhere else. It goes to where the crosshair is when the button is tapped |

A button is drawn once a second, so what it says can be a second old. If it
can no longer be done when it is tapped (the position has gone old), the pin
stays where it is and a message says so: "The phone has no good position
right now. The pin stays where it is."

### Mark never moves the map

The Mark sheet is not laid over the map. It takes the bottom of the screen,
in the bar's place, and the map is drawn in the part above it (beside it
with the phone on its side). The crosshair is still the middle of the map
that is left, and the map does not move.

So after a mark at the crosshair:

- the pin is under the crosshair, and the coordinate bar reads the pin's
  position, while the sheet is open and after it closes;
- Mark, Done, Mark again without touching the map puts the second pin on
  the first;
- "Go to the crosshair" and "Move it to the crosshair" mean the place on
  screen.

While the sheet is open the small map shows where the pin went and little
else. The banners at its top (navigating, a track recording), the bar of a
drawing being measured, the zoom, compass and 3D buttons and the map credits
wait until the sheet closes. Nothing is stopped: the track goes on recording,
the navigation goes on, the drawing keeps its points. Locate, Layers and the
scale stay. (The credits box is open until the map is first dragged, and with
large text it lay across the pin.)

With the phone on its side the coordinate bar is as wide as the map beside
the sheet, and its figures are sized to that, so the pin's position is never
cut short.

**Undo and Done are always whole.** On a small screen with large text the
upper part of the sheet (where the pin went, the six types) scrolls, and the
row of Undo, Photo, Edit and Done stays put under it. At the normal text size
the six types show whole on every phone tested, down to 320×568; on that one
the thumbnails of photos just added are reached by scrolling.

A mark where you are, with the map looking somewhere else, also leaves the
map where it is. The pin may then be off the screen; the sheet says "Marked
where you are" and offers "Move it to the crosshair".

The sheet makes way for whatever is opened next over the map: Layers, the
search sheet, the QR scanner, a pin's own sheet, My Maps. The pin is saved
already. The steps for turning location on open over it and leave it there.

It works the other way round too: **whatever is open over the map when
Mark is tapped makes way first.** The bar can be reached with a sheet
open (the search sheet drops from the top and leaves it clear; a short
sheet leaves the top of the rail clear with the phone on its side), and
two sheets leave no map to see the pin on. Mark asks everything Android's
Back would close to close (`closeLayers` in `src/hooks/useBackLayer.ts`),
all but the map screen itself, a drawing being measured (a tap on the bar
never puts one away), its own sheet and the steps for turning location on.
The crosshair is read after that: the search sheet puts the map back where
it was as it closes, and the pin goes under the crosshair as it is left.

For a better position than one fix, **More → Plot GPS average** is
unchanged. Mark doesn't lead into it: averaging stands still for 30 to 60
seconds and makes its own pin with its own numbers.

### What is it?

Six large buttons, each a symbol picture and a label: **Hotspot, Hazard,
Danger tree, Water source, Structure, Pin**. The pictures are the field
symbols' own drawings (`SymbolIcon`), the ones the map, the Layers list and
the symbol picker show, so a symbol that is redrawn is redrawn here too.

Choosing a type:

- sets the pin's symbol, by the same rule as choosing one in the pin's own
  form (`symbolChoicePatch`);
- files it in that type's layer (Hotspots, Hazards, Danger trees, Water &
  pumps, Values at risk; a plain pin goes in Placemarks), the same rule the
  pin form uses. A layer Mark made is removed again if it ends up empty:
  another type chosen here, the symbol changed later in the pin's own form,
  the pin undone or deleted, or a save that failed. **If that layer is
  hidden it is shown again**, and a message says so ("“Hotspots” was hidden.
  It is shown again so you can see the pin."): a pin in a hidden layer is
  saved and not drawn, and with one tap and no form nothing else would say
  so. The same when Mark itself files the pin in a hidden layer. The layer
  stays shown afterwards, also if the pin is undone or moved on;
- names it by type: "Hotspot 3", one more than the highest Hotspot there is.
  With a call sign or fire number set, the naming convention builds the name
  instead.

The sheet stays open after a type is chosen, for a photo or a change of
mind. **Done** closes it.

**A row of the same thing is two taps each.** The last type chosen is used
for the next Mark for 30 minutes: Mark, Done. The sheet says "Saved as
Hotspot 4, like the last one." Tap another type to change it; tap Pin to go
back to plain pins.

Also on the sheet:

- **Undo** removes the pin just saved, any photo added to it, and a layer
  made only for it. The type remembered for the next mark goes back to what
  it was before this one.
- **Photo** takes or picks photos for this pin.
- **Edit** opens the full pin form (notes, colour, any symbol, any layer).
- **Done**, or Android's Back button, closes the sheet. Back never undoes.

**A double tap on Mark is one pin.** The sheet opens under the finger that
tapped Mark, and its buttons sit where Mark was, so a second touch (a habit,
a glove, a wet screen) would save the pin and take it away again. For 0.4 s
after a mark the sheet's buttons do nothing, all but Done, and a second tap
on Mark does nothing at all: it saves no second pin and puts nothing away
(`MARK_SETTLE_MS` in `src/lib/mark.ts`; Mark tests this before anything
else).

**A double tap on Undo is one Undo, and on Done one Done.** The same the
other way round: when Undo or Done puts the sheet away, the bar comes back
under the finger, with Mark where Undo was and Go to or More where Done
was. For the same 0.4 s after either, a tap on any of the bar's five
buttons does nothing, so the second touch saves no new pin and opens
nothing. Android's Back, and the sheet making way for another, start no
such wait: no finger was on the sheet.

### Putting a pin somewhere on purpose

**More → Pin at a place on the map** is the pin mode from before: tap the
map where the pin goes, or tap "Pin at the crosshair".

## Where the code is

| | |
|---|---|
| The bar, its sheets | `src/components/ToolBar.tsx`, `src/components/toolbar.css` |
| What is on the bar and in its sheets; where the Tools menu went | `src/lib/toolbar.ts` |
| Mark's rules: where the pin goes, the words, names, types, Undo | `src/lib/mark.ts` |
| How old a position is; "refused" | `src/lib/position.ts` |
| A sheet hearing what opens after it | `src/lib/back-stack.ts`, `src/hooks/useBackLayer.ts` |
| Mark's sheet and wiring | `src/components/MarkSheet.tsx`, `src/hooks/useMark.tsx` |
| Symbol pictures on the type buttons | `src/components/SymbolPicture.tsx` |
| Tests | `test/toolbar.test.ts`, `test/toolbar-ui.test.ts`, `test/mark.test.ts`, `test/use-mark.test.ts`, `test/position.test.ts` |

## Not done, on purpose

- No haptic tick on Mark: a web page can't vibrate an iPhone.
- The type buttons are a fixed six (`MARK_TYPE_KEYS`). Any of the other
  field symbols is two more taps: **Edit**, then the symbol in the pin's
  form. Letting a crew choose which six is a follow-up.
- With large text on a small phone (1.3× at 360×640 with a gesture bar or at
  320×568, 2× at 360×640, and any phone on its side) the second row of types
  is reached by scrolling. The map above always keeps 190 px, and Undo and
  Done never move.
