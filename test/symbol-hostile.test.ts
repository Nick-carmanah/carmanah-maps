// @vitest-environment jsdom
/**
 * A file must not be able to break the app through a pin's symbol.
 *
 * Every plain object answers to names nobody wrote in it ("__proto__",
 * "constructor", "toString"…). An icon, a symbol or a colour word with such a
 * name, looked up in a plain table, came back as an object or a function,
 * and the lists then threw while drawing: with one crafted placemark the
 * whole app went off the screen, every time its row was shown.
 *
 * Held here, for each such input, through import and through what the
 * components call:
 *
 * - a lookup keyed by text from a file gives one of our own strings or nothing;
 * - what a pin is drawn with is text or undefined, whatever the pin holds;
 * - nothing the lists and the pin sheet call throws, for any value at all;
 * - and if drawing a picture throws anyway, that pin shows a plain pin and
 *   everything around it stays on the screen.
 *
 * Every name, place and value is made up.
 */
import 'fake-indexeddb/auto'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { strToU8 } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FeatureIcon from '../src/components/FeatureIcon'
import SymbolBoundary from '../src/components/SymbolBoundary'
import SymbolField from '../src/components/SymbolField'
import SymbolIcon from '../src/components/SymbolIcon'
import { avenzaIconSymbol, displaySymbol } from '../src/lib/avenza-icons'
import { featuresToCsv, featuresToGpx, featuresToKml, type ExportInput, type ExportOptions } from '../src/lib/export'
import { FIRE_SYMBOLS, featuresToGeoJSON, type UserFeature } from '../src/lib/features'
import { parseCsvText, parseGpxBytes, parseImportedFile } from '../src/lib/importers'
import { mimeFromName, parseKmlBytes } from '../src/lib/kml'
import { visibleStyledFeatures } from '../src/lib/layers'
import { isObjectMemberName, own } from '../src/lib/own'
import { qrSendFormatFor } from '../src/lib/qr/send'
import {
  fieldSymbol,
  fieldSymbolFromName,
  isDrawableSymbol,
  isFieldSymbol,
  isFirstSetSymbol,
  isImportedIcon,
  isKnownSymbol,
  isSymbolKeyShaped,
  isUnknownSymbol,
  nwcgSymbol,
  nwcgSymbolFromName,
  symbolChoice,
  symbolLabel,
  symbolLayer,
} from '../src/lib/symbol-set'
import { colorFromIconName, sharedSymbolKey, symbolChoicePatch, symbolFromText, symbolKeyFromName } from '../src/lib/symbols'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const draw = vi.hoisted(() => ({ breakOn: '' }))
// The real drawing, except that one symbol can be made to throw (last test).
vi.mock('../src/lib/symbol-set/draw', async (original) => {
  const real = await original<typeof import('../src/lib/symbol-set/draw')>()
  return {
    ...real,
    symbolSvg: (key: string) => {
      if (key === draw.breakOn) throw new Error('made-up drawing failure')
      return real.symbolSvg(key)
    },
  }
})

/** Names every plain object answers to, in the spellings a file might use. */
const OBJECT_NAMES = [
  '__proto__',
  'constructor',
  'toString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  'toLocaleString',
  '__defineGetter__',
  '__lookupSetter__',
  '__PROTO__',
  'Constructor',
  'CONSTRUCTOR',
  'tostring',
  'valueof',
]

/** Values a pin's fields could hold if a file or the store gave us something that isn't text. */
const NOT_TEXT: unknown[] = [{}, [], ['hotspot'], 7, 0, true, false, null, undefined, Object.prototype, () => 'hotspot', Symbol.iterator]

const COLOR = /^#[0-9a-f]{6}$/

const pin = (p: Record<string, unknown> = {}): UserFeature =>
  ({
    id: 'p1',
    kind: 'pin',
    name: 'Made-up pin',
    notes: '',
    color: '#3b82f6',
    coordinates: [-121.3, 51.2],
    layerId: 'l1',
    createdAt: 0,
    updatedAt: 0,
    ...p,
  }) as UserFeature

const optionsFor = (input: ExportInput, format: ExportOptions['format']): ExportOptions => ({
  format,
  layerIds: input.layers.map((l) => l.id),
  includePhotos: false,
  tracksAsLines: false,
  docName: 'Made-up export',
})

/** Draw the three places a pin's symbol is shown in a list or a sheet. Throws if any of them does. */
function drawEverywhere(feature: UserFeature): string {
  return (
    renderToStaticMarkup(createElement(FeatureIcon, { feature })) +
    renderToStaticMarkup(createElement(SymbolField, { feature, onPick() {} })) +
    renderToStaticMarkup(createElement(SymbolIcon, { symbol: displaySymbol(feature), color: feature.color }))
  )
}

describe('looking a name from a file up in a table', () => {
  it('finds what is written in the table, and nothing a plain object merely answers to', () => {
    const table = { firstaid: 'medical', red: '#e11d1d' }
    expect(own(table, 'firstaid')).toBe('medical')
    expect(own(table, 'red')).toBe('#e11d1d')
    for (const name of OBJECT_NAMES) expect(own(table, name), name).toBeUndefined()
    for (const key of NOT_TEXT) expect(own(table, key), String(key)).toBeUndefined()
    expect(isObjectMemberName('constructor')).toBe(true)
    expect(isObjectMemberName('__proto__')).toBe(true)
    expect(isObjectMemberName('hotspot')).toBe(false)
  })

  it('an Avenza icon with such a name stands for no symbol', () => {
    for (const name of OBJECT_NAMES) {
      for (const base of ['http://www.avenza.com/pdfmaps_icons/', 'http://download.avenza.com/images/pdfmaps_icons/']) {
        const symbol = avenzaIconSymbol(`${base}${name}.png`)
        expect(symbol, `${base}${name}.png`).toBeUndefined()
      }
    }
    // The real one still does.
    expect(avenzaIconSymbol('http://download.avenza.com/images/pdfmaps_icons/FirstAid.png')).toBe('medical')
    for (const href of NOT_TEXT) expect(avenzaIconSymbol(href as never), String(href)).toBeUndefined()
  })

  it('an icon with such a name names no colour', () => {
    for (const name of OBJECT_NAMES) {
      expect(colorFromIconName(`http://maps.example.org/${name}.png`), name).toBeUndefined()
      expect(colorFromIconName(`${name}_pin.png`), name).toBeUndefined()
      // A colour word beside it is still found, and is a colour.
      expect(colorFromIconName(`red-${name}.png`), name).toBe('#e11d1d')
    }
    for (const href of NOT_TEXT) expect(colorFromIconName(href as never), String(href)).toBeUndefined()
  })

  it('a file with such an extension is just a file', () => {
    for (const name of OBJECT_NAMES) expect(mimeFromName(`files/icon.${name}`), name).toBe('application/octet-stream')
    expect(mimeFromName('files/icon.PNG')).toBe('image/png')
  })

  it('the old symbol table answers to symbol keys only', () => {
    expect(FIRE_SYMBOLS.hotspot.label).toBe('Hotspot')
    for (const name of OBJECT_NAMES) expect(FIRE_SYMBOLS[name], name).toBeUndefined()
    expect(FIRE_SYMBOLS['drone-launch']).toBeUndefined()
  })

  it('such a name is never a symbol key, known or from a newer version', () => {
    // "constructor" is the one that is otherwise the very shape of a key.
    expect(/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test('constructor')).toBe(true)
    for (const name of OBJECT_NAMES) {
      // (In lower case, "tostring" is a name no object answers to: a harmless
      // word, kept like any other unknown key from a file of ours.)
      const member = name in Object.prototype
      expect(isSymbolKeyShaped(name), name).toBe(!member && /^[a-z]+$/.test(name))
      expect(symbolFromText(name, true), name).toBe(isSymbolKeyShaped(name) ? name : undefined)
      if (!member) continue
      expect(isUnknownSymbol(name), name).toBe(false)
      expect(isKnownSymbol(name), name).toBe(false)
      expect(isDrawableSymbol(name), name).toBe(false)
      expect(symbolKeyFromName(name), name).toBeUndefined()
      expect(symbolKeyFromName(`files/${name}.png`), name).toBeUndefined()
      expect(symbolFromText(name, false), name).toBeUndefined()
      expect(fieldSymbolFromName(name), name).toBeUndefined()
      expect(nwcgSymbolFromName(name), name).toBeUndefined()
      expect(symbolChoice(name), name).toBeUndefined()
      expect(symbolLayer(name), name).toBeUndefined()
    }
  })
})

describe('a crafted file, through import', () => {
  const ICONS = [
    'http://www.avenza.com/pdfmaps_icons/__proto__.png',
    'http://download.avenza.com/images/pdfmaps_icons/constructor.png',
    'http://www.avenza.com/pdfmaps_icons/toString.png',
    'http://maps.example.org/icons/constructor.png',
    'http://maps.example.org/icons/__proto__.png',
    'http://maps.example.org/icons/hasOwnProperty.png',
    'files/constructor.png',
    'files/__proto__.png',
    'constructor',
    '__proto__',
  ]
  const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:carmanah="https://carmanahwildfire.com/ns/maps/1">
<Document><name>Crafted</name>
<ExtendedData>
  <carmanah:feature ref="m1" sym="constructor" color="constructor"/>
  <carmanah:feature ref="m2" symbol="constructor" color="__proto__"/>
  <carmanah:feature ref="m3" sym="__proto__" color="#3b82f6"/>
  <carmanah:layer ref="L1" sym="constructor"/>
</ExtendedData>
<Folder id="L1"><name>Crafted layer</name>
${ICONS.map(
  (href, i) =>
    `<Placemark><name>Icon ${i}</name><Style><IconStyle><Icon><href>${href}</href></Icon></IconStyle></Style>` +
    `<Point><coordinates>-121.${i + 1},51.2</coordinates></Point></Placemark>`,
).join('\n')}
<Placemark id="m1"><name>Meta 1</name><Point><coordinates>-121.3,51.21</coordinates></Point></Placemark>
<Placemark id="m2"><name>Meta 2</name><Point><coordinates>-121.3,51.22</coordinates></Point></Placemark>
<Placemark id="m3"><name>Meta 3</name><Point><coordinates>-121.3,51.23</coordinates></Point></Placemark>
</Folder>
</Document></kml>`

  it('KML: every pin comes in as a plain pin with a real colour, and draws', () => {
    const result = parseKmlBytes(strToU8(KML), { fileName: 'crafted.kml', format: 'kml' })
    expect(result.features).toHaveLength(ICONS.length + 3)
    expect(result.layers[0].style.symbol).toBeUndefined()
    for (const f of result.features) {
      expect(typeof f.color, f.name).toBe('string')
      expect(f.color, f.name).toMatch(COLOR)
      expect(f.symbol, f.name).toBeUndefined()
      expect(f.symbolIcon, f.name).toBeUndefined()
      // What the lists, the sheet and the map draw from: text or nothing.
      expect(displaySymbol(f), f.name).toBeUndefined()
      expect(symbolLabel(displaySymbol(f)), f.name).toBe('')
      expect(isImportedIcon(displaySymbol(f)), f.name).toBe(false)
      expect(sharedSymbolKey(f), f.name).toBe('')
      expect(drawEverywhere(f), f.name).toContain('symbol-icon')
    }
    // The map's own data and the printed map's.
    for (const g of featuresToGeoJSON(result.features).features) expect(g.properties?.symbol).toBe('')
    for (const { style } of visibleStyledFeatures(result.layers, result.features)) {
      expect(style.symbol).toBeUndefined()
      expect(style.color).toMatch(COLOR)
    }
    // And nothing of it is passed on as a symbol.
    const model: ExportInput = { layers: result.layers, features: result.features }
    expect(featuresToKml(model, optionsFor(model, 'kml'))).not.toMatch(/\bsym(bol)?="/)
    expect(featuresToGpx(model, optionsFor(model, 'gpx'))).not.toContain('<sym>')
    for (const row of featuresToCsv(model, optionsFor(model, 'csv')).trim().split(/\r?\n/).slice(1)) {
      expect(row.split(',')[6], row).toBe('')
    }
    expect(qrSendFormatFor([...result.features, ...result.layers.map((l) => l.style)])).toBe('kml')
  })

  it('GPX and CSV that say they are from this app: such a name is still no symbol', () => {
    for (const name of ['constructor', '__proto__', 'toString', 'valueOf']) {
      const gpx = `<?xml version="1.0"?><gpx version="1.1" creator="Carmanah Maps" xmlns="http://www.topografix.com/GPX/1/1">
<wpt lat="51.2" lon="-121.3"><name>Crafted</name><sym>${name}</sym></wpt></gpx>`
      const f = parseGpxBytes(strToU8(gpx), { fileName: 'crafted.gpx' }).features[0]
      expect(f.symbol, name).toBeUndefined()
      expect(drawEverywhere(f), name).toContain('symbol-icon')

      const csv = `Name,Latitude,Longitude,Altitude,Description,Layer,Symbol,Color,Created\nCrafted,51.2,-121.3,,,,${name},${name},\n`
      const row = parseCsvText(csv, { fileName: 'crafted.csv' }).features[0]
      expect(row.symbol, name).toBeUndefined()
      expect(row.color, name).toMatch(COLOR)
      expect(drawEverywhere(row), name).toContain('symbol-icon')
    }
  })

  it('GeoJSON: a "marker-symbol" or "sym" that is not text is no symbol, and the file still imports', async () => {
    const values: unknown[] = [7, 0, true, {}, [], ['hotspot'], { toString: 'x' }, null, 'constructor', '__proto__']
    const data = {
      type: 'FeatureCollection',
      features: values.flatMap((value, i) => [
        { type: 'Feature', properties: { name: `Marker ${i}`, 'marker-symbol': value }, geometry: { type: 'Point', coordinates: [-121.3, 51.2] } },
        { type: 'Feature', properties: { name: `Sym ${i}`, sym: value, 'marker-color': value }, geometry: { type: 'Point', coordinates: [-121.3, 51.2] } },
      ]),
    }
    const result = await parseImportedFile(new File([JSON.stringify(data)], 'crafted.geojson'))
    expect(result.features).toHaveLength(values.length * 2)
    for (const f of result.features) {
      expect(f.symbol, f.name).toBeUndefined()
      expect(f.color, f.name).toMatch(COLOR)
      expect(drawEverywhere(f), f.name).toContain('symbol-icon')
    }
    // Text that names one of ours still does.
    const named = await parseImportedFile(
      new File(
        [
          JSON.stringify({
            type: 'Feature',
            properties: { name: 'Named', 'marker-symbol': 'Wasp nest' },
            geometry: { type: 'Point', coordinates: [-121.3, 51.2] },
          }),
        ],
        'named.geojson',
      ),
    )
    expect(named.features[0].symbol).toBe('wasp-nest')
  })
})

describe('a pin that holds something that is not text', () => {
  it('none of the symbol functions throws, and each says "no symbol"', () => {
    for (const value of NOT_TEXT) {
      const v = value as never
      const label = String(value)
      expect(fieldSymbol(v), label).toBeUndefined()
      expect(nwcgSymbol(v), label).toBeUndefined()
      expect(isFieldSymbol(v), label).toBe(false)
      expect(isFirstSetSymbol(v), label).toBe(false)
      expect(isImportedIcon(v), label).toBe(false)
      expect(isKnownSymbol(v), label).toBe(false)
      expect(isDrawableSymbol(v), label).toBe(false)
      expect(isSymbolKeyShaped(v), label).toBe(false)
      expect(isUnknownSymbol(v), label).toBe(false)
      expect(symbolLabel(v), label).toBe('')
      expect(symbolLayer(v), label).toBeUndefined()
      expect(symbolChoice(v), label).toBeUndefined()
      expect(symbolKeyFromName(v), label).toBeUndefined()
      expect(symbolFromText(v, true), label).toBeUndefined()
      expect(fieldSymbolFromName(v), label).toBeUndefined()
      expect(nwcgSymbolFromName(v), label).toBeUndefined()
    }
  })

  it('is drawn as a plain pin in every list and sheet, and goes out as a plain pin', () => {
    for (const value of NOT_TEXT) {
      for (const field of ['symbol', 'symbolIcon', 'iconHref']) {
        const f = pin({ [field]: value })
        const label = `${field}: ${String(value)}`
        expect(displaySymbol(f), label).toBeUndefined()
        expect(sharedSymbolKey(f), label).toBe('')
        expect(featuresToGeoJSON([f]).features[0].properties?.symbol, label).toBe('')
        expect(drawEverywhere(f), label).toContain('symbol-icon')
        // Choosing a symbol for it works, and leaves text behind.
        expect(displaySymbol({ ...f, ...symbolChoicePatch(f, 'hotspot') }), label).toBe('hotspot')
        expect(displaySymbol({ ...f, ...symbolChoicePatch(f, '') }), label).toBeUndefined()
      }
      // A colour that isn't one: the plain pin is drawn in the default.
      expect(renderToStaticMarkup(createElement(SymbolIcon, { color: value as never })), String(value)).toContain('symbol-icon')
    }
    // An unknown key with a picture that isn't text: a plain pin, not a throw.
    expect(displaySymbol(pin({ symbol: 'drone-launch', symbolIcon: {} }))).toBeUndefined()
    expect(displaySymbol(pin({ symbol: 'drone-launch', symbolIcon: 'icon-77' }))).toBe('icon-77')
  })
})

describe('if drawing a pin’s picture throws anyway', () => {
  let host: HTMLElement
  let root: Root
  let errors: ReturnType<typeof vi.spyOn>
  let warnings: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    // React reports what a boundary caught; the boundary says so as well.
    errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})
    host = document.body.appendChild(document.createElement('div'))
    root = createRoot(host)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    host.remove()
    draw.breakOn = ''
    errors.mockRestore()
    warnings.mockRestore()
  })

  function Throws({ when }: { when: boolean }) {
    if (when) throw new Error('made-up drawing failure')
    return createElement('span', { className: 'drawn' }, 'drawn')
  }

  it('the boundary shows its fallback in place of what threw, and tries again for the next pin', async () => {
    const show = (when: boolean, watch: string) =>
      act(() =>
        root.render(
          createElement(
            'div',
            null,
            createElement('p', { className: 'around' }, 'the rest of the app'),
            createElement(SymbolBoundary, {
              watch,
              fallback: createElement('span', { className: 'fallback' }, 'plain'),
              children: createElement(Throws, { when }),
            }),
          ),
        ),
      )
    await show(true, 'bad pin')
    expect(host.querySelector('.around')!.textContent).toBe('the rest of the app')
    expect(host.querySelector('.fallback')).not.toBeNull()
    expect(host.querySelector('.drawn')).toBeNull()
    expect(warnings).toHaveBeenCalled()
    // The same pin stays a plain pin; another pin in that place is drawn.
    await show(false, 'bad pin')
    expect(host.querySelector('.fallback')).not.toBeNull()
    await show(false, 'next pin')
    expect(host.querySelector('.drawn')).not.toBeNull()
    expect(host.querySelector('.fallback')).toBeNull()
  })

  it('a list of pins: the one that cannot be drawn is a plain pin, the others and the list stay', async () => {
    draw.breakOn = 'wasp-nest'
    const pins = [
      pin({ id: 'a', name: 'Hotspot 1', symbol: 'hotspot' }),
      pin({ id: 'b', name: 'Nest 1', symbol: 'wasp-nest', color: '#22c55e' }),
      pin({ id: 'c', name: 'Bridge 1', symbol: 'bridge' }),
    ]
    await act(() =>
      root.render(
        createElement(
          'ul',
          null,
          pins.map((feature) => createElement('li', { key: feature.id, 'data-id': feature.id }, createElement(FeatureIcon, { feature }), feature.name)),
        ),
      ),
    )
    const rows = [...host.querySelectorAll('li')]
    expect(rows.map((li) => li.textContent)).toEqual(['Hotspot 1', 'Nest 1', 'Bridge 1'])
    const picture = (id: string) => host.querySelector(`li[data-id="${id}"] .symbol-icon`)!.innerHTML
    // The two good ones are their symbols; the bad one is the plain pin in its own colour.
    expect(picture('a')).toBe(picture('a')) // drawn at all
    expect(picture('a')).not.toContain('#22c55e')
    expect(picture('c')).not.toBe(picture('a'))
    expect(picture('b')).toContain('<circle')
    expect(picture('b')).toContain('#22c55e')
  })

  it('a pin whose own data throws when read: its icon and its form fall back, each on its own', async () => {
    const poisoned = pin({ id: 'x', name: 'Poisoned' })
    Object.defineProperty(poisoned, 'symbol', {
      enumerable: true,
      get() {
        throw new Error('made-up read failure')
      },
    })
    await act(() =>
      root.render(
        createElement(
          'div',
          null,
          createElement('p', { className: 'around' }, 'the rest of the sheet'),
          createElement(FeatureIcon, { feature: poisoned }),
          createElement(SymbolField, { feature: poisoned, onPick() {} }),
        ),
      ),
    )
    expect(host.querySelector('.around')!.textContent).toBe('the rest of the sheet')
    expect(host.querySelector('.kind-icon .symbol-icon')!.innerHTML).toContain('<circle')
    expect(host.querySelector('.symbol-note')!.textContent).toMatch(/can’t be shown/)
    expect(host.querySelector('.symbol-field')).toBeNull()
  })
})
