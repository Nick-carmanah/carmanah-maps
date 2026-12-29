/**
 * The field symbols: the pictures a pin can carry for the things crews meet
 * in the field. This list is the one place a symbol is described. The map,
 * the lists, the pin sheet, the picker, the printed map and the PNG a KMZ
 * carries all draw from it (draw.ts), and every file format names a symbol
 * by its `key`.
 *
 * Rules that keep maps readable and files compatible:
 *
 * - A key is forever. Pins on crews' phones and files already sent carry it.
 *   Redraw a symbol or reword its label, but never rename or reuse a key.
 * - A group is one badge shape and one colour family, so a symbol's kind
 *   reads from its outline before its picture does, and never from colour
 *   alone (two groups that share a shape differ in the picture's meaning,
 *   not just the colour: see docs/symbols.md).
 * - Labels are the plain words crews use. `words` are the other words people
 *   search by ("bees", "tower", "hydro"). `aliases` are other names the
 *   symbol goes by ("Hazard tree", "Repeater"): read from a file exactly like
 *   its label, and ranked as a name by the picker's search.
 *
 * A pin's symbol is one of: a key from this list, an NWCG key ('nwcg-…',
 * ../nwcg.ts), 'icon-<id>' for a picture that came in a KMZ, or a key this
 * version doesn't know (from a newer version of the app): kept as it is and
 * drawn as the picture that came with it, else as a plain pin.
 *
 * A key is text. What reaches these functions from a file or from storage
 * may be anything (a number, an object): everything that isn't text is no
 * symbol, and none of them throws.
 *
 * No imports from the rest of the app except the NWCG list (and the helper
 * for names from files), so anything can use this module. docs/symbols.md has
 * the list, the sources and how to add one.
 */
import { NWCG_SYMBOLS, type NwcgSymbol } from '../nwcg'
import { isObjectMemberName } from '../own'
import { GLYPHS, type FieldSymbolKey, type Glyph } from './glyphs'

export type { FieldSymbolKey, Glyph }

export type BadgeShape = 'circle' | 'square' | 'diamond' | 'hexagon' | 'drop' | 'shield' | 'house'

export type SymbolGroupId =
  | 'fire'
  | 'hazards'
  | 'access'
  | 'water'
  | 'operations'
  | 'comms'
  | 'medical'
  | 'values'
  | 'other'

export interface SymbolGroup {
  id: SymbolGroupId
  label: string
  shape: BadgeShape
  /** Badge colour. */
  fill: string
  /** Colour of the picture on the badge. */
  ink: string
  /** Layer a pin with one of these symbols is filed in, when layers are automatic. */
  layer: string
}

const WHITE = '#ffffff'

/** In the order the picker shows them. */
export const SYMBOL_GROUPS: readonly SymbolGroup[] = [
  { id: 'fire', label: 'Fire', shape: 'circle', fill: '#d9420b', ink: WHITE, layer: 'Hotspots' },
  { id: 'hazards', label: 'Hazards', shape: 'diamond', fill: '#fcd116', ink: '#111111', layer: 'Hazards' },
  { id: 'access', label: 'Access', shape: 'square', fill: '#6b4423', ink: WHITE, layer: 'Access' },
  { id: 'water', label: 'Water', shape: 'drop', fill: '#1565c0', ink: WHITE, layer: 'Water & pumps' },
  { id: 'operations', label: 'Operations', shape: 'hexagon', fill: '#1f2933', ink: WHITE, layer: 'Operations' },
  {
    id: 'comms',
    label: 'Communications and weather',
    shape: 'hexagon',
    fill: '#6d28d9',
    ink: WHITE,
    layer: 'Communications & weather',
  },
  { id: 'medical', label: 'Medical', shape: 'shield', fill: '#15803d', ink: WHITE, layer: 'Safety' },
  { id: 'values', label: 'Values at risk', shape: 'house', fill: '#475569', ink: WHITE, layer: 'Values at risk' },
  { id: 'other', label: 'Other', shape: 'circle', fill: WHITE, ink: '#1f2937', layer: 'Placemarks' },
]

export interface FieldSymbol {
  key: FieldSymbolKey
  /** The name crews see. */
  label: string
  group: SymbolGroupId
  /** Everyday words the picker's search also finds it by. */
  words: readonly string[]
  /**
   * Other names it goes by: read from a file as it (a GPX <sym>, a CSV cell,
   * an icon's file name), and names to the picker's search.
   */
  aliases: readonly string[]
  /** Layer a new pin with this symbol is filed in, when layers are automatic. */
  layer: string
  /** Badge colour, when it isn't the group's. */
  fill?: string
  glyph: Glyph
}

interface Extra {
  aliases?: string[]
  layer?: string
  fill?: string
}

const GROUP_BY_ID = new Map(SYMBOL_GROUPS.map((g) => [g.id, g]))

/** One symbol. `words` is a comma-separated list. */
function sym(key: FieldSymbolKey, label: string, group: SymbolGroupId, words: string, extra: Extra = {}): FieldSymbol {
  return {
    key,
    label,
    group,
    words: words
      .split(',')
      .map((w) => w.trim())
      .filter(Boolean),
    aliases: extra.aliases ?? [],
    layer: extra.layer ?? GROUP_BY_ID.get(group)!.layer,
    ...(extra.fill ? { fill: extra.fill } : {}),
    glyph: GLYPHS[key],
  }
}

/** Every field symbol, in the order the picker shows them. */
export const FIELD_SYMBOLS: readonly FieldSymbol[] = [
  // ---- Fire ----
  sym('hotspot', 'Hotspot', 'fire', 'hot spot, heat, flame, fire, smoulder, smolder, burning, hot'),
  sym('spot-fire', 'Spot fire', 'fire', 'spot, spotting, ember, embers, new start, slop over, slopover'),
  sym('fire-origin', 'Fire origin', 'fire', 'origin, start, point of origin, cause, ignition, where it started'),
  sym('smoke', 'Smoke', 'fire', 'smoke report, smoker, smoking, plume'),
  sym('ash-pit', 'Ash pit', 'fire', 'ash, stump hole, burnt out stump, burned out stump, hole, deep ash, pit'),

  // ---- Hazards ----
  sym('hazard', 'Hazard', 'hazards', 'danger, caution, warning, watch out, unsafe'),
  sym('wasp-nest', 'Wasp nest', 'hazards', 'wasp, bee, bees, bee nest, hornet, yellowjacket, yellow jacket, sting, stings, nest', {
    aliases: ['Bee nest', 'Bees nest', 'Wasp or bee nest'],
  }),
  sym('danger-tree', 'Danger tree', 'hazards', 'snag, widowmaker, widow maker, leaner, dead tree, dt', {
    aliases: ['Hazard tree'],
    layer: 'Danger trees',
  }),
  sym(
    'power-line',
    'Power line',
    'hazards',
    'pole, telephone pole, phone pole, telephone line, phone line, hydro, hydro line, hydro pole, utility pole, ' +
      'power pole, wires, transmission, transmission line, transmission tower, tower, pylon',
  ),
  sym('downed-line', 'Downed line', 'hazards', 'line down, wire down, fallen line, live wire, power line down, electrical, shock'),
  sym('propane-tank', 'Propane tank', 'hazards', 'propane, gas, tank, cylinder, lpg, explosion'),
  sym('hazmat', 'Hazmat', 'hazards', 'hazardous materials, chemical, chemicals, dangerous goods, poison, toxic, skull, explosives, fuel spill'),
  sym('steep-ground', 'Steep ground', 'hazards', 'cliff, rolling rock, rolling debris, rock fall, rockfall, steep, slope, bluff, drop off'),
  sym('washout', 'Washout', 'hazards', 'wash out, washed out, road washed out, slide, slump, erosion, undercut'),
  sym('bear', 'Bear', 'hazards', 'wildlife, animal, grizzly, black bear, cougar, moose, paw'),
  sym('aerial-hazard', 'Aerial hazard', 'hazards', 'overhead wires, wires, cable, helicopter hazard, tower, span, flight hazard'),

  // ---- Access ----
  sym('bridge', 'Bridge', 'access', 'crossing, river crossing, span, load limit'),
  sym('culvert', 'Culvert', 'access', 'pipe, drain, drainage, cross drain'),
  sym('gate', 'Gate', 'access', 'barrier, fence gate, open gate'),
  sym('locked-gate', 'Locked gate', 'access', 'lock, locked, key, padlock, combination, code'),
  sym('road-closed', 'Road closed', 'access', 'closure, closed, blocked, barricade, no entry, deactivated, impassable'),
  sym('checkpoint', 'Checkpoint', 'access', 'check point, traffic control, flagger, security, road block, roadblock, check in'),
  sym('turnaround', 'Turnaround', 'access', 'turn around, pullout, pull out, room to turn, wide spot'),
  sym('no-turnaround', 'No turnaround', 'access', 'dead end, no room to turn, tight, no turn around, back out'),
  sym('parking', 'Parking', 'access', 'park, trailhead, trail head, vehicles, trucks, pull off'),
  sym('stream-crossing', 'Stream crossing', 'access', 'ford, creek, creek crossing, wet crossing, river'),
  sym('boat-launch', 'Boat launch', 'access', 'boat, ramp, launch, dock, barge, landing'),

  // ---- Water ----
  sym('water', 'Water source', 'water', 'water, creek, lake, pond, river, draft, fill site, fill'),
  // "Pump" was its name until it became "Pump site"; files that say "Pump" still mean it.
  sym('pump', 'Pump site', 'water', 'portable pump, water pump, mark 3, wajax, wick', { aliases: ['Pump'] }),
  sym('water-tank', 'Water tank', 'water', 'tank, bladder, pumpkin, porta tank, relay tank, reservoir, cistern'),
  sym('hydrant', 'Hydrant', 'water', 'fire hydrant, standpipe, municipal water'),
  sym('sprinkler', 'Sprinkler', 'water', 'sprinklers, structure protection, sps, irrigation'),
  sym('hose-lay', 'Hose lay', 'water', 'hose, hoselay, nozzle, trunk line, lateral, wye'),
  sym('dip-site', 'Dip site', 'water', 'dip, dipping, bucket, bambi, helicopter bucket'),

  // ---- Operations ----
  sym('camp', 'Camp', 'operations', 'fire camp, base camp, spike camp, tents, sleep'),
  sym('staging', 'Staging', 'operations', 'staging area, muster, marshal, assembly'),
  sym('drop-point', 'Drop point', 'operations', 'drop, drop off, supplies, delivery, dp'),
  sym('helispot', 'Helispot', 'operations', 'helipad, heli, helicopter, landing, lz, pad', { aliases: ['Heli spot'] }),
  sym('safety-zone', 'Safety zone', 'operations', 'safe, safety, sz, refuge, the black', {
    layer: 'Safety',
    fill: '#15803d',
  }),
  sym('lookout', 'Lookout', 'operations', 'look out, spotter, watch, viewpoint, binoculars'),
  sym('command-post', 'Command post', 'operations', 'command, incident command, ic, office, hq, flag', {
    aliases: ['Incident command post', 'Incident commander post', 'ICP'],
  }),
  sym('fuel-cache', 'Fuel cache', 'operations', 'fuel, gas, diesel, jerry can, fuel site, tidy tank'),
  sym('equipment-cache', 'Equipment cache', 'operations', 'gear, tools, cache, equipment, supplies, tool cache'),
  sym('heavy-equipment', 'Heavy equipment', 'operations', 'dozer, bulldozer, cat, excavator, machine, skidder, iron, equipment'),
  sym('water-tender', 'Water tender', 'operations', 'water truck, tender, tanker, truck, engine'),
  sym('crew', 'Crew', 'operations', 'people, squad, firefighters, unit, crew location, personnel'),

  // ---- Communications and weather ----
  sym('radio-tower', 'Radio tower', 'comms', 'tower, antenna, radio, comms, cell tower, mast', {
    aliases: ['Repeater', 'Radio repeater', 'Repeater or radio tower'],
  }),
  sym('cell-signal', 'Cell signal', 'comms', 'cell, service, reception, bars, signal, phone, coverage', {
    aliases: ['Cell phone service', 'Cell service', 'Phone service'],
  }),
  sym('no-signal', 'No signal', 'comms', 'dead zone, no service, no cell, no reception, no coverage, no bars'),
  sym('weather-station', 'Weather station', 'comms', 'weather, wind, windsock, fire weather, wx, raws'),
  // The key is not "mobile-weather-unit": a version of the app from before this
  // symbol reads that text as the NWCG symbol of the same name (docs/symbols.md,
  // "Adding a symbol").
  sym(
    'weather-unit',
    'Mobile weather unit',
    'comms',
    'mwu, portable weather station, weather unit, quick deploy, remote weather, portable raws, fire weather, wx',
  ),
  sym('rain-gauge', 'Rain gauge', 'comms', 'rain, rainfall, precipitation, precip, gauge, gage, mm', {
    aliases: ['Rain gage'],
  }),

  // ---- Medical ----
  sym('medical', 'Medical', 'medical', 'first aid, firstaid, medic, first aid kit, attendant, aid station, ofa', {
    aliases: ['First aid'],
  }),
  sym('hospital', 'Hospital', 'medical', 'clinic, emergency, er, health centre, health center, doctor'),
  sym('medevac', 'Medevac', 'medical', 'medivac, evacuation, extraction, air ambulance, pickup, helicopter'),

  // ---- Values at risk ----
  sym('structure', 'Structure', 'values', 'house, home, building, residence, dwelling'),
  sym('cabin', 'Cabin', 'values', 'shed, outbuilding, shack, hut, trapper cabin, lodge'),
  sym('beehive', 'Beehive', 'values', 'beehives, apiary, bees, bee yard, hives, honey', { aliases: ['Beehives'] }),
  sym('livestock', 'Livestock', 'values', 'cattle, cows, horses, animals, ranch, range, pasture, corral'),
  sym('power-site', 'Power site', 'values', 'substation, generator, electrical, hydro, transformer, power, utility'),
  sym('cultural-site', 'Cultural site', 'values', 'heritage, archaeological, arch site, sacred, culturally modified tree, cmt'),
  sym('log-deck', 'Log deck', 'values', 'logs, landing, timber, decked wood, wood, deck'),

  // ---- Other ----
  sym('photo-point', 'Photo point', 'other', 'photo, camera, picture, view'),
  sym('note', 'Note', 'other', 'info, comment, memo, text, sign'),
  sym('sample-plot', 'Sample plot', 'other', 'plot, survey, sample, monitoring, cruise'),
  sym('question', 'Question', 'other', 'unknown, check, confirm, unsure, verify, not sure'),
  // A danger tree someone on the crew has marked safe (crew-app-handoff.md §16.9); also a pin of its own.
  sym('safe-tree', 'Safe tree', 'other', 'safe, felled, cleared, all clear', {
    layer: 'Safe trees',
  }),
]

const BY_KEY = new Map<string, FieldSymbol>(FIELD_SYMBOLS.map((s) => [s.key, s]))
const NWCG_BY_KEY = new Map<string, NwcgSymbol>(NWCG_SYMBOLS.map((s) => [s.key, s]))

/** Text with something in it. Anything else names no symbol. */
const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''

/** The field symbol with this key, if it is one. */
export function fieldSymbol(key: string | undefined | null): FieldSymbol | undefined {
  return isText(key) ? BY_KEY.get(key) : undefined
}

export function isFieldSymbol(key: string | undefined | null): boolean {
  return isText(key) && BY_KEY.has(key)
}

export function nwcgSymbol(key: string | undefined | null): NwcgSymbol | undefined {
  return isText(key) ? NWCG_BY_KEY.get(key) : undefined
}

export function symbolGroup(id: SymbolGroupId): SymbolGroup {
  return GROUP_BY_ID.get(id)!
}

/**
 * The field symbols the app had before this set, by key. Versions of the app
 * from then draw these and the NWCG symbols and nothing else, and hide a pin
 * whose file names any other symbol, so files name the two kinds apart
 * (export.ts, `symbolAttribute`). This list never changes: a symbol added
 * later is not in it.
 */
const FIRST_SET: ReadonlySet<string> = new Set<FieldSymbolKey>([
  'drop-point',
  'helispot',
  'safety-zone',
  'staging',
  'water',
  'pump',
  'medical',
  'hazard',
  'danger-tree',
  'hotspot',
  'structure',
  'beehive',
  'camp',
])

/** A symbol every version of the app can draw: one of the first field symbols, or an NWCG one. */
export function isFirstSetSymbol(key: string | undefined | null): boolean {
  return isText(key) && (FIRST_SET.has(key) || NWCG_BY_KEY.has(key))
}

/** Key prefix of a picture that came in a KMZ and lives in the icons store. */
export const ICON_PREFIX = 'icon-'

export function isImportedIcon(symbol: string | undefined | null): boolean {
  return isText(symbol) && symbol.startsWith(ICON_PREFIX)
}

/** A field or NWCG symbol: one this version of the app has a picture for. */
export function isKnownSymbol(key: string | undefined | null): boolean {
  return isText(key) && (BY_KEY.has(key) || NWCG_BY_KEY.has(key))
}

/** Anything the app can draw as it stands: a known symbol or a stored picture. */
export function isDrawableSymbol(key: string | undefined | null): boolean {
  return isKnownSymbol(key) || isImportedIcon(key)
}

/**
 * What a symbol key looks like: lower-case letters and digits in words joined
 * by single hyphens, 2 to 64 characters. In a file this app wrote, text with
 * this shape that isn't a key this version knows is kept as a key from a
 * newer version (symbols.ts and kml.ts say how a file shows it is ours);
 * anything else in a file is not a key.
 *
 * A name every object answers to ("constructor") is never a key: code that
 * looks a key up in a plain table, here or in a version of the app already on
 * crews' phones, would take it for a symbol it has.
 */
const KEY_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export function isSymbolKeyShaped(text: string | undefined | null): text is string {
  return isText(text) && text.length >= 2 && text.length <= 64 && KEY_SHAPE.test(text) && !isObjectMemberName(text)
}

/**
 * A key the app has no picture for: the shape of a key, but not a field
 * symbol, an NWCG symbol or a stored picture. From a newer version of the
 * app, most likely.
 */
export function isUnknownSymbol(key: string | undefined | null): boolean {
  return isSymbolKeyShaped(key) && !isDrawableSymbol(key)
}

export function symbolLabel(symbol: string | undefined | null): string {
  if (!isText(symbol)) return ''
  return (
    BY_KEY.get(symbol)?.label ?? NWCG_BY_KEY.get(symbol)?.label ?? (isImportedIcon(symbol) ? 'Imported icon' : symbol)
  )
}

/** Layer a new pin with this symbol is filed in, when layers are automatic. */
export function symbolLayer(symbol: string | undefined | null): string | undefined {
  if (!isText(symbol)) return undefined
  return BY_KEY.get(symbol)?.layer ?? NWCG_BY_KEY.get(symbol)?.layer
}

/** A name boiled down for matching: "Drop Point.png" and "drop-point" are the same. */
export function symbolSlug(text: string): string {
  return text
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

const FIELD_BY_NAME = new Map<string, string>()
for (const s of FIELD_SYMBOLS) {
  for (const name of [s.key, s.label, ...s.aliases]) {
    const slug = symbolSlug(name)
    if (!FIELD_BY_NAME.has(slug)) FIELD_BY_NAME.set(slug, s.key)
  }
}

/**
 * The field symbol a name stands for: its key, its label or one of its
 * aliases, however it is capitalised or punctuated ("Drop Point", "drop_point",
 * "drop-point.png"). Search words don't count: a file has to name the symbol.
 */
export function fieldSymbolFromName(name: string): string | undefined {
  return isText(name) ? FIELD_BY_NAME.get(symbolSlug(name)) : undefined
}

/** The NWCG symbol a name stands for: its key, its file or its label. */
export function nwcgSymbolFromName(name: string): string | undefined {
  const s = isText(name) ? symbolSlug(name) : ''
  if (!s) return undefined
  for (const n of NWCG_SYMBOLS) {
    if (n.key === s || symbolSlug(n.file) === s || symbolSlug(n.label) === s || `nwcg-${s}` === n.key) return n.key
  }
  return undefined
}

// ---------------------------------------------------------------------------
// Picker: groups and search
// ---------------------------------------------------------------------------

/** One choice in the picker: a field symbol or an NWCG one. */
export interface SymbolChoice {
  key: string
  label: string
  /** Layer a pin with it is filed in, when layers are automatic. */
  layer: string
}

export interface SymbolChoiceGroup {
  id: SymbolGroupId | 'nwcg'
  label: string
  symbols: SymbolChoice[]
}

export const NWCG_GROUP_LABEL = 'NWCG standard symbols'

/** Every symbol a crew member can pick, grouped, in the order the picker shows them. */
export function symbolChoiceGroups(): SymbolChoiceGroup[] {
  const groups: SymbolChoiceGroup[] = SYMBOL_GROUPS.map((g) => ({
    id: g.id,
    label: g.label,
    symbols: FIELD_SYMBOLS.filter((s) => s.group === g.id).map(({ key, label, layer }) => ({ key, label, layer })),
  }))
  groups.push({
    id: 'nwcg',
    label: NWCG_GROUP_LABEL,
    symbols: NWCG_SYMBOLS.map(({ key, label, layer }) => ({ key, label, layer })),
  })
  return groups
}

/** The choice for a key, if it is one a crew member can pick. */
export function symbolChoice(key: string | undefined | null): SymbolChoice | undefined {
  const s = fieldSymbol(key) ?? nwcgSymbol(key)
  return s ? { key: s.key, label: s.label, layer: s.layer } : undefined
}

const searchWords = (text: string) =>
  text
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean)

/** Does a typed word fit a word of the symbol? Its start ("rep" finds
 * "repeater"), or the same word with a plural ending ("towers" finds "tower"). */
function wordFits(typed: string, word: string): boolean {
  if (word.startsWith(typed)) return true
  return word.length >= 3 && typed.startsWith(word) && typed.length - word.length <= 2 && /^e?s$/.test(typed.slice(word.length))
}

/**
 * Little joining words. Typed, one of these never rules a symbol out
 * ("repeater or radio tower" finds Radio tower); it still counts where it
 * fits ("the black" is the Safety zone before it is the Bear).
 */
const JOINING: ReadonlySet<string> = new Set(['a', 'an', 'and', 'or', 'the', 'of', 'for', 'to', 'at', 'in', 'on', 'with'])

/**
 * The words of some names or phrases, and each two neighbours in a phrase run
 * together, so one word typed finds a name written as two ("hoselay" finds
 * "Hose lay").
 */
function wordsAndPairs(phrases: readonly string[]): string[] {
  const out = new Set<string>()
  for (const phrase of phrases) {
    const words = searchWords(phrase)
    words.forEach((w, i) => {
      out.add(w)
      if (i > 0) out.add(words[i - 1] + w)
    })
  }
  return [...out]
}

interface Indexed {
  choice: SymbolChoice
  group: string
  /** The first word of each of its names: its label, then the other names a file may call it. */
  first: string[]
  /** Every word of those names. */
  name: string[]
  /** Every word of its key and its search words. */
  other: string[]
}

let searchIndex: Indexed[] | null = null

function buildSearchIndex(): Indexed[] {
  const out: Indexed[] = []
  for (const s of FIELD_SYMBOLS) {
    const names = [s.label, ...s.aliases]
    out.push({
      choice: { key: s.key, label: s.label, layer: s.layer },
      group: GROUP_BY_ID.get(s.group)!.label,
      first: names.map((n) => searchWords(n)[0]).filter(Boolean),
      name: wordsAndPairs(names),
      other: wordsAndPairs([s.key, ...s.words]),
    })
  }
  for (const n of NWCG_SYMBOLS) {
    out.push({
      choice: { key: n.key, label: n.label, layer: n.layer },
      group: NWCG_GROUP_LABEL,
      first: searchWords(n.label).slice(0, 1),
      name: wordsAndPairs([n.label]),
      other: ['nwcg'],
    })
  }
  return out
}

export interface SymbolSearchHit extends SymbolChoice {
  /** The group it belongs to, to tell a field symbol from the NWCG one of the same name. */
  group: string
}

/**
 * Symbols that fit what was typed, best first. Nothing typed finds nothing.
 *
 * Every typed word has to fit one of the symbol's names or search words,
 * except a joining word ("or", "the"), which is let pass. A word fits by its
 * start, by a plural, or with the word typed before it when the two run
 * together into one of the symbol's words ("heli spot" fits "Helispot").
 *
 * A fit on a name ranks above a fit on a search word, and a symbol's other
 * names (the ones a file may call it: "Hazard tree", "Repeater") count as
 * names. Field symbols come before NWCG ones that fit as well.
 */
export function searchSymbols(query: string): SymbolSearchHit[] {
  const typed = searchWords(query)
  if (!typed.length) return []
  const index = (searchIndex ??= buildSearchIndex())
  const hits: { hit: SymbolSearchHit; score: number; order: number }[] = []
  index.forEach((entry, order) => {
    let score = 0
    for (let i = 0; i < typed.length; i++) {
      const t = typed[i]
      // The word, or the one before it and this one as a single word.
      const fits = (word: string) => wordFits(t, word) || (i > 0 && wordFits(typed[i - 1] + t, word))
      if (entry.first.some((w) => w.startsWith(t))) score += 4
      else if (entry.name.some(fits)) score += 3
      else if (entry.other.some(fits)) score += 1
      else if (!JOINING.has(t)) return
    }
    if (score > 0) hits.push({ hit: { ...entry.choice, group: entry.group }, score, order })
  })
  return hits.sort((a, b) => b.score - a.score || a.order - b.order).map((h) => h.hit)
}
