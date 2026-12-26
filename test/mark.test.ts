/** Mark: where the pin goes and what the sheet says, its name, its type, and what Undo takes back. */
import { describe, expect, it } from 'vitest'
import { DEFAULT_LAYERS, FIRE_SYMBOLS, type UserFeature } from '../src/lib/features'
import { newLayer, type Layer } from '../src/lib/layers'
import {
  emptyLayersToDrop,
  lastTypeFrom,
  lastTypeRecord,
  locationStatus,
  MARK_MAX_ACCURACY_M,
  MARK_MAX_AGE_MS,
  MARK_OFFER_LABEL,
  MARK_REMEMBER_MS,
  MARK_TYPE_KEYS,
  markedPin,
  markHeadline,
  markName,
  markOffer,
  markSubline,
  markTypes,
  placeMark,
  PLAIN_PIN,
  retypedPin,
  type MarkPlacement,
  MARK_SETTLE_MS,
  tapIsMeant,
} from '../src/lib/mark'
import type { GpsFix } from '../src/lib/position'
import type { LocateState } from '../src/map/locate'

const NOW = 1_800_000_000_000
const CROSS = [-123.5, 48.5]
const fix = (over: Partial<GpsFix> = {}): GpsFix => ({
  lng: -123.4, lat: 48.4, accuracy: 5, altitude: 212, altitudeAccuracy: 8, speed: 1, heading: 90, time: NOW - 1000, ...over,
})
const metres = (m: number) => `${Math.round(m)} m`
/** `f` reached the app when it was taken, and the app's clocks read NOW (unless an age is given). */
const place = (
  location: Parameters<typeof placeMark>[0]['location'],
  f: GpsFix | null,
  ageMs: number | null = f ? NOW - f.time : null,
) => placeMark({ crosshair: CROSS, fix: f, ageMs, location })

describe('is location on?', () => {
  const cases: [LocateState, boolean, boolean, string][] = [
    ['off', false, false, 'off'],
    ['waiting', false, false, 'finding'],
    ['following', false, false, 'on'],
    ['showing', false, false, 'on'],
    ['lost', false, false, 'on'],
    ['lost-away', false, false, 'on'],
    ['blocked', false, false, 'blocked'],
    // A tool is using GPS (a track recording) while the Locate button is off.
    ['off', true, false, 'on'],
    ['waiting', true, false, 'on'],
    // A tool's watch was refused and nothing has come in since.
    ['off', false, true, 'blocked'],
    ['off', true, true, 'blocked'],
    // Refused at the Locate button, allowed in the phone's settings since, and
    // a tool's watch is running unrefused: that is on. Refused there too: blocked.
    ['blocked', true, false, 'on'],
    ['blocked', true, true, 'blocked'],
    ['blocked', false, true, 'blocked'],
    // A live Locate wins over that: refused for a track, then allowed from Locate.
    ['following', false, true, 'on'],
    ['following', true, true, 'on'],
    ['showing', false, true, 'on'],
    ['lost', true, true, 'on'],
    ['lost-away', false, true, 'on'],
    // Locate just tapped: its answer is on the way, and says more than the old refusal.
    ['waiting', false, true, 'finding'],
    ['waiting', true, true, 'finding'],
  ]
  for (const [locate, watching, denied, want] of cases)
    it(`Locate ${locate}, ${watching ? 'a tool watching' : 'no tool watching'}${denied ? ', refused' : ''} → ${want}`, () =>
      expect(locationStatus(locate, watching, denied)).toBe(want))
})

describe('where the pin goes', () => {
  it('location on, fresh and accurate: the phone, without its height', () => {
    const p = place('on', fix())
    expect(p).toEqual({ position: [-123.4, 48.4], at: 'gps', reason: 'gps', accuracyM: 5, ageMs: 1000 })
  })

  it('location off: the crosshair, also when a fix from a moment ago is still around', () => {
    expect(place('off', fix())).toMatchObject({ position: CROSS, at: 'crosshair', reason: 'off' })
    expect(place('off', null)).toMatchObject({ position: CROSS, at: 'crosshair', reason: 'off', ageMs: null })
  })

  it('location blocked: the crosshair, whatever fix is left over', () => {
    expect(place('blocked', fix())).toMatchObject({ position: CROSS, at: 'crosshair', reason: 'blocked' })
  })

  it('Locate just tapped, nothing in yet: the crosshair, "still finding"', () => {
    expect(place('finding', null)).toMatchObject({ at: 'crosshair', reason: 'finding' })
    // An old fix from before doesn't count as found.
    expect(place('finding', fix({ time: NOW - 60_000 }))).toMatchObject({ at: 'crosshair', reason: 'finding' })
  })

  it('Locate just tapped and another watch had a good fix a second ago: that fix is used', () => {
    expect(place('finding', fix())).toMatchObject({ at: 'gps' })
  })

  it('on, but no fix this session: the crosshair', () => {
    expect(place('on', null)).toMatchObject({ at: 'crosshair', reason: 'no-fix', accuracyM: null, ageMs: null })
  })

  it(`a fix is fresh up to ${MARK_MAX_AGE_MS / 1000} s and not a moment longer`, () => {
    expect(place('on', fix({ time: NOW - MARK_MAX_AGE_MS }))).toMatchObject({ at: 'gps' })
    const old = place('on', fix({ time: NOW - MARK_MAX_AGE_MS - 1 }))
    expect(old).toMatchObject({ position: CROSS, at: 'crosshair', reason: 'stale', ageMs: MARK_MAX_AGE_MS + 1 })
    expect(old.accuracyM).toBeNull() // how good an old fix was says nothing now
  })

  it("the fix's own time stamp plays no part: only how long ago the app received it", () => {
    // The GPS's clock an hour out either way (a phone days off the network):
    // a fix that came in half a second ago is fresh.
    for (const time of [NOW - 3_600_000, NOW + 3_600_000])
      expect(place('on', fix({ time }), 500)).toEqual({
        position: [-123.4, 48.4], at: 'gps', reason: 'gps', accuracyM: 5, ageMs: 500,
      })
    // And one stamped "now" that came in long ago is old.
    expect(place('on', fix({ time: NOW }), MARK_MAX_AGE_MS + 1)).toMatchObject({
      position: CROSS, at: 'crosshair', reason: 'stale', ageMs: MARK_MAX_AGE_MS + 1,
    })
  })

  it('a fix whose age is not known is not trusted', () => {
    expect(place('on', fix(), null)).toMatchObject({ position: CROSS, at: 'crosshair', reason: 'stale' })
  })

  it(`accurate enough up to ±${MARK_MAX_ACCURACY_M} m and no worse`, () => {
    expect(place('on', fix({ accuracy: MARK_MAX_ACCURACY_M }))).toMatchObject({ at: 'gps', accuracyM: MARK_MAX_ACCURACY_M })
    expect(place('on', fix({ accuracy: MARK_MAX_ACCURACY_M + 0.1 }))).toMatchObject({
      position: CROSS, at: 'crosshair', reason: 'inaccurate', accuracyM: MARK_MAX_ACCURACY_M + 0.1,
    })
    expect(place('on', fix({ accuracy: 1500 }))).toMatchObject({ at: 'crosshair', reason: 'inaccurate' })
  })

  it('accuracy unknown: not trusted', () => {
    expect(place('on', fix({ accuracy: null }))).toMatchObject({ position: CROSS, at: 'crosshair', reason: 'accuracy-unknown' })
  })

  it('the crosshair position is a copy without a height', () => {
    const crosshair = [-123.5, 48.5, 900]
    const p = placeMark({ crosshair, fix: null, ageMs: null, location: 'off' })
    expect(p.position).toEqual([-123.5, 48.5])
    expect(p.position).not.toBe(crosshair)
  })
})

describe('what the sheet says', () => {
  const say = (location: Parameters<typeof placeMark>[0]['location'], f: GpsFix | null) => markHeadline(place(location, f), metres)

  it('each state, in plain words', () => {
    expect(say('on', fix())).toBe('Marked where you are, ±5 m')
    expect(say('off', null)).toBe('Marked at the crosshair: location is off')
    expect(say('blocked', null)).toBe('Marked at the crosshair: location is blocked')
    expect(say('finding', null)).toBe('Marked at the crosshair: still finding where you are')
    expect(say('on', null)).toBe('Marked at the crosshair: no GPS position yet')
    expect(say('on', fix({ time: NOW - 16_000 }))).toBe('Marked at the crosshair: the last GPS position is 16 s old')
    expect(say('on', fix({ accuracy: 80 }))).toBe('Marked at the crosshair: GPS is only good to ±80 m here')
    expect(say('on', fix({ accuracy: null }))).toBe("Marked at the crosshair: the phone can't say how good its GPS position is")
  })

  it('never says "where you are" for a pin at the crosshair, and always says why', () => {
    const fixes = [null, fix(), fix({ time: NOW - 60_000 }), fix({ accuracy: 500 }), fix({ accuracy: null })]
    for (const location of ['off', 'blocked', 'finding', 'on'] as const)
      for (const f of fixes) {
        const p = place(location, f)
        const text = markHeadline(p, metres)
        if (p.at === 'crosshair') expect(text).toMatch(/^Marked at the crosshair: \S/)
        else expect(text).toMatch(/^Marked where you are, ±\d+ m$/)
      }
  })

  it('ages read as seconds, minutes, hours', () => {
    const old = (ms: number) => say('on', fix({ time: NOW - ms }))
    expect(old(89_000)).toContain('is 89 s old')
    expect(old(90_000)).toContain('is 2 min old')
    expect(old(45 * 60_000)).toContain('is 45 min old')
    expect(old(3 * 3_600_000)).toContain('is 3 h old')
  })

  it('distances go through the unit settings', () => {
    expect(markHeadline(place('on', fix({ accuracy: 10 })), (m) => `${Math.round(m * 3.28084)} ft`)).toBe('Marked where you are, ±33 ft')
  })

  it('a pin moved with the sheet’s button says so', () => {
    const gps: MarkPlacement = { ...place('on', fix()), moved: true }
    expect(markHeadline(gps, metres)).toBe('Moved to where you are, ±5 m')
    expect(markHeadline({ ...place('off', null), moved: true }, metres)).toBe('Moved to the crosshair')
  })

  it('the second line', () => {
    expect(markSubline({ name: 'Pin 4' }, PLAIN_PIN, 'new')).toBe('Saved already. What is it?')
    const hotspot = markTypes().find((t) => t.key === 'hotspot')!
    expect(markSubline({ name: 'Hotspot 2' }, hotspot, 'remembered')).toBe('Saved as Hotspot 2, like the last one.')
    expect(markSubline({ name: 'Hotspot 2' }, hotspot, 'chosen')).toBe('Saved as Hotspot 2.')
    expect(markSubline({ name: 'Pin 4' }, PLAIN_PIN, 'chosen')).toBe('Saved as Pin 4.')
  })
})

describe('the sheet’s one extra button', () => {
  const at = (location: Parameters<typeof placeMark>[0]['location'], f: GpsFix | null) => place(location, f)

  it('pin at the crosshair: what would help', () => {
    expect(markOffer(at('off', null), at('off', null), 0)).toBe('turn-on')
    expect(markOffer(at('blocked', null), at('blocked', null), 0)).toBe('how-to')
    // Nothing to offer while waiting for a position, or with a poor one.
    expect(markOffer(at('finding', null), at('finding', null), 0)).toBeNull()
    expect(markOffer(at('on', fix({ accuracy: 80 })), at('on', fix({ accuracy: 80 })), 0)).toBeNull()
    expect(markOffer(at('on', null), at('on', null), 0)).toBeNull()
  })

  it('pin at the crosshair and a good position comes in: move it there', () => {
    expect(markOffer(at('on', fix({ accuracy: 80 })), at('on', fix()), 0)).toBe('move-to-gps')
    expect(markOffer(at('off', null), at('on', fix()), 0)).toBe('move-to-gps')
  })

  it('location was off and is refused when asked: how to turn it on', () => {
    expect(markOffer(at('off', null), at('blocked', null), 0)).toBe('how-to')
  })

  it('pin at the phone: the crosshair is offered only when it is somewhere else', () => {
    const gps = at('on', fix({ accuracy: 5 }))
    expect(markOffer(gps, gps, 0)).toBeNull()
    expect(markOffer(gps, gps, 10)).toBeNull()
    expect(markOffer(gps, gps, 11)).toBe('move-to-crosshair')
    // Inside the fix's own uncertainty the two are the same place.
    const rough = at('on', fix({ accuracy: 25 }))
    expect(markOffer(rough, rough, 20)).toBeNull()
    expect(markOffer(rough, rough, 26)).toBe('move-to-crosshair')
  })

  it('every offer has words', () => {
    for (const offer of ['turn-on', 'how-to', 'move-to-gps', 'move-to-crosshair'] as const) expect(MARK_OFFER_LABEL[offer]).toMatch(/\S/)
  })
})

describe('the types on the sheet', () => {
  it('five symbols from the shared table, then a plain pin', () => {
    const types = markTypes()
    expect(types.map((t) => t.key)).toEqual(['hotspot', 'hazard', 'danger-tree', 'water', 'structure', ''])
    expect(types.map((t) => t.label)).toEqual(['Hotspot', 'Hazard', 'Danger tree', 'Water source', 'Structure', 'Pin'])
    expect(types[types.length - 1]).toEqual({ key: '', label: 'Pin', layer: DEFAULT_LAYERS.pin })
  })

  it('every key is a symbol the app draws, and takes its label and layer from it', () => {
    for (const key of MARK_TYPE_KEYS) {
      expect(FIRE_SYMBOLS[key], key).toBeDefined()
      const type = markTypes().find((t) => t.key === key)!
      expect(type.label).toBe(FIRE_SYMBOLS[key].label)
      expect(type.layer).toBe(FIRE_SYMBOLS[key].layer)
    }
  })

  it('a key the symbol table no longer has is left out, not shown broken', () => {
    const types = markTypes({ hotspot: { label: 'Hot spot', layer: 'Heat' } })
    expect(types).toEqual([{ key: 'hotspot', label: 'Hot spot', layer: 'Heat' }, PLAIN_PIN])
  })
})

describe('names', () => {
  it('counts per type: Hotspot 1, Hotspot 2 beside Pin 12', () => {
    expect(markName('Hotspot', [])).toBe('Hotspot 1')
    expect(markName('Hotspot', ['Pin 12', 'Hotspot 1'])).toBe('Hotspot 2')
    expect(markName('Pin', ['Pin 12', 'Hotspot 1'])).toBe('Pin 13')
  })

  it('one more than the highest, so a name is never used twice after one was deleted', () => {
    expect(markName('Hotspot', ['Hotspot 1', 'Hotspot 3'])).toBe('Hotspot 4')
    expect(markName('Hotspot', ['Hotspot 7'])).toBe('Hotspot 8')
  })

  it('only "<label> <number>" counts', () => {
    expect(markName('Hotspot', ['Hotspot', 'Hotspot 3b', 'Hotspots 9', 'Hotspot  5', 'hotspot 6', 'Hotspot 2 north', 'Hotspot -4'])).toBe('Hotspot 1')
    expect(markName('Danger tree', ['Danger tree 2', 'Danger 9'])).toBe('Danger tree 3')
    // A number too long to be a count (a phone number someone typed) doesn't set the count.
    expect(markName('Pin', ['Pin 2505550142', 'Pin 3'])).toBe('Pin 4')
  })

  it('with a call sign or fire number set, the naming convention builds it', () => {
    const convention = (what: string) => `${what}_DEC25_K61234_C21`
    expect(markName('Hotspot', [], convention)).toBe('Hotspot_DEC25_K61234_C21')
    expect(markName('Hotspot', ['Hotspot_DEC25_K61234_C21'], convention)).toBe('Hotspot_DEC25_K61234_C21_2')
    expect(markName('Hotspot', ['Hotspot_DEC25_K61234_C21', 'Hotspot_DEC25_K61234_C21_2'], convention)).toBe('Hotspot_DEC25_K61234_C21_3')
    // _2 was deleted: its name is free again, and still not shared with any pin there is.
    expect(markName('Hotspot', ['Hotspot_DEC25_K61234_C21', 'Hotspot_DEC25_K61234_C21_3'], convention)).toBe('Hotspot_DEC25_K61234_C21_2')
  })
})

const layer = (id: string, name: string, over: Partial<Layer> = {}): Layer => ({ ...newLayer(name), id, ...over })
const hotspot = () => markTypes().find((t) => t.key === 'hotspot')!
const water = () => markTypes().find((t) => t.key === 'water')!

describe('the pin Mark saves', () => {
  it('a plain pin in Placemarks, in the layer’s colour', () => {
    const placemarks = layer('L1', 'Placemarks', { style: { color: '#123456' } })
    const pin = markedPin({ id: 'a', position: [-123.5, 48.5], type: PLAIN_PIN, layer: placemarks, layerId: 'L1', taken: ['Pin 1'], now: NOW })
    expect(pin).toEqual({
      id: 'a', kind: 'pin', name: 'Pin 2', notes: '', color: '#123456', coordinates: [-123.5, 48.5], layerId: 'L1', createdAt: NOW, updatedAt: NOW,
    })
    expect('symbol' in pin).toBe(false)
  })

  it('a plain pin takes its layer’s own symbol, as a pin from the form does', () => {
    const placemarks = layer('L1', 'Placemarks', { style: { color: '#123456', symbol: 'helispot' } })
    expect(markedPin({ id: 'a', position: CROSS, type: PLAIN_PIN, layer: placemarks, layerId: 'L1', taken: [], now: NOW }).symbol).toBe('helispot')
  })

  it('and with it the picture kept for a layer symbol this version can’t draw', () => {
    const style = { color: '#123456', symbol: 'from-a-newer-version', symbolIcon: 'icon-abc' }
    const placemarks = layer('L1', 'Placemarks', { style })
    const pin = markedPin({ id: 'a', position: CROSS, type: PLAIN_PIN, layer: placemarks, layerId: 'L1', taken: [], now: NOW })
    expect(pin).toMatchObject({ symbol: 'from-a-newer-version', symbolIcon: 'icon-abc' })
    // A type has its own symbol: the layer's picture is not its picture.
    const typed = markedPin({ id: 'b', position: CROSS, type: hotspot(), layer: placemarks, layerId: 'L1', taken: [], now: NOW })
    expect(typed.symbol).toBe('hotspot')
    expect('symbolIcon' in typed).toBe(false)
  })

  it('a remembered type: its symbol and its name from the first moment', () => {
    const pin = markedPin({ id: 'a', position: CROSS, type: hotspot(), layer: layer('L2', 'Hotspots'), layerId: 'L2', taken: ['Hotspot 1'], now: NOW })
    expect(pin).toMatchObject({ name: 'Hotspot 2', symbol: 'hotspot', layerId: 'L2' })
  })
})

describe('choosing what it is', () => {
  const base: UserFeature = {
    id: 'a', kind: 'pin', name: 'Pin 3', notes: 'by the creek', color: '#e11d1d', coordinates: [-123.5, 48.5], layerId: 'L1', createdAt: NOW - 5000, updatedAt: NOW - 5000,
  }
  const layers = () => [layer('L1', 'Placemarks'), layer('L9', 'Division A')]
  const opts = (over: Partial<Parameters<typeof retypedPin>[2]> = {}) => {
    const all = layers()
    const made: string[] = []
    return {
      made,
      o: {
        getLayers: () => all,
        layerFor: (name: string) => {
          const found = all.find((l) => l.name === name)
          if (found) return found.id
          all.push(layer(`new-${name}`, name))
          made.push(name)
          return `new-${name}`
        },
        taken: ['Hotspot 1', 'Pin 1'],
        now: NOW,
        ...over,
      },
    }
  }

  it('sets the symbol, the name and the layer; keeps the place, the notes and when it was made', () => {
    const { o, made } = opts()
    const next = retypedPin(base, hotspot(), o)
    expect(next).toEqual({ ...base, name: 'Hotspot 2', symbol: 'hotspot', layerId: 'new-Hotspots', updatedAt: NOW })
    expect(made).toEqual(['Hotspots'])
    expect(base.name).toBe('Pin 3') // the pin given in isn't changed
  })

  it('files it in the type’s layer, as the pin form does', () => {
    for (const type of markTypes()) {
      const { o } = opts()
      const next = retypedPin(base, type, o)
      const filed = o.getLayers().find((l) => l.id === next.layerId)!
      expect(filed.name, type.label).toBe(type.key ? FIRE_SYMBOLS[type.key].layer : 'Placemarks')
    }
  })

  it('a pin someone moved into a layer of their own stays there', () => {
    const { o, made } = opts()
    const next = retypedPin({ ...base, layerId: 'L9' }, water(), o)
    expect(next).toMatchObject({ layerId: 'L9', symbol: 'water', name: 'Water source 1' })
    expect(made).toEqual([])
  })

  it('back to a plain pin: no symbol, a pin’s name, the Placemarks layer', () => {
    const { o } = opts()
    const typed = retypedPin(base, hotspot(), o)
    const plain = retypedPin(typed, PLAIN_PIN, { ...o, taken: ['Hotspot 1', 'Pin 1'] })
    expect(plain).toMatchObject({ name: 'Pin 2', layerId: 'L1' })
    expect('symbol' in plain).toBe(false)
  })

  it('a plain pin takes the symbol of the layer it lands in, if that layer has one', () => {
    const all = [layer('L1', 'Placemarks', { style: { color: '#111111', symbol: 'staging' } }), layer('L2', 'Hotspots')]
    const next = retypedPin({ ...base, layerId: 'L2', symbol: 'hotspot' }, PLAIN_PIN, {
      getLayers: () => all, layerFor: (name) => all.find((l) => l.name === name)!.id, taken: [], now: NOW,
    })
    expect(next).toMatchObject({ layerId: 'L1', symbol: 'staging' })
  })

  it('lets go of an icon kept from an import, or the pin would stay drawn as that', () => {
    const { o } = opts()
    const next = retypedPin({ ...base, iconHref: 'https://example.test/pin.png' }, hotspot(), o)
    expect('iconHref' in next).toBe(false)
  })

  it('and of the picture kept for a symbol it no longer has; a plain pin takes its layer’s kept picture', () => {
    const { o } = opts()
    const next = retypedPin({ ...base, symbol: 'from-a-newer-version', symbolIcon: 'icon-old' }, hotspot(), o)
    expect(next.symbol).toBe('hotspot')
    expect('symbolIcon' in next).toBe(false)
    const all = [layer('L1', 'Placemarks', { style: { color: '#111111', symbol: 'from-a-newer-version', symbolIcon: 'icon-abc' } }), layer('L2', 'Hotspots')]
    const plain = retypedPin({ ...base, layerId: 'L2', symbol: 'hotspot' }, PLAIN_PIN, {
      getLayers: () => all, layerFor: (name) => all.find((l) => l.name === name)!.id, taken: [], now: NOW,
    })
    expect(plain).toMatchObject({ layerId: 'L1', symbol: 'from-a-newer-version', symbolIcon: 'icon-abc' })
  })

  it('the pin is stored without the fields it has no use for, not with empty ones', () => {
    const { o } = opts()
    const plain = retypedPin(retypedPin(base, hotspot(), o), PLAIN_PIN, o)
    for (const field of ['symbol', 'symbolIcon', 'iconHref']) expect(field in plain, field).toBe(false)
  })

  it('uses the naming convention when one is set', () => {
    const { o } = opts({ convention: (what) => `${what}_DEC25_C21` })
    expect(retypedPin(base, water(), o).name).toBe('Water source_DEC25_C21')
  })
})

describe('layers Mark made and no longer needs', () => {
  const pin = (id: string, layerId: string): UserFeature => ({ id, kind: 'pin', name: id, notes: '', color: '#000', coordinates: CROSS, layerId, createdAt: 0, updatedAt: 0 })
  const all = [layer('L1', 'Placemarks'), layer('L2', 'Hotspots'), layer('L3', 'Hazards'), layer('L4', 'Sub', { parentId: 'L3' })]

  it('an empty layer this mark made goes', () => {
    expect(emptyLayersToDrop(['L1'], all, [pin('a', 'L2')])).toEqual(['L1'])
  })

  it('not while something is in it', () => {
    expect(emptyLayersToDrop(['L1', 'L2'], all, [pin('a', 'L2')])).toEqual(['L1'])
  })

  it('never a layer that was there before, however empty', () => {
    expect(emptyLayersToDrop([], all, [])).toEqual([])
  })

  it('not one that has a layer inside it, and not one already gone', () => {
    expect(emptyLayersToDrop(['L3', 'gone'], all, [])).toEqual([])
  })
})

describe('remembering the last type', () => {
  it('offered again while recent', () => {
    expect(lastTypeFrom(lastTypeRecord('hotspot', NOW), NOW + 60_000)).toBe('hotspot')
    expect(lastTypeFrom(lastTypeRecord('hotspot', NOW), NOW + MARK_REMEMBER_MS)).toBe('hotspot')
  })

  it('forgotten after half an hour: tomorrow’s first pin is a plain one', () => {
    expect(MARK_REMEMBER_MS).toBe(30 * 60_000)
    expect(lastTypeFrom(lastTypeRecord('hotspot', NOW), NOW + MARK_REMEMBER_MS + 1)).toBe('')
  })

  it('choosing Pin ends the row', () => {
    expect(lastTypeFrom(lastTypeRecord('', NOW), NOW + 1000)).toBe('')
  })

  it('nothing stored, rubbish stored, a type that no longer exists, a clock set back: a plain pin', () => {
    expect(lastTypeFrom(null, NOW)).toBe('')
    expect(lastTypeFrom('', NOW)).toBe('')
    expect(lastTypeFrom('not json', NOW)).toBe('')
    expect(lastTypeFrom('"hotspot"', NOW)).toBe('')
    expect(lastTypeFrom('null', NOW)).toBe('')
    expect(lastTypeFrom(JSON.stringify({ key: 7, at: NOW }), NOW)).toBe('')
    expect(lastTypeFrom(JSON.stringify({ key: 'hotspot', at: 'now' }), NOW)).toBe('')
    expect(lastTypeFrom(lastTypeRecord('old-symbol', NOW), NOW)).toBe('')
    expect(lastTypeFrom(lastTypeRecord('hotspot', NOW + 2 * MARK_REMEMBER_MS), NOW)).toBe('')
  })
})

describe('a double tap on Mark', () => {
  it('holds back taps on the sheet for a moment after the mark, and no longer', () => {
    expect(MARK_SETTLE_MS).toBe(400)
    expect(tapIsMeant(10_000, 10_000)).toBe(false)
    expect(tapIsMeant(10_000, 10_150)).toBe(false)
    expect(tapIsMeant(10_000, 10_399)).toBe(false)
    expect(tapIsMeant(10_000, 10_400)).toBe(true)
    expect(tapIsMeant(10_000, 60_000)).toBe(true)
  })

  it('never locks the sheet: nothing marked yet, or a clock that was set back', () => {
    expect(tapIsMeant(0, 10_000)).toBe(true)
    expect(tapIsMeant(10_000, 9_000)).toBe(true)
  })
})
