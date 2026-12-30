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
import { strToU8 } from 'fflate'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FeatureSheet from '../src/components/FeatureSheet'
import LayerSheet from '../src/components/LayerSheet'
import type { UserFeature } from '../src/lib/features'
import { parseCsv } from '../src/lib/csv'
import { buildExport, type ExportFormat } from '../src/lib/export'
import { parseCsvText, parseImportedFile } from '../src/lib/importers'
import { parseKmlBytes } from '../src/lib/kml'
import { fieldNameProblem, newLayer, renameAttribute, renameClashes, type Layer } from '../src/lib/layers'
import { fakeImage } from './fixtures/layers'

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

/**
 * A tap on a button as a browser makes it: mousedown, which (unless the page
 * prevents it) takes the focus away from the box being typed in, to the
 * button in Chrome and to nowhere in Safari, which doesn't focus buttons; then
 * the click, on the button if it is still there.
 */
function tap(button: HTMLButtonElement, browser: 'chrome' | 'safari') {
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  act(() => void button.dispatchEvent(down))
  if (!down.defaultPrevented) {
    if (browser === 'chrome') focus(button)
    else act(() => (document.activeElement as HTMLElement | null)?.blur())
  }
  if (button.isConnected) act(() => button.click())
}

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
  function openLayer(schema: Layer['schema'], ownFeatures: UserFeature[] = []) {
    const layer = newLayer('Plot survey', { schema })
    const onRenameField = vi.fn()
    act(() =>
      root.render(
        createElement(LayerSheet, {
          layer,
          layers: [layer],
          featureCount: ownFeatures.length,
          ownFeatures,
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

  it('says why while the name is typed, so it is seen even if the sheet is closed next', () => {
    const { nameBox } = openLayer([{ name: 'Crew', type: 'string' }])
    focus(nameBox(0))
    type(nameBox(0), 'Description')
    expect(alertText()).toBe(fieldNameProblem('Description'))
    expect(nameBox(0).className).toBe('invalid')
    type(nameBox(0), 'Descriptions')
    expect(alertText()).toBeNull()
    expect(nameBox(0).className).toBe('')
  })

  it('another field’s name: refused with a sentence, not dropped without one', () => {
    const { onRenameField, nameBox } = openLayer([
      { name: 'Crew', type: 'string' },
      { name: 'Hose m', type: 'integer' },
    ])
    focus(nameBox(1))
    type(nameBox(1), 'Crew')
    const why = 'This layer already has a field called “Crew”. Pick another name.'
    expect(alertText()).toBe(why)
    blur(nameBox(1))
    expect(onRenameField).not.toHaveBeenCalled()
    expect(nameBox(1).value).toBe('Hose m')
    expect(alertText()).toBe(why)
  })

  it('another field’s name with spaces around it is that name too', () => {
    const { onRenameField, nameBox } = openLayer([
      { name: 'Attribute 1', type: 'string' },
      { name: 'Crew ', type: 'string' },
    ])
    focus(nameBox(0))
    type(nameBox(0), 'Crew')
    expect(alertText()).toBe('This layer already has a field called “Crew”. Pick another name.')
    blur(nameBox(0))
    expect(onRenameField).not.toHaveBeenCalled()
  })

  it('the sentence goes when a field is removed', () => {
    const { nameBox } = openLayer([{ name: 'Crew', type: 'string' }])
    focus(nameBox(0))
    type(nameBox(0), 'Description')
    blur(nameBox(0))
    expect(alertText()).not.toBeNull()
    focus(nameBox(0))
    type(nameBox(0), 'pdfmaps_photos')
    tap(host.querySelector<HTMLButtonElement>('.schema-field button')!, 'chrome')
    expect(alertText()).toBeNull()
  })
})

describe('renaming a layer field to a name a feature has as its own field', () => {
  const feature = (id: string, attributes: UserFeature['attributes']): UserFeature => ({
    id,
    kind: 'pin',
    name: id,
    notes: '',
    color: '#e11d1d',
    coordinates: [-121.3, 51.2],
    layerId: 'l1',
    createdAt: T0,
    updatedAt: T0,
    attributes,
  })
  function openLayer(ownFeatures: UserFeature[]) {
    const layer = newLayer('Plot survey', { schema: [{ name: 'Attribute 1', type: 'string' }] })
    const onRenameField = vi.fn()
    act(() =>
      root.render(
        createElement(LayerSheet, {
          layer,
          layers: [layer],
          featureCount: ownFeatures.length,
          ownFeatures,
          onChange: () => {},
          onRenameField,
          onDelete: () => {},
          onClose: () => {},
        }),
      ),
    )
    return { layer, onRenameField, nameBox: host.querySelector<HTMLInputElement>('.schema-field input')! }
  }

  it('the two become one field on each feature: the value that isn’t empty stays, in the first place either had', () => {
    expect(renameAttribute([{ k: 'Attribute 1', v: 'Avery' }, { k: 'Crew', v: '' }], 'Attribute 1', 'Crew')).toEqual([{ k: 'Crew', v: 'Avery' }])
    expect(renameAttribute([{ k: 'Crew', v: 'Bravo' }, { k: 'Attribute 1', v: '' }], 'Attribute 1', 'Crew')).toEqual([{ k: 'Crew', v: 'Bravo' }])
    // Spaces around the feature's own name don't make it another field.
    expect(renameAttribute([{ k: 'Hose m', v: '30' }, { k: 'Crew ', v: 'Bravo' }, { k: 'Attribute 1', v: '' }], 'Attribute 1', 'Crew')).toEqual([
      { k: 'Hose m', v: '30' },
      { k: 'Crew', v: 'Bravo' },
    ])
    // No field of its own by that name: just renamed.
    expect(renameAttribute([{ k: 'Attribute 1', v: 'Avery' }, { k: 'Hose m', v: '30' }], 'Attribute 1', 'Crew')).toEqual([
      { k: 'Crew', v: 'Avery' },
      { k: 'Hose m', v: '30' },
    ])
  })

  it('never two entries under one name, whatever the feature held', () => {
    const values = ['', 'A']
    for (const fromValue of values) {
      for (const ownValue of values) {
        for (const ownName of ['Crew', 'Crew ', ' Crew']) {
          for (const order of [0, 1]) {
            const pair = [{ k: 'Attribute 1', v: fromValue }, { k: ownName, v: ownValue }]
            const attrs = order ? pair.reverse() : pair
            const out = renameAttribute(attrs, 'Attribute 1', 'Crew')
            const label = JSON.stringify(attrs)
            expect(out.filter((a) => a.k.trim() === 'Crew'), label).toHaveLength(1)
            expect(out[0].v, label).toBe(fromValue || ownValue)
          }
        }
      }
    }
  })

  it('a feature without the field being renamed isn’t changed by it, so it doesn’t count', () => {
    expect(renameClashes([feature('p', [{ k: 'Crew', v: 'A' }, { k: 'Crew ', v: 'B' }])], 'Attribute 1', 'Crew')).toBe(0)
    const { layer, onRenameField, nameBox } = openLayer([feature('p', [{ k: 'Crew', v: 'A' }, { k: 'Crew ', v: 'B' }])])
    focus(nameBox)
    type(nameBox, 'Crew')
    blur(nameBox)
    expect(onRenameField).toHaveBeenCalledWith(layer.id, 'Attribute 1', 'Crew')
  })

  it('counts a clash whenever two different values would end up in the one field', () => {
    const clash = (attributes: UserFeature['attributes']) => renameClashes([feature('p', attributes)], 'Attribute 1', 'Crew')
    // An empty field renamed, onto two of the feature's own that differ only by a space.
    expect(clash([{ k: 'Attribute 1', v: '' }, { k: 'Crew', v: 'A' }, { k: 'Crew ', v: 'B' }])).toBe(1)
    // The field twice on one feature (a CSV with a header twice can make that).
    expect(clash([{ k: 'Attribute 1', v: 'A' }, { k: 'Attribute 1', v: 'B' }])).toBe(1)
    // The same value twice, or a blank one: nothing would be lost.
    expect(clash([{ k: 'Attribute 1', v: 'A' }, { k: 'Crew ', v: 'A' }])).toBe(0)
    expect(clash([{ k: 'Attribute 1', v: 'A' }, { k: 'Crew', v: ' ' }])).toBe(0)
    expect(renameAttribute([{ k: 'Attribute 1', v: 'A' }, { k: 'Crew', v: ' ' }], 'Attribute 1', 'Crew')).toEqual([{ k: 'Crew', v: 'A' }])
    expect(renameAttribute([{ k: 'Attribute 1', v: 'A' }, { k: 'Attribute 1', v: 'A' }], 'Attribute 1', 'Crew')).toEqual([{ k: 'Crew', v: 'A' }])
  })

  it('the layer sheet refuses those too', () => {
    for (const attributes of [
      [{ k: 'Attribute 1', v: '' }, { k: 'Crew', v: 'A' }, { k: 'Crew ', v: 'B' }],
      [{ k: 'Attribute 1', v: 'A' }, { k: 'Attribute 1', v: 'B' }],
    ]) {
      const { onRenameField, nameBox } = openLayer([feature('p1', attributes)])
      focus(nameBox)
      type(nameBox, 'Crew')
      blur(nameBox)
      expect(onRenameField, JSON.stringify(attributes)).not.toHaveBeenCalled()
      expect(alertText()).toBe(
        'A feature in this layer has more than one value that would end up in “Crew”, and only one can stay. Pick another name, or empty the others first.',
      )
    }
  })

  it('the layer sheet refuses it, saying why, only when a feature holds values in both', () => {
    const both = [feature('p1', [{ k: 'Attribute 1', v: 'Avery' }, { k: 'Crew', v: 'Bravo' }])]
    expect(renameClashes(both, 'Attribute 1', 'Crew')).toBe(1)
    const { onRenameField, nameBox } = openLayer(both)
    focus(nameBox)
    type(nameBox, 'Crew')
    const why =
      'A feature in this layer has more than one value that would end up in “Crew”, and only one can stay. Pick another name, or empty the others first.'
    expect(alertText()).toBe(why)
    blur(nameBox)
    expect(onRenameField).not.toHaveBeenCalled()
    expect(nameBox.value).toBe('Attribute 1')
  })

  it('more than one feature: says how many', () => {
    const both = ['p1', 'p2'].map((id) => feature(id, [{ k: 'Attribute 1', v: 'A' }, { k: 'Crew', v: 'B' }]))
    const { nameBox } = openLayer(both)
    focus(nameBox)
    type(nameBox, 'Crew')
    expect(alertText()).toBe(
      '2 features in this layer have more than one value that would end up in “Crew”, and only one can stay. Pick another name, or empty the others first.',
    )
  })

  it('takes it when one of the two is empty', () => {
    const { layer, onRenameField, nameBox } = openLayer([
      feature('p1', [{ k: 'Attribute 1', v: '' }, { k: 'Crew', v: 'Bravo' }]),
      feature('p2', [{ k: 'Attribute 1', v: 'Avery' }]),
    ])
    focus(nameBox)
    type(nameBox, 'Crew')
    expect(alertText()).toBeNull()
    blur(nameBox)
    expect(onRenameField).toHaveBeenCalledWith(layer.id, 'Attribute 1', 'Crew')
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

  it('a name another of the pin’s fields has: refused, the typed value stays in view, nothing is stored twice', () => {
    // The layer's Crew already says Alpha; a second Crew would leave one value behind in any file.
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    const pin = openPin(layer, [{ k: 'Crew', v: 'Alpha' }])
    const { name, value } = pin.addField()
    focus(name)
    type(name, 'Crew')
    const why = 'This pin already has a field called “Crew”. Pick another name.'
    expect(alertText()).toBe(why)
    expect(name.className).toBe('invalid')
    focus(value)
    type(value, 'Bravo')
    blur(value)
    // The row is still there, with the value typed and no name, and the sentence says why.
    expect(value.isConnected).toBe(true)
    expect(name.value).toBe('')
    expect(alertText()).toBe(why)
    expect(host.querySelector<HTMLInputElement>('.attr-section .attr-row input')!.value).toBe('Alpha')
    expect(pin.now.feature.attributes).toEqual([
      { k: 'Crew', v: 'Alpha' },
      { k: '', v: 'Bravo' },
    ])
  })

  it('two fields added by hand can’t share a name', () => {
    const pin = openPin(newLayer('Plot survey'))
    const first = pin.addField()
    focus(first.name)
    type(first.name, 'Hose m')
    focus(first.value)
    type(first.value, '30')
    blur(first.value)
    const second = pin.addField()
    focus(second.name)
    type(second.name, 'Hose m')
    expect(alertText()).toBe('This pin already has a field called “Hose m”. Pick another name.')
    blur(second.name)
    expect(pin.now.feature.attributes!.map((a) => a.k)).toEqual(['Hose m', ''])
  })

  it('a refused name puts back the name the field had when its box was entered, not a blank', () => {
    const pin = openPin(newLayer('Plot survey'))
    const { name, value } = pin.addField()
    focus(name)
    type(name, 'Crew')
    focus(value)
    type(value, 'Avery')
    focus(name)
    for (const text of ['D', 'Descr', 'Descriptio', 'Description']) type(name, text)
    blur(name)
    expect(name.value).toBe('Crew')
    expect(pin.now.feature.attributes).toEqual([{ k: 'Crew', v: 'Avery' }])
    expect(alertText()).toBe(fieldNameProblem('Description'))
  })

  it('the same for a field the pin had when the form opened', () => {
    const pin = openPin(newLayer('Plot survey'), [{ k: 'Hose m', v: '30' }])
    const [name] = pin.handRows()[0].querySelectorAll('input')
    focus(name)
    type(name, 'PDFMAPS_photos')
    blur(name)
    expect(name.value).toBe('Hose m')
    expect(pin.now.feature.attributes).toEqual([{ k: 'Hose m', v: '30' }])
  })

  it('a refused name is never stored, so closing the form mid-word (Android Back) leaves the name it had', () => {
    const pin = openPin(newLayer('Plot survey'), [{ k: 'Crew', v: 'Avery' }, { k: 'Hose m', v: '30' }])
    const [name] = pin.handRows()[0].querySelectorAll('input')
    focus(name)
    for (const text of ['Description', 'Hose m', 'pdfmaps_photos']) {
      type(name, text)
      // As typed, before the box is left: what the pin holds right now.
      expect(pin.now.feature.attributes!.map((a) => a.k), text).toEqual(['Crew', 'Hose m'])
    }
    // The form closes without the box being left.
    act(() => root.render(createElement('div')))
    expect(pin.now.feature.attributes!.map((a) => a.k)).toEqual(['Crew', 'Hose m'])
  })

  it('a name with a space before or after it is still the name another field has', () => {
    // A phone's keyboard adds a space after a word it suggests.
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    for (const text of ['Crew ', ' Crew', ' Crew  ']) {
      const pin = openPin(layer, [{ k: 'Crew', v: 'Alpha' }])
      const { name, value } = pin.addField()
      focus(name)
      type(name, text)
      expect(alertText(), JSON.stringify(text)).toBe('This pin already has a field called “Crew”. Pick another name.')
      focus(value)
      type(value, 'Bravo')
      blur(value)
      expect(pin.now.feature.attributes, JSON.stringify(text)).toEqual([
        { k: 'Crew', v: 'Alpha' },
        { k: '', v: 'Bravo' },
      ])
      act(() => root.render(createElement('div')))
    }
  })

  it('✕ on another row leaves the focus in the box being typed in, still with its own field', () => {
    for (const browser of ['chrome', 'safari'] as const) {
      const pin = openPin(newLayer('Plot survey'), [
        { k: 'Crew', v: 'Avery' },
        { k: 'Hose m', v: '30' },
        { k: 'Pump', v: 'Mk3' },
      ])
      // Typing in Hose m's value, then ✕ on Crew, above it.
      const hoseValue = pin.handRows()[1].querySelectorAll('input')[1]
      focus(hoseValue)
      tap(pin.handRows()[0].querySelector('button')!, browser)
      expect(document.activeElement, browser).toBe(hoseValue)
      expect(hoseValue.value, browser).toBe('30')
      type(hoseValue, '35')
      expect(pin.now.feature.attributes, browser).toEqual([
        { k: 'Hose m', v: '35' },
        { k: 'Pump', v: 'Mk3' },
      ])
      // ✕ on the row being typed in: no box is left with the focus.
      tap(pin.handRows()[0].querySelector('button')!, browser)
      expect(host.contains(document.activeElement), browser).toBe(false)
      expect(pin.now.feature.attributes, browser).toEqual([{ k: 'Pump', v: 'Mk3' }])
      act(() => root.render(createElement('div')))
    }
  })

  it('after ✕ on the row being typed in, the field that moved up is checked against its own name', () => {
    for (const browser of ['chrome', 'safari'] as const) {
      const pin = openPin(newLayer('Plot survey'), [
        { k: 'Crew', v: 'Avery' },
        { k: 'Hose m', v: '30' },
        { k: 'Ladder', v: 'Mk3' },
      ])
      focus(pin.handRows()[0].querySelectorAll('input')[0])
      tap(pin.handRows()[0].querySelector('button')!, browser)
      // The person taps the box that now says Hose m, and types a name it can't take.
      const [name] = pin.handRows()[0].querySelectorAll('input')
      expect(name.value, browser).toBe('Hose m')
      focus(name)
      type(name, 'Description')
      blur(name)
      expect(name.value, browser).toBe('Hose m')
      expect(pin.now.feature.attributes, browser).toEqual([
        { k: 'Hose m', v: '30' },
        { k: 'Ladder', v: 'Mk3' },
      ])
      act(() => root.render(createElement('div')))
    }
  })

  it('after ✕, the field that moved up stays in its row while a name passes one of the layer’s fields', () => {
    for (const browser of ['chrome', 'safari'] as const) {
      const layer = newLayer('Plot survey', { schema: [{ name: 'Pump', type: 'string' }] })
      const pin = openPin(layer, [
        { k: 'Crew', v: 'Avery' },
        { k: 'Hose m', v: '30' },
        { k: 'Ladder', v: 'Mk3' },
      ])
      focus(pin.handRows()[0].querySelectorAll('input')[0])
      tap(pin.handRows()[0].querySelector('button')!, browser)
      const [name] = pin.handRows()[0].querySelectorAll('input')
      focus(name)
      for (const text of ['P', 'Pump', 'Pump hours']) type(name, text)
      expect(name.isConnected, browser).toBe(true)
      blur(name)
      expect(pin.now.feature.attributes, browser).toEqual([
        { k: 'Pump hours', v: '30' },
        { k: 'Ladder', v: 'Mk3' },
      ])
      act(() => root.render(createElement('div')))
    }
  })

  it('a refused name’s sentence goes with its row, also once its box was left', () => {
    for (const browser of ['chrome', 'safari'] as const) {
      const pin = openPin(newLayer('Plot survey'), [{ k: 'Crew', v: 'Avery' }])
      const { name } = pin.addField()
      focus(name)
      type(name, 'Description')
      blur(name)
      expect(alertText(), browser).toBe(fieldNameProblem('Description'))
      tap(pin.handRows()[1].querySelector('button')!, browser)
      expect(alertText(), browser).toBeNull()
      expect(pin.now.feature.attributes, browser).toEqual([{ k: 'Crew', v: 'Avery' }])
      act(() => root.render(createElement('div')))
    }
  })

  it('removing another row keeps the sentence about the name that was refused', () => {
    for (const browser of ['chrome', 'safari'] as const) {
      for (const leftFirst of [false, true]) {
        const label = `${browser}${leftFirst ? ', box left first' : ', while typing'}`
        const pin = openPin(newLayer('Plot survey'), [{ k: 'Crew', v: 'Avery' }])
        const { name, value } = pin.addField()
        focus(value)
        type(value, 'Kept')
        focus(name)
        type(name, 'pdfmaps_photos')
        if (leftFirst) blur(name)
        // ✕ on Crew, above: the nameless value still says why it has no name.
        tap(pin.handRows()[0].querySelector('button')!, browser)
        expect(alertText(), label).toBe(fieldNameProblem('pdfmaps_photos'))
        expect(pin.now.feature.attributes, label).toEqual([{ k: '', v: 'Kept' }])
        // Removing the row it was about clears it.
        tap(pin.handRows()[0].querySelector('button')!, browser)
        expect(alertText(), label).toBeNull()
        act(() => root.render(createElement('div')))
      }
    }
  })

  it('removing a row clears what was said about its name', () => {
    for (const browser of ['chrome', 'safari'] as const) {
      const pin = openPin(newLayer('Plot survey'))
      const { name } = pin.addField()
      focus(name)
      type(name, 'Description')
      expect(alertText(), browser).not.toBeNull()
      tap(pin.handRows()[0].querySelector('button')!, browser)
      expect(alertText(), browser).toBeNull()
      expect(pin.now.feature.attributes, browser).toEqual([])
      act(() => root.render(createElement('div')))
    }
  })

  it('Safari: ✕ on a row named like one of the layer’s empty fields removes the row', () => {
    // Safari doesn't focus a button it is tapped on: its mousedown takes the
    // focus out of the row (unless the page prevents that), then the click
    // lands on whatever is still there.
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    for (const browser of ['safari', 'chrome'] as const) {
      const pin = openPin(layer)
      const { name } = pin.addField()
      focus(name)
      type(name, 'Crew')
      tap(pin.handRows()[0].querySelector('button')!, browser)
      expect(pin.now.feature.attributes, browser).toEqual([])
      act(() => root.render(createElement('div')))
    }
  })

  it('a value with no name says no file has a place for it, once its row is left', () => {
    const hint = 'No exported file has a place for a value with no name. Give this field a name.'
    const hints = () => [...host.querySelectorAll('.attr-section .settings-hint')].map((h) => h.textContent)
    const pin = openPin(newLayer('Plot survey'))
    const { name, value } = pin.addField()
    focus(value)
    type(value, 'Avery')
    // Not while the row is being typed in: the name may come next.
    expect(hints()).toEqual([])
    blur(value)
    expect(hints()).toEqual([hint])
    focus(name)
    type(name, 'Crew')
    blur(name)
    expect(hints()).toEqual([])
    // An empty row with no name says nothing: nothing in it is lost.
    pin.addField()
    act(() => (document.activeElement as HTMLElement | null)?.blur())
    expect(hints()).toEqual([])
  })

  it('a value left with no name by a refused name says both why and that no file has a place for it', () => {
    const pin = openPin(newLayer('Plot survey'))
    const { name, value } = pin.addField()
    focus(value)
    type(value, 'Kept')
    focus(name)
    type(name, 'Description')
    blur(name)
    expect(alertText()).toBe(fieldNameProblem('Description'))
    expect(host.querySelector('.attr-section .settings-hint:not(.error)')?.textContent).toBe(
      'No exported file has a place for a value with no name. Give this field a name.',
    )
  })

  it('an empty layer field left by an earlier try doesn’t refuse the name: the new row becomes that field', () => {
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    // Left from before, or from a row named Crew and left with no value.
    for (const start of [[{ k: 'Crew', v: '' }], undefined]) {
      const pin = openPin(layer, start)
      if (!start) {
        const first = pin.addField()
        focus(first.name)
        type(first.name, 'Crew')
        blur(first.name)
        expect(pin.now.feature.attributes).toEqual([{ k: 'Crew', v: '' }])
      }
      const { name, value } = pin.addField()
      focus(name)
      type(name, 'Crew')
      expect(alertText()).toBeNull()
      focus(value)
      type(value, 'Avery')
      blur(value)
      expect(pin.now.feature.attributes, start ? 'from before' : 'this time').toEqual([{ k: 'Crew', v: 'Avery' }])
      expect(pin.labels()).toEqual(['Crew'])
      expect(host.querySelector<HTMLInputElement>('.attr-section .attr-row input')!.value).toBe('Avery')
      act(() => root.render(createElement('div')))
    }
  })

  it('a field of the pin’s own with no value yet still has its name: a second one is refused', () => {
    const pin = openPin(newLayer('Plot survey'), [{ k: 'Hose m', v: '' }])
    const { name } = pin.addField()
    focus(name)
    type(name, 'Hose m')
    expect(alertText()).toBe('This pin already has a field called “Hose m”. Pick another name.')
  })

  it('spaces around a name aren’t stored, though the box shows them while it is typed in', () => {
    const pin = openPin(newLayer('Plot survey'))
    const { name, value } = pin.addField()
    focus(name)
    for (const text of [' ', ' H', ' Hose', ' Hose ', ' Hose m ']) {
      type(name, text)
      expect(name.value).toBe(text)
      expect(pin.now.feature.attributes![0].k, JSON.stringify(text)).toBe(text.trim())
    }
    focus(value)
    expect(name.value).toBe('Hose m')
    expect(name.className).toBe('')
  })

  it('“Crew ” beside the layer’s empty Crew field is that field, not a second one', () => {
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    const pin = openPin(layer)
    const { name, value } = pin.addField()
    focus(name)
    type(name, 'Crew ')
    focus(value)
    type(value, 'Avery')
    blur(value)
    expect(pin.now.feature.attributes).toEqual([{ k: 'Crew', v: 'Avery' }])
    expect(pin.handRows()).toHaveLength(0)
    expect(pin.labels()).toEqual(['Crew'])
  })

  it('touching a name stored with a space doesn’t make it another field’s name: refused, nothing changes', () => {
    // From before names were trimmed, or from a file (KML and GeoJSON keep names as they are).
    const cases: [Layer, UserFeature['attributes'], string][] = [
      [newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] }), [{ k: 'Crew', v: 'Avery' }, { k: 'Crew ', v: 'Bravo' }], 'Crew'],
      [newLayer('Plot survey'), [{ k: 'Hose', v: '30' }, { k: 'Hose ', v: '45' }], 'Hose'],
    ]
    for (const [layer, attributes, trimmed] of cases) {
      const pin = openPin(layer, attributes)
      const spaced = pin.handRows().find((r) => r.querySelector('input')!.value === `${trimmed} `)!
      const [name] = spaced.querySelectorAll('input')
      focus(name)
      type(name, trimmed)
      expect(alertText(), trimmed).toBe(`This pin already has a field called “${trimmed}”. Pick another name.`)
      expect(pin.now.feature.attributes, trimmed).toEqual(attributes)
      blur(name)
      expect(name.value, trimmed).toBe(`${trimmed} `)
      expect(name.isConnected, trimmed).toBe(true)
      expect(pin.now.feature.attributes, trimmed).toEqual(attributes)
      act(() => root.render(createElement('div')))
    }
  })

  it('a letter added to a name stored with a space and taken off again puts the name back exactly', () => {
    const attributes = [
      { k: 'Crew', v: 'Avery' },
      { k: 'Crew ', v: 'Bravo' },
    ]
    const pin = openPin(newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] }), attributes)
    const [name] = pin.handRows()[0].querySelectorAll('input')
    focus(name)
    type(name, 'Crew x')
    expect(pin.now.feature.attributes![1].k).toBe('Crew x')
    type(name, 'Crew ')
    expect(alertText()).toBeNull()
    expect(pin.now.feature.attributes).toEqual(attributes)
    blur(name)
    expect(name.value).toBe('Crew ')
    expect(pin.now.feature.attributes).toEqual(attributes)
  })

  it('a layer field whose own name has a space after it: a name typed by hand joins it, under its exact name', () => {
    // An imported layer's field can be "Crew ".
    const layer = newLayer('Hydrants', { source: FROM_A_FILE, schema: [{ name: 'Crew ', type: 'string' }] })
    for (const typed of ['Crew', 'Crew ', ' Crew']) {
      const pin = openPin(layer)
      const { name, value } = pin.addField()
      focus(name)
      type(name, typed)
      focus(value)
      type(value, 'Avery')
      blur(value)
      expect(pin.now.feature.attributes, JSON.stringify(typed)).toEqual([{ k: 'Crew ', v: 'Avery' }])
      expect(pin.handRows(), JSON.stringify(typed)).toHaveLength(0)
      expect(pin.labels()).toEqual(['Crew '])
      expect(host.querySelector<HTMLInputElement>('.attr-section .attr-row input')!.value).toBe('Avery')
      act(() => root.render(createElement('div')))
    }
  })

  it('a name refused because of another row is taken once that row is removed', () => {
    for (const browser of ['chrome', 'safari'] as const) {
      const pin = openPin(newLayer('Plot survey'), [{ k: 'Crew', v: 'Avery' }])
      const { name } = pin.addField()
      focus(name)
      type(name, 'Crew')
      expect(alertText(), browser).not.toBeNull()
      tap(pin.handRows()[0].querySelector('button')!, browser)
      expect(alertText(), browser).toBeNull()
      expect(pin.now.feature.attributes, browser).toEqual([{ k: 'Crew', v: '' }])
      blur(name)
      expect(name.value, browser).toBe('Crew')
      expect(pin.now.feature.attributes, browser).toEqual([{ k: 'Crew', v: '' }])
      act(() => root.render(createElement('div')))
    }
  })

  it('once its box was left, the sentence about such a name goes when the other row does', () => {
    const pin = openPin(newLayer('Plot survey'), [{ k: 'Crew', v: 'Avery' }])
    const { name } = pin.addField()
    focus(name)
    type(name, 'Crew')
    blur(name)
    expect(alertText()).not.toBeNull()
    tap(pin.handRows()[0].querySelector('button')!, 'chrome')
    expect(alertText()).toBeNull()
    // A refusal that still holds stays: the reserved name.
    const again = openPin(newLayer('Plot survey'), [{ k: 'Crew', v: 'Avery' }])
    const other = again.addField()
    focus(other.name)
    type(other.name, 'Description')
    blur(other.name)
    tap(again.handRows()[0].querySelector('button')!, 'chrome')
    expect(alertText()).toBe(fieldNameProblem('Description'))
  })

  it('a name of only spaces from before says a CSV has no place for its value', () => {
    const pin = openPin(newLayer('Plot survey'), [{ k: ' ', v: 'Kept' }])
    expect(host.querySelector('.attr-section .settings-hint')?.textContent).toBe(
      'A CSV has no place for a value whose field name is only spaces. Give this field a name.',
    )
    expect(pin.now.feature.attributes).toEqual([{ k: ' ', v: 'Kept' }])
  })

  it('a layer field a pin has twice: both values in view, and its box changes only the first', () => {
    // From a file, or from before: a CSV this app wrote with a column per value, say.
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    const pin = openPin(layer, [
      { k: 'Crew', v: 'Avery' },
      { k: 'Crew', v: 'Bravo' },
    ])
    const twice = 'This pin has “Crew” more than once: another app may show only one of them. Rename or remove one.'
    const box = () => host.querySelector<HTMLInputElement>('.attr-section .attr-row input')!
    expect(pin.labels()).toEqual(['Crew'])
    expect(box().value).toBe('Avery')
    const [second] = pin.handRows()
    expect([...second.querySelectorAll('input')].map((i) => i.value)).toEqual(['Crew', 'Bravo'])
    expect(host.querySelector('.attr-section .settings-hint')?.textContent).toBe(twice)
    // Editing the box keeps Bravo.
    type(box(), 'Avery Lee')
    expect(pin.now.feature.attributes).toEqual([
      { k: 'Crew', v: 'Avery Lee' },
      { k: 'Crew', v: 'Bravo' },
    ])
    // Emptying it leaves Bravo, now in the box.
    type(box(), '')
    expect(pin.now.feature.attributes).toEqual([{ k: 'Crew', v: 'Bravo' }])
    expect(box().value).toBe('Bravo')
    expect(pin.handRows()).toHaveLength(0)
    expect(host.querySelector('.attr-section .settings-hint')).toBeNull()
  })

  it('a field of the pin’s own it has twice: both rows, the second saying so; renaming one clears it', () => {
    const pin = openPin(newLayer('Plot survey'), [
      { k: 'Hose m', v: '30' },
      { k: 'Hose m', v: '45' },
    ])
    expect(pin.handRows().map((r) => [...r.querySelectorAll('input')].map((i) => i.value))).toEqual([
      ['Hose m', '30'],
      ['Hose m', '45'],
    ])
    const hints = () => [...host.querySelectorAll('.attr-section .settings-hint')].map((h) => h.textContent)
    expect(hints()).toEqual(['This pin has “Hose m” more than once: another app may show only one of them. Rename or remove one.'])
    const [name] = pin.handRows()[1].querySelectorAll('input')
    focus(name)
    type(name, 'Hose m 2')
    blur(name)
    expect(pin.now.feature.attributes).toEqual([
      { k: 'Hose m', v: '30' },
      { k: 'Hose m 2', v: '45' },
    ])
    expect(hints()).toEqual([])
  })

  it('of two layer fields “Crew ” and “Crew”, a name typed “Crew” goes in “Crew”', () => {
    const layer = newLayer('Hydrants', {
      source: FROM_A_FILE,
      schema: [
        { name: 'Crew ', type: 'string' },
        { name: 'Crew', type: 'string' },
      ],
    })
    const pin = openPin(layer)
    const { name, value } = pin.addField()
    focus(name)
    type(name, 'Crew')
    focus(value)
    type(value, 'Avery')
    blur(value)
    expect(pin.now.feature.attributes).toEqual([{ k: 'Crew', v: 'Avery' }])
  })

  it('a refusal because a layer field had a value goes once that field is emptied', () => {
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    const pin = openPin(layer, [{ k: 'Crew', v: 'Avery' }])
    const { name } = pin.addField()
    focus(name)
    type(name, 'Crew')
    blur(name)
    expect(alertText()).toBe('This pin already has a field called “Crew”. Pick another name.')
    type(host.querySelector<HTMLInputElement>('.attr-section .attr-row input')!, '')
    expect(alertText()).toBeNull()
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

describe('a field that already has one of those names, in a file (docs/avenza-layers.md)', () => {
  /** A pin whose layer has a field `name` holding "Kept", sent as `format` and opened again. */
  async function roundTrip(name: string, format: ExportFormat, opts: { notes?: string; photo?: boolean } = {}) {
    const layer = newLayer('Plot survey', { schema: [{ name, type: 'string' }] })
    const pin: UserFeature = {
      id: 'pin-1',
      kind: 'pin',
      name: 'Hydrant 1',
      notes: opts.notes ?? '',
      color: '#e11d1d',
      coordinates: [-121.3, 51.2],
      layerId: layer.id,
      createdAt: T0,
      updatedAt: T0,
      attributes: [{ k: name, v: 'Kept' }],
    }
    const file = await buildExport(
      { layers: [layer], features: [pin], photos: opts.photo ? new Map([[pin.id, [fakeImage('jpeg', 'hydrant')]]]) : undefined },
      { format, layerIds: [layer.id], includePhotos: !!opts.photo, tracksAsLines: false, docName: 'Plot survey' },
    )
    const back = await parseImportedFile(new File([file.content], file.filename, { type: file.mime }))
    return { notes: back.features[0].notes, attributes: back.features[0].attributes ?? [] }
  }

  it('a CSV keeps the value, under its own name', async () => {
    for (const name of ['Description', 'description', 'pdfmaps_photos']) {
      expect(await roundTrip(name, 'csv'), name).toEqual({ notes: '', attributes: [{ k: name, v: 'Kept' }] })
    }
  })

  it('a KML or KMZ: a “Description” value (any case) becomes the notes of a pin with none, and stays a field beside notes', async () => {
    for (const format of ['kml', 'kmz'] as const) {
      for (const name of ['Description', 'description']) {
        expect(await roundTrip(name, format), `${name} ${format}`).toEqual({ notes: 'Kept', attributes: [] })
      }
      expect(await roundTrip('Description', format, { notes: 'Hydrant leaks' })).toEqual({
        notes: 'Hydrant leaks',
        attributes: [{ k: 'Description', v: 'Kept' }],
      })
    }
  })

  it('a KML or KMZ: a “pdfmaps_photos” value is lost, unless the pin’s photos go with it in a KMZ', async () => {
    expect(await roundTrip('pdfmaps_photos', 'kml')).toEqual({ notes: '', attributes: [] })
    expect(await roundTrip('pdfmaps_photos', 'kmz')).toEqual({ notes: '', attributes: [] })
    expect((await roundTrip('pdfmaps_photos', 'kmz', { photo: true })).attributes).toEqual([{ k: 'pdfmaps_photos', v: 'Kept' }])
  })
})

describe('a CSV of names that differ only by spaces around them', () => {
  const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
  const pin = (id: string, attributes: UserFeature['attributes']): UserFeature => ({
    id,
    kind: 'pin',
    name: id,
    notes: '',
    color: '#e11d1d',
    coordinates: [-121.3, 51.2],
    layerId: layer.id,
    createdAt: T0,
    updatedAt: T0,
    attributes,
  })
  const csv = async (features: UserFeature[]) => {
    const file = await buildExport(
      { layers: [layer], features },
      { format: 'csv', layerIds: [layer.id], includePhotos: false, tracksAsLines: false, docName: 'Plot survey' },
    )
    const [header, ...rows] = parseCsv(file.content as string)
    const cells = (name: string) => rows.map((r) => r[header.indexOf(name)])
    return { header: header.slice(9), rows: rows.map((r) => r.slice(9)), cells }
  }

  it('two values on one pin: each name keeps its column, and both values are in the file', async () => {
    const out = await csv([pin('Pin 1', [{ k: 'Crew', v: 'Avery' }, { k: 'Crew ', v: 'Bravo' }]), pin('Pin 2', [{ k: 'Crew', v: 'Charlie' }])])
    expect(out.header).toEqual(['Crew', 'Crew '])
    expect(out.rows).toEqual([
      ['Avery', 'Bravo'],
      ['Charlie', ''],
    ])
  })

  it('a value of only spaces doesn’t win over a real one', async () => {
    const out = await csv([pin('Pin 1', [{ k: 'Crew ', v: ' ' }, { k: 'Crew', v: 'Avery' }])])
    expect(out.header).toEqual(['Crew'])
    expect(out.rows).toEqual([['Avery']])
  })

  it('a name a pin has twice, with two values: a column for each', async () => {
    const out = await csv([pin('Pin 1', [{ k: 'Hose m', v: '30' }, { k: 'Hose m', v: '45' }])])
    expect(out.header).toEqual(['Crew', 'Hose m', 'Hose m'])
    expect(out.rows).toEqual([['', '30', '45']])
  })

  it('a layer field named “Crew ” and its value make one “Crew” column', async () => {
    const spaced = newLayer('Hydrants', { schema: [{ name: 'Crew ', type: 'string' }] })
    const file = await buildExport(
      { layers: [spaced], features: [{ ...pin('Pin 1', [{ k: 'Crew ', v: 'Bravo' }]), layerId: spaced.id }] },
      { format: 'csv', layerIds: [spaced.id], includePhotos: false, tracksAsLines: false, docName: 'Hydrants' },
    )
    const [header, row] = parseCsv(file.content as string)
    expect(header.slice(9)).toEqual(['Crew'])
    expect(row.slice(9)).toEqual(['Bravo'])
  })
})

describe('a name a pin has twice, in a KML or KMZ', () => {
  it('both values travel and arrive, for a layer field and for a field of the pin’s own', async () => {
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    const attributes = [
      { k: 'Crew', v: 'Avery' },
      { k: 'Crew', v: 'Bravo' },
      { k: 'Hose m', v: '30' },
      { k: 'Hose m', v: '45' },
    ]
    const pin: UserFeature = {
      id: 'Pin 1',
      kind: 'pin',
      name: 'Pin 1',
      notes: '',
      color: '#e11d1d',
      coordinates: [-121.3, 51.2],
      layerId: layer.id,
      createdAt: T0,
      updatedAt: T0,
      attributes,
    }
    for (const format of ['kml', 'kmz'] as const) {
      const file = await buildExport(
        { layers: [layer], features: [pin] },
        { format, layerIds: [layer.id], includePhotos: false, tracksAsLines: false, docName: 'Plot survey' },
      )
      const back = await parseImportedFile(new File([file.content], file.filename, { type: file.mime }))
      expect(back.features[0].attributes, format).toEqual([
        { k: 'Crew', v: 'Avery' },
        { k: 'Crew', v: 'Bravo' },
        { k: 'Hose m', v: '30' },
        { k: 'Hose m', v: '45' },
      ])
      expect(back.layers[0].schema.map((f) => f.name), format).toEqual(['Crew'])
    }
  })

  it('a KML from another app with a name twice: both values arrive; the same value twice is one', () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document>
  <Schema id="s0"><SimpleField type="string" name="Crew"/></Schema>
  <Folder><name>Hydrants</name>
    <Placemark><name>Hydrant 1</name>
      <ExtendedData>
        <SchemaData schemaUrl="#s0"><SimpleData name="Crew">Avery</SimpleData></SchemaData>
        <Data name="Crew"><value>Bravo</value></Data>
        <Data name="Hose m"><value>30</value></Data>
        <Data name="Hose m"><value>45</value></Data>
        <Data name="Pump"><value>Mk3</value></Data>
        <Data name="Pump"><value>Mk3</value></Data>
      </ExtendedData>
      <Point><coordinates>-121.3,51.2</coordinates></Point>
    </Placemark>
  </Folder>
</Document></kml>`
    const r = parseKmlBytes(strToU8(kml), { fileName: 'Hydrants.kml', format: 'kml' })
    expect(r.features[0].attributes).toEqual([
      { k: 'Crew', v: 'Avery' },
      { k: 'Crew', v: 'Bravo' },
      { k: 'Hose m', v: '30' },
      { k: 'Hose m', v: '45' },
      { k: 'Pump', v: 'Mk3' },
    ])
  })
})

describe('a CSV column with no header', () => {
  it('keeps its values, under “Column” and its place', () => {
    const r = parseCsvText(['Name,Latitude,Longitude,,Crew,', 'P,51.2,-121.3,A,Avery,B', 'Q,51.3,-121.4,,Bravo,'].join('\n'), {
      fileName: 'points.csv',
    })
    expect(r.features.map((f) => f.attributes)).toEqual([
      [
        { k: 'Column 4', v: 'A' },
        { k: 'Crew', v: 'Avery' },
        { k: 'Column 6', v: 'B' },
      ],
      [{ k: 'Crew', v: 'Bravo' }],
    ])
    expect(r.layers[0].schema.map((f) => f.name)).toEqual(['Column 4', 'Crew', 'Column 6'])
  })

  it('an empty column with no header (a trailing comma) makes no field', () => {
    const r = parseCsvText(['Name,Latitude,Longitude,Crew,', 'P,51.2,-121.3,Avery,', 'Q,51.3,-121.4,Bravo,'].join('\n'), {
      fileName: 'points.csv',
    })
    expect(r.layers[0].schema.map((f) => f.name)).toEqual(['Crew'])
    expect(r.features.map((f) => f.attributes)).toEqual([[{ k: 'Crew', v: 'Avery' }], [{ k: 'Crew', v: 'Bravo' }]])
  })

  it('a column really headed “Column 4” keeps that name; the one with none gets “(2)”', () => {
    const r = parseCsvText(['Name,Latitude,Longitude,,Column 4', 'P,51.2,-121.3,A,B'].join('\n'), { fileName: 'points.csv' })
    expect(r.features[0].attributes).toEqual([
      { k: 'Column 4 (2)', v: 'A' },
      { k: 'Column 4', v: 'B' },
    ])
  })
})

describe('a CSV with a column name more than once, opened here', () => {
  const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
  const pin = (attributes: UserFeature['attributes']): UserFeature => ({
    id: 'Pin 1',
    kind: 'pin',
    name: 'Pin 1',
    notes: '',
    color: '#e11d1d',
    coordinates: [-121.3, 51.2],
    layerId: layer.id,
    createdAt: T0,
    updatedAt: T0,
    attributes,
  })
  const roundTrip = async (attributes: UserFeature['attributes']) => {
    const file = await buildExport(
      { layers: [layer], features: [pin(attributes)] },
      { format: 'csv', layerIds: [layer.id], includePhotos: false, tracksAsLines: false, docName: 'Plot survey' },
    )
    return parseImportedFile(new File([file.content], file.filename, { type: file.mime }))
  }

  it('each value arrives in a field of its own: “Crew”, then “Crew (2)”', async () => {
    for (const attributes of [
      [{ k: 'Crew', v: 'Avery' }, { k: 'Crew', v: 'Bravo' }],
      [{ k: 'Crew', v: 'Avery' }, { k: 'Crew ', v: 'Bravo' }],
    ]) {
      const back = await roundTrip(attributes)
      const label = JSON.stringify(attributes)
      expect(back.features[0].attributes, label).toEqual([
        { k: 'Crew', v: 'Avery' },
        { k: 'Crew (2)', v: 'Bravo' },
      ])
      expect(back.layers[0].schema.map((f) => f.name), label).toEqual(['Crew', 'Crew (2)'])
    }
  })

  it('a third, and a name already called “Crew (2)”, are kept apart too', () => {
    const r = parseCsvText(['Name,Latitude,Longitude,Crew,Crew (2),Crew,Crew', 'P,51.2,-121.3,A,B,C,D'].join('\n'), {
      fileName: 'crews.csv',
    })
    expect(r.features[0].attributes).toEqual([
      { k: 'Crew', v: 'A' },
      { k: 'Crew (2)', v: 'B' },
      { k: 'Crew (3)', v: 'C' },
      { k: 'Crew (4)', v: 'D' },
    ])
  })
})

describe('a CSV of fields stored before names were trimmed', () => {
  it('“Crew ” and “Crew” are one column (another app shows every column it gets), and the value in either comes back', async () => {
    const layer = newLayer('Plot survey', { schema: [{ name: 'Crew', type: 'string' }] })
    const pin = (id: string, attributes: UserFeature['attributes']): UserFeature => ({
      id,
      kind: 'pin',
      name: id,
      notes: '',
      color: '#e11d1d',
      coordinates: [-121.3, 51.2],
      layerId: layer.id,
      createdAt: T0,
      updatedAt: T0,
      attributes,
    })
    const features = [
      pin('Pin 1', [{ k: 'Crew', v: '' }, { k: 'Crew ', v: 'Bravo' }]),
      pin('Pin 2', [{ k: ' Crew', v: 'Avery' }, { k: 'Crew', v: '' }]),
      pin('Pin 3', [{ k: 'Crew', v: 'Charlie' }]),
    ]
    const file = await buildExport(
      { layers: [layer], features },
      { format: 'csv', layerIds: [layer.id], includePhotos: false, tracksAsLines: false, docName: 'Plot survey' },
    )
    const [header, ...rows] = parseCsv(file.content as string)
    expect(header.filter((h) => h.trim() === 'Crew')).toEqual(['Crew'])
    const crew = header.indexOf('Crew')
    expect(rows.map((r) => r[crew])).toEqual(['Bravo', 'Avery', 'Charlie'])
    const back = await parseImportedFile(new File([file.content], file.filename, { type: file.mime }))
    expect(back.features.map((f) => [f.name, f.attributes])).toEqual([
      ['Pin 1', [{ k: 'Crew', v: 'Bravo' }]],
      ['Pin 2', [{ k: 'Crew', v: 'Avery' }]],
      ['Pin 3', [{ k: 'Crew', v: 'Charlie' }]],
    ])
  })
})
