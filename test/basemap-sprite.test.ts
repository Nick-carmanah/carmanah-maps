/**
 * Every picture the street map's style can ask for is in the sprite that
 * ships with the app (public/basemap/sprites/), so MapLibre never says
 * "Image … could not be loaded". Names the style gives outright, or picks
 * by the zoom, are checked one by one. An icon worked out from the tiles'
 * data asks only for a name the sprite has, or for none.
 *
 * The place classes below are the ones OpenFreeMap's tiles of BC carried
 * with no icon in the sprite (build of 2026-12-27, twelve towns and cities
 * at zooms 6 to 14, read with MapLibre's own expression code). The other
 * values are made up.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createExpression, latest } from '@maplibre/maplibre-gl-style-spec'
import { describe, expect, it } from 'vitest'
import { MAP_STYLE, SPRITE_NAMES } from '../src/map/basemap'

const spriteNames = (file: string) =>
  Object.keys(JSON.parse(readFileSync(join(import.meta.dirname, '../public/basemap/sprites', file), 'utf8')))
const SPRITE = new Set(spriteNames('ofm.json'))

const NO_ICON_IN_BC = [
  'bicycle_parking', 'office', 'swimming_pool', 'gate', 'bollard', 'sports_centre', 'atm', 'motorcycle_parking',
  'recycling', 'brownfield', 'ferry_terminal', 'yoga', 'ice_rink', 'running', 'water_park', 'lift_gate',
  'escape_game', 'toll_booth', 'hackerspace', 'cycling', 'cycle_barrier', 'athletics', 'border_control', 'boxing',
  'basin', 'canoe', 'gymnastics', 'winter_sports', 'disc_golf', 'bowls', 'rowing', 'archery', 'sailing', 'multi',
  'skateboard', 'judo',
]

type Layer = { id: string; layout?: Record<string, unknown>; paint?: Record<string, unknown> }
const LAYERS = MAP_STYLE.layers as Layer[]
const IMAGE_PROPERTIES = [
  ['layout', 'icon-image'],
  ['paint', 'fill-pattern'],
  ['paint', 'line-pattern'],
  ['paint', 'background-pattern'],
  ['paint', 'fill-extrusion-pattern'],
] as const

/** Each image property in the style: where it is, and its value. */
const images = LAYERS.flatMap((layer) =>
  IMAGE_PROPERTIES.flatMap(([where, key]) => {
    const value = layer[where]?.[key]
    return value === undefined ? [] : [{ at: `${layer.id} ${key}`, value }]
  }),
)
const usesZoom = (value: unknown) => JSON.stringify(value).includes('["zoom"]')

describe('the street map’s pictures', () => {
  it('the sprite’s two sizes hold the same names, and the app knows them all', () => {
    expect(spriteNames('ofm@2x.json').sort()).toEqual([...SPRITE].sort())
    expect([...SPRITE_NAMES].sort()).toEqual([...SPRITE].sort())
  })

  it('every name given outright, or picked by the zoom, is in the sprite', () => {
    const named = images.flatMap(({ at, value }) => {
      if (typeof value === 'string') return [{ at, name: value }]
      if (!Array.isArray(value) || !usesZoom(value)) return []
      // A zoom step: its outputs are the names (every other item from the third).
      expect(value[0], `${at}: a step on the zoom`).toBe('step')
      return value.filter((_, i) => i >= 2 && i % 2 === 0).map((name) => ({ at, name }))
    })
    expect(named.length).toBeGreaterThan(5)
    for (const { at, name } of named) {
      expect(typeof name, at).toBe('string')
      if (name !== '') expect(SPRITE.has(name as string), `${at}: "${name}"`).toBe(true)
    }
  })

  it('an icon worked out from the tiles asks for a name the sprite has, or none', () => {
    const fromData = images.filter(({ value }) => Array.isArray(value) && !usesZoom(value))
    // Places by rank, transit, road shields.
    expect(fromData.length).toBeGreaterThanOrEqual(7)
    const spec = latest.layout_symbol['icon-image']
    const features = [
      ...NO_ICON_IN_BC.map((c) => ({ class: c, subclass: c })),
      { class: 'hospital', subclass: 'clinic' },
      { class: 'shop', subclass: 'florist' },
      { class: 'rail', subclass: 'station' },
      { class: 'made-up-class', subclass: 'made-up-subclass' },
      ...[0, 1, 3, 4, 6, 7].flatMap((n) =>
        ['us-highway', 'us-interstate', 'us-state', 'ca-transcanada', 'made-up-network'].map((network) => ({ network, ref_length: n })),
      ),
    ]
    let asked = 0
    for (const { at, value } of fromData) {
      const expression = createExpression(value, spec)
      expect(expression.result, at).toBe('success')
      if (expression.result !== 'success') continue
      for (const properties of features) {
        const image = expression.value.evaluate({ zoom: 16 }, { type: 1, properties } as never) as unknown
        const name = typeof image === 'object' && image ? (image as { name: string }).name : image
        if (name) asked++
        if (name) expect(SPRITE.has(name as string), `${at} for ${JSON.stringify(properties)}: "${name}"`).toBe(true)
      }
    }
    // The guard leaves the icons the sprite has: a hospital is still drawn with its own.
    expect(asked).toBeGreaterThan(10)
    const places = fromData.find(({ at }) => at.startsWith('poi_r1 '))!
    const expression = createExpression(places.value, spec)
    if (expression.result !== 'success') throw new Error('poi_r1 icon')
    const icon = (properties: Record<string, unknown>) =>
      (expression.value.evaluate({ zoom: 16 }, { type: 1, properties } as never) as { name?: string } | string | null)
    const name = (v: ReturnType<typeof icon>) => (typeof v === 'object' && v ? v.name : v)
    expect(name(icon({ class: 'hospital', subclass: 'clinic' }))).toBe('hospital')
    expect(name(icon({ class: 'shop', subclass: 'florist' }))).toBe('florist')
    for (const c of NO_ICON_IN_BC) expect(name(icon({ class: c, subclass: c })) || '', c).toBe('')
  })
})
