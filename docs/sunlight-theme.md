# Dark and Sunlight

The app has two looks.

- **Dark** is the look it always had, and the default. It has not changed.
- **Sunlight** is black on white with thick lines, for reading the screen
  outdoors in direct sun.

The person picks **Dark**, **Sunlight** or **Match phone** in Settings →
Display, in the "Screen" row under Layers on the map (two taps from the map),
or at the foot of My Maps. Match phone is Sunlight while the phone is in its
light mode and Dark while it is in its dark mode. The choice is one word per
person in `localStorage`, `carmanah-maps.<ownerId>.theme`
([crew-app-handoff.md §12](crew-app-handoff.md#12-dark-and-sunlight)).

![The map, Layers, a pin and the pin form in both looks](phone-ui/sunlight-map-pin-layers.jpg)

More pictures, each with Dark above Sunlight:
[My Maps, its import menu, coordinates and settings](phone-ui/sunlight-maps-coords-settings.jpg),
[export, Send by QR, offline maps, navigation and location help](phone-ui/sunlight-send-offline-nav.jpg),
[over a light map, a dark map and a white GeoPDF](phone-ui/sunlight-over-the-map.jpg),
[an error, navigating, location off, recording, and the screens that stay as they are](phone-ui/sunlight-states-and-fixed-screens.jpg),
[pin symbols: the pin form's symbol field, the picker, its search, and what is said when a symbol can't be shown](phone-ui/sunlight-symbols.jpg),
[the tool bar under the map and what each button says while its tool is working](phone-ui/sunlight-toolbar.jpg),
[one-tap Mark](phone-ui/sunlight-mark-sheet.jpg),
[the sheets that open over the bar](phone-ui/sunlight-toolbar-sheets.jpg),
[the bar and the Mark sheet with the phone on its side](phone-ui/sunlight-toolbar-landscape.jpg).
The dark map in those pictures is the streets map darkened, so that nobody's
satellite imagery is published here.

## How it is built

| File | What is in it |
|---|---|
| `src/theme.css` | Every colour the interface uses, as a variable, in three blocks: the same in both looks, Dark, Sunlight. |
| `src/sunlight.css` | What only Sunlight draws: the heavier frame of what is selected, the blue focus ring, dashed switched-off buttons, an edge on buttons that Dark shows by their fill alone (the pin symbol buttons), the frames that say what a tool on the bar is doing, the strip under the phone's clock. Every rule starts with `:root[data-theme='sunlight']`. |
| `src/lib/theme.ts` | The setting, and keeping `<html data-theme>` and `<meta name="theme-color">` right while the page is open. It reads the stored choice again whenever the page comes back in front, so a choice written elsewhere (another tab, the crew app) is picked up without a reload. |
| `src/lib/theme-boot.ts` | The few lines that set the look before the first paint. `build/theme-boot.ts` writes them into `index.html`. |
| `src/components/ThemeSetting.tsx` | The three buttons, used in the three places. |

## Adding or changing a screen

1. **No colour in a stylesheet.** Use a variable from `src/theme.css`. If
   none fits, add one to the Dark block with today's value and to the
   Sunlight block, and tell `test/theme.test.ts` what it sits on (the test
   fails until you do).
2. **Outlines are `var(--line-w)` wide** (1 px in Dark, 2 px in Sunlight);
   on the map, `var(--chrome-line-w)`.
3. **Sunlight's targets:** text 7:1 on what it sits on, in every state:
   at rest, under a finger, in a band of a list, selected, in a box marked
   wrong. Outlines, icons and control edges 3:1. No state is held to a
   lower figure. No thin grey text. Nothing shown by colour alone:
   "selected" is yellow *and* a black frame; "switched off" is grey *and* a
   dashed edge.
4. **Dark stays as it is.** A rule that should apply only in Sunlight goes in
   `src/sunlight.css`.
5. **A screen that covers everything** (`position: fixed; inset: 0` above
   the camera scanner, as the symbol picker is) covers the black strip under
   the phone's clock too: add it to the strip rule at the top of
   `src/sunlight.css`. The test names any that is missing.
6. Look at the screen in both looks before it goes in.

## The tool bar and the Mark sheet

The bar under the map ([tool-bar-and-mark.md](tool-bar-and-mark.md)) uses
the map buttons' colours (`--chrome-*`), with an edge of its own against the
map (`--line-bar`). Dark says what a tool is doing by turning its picture
and label yellow. Yellow on white cannot carry that, so Sunlight says it
with frames, drawn inside the button so nothing moves:

| On the bar | Dark | Sunlight |
|---|---|---|
| Mark | yellow button | yellow button with a black edge |
| Measure, while measuring | yellow outline, yellow label | black outline twice as thick |
| Track: recording | red middle that beats, the time as its label | the same, and a black edge with a yellow band inside |
| Track: paused, or stopped and not saved yet | yellow picture and label | black edge with a yellow band inside |
| Go to, while navigating | yellow picture and label | black edge with a yellow band inside |
| More, while an offline map is being saved | yellow, with the percent in a yellow tag | black edge with a yellow band inside; the tag has a black edge |

On the Mark sheet the type that was chosen is yellow in both looks; in
Sunlight it also has a black frame twice as thick, as everything selected
has. The offer beside the status line ("Turn on location", "Move it to
where you are") is a yellow outline in Dark and a black one in Sunlight.
The scroll bar beside the types is drawn as lines, a thin track and a thick
thumb (`--line-sheet-strong`, `--text-sub`): grey on the dark sheet, black
and near-black on white. The line that stays at the top while the types
scroll under it is filled with `--bg`, the sheet's colour with nothing
see-through in it.

**The foot of a sheet over the bar.** In Dark a sheet is a few percent
see-through, so the part of it that lies over the bar is made solid by a
gradient (`toolbar.css`): `--bg` for as deep as the bar, thinning to
`--bg-thin`. In Dark those are the sheet's colour at full strength and the
same colour with nothing of it. In Sunlight a sheet is solid white already,
so both are white and the gradient draws nothing; a darker or see-through
`--bg-thin` there would put a band across the foot of every sheet. A new
sheet that opens from the bottom joins that one rule; the test fails on a
gradient anywhere else.

**Close at the foot of More, Track and Go to** stays put while the list
scrolls, with a patch under it that hides the list as it passes
(`phone-ui.css`). The patch starts at the inside of the button's bottom
edge. In Sunlight that edge is a 2 px black line, so there the patch starts
one edge lower (`sunlight.css`), or the button would have no bottom line.

## Left alone on purpose

- The base map's own style, pin colours, track and drawing colours, the
  position dot with its heading cone, and anything printed or exported.
- **Pin symbols.** The 66 field symbols and the NWCG set keep their own
  colours in both looks, in the picker, in lists and on the map: they are the
  same in files, on paper and on every phone
  ([symbols.md](symbols.md)). Their colours are in `src/lib/symbol-set` and
  the icon files, not in a stylesheet. So are the plain pin (a dark edge and
  a white ring round the pin's own colour) and the grey pin the map draws
  when a symbol's picture can't be made (`src/map/symbol-images.ts`). What
  follows the look is everything around a picture: the button it sits on,
  its name, the picker.
- **The QR code** and the white card it sits on: a scanner needs black on
  white with its quiet margin, whatever the look.
- **The camera scanner** and **the full-screen photo**: dark around a
  picture, so the picture is what the eye and the camera see. Their buttons
  keep the Dark values in Sunlight too. One thing differs: the photo's
  backdrop is solid black in Sunlight (in Dark it is 94% black over a dark
  page), so the white page behind does not show through as a grey ghost.
- Messages (toasts), the crosshair, the scale bar and the map credits: a
  light shape with a dark edge, which already shows on any map.
- Heat detections' marks and their key in Layers (`--heat-*`): the same in
  both looks, a colour with a dark edge and a white ring, so they show on
  any map and on either sheet. Their age is also in their size and the
  newest's white middle ([heat-detections.md](heat-detections.md)).
- The pop-up for a live fire on the map: it is MapLibre's own white box with
  near-black text in both looks. Its edge is a soft shadow, not a line.
- `color-scheme` in Dark. Dark never declared one, so the phone's own
  pickers and scroll bars are drawn as they were. Sunlight declares `light`.

## What a setting cannot reach

- **The opening screen of the installed website.** A website added to the
  Home Screen opens on a splash drawn by the phone from the web app
  manifest (`theme_color` and `background_color` in `vite.config.ts`), before
  any of the page runs. A manifest holds one fixed colour and cannot follow a
  setting, so that splash is dark in both looks, and Android's title bar for
  the installed website starts dark until the page loads and sets
  `theme-color`. Someone who chose Sunlight sees a dark splash for a moment,
  then the white page. The store app has no manifest; its launch screen is
  the crew app's own.
- **The phone's clock and battery.** A page cannot colour them. In Sunlight
  the page keeps a black strip under them, as tall as the notch area, so
  they read as they do in Dark. The strip follows the visible part of the
  page while the keyboard is up (`--visible-top`, `src/lib/keyboard-fit.ts`).
  Send by QR and the symbol picker cover the whole screen, the page's strip
  included, so each carries the same strip of its own.
- **The keyboard and the phone's own pickers** follow the browser or the
  app, not the page
  ([crew-app-handoff.md §12](crew-app-handoff.md#12-dark-and-sunlight)).

## What keeps it true

`test/theme.test.ts`:

- computes the contrast of every kind of text against every fill that kind
  of text can be on (sheets, bands, pressed, selected, warning and error
  boxes), and of every outline against what it sits on, from
  `src/theme.css`: Sunlight against the targets above, Dark against what it
  gave before the theme (recorded there, under target in many places: that
  is what Sunlight is for);
- fails if a stylesheet writes text in a colour, or fills with one, that no
  text check covers;
- checks the shapes on the map against dark satellite, streets, forest and a
  white GeoPDF;
- **pins Dark:** every value of the Dark look is listed in
  `test/fixtures/dark-look.ts`, and the test fails when `src/theme.css` and
  that list differ. Changing Dark means changing both, on purpose;
- fails on any colour written out in a stylesheet (hex, a colour function,
  any colour name or system colour, in a rule, an animation or a `var()`
  fallback) and on any variable declared outside `src/theme.css`, bar a
  short list with reasons;
- fails on a fade or a colour written in a component's own `style`, set from
  script, or written into SVG markup, bar the pictures listed there with
  why (the plain pin, the position dot's heading cone);
- fails if a screen that covers the strip under the phone's clock has no
  strip of its own, and if a pin symbol's button loses its edge in Sunlight;
- fails if a tool on the bar that is on or working is shown in Sunlight by
  colour alone, if the foot of a sheet over the bar would show a band in
  Sunlight or is not the sheet's own colour in Dark, and if Close at the foot
  of a list of tools loses its bottom edge;
- runs the script that is written into the page against the app's own rules
  for whose setting it is and which look it gives.
