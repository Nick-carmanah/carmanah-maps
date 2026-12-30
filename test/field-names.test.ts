// @vitest-environment jsdom
/**
 * Field names, in the layer sheet and on a pin (src/components/LayerSheet.tsx,
 * src/components/FeatureSheet.tsx), rendered and typed into:
 *
 * - A field can't be given the name of one of Avenza's two built-ins, in any
 *   case. In a KML or KMZ file "Description" holds the pin's notes and
 *   "pdfmaps_photos" its photos, so a value under either name came back as a
 *   pin's notes or not at all. The sheet says why, plainly, and puts the old
 *   name back. A field that already has one of those names keeps it, and its
 *   values.
 * - A field being added on a pin stays where it is while it is typed in. A
 *   name like one of Avenza's photo fields ("Device Type", on a layer from a
 *   file) made the row vanish before a value could be typed, and so did any
 *   name that begins like one of the layer's fields ("Crew" on the way to
 *   "Crew lead").
 *
 * All names and values are made up.
 */
import 'fake-indexeddb/auto'
import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FeatureSheet from '../src/components/FeatureSheet'
import LayerSheet from '../src/components/LayerSheet'
import type { UserFeature } from '../src/lib/features'
import { fieldNameProblem, newLayer, type Layer } from '../src/lib/layers'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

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

const T0 = Date.parse('2026-12-29T18:00:00Z')
const FROM_A_FILE = { kind: 'import' as const, fileName: 'Hydrants.kml', format: 'kml', importedAt: T0 }

/** Type into a box as a person does: the whole new text, then React hears of it. */
function type(el: HTMLInputElement, text: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, text)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const focus = (el: HTMLElement) => act(() => el.focus())
const blur = (el: HTMLElement) => act(() => el.blur())
const alertText = () => host.querySelector('[role=alert]')?.textContent ?? null

describe('fieldNameProblem', () => {
  it('names the two built-ins, in any case and with spaces around, and nothing else', () => {
    for (const name of ['Description', 'description', ' DESCRIPTION ', 'pdfmaps_photos', 'PDFMAPS_Photos']) {
      expect(fieldNameProblem(name), name).not.toBeNull()
    }
    for (const name of ['Descriptions', 'Notes', 'Device Type', 'Photo Name', 'Crew', '']) {
      expect(fieldNameProblem(name), name).toBeNull()
    }
    expect(fieldNameProblem('description')).toBe(
      'A field can’t be called “description”: in a KML or KMZ file that name holds the notes, so its value would arrive as the notes. Pick another name.',
    )
    expect(fieldNameProblem('pdfmaps_photos')).toBe(
      'A field can’t be called “pdfmaps_photos”: in a KML or KMZ file that name holds the photos, so its value would be lost on the way. Pick another name.',
    )
  })
})

describe('the layer sheet: renaming a field', () => {
  function openLayer(schema: Layer['schema']) {
    const layer = newLayer('Plot survey', { schema })
    const onRenameField = vi.fn()
    act(() =>
      root.render(
        createElement(LayerSheet, {
          layer,
          layers: [layer],
          featureCount: 0,
          onChange: () => {},
          onRenameField,
          onDelete: () => {},
          onClose: () => {},
        }),
      ),
    )
    const nameBox = (i: number) => host.querySelectorAll<HTMLInputElement>('.schema-field input')[i]
    return { layer, onRenameField, nameBox }
  }

  it('refuses “Description” and “pdfmaps_photos” in any case, says why, and puts the old name back', () => {
    for (const name of ['Description', 'description', 'PDFMAPS_photos']) {
      const { onRenameField, nameBox } = openLayer([{ name: 'Crew', type: 'string' }])
      focus(nameBox(0))
      type(nameBox(0), name)
      blur(nameBox(0))
      expect(onRenameField, name).not.toHaveBeenCalled()
      expect(nameBox(0).value, name).toBe('Crew')
      expect(alertText(), name).toBe(fieldNameProblem(name))
      // Typing again clears the sentence.
      type(nameBox(0), 'Crew lead')
      expect(alertText()).toBeNull()
    }
  })

  it('takes any other name', () => {
    const { layer, onRenameField, nameBox } = openLayer([{ name: 'Crew', type: 'string' }])
    focus(nameBox(0))
    type(nameBox(0), 'Device Type')
    blur(nameBox(0))
    expect(onRenameField).toHaveBeenCalledWith(layer.id, 'Crew', 'Device Type')
    expect(alertText()).toBeNull()
  })

  it('a field already called “Description” keeps its name, and can still be renamed to something else', () => {
    const { layer, onRenameField, nameBox } = openLayer([{ name: 'Description', type: 'string' }])
    focus(nameBox(0))
    blur(nameBox(0))
    expect(onRenameField).not.toHaveBeenCalled()
    expect(nameBox(0).value).toBe('Description')
    expect(alertText()).toBeNull()
    focus(nameBox(0))
    type(nameBox(0), 'Site notes')
    blur(nameBox(0))
    expect(onRenameField).toHaveBeenCalledWith(layer.id, 'Description', 'Site notes')
  })
})

describe('a pin’s fields, typed in by hand', () => {
  /** The pin's edit form, kept up to date as a person types (as the app does). */
  function openPin(layer: Layer, attributes?: UserFeature['attributes']) {
    const now = { feature: null as unknown as UserFeature }
    const start: UserFeature = {
      id: 'pin-1',
      kind: 'pin',
      name: 'Hydrant 1',
      notes: '',
      color: '#e11d1d',
      coordinates: [-121.3, 51.2],
      layerId: layer.id,
      createdAt: T0,
      updatedAt: T0,
      ...(attributes ? { attributes } : {}),
    }
    function Pin() {
      const [feature, setFeature] = useState(start)
      now.feature = feature
      return createElement(FeatureSheet, {
        feature,
        layers: [layer],
        photos: [],
        startInEdit: true,
        onClose: () => {},
        onNavigate: () => {},
        onEnsureLayer: () => layer.id,
        onChange: setFeature,
        onDelete: () => {},
        onAddPhotos: () => {},
        onDeletePhoto: () => {},
      })
    }
    act(() => root.render(createElement(Pin)))
    const rows = () => [...host.querySelectorAll<HTMLDivElement>('.attr-section .attr-row')]
    /** The rows added by hand: a box for the name, then one for the value. */
    const handRows = () => rows().filter((r) => r.querySelector('input[placeholder="Field"]'))
    const labels = () => [...host.querySelectorAll('.attr-section .attr-label')].map((l) => l.textContent)
    const addField = () => {
      const add = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('+ Add field'))!
      act(() => add.click())
      const row = handRows().at(-1)!
      return { name: row.querySelectorAll('input')[0], value: row.querySelectorAll('input')[1] }
    }
    return { now, rows, handRows, labels, addField }
  }

  it('on a layer from a file, a field named like an Avenza photo field stays while its name and value are typed', () => {
    const layer = newLayer('Hydrants', {
      source: FROM_A_FILE,
      schema: [
        { name: 'Device Type', type: 'string' },
        { name: 'Crew', type: 'string' },
      ],
    })
    const pin = openPin(layer)
    // Avenza's photo field isn't listed while it's empty; the layer's own field is.
    expect(pin.labels()).toEqual(['Crew'])
    const { name, value } = pin.addField()
    focus(name)
    for (const text of ['D', 'Device', 'Device Typ', 'Device Type']) type(name, text)
    expect(name.isConnected).toBe(true)
    focus(value)
    type(value, 'Phone')
    blur(value)
    expect(value.isConnected).toBe(true)
    expect(pin.now.feature.attributes).toEqual([{ k: 'Device Type', v: 'Phone' }])
    // One box shows it, not two.
    expect([...host.querySelectorAll<HTMLInputElement>('.attr-section input')].filter((i) => i.value === 'Phone')).toHaveLength(1)
  })

  it('the next time the form opens, that value is listed with the layer’s fields', () => {
    const layer = newLayer('Hydrants', {
      source: FROM_A_FILE,
      schema: [
        { name: 'Device Type', type: 'string' },
        { name: 'Crew', type: 'string' },
      ],
    })
    const pin = openPin(layer, [{ k: 'Device Type', v: 'Phone' }])
    expect(pin.labels()).toEqual(['Device Type', 'Crew'])
    expect(pin.handRows()).toHaveLength(0)
  })

  it('a name on its way past one of the layer’s fields (“Crew” to “Crew lead”) stays in its row', () => {
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    const pin = openPin(layer)
    const { name, value } = pin.addField()
    focus(name)
    for (const text of ['C', 'Crew', 'Crew ', 'Crew lead']) type(name, text)
    focus(value)
    type(value, 'Avery')
    blur(value)
    expect(pin.now.feature.attributes).toEqual([{ k: 'Crew lead', v: 'Avery' }])
  })

  it('a name typed that is one of the layer’s fields moves into that field once the row is left', () => {
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    const pin = openPin(layer)
    const { name, value } = pin.addField()
    focus(name)
    type(name, 'Crew')
    focus(value)
    type(value, 'Avery')
    blur(value)
    expect(pin.handRows()).toHaveLength(0)
    expect(pin.labels()).toEqual(['Crew'])
    expect(host.querySelector<HTMLInputElement>('.attr-section .attr-row input')!.value).toBe('Avery')
  })

  it('refuses “Description” and “pdfmaps_photos” for a field on a pin, says why, and puts the name back', () => {
    const layer = newLayer('Plot survey')
    for (const bad of ['description', 'PDFMAPS_PHOTOS']) {
      const pin = openPin(layer)
      const { name, value } = pin.addField()
      focus(name)
      type(name, bad)
      // Said while it is typed, and the box is marked.
      expect(alertText(), bad).toBe(fieldNameProblem(bad))
      expect(name.className).toBe('invalid')
      focus(value)
      type(value, 'Kept')
      blur(value)
      expect(pin.now.feature.attributes, bad).toEqual([{ k: '', v: 'Kept' }])
      expect(alertText(), bad).toBe(fieldNameProblem(bad))
      act(() => root.render(createElement('div')))
    }
  })

  it('a field a pin already has under one of those names keeps its name and value', () => {
    const layer = newLayer('Plot survey')
    const pin = openPin(layer, [{ k: 'Description', v: 'Old value' }])
    const [row] = pin.handRows()
    const [name, value] = row.querySelectorAll('input')
    expect(name.value).toBe('Description')
    focus(name)
    blur(name)
    expect(pin.now.feature.attributes).toEqual([{ k: 'Description', v: 'Old value' }])
    expect(alertText()).toBeNull()
    focus(value)
    type(value, 'New value')
    blur(value)
    expect(pin.now.feature.attributes).toEqual([{ k: 'Description', v: 'New value' }])
  })

  it('moving from a new field to one already called “Description”: nothing is marked or said', () => {
    const layer = newLayer('Plot survey')
    const pin = openPin(layer, [{ k: 'Description', v: 'Old value' }])
    const { name } = pin.addField()
    focus(name)
    type(name, 'Crew')
    const [oldName, oldValue] = pin.handRows()[0].querySelectorAll('input')
    focus(oldValue)
    type(oldValue, 'Changed')
    expect(alertText()).toBeNull()
    expect(oldName.className).toBe('')
    blur(oldValue)
    expect(pin.now.feature.attributes).toEqual([
      { k: 'Description', v: 'Changed' },
      { k: 'Crew', v: '' },
    ])
  })

  it('a layer that already has a “Description” field: its value is still entered and kept', () => {
    const layer = newLayer('Plot survey', { schema: [{ name: 'Description', type: 'string' }] })
    const pin = openPin(layer)
    expect(pin.labels()).toEqual(['Description'])
    const box = host.querySelector<HTMLInputElement>('.attr-section .attr-row input')!
    type(box, 'Burnt stump')
    expect(pin.now.feature.attributes).toEqual([{ k: 'Description', v: 'Burnt stump' }])
  })
})
