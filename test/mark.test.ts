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
  MARK_CUT_MIN_PX,
  MARK_FIRST_TYPES,
  MARK_GAP_KEPT_PX,
  MARK_PEEK_MIN_PX,
  MARK_PEEK_LEAST_PX,
  MARK_SLIVER_PX,
  MARK_STILL_MS,
  MARK_TAP_SLOP_PX,
  MARK_TYPE_KEYS,
  markBodyHeight,
  markedPin,
  markHeadline,
  markName,
  markOffer,
  markPlainCut,
  markScrollThumb,
  markScrollTo,
  markSubline,
  markTypes,
  placeMark,
  PLAIN_PIN,
  retypedPin,
  type MarkPlacement,
  type MarkRow,
  MARK_SETTLE_MS,
  tapChooses,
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

/** Every type on the sheet, in the order of its buttons: its key ('' is the plain pin), its label, its layer. */
const ON_THE_SHEET: [key: string, label: string, layer: string][] = [
  // The six that show before anything is scrolled, where the six have always been.
  ['hotspot', 'Hotspot', 'Hotspots'],
  ['hazard', 'Hazard', 'Hazards'],
  ['danger-tree', 'Danger tree', 'Danger trees'],
  ['pump', 'Pump site', 'Water & pumps'],
  ['structure', 'Structure', 'Values at risk'],
  ['', 'Pin', 'Placemarks'],
  // The rest of what crews asked for by name, in the order they asked.
  ['cell-signal', 'Cell signal', 'Communications & weather'],
  ['staging', 'Staging', 'Operations'],
  ['radio-tower', 'Radio tower', 'Communications & weather'],
  ['camp', 'Camp', 'Operations'],
  ['bridge', 'Bridge', 'Access'],
  ['culvert', 'Culvert', 'Access'],
  ['helispot', 'Helispot', 'Operations'],
  ['command-post', 'Command post', 'Operations'],
  ['medical', 'Medical', 'Safety'],
  ['weather-unit', 'Mobile weather unit', 'Communications & weather'],
  ['rain-gauge', 'Rain gauge', 'Communications & weather'],
  ['safety-zone', 'Safety zone', 'Safety'],
]

describe('the types on the sheet', () => {
  it('eighteen, in the order of the buttons: the six that always showed, then the rest crews asked for', () => {
    const types = markTypes()
    expect(types.map((t) => [t.key, t.label, t.layer])).toEqual(ON_THE_SHEET)
    expect(types).toHaveLength(18)
    expect(MARK_TYPE_KEYS).toEqual(ON_THE_SHEET.map(([key]) => key))
    expect(new Set(MARK_TYPE_KEYS).size).toBe(MARK_TYPE_KEYS.length)
  })

  it('the first six are where they were, with Pump site in Water source’s place and the plain pin sixth', () => {
    expect(MARK_FIRST_TYPES).toBe(6)
    expect(markTypes().slice(0, MARK_FIRST_TYPES).map((t) => t.label)).toEqual(['Hotspot', 'Hazard', 'Danger tree', 'Pump site', 'Structure', 'Pin'])
    expect(markTypes()[5]).toBe(PLAIN_PIN)
    expect(PLAIN_PIN).toEqual({ key: '', label: 'Pin', layer: DEFAULT_LAYERS.pin })
  })

  it('Water source is off the sheet and still a symbol like any other', () => {
    expect(MARK_TYPE_KEYS).not.toContain('water')
    expect(FIRE_SYMBOLS.water).toMatchObject({ label: 'Water source', layer: 'Water & pumps' })
  })

  it('every key is a symbol the app draws, and takes its label and layer from it', () => {
    for (const key of MARK_TYPE_KEYS.filter(Boolean)) {
      expect(FIRE_SYMBOLS[key], key).toBeDefined()
      const type = markTypes().find((t) => t.key === key)!
      expect(type.label).toBe(FIRE_SYMBOLS[key].label)
      expect(type.layer).toBe(FIRE_SYMBOLS[key].layer)
    }
  })

  it('a key the symbol table no longer has is left out, not shown broken', () => {
    const types = markTypes({ hotspot: { label: 'Hot spot', layer: 'Heat' }, bridge: { label: 'Bridge', layer: 'Access' } })
    expect(types).toEqual([{ key: 'hotspot', label: 'Hot spot', layer: 'Heat' }, PLAIN_PIN, { key: 'bridge', label: 'Bridge', layer: 'Access' }])
  })

  it('the plain pin is always one of them: where the list has it, or last when a list leaves it out', () => {
    expect(markTypes(FIRE_SYMBOLS, ['hotspot', 'hazard']).map((t) => t.key)).toEqual(['hotspot', 'hazard', ''])
    expect(markTypes(FIRE_SYMBOLS, ['', 'hotspot']).map((t) => t.key)).toEqual(['', 'hotspot'])
    expect(markTypes({}, MARK_TYPE_KEYS)).toEqual([PLAIN_PIN])
  })
})

// ---- More types than fit: what shows, where the sheet is scrolled to, and what a touch means ----

/** Rows of buttons `height` tall with `gap` between, the first `head` under the top of what scrolls. */
const rowsOf = (count: number, head: number, height: number, gap = 8): MarkRow[] =>
  Array.from({ length: count }, (_, i) => ({ top: head + i * (height + gap), bottom: head + i * (height + gap) + height }))
const endOf = (rows: MarkRow[]) => rows[rows.length - 1].bottom

describe('how much of the types shows', () => {
  // A small phone: a 60 px line about where the pin went, six rows of 58 px buttons.
  const rows = rowsOf(6, 60, 58)
  const whole = (height: number) => rows.filter((r) => r.bottom <= height).length
  /** How much of the first row that is not whole shows. */
  const peek = (height: number) => Math.max(0, height - rows[whole(height)].top)

  it('the first six whole and the top of the row under them: a sheet that does not look complete', () => {
    const height = markBodyHeight({ rows, firstRows: 2, end: endOf(rows), room: 0, cap: 1000 })!
    expect(whole(height)).toBe(2)
    expect(peek(height)).toBe(26) // 45% of the row: its top edge and the tops of its pictures
    expect(peek(height)).toBeGreaterThanOrEqual(MARK_PEEK_MIN_PX)
    expect(rows[2].bottom - height).toBeGreaterThanOrEqual(MARK_CUT_MIN_PX)
  })

  it('never fewer than the first six, however little room the map would like', () => {
    for (const room of [-200, 0, 100, 191]) expect(whole(markBodyHeight({ rows, firstRows: 2, end: endOf(rows), room, cap: 1000 })!)).toBe(2)
  })

  it('a taller phone shows more rows, each time with the top of the next', () => {
    const shown = (room: number) => {
      const height = markBodyHeight({ rows, firstRows: 2, end: endOf(rows), room, cap: 1000 })
      return height == null ? 'all' : `${whole(height)} + ${peek(height)}`
    }
    expect(shown(217)).toBe('2 + 26')
    expect(shown(218)).toBe('2 + 26') // the third row and the top of the fourth need 284
    expect(shown(283)).toBe('2 + 26')
    expect(shown(284)).toBe('3 + 26')
    expect(shown(350)).toBe('4 + 26')
    expect(shown(416)).toBe('5 + 26')
    // The last row has nothing under it to cut: it shows whole, and then nothing is limited.
    expect(shown(endOf(rows) - 1)).toBe('5 + 26')
    expect(shown(endOf(rows))).toBe('all')
  })

  it('every row fits: nothing to limit, and nothing to scroll', () => {
    const two = rowsOf(2, 60, 58)
    expect(markBodyHeight({ rows: two, firstRows: 2, end: endOf(two), room: 0, cap: 1000 })).toBeNull()
    expect(markBodyHeight({ rows: [], firstRows: 2, end: 60, room: 0, cap: 1000 })).toBeNull()
  })

  it('a thin row still shows enough to be seen as one', () => {
    const thin = rowsOf(6, 60, 40)
    const height = markBodyHeight({ rows: thin, firstRows: 2, end: endOf(thin), room: 0, cap: 1000 })!
    expect(height - thin[2].top).toBe(MARK_PEEK_MIN_PX)
  })

  describe('where the six and the top of the next row do not fit (large text, a long line about the pin)', () => {
    // The stylesheet keeps 190 px of map, so the sheet is `cap` tall and no more.
    const height = (cap: number) => markBodyHeight({ rows, firstRows: 2, end: endOf(rows), room: 0, cap })

    it('the six show as whole as the screen lets them: nothing is taken off them to make a point', () => {
      // The cut in the second row, under it, in the gap, and a little into the third.
      for (const cap of [140, 160, 180, 184, 188, 192, 200, 213]) expect(height(cap), `cap ${cap}`).toBeNull()
      // And in the line about the pin, above every type.
      expect(height(40)).toBeNull()
      expect(height(70)).toBeNull()
    })

    it('the six and enough of the third row to see it: as it is', () => {
      expect(height(rows[2].top + MARK_PEEK_MIN_PX)).toBeNull()
      expect(height(rows[2].top + 25)).toBeNull()
      // One more pixel and it is the height it would have had anyway.
      expect(height(rows[2].top + 26)).toBe(rows[2].top + 26)
    })

    it('is never taller than the stylesheet allows', () => {
      for (let cap = 30; cap <= 500; cap += 7) {
        for (const room of [0, 250, 400]) {
          const h = markBodyHeight({ rows, firstRows: 2, end: endOf(rows), room, cap })
          if (h != null) expect(h, `cap ${cap} room ${room}`).toBeLessThanOrEqual(cap)
        }
      }
    })
  })

  describe('beside the map (phone on its side): as tall as the screen', () => {
    // 56 px buttons, 6 px apart, under a 70 px line about the pin. The first two rows hold the six.
    const side = rowsOf(6, 70, 56, 6)
    const height = (cap: number) => markPlainCut(side, 2, cap)

    it('the cut falls through a row as it is: the height the stylesheet gives', () => {
      expect(height(side[2].top + 30)).toBeNull()
      expect(height(side[3].top + MARK_PEEK_MIN_PX)).toBeNull()
      expect(height(side[3].bottom - MARK_CUT_MIN_PX)).toBeNull()
    })

    it('the cut would fall between two rows, or leave a row whole to the eye: its foot is taken off', () => {
      // Exactly under the third row, in the gap, and a little into the fourth: all read as "that is all".
      for (const cap of [side[2].bottom, side[2].bottom + 3, side[3].top, side[3].top + 10, side[3].top + MARK_PEEK_MIN_PX - 1]) {
        const h = height(cap)!
        expect(h, `cap ${cap}`).toBe(side[2].bottom - MARK_CUT_MIN_PX)
        expect(h).toBeLessThanOrEqual(cap)
      }
      // A little less than whole: the same.
      expect(height(side[2].bottom - 4)).toBe(side[2].bottom - MARK_CUT_MIN_PX)
    })

    it('never a row of the six: a small phone on its side keeps all the height it has for them', () => {
      // Under the second row, in the gap, a sliver of the third: the six are whole as it is.
      // Taking the foot off the second row would cost a row of height and cut Pin, the sixth.
      for (const cap of [side[1].bottom, side[1].bottom + 3, side[2].top, side[2].top + 10, side[2].top + MARK_PEEK_MIN_PX - 1]) expect(height(cap), `cap ${cap}`).toBeNull()
      // Less than the six: as much of them as there is.
      expect(height(side[1].bottom - 4)).toBeNull()
      expect(height(side[0].bottom + 2)).toBeNull()
    })

    it('no rows promised (a list with nothing to keep whole): any row gives its foot', () => {
      expect(markPlainCut(side, 0, side[1].bottom + 3)).toBe(side[1].bottom - MARK_CUT_MIN_PX)
      expect(markPlainCut(side, 0, side[0].bottom + 2)).toBe(side[0].bottom - MARK_CUT_MIN_PX)
    })

    it('the cut is above the types, in the line about the pin: nothing to line up with', () => {
      expect(height(40)).toBeNull()
      expect(height(side[0].top + 10)).toBeNull()
    })

    it('the last row has nothing under it: it is never cut', () => {
      expect(height(endOf(side))).toBeNull()
      expect(height(endOf(side) - 3)).toBeNull()
    })
  })
})

describe('the sheet opens with the pin’s type in view', () => {
  const rows = rowsOf(6, 60, 58)
  const end = endOf(rows)
  const viewport = 210 // two rows and the top of the third
  const to = (row: number, view = viewport) => markScrollTo({ rows, row, viewport: view, end })

  it('a type among the first six: nothing is scrolled, the line about the pin stays', () => {
    expect(to(0)).toBe(0)
    expect(to(1)).toBe(0)
  })

  it('a type further down (the last one chosen, used again): its row whole, and the top of the row under it', () => {
    for (const row of [2, 3, 4]) {
      const top = to(row)
      expect(rows[row].top, `row ${row}`).toBeGreaterThanOrEqual(top)
      expect(rows[row].bottom).toBeLessThanOrEqual(top + viewport)
      // The row under it is cut, not hidden and not whole.
      expect(top + viewport - rows[row + 1].top).toBe(26)
    }
  })

  it('no further than that: as much as can be of what is above stays', () => {
    // Row 3 (the fourth): rows 2 and 3 whole above the cut, not row 3 alone at the top.
    expect(to(3)).toBe(rows[4].top + 26 - viewport)
    expect(to(3)).toBeLessThan(rows[3].top - 58)
  })

  it('the last row: the end of the list, and no further', () => {
    expect(to(5)).toBe(end - viewport)
  })

  it('the first six under the fold (large text on a small phone): the same, the top of the line about the pin gives way', () => {
    // 150 px: the line about the pin and one row and a bit.
    expect(to(1, 150)).toBe(rows[2].top + 26 - 150)
    expect(to(0, 150)).toBe(0)
  })

  it('a sheet too short for the row and the one under it shows the row from its top', () => {
    expect(to(3, 70)).toBe(rows[3].top)
  })

  describe('the line about where the pin went stays at the top, over what is scrolled', () => {
    const under = (row: number, head: number, view = viewport) => markScrollTo({ rows, row, viewport: view, end, head })

    it('room for it, the row and the top of the next: the row whole under the line, the next one cut', () => {
      for (const row of [2, 3, 4]) {
        const at = under(row, 26)
        // The row's top is clear of the line and its foot above the fold; the row under it shows, cut.
        expect(rows[row].top - at, `row ${row}`).toBeGreaterThanOrEqual(26)
        expect(rows[row].bottom - at).toBeLessThanOrEqual(viewport)
        expect(at + viewport - rows[row + 1].top).toBeGreaterThanOrEqual(26)
        expect(rows[row + 1].bottom - at).toBeGreaterThan(viewport)
      }
    })

    it('a row left with only its foot under the line is a sliver: on to the gap over the next row', () => {
      // With no line, 44 px of the first row would show at the top, its label whole: left as it is.
      expect(to(2)).toBe(rows[3].top + 26 - viewport)
      expect(rows[0].bottom - to(2)).toBe(44)
      // Under a 26 px line 18 px of it would show, the label cut through. The row goes; the gap over the next stays.
      expect(under(2, 26)).toBe(rows[1].top - 26 - MARK_GAP_KEPT_PX)
      expect(rows[2].bottom - under(2, 26)).toBeLessThanOrEqual(viewport)
      // A thinner line leaves the label whole: nothing to tidy.
      expect(rows[0].bottom - (to(2) + 10)).toBeGreaterThanOrEqual(MARK_SLIVER_PX)
      expect(under(2, 10)).toBe(to(2))
      // At the end of the list there is no further to go: the last row, and what is over it as it falls.
      expect(rows[3].bottom - (to(5) + 60)).toBeLessThan(MARK_SLIVER_PX)
      expect(under(5, 60)).toBe(end - viewport)
    })

    it('a long line on a short sheet: the row starts right under it, whole if it can be', () => {
      // 120 px of sheet, 52 px of line: 68 left, the row is 58.
      const top = under(3, 52, 120)
      expect(rows[3].top - top).toBe(52)
      expect(rows[3].bottom - top).toBeLessThanOrEqual(120)
    })

    it('nothing to scroll for a row that shows as the sheet opens', () => {
      expect(under(0, 52)).toBe(0)
      expect(under(1, 52)).toBe(0)
    })

    it('one of the first six under the fold: the six whole from the first, where they fit under that line', () => {
      // Large text, a three-line line about the pin (79 px), 73 px buttons.
      const big = rowsOf(6, 190, 73, 6)
      const at = (view: number, row = 1) => markScrollTo({ rows: big, row, viewport: view, end: endOf(big), head: 79, first: 2 })
      const shows = (view: number) => at(view) + view - big[2].top // of the row under the six
      // The second row and the top of the third would put the first row part under the line…
      expect(big[2].top + 33 - 268 + 79).toBeGreaterThan(big[0].top)
      // …so it stops where the first row is whole, 8 px under the line; the second is whole too,
      expect(big[0].top - (at(268) + 79)).toBe(MARK_GAP_KEPT_PX)
      expect(big[1].bottom - at(268)).toBeLessThanOrEqual(268)
      // and what is left of the sheet still shows enough of the third to be seen as a row.
      expect(shows(268)).toBeGreaterThanOrEqual(MARK_PEEK_MIN_PX)
      // A little less sheet, and that gap would leave too little of the third: the gap goes to it.
      expect(big[0].top - (at(266) + 79)).toBe(0)
      expect(shows(266)).toBe(shows(268) - 2 + MARK_GAP_KEPT_PX)
      // Less: the first row right under the line, the six whole, and what there is of the third.
      expect(big[0].top - (at(240) + 79)).toBe(0)
      expect(big[1].bottom - at(240)).toBeLessThanOrEqual(240)
      expect(shows(240)).toBeGreaterThan(0)
      expect(shows(240)).toBeLessThan(MARK_PEEK_MIN_PX)
      // The six and no more: still the six whole (the bar beside them says there are more).
      expect(big[0].top - (at(232) + 79)).toBe(0)
      expect(big[1].bottom - at(232)).toBeLessThanOrEqual(232)
      expect(shows(232)).toBeLessThanOrEqual(0)
      // Less still (a small phone on its side): the two rows and the line do not fit. The chosen
      // row is whole, with the top of the one under it; the row above is part under the line.
      const tight = at(200)
      expect(big[1].bottom - tight).toBeLessThanOrEqual(200)
      expect(big[1].top - tight).toBeGreaterThanOrEqual(79)
      expect(big[0].bottom - tight).toBeGreaterThan(79)
      expect(big[0].top - tight).toBeLessThan(79)
      // Room for the six and the top of the third without any of that: as before.
      expect(at(330)).toBe(big[2].top + 33 - 330)
      expect(big[0].top - (at(330) + 79)).toBeGreaterThan(MARK_GAP_KEPT_PX)
    })

    it('one of the six, where they do not fit under the line: the row above keeps what shows of it, however little', () => {
      // The first row holds the types used most. A sliver of it says they are there; none would hide them.
      const big = rowsOf(6, 190, 73, 6)
      const to = markScrollTo({ rows: big, row: 1, viewport: 205, end: endOf(big), head: 79, first: 2 })
      // Its own row whole and the top of the row under it, and 8 px of the first row left under the line.
      expect(to).toBe(big[2].top + 33 - 205)
      expect(big[0].bottom - (to + 79)).toBe(8)
      // A type from further down the same list: the sliver of the row above it goes, and nothing of that row
      // is left in the gap (6 px between these rows, less than the 8 kept over a first row).
      const further = markScrollTo({ rows: big, row: 2, viewport: 205, end: endOf(big), head: 79, first: 2 })
      expect(further + 79).toBe(big[1].bottom)
      expect(big[2].top - (further + 79)).toBe(6)
    })

    describe('words and a button between that line and the types', () => {
      // Beside the map, a long line about where the pin went: a 46 px line that stays; under it a line of
      // words (46 to 66) and, 4 px lower, a button (70 to 114); then rows of 58 with 6 between, from 116.
      const side = rowsOf(6, 116, 58, 6)
      const stops = [46, 66]
      const at = (viewport: number, more: { row?: number; first?: number; stops?: number[] | null } = {}) =>
        markScrollTo({ rows: side, row: more.row ?? 1, viewport, end: endOf(side), head: 46, first: more.first ?? 2, stops: more.stops === null ? undefined : (more.stops ?? stops) })
      const peek = (viewport: number) => at(viewport) + viewport - side[2].top

      it('the six and a row seen cut off under them: nothing moves', () => {
        expect(at(254)).toBe(0) // 10 px of the third row
        expect(at(270)).toBe(0)
      })

      it('the six fit, but the sheet would look complete: the words go, the button stays whole', () => {
        // 6 px of the third row, or the cut in the gap under the six.
        for (const viewport of [250, 244, 240]) {
          expect(at(viewport)).toBe(66 - 46)
          expect(peek(viewport)).toBeGreaterThanOrEqual(MARK_PEEK_LEAST_PX)
        }
        // Whichever of the six the pin has.
        expect(at(250, { row: 0 })).toBe(66 - 46)
      })

      it('the six do not quite fit under all of it: the line that stays cuts through neither words nor button', () => {
        // 2 px short. To the start of the button, not 34 px down through the middle of it.
        expect(at(236)).toBe(66 - 46)
        expect(peek(236)).toBe(12)
        expect(at(236, { stops: null })).toBe(34) // (told of no lines: just as far as it takes)
        // Too short for the button as well: all of it goes, and the gap over the first row is kept.
        expect(at(226)).toBe(side[0].top - 46 - 8)
        expect(peek(226)).toBe(44)
      })

      it('only for the first types: a type from further down in view stays as it is', () => {
        expect(at(250, { first: 0 })).toBe(0)
        expect(at(310, { row: 2 })).toBe(0)
      })
    })

    it('a type from further down: its row and the top of the next, with the row above cut as a scrolled list is', () => {
      const big = rowsOf(6, 190, 73, 6)
      const to = markScrollTo({ rows: big, row: 3, viewport: 266, end: endOf(big), head: 79, first: 2 })
      expect(to).toBe(big[4].top + 33 - 266)
      expect(big[3].top - to).toBeGreaterThanOrEqual(79)
    })

    it('no sliver of what is between that line and the types: a little further, to the gap over the first row', () => {
      // Large text on a small phone: a 52 px line, then 100 px of words and a button, then the rows.
      const tall = rowsOf(6, 162, 60, 6)
      const at = (view: number) => markScrollTo({ rows: tall, row: 1, viewport: view, end: endOf(tall), head: 52 })
      const shows = (view: number) => tall[0].top - (at(view) + 52)
      // 240 px: the second row and the top of the third need 321, so 81 is scrolled; 29 px still shows: left.
      expect(at(240)).toBe(81)
      expect(shows(240)).toBe(29)
      // 230 px: 19 px would show, the foot of the button. On to the 8 px gap.
      expect(shows(230)).toBe(MARK_GAP_KEPT_PX)
      expect(at(230)).toBe(91 + 11)
      // The second row is still whole, and the third still cut.
      expect(tall[1].bottom - at(230)).toBeLessThanOrEqual(230)
      expect(tall[2].bottom - at(230)).toBeGreaterThan(230 + MARK_CUT_MIN_PX)
      // Just the gap, or less: nothing to tidy.
      expect(shows(212)).toBeLessThanOrEqual(MARK_GAP_KEPT_PX)
      expect(at(212)).toBe(tall[2].top + 27 - 212)
    })
  })

  it('no such row: nothing is scrolled', () => {
    expect(to(-1)).toBe(0)
    expect(to(9)).toBe(0)
  })
})

describe('a drag to scroll the types never chooses one', () => {
  const down = { x: 100, y: 400, scrollTop: 0, moving: false }

  it('a tap: down and up in the same place', () => {
    expect(tapChooses(down, { x: 100, y: 400, scrollTop: 0 })).toBe(true)
    expect(tapChooses(down, { x: 104, y: 394, scrollTop: 0 })).toBe(true)
  })

  it('a finger that wandered is not a tap', () => {
    expect(MARK_TAP_SLOP_PX).toBe(10)
    expect(tapChooses(down, { x: 100, y: 410, scrollTop: 0 })).toBe(true)
    expect(tapChooses(down, { x: 100, y: 411, scrollTop: 0 })).toBe(false)
    expect(tapChooses(down, { x: 108, y: 408, scrollTop: 0 })).toBe(false)
    expect(tapChooses(down, { x: 100, y: 340, scrollTop: 0 })).toBe(false)
  })

  it('the types moved under the finger: not a tap, wherever the finger ended', () => {
    expect(tapChooses(down, { x: 100, y: 400, scrollTop: 40 })).toBe(false)
    expect(tapChooses({ ...down, scrollTop: 120 }, { x: 100, y: 400, scrollTop: 80 })).toBe(false)
    // Half a pixel of rounding is not a scroll.
    expect(tapChooses({ ...down, scrollTop: 120 }, { x: 100, y: 400, scrollTop: 120.5 })).toBe(true)
  })

  it('a touch that stops a list still moving from a flick chooses nothing', () => {
    expect(MARK_STILL_MS).toBeGreaterThanOrEqual(100)
    expect(tapChooses({ ...down, moving: true }, { x: 100, y: 400, scrollTop: 0 })).toBe(false)
  })

  it('no finger went down (a keyboard, a switch): the press is meant', () => {
    expect(tapChooses(null, { x: 0, y: 0, scrollTop: 0 })).toBe(true)
  })
})

describe('the scroll bar beside the types', () => {
  it('nothing to scroll: no bar', () => {
    expect(markScrollThumb({ viewport: 200, content: 200, scrollTop: 0 })).toBeNull()
    expect(markScrollThumb({ viewport: 200, content: 200.6, scrollTop: 0 })).toBeNull()
    expect(markScrollThumb({ viewport: 0, content: 400, scrollTop: 0 })).toBeNull()
  })

  it('its thumb is as much of the track as shows of the types, and at the top before anything is scrolled', () => {
    expect(markScrollThumb({ viewport: 200, content: 400, scrollTop: 0 })).toEqual({ top: 0, height: 100 })
    expect(markScrollThumb({ viewport: 200, content: 400, scrollTop: 100 })).toEqual({ top: 50, height: 100 })
    expect(markScrollThumb({ viewport: 200, content: 400, scrollTop: 200 })).toEqual({ top: 100, height: 100 })
  })

  it('never off its track (the bounce at the ends on an iPhone), and never too small to see', () => {
    expect(markScrollThumb({ viewport: 200, content: 400, scrollTop: -30 })).toEqual({ top: 0, height: 100 })
    expect(markScrollThumb({ viewport: 200, content: 400, scrollTop: 260 })).toEqual({ top: 100, height: 100 })
    expect(markScrollThumb({ viewport: 100, content: 2000, scrollTop: 1900 })).toEqual({ top: 76, height: 24 })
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
const pump = () => markTypes().find((t) => t.key === 'pump')!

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

  // Each of the eighteen, by the name of its layer and the name of its first pin, written out.
  for (const [key, label, layerName] of ON_THE_SHEET) {
    it(`${label}: "${label} 1", in ${layerName}`, () => {
      const type = markTypes().find((t) => t.key === key)!
      // Chosen on the sheet for a pin that was saved plain…
      const { o, made } = opts({ taken: ['Pin 3'] })
      const next = retypedPin(base, type, o)
      expect(next.name).toBe(key ? `${label} 1` : 'Pin 4')
      expect(next.symbol).toBe(key || undefined)
      expect(o.getLayers().find((l) => l.id === next.layerId)!.name).toBe(layerName)
      expect(made).toEqual(key ? [layerName] : [])
      // …and saved as that type from the start, when it is the last one chosen.
      const pin = markedPin({ id: 'b', position: CROSS, type, layer: layer('Lx', layerName), layerId: 'Lx', taken: [`${label} 1`, 'Pin 9'], now: NOW })
      expect(pin.name).toBe(key ? `${label} 2` : 'Pin 10')
      expect(pin.symbol).toBe(key || undefined)
      // The words on the sheet name it.
      expect(markSubline(pin, type, 'chosen')).toContain(pin.name)
    })
  }

  it('a pin someone moved into a layer of their own stays there', () => {
    const { o, made } = opts()
    const next = retypedPin({ ...base, layerId: 'L9' }, pump(), o)
    expect(next).toMatchObject({ layerId: 'L9', symbol: 'pump', name: 'Pump site 1' })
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
    expect(retypedPin(base, pump(), o).name).toBe('Pump site_DEC25_C21')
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

  it('any of the eighteen is remembered, also one from under the fold', () => {
    for (const key of MARK_TYPE_KEYS) expect(lastTypeFrom(lastTypeRecord(key, NOW), NOW + 1000), key).toBe(key)
  })

  it('Water source, remembered by a phone from before it left the sheet: a plain pin, and no error', () => {
    // What that version stored, word for word.
    const stored = JSON.stringify({ key: 'water', at: NOW })
    expect(lastTypeRecord('water', NOW)).toBe(stored)
    expect(lastTypeFrom(stored, NOW + 1000)).toBe('')
    // The pin the next Mark starts from is then the plain one.
    expect(markTypes().find((t) => t.key === lastTypeFrom(stored, NOW + 1000))).toBe(PLAIN_PIN)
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
