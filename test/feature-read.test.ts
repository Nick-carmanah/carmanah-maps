import { describe, expect, it } from 'vitest'
import { recordedElevation, type UserFeature } from '../src/lib/features'
import { newLayer, readAttributes, type Layer } from '../src/lib/layers'

/** What the pin sheet's read view shows of a feature. All values invented. */

const pin = (patch: Partial<UserFeature> = {}): UserFeature => ({
  id: 'f1',
  kind: 'pin',
  name: 'Test Clinic A',
  notes: '',
  color: '#e11d1d',
  coordinates: [-125.2001, 51.3502],
  layerId: 'l1',
  createdAt: 0,
  updatedAt: 0,
  ...patch,
})

const layer = (patch: Partial<Layer> = {}): Layer => ({
  ...newLayer('Test clinics'),
  id: 'l1',
  schema: [
    { name: 'Type', type: 'string' },
    { name: 'Phone', type: 'string' },
    { name: 'Beds', type: 'integer' },
    { name: 'Helipad', type: 'boolean' },
  ],
  ...patch,
})

describe('readAttributes', () => {
  it('lists the fields that have a value, in the layer’s order, then the pin’s own', () => {
    const f = pin({
      attributes: [
        { k: 'Gate code', v: 'none' },
        { k: 'Beds', v: '12' },
        { k: 'Type', v: 'Clinic' },
        { k: 'Phone', v: '250-555-0142' },
      ],
    })
    expect(readAttributes(layer(), f)).toEqual([
      { name: 'Type', value: 'Clinic' },
      { name: 'Phone', value: '250-555-0142' },
      { name: 'Beds', value: '12' },
      { name: 'Gate code', value: 'none' },
    ])
  })

  it('leaves out empty values, in the layer’s fields and the pin’s own', () => {
    const f = pin({
      attributes: [
        { k: 'Type', v: '' },
        { k: 'Phone', v: '   ' },
        { k: 'Beds', v: '0' },
        { k: 'Spare', v: '' },
        { k: '', v: '' },
      ],
    })
    expect(readAttributes(layer(), f)).toEqual([{ name: 'Beds', value: '0' }])
    expect(readAttributes(layer(), pin())).toEqual([])
  })

  it('reads a yes/no field as Yes or No, and keeps anything else as written', () => {
    const helipad = (v: string) => readAttributes(layer(), pin({ attributes: [{ k: 'Helipad', v }] }))
    expect(helipad('true')).toEqual([{ name: 'Helipad', value: 'Yes' }])
    expect(helipad('false')).toEqual([{ name: 'Helipad', value: 'No' }])
    expect(helipad('rooftop only')).toEqual([{ name: 'Helipad', value: 'rooftop only' }])
  })

  it('shows Avenza’s photo fields only on a pin that has them filled in', () => {
    const imported = layer({
      schema: [
        { name: 'Photo Name', type: 'string' },
        { name: 'Photo Date', type: 'string' },
        { name: 'Type', type: 'string' },
      ],
      source: { kind: 'import', fileName: 'Test clinics .kml', importedAt: 0 },
    })
    const withPhoto = pin({
      attributes: [
        { k: 'Photo Name', v: 'Test Clinic A.jpg' },
        { k: 'Photo Date', v: '' },
        { k: 'Type', v: 'Clinic' },
      ],
    })
    expect(readAttributes(imported, withPhoto)).toEqual([
      { name: 'Photo Name', value: 'Test Clinic A.jpg' },
      { name: 'Type', value: 'Clinic' },
    ])
    expect(readAttributes(imported, pin({ attributes: [{ k: 'Type', v: 'Clinic' }] }))).toEqual([
      { name: 'Type', value: 'Clinic' },
    ])
  })

  it('leaves out what Avenza’s place search adds, except the address', () => {
    const searched = pin({
      attributes: [
        { k: 'Type', v: 'bus_stop' },
        { k: 'Address', v: '100 Example Road, Testville' },
        { k: 'PlaceId', v: 'TEST-PLACE-0001' },
        { k: 'Beds', v: '12' },
      ],
    })
    const shown = [
      { name: 'Beds', value: '12' },
      { name: 'Address', value: '100 Example Road, Testville' },
    ]
    expect(readAttributes(layer(), searched)).toEqual(shown)
    // The same for a pin with no layer (a built-in pin), in the pin's own order.
    expect(readAttributes(undefined, searched)).toEqual([shown[1], shown[0]])
    // And when the layer's schema lists the three fields, as an Avenza export does.
    const avenza = layer({
      source: { kind: 'import', fileName: 'Test clinics .kml', importedAt: 0 },
      schema: [
        { name: 'Type', type: 'string' },
        { name: 'Address', type: 'string' },
        { name: 'PlaceId', type: 'string' },
      ],
    })
    expect(readAttributes(avenza, searched)).toEqual([shown[1], shown[0]])
    // Nothing is taken off the pin: the form and an export still have all four.
    expect(searched.attributes).toHaveLength(4)
  })

  it('keeps a Type that did not come from a place search', () => {
    // Typed in by a person, or a GPX waypoint's <type>: no PlaceId beside it.
    expect(readAttributes(undefined, pin({ attributes: [{ k: 'Type', v: 'First aid post' }] }))).toEqual([
      { name: 'Type', value: 'First aid post' },
    ])
    expect(
      readAttributes(undefined, pin({ attributes: [{ k: 'Type', v: 'Helispot' }, { k: 'PlaceId', v: ' ' }] })),
    ).toEqual([{ name: 'Type', value: 'Helispot' }])
  })

  it('works for a feature whose layer is not known', () => {
    const f = pin({ attributes: [{ k: 'Phone', v: '250-555-0142' }, { k: 'Fax', v: '' }] })
    expect(readAttributes(undefined, f)).toEqual([{ name: 'Phone', value: '250-555-0142' }])
  })
})

describe('recordedElevation', () => {
  it('is the pin’s third coordinate', () => {
    expect(recordedElevation(pin({ coordinates: [-125.2533, 51.3218, 348] }))).toBe(348)
    expect(recordedElevation(pin({ coordinates: [-125.2533, 51.3218, 12.5] }))).toBe(12.5)
    expect(recordedElevation(pin({ coordinates: [-125.2533, 51.3218, -3] }))).toBe(-3)
  })

  it('is null for a pin with none', () => {
    expect(recordedElevation(pin())).toBeNull()
    expect(recordedElevation(pin({ coordinates: [-125.2533, 51.3218, NaN] }))).toBeNull()
  })

  it('keeps a 0 the pin was given', () => {
    // An import has already dropped the 0 that stands for "no elevation".
    expect(recordedElevation(pin({ coordinates: [-125.2533, 51.3218, 0] }))).toBe(0)
  })

  it('is null for lines and areas', () => {
    const line = pin({ kind: 'line', coordinates: [[-125.2, 51.3, 400], [-125.3, 51.4, 420]] })
    expect(recordedElevation(line)).toBeNull()
    expect(recordedElevation({ ...line, kind: 'area' })).toBeNull()
  })
})
