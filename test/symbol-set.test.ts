// @vitest-environment jsdom
/**
 * The field symbol list (src/lib/symbol-set): that it is well formed, that
 * the symbols the app already had still mean what they meant, that a name
 * from a file finds the right symbol, and that the picker's search finds
 * symbols by the words crews use.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { beforeEach, describe, expect, it } from 'vitest'
import { displaySymbol } from '../src/lib/avenza-icons'
import { FIRE_SYMBOLS, featuresToGeoJSON, type UserFeature } from '../src/lib/features'
import { AUTO_LAYER_NAMES } from '../src/lib/layers'
import { NWCG_SYMBOLS } from '../src/lib/nwcg'
import { ownerPrefKey } from '../src/lib/storage/prefs'
import {
  FIELD_SYMBOLS,
  SYMBOL_GROUPS,
  fieldSymbol,
  isDrawableSymbol,
  isFieldSymbol,
  isFirstSetSymbol,
  isKnownSymbol,
  isSymbolKeyShaped,
  isUnknownSymbol,
  nwcgSymbolFromName,
  searchSymbols,
  symbolChoiceGroups,
  symbolLabel,
  symbolLayer,
  symbolSlug,
} from '../src/lib/symbol-set'
import {
  RECENT_SYMBOLS_KEEP,
  readRecentSymbols,
  rememberSymbol,
  sanitizeRecentSymbols,
  withRecentSymbol,
} from '../src/lib/symbol-set/recent'
import {
  CSV_COLUMNS,
  GPX_CREATOR,
  isOwnCsvHeader,
  isOwnGpxCreator,
  sharedSymbolKey,
  symbolChoicePatch,
  symbolFromText,
  symbolKeyFromName,
} from '../src/lib/symbols'
import { ALSO_CALLED, ASKED_FOR } from './fixtures/symbol-names'

/** The symbols the app had before the field symbol set: key, the name each had then, and automatic layer. */
const BEFORE: [key: string, label: string, layer: string][] = [
  ['drop-point', 'Drop point', 'Operations'],
  ['helispot', 'Helispot', 'Operations'],
  ['safety-zone', 'Safety zone', 'Safety'],
  ['staging', 'Staging', 'Operations'],
  ['water', 'Water source', 'Water & pumps'],
  ['pump', 'Pump', 'Water & pumps'],
  ['medical', 'Medical', 'Safety'],
  ['hazard', 'Hazard', 'Hazards'],
  ['danger-tree', 'Danger tree', 'Danger trees'],
  ['hotspot', 'Hotspot', 'Hotspots'],
  ['structure', 'Structure', 'Values at risk'],
  ['beehive', 'Beehive', 'Values at risk'],
  ['camp', 'Camp', 'Operations'],
]
/** Reworded since. The key and the layer stay, and the old name still reads as the symbol. */
const REWORDED: Record<string, string> = { pump: 'Pump site' }

/**
 * Field symbols whose key is also what an NWCG symbol answers to ("bridge" and
 * "nwcg-bridge"). All of them came with the reader that tells the two apart.
 * A key added later must not be one of these: see the test that uses this.
 */
const KEYS_NWCG_ANSWERS_TO = [
  'aerial-hazard', 'bridge', 'camp', 'culvert', 'dip-site', 'drop-point', 'fire-origin', 'gate',
  'hazard', 'helispot', 'lookout', 'medical', 'pump', 'safety-zone', 'stream-crossing', 'water-tank',
]

const keys = FIELD_SYMBOLS.map((s) => s.key as string)

describe('the field symbol list', () => {
  it('has between 40 and 70 symbols, each with a key of its own', () => {
    expect(keys.length).toBeGreaterThanOrEqual(40)
    expect(keys.length).toBeLessThanOrEqual(70)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('keeps every symbol the app already had: same key, same layer, and the name it had still means it', () => {
    for (const [key, was, layer] of BEFORE) {
      const label = REWORDED[key] ?? was
      const s = fieldSymbol(key)
      expect(s, key).toBeDefined()
      expect([s!.label, s!.layer], key).toEqual([label, layer])
      expect(isFirstSetSymbol(key), key).toBe(true)
      expect(FIRE_SYMBOLS[key], key).toMatchObject({ label, layer })
      // Versions from then named a symbol by its label in GPX and CSV: those files still read.
      expect(symbolKeyFromName(was), was).toBe(key)
      expect(symbolFromText(was), was).toBe(key)
    }
    // Only Pump has been reworded ("Pump site").
    expect(BEFORE.filter(([key, was]) => fieldSymbol(key)!.label !== was).map(([key]) => key)).toEqual(['pump'])
    // Nothing added since counts as one every version of the app knows.
    const first = new Set(BEFORE.map(([key]) => key))
    for (const key of keys) expect(isFirstSetSymbol(key), key).toBe(first.has(key))
    for (const n of NWCG_SYMBOLS) expect(isFirstSetSymbol(n.key), n.key).toBe(true)
  })

  it('gives every symbol a key that is a key, a name, a group, a layer and a picture', () => {
    const groups = new Set(SYMBOL_GROUPS.map((g) => g.id))
    for (const s of FIELD_SYMBOLS) {
      expect(isSymbolKeyShaped(s.key), s.key).toBe(true)
      expect(s.key.startsWith('icon-') || s.key.startsWith('nwcg-'), s.key).toBe(false)
      expect(s.label.trim(), s.key).toBe(s.label)
      expect(s.label.length, s.key).toBeGreaterThan(1)
      // A name has to fit under a picture in the picker's grid, in two lines
      // on the narrowest phone ("Mobile weather unit" is the longest).
      expect(s.label.length, s.key).toBeLessThanOrEqual(19)
      expect(groups.has(s.group), s.key).toBe(true)
      expect(s.layer.length, s.key).toBeGreaterThan(0)
      expect(AUTO_LAYER_NAMES.has(s.layer), `${s.key} files into "${s.layer}"`).toBe(true)
      expect(s.glyph.parts.length, s.key).toBeGreaterThan(0)
      expect(s.words.length, `${s.key} has search words`).toBeGreaterThan(0)
      for (const w of s.words) expect(w, s.key).toBe(w.toLowerCase().trim())
    }
    for (const g of SYMBOL_GROUPS) {
      expect(FIELD_SYMBOLS.some((s) => s.group === g.id), g.id).toBe(true)
      expect(AUTO_LAYER_NAMES.has(g.layer), g.layer).toBe(true)
    }
  })

  it('has no two symbols with the same name, alias or key, however it is written', () => {
    const seen = new Map<string, string>()
    for (const s of FIELD_SYMBOLS) {
      for (const name of [s.key, s.label, ...s.aliases]) {
        const slug = symbolSlug(name)
        expect(slug, `${s.key}: "${name}"`).not.toBe('')
        const other = seen.get(slug)
        expect(other === undefined || other === s.key, `"${name}" names both ${other} and ${s.key}`).toBe(true)
        seen.set(slug, s.key)
      }
    }
  })

  it('shares no key with the NWCG set, so a file that names a key names one symbol', () => {
    const nwcg = new Set(NWCG_SYMBOLS.map((n) => n.key))
    for (const key of keys) expect(nwcg.has(key), key).toBe(false)
    expect(new Set([...keys, ...nwcg]).size).toBe(keys.length + nwcg.size)
  })

  it('gives a symbol added since the first 64 a key that no NWCG name answers to', () => {
    // A version of the app that does not know a key yet keeps it, shows a
    // plain pin (or the picture in a KMZ) and passes it on. But first it asks
    // whether the text names an NWCG symbol, and "mobile-weather-unit" does
    // ("nwcg-mobile-weather-unit"): in a GPX or a CSV that version would turn
    // the pin into the NWCG symbol for good, and in a KMZ drop its picture.
    // So that symbol's key is "weather-unit". The sixteen below came in with
    // the reader that tells the two apart; nothing may be added to them.
    expect(keys.filter((key) => nwcgSymbolFromName(key) !== undefined).sort()).toEqual(KEYS_NWCG_ANSWERS_TO)
    for (const key of ['rain-gauge', 'weather-unit']) {
      expect(isFieldSymbol(key), key).toBe(true)
      expect(nwcgSymbolFromName(key), key).toBeUndefined()
    }
    expect(nwcgSymbolFromName('mobile-weather-unit')).toBe('nwcg-mobile-weather-unit')
    expect(isFieldSymbol('mobile-weather-unit')).toBe(false)
  })

  it('knows a symbol from a picture from a key it has never seen', () => {
    expect(isKnownSymbol('wasp-nest')).toBe(true)
    expect(isKnownSymbol('nwcg-repeater')).toBe(true)
    expect(isKnownSymbol('icon-12ab')).toBe(false)
    expect(isDrawableSymbol('icon-12ab')).toBe(true)
    expect(isUnknownSymbol('icon-12ab')).toBe(false)
    expect(isUnknownSymbol('drone-launch')).toBe(true)
    expect(isUnknownSymbol('wasp-nest')).toBe(false)
    expect(isUnknownSymbol('')).toBe(false)
    expect(isUnknownSymbol(undefined)).toBe(false)
    for (const bad of ['', 'a', 'Wasp-nest', 'wasp nest', 'wasp_nest', '-wasp', 'wasp-', 'wasp--nest', 'a'.repeat(65), 'né', '<x>']) {
      expect(isSymbolKeyShaped(bad), JSON.stringify(bad)).toBe(false)
    }
    expect(isSymbolKeyShaped('a'.repeat(64))).toBe(true)
    expect(isSymbolKeyShaped('h2o')).toBe(true)
  })

  it('names a symbol for the lists, and falls back to the key for one it does not know', () => {
    expect(symbolLabel('wasp-nest')).toBe('Wasp nest')
    expect(symbolLabel('nwcg-repeater')).toBe('Repeater')
    expect(symbolLabel('icon-1')).toBe('Imported icon')
    expect(symbolLabel('drone-launch')).toBe('drone-launch')
    expect(symbolLabel('')).toBe('')
    expect(symbolLayer('wasp-nest')).toBe('Hazards')
    expect(symbolLayer('radio-tower')).toBe('Communications & weather')
    expect(symbolLayer('nwcg-repeater')).toBe('Operations')
    expect(symbolLayer('drone-launch')).toBeUndefined()
  })

  it('offers every field symbol once in the picker, group by group, then the NWCG set', () => {
    const groups = symbolChoiceGroups()
    expect(groups.map((g) => g.id)).toEqual([...SYMBOL_GROUPS.map((g) => g.id), 'nwcg'])
    const offered = groups.flatMap((g) => g.symbols.map((s) => s.key))
    expect(offered).toEqual([...keys, ...NWCG_SYMBOLS.map((n) => n.key)])
    for (const g of groups) expect(g.symbols.length, g.label).toBeGreaterThan(0)
  })
})

describe('matching a name from a file to a symbol', () => {
  it('finds every field symbol by its key, its icon file name, its name and its aliases', () => {
    for (const s of FIELD_SYMBOLS) {
      const names = [
        s.key,
        `${s.key}.png`,
        `files/${s.key}.png`,
        `files\\${s.key}.PNG`,
        s.label,
        s.label.toUpperCase(),
        `${s.label}.png`,
        s.label.replace(/ /g, '_'),
        encodeURIComponent(`${s.label}.png`),
        ...s.aliases,
      ]
      for (const name of names) expect(symbolKeyFromName(name), `"${name}"`).toBe(s.key)
      expect(symbolFromText(s.key), s.key).toBe(s.key)
      expect(symbolFromText(` ${s.label} `), s.label).toBe(s.key)
    }
  })

  it('finds every NWCG symbol by its key and by the file this app writes for it', () => {
    for (const n of NWCG_SYMBOLS) {
      expect(symbolKeyFromName(n.key), n.key).toBe(n.key)
      expect(symbolKeyFromName(`files/${n.key}.png`), n.key).toBe(n.key)
      expect(symbolFromText(n.key), n.key).toBe(n.key)
    }
  })

  it('gives every symbol an icon file name of its own in a KMZ', () => {
    const files = [...keys, ...NWCG_SYMBOLS.map((n) => n.key)].map((key) => `${key}.png`.toLowerCase())
    expect(new Set(files).size).toBe(files.length)
    // The plain pin's dot is not a symbol.
    expect(files).not.toContain('dot.png')
    expect(symbolKeyFromName('files/dot.png')).toBeUndefined()
  })

  it('takes a name shared with an NWCG symbol as the field symbol, and an NWCG name of its own as NWCG', () => {
    // As it always was for the symbols the app first had…
    expect(symbolKeyFromName('Hazard')).toBe('hazard')
    expect(symbolKeyFromName('Drop Point.png')).toBe('drop-point')
    expect(symbolKeyFromName('Helispot')).toBe('helispot')
    expect(symbolKeyFromName('Water Source')).toBe('water')
    // …and so for the ones added with the field symbol set.
    expect(symbolKeyFromName('Bridge')).toBe('bridge')
    expect(symbolKeyFromName('Aerial Hazard')).toBe('aerial-hazard')
    // A name only NWCG has is NWCG's.
    expect(symbolKeyFromName('hot-spot-or-spot-fire.png')).toBe('nwcg-hot-spot-or-spot-fire')
    expect(symbolKeyFromName('Staging Area')).toBe('nwcg-staging-area')
    expect(symbolKeyFromName('Helibase')).toBe('nwcg-helibase')
    expect(symbolKeyFromName('nwcg-bridge')).toBe('nwcg-bridge')
    expect(symbolKeyFromName('files/nwcg-aerial-hazard.png')).toBe('nwcg-aerial-hazard')
    // Four names that were NWCG's alone until crews' own names for a field
    // symbol were added: the name now means the field symbol, like the rest.
    expect(symbolKeyFromName('Repeater')).toBe('radio-tower')
    expect(symbolKeyFromName('Hazard Tree')).toBe('danger-tree')
    expect(symbolKeyFromName('Incident Command Post')).toBe('command-post')
    expect(symbolKeyFromName('Mobile Weather Unit')).toBe('weather-unit')
    // The NWCG symbols of those names are still named by key, as this app writes them.
    for (const key of ['nwcg-repeater', 'nwcg-hazard-tree', 'nwcg-incident-command-post', 'nwcg-mobile-weather-unit']) {
      expect(symbolKeyFromName(key), key).toBe(key)
      expect(symbolKeyFromName(`files/${key}.png`), key).toBe(key)
      expect(symbolFromText(key), key).toBe(key)
    }
  })

  it('reads each name crews asked for, and the other ways it is said, as the symbol it means', () => {
    expect(ASKED_FOR).toHaveLength(14)
    for (const [name, key] of [...ASKED_FOR, ...ALSO_CALLED]) {
      expect(isFieldSymbol(key), key).toBe(true)
      const written = [
        name,
        name.toUpperCase(),
        name.toLowerCase(),
        name.replace(/ /g, '  '),
        name.replace(/ /g, '_'),
        name.replace(/ /g, '-'),
        `${name}.png`,
        `files/${name}.png`,
        `files\\${name.replace(/ /g, '_')}.PNG`,
        `http://maps.example.org/icons/${encodeURIComponent(name)}.png`,
      ]
      for (const text of written) expect(symbolKeyFromName(text), `"${text}"`).toBe(key)
      // A GPX <sym> or a CSV cell, in anyone's file.
      expect(symbolFromText(name), name).toBe(key)
      expect(symbolFromText(`  ${name.toLowerCase()}  `), name).toBe(key)
    }
  })

  it('does not take a search word, a stranger or nothing for a symbol', () => {
    for (const name of ['bees', 'tower', 'hydro', 'house', 'Flag, Blue', 'red_pin.png', 'pin', '', '   ', null, undefined]) {
      expect(symbolKeyFromName(name), JSON.stringify(name)).toBeUndefined()
    }
    expect(symbolKeyFromName('%E0%A4%A.png')).toBeUndefined()
  })

  it('in a file this app wrote, keeps text shaped like a key as a key from a newer version, and nothing else', () => {
    expect(symbolFromText('drone-launch', true)).toBe('drone-launch')
    expect(symbolFromText('  drone-launch ', true)).toBe('drone-launch')
    expect(symbolFromText('Flag, Blue', true)).toBeUndefined()
    expect(symbolFromText('Waypoint', true)).toBeUndefined()
    expect(symbolFromText('icon-12ab', true)).toBeUndefined()
    expect(symbolFromText('x', true)).toBeUndefined()
    expect(symbolFromText('', true)).toBeUndefined()
    expect(symbolFromText(undefined, true)).toBeUndefined()
  })

  it('in anyone else’s file, takes only what names one of our symbols: their own words are not keys', () => {
    for (const theirs of ['drone-launch', 'campsite', 'tree', '12', 'waypoint', 'flag-blue', 'poi']) {
      expect(symbolFromText(theirs), theirs).toBeUndefined()
      expect(symbolFromText(theirs, false), theirs).toBeUndefined()
    }
    // A name of ours is ours whoever wrote it, by key or by label.
    expect(symbolFromText('wasp-nest')).toBe('wasp-nest')
    expect(symbolFromText('Bridge')).toBe('bridge')
    expect(symbolFromText('nwcg-repeater')).toBe('nwcg-repeater')
  })

  it('tells this app’s GPX by its creator and its CSV by its header row', () => {
    expect(GPX_CREATOR).toBe('Carmanah Maps')
    for (const ours of ['Carmanah Maps', ' Carmanah Maps ', 'Carmanah Maps 2.4']) {
      expect(isOwnGpxCreator(ours), ours).toBe(true)
    }
    for (const theirs of ['Garmin Connect', 'Avenza Maps', 'carmanah maps', 'Carmanah Mapsy', 'Not Carmanah Maps', '', null, undefined]) {
      expect(isOwnGpxCreator(theirs), String(theirs)).toBe(false)
    }

    expect(CSV_COLUMNS).toEqual(['Name', 'Latitude', 'Longitude', 'Altitude', 'Description', 'Layer', 'Symbol', 'Color', 'Created'])
    expect(isOwnCsvHeader([...CSV_COLUMNS])).toBe(true)
    expect(isOwnCsvHeader([...CSV_COLUMNS, 'Status', 'Phone'])).toBe(true)
    for (const theirs of [
      ['Name', 'Latitude', 'Longitude', 'Symbol'],
      ['Name', 'Latitude', 'Longitude', 'Icon'],
      ['name', 'latitude', 'longitude', 'altitude', 'description', 'layer', 'symbol', 'color', 'created'],
      ['Latitude', 'Name', 'Longitude', 'Altitude', 'Description', 'Layer', 'Symbol', 'Color', 'Created'],
      ['Name', 'Latitude', 'Longitude', 'Altitude', 'Description', 'Layer', 'Icon', 'Color', 'Created'],
      [],
    ]) {
      expect(isOwnCsvHeader(theirs), theirs.join(',')).toBe(false)
    }
  })

  it('names a pin in a file by its own key, or by the symbol standing in for its Avenza icon', () => {
    const avenza = 'http://download.avenza.com/images/pdfmaps_icons/FirstAid.png'
    expect(sharedSymbolKey({ kind: 'pin', symbol: 'wasp-nest' })).toBe('wasp-nest')
    expect(sharedSymbolKey({ kind: 'pin', symbol: 'drone-launch' })).toBe('drone-launch')
    expect(sharedSymbolKey({ kind: 'pin', symbol: 'icon-12ab' })).toBe('')
    expect(sharedSymbolKey({ kind: 'pin', iconHref: avenza })).toBe('medical')
    expect(sharedSymbolKey({ kind: 'pin' })).toBe('')
    expect(sharedSymbolKey({ kind: 'line', symbol: 'wasp-nest' })).toBe('')
  })
})

describe('what a pin is drawn with', () => {
  const pin = (p: Partial<UserFeature>): UserFeature => ({
    id: 'a',
    kind: 'pin',
    name: 'Made-up pin',
    notes: '',
    color: '#3b82f6',
    coordinates: [-121.3, 51.2],
    layerId: 'l',
    createdAt: 0,
    updatedAt: 0,
    ...p,
  })
  const drawn = (f: UserFeature) => featuresToGeoJSON([f]).features[0].properties

  it('is its own symbol when the app can draw it', () => {
    for (const key of [...keys, 'nwcg-repeater', 'icon-12ab']) expect(displaySymbol(pin({ symbol: key })), key).toBe(key)
  })

  it('is a plain pin in its own colour, with its name, for a symbol this version does not know', () => {
    const f = pin({ symbol: 'drone-launch' })
    expect(displaySymbol(f)).toBeUndefined()
    // '' is what the map's plain-pin layer draws: the pin is not left to a layer with no picture.
    expect(drawn(f)).toMatchObject({ symbol: '', color: '#3b82f6', name: 'Made-up pin' })
  })

  it('is the picture that came with it, when one came', () => {
    const f = pin({ symbol: 'drone-launch', symbolIcon: 'icon-77' })
    expect(displaySymbol(f)).toBe('icon-77')
    expect(drawn(f)).toMatchObject({ symbol: 'icon-77', name: 'Made-up pin' })
    // Only a stored picture can stand in; anything else is not trusted to be drawable.
    expect(displaySymbol(pin({ symbol: 'drone-launch', symbolIcon: 'hazard' }))).toBeUndefined()
  })

  it('is a plain pin, not nothing, for a symbol that is not even a key', () => {
    for (const junk of ['Not A Key!', '../../x', 'a'.repeat(300)]) {
      const f = pin({ symbol: junk })
      expect(displaySymbol(f), junk).toBeUndefined()
      expect(drawn(f)?.symbol, junk).toBe('')
    }
  })

  it('leaves the picture of a symbol the app knows alone, whatever came with it', () => {
    expect(displaySymbol(pin({ symbol: 'hazard', symbolIcon: 'icon-77' }))).toBe('hazard')
  })
})

describe('choosing a symbol in the pin sheet', () => {
  const AVENZA = 'http://download.avenza.com/images/pdfmaps_icons/FirstAid.png'
  const THEIRS = 'http://maps.example.org/icons/parking.png'

  it('a symbol replaces what the pin had: the kept picture and the icon link both go', () => {
    const newer = { kind: 'pin', symbol: 'drone-launch', symbolIcon: 'icon-77' }
    expect(symbolChoicePatch(newer, 'hotspot')).toEqual({ symbol: 'hotspot', symbolIcon: undefined, iconHref: undefined })
    // Both are named in the patch, so the store drops them: undefined, not left out.
    expect(Object.keys(symbolChoicePatch(newer, 'hotspot')).sort()).toEqual(['iconHref', 'symbol', 'symbolIcon'])
    for (const pin of [
      { kind: 'pin', iconHref: AVENZA },
      { kind: 'pin', symbol: 'parking', iconHref: THEIRS },
      { kind: 'pin', iconHref: 'http://maps.example.org/icons/red_pin.png' },
      { kind: 'pin' },
    ]) {
      const next = { ...pin, ...symbolChoicePatch(pin, 'wasp-nest') }
      expect(next).toMatchObject({ symbol: 'wasp-nest' })
      expect(next.symbolIcon).toBeUndefined()
      expect(next.iconHref).toBeUndefined()
      expect(displaySymbol(next)).toBe('wasp-nest')
    }
  })

  it('a plain pin lets go of the symbol, its picture, and the icon that made it a symbol', () => {
    const cases: [pin: { kind: string; symbol?: string; symbolIcon?: string; iconHref?: string }, keepsLink: boolean][] = [
      [{ kind: 'pin', symbol: 'hotspot' }, false],
      [{ kind: 'pin', symbol: 'drone-launch', symbolIcon: 'icon-77' }, false],
      // Drawn as Medical only because of Avenza's own icon.
      [{ kind: 'pin', iconHref: AVENZA }, false],
      // Drawn as Parking only because of the icon's file name: left behind,
      // the link would make it Parking again the next time the file is read.
      [{ kind: 'pin', symbol: 'parking', iconHref: THEIRS }, false],
      // Already a plain pin: nothing about its icon changes.
      [{ kind: 'pin', iconHref: 'http://maps.example.org/icons/red_pin.png' }, true],
      [{ kind: 'pin', symbol: 'drone-launch', iconHref: 'http://maps.example.org/icons/red_pin.png' }, true],
    ]
    for (const [pin, keepsLink] of cases) {
      const patch = symbolChoicePatch(pin, '')
      const next = { ...pin, ...patch }
      expect(next.symbol, JSON.stringify(pin)).toBe('')
      expect(next.symbolIcon, JSON.stringify(pin)).toBeUndefined()
      expect('symbolIcon' in patch, JSON.stringify(pin)).toBe(true)
      expect(next.iconHref, JSON.stringify(pin)).toBe(keepsLink ? pin.iconHref : undefined)
      expect('iconHref' in patch, JSON.stringify(pin)).toBe(!keepsLink)
      expect(displaySymbol(next), JSON.stringify(pin)).toBeUndefined()
    }
  })
})

describe('searching the picker', () => {
  const found = (q: string) => searchSymbols(q).map((s) => s.key)

  it('finds symbols by the everyday words for them', () => {
    expect(found('bees')[0]).toBe('wasp-nest')
    expect(found('bees')).toContain('beehive')
    expect(found('wasp')).toEqual(['wasp-nest'])
    expect(found('bee’s nest')).toEqual(['wasp-nest'])
    expect(found("bee's nest")).toEqual(['wasp-nest'])
    expect(found('tower')[0]).toBe('radio-tower')
    // "Repeater" is another name of the Radio tower, so it comes before the NWCG symbol of that name.
    expect(found('repeater')).toEqual(['radio-tower', 'nwcg-repeater'])
    expect(found('pole')).toEqual(['power-line'])
    expect(found('telephone pole')).toEqual(['power-line'])
    expect(found('hydro')).toEqual(['power-line', 'power-site'])
    expect(found('house')).toEqual(['structure'])
    expect(found('flame')).toContain('hotspot')
    expect(found('snag')).toEqual(['danger-tree'])
    expect(found('dozer')).toContain('heavy-equipment')
    expect(found('first aid')[0]).toBe('medical')
    expect(found('dead end')).toEqual(['no-turnaround'])
  })

  it('finds the pole and the tower by every name crews have for them', () => {
    // "Telephone pole" was asked for by name. Poles and lines are the Power line symbol.
    for (const words of [
      'telephone pole',
      'phone pole',
      'hydro pole',
      'utility pole',
      'power pole',
      'phone line',
      'telephone line',
      'hydro line',
      'transmission line',
      'pole',
      'pylon',
    ]) {
      expect(found(words)[0], words).toBe('power-line')
    }
    // A tower is the Radio tower first; a transmission tower is a power line.
    expect(found('tower').slice(0, 1)).toEqual(['radio-tower'])
    expect(found('tower')).toContain('power-line')
    expect(found('transmission tower')).toEqual(['power-line'])
    for (const words of ['radio tower', 'cell tower', 'repeater tower', 'antenna', 'mast']) {
      expect(found(words), words).toContain('radio-tower')
    }
  })

  it('finds a symbol while its name is still being typed, and by a plural', () => {
    expect(found('rep')).toContain('radio-tower')
    expect(found('haz')[0]).toBe('hazard')
    expect(found('towers')[0]).toBe('radio-tower')
    expect(found('BRIDGES')).toContain('bridge')
    expect(found('  Wasp   Nest ')).toEqual(['wasp-nest'])
  })

  it('puts a match on the name before a match on a search word, and field symbols before NWCG', () => {
    const bridge = searchSymbols('bridge')
    expect(bridge.map((s) => s.key).slice(0, 2)).toEqual(['bridge', 'nwcg-bridge'])
    expect(bridge[1].group).toBe('NWCG standard symbols')
    const water = found('water')
    expect(water.indexOf('water')).toBeLessThan(water.indexOf('dip-site') < 0 ? Infinity : water.indexOf('dip-site'))
    expect(water[0]).toBe('water')
  })

  it('needs every word typed to fit', () => {
    expect(found('wasp bridge')).toEqual([])
    expect(found('locked gate')).toEqual(['locked-gate'])
  })

  it('finds each name crews asked for, typed as it was written, with the right symbol first', () => {
    for (const [name, key] of [...ASKED_FOR, ...ALSO_CALLED]) {
      for (const typed of [name, name.toLowerCase(), name.toUpperCase(), `  ${name}  `]) {
        expect(found(typed)[0], `"${typed}"`).toBe(key)
      }
    }
    // The two new symbols by the other words for them.
    for (const words of ['rain', 'rainfall', 'precipitation', 'gauge', 'gage', 'rain gage', 'mm']) {
      expect(found(words)[0], words).toBe('rain-gauge')
    }
    for (const words of ['mwu', 'portable weather station', 'weather unit', 'quick deploy', 'remote weather', 'mobile weather']) {
      expect(found(words)[0], words).toBe('weather-unit')
    }
    // "Weather" alone is still the fixed station first, then the mobile unit.
    expect(found('weather').slice(0, 2)).toEqual(['weather-station', 'weather-unit'])
    expect(found('wx')).toEqual(['weather-station', 'weather-unit'])
    // Where NWCG has a symbol of the same name it comes straight after ours.
    expect(found('hazard tree')).toEqual(['danger-tree', 'nwcg-hazard-tree'])
    expect(found('mobile weather unit')).toEqual(['weather-unit', 'nwcg-mobile-weather-unit'])
    expect(found('incident command post')).toEqual(['command-post', 'nwcg-incident-command-post'])
    expect(found('pump site')).toEqual(['pump'])
    expect(found('pump').slice(0, 2)).toEqual(['pump', 'nwcg-pump'])
  })

  it('lets a joining word pass: "or", "and", "the" never rule a symbol out', () => {
    expect(found('repeater or radio tower')).toEqual(['radio-tower'])
    expect(found('radio tower or repeater')).toEqual(['radio-tower'])
    expect(found('gate or barrier')[0]).toBe('gate')
    expect(found('cell and phone service')).toEqual(['cell-signal'])
    expect(found('the bridge')[0]).toBe('bridge')
    expect(found('top of the bridge')).toEqual([])
    // Where it fits it still counts: "the black" is the Safety zone before the Bear.
    expect(found('the black')[0]).toBe('safety-zone')
    // On its own it is a word like any other: it finds what it fits, and only that.
    expect(found('the')).toEqual(['safety-zone'])
    expect(found('or')).toContain('fire-origin')
    expect(found('of')).toContain('command-post')
    expect(found('and')).toEqual([])
    expect(found('and with')).toEqual([])
    // A word that is not a joining word still has to fit: "no" is the heart of two symbols.
    expect(found('no signal')[0]).toBe('no-signal')
    expect(found('no bridge')).toEqual([])
  })

  it('finds a name typed as two words when it is written as one, and as one when it is written as two', () => {
    expect(found('heli spot')).toEqual(['helispot', 'nwcg-helispot'])
    expect(found('hot spot').slice(0, 2)).toEqual(['hotspot', 'nwcg-hot-spot-or-spot-fire'])
    expect(found('look out')[0]).toBe('lookout')
    expect(found('wash out')[0]).toBe('washout')
    expect(found('check point')[0]).toBe('checkpoint')
    expect(found('bee hive')).toContain('beehive')
    expect(found('hoselay')).toEqual(['hose-lay'])
    expect(found('safetyzone')[0]).toBe('safety-zone')
    expect(found('raingauge')).toEqual(['rain-gauge'])
    expect(found('helispots')[0]).toBe('helispot')
    // Only into a word the symbol has: two words that fit nothing together find nothing.
    expect(found('safety spot')).toEqual([])
    expect(found('heli zone')).toEqual([])
    expect(found('bridge culvert')).toEqual([])
  })

  it('finds nothing for nothing, and nothing for nonsense', () => {
    expect(found('')).toEqual([])
    expect(found('   ')).toEqual([])
    expect(found('?!')).toEqual([])
    expect(found('zzzz')).toEqual([])
  })

  it('finds every symbol by its own name and by each of its search words', () => {
    for (const s of FIELD_SYMBOLS) {
      expect(found(s.label), s.label).toContain(s.key)
      for (const w of s.words) expect(found(w), `${s.key}: "${w}"`).toContain(s.key)
    }
    for (const n of NWCG_SYMBOLS) expect(found(n.label), n.label).toContain(n.key)
  })
})

describe('recently used symbols', () => {
  beforeEach(() => localStorage.clear())

  it('puts the one just used first, each once, and keeps only so many', () => {
    expect(withRecentSymbol([], 'hazard')).toEqual(['hazard'])
    expect(withRecentSymbol(['hazard', 'bridge'], 'bridge')).toEqual(['bridge', 'hazard'])
    const many = keys.slice(0, RECENT_SYMBOLS_KEEP)
    const next = withRecentSymbol(many, 'question')
    expect(next).toHaveLength(RECENT_SYMBOLS_KEEP)
    expect(next[0]).toBe('question')
    expect(next).not.toContain(many[many.length - 1])
  })

  it('takes only symbols a person can pick', () => {
    expect(withRecentSymbol(['hazard'], '')).toEqual(['hazard'])
    expect(withRecentSymbol(['hazard'], 'icon-12ab')).toEqual(['hazard'])
    expect(withRecentSymbol(['hazard'], 'drone-launch')).toEqual(['hazard'])
    expect(withRecentSymbol(['hazard'], 'nwcg-repeater')).toEqual(['nwcg-repeater', 'hazard'])
  })

  it('remembers per person, and reads back what it wrote', () => {
    expect(readRecentSymbols()).toEqual([])
    expect(rememberSymbol('hotspot')).toEqual(['hotspot'])
    expect(rememberSymbol('wasp-nest')).toEqual(['wasp-nest', 'hotspot'])
    expect(rememberSymbol('hotspot')).toEqual(['hotspot', 'wasp-nest'])
    expect(readRecentSymbols()).toEqual(['hotspot', 'wasp-nest'])
    expect(JSON.parse(localStorage.getItem(ownerPrefKey('recent-symbols'))!)).toEqual(['hotspot', 'wasp-nest'])
  })

  it('reads damaged or foreign storage as an empty or cleaned list', () => {
    expect(sanitizeRecentSymbols('hazard')).toEqual([])
    expect(sanitizeRecentSymbols(null)).toEqual([])
    expect(sanitizeRecentSymbols(['hazard', 7, null, 'hazard', 'icon-1', 'gone-symbol', 'bridge'])).toEqual(['hazard', 'bridge'])
    expect(sanitizeRecentSymbols(keys)).toHaveLength(RECENT_SYMBOLS_KEEP)
    localStorage.setItem(ownerPrefKey('recent-symbols'), '{not json')
    expect(readRecentSymbols()).toEqual([])
    localStorage.setItem(ownerPrefKey('recent-symbols'), '["bridge","<script>"]')
    expect(readRecentSymbols()).toEqual(['bridge'])
  })
})
