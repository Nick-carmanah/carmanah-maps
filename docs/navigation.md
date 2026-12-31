# Navigation and orientation

The Avenza "Location tools" wave: the compass and course-up, go to a point,
routes, project a point by bearing and distance, and arrival alerts. It all
works offline, in the embedded crew-app build, and on the base map or a
single custom map opened from My Maps. Screenshots use a synthetic test map.

| Go to | Plan a route | Project a point | Course-up |
|---|---|---|---|
| ![Navigating to a placemark on a custom map](navigation/go-to.jpg) | ![Planning a route by tapping](navigation/route-plan.jpg) | ![Projecting from a placemark](navigation/project.jpg) | ![Course-up with the heading cone](navigation/course-up.jpg) |

## For crews

**Compass button** (top right, under zoom). The needle always points to
north. Tap it to switch between north-up and course-up; a turned or tilted
map is straightened first. In course-up (green ring, "C↑") the map turns so
the way you face is up, and the location dot comes on. The way you face is
the phone's compass; without one (a laptop, or no motion access on an
iPhone) it's your direction of travel from the GPS while you walk. Above
18 km/h (a truck, a helicopter) the GPS course wins, because the vehicle's
metal throws the compass off. Twisting the map with two fingers is off in
course-up. A blue cone on the location dot shows the heading, wider when
the compass is unsure.

**Navigate** (**Go to** on the tool bar, or a feature's sheet):

- *Go to the crosshair.* For coordinates, use Find by coordinates first
  (any format), then Go to the crosshair.
- *Go to a placemark or feature*, nearest first. *Follow* a saved line
  (yours, an Avenza line, a track) point by point.
- *Plan a route.* Tap placemarks or the map, or add the crosshair, your
  position or a placemark from the list. Reorder with ▲ ▼, remove with ✕,
  reverse, save as a line to share. Start follows it leg by leg.
- *Project a point.* From you, the crosshair or a placemark: a bearing
  (degrees or mils, true or magnetic per Settings; "N45E" works) and a
  distance. The line shows on the map; save it as a placemark, go to it, or
  add it to the route. The back bearing is shown for the walk back.

The readout stays at the top of the map: distance, bearing, ETA at your
current speed, the target, route progress and, when the GPS is weaker than
the arrival radius, its accuracy. The arrow points to the target from the
way you face. Back, Skip and ✎ Route change a route while you're on it.
Navigation carries on if the app is closed and reopened.

**Alerts** (Settings → Navigation): an approach heads-up (default 100 m)
and arrival (default 20 m), each once per point. On arrival a route goes on
to the next point (or waits for Skip, if you turn that off). Each alert is a
message, a vibration (Android), a beep, and a notification when the page is
in the background. iPhones don't let a web page vibrate and the silent
switch mutes the beep. "Screen on" keeps the screen awake while
navigating (more battery).

## Recording a track

**Track** on the tool bar starts recording. Tap it again for Pause or
Stop; once stopped, Save track, Save as area or Discard. The banner at the
top of the map shows the distance, the time recording, the speed and the
climb.

- **Kept on the phone as it records.** The track is written to the phone
  every 5 seconds, and at once whenever Maps leaves the screen. If Maps is
  closed, reloaded, sent Home or stops unexpectedly, the next time the map
  opens it says the track wasn't finished, and offers **Carry on**, **Save
  track** and **Discard**. At most the last few seconds are lost. Carrying
  on starts a new part of the line: nothing is drawn or measured for the
  time Maps was closed. On a shared phone it comes back only to the person
  who recorded it, and removing that person from the phone removes it,
  even with the map open at that moment (the page then writes nothing more
  of theirs). Each recording is kept on its own, so nothing stored can stop
  the next one being kept: a recording closed before its first fix is
  simply not offered, and is tidied away later.
- **One track, two windows.** On the website, a second window opened while
  the first records is offered the track too, but writes nothing of it
  unless the person carries on, saves or discards it there, and never over
  what the first window stored: carrying on takes over the track as it is
  stored then, with everything the first window recorded; saving or
  discarding a track that has grown since the second window read it does
  nothing, shows it as it is now and asks again. The first window then
  stops, and says the track was saved, discarded or carried on in another
  window; only the last few seconds it hadn't stored yet are not kept, as
  in a crash. A page brought back with the browser's Back button after its
  track was dealt with elsewhere stops the same way; it never writes the
  track back. The crew app has one map page.
- **Recording pauses while the phone is locked or Maps is in the
  background.** This is true in the crew app on iPhone and Android, and on
  the website. The banner says so while recording. Back on screen after a
  minute or more with nothing recorded, Maps says for how long, and the
  clock leaves that time out.
- **Keeping the screen on.** Where the crew app offers its keep-awake
  plugin ([crew-app-handoff.md §6](crew-app-handoff.md#6-native-plugins)),
  the app holds the screen on while recording: Maps asks it when recording
  starts and again after every unlock. Without it, as before, this works
  only where the browser or web view lets a page do it (the Screen Wake
  Lock), asked at the same moments. iPhones before iOS 16.4 have no way to,
  and whether the crew app's own web view does on iPhone and on Android has
  not been checked on a phone yet. Where neither can, the phone's own
  Auto-Lock applies: the screen goes off after its set time, and recording
  pauses with it. Nothing on screen says which case a phone is in.
- **Gaps.** After a minute or more without a fix, a next fix more than
  100 m away starts a new part of the line: the jump isn't drawn or
  counted. While Maps is on screen a phone gives about one fix a second, so
  a minute without one means the signal or the app stopped. Someone who
  stood still meanwhile comes back near where they were, and the line
  simply carries on.
- **No fix is thrown away.** A part of the line with a single fix can't be
  drawn on its own. Across a gap in the fixes (one look at the phone
  between locks) it joins the line before it, or else the next fix, as a
  straight leg, if that leg could be real: ten looks with one fix each make
  one line of ten points. Across the person's own Pause, or carrying on
  after Maps closed, nothing is joined: the fix is kept as a part of its
  own, saved as a part of no length (the fix twice), so no line is drawn and
  no distance or time is counted across the pause. It goes out and comes
  back in KML and GPX like any part. Stop
  never drops a fix, and only a track of one fix or none is "too short to
  save".
- **When a fix was taken, not when it arrived.** After a lock or Resume a
  phone may first hand over a position it kept from before. Each fix is
  timed by when it was taken, worked out from the fixes themselves (never
  from the GPS's clock against the phone's), so such a position doesn't
  look new and draw a false leg; one from before Resume is not recorded.
  If the phone's clock is set back, fixes look older than the last one
  kept: one or two are dropped, and after three in a row, each later than
  the one before, Maps says the clock went back and carries on in a new
  part.
- **Fixes that can't be real are dropped.** A fix the phone says is coarser
  than 100 m (a cell-tower position; GPS under trees reads 20–65 m, an
  iPhone's Wi-Fi position 65 m). After 15 s of nothing but those, Maps says
  so. A fix that would need more than the speed of sound (343 m/s, about
  1,235 km/h) to reach: trucks, helicopters and airliners are all slower,
  so honest travel is kept. If three such fixes in a row agree with each
  other, it was the track's last fix that was wrong (a stale position at
  the start), and the track carries on from them.
- **Saving.** The track stays on screen until the save has worked. The
  track is saved and its stored copy removed in one step, so a saved track
  is never offered again. If the phone refuses (usually because it is
  full), Maps says so in plain words and the track stays on screen, and
  stored, to try again. While the phone
  refuses to store the track as it records, the banner says closing Maps
  may lose some of it. An edit to a pin, line or area is the same: its
  sheet says "Not saved", keeps what was typed, and has Try again; Done
  tries once more first. A new pin, a measured line or area, a photo and a
  delete also say when the phone refused them.
- **Discard** asks for a second tap, in the banner and in Track's sheet.
  If removing the stored copy then fails, it is still not offered again,
  and the next start removes it.
- **Long tracks.** Adding a fix costs the same at eight hours as at one
  minute: the totals are kept as it goes, the stored copy writes only its
  last page, and the map is sent at most the last 512 points with each fix.

## How it's built

| Piece | Where |
|---|---|
| Navigation maths: legs, ETA, route advance, alerts once each, lines as routes, saved sessions | `src/lib/navigation.ts` (pure; `test/navigation.test.ts`) |
| Bearing + distance → point, typed bearings and lengths | `src/lib/cogo.ts` (from the draw-edit branch; `destination()` is now the WGS84 geodesic, and this version wins when that branch merges) |
| Heading maths: DeviceOrientation → screen heading (tilt-compensated), iOS, magnetic → true, smoothing, compass vs GPS course | `src/lib/heading.ts` (pure; `test/heading.test.ts`) |
| Live heading: one shared sensor + GPS listener, iOS permission | `src/lib/compass.ts` |
| Compass button, course-up camera, heading cone | `src/map/compass-control.ts` (replaces MapLibre's compass in `MapView.tsx`) |
| Route / projection drawing | `src/map/nav-layers.ts` (own source, added on top) |
| Settings | `src/lib/nav-settings.ts`, `src/components/NavigationSettings.tsx` |
| Alerts, keep screen on | `src/lib/nav-alerts.ts` |
| Track maths: a fix at a time (gaps, dropped fixes, running totals), segments, the live line in two parts | `src/lib/track.ts` (pure; `test/track-recording.test.ts`, `test/track-pause.test.ts`) |
| The track being recorded, stored as it grows and read back at start | `src/lib/track-journal.ts` (the person's `kv` store, each recording on its own: `recording/<id>` and `recording/<id>/<page>`; the header names the page writing it, and every write, take-over, save and removal reads the stored recording in the same transaction (`kvTransact` in `src/lib/store.ts`); saving stores the feature and removes the recording together; as Maps leaves the screen, the points the database hasn't got yet also go at once to `carmanah-maps.<ownerId>.track-tail.<id>.<page>` in localStorage, since a database write started then may not finish, and only the writer's tail ever adds to what is stored; a failed removal after Discard is marked in `…track-gone.<id>`; `test/track-journal.test.ts`, `test/track-recorder-hook.test.ts`) |
| Recording: GPS, clock, screen on, Maps leaving the screen, offered back, two-tap Discard | `src/hooks/useTrackRecorder.ts`; the banner and saving in `src/App.tsx` (`test/track-safety.test.ts` runs the whole app) |
| UI and state | `src/hooks/useNavTools.tsx` (like `useGpsTools`: App opens its list from the tool bar's Go to button and renders its view), `NavPanel`, `NavSheet`, `RoutePanel`, `ProjectSheet`, `FeaturePicker`, `navigation.css` |

Notes:

- Phones measure heading from magnetic north (iOS `webkitCompassHeading` is
  `CLHeading.magneticHeading`; Android's absolute orientation is the
  rotation-vector sensor). It's turned to true with the offline WMM2025
  declination at your fix (or the map centre) before the map uses it.
- WGS84 geodesics everywhere (`geodesic.ts` via `measure.ts`, `geo.ts` and
  `cogo.ts`): a point projected 250 m at 045° reads 250 m at 045° when you
  navigate to it, and GIS measures the same.
- Per person (shared phones): the session being navigated
  (`carmanah-maps.<ownerId>.nav-session`), the planned route (`…nav-route-draft`)
  and the settings (`…navigation`). `deleteOwnerData` removes them with the
  other prefs. The track being recorded is in the person's own database
  (`carmanah-maps.<ownerId>`, `kv`), which `deleteOwnerData` drops.
- Dev testing without a phone: `window.__posFeed(lng, lat, {speed, heading})`
  for GPS (`{accuracy}` too, for the track's rough-fix rule) and
  `window.__headingFeed(magneticDeg, accuracy)` for the compass.

## Not yet

- Checked on real phones: the iOS motion prompt in Safari and in the crew
  app's WKWebView, landscape headings, and compass calibration in the field.
- Alerts with the screen locked or the app in the background (Phase D:
  background location, haptics, local notifications).
- Recording a track with the phone locked or Maps in the background. Neither
  the crew app nor the website has background location; it needs native
  code on both phones, a new location permission and new store answers.
  Nick decides whether crews need it.
- Checked on real phones for tracks: the screen staying on through lock and
  unlock in the crew app's WebView, the track coming back after the crew
  app is closed from the app switcher, and the gap and rough-fix limits
  against real GPS in timber and in a vehicle.
- Navigating *along* a line by its nearest point (cross-track distance);
  following a line goes point by point instead.
