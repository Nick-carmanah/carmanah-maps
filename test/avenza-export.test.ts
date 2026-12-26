// @vitest-environment jsdom
/**
 * A KML with the shape of a real Avenza Maps layer export
 * (test/fixtures/avenza-export.ts; synthetic values): what the importer makes
 * of it, what the pin sheet and Layers panel show of its schema, how its
 * built-in first-aid icon is drawn, and that exporting it again loses nothing
 * (Avenza's own icon link included).
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { strToU8 } from 'fflate'
import { avenzaIconSymbol, displaySymbol } from '../src/lib/avenza-icons'
import { featuresToCsv, featuresToGpx, featuresToKml, featuresToKmz, type ExportOptions } from '../src/lib/export'
import { featuresToGeoJSON, FIRE_SYMBOLS, type UserFeature } from '../src/lib/features'
import { parseCsvText, parseGpxBytes, parseImportedFile } from '../src/lib/importers'
import { parseKmlBytes, parseKmz } from '../src/lib/kml'
import {
  AVENZA_PHOTO_FIELDS,
  isAvenzaPhotoField,
  listedSchema,
  myDataSummary,
  newLayer,
  resolveStyle,
  sheetSchema,
  visibleStyledFeatures,
  type ImportResult,
} from '../src/lib/layers'
import {
  AVENZA_EXPORT_FILE_NAME,
  AVENZA_EXPORT_KML,
  AVENZA_EXPORT_PINS,
  AVENZA_FIRST_AID_HREF,
} from './fixtures/avenza-export'
import { bytesOf } from './fixtures/layers'

const importFixture = () =>
  parseKmlBytes(strToU8(AVENZA_EXPORT_KML), { fileName: AVENZA_EXPORT_FILE_NAME, format: 'kml' })

const PHOTO_FIELDS = [
  'Photo Name',
  'Photo Date',
  'Photo Timestamp',
  'Photo Location',
  'Photo Altitude',
  'Photo Orientation',
  'Device Type',
]
const ADDED_FIELDS = ['Type', 'Address', 'PlaceId']

const exportOptions = (r: ImportResult, format: ExportOptions['format']): ExportOptions => ({
  format,
  layerIds: r.layers.map((l) => l.id),
  includePhotos: true,
  tracksAsLines: false,
  docName: r.name,
})

/** What must survive a round trip (ids and import bookkeeping left out). */
const essence = (r: ImportResult) => ({
  name: r.name,
  layers: r.layers.map((l) => ({ name: l.name, visible: l.visible, style: l.style, schema: l.schema })),
  features: r.features.map((f) => ({
    kind: f.kind,
    name: f.name,
    notes: f.notes,
    coordinates: f.coordinates,
    createdAt: f.createdAt,
    attributes: f.attributes ?? null,
    color: f.color,
    symbol: f.symbol ?? null,
    iconHref: f.iconHref ?? null,
    layer: r.layers.find((l) => l.id === f.layerId)?.name,
  })),
})

describe('importing an Avenza-shaped KML export', () => {
  const r = importFixture()
  const [layer] = r.layers

  it('makes one layer, named after the folder without its trailing space', () => {
    expect(r.layers).toHaveLength(1)
    expect(layer.name).toBe('Test clinics')
    expect(layer.source).toMatchObject({ kind: 'import', format: 'kml', fileName: AVENZA_EXPORT_FILE_NAME })
    expect(r.warnings).toEqual([])
  })

  it('names the import after the file, trimmed (Avenza file names end in a space)', async () => {
    expect(AVENZA_EXPORT_FILE_NAME).toMatch(/ \.kml$/)
    expect(r.name).toBe('Test clinics')
    const viaFile = await parseImportedFile(new File([AVENZA_EXPORT_KML], AVENZA_EXPORT_FILE_NAME))
    expect(viaFile.name).toBe('Test clinics')
    expect(viaFile.features).toHaveLength(AVENZA_EXPORT_PINS.length)
  })

  it('reads every pin: plain, CDATA and space-led names', () => {
    expect(r.features.map((f) => `${f.kind}:${f.name}`)).toEqual(AVENZA_EXPORT_PINS.map((p) => `pin:${p.name}`))
    expect(r.features.map((f) => f.name)).toEqual([
      'Test Clinic A',
      'Test Clinic B & Pharmacy',
      'Test Clinic C',
      'Test Hospital D',
      'Test Nursing Station E',
    ])
    expect(r.features.every((f) => f.layerId === layer.id)).toBe(true)
  })

  it('reads the multi-line notes from the Description field, line for line', () => {
    expect(r.features.map((f) => f.notes)).toEqual(AVENZA_EXPORT_PINS.map((p) => p.notes))
    expect(r.features.map((f) => f.notes.split('\n').length)).toEqual([7, 5, 6, 10, 5])
    expect(r.features[2].notes).toContain('First aid post <seasonal>')
    expect(r.features[2].notes).toContain('channel 4 & channel 7')
    expect(r.features[2].notes).toContain('Keys at the "blue" office')
  })

  it('reads each pin\'s TimeStamp, with its UTC offset', () => {
    expect(r.features.map((f) => f.createdAt)).toEqual(AVENZA_EXPORT_PINS.map((p) => Date.parse(p.when)))
    expect(new Date(r.features[0].createdAt).toISOString()).toBe('2026-03-02T16:14:07.000Z')
  })

  it('reads coordinates and elevation; an elevation of 0 means none', () => {
    expect(r.features.map((f) => f.coordinates)).toEqual(AVENZA_EXPORT_PINS.map((p) => p.coordinates))
    expect(r.features[0].coordinates).toEqual([-125.2001, 51.3502, 12.5])
    expect(AVENZA_EXPORT_KML).toContain('-125.1704,51.3687,0')
    expect(r.features[1].coordinates).toEqual([-125.1704, 51.3687])
  })

  it('reads the fields the person added, on the pins that have them', () => {
    expect(r.features.map((f) => f.attributes)).toEqual(AVENZA_EXPORT_PINS.map((p) => p.attributes))
    expect(r.features[0].attributes).toEqual([
      { k: 'Type', v: 'Clinic' },
      { k: 'Address', v: '100 Example Road, Testville' },
      { k: 'PlaceId', v: 'TEST-PLACE-0001' },
    ])
    expect(r.features[1].attributes).toBeUndefined()
  })

  it('takes the layer style from style0 and colours the pins like the layer', () => {
    expect(layer.style).toEqual({ color: '#ff802e', width: 4, fill: '#ff802e', fillOpacity: 0.5 })
    expect(new Set(r.features.map((f) => f.color))).toEqual(new Set(['#ff802e']))
  })
})

describe("Avenza's photo fields", () => {
  const r = importFixture()
  const [layer] = r.layers
  const [withFields, without] = r.features

  it('stay in the layer schema, after which come the added fields', () => {
    expect(layer.schema).toEqual([...PHOTO_FIELDS, ...ADDED_FIELDS].map((name) => ({ name, type: 'string' })))
    expect([...AVENZA_PHOTO_FIELDS]).toEqual(PHOTO_FIELDS)
  })

  it('are not counted in the Layers panel ("3 attributes", not 10)', () => {
    expect(listedSchema(layer).map((f) => f.name)).toEqual(ADDED_FIELDS)
    const onlyBuiltIns = { ...layer, schema: layer.schema.filter((f) => PHOTO_FIELDS.includes(f.name)) }
    expect(listedSchema(onlyBuiltIns)).toEqual([])
  })

  it('are not shown on a pin that has no value for them', () => {
    expect(sheetSchema(layer, withFields).map((f) => f.name)).toEqual(ADDED_FIELDS)
    // The added fields show on every pin, filled in or not, as before.
    expect(sheetSchema(layer, without).map((f) => f.name)).toEqual(ADDED_FIELDS)
  })

  it('are shown on a pin that has one', () => {
    const withPhoto: UserFeature = {
      ...without,
      attributes: [{ k: 'Photo Name', v: 'IMG_0001' }, { k: 'Device Type', v: '' }],
    }
    expect(sheetSchema(layer, withPhoto).map((f) => f.name)).toEqual(['Photo Name', ...ADDED_FIELDS])
  })

  it("are only hidden on imported layers: someone's own field of the same name is theirs", () => {
    const own = newLayer('Camera traps', { schema: [{ name: 'Device Type', type: 'string' }] })
    const pin: UserFeature = { ...without, layerId: own.id, attributes: undefined }
    expect(isAvenzaPhotoField(own, 'Device Type')).toBe(false)
    expect(isAvenzaPhotoField(layer, 'Device Type')).toBe(true)
    expect(isAvenzaPhotoField(layer, 'Type')).toBe(false)
    expect(listedSchema(own).map((f) => f.name)).toEqual(['Device Type'])
    expect(sheetSchema(own, pin).map((f) => f.name)).toEqual(['Device Type'])
    expect(sheetSchema(undefined, pin)).toEqual([])
  })
})

describe("Avenza's built-in first-aid icon", () => {
  const r = importFixture()
  const [pin] = r.features

  it('is kept as the remote link it came as, with no symbol of our own', () => {
    for (const f of r.features) {
      expect([f.iconHref, f.symbol]).toEqual([AVENZA_FIRST_AID_HREF, undefined])
    }
    expect(r.icons).toEqual([])
  })

  it('is drawn as our medical symbol: on the map, in print and in the lists', () => {
    expect(FIRE_SYMBOLS.medical.label).toBe('Medical')
    expect(displaySymbol(pin)).toBe('medical')
    expect(featuresToGeoJSON(r.features).features.map((f) => f.properties?.symbol)).toEqual(
      r.features.map(() => 'medical'),
    )
    expect(resolveStyle(pin).symbol).toBe('medical')
    expect(visibleStyledFeatures(r.layers, r.features).map((s) => s.style.symbol)).toEqual(
      r.features.map(() => 'medical'),
    )
  })

  it('matches only the names in the table, on Avenza\'s icon address', () => {
    expect(avenzaIconSymbol(AVENZA_FIRST_AID_HREF)).toBe('medical')
    expect(avenzaIconSymbol('https://download.avenza.com/images/pdfmaps_icons/firstaid.png')).toBe('medical')
    expect(avenzaIconSymbol('http://download.avenza.com/images/pdfmaps_icons/red_pin.png')).toBeUndefined()
    expect(avenzaIconSymbol('http://download.avenza.com/images/pdfmaps_icons/Campfire.png')).toBeUndefined()
    expect(avenzaIconSymbol('http://example.com/pdfmaps_icons/FirstAid.png')).toBeUndefined()
    expect(avenzaIconSymbol('http://notavenza.com/images/pdfmaps_icons/FirstAid.png')).toBeUndefined()
    expect(avenzaIconSymbol('files/FirstAid.png')).toBeUndefined()
    expect(avenzaIconSymbol(undefined)).toBeUndefined()
    expect(avenzaIconSymbol('')).toBeUndefined()
  })

  it('gives way to a symbol the person picks, and never applies to lines or areas', () => {
    // The pin sheet sets the symbol and drops the remote icon.
    expect(displaySymbol({ ...pin, symbol: 'hazard', iconHref: undefined })).toBe('hazard')
    expect(displaySymbol({ ...pin, symbol: 'hazard' })).toBe('hazard')
    expect(displaySymbol({ ...pin, symbol: '', iconHref: undefined })).toBeUndefined()
    expect(displaySymbol({ ...pin, kind: 'line' })).toBeUndefined()
    expect(displaySymbol({ kind: 'pin', iconHref: 'http://download.avenza.com/images/pdfmaps_icons/red_pin.png' })).toBeUndefined()
  })

  it('goes back out as Avenza\'s own link when the pin is untouched', () => {
    const kml = featuresToKml({ layers: r.layers, features: r.features }, exportOptions(r, 'kml'))
    const dom = new DOMParser().parseFromString(kml, 'application/xml')
    const hrefs = [...dom.getElementsByTagName('href')].map((h) => h.textContent)
    expect(hrefs).toEqual([AVENZA_FIRST_AID_HREF])
    // One shared pin style, and nothing of ours standing in for the icon.
    const pinStyles = new Set(
      [...dom.getElementsByTagName('Placemark')].map((p) => p.getElementsByTagName('styleUrl')[0].textContent),
    )
    expect(pinStyles.size).toBe(1)
    expect(kml).not.toContain('carmanah:feature')
    expect(kml).not.toContain('symbol="medical"')
  })

  it('goes out as our symbol once the person has picked one', () => {
    const picked = r.features.map((f, i) => (i === 0 ? { ...f, symbol: 'medical', iconHref: undefined } : f))
    const kml = featuresToKml({ layers: r.layers, features: picked }, exportOptions(r, 'kml'))
    expect(kml).toContain('<carmanah:feature ref="f1" symbol="medical"')
    const back = parseKmlBytes(strToU8(kml), { fileName: 'back.kml', format: 'kml' })
    expect([back.features[0].symbol, back.features[0].iconHref]).toEqual(['medical', undefined])
    expect([back.features[1].symbol, back.features[1].iconHref]).toEqual([undefined, AVENZA_FIRST_AID_HREF])
  })

  it('is named by our symbol\'s key in GPX and CSV, which cannot carry the link', () => {
    const input = { layers: r.layers, features: r.features }
    const gpx = featuresToGpx(input, exportOptions(r, 'gpx'))
    expect(gpx.match(/<sym>medical<\/sym>/g)).toHaveLength(r.features.length)
    expect(parseGpxBytes(strToU8(gpx), { fileName: 'back.gpx' }).features.map((f) => f.symbol)).toEqual(
      r.features.map(() => 'medical'),
    )
    const csv = featuresToCsv(input, exportOptions(r, 'csv'))
    expect(parseCsvText(csv, { fileName: 'back.csv' }).features.map((f) => f.symbol)).toEqual(
      r.features.map(() => 'medical'),
    )
    // Files from before the field symbol set named it by its label.
    expect(
      parseGpxBytes(strToU8(gpx.replace(/<sym>medical<\/sym>/g, '<sym>Medical</sym>')), { fileName: 'old.gpx' }).features.map(
        (f) => f.symbol,
      ),
    ).toEqual(r.features.map(() => 'medical'))
  })
})

describe('exporting it again', () => {
  const r = importFixture()
  const input = { layers: r.layers, features: r.features }

  it('KML → import gives back the same layer and pins', () => {
    const kml = featuresToKml(input, exportOptions(r, 'kml'))
    const back = parseKmlBytes(strToU8(kml), { fileName: 'export.kml', format: 'kml' })
    expect(essence(back)).toEqual(essence(r))
    expect(back.warnings).toEqual([])
  })

  it('KMZ → import gives back the same layer and pins', async () => {
    const kmz = await featuresToKmz(input, exportOptions(r, 'kmz'))
    const back = parseKmz(await bytesOf(kmz), { fileName: 'export.kmz', format: 'kmz' })
    expect(essence(back)).toEqual(essence(r))
    expect(back.icons).toEqual([])
    expect(back.warnings).toEqual([])
  })

  it('writes the same Schema back: Avenza\'s built-in fields first, the photo fields kept', () => {
    const kml = featuresToKml(input, exportOptions(r, 'kml'))
    const dom = new DOMParser().parseFromString(kml, 'application/xml')
    const [schema] = [...dom.getElementsByTagName('Schema')]
    expect([...schema.getElementsByTagName('SimpleField')].map((f) => `${f.getAttribute('name')}:${f.getAttribute('type')}`)).toEqual(
      ['Description', 'pdfmaps_photos', ...PHOTO_FIELDS, ...ADDED_FIELDS].map((n) => `${n}:string`),
    )
    // The notes go out in the Description field, where Avenza keeps them.
    const first = dom.getElementsByTagName('Placemark')[0]
    const description = [...first.getElementsByTagName('SimpleData')].find((d) => d.getAttribute('name') === 'Description')
    expect(description?.textContent).toBe(AVENZA_EXPORT_PINS[0].notes)
  })
})

describe('names taken from file names are trimmed', () => {
  it('GPX, CSV and GeoJSON files named the way Avenza names them', async () => {
    const gpx = '<gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="50.5" lon="-120.5"><name>Gate</name></wpt></gpx>'
    const fromGpx = await parseImportedFile(new File([gpx], 'Patrol route .gpx'))
    expect([fromGpx.name, fromGpx.layers[0].name]).toEqual(['Patrol route', 'Patrol route'])

    const fromCsv = await parseImportedFile(new File(['name,lat,lon\nTank,50.6,-120.4\n'], 'Water points .csv'))
    expect([fromCsv.name, fromCsv.layers[0].name]).toEqual(['Water points', 'Water points'])

    const geojson = JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [-120.4, 50.6] } })
    const fromGeojson = await parseImportedFile(new File([geojson], ' Fuel breaks .geojson'))
    expect([fromGeojson.name, fromGeojson.layers[0].name]).toEqual(['Fuel breaks', 'Fuel breaks'])
  })

  it('a KML with loose placemarks and no Document name', () => {
    const kml = '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Gate</name><Point><coordinates>-120.5,50.5</coordinates></Point></Placemark></Document></kml>'
    const r = parseKmlBytes(strToU8(kml), { fileName: 'Gates .kml', format: 'kml' })
    expect([r.name, r.layers[0].name]).toEqual(['Gates', 'Gates'])
  })
})

describe("My Maps' line for My Data", () => {
  it('counts features and layers, and says nothing while there are none', () => {
    expect(myDataSummary(92, 5)).toBe('My data: 92 features in 5 layers')
    expect(myDataSummary(1, 1)).toBe('My data: 1 feature in 1 layer')
    expect(myDataSummary(0, 2)).toBe('My data: 0 features in 2 layers')
    expect(myDataSummary(0, 0)).toBe('')
  })
})
