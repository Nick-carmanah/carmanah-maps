/**
 * A made-up division's field data, for the "send by QR" tests: placemarks
 * with notes and attributes, a hand line, a spot-fire area and, if asked, a
 * recorded track. Every name, note and coordinate is invented; the area is
 * nowhere in particular.
 */
import type { ExportInput } from '../../src/lib/export'
import type { UserFeature } from '../../src/lib/features'
import { newLayer } from '../../src/lib/layers'
import { rng } from '../helpers/qr'

const T0 = Date.parse('2026-08-01T09:00:00Z')
const KINDS = ['Pump site', 'Hose lay end', 'Danger tree', 'Water source', 'Hot spot', 'Safety zone']
const NOTES = [
  '',
  'Checked at 0900, holding.',
  'Needs a second look tomorrow.',
  '',
  'Flagged with pink tape on the north side.',
  'Access from the spur road only.',
]

/**
 * `pins` placemarks plus one line and one area; `trackPoints` > 0 adds a
 * recorded track of that many points. As KML: about 5 KB at (2, 0) and
 * about 30 KB at (30, 110).
 */
export function fieldModel(pins: number, trackPoints = 0, seed = 1): ExportInput {
  const next = rng(seed)
  const lng = () => -122.5 + next() * 0.05
  const lat = () => 54.2 + next() * 0.03
  const division = newLayer('Division A', {
    order: 0,
    style: { color: '#e11d1d', width: 4 },
    schema: [
      { name: 'Status', type: 'string', picklist: ['OK', 'Check', 'Done'] },
      { name: 'Hose m', type: 'integer' },
    ],
  })
  const hazards = newLayer('Hazards', { parentId: division.id, order: 0, style: { color: '#facc15', symbol: 'hazard' } })
  const tracks = newLayer('Tracks', { order: 1, style: { color: '#38bdf8' } })

  let n = 0
  const feature = (
    p: Partial<UserFeature> & Pick<UserFeature, 'kind' | 'coordinates' | 'layerId' | 'name'>,
  ): UserFeature => {
    const at = T0 + n++ * 60_000
    return { id: `feature-${n}`, notes: '', color: '#e11d1d', createdAt: at, updatedAt: at, ...p }
  }

  const features: UserFeature[] = []
  for (let i = 0; i < pins; i++) {
    const kind = KINDS[i % KINDS.length]
    const hazard = kind === 'Danger tree'
    features.push(
      feature({
        kind: 'pin',
        name: `${kind} ${Math.floor(i / KINDS.length) + 1}`,
        layerId: hazard ? hazards.id : division.id,
        color: hazard ? '#facc15' : '#e11d1d',
        symbol: hazard ? 'hazard' : undefined,
        coordinates: [lng(), lat()],
        notes: NOTES[i % NOTES.length],
        attributes: hazard
          ? undefined
          : [
              { k: 'Status', v: ['OK', 'Check', 'Done'][i % 3] },
              { k: 'Hose m', v: String(30 * (1 + (i % 7))) },
            ],
      }),
    )
  }
  const path = (points: number, step: number) => {
    let x = lng()
    let y = lat()
    return Array.from({ length: points }, () => [(x += (next() - 0.3) * step), (y += (next() - 0.3) * step)])
  }
  features.push(
    feature({ kind: 'line', name: 'Hand line 1', layerId: division.id, color: '#111111', width: 5, coordinates: path(12, 0.0008) }),
    feature({
      kind: 'area',
      name: 'Spot fire 1',
      layerId: division.id,
      color: '#f97316',
      fill: '#f97316',
      fillOpacity: 0.3,
      coordinates: Array.from({ length: 8 }, (_, i) => [
        -122.47 + 0.002 * Math.cos((i * Math.PI) / 4) + next() * 0.0003,
        54.21 + 0.0012 * Math.sin((i * Math.PI) / 4) + next() * 0.0002,
      ]),
    }),
  )
  if (trackPoints > 0) {
    const coordinates = path(trackPoints, 0.0002).map(([x, y], i) => [x, y, 900 + Math.round(next() * 40) + i])
    features.push(
      feature({
        kind: 'line',
        name: 'Track 01 Aug 0900',
        layerId: tracks.id,
        color: '#38bdf8',
        coordinates,
        times: coordinates.map((_, i) => T0 + i * 5000),
      }),
    )
  }
  return { layers: [division, hazards, tracks], features }
}
