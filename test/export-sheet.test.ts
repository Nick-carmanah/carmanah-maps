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
