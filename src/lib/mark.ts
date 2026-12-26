import type { Position } from 'geojson'
import { DEFAULT_LAYERS, FIRE_SYMBOLS, type UserFeature } from './features'
import { DEFAULT_LAYER_COLOR, isAutoLayer, type Layer } from './layers'
import type { GpsFix } from './position'
import { symbolChoicePatch } from './symbols'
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
  if (locate === 'waiting') return 'finding'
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

/** The types on the sheet, in order. The symbol table says what each is called and where it is filed. */
export const MARK_TYPE_KEYS = ['hotspot', 'hazard', 'danger-tree', 'water', 'structure']

export const PLAIN_PIN: MarkType = { key: '', label: 'Pin', layer: DEFAULT_LAYERS.pin }

export function markTypes(symbols: Record<string, { label: string; layer: string }> = FIRE_SYMBOLS): MarkType[] {
  const typed = MARK_TYPE_KEYS.filter((key) => symbols[key]).map((key) => ({
    key,
    label: symbols[key].label,
    layer: symbols[key].layer,
  }))
  return [...typed, PLAIN_PIN]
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

const LAST_TYPE_KEY = 'carmanah-mark-last'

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
    return lastTypeFrom(localStorage.getItem(LAST_TYPE_KEY), now)
  } catch {
    return '' // storage unavailable: every mark starts as a plain pin
  }
}

/** What is remembered, as stored, so Undo can put it back (null = nothing). */
export function lastTypeStored(): string | null {
  try {
    return localStorage.getItem(LAST_TYPE_KEY)
  } catch {
    return null
  }
}

/** Undo: the mark that was taken back doesn't choose the next one's type. */
export function restoreLastType(stored: string | null): void {
  try {
    if (stored == null) localStorage.removeItem(LAST_TYPE_KEY)
    else localStorage.setItem(LAST_TYPE_KEY, stored)
  } catch {
    // Storage unavailable: nothing was remembered either.
  }
}

export function writeLastType(key: string, now: number): void {
  try {
    localStorage.setItem(LAST_TYPE_KEY, lastTypeRecord(key, now))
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
