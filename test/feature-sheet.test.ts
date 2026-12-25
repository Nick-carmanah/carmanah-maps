import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import FeatureSheet, { type FeatureSheetProps } from '../src/components/FeatureSheet'
import type { UserFeature } from '../src/lib/features'
import { newLayer, type Layer } from '../src/lib/layers'

/**
 * The pin sheet as first drawn (server rendering: no browser needed). What a
 * tap does (Edit, Done, Copy) is checked by hand in a browser; these tests
 * hold the parts other code relies on: read first, the form for a new
 * feature, and a read-only sheet with nothing to edit. All values invented.
 */

// The real hook subscribes to the settings store, which React's server
// renderer can't do; the settings themselves are the real ones.
vi.mock('../src/hooks/useUnitSettings', async () => {
  const { getUnitSettings } = await import('../src/lib/units')
  return { useUnitSettings: () => getUnitSettings() }
})

const layer: Layer = {
  ...newLayer('Test clinics'),
  id: 'l1',
  schema: [
    { name: 'Type', type: 'string' },
    { name: 'Phone', type: 'string' },
    { name: 'Fax', type: 'string' },
    { name: 'Hours', type: 'string' },
  ],
}

const clinic: UserFeature = {
  id: 'f1',
  kind: 'pin',
  name: 'Test Clinic A',
  notes: 'Open 0830-1630\nPhone 250-555-0142\nHelipad 51 21.012N 125 12.006W',
  color: '#e11d1d',
  coordinates: [-125.2001, 51.3502, 348],
  layerId: 'l1',
  attributes: [
    { k: 'Type', v: 'Clinic' },
    { k: 'Phone', v: '2505550143' },
    { k: 'Fax', v: '' },
    { k: 'Hours', v: '0830-1630' },
  ],
  createdAt: 0,
  updatedAt: 0,
}

const nothing = () => {}
const editable: FeatureSheetProps = {
  feature: clinic,
  layers: [layer],
  photos: [],
  onClose: nothing,
  onNavigate: nothing,
  onEnsureLayer: () => 'l1',
  onChange: nothing,
  onDelete: nothing,
  onAddPhotos: nothing,
  onDeletePhoto: nothing,
}

const draw = (props: FeatureSheetProps) => renderToStaticMarkup(createElement(FeatureSheet, props))
const buttons = (html: string) =>
  [...html.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1].replace(/<[^>]+>/g, '').trim())
const links = (html: string) => [...html.matchAll(/<a [^>]*href="([^"]+)"/g)].map((m) => m[1])

describe('FeatureSheet', () => {
  it('opens to read: notes as text, phone numbers as links, no form', () => {
    const html = draw(editable)
    expect(html).not.toContain('<textarea')
    expect(html).not.toContain('<input')
    expect(html).toContain('Test Clinic A')
    expect(html).toContain('Open 0830-1630')
    // The number in the notes, and the one in the "Phone" field.
    expect(links(html)).toEqual(['tel:+12505550142', 'tel:+12505550143'])
    expect(buttons(html)).toEqual(
      expect.arrayContaining(['✎ Edit', 'Close', '⧉ Copy', '🧭 Navigate', 'Delete']),
    )
  })

  it('lists the attributes that have a value', () => {
    const html = draw(editable)
    expect(html).toContain('<dt>Type</dt>')
    expect(html).toContain('<dt>Hours</dt>')
    expect(html).not.toContain('<dt>Fax</dt>')
  })

  it('marks a recorded elevation as recorded', () => {
    expect(draw(editable)).toContain('recorded elev 348 m')
    const flat = { ...clinic, coordinates: [-125.2001, 51.3502] }
    expect(draw({ ...editable, feature: flat })).not.toContain('recorded elev')
  })

  it('opens the form for a feature just made', () => {
    const html = draw({ ...editable, startInEdit: true })
    expect(html).toContain('<textarea')
    expect(html).toContain('value="Test Clinic A"')
    expect(buttons(html)).toContain('Done')
    expect(buttons(html)).not.toContain('✎ Edit')
    expect(links(html)).toEqual([])
  })

  it('read-only: the read view with nothing that edits, plus the extra line and buttons', () => {
    const html = draw({
      readOnly: true,
      feature: clinic,
      layers: [],
      photos: [],
      onClose: nothing,
      onNavigate: nothing,
      actions: createElement('button', { className: 'btn' }, 'Report a change'),
      footer: 'Built-in layer, checked 2026-11',
    })
    expect(html).not.toContain('<textarea')
    expect(html).not.toContain('<input')
    const shown = buttons(html)
    expect(shown).not.toContain('✎ Edit')
    expect(shown).not.toContain('Delete')
    expect(shown).toEqual(expect.arrayContaining(['Close', '🧭 Navigate', 'Report a change']))
    // The extra line is the sheet's last child, under the part that scrolls,
    // so it stays in view however long the notes are.
    expect(html.endsWith('<div class="read-footer">Built-in layer, checked 2026-11</div></div>')).toBe(true)
    expect(links(html)).toEqual(['tel:+12505550142', 'tel:+12505550143'])
    // Fields show without the layer's schema too.
    expect(html).toContain('<dt>Type</dt>')
  })

  it('read-only wins over startInEdit, and needs no Navigate', () => {
    const props = { readOnly: true, startInEdit: true, feature: clinic, layers: [], photos: [], onClose: nothing }
    const html = draw(props as FeatureSheetProps)
    expect(html).not.toContain('<textarea')
    expect(buttons(html)).not.toContain('🧭 Navigate')
    expect(buttons(html)).toContain('Close')
  })
})
