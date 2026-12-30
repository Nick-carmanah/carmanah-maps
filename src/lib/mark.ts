import type { Position } from 'geojson'
import { DEFAULT_LAYERS, FIRE_SYMBOLS, type UserFeature } from './features'
import { DEFAULT_LAYER_COLOR, isAutoLayer, type Layer } from './layers'
import type { GpsFix } from './position'
import { symbolChoicePatch } from './symbols'
import { ownerPrefKey } from './storage/prefs'
import type { LocateState } from '../map/locate'

/**
 * Mark: one tap saves a pin, then the sheet asks what it is. This file is the
 * thinking behind it, with nothing drawn: where the pin goes and what the
 * sheet says about it, what the pin is called, what a type sets, and what
 * Undo takes back. (The sheet: components/MarkSheet.tsx; the wiring:
 * hooks/useMark.tsx.)
 *
 * Where the pin goes: the phone's position when location is on and the
 * latest fix is both fresh and accurate enough; otherwise the middle of the
 * map (the crosshair), and the sheet says which was used and why. Mark never
 * asks the phone for a position itself, so it can never leave someone at a
 * permission prompt: it only uses a fix a running watch already has.
 */

/** A fix older than this isn't where the phone is now: at a walk, 15 s is about 20 m. */
export const MARK_MAX_AGE_MS = 15_000

/**
 * A fix worse than this isn't marked: the pin could be on the wrong side of a
 * road or a creek. A phone in the open reports 3 to 10 m and under trees 10 to
 * 30 m; worse than that it is usually guessing from cell towers. (Plot GPS
 * average discards fixes worse than 20 m by default.)
 */
export const MARK_MAX_ACCURACY_M = 30

/** The last type is offered again for this long: a row of hotspots, not tomorrow's first pin. */
export const MARK_REMEMBER_MS = 30 * 60_000
/**
 * The sheet opens under the finger that tapped Mark, with Undo where Mark
 * was. A double tap (a habit, a glove, a wet screen) would save the pin and
 * take it away again, so for this long after a mark the sheet's buttons,
 * all but Done, do nothing, and neither does a second tap on Mark.
 */
export const MARK_SETTLE_MS = 400

/** Is a tap this long after the mark a choice, not the tail of a double tap? */
export function tapIsMeant(markedAt: number, now: number): boolean {
  const waited = now - markedAt
  // A clock that was set back must not lock the sheet.
  return waited >= MARK_SETTLE_MS || waited < 0
}

/** Is the phone's location in use? */
export type LocationStatus =
  /** Nothing is watching: the Locate button is off and no tool is using GPS. */
  | 'off'
  /** Refused for this app: only the phone's settings can change it. */
  | 'blocked'
  /** Locate was just tapped and the first position isn't in yet. */
  | 'finding'
  | 'on'

/**
 * @param locate   the Locate button's state
 * @param watching a tool is watching GPS (a track recording, navigation, a geofence)
 * @param denied   the last thing a tool's watch was told was "refused", and no
 *   position has come in since (lib/position.ts)
 */
export function locationStatus(locate: LocateState, watching: boolean, denied: boolean): LocationStatus {
  // The Locate button has a position: that is live, and wins over what a
  // tool's watch was told earlier (refused for Track, then allowed from
  // Locate, is on).
  if (locate === 'following' || locate === 'showing' || locate === 'lost' || locate === 'lost-away') return 'on'
  // The same the other way round: a tool's watch that is running and has not
  // been refused wins over what the Locate button was told earlier (refused
  // there, allowed in the phone's settings since, then a track started).
  if (watching && !denied) return 'on'
  if (locate === 'blocked') return 'blocked'
  // Locate was just tapped: its answer is on the way, and says more than an old refusal.
  if (locate === 'waiting' || locate === 'waiting-away') return 'finding'
  return denied ? 'blocked' : 'off'
}

export type MarkReason =
  /** At the phone's position. */
  | 'gps'
  /** The rest are at the crosshair: */
  | 'off'
  | 'blocked'
  | 'finding'
  | 'no-fix'
  | 'stale'
  | 'inaccurate'
  | 'accuracy-unknown'

export interface MarkPlacement {
  position: Position
  at: 'gps' | 'crosshair'
  reason: MarkReason
  /** The fix's accuracy, when there was a fresh one. */
  accuracyM: number | null
  /** How old the latest fix was, when there was one. */
  ageMs: number | null
  /** Put there afterwards with the sheet's "Move it…" button. */
  moved?: boolean
}

/** Where a pin marked now goes. */
export function placeMark(input: {
  crosshair: Position
  /** The newest fix any watch has had this session. */
  fix: GpsFix | null
  /**
   * How long ago that fix reached the app (lib/position.ts, fixAgeMs): counted
   * from its arrival, not from its own timestamp, which is the GPS's clock.
   */
  ageMs: number | null
  location: LocationStatus
}): MarkPlacement {
  const { crosshair, fix, location } = input
  const ageMs = fix ? input.ageMs : null
  const atCrosshair = (reason: MarkReason, accuracyM: number | null = null): MarkPlacement => ({
    position: [crosshair[0], crosshair[1]],
    at: 'crosshair',
    reason,
    accuracyM,
    ageMs,
  })
  if (location === 'blocked') return atCrosshair('blocked')
  if (location === 'off') return atCrosshair('off')
  if (!fix || ageMs == null || ageMs > MARK_MAX_AGE_MS) {
    if (location === 'finding') return atCrosshair('finding')
    return atCrosshair(fix ? 'stale' : 'no-fix')
  }
  if (fix.accuracy == null) return atCrosshair('accuracy-unknown')
  if (fix.accuracy > MARK_MAX_ACCURACY_M) return atCrosshair('inaccurate', fix.accuracy)
  return {
    // No height: a phone's GPS height is far rougher than its position, and
    // the pin's sheet reads the terrain's instead (like a saved track's points).
    position: [fix.lng, fix.lat],
    at: 'gps',
    reason: 'gps',
    accuracyM: fix.accuracy,
    ageMs,
  }
}

function ageText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 90) return `${s} s`
  const min = Math.round(s / 60)
  if (min < 90) return `${min} min`
  return `${Math.round(min / 60)} h`
}

/** The sheet's first line: where the pin went and, at the crosshair, why. */
export function markHeadline(p: MarkPlacement, distance: (metres: number) => string): string {
  if (p.moved) {
    return p.at === 'gps' ? `Moved to where you are, ±${distance(p.accuracyM ?? 0)}` : 'Moved to the crosshair'
  }
  switch (p.reason) {
    case 'gps':
      return `Marked where you are, ±${distance(p.accuracyM ?? 0)}`
    case 'off':
      return 'Marked at the crosshair: location is off'
    case 'blocked':
      return 'Marked at the crosshair: location is blocked'
    case 'finding':
      return 'Marked at the crosshair: still finding where you are'
    case 'no-fix':
      return 'Marked at the crosshair: no GPS position yet'
    case 'stale':
      return `Marked at the crosshair: the last GPS position is ${ageText(p.ageMs ?? 0)} old`
    case 'inaccurate':
      return `Marked at the crosshair: GPS is only good to ±${distance(p.accuracyM ?? 0)} here`
    case 'accuracy-unknown':
      return "Marked at the crosshair: the phone can't say how good its GPS position is"
  }
}

/** What the sheet's one extra button does, if it has one. */
export type MarkOffer =
  /** Location is off: turn it on (the phone may ask). */
  | 'turn-on'
  /** Location is blocked: show where the switch is. */
  | 'how-to'
  /** The pin is at the crosshair and there is a good position now. */
  | 'move-to-gps'
  /** The pin is where the phone is, and the map is looking somewhere else. */
  | 'move-to-crosshair'

/** Closer than this, the crosshair and the pin are the same place: nothing to move. */
export const SAME_PLACE_M = 10

/**
 * @param current where the pin is
 * @param now     where a pin marked this instant would go
 * @param crosshairAwayM how far the crosshair is from the pin now (nothing while
 *   the map follows the phone: the crosshair is on the blue dot)
 */
export function markOffer(current: MarkPlacement, now: MarkPlacement, crosshairAwayM: number): MarkOffer | null {
  if (current.at === 'gps') {
    return crosshairAwayM > Math.max(SAME_PLACE_M, current.accuracyM ?? 0) ? 'move-to-crosshair' : null
  }
  if (now.at === 'gps') return 'move-to-gps'
  if (now.reason === 'off') return 'turn-on'
  if (now.reason === 'blocked') return 'how-to'
  return null
}

export const MARK_OFFER_LABEL: Record<MarkOffer, string> = {
  'turn-on': 'Turn on location',
  'how-to': 'How to turn it on',
  'move-to-gps': 'Move it to where you are',
  'move-to-crosshair': 'Move it to the crosshair',
}

// ---- What it is ----

export interface MarkType {
  /** A symbol key (lib/features.ts, FIRE_SYMBOLS); '' is a plain pin. */
  key: string
  label: string
  /** The layer pins of this type are filed in. */
  layer: string
}

/**
 * The types on the sheet, in the order of its buttons, three to a row. '' is
 * the plain pin. The symbol table says what each is called and where it is
 * filed.
 *
 * The first six are the ones the sheet shows before anything is scrolled, in
 * the places they have always had (Pump site where Water source was). The
 * twelve after them are the rest of what crews asked for by name, in the
 * order they asked. A key that is taken off this list stays a symbol like
 * any other; only Mark stops offering it.
 */
export const MARK_TYPE_KEYS = [
  'hotspot',
  'hazard',
  'danger-tree',
  'pump',
  'structure',
  '',
  'cell-signal',
  'staging',
  'radio-tower',
  'camp',
  'bridge',
  'culvert',
  'helispot',
  'command-post',
  'medical',
  'weather-unit',
  'rain-gauge',
  'safety-zone',
]

/** How many of them show before the sheet is scrolled: two rows of three. */
export const MARK_FIRST_TYPES = 6

export const PLAIN_PIN: MarkType = { key: '', label: 'Pin', layer: DEFAULT_LAYERS.pin }

/**
 * The sheet's types, in order. The plain pin is always one of them: where
 * the list has it, or last when a list leaves it out.
 */
export function markTypes(
  symbols: Record<string, { label: string; layer: string }> = FIRE_SYMBOLS,
  keys: readonly string[] = MARK_TYPE_KEYS,
): MarkType[] {
  const types: MarkType[] = []
  for (const key of keys) {
    if (!key) types.push(PLAIN_PIN)
    else if (symbols[key]) types.push({ key, label: symbols[key].label, layer: symbols[key].layer })
  }
  return types.includes(PLAIN_PIN) ? types : [...types, PLAIN_PIN]
}

// ---- The sheet with more types than fit: what shows, and what a touch means ----

/**
 * A row of type buttons, measured in px from the top of the part of the sheet
 * that scrolls (the line that says where the pin went is above the first row).
 */
export interface MarkRow {
  top: number
  bottom: number
}

/** Where a row more than the first ones is shown, the map above the sheet keeps at least this much (px). */
export const MARK_MAP_KEEPS_PX = 300

/** How much of the next row shows under the last whole one: this share of its height, and never less than… */
export const MARK_PEEK_SHARE = 0.45
/** …this (px): the top edge of its buttons and the tops of their pictures. */
export const MARK_PEEK_MIN_PX = 22
/** Less than this of the row under the last whole one is not seen as a row (px): the line of its top edge at most. */
export const MARK_PEEK_LEAST_PX = 10
/** A row counts as cut off when at least this much of its foot is missing (px): its bottom edge and half its label. */
export const MARK_CUT_MIN_PX = 10

/**
 * Less than this of what is right under the line that stays (the words over
 * the types, or a row scrolled part under it) is a sliver, not worth showing (px)…
 */
export const MARK_SLIVER_PX = 26
/** …and this much is left over the row after it when it goes (px). */
export const MARK_GAP_KEPT_PX = 8

/** How much of a row shows when it is the one cut off under the last whole row. */
function peekOf(row: MarkRow): number {
  return Math.max(MARK_PEEK_MIN_PX, Math.round((row.bottom - row.top) * MARK_PEEK_SHARE))
}

/**
 * How tall the part of the sheet that scrolls is, upright: the rows of the first types
 * whole, then every further row there is room for, and under the last whole
 * row the top of the next one, cut off. A sheet that ends on a whole row
 * looks complete; a row that is cut says there is more below without a word.
 *
 * @param rows      every row of types, top to bottom
 * @param firstRows how many rows hold the types that show before scrolling
 * @param end       where what scrolls ends (the bottom of the last row)
 * @param room      how tall this part may be before a row more than the first
 *   ones is left out (upright: while the map keeps MARK_MAP_KEEPS_PX)
 * @param cap       how tall the stylesheet lets it be at all (the map never
 *   has less than its 190 px)
 * @returns the height, or null when there is nothing to limit: every row
 *   shows, or the stylesheet's own height is the best there is
 */
export function markBodyHeight(input: { rows: MarkRow[]; firstRows: number; end: number; room: number; cap: number }): number | null {
  const { rows, end, cap } = input
  if (!rows.length) return null
  const room = Math.min(input.room, cap)
  const first = Math.max(0, Math.min(input.firstRows, rows.length))
  /** The height that shows `count` rows whole and the top of the one after. */
  const cutAfter = (count: number): number => (count >= rows.length ? end : rows[count].top + peekOf(rows[count]))
  let shown = first
  while (shown < rows.length && cutAfter(shown + 1) <= room) shown++
  if (shown >= rows.length && end <= cap) return null
  const height = cutAfter(shown)
  return height <= cap ? height : markPlainCut(rows, first, cap)
}

/**
 * The height is what the stylesheet gives (the rows that should show and the
 * top of the next do not fit: large text, a long line about where the pin
 * went; or the sheet stands beside the map and is as tall as the screen),
 * less the little it takes for the cut to fall through a row and not between
 * two. Never at the cost of the first rows: those show as whole as the
 * screen lets them, and the scroll bar beside them says the rest.
 *
 * @param first how many rows are never cut on purpose: those of the first types
 * @param cap   the height the stylesheet gives
 * @returns a height a little under `cap`, or null when `cap` is right as it is
 */
export function markPlainCut(rows: MarkRow[], first: number, cap: number): number | null {
  // The last row that starts above the cut.
  let at = -1
  for (let i = 0; i < rows.length; i++) if (rows[i].top < cap) at = i
  if (at < 0) return null // the cut is above the types: nothing to line up with
  const row = rows[at]
  /** Take the foot off row `i`, unless it is one of the first rows or the last of all. */
  const footOff = (i: number): number | null => (i >= first && i < rows.length - 1 ? rows[i].bottom - MARK_CUT_MIN_PX : null)
  // Too little of it shows to be seen as a row: cut the one above instead.
  if (cap - row.top < MARK_PEEK_MIN_PX) return at > 0 ? footOff(at - 1) : null
  // Whole, or nearly: take its foot off.
  if (cap > row.bottom - MARK_CUT_MIN_PX) return footOff(at)
  return null
}

/**
 * Where the types are scrolled to as the sheet opens, so the type the pin
 * has is in view: no further than it takes to show its row whole and the top
 * of the row under it, so as much as can be of what is above it stays.
 *
 * @param row      which row the chosen type is in
 * @param viewport how tall the part that scrolls is
 * @param end      where what scrolls ends
 * @param head     how tall the line about where the pin went is: it stays at
 *   the top of the part that scrolls, over whatever is scrolled under it
 * @param first    how many rows hold the first types, the ones that show
 *   together where they can
 * @param stops    where each line of what is between that line and the types
 *   starts (words, a button): the line that stays cuts through none of them
 * @returns the scroll position (0 when the row shows without scrolling)
 */
export function markScrollTo(input: {
  rows: MarkRow[]
  row: number
  viewport: number
  end: number
  head?: number
  first?: number
  stops?: number[]
}): number {
  const { rows, viewport, end, head = 0 } = input
  const row = rows[input.row]
  if (!row) return 0
  const first = Math.min(input.first ?? 0, rows.length)
  const ofTheFirst = input.row < first
  // What is to show whole: the row of the pin's type; for one of the first types, their rows down to the last.
  const whole = ofTheFirst ? rows[first - 1] : row
  /** How much shows of the row the foot of the view cuts, with the types scrolled to `at`. */
  const cutShows = (at: number) => {
    const under = rows.find((r) => r.bottom > at + viewport)
    return under ? at + viewport - under.top : Infinity
  }
  // In view as the sheet is. For the first types there is one thing more: a
  // row seen cut off under them, or the sheet looks complete.
  if (whole.bottom <= viewport && (!ofTheFirst || cutShows(0) >= MARK_PEEK_LEAST_PX)) return 0
  /** The first row at the top of the view: with the gap over it, and without. */
  const fromTheFirst = [MARK_GAP_KEPT_PX, 0].map((gap) => Math.max(0, rows[0].top - head - gap))
  const next = rows[rows.indexOf(whole) + 1]
  const foot = next ? next.top + peekOf(next) : end
  // Never with its top under the line that stays, on a sheet too short for the row and the one under it.
  const last = Math.max(0, Math.min(row.top - head, end - viewport))
  let to = Math.max(0, Math.min(foot - viewport, last))
  // One of the first types (large text on a small phone, where even they do
  // not all show as the sheet opens): the rows of the first types whole, from
  // the first, if the chosen one is still whole then. The gap over them is
  // kept where enough of the row under them still shows to be seen as a row;
  // where it does not, the gap goes to that row, which is what says there
  // are more.
  if (ofTheFirst && to + head > rows[0].top) {
    const backs = fromTheFirst.filter((back) => back < to && row.bottom <= back + viewport)
    if (backs.length) to = backs.find((back) => cutShows(back) >= MARK_PEEK_MIN_PX) ?? backs[backs.length - 1]
  }
  // Among what is between the line that stays and the types (words, a button)
  // that line cuts through nothing: each line of it shows whole or not at
  // all. Back to where one starts, if what is to show whole still does and a
  // row is seen cut off under it; if not, on to where the next one starts.
  if (input.stops && to > 0 && to + head < rows[0].top - MARK_GAP_KEPT_PX) {
    const starts = [...input.stops.map((top) => Math.max(0, top - head)), fromTheFirst[0]].sort((a, b) => a - b)
    const back = starts.filter((at) => at <= to && whole.bottom <= at + viewport && cutShows(at) >= MARK_PEEK_LEAST_PX).pop()
    to = back ?? Math.min(starts.find((at) => at >= to) ?? to, last)
  }
  // What shows right under that line: the words over the types, or a row with
  // its top under the line. A sliver of either (the tails of a line of words,
  // the foot of a button with its label cut through) is worse than none: on
  // to the gap over the row after it. Never past the top of the chosen row.
  // And not when the pin's type is one of the first ones: then the row cut
  // by the line is one of theirs, the types used most, and a sliver of it
  // says they are there.
  const line = to + head
  const cut = rows.find((r) => r.top < line && r.bottom > line)
  const shows = cut ? cut.bottom - line : rows[0].top - line
  const under = cut ? rows[rows.indexOf(cut) + 1] : rows[0]
  const tidy = cut ? !ofTheFirst : shows > MARK_GAP_KEPT_PX
  if (under && shows < MARK_SLIVER_PX && tidy) {
    // The gap over that row: what there is between two rows, and no more, or the foot of the row above would show in it.
    const gap = cut ? Math.min(MARK_GAP_KEPT_PX, under.top - cut.bottom) : MARK_GAP_KEPT_PX
    to = Math.max(to, Math.min(under.top - head - gap, last))
  }
  return to
}

/** A finger may wander this far between going down and coming up, and still have tapped (px). */
export const MARK_TAP_SLOP_PX = 10
/** A finger that comes down this soon after the types last moved has landed on a moving list: it stops it (ms). */
export const MARK_STILL_MS = 150

/** A finger going down on the types. */
export interface MarkPress {
  x: number
  y: number
  /** How far the types were scrolled. */
  scrollTop: number
  /** The types were still moving (a flick that had not come to rest). */
  moving: boolean
}

/**
 * Was that a tap on a type, and not a drag to scroll the types or a touch
 * that stopped them moving? The browser tells the two apart itself; this is
 * the second lock, because a wrong type renames and refiles the pin.
 *
 * @param down where the finger went down, or null when nothing did (the
 *   button was pressed from a keyboard or a switch)
 */
export function tapChooses(down: MarkPress | null, up: { x: number; y: number; scrollTop: number }): boolean {
  if (!down) return true
  if (down.moving) return false
  if (Math.abs(up.scrollTop - down.scrollTop) > 1) return false
  return Math.hypot(up.x - down.x, up.y - down.y) <= MARK_TAP_SLOP_PX
}

/**
 * The scroll bar beside the types: a phone hides its own until the list is
 * moved, and this one always shows, so its thumb, shorter than its track,
 * says there is more. Lengths in px along the track.
 *
 * @returns null when everything shows and there is nothing to scroll
 */
export function markScrollThumb(input: { viewport: number; content: number; scrollTop: number }): { top: number; height: number } | null {
  const { viewport, content } = input
  if (!(viewport > 0) || content <= viewport + 1) return null
  const height = Math.max(24, Math.round((viewport * viewport) / content))
  const travel = viewport - height
  const scrolled = Math.min(1, Math.max(0, input.scrollTop / (content - viewport)))
  return { top: Math.round(travel * scrolled), height }
}

/**
 * "Hotspot 3": one more than the highest "Hotspot N" there is, so two pins
 * never share a name, also after one in the middle was deleted. With a call
 * sign or fire number set (lib/naming.ts), `convention` builds the name and a
 * second one the same day gets _2.
 */
export function markName(label: string, taken: string[], convention?: (what: string) => string): string {
  const names = new Set(taken)
  if (convention) {
    const base = convention(label)
    if (!names.has(base)) return base
    let n = 2
    while (names.has(`${base}_${n}`)) n++
    return `${base}_${n}`
  }
  let highest = 0
  for (const name of names) {
    if (!name.startsWith(`${label} `)) continue
    const rest = name.slice(label.length + 1)
    if (/^\d{1,6}$/.test(rest)) highest = Math.max(highest, Number(rest))
  }
  return `${label} ${highest + 1}`
}

/**
 * A plain pin takes its layer's own symbol, as any new pin does. With it
 * goes the picture kept for a symbol this version of the app can't draw
 * (LayerStyle.symbolIcon), or the pin would show as a plain one.
 */
function layerPicture(type: MarkType, layer: Layer | undefined): { symbolIcon?: string } {
  return !type.key && layer?.style.symbol && layer.style.symbolIcon ? { symbolIcon: layer.style.symbolIcon } : {}
}

/** The pin Mark saves. */
export function markedPin(input: {
  id: string
  position: Position
  type: MarkType
  /** The layer it is filed in (the type's own). */
  layer: Layer | undefined
  layerId: string
  taken: string[]
  convention?: (what: string) => string
  now: number
}): UserFeature {
  const { type, layer } = input
  const symbol = type.key || layer?.style.symbol
  return {
    id: input.id,
    kind: 'pin',
    name: markName(type.label, input.taken, input.convention),
    notes: '',
    color: layer?.style.color ?? DEFAULT_LAYER_COLOR,
    coordinates: input.position,
    layerId: input.layerId,
    ...(symbol ? { symbol } : {}),
    ...layerPicture(type, layer),
    createdAt: input.now,
    updatedAt: input.now,
  }
}

/**
 * The same pin as another type: its symbol, its name and, while it is still
 * in one of the layers the app files things in by itself, its layer (a pin
 * someone moved into a layer of their own stays there).
 *
 * @param layerFor the id of the user's layer with this name, made if needed
 */
export function retypedPin(
  pin: UserFeature,
  type: MarkType,
  opts: {
    /** The layers as they are this instant (`layerFor` may just have made one). */
    getLayers: () => Layer[]
    layerFor: (name: string) => string
    /** Every other feature's name. */
    taken: string[]
    convention?: (what: string) => string
    now: number
  },
): UserFeature {
  const current = opts.getLayers().find((l) => l.id === pin.layerId)
  const layerId = isAutoLayer(current) ? opts.layerFor(type.layer) : pin.layerId
  // A plain pin takes its layer's own symbol, if the layer has one, as any new pin does.
  const layer = opts.getLayers().find((l) => l.id === layerId)
  const symbol = type.key || layer?.style.symbol
  const next: UserFeature = {
    ...pin,
    // What choosing a symbol changes on a pin, as the pin's own form does it.
    ...symbolChoicePatch(pin, symbol ?? ''),
    ...layerPicture(type, layer),
    name: markName(type.label, opts.taken, opts.convention),
    layerId,
    updatedAt: opts.now,
  }
  // Nothing is kept as "no symbol": the pin is stored without the field.
  if (!next.symbol) delete next.symbol
  if (next.symbolIcon === undefined) delete next.symbolIcon
  if (next.iconHref === undefined) delete next.iconHref
  return next
}

/**
 * Layers Mark made for a pin that isn't in them any more (the type was
 * changed, or the pin was undone): they go again, so trying the buttons
 * doesn't leave empty layers behind. Only layers this mark made itself, and
 * only while nothing is in them.
 */
export function emptyLayersToDrop(madeHere: string[], layers: Layer[], features: UserFeature[]): string[] {
  return madeHere.filter(
    (id) =>
      layers.some((l) => l.id === id) &&
      !features.some((f) => f.layerId === id) &&
      !layers.some((l) => l.parentId === id),
  )
}

// ---- The last type, for marking a row of the same thing ----

/**
 * Per person (`carmanah-maps.<ownerId>.mark-last`, storage/prefs.ts): it says
 * what someone last marked and when, so the next person on the phone doesn't
 * start with it, and removing a person removes it. An older phone-wide
 * `carmanah-mark-last` is left alone: it is never read, and it runs out
 * within MARK_REMEMBER_MS anyway.
 */
const lastTypeKey = () => ownerPrefKey('mark-last')

/** What is stored: the type and when it was last used. */
export function lastTypeRecord(key: string, now: number): string {
  return JSON.stringify({ key, at: now })
}

/** The type to start the next mark with: the last one chosen, while it is recent. '' = a plain pin. */
export function lastTypeFrom(raw: string | null, now: number, types: MarkType[] = markTypes()): string {
  if (!raw) return ''
  try {
    const saved = JSON.parse(raw) as { key?: unknown; at?: unknown }
    if (typeof saved.key !== 'string' || typeof saved.at !== 'number') return ''
    if (now - saved.at > MARK_REMEMBER_MS || saved.at > now + MARK_REMEMBER_MS) return ''
    return types.some((t) => t.key === saved.key) ? saved.key : ''
  } catch {
    return ''
  }
}

export function readLastType(now: number): string {
  try {
    return lastTypeFrom(localStorage.getItem(lastTypeKey()), now)
  } catch {
    return '' // storage unavailable: every mark starts as a plain pin
  }
}

/** What is remembered, as stored, so Undo can put it back (null = nothing). */
export function lastTypeStored(): string | null {
  try {
    return localStorage.getItem(lastTypeKey())
  } catch {
    return null
  }
}

/** Undo: the mark that was taken back doesn't choose the next one's type. */
export function restoreLastType(stored: string | null): void {
  try {
    if (stored == null) localStorage.removeItem(lastTypeKey())
    else localStorage.setItem(lastTypeKey(), stored)
  } catch {
    // Storage unavailable: nothing was remembered either.
  }
}

export function writeLastType(key: string, now: number): void {
  try {
    localStorage.setItem(lastTypeKey(), lastTypeRecord(key, now))
  } catch {
    // Storage unavailable: nothing to remember it in.
  }
}

/** The sheet's second line. */
export function markSubline(pin: { name: string }, type: MarkType, how: 'new' | 'chosen' | 'remembered'): string {
  if (!type.key && how !== 'chosen') return 'Saved already. What is it?'
  if (how === 'remembered') return `Saved as ${pin.name}, like the last one.`
  return `Saved as ${pin.name}.`
}
