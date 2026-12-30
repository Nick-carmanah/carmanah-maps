// @vitest-environment jsdom
/**
 * The export sheet itself (src/components/ExportSheet.tsx), rendered: with an
 * empty layer ticked beside a full one, the file is named after the layer
 * that goes, Send by QR picks the small KML even though the empty layer's
 * symbol is a picture from an imported file, and the empty row says it stays
 * on this phone. All names and places are made up.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ExportSheet from '../src/components/ExportSheet'
import type { ExportOptions } from '../src/lib/export'
import type { UserFeature } from '../src/lib/features'
import { newLayer, type Layer } from '../src/lib/layers'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const T0 = Date.parse('2026-12-29T18:00:00Z')

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** An empty "Placemarks" layer whose default symbol is an imported picture, and a fire edge with a line in it. */
function data() {
  const placemarks = newLayer('Placemarks', { order: 0, style: { color: '#e11d1d', symbol: 'icon-0a1b2c' } })
  const fireEdge = newLayer('Fire edge', { order: 1 })
  const line: UserFeature = {
    id: 'edge-1',
    kind: 'line',
    name: 'Fire edge north',
    notes: '',
    color: '#e11d1d',
    coordinates: [
      [-121.31, 51.21],
      [-121.3, 51.215],
    ],
    layerId: fireEdge.id,
    createdAt: T0,
    updatedAt: T0,
  }
  return { placemarks, fireEdge, layers: [placemarks, fireEdge], features: [line] }
}

function open(layers: Layer[], features: UserFeature[], ticked: string[]) {
  const onExport = vi.fn<(opts: ExportOptions) => void>()
  const onSendByQr = vi.fn<(opts: ExportOptions) => void>()
  act(() =>
    root.render(
      createElement(ExportSheet, {
        layers,
        features,
        initialLayerIds: ticked,
        busy: false,
        onExport,
        onSendByQr,
        onClose: () => {},
      }),
    ),
  )
  return { onExport, onSendByQr }
}

const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!
const row = (name: string) => [...host.querySelectorAll('label.export-layer')].find((l) => l.textContent?.startsWith(name))!
const click = (el: HTMLElement) => act(() => el.click())

describe('the export sheet with an empty layer ticked beside a full one', () => {
  it('Send by QR: named after the layer that goes, and the small KML', () => {
    const { layers, features, placemarks, fireEdge } = data()
    const { onSendByQr } = open(layers, features, [placemarks.id, fireEdge.id])
    click(button('Send by QR'))
    expect(onSendByQr).toHaveBeenCalledTimes(1)
    const opts = onSendByQr.mock.calls[0][0]
    expect(opts.docName).toBe('Fire edge')
    expect(opts.format).toBe('kml')
  })

  it('Share: named after the layer that goes', () => {
    const { layers, features, placemarks, fireEdge } = data()
    const { onExport } = open(layers, features, [placemarks.id, fireEdge.id])
    click(button('as KMZ'))
    expect(onExport).toHaveBeenCalledTimes(1)
    expect(onExport.mock.calls[0][0]).toMatchObject({ format: 'kmz', docName: 'Fire edge' })
  })

  it('the empty row says it isn’t sent; the full one doesn’t', () => {
    const { layers, features, placemarks, fireEdge } = data()
    open(layers, features, [placemarks.id, fireEdge.id])
    expect(row('Placemarks').textContent).toContain('empty, not sent')
    expect(row('Fire edge').textContent).not.toContain('not sent')
  })

  it('an empty layer not ticked says nothing', () => {
    const { layers, features, fireEdge } = data()
    open(layers, features, [fireEdge.id])
    expect(row('Placemarks').textContent).not.toContain('not sent')
  })

  it('two full layers: the general name, as before; a picture on a full layer still sends a KMZ by QR', () => {
    const { placemarks, fireEdge, features } = data()
    const pin: UserFeature = { ...features[0], id: 'pin-1', kind: 'pin', name: 'Spot 1', coordinates: [-121.3, 51.2], layerId: placemarks.id }
    const { onSendByQr } = open([placemarks, fireEdge], [...features, pin], [placemarks.id, fireEdge.id])
    expect(row('Placemarks').textContent).not.toContain('not sent')
    click(button('Send by QR'))
    expect(onSendByQr.mock.calls[0][0]).toMatchObject({ docName: 'Carmanah Maps export', format: 'kmz' })
  })

  it('only the empty layer ticked: neither button sends anything', () => {
    const { layers, features, placemarks } = data()
    const { onExport, onSendByQr } = open(layers, features, [placemarks.id])
    expect(button('Pick at least one layer with features').disabled).toBe(true)
    expect(button('Send by QR').disabled).toBe(true)
    expect(onExport).not.toHaveBeenCalled()
    expect(onSendByQr).not.toHaveBeenCalled()
  })
})

describe('rows that won’t be in a CSV or a GPX say so', () => {
  /** A pin layer, a layer of lines, and a form (fields, nothing in it yet). */
  function more() {
    const pins = newLayer('Water', { order: 0 })
    const lines = newLayer('Fire edge', { order: 1 })
    const form = newLayer('Plot survey', { order: 2, schema: [{ name: 'Crew', type: 'string' }] })
    const at = (i: number, layerId: string, kind: UserFeature['kind'], coordinates: UserFeature['coordinates']): UserFeature => ({
      id: `f-${i}`,
      kind,
      name: `Feature ${i}`,
      notes: '',
      color: '#e11d1d',
      coordinates,
      layerId,
      createdAt: T0,
      updatedAt: T0,
    })
    const features = [
      at(1, pins.id, 'pin', [-121.3, 51.2]),
      ...[2, 3, 4].map((i) => at(i, lines.id, 'line', [[-121.31, 51.21], [-121.3, 51.2 + i / 1000]])),
    ]
    return { pins, lines, form, layers: [pins, lines, form], features }
  }
  const pick = (format: string) =>
    click([...host.querySelectorAll<HTMLButtonElement>('.units-toggle button')].find((b) => b.textContent === format)!)
  /** The row's note: what follows its count. */
  const note = (name: string) => row(name).querySelectorAll('.meta')[1]?.textContent?.replace(/^ · /, '') ?? null

  it('KMZ (and KML): every ticked row goes, the form with the features', () => {
    const { layers, features } = more()
    open(layers, features, layers.map((l) => l.id))
    for (const format of ['KMZ', 'KML']) {
      pick(format)
      expect([note('Water'), note('Fire edge'), note('Plot survey')], format).toEqual([null, null, null])
    }
  })

  it('CSV: the layer of lines and the form aren’t in it', () => {
    const { layers, features } = more()
    open(layers, features, layers.map((l) => l.id))
    pick('CSV')
    expect([note('Water'), note('Fire edge'), note('Plot survey')]).toEqual([null, 'not in a CSV', 'not in a CSV'])
    // The row still counts what the layer has.
    expect(row('Fire edge').textContent).toContain('· 3')
  })

  it('GPX: the form isn’t in it; the lines are', () => {
    const { layers, features } = more()
    open(layers, features, layers.map((l) => l.id))
    pick('GPX')
    expect([note('Water'), note('Fire edge'), note('Plot survey')]).toEqual([null, null, 'not in a GPX'])
  })

  it('a parent with nothing of its own goes in a CSV when a sublayer has placemarks', () => {
    const { pins, lines, features } = more()
    const parent = newLayer('Division A', { order: 3 })
    const child = { ...pins, parentId: parent.id }
    open([parent, child, lines], features, [parent.id, child.id])
    pick('CSV')
    expect([note('Division A'), note('Water')]).toEqual([null, null])
  })

  it('only the form ticked: it says it goes only along with features, and the buttons are off', () => {
    const { layers, features, form } = more()
    open(layers, features, [form.id])
    expect(note('Plot survey')).toBe('sent only along with features')
    expect(button('Pick at least one layer with features').disabled).toBe(true)
    pick('CSV')
    expect(note('Plot survey')).toBe('not in a CSV')
  })

  it('CSV: a parent with a line of its own says so, though its sublayer’s placemark goes', () => {
    const { pins, lines, features } = more()
    const child = { ...pins, parentId: lines.id }
    open([lines, child], features, [lines.id, child.id])
    pick('CSV')
    expect([note('Fire edge'), note('Water')]).toEqual(['not in a CSV', null])
  })

  it('CSV: a layer of placemarks and lines says its lines and areas stay out', () => {
    const { pins, features } = more()
    const mixed: UserFeature[] = [...features.filter((f) => f.layerId === pins.id), { ...features[1], id: 'line-in-water', layerId: pins.id }]
    open([pins], mixed, [pins.id])
    pick('CSV')
    expect(note('Water')).toBe('lines and areas not in a CSV')
    pick('KML')
    expect(note('Water')).toBeNull()
  })

  it('GPX: a layer’s fields never go, with its features or without', () => {
    const { pins, lines, features } = more()
    // A form whose sublayer has the lines; and placemarks in a layer with a field.
    const form = newLayer('Division A', { order: 0, schema: [{ name: 'Crew', type: 'string' }] })
    const under = { ...lines, parentId: form.id }
    const water = { ...pins, schema: [{ name: 'Litres', type: 'integer' as const }] }
    open([form, under, water], features, [form.id, under.id, water.id])
    pick('GPX')
    expect([note('Division A'), note('Fire edge'), note('Water')]).toEqual(['not in a GPX', null, 'fields not in a GPX'])
    pick('CSV')
    // The form's fields aren't columns without placemarks of its own; Water's are.
    expect([note('Division A'), note('Fire edge'), note('Water')]).toEqual(['not in a CSV', 'not in a CSV', null])
  })

  it('a plain parent over a form, nothing else ticked: “sent only along with features” in KML and KMZ only', () => {
    const { form } = more()
    const parent = newLayer('Division A', { order: 3 })
    const under = { ...form, parentId: parent.id }
    open([parent, under], [], [parent.id, under.id])
    for (const [format, both] of [
      ['KMZ', 'sent only along with features'],
      ['KML', 'sent only along with features'],
      ['CSV', 'not in a CSV'],
      ['GPX', 'not in a GPX'],
    ]) {
      pick(format)
      expect([note('Division A'), note('Plot survey')], format).toEqual([both, both])
    }
  })

  it('GPX: a pin’s own field, or a value in one of Avenza’s photo fields, is a field left out too', () => {
    const { pins, features } = more()
    const pin = features.find((f) => f.layerId === pins.id)!
    for (const attributes of [[{ k: 'Litres', v: '900' }], [{ k: 'Device Type', v: 'Phone' }]]) {
      open([pins], [{ ...pin, attributes }], [pins.id])
      pick('GPX')
      expect(note('Water'), attributes[0].k).toBe('fields not in a GPX')
      pick('CSV')
      expect(note('Water'), attributes[0].k).toBeNull()
    }
    // A field with no value: nothing is left out.
    open([pins], [{ ...pin, attributes: [{ k: 'Litres', v: '' }] }], [pins.id])
    pick('GPX')
    expect(note('Water')).toBeNull()
  })

  it('a row not ticked says nothing, whatever the format', () => {
    const { layers, features, pins } = more()
    open(layers, features, [pins.id])
    for (const format of ['KMZ', 'KML', 'GPX', 'CSV']) {
      pick(format)
      expect([note('Fire edge'), note('Plot survey')], format).toEqual([null, null])
    }
  })
})
