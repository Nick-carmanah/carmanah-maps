// @vitest-environment jsdom
/**
 * A pin keeps its symbol when it is sent from one Carmanah Maps phone to
 * another. Every symbol key (the field symbols and the NWCG set) goes through
 * every route here: KML, KMZ, GPX, CSV, Send by QR, a layer's default symbol,
 * "Copy to my layers" from a built-in layer, and a KMZ as another app hands
 * it back (our own metadata gone, the icon files still named by key).
 *
 * Then the symbol this version has never heard of (one a newer version of the
 * app added): the pin stays on the map with its name, drawn with the picture
 * that came in the file or as a plain pin, and it keeps its key so a
 * re-export carries the symbol on.
 *
 * What this cannot cover: a real Avenza Maps import and export (what it does
 * to our icon file names is not known), and a real camera reading the codes
 * (test/qr-transfer-e2e.test.ts reads them from pictures; phones are in
 * docs/offline-sharing.md, "To verify on devices").
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { displaySymbol } from '../src/lib/avenza-icons'
import {
  buildExport,
  featuresToCsv,
  featuresToGpx,
  featuresToKml,
  featuresToKmz,
  type ExportInput,
  type ExportOptions,
} from '../src/lib/export'
import { featuresToGeoJSON, type UserFeature } from '../src/lib/features'
import { parseCsvText, parseGpxBytes, parseImportedFile } from '../src/lib/importers'
import { parseKmlBytes, parseKmz } from '../src/lib/kml'
import { newLayer, type Layer } from '../src/lib/layers'
import { NWCG_SYMBOLS } from '../src/lib/nwcg'
import { QR_SEND_DEFAULTS, QR_SEND_SIZES, qrSendFormat, qrSendFormatFor } from '../src/lib/qr/send'
import { QrReceiver, QrSender, packFile, planTransfer } from '../src/lib/qr/transfer'
import { copyToMyData, toReferenceFeatures, type ReferencePack } from '../src/lib/reference-layers'
import { sha256Hex } from '../src/lib/sha256'
import { FIELD_SYMBOLS, isFirstSetSymbol } from '../src/lib/symbol-set'
import { referenceGeoJSON } from '../src/map/reference-layers'
import { bytesOf, fakeImage } from './fixtures/layers'

const FIELD_KEYS = FIELD_SYMBOLS.map((s) => s.key as string)
const NWCG_KEYS = NWCG_SYMBOLS.map((n) => n.key)
const ALL_KEYS = [...FIELD_KEYS, ...NWCG_KEYS]
/** A symbol a newer version of the app might add: this one has no drawing for it. */
const NEWER = 'drone-launch'

const COLORS = ['#e11d1d', '#f97316', '#facc15', '#22c55e', '#3b82f6', '#a855f7', '#ffffff', '#111111']
const T0 = Date.parse('2026-08-01T09:00:00Z')

function pin(i: number, layerId: string, p: Partial<UserFeature>): UserFeature {
  return {
    id: `pin-${i}`,
    kind: 'pin',
    name: `Pin ${i}`,
    notes: '',
    color: COLORS[i % COLORS.length],
    coordinates: [-121.3 - i * 0.001, 51.2 + i * 0.001],
    layerId,
    createdAt: T0 + i * 60000,
    updatedAt: T0 + i * 60000,
    ...p,
  }
}

/** The PNG the app would draw for a symbol; here, bytes that name it. */
const pictureOf = (key: string) => fakeImage('png', `picture of ${key}`)

/**
 * One pin for every symbol, a plain pin, and one layer for every symbol with
 * that symbol as its default. `icons` stands in for the phone's stored
 * pictures ('icon-…').
 */
function everySymbol(icons = new Map<string, Blob>()): ExportInput {
  const pins = newLayer('Every symbol', { order: 0, style: { color: '#3b82f6' } })
  const defaults = ALL_KEYS.map((key, i) => newLayer(`Default ${key}`, { order: i + 1, style: { color: '#22c55e', symbol: key } }))
  const features = [
    ...ALL_KEYS.map((key, i) => pin(i, pins.id, { name: `Made-up ${key}`, symbol: key })),
    pin(ALL_KEYS.length, pins.id, { name: 'Plain pin', color: '#a855f7' }),
  ]
  return {
    layers: [pins, ...defaults],
    features,
    symbolPng: async (s) => (ALL_KEYS.includes(s) ? pictureOf(s) : (icons.get(s) ?? null)),
  }
}

const optionsFor = (input: ExportInput, format: ExportOptions['format']): ExportOptions => ({
  format,
  layerIds: input.layers.map((l) => l.id),
  includePhotos: false,
  tracksAsLines: false,
  docName: 'Every symbol',
})

/** What must come back the same: each pin's name, symbol and colour. */
const pins = (fs: UserFeature[]) =>
  fs
    .filter((f) => f.kind === 'pin')
    .map((f) => ({ name: f.name, symbol: f.symbol ?? null, color: f.color }))
    .sort((a, b) => a.name.localeCompare(b.name))
const symbolsByName = (fs: UserFeature[]) =>
  Object.fromEntries(fs.filter((f) => f.kind === 'pin').map((f) => [f.name, f.symbol ?? null]))
const layerSymbols = (layers: Layer[]) =>
  Object.fromEntries(layers.filter((l) => l.name.startsWith('Default ')).map((l) => [l.name, l.style.symbol ?? null]))

/** What the map is given to draw each pin with: '' is the plain-pin layer. */
const drawnByName = (fs: UserFeature[]) =>
  Object.fromEntries(featuresToGeoJSON(fs).features.map((f) => [f.properties?.name, f.properties?.symbol]))

describe('every symbol, every route', () => {
  const input = everySymbol()
  const wantPins = pins(input.features)
  const wantLayers = layerSymbols(input.layers)

  it('covers the whole set', () => {
    expect(FIELD_KEYS.length).toBeGreaterThanOrEqual(40)
    expect(NWCG_KEYS.length).toBeGreaterThan(20)
    expect(new Set(ALL_KEYS).size).toBe(ALL_KEYS.length)
    expect(wantPins).toHaveLength(ALL_KEYS.length + 1)
  })

  it('KML: each pin comes back with its symbol and colour, each layer with its default', () => {
    const text = featuresToKml(input, optionsFor(input, 'kml'))
    const back = parseKmlBytes(strToU8(text), { fileName: 'every.kml', format: 'kml' })
    expect(pins(back.features)).toEqual(wantPins)
    expect(layerSymbols(back.layers)).toEqual(wantLayers)
    expect(back.icons).toEqual([])
    expect(back.warnings).toEqual([])
    // Keys, not pictures: nothing in a KML but text.
    expect(text).not.toMatch(/<href>/)
    for (const key of ALL_KEYS) expect(text, key).toContain(`${isFirstSetSymbol(key) ? 'symbol' : 'sym'}="${key}"`)
  })

  it('KMZ: the same, with one picture per symbol, named by its key', async () => {
    const zipBytes = await bytesOf(await featuresToKmz(input, optionsFor(input, 'kmz')))
    const entries = unzipSync(zipBytes)
    const back = parseKmz(zipBytes, { fileName: 'every.kmz', format: 'kmz' })
    expect(pins(back.features)).toEqual(wantPins)
    expect(layerSymbols(back.layers)).toEqual(wantLayers)
    // No picture was taken in as somebody's own icon: each was known by its name.
    expect(back.icons).toEqual([])
    expect(back.warnings).toEqual([])
    expect(Object.keys(entries).filter((n) => n.startsWith('files/')).sort()).toEqual(
      ['files/dot.png', ...ALL_KEYS.map((key) => `files/${key}.png`)].sort(),
    )
    for (const key of ALL_KEYS) {
      expect(sha256Hex(entries[`files/${key}.png`]), key).toBe(sha256Hex(await bytesOf(pictureOf(key))))
    }
    const kml = strFromU8(entries['doc.kml'])
    for (const key of ALL_KEYS) expect(kml, key).toContain(`<href>files/${key}.png</href>`)
  })

  it('KMZ handed back by another app: our metadata gone, the pictures still say which symbol', async () => {
    const entries = unzipSync(await bytesOf(await featuresToKmz(input, optionsFor(input, 'kmz'))))
    const kml = strFromU8(entries['doc.kml'])
    const stripped = kml.replace(/\s*<carmanah:[^>]*\/>/g, '').replace(/\s+xmlns:carmanah="[^"]*"/, '')
    expect(kml).toContain('<carmanah:feature')
    expect(stripped).not.toContain('carmanah:')
    const back = parseKmz(zipSync({ ...entries, 'doc.kml': strToU8(stripped) }), { fileName: 'handed back.kmz', format: 'kmz' })
    expect(symbolsByName(back.features)).toEqual(symbolsByName(input.features))
    expect(layerSymbols(back.layers)).toEqual(wantLayers)
    expect(back.icons).toEqual([])
    // And once more with the files renamed the way a zip tool on Windows might.
    const shouted = Object.fromEntries(
      Object.entries(entries).map(([name, bytes]) => [name.startsWith('files/') ? name.replace(/\.png$/, '.PNG') : name, bytes]),
    )
    const loud = parseKmz(
      zipSync({ ...shouted, 'doc.kml': strToU8(stripped.replace(/(files\/[^<]+)\.png/g, '$1.PNG')) }),
      { fileName: 'handed back.kmz', format: 'kmz' },
    )
    expect(symbolsByName(loud.features)).toEqual(symbolsByName(input.features))
  })

  it('GPX: each waypoint names its symbol by key and comes back with it', () => {
    const text = featuresToGpx(input, optionsFor(input, 'gpx'))
    for (const key of ALL_KEYS) expect(text, key).toContain(`<sym>${key}</sym>`)
    const back = parseGpxBytes(strToU8(text), { fileName: 'every.gpx' })
    expect(symbolsByName(back.features)).toEqual(symbolsByName(input.features))
  })

  it('CSV: each row names its symbol by key and comes back with it, colour too', () => {
    const text = featuresToCsv(input, optionsFor(input, 'csv'))
    const back = parseCsvText(text, { fileName: 'every.csv' })
    expect(pins(back.features)).toEqual(wantPins)
  })

  it('Send by QR: goes as keys (a KML, no pictures) and comes back with every symbol', async () => {
    const format = qrSendFormatFor([...input.layers.map((l) => l.style), ...input.features])
    expect(format).toBe('kml')
    const out = await buildExport(input, optionsFor(input, format))
    const bytes = typeof out.content === 'string' ? strToU8(out.content) : await bytesOf(out.content)

    const packed = packFile(out.filename, out.mime, bytes)
    const version = QR_SEND_SIZES.find((s) => s.id === QR_SEND_DEFAULTS.size)!.version
    const plan = planTransfer(packed.length, version)
    const sender = new QrSender(packed, plan.chunkSize)
    const receiver = new QrReceiver()
    // Every third code is never seen; the sender keeps going until the file is whole.
    for (let seq = 0; !receiver.complete; seq++) {
      if (seq > plan.count * 6 + 60) throw new Error('not received')
      if (seq % 3 !== 1) receiver.accept(sender.frame(seq))
    }
    const file = receiver.file()
    expect(sha256Hex(await bytesOf(file))).toBe(sha256Hex(bytes))

    const back = await parseImportedFile(file)
    expect(pins(back.features)).toEqual(wantPins)
    expect(layerSymbols(back.layers)).toEqual(wantLayers)

    // Why keys: the same layers with their pictures are several times the size.
    const kmz = await bytesOf(await featuresToKmz(input, optionsFor(input, 'kmz')))
    expect(packed.length).toBeLessThan(kmz.length)
  })

  it('Send by QR sends pictures only when a pin has one of its own', () => {
    expect(qrSendFormat(ALL_KEYS)).toBe('kml')
    expect(qrSendFormatFor(ALL_KEYS.map((symbol) => ({ symbol })))).toBe('kml')
    expect(qrSendFormatFor([{ symbol: 'hazard' }, { symbol: 'icon-12ab' }])).toBe('kmz')
    expect(qrSendFormatFor([{}, { symbol: '' }])).toBe('kml')
    // A key from a newer version: alone it is still a key; with its picture, the picture goes too.
    expect(qrSendFormatFor([{ symbol: NEWER }])).toBe('kml')
    expect(qrSendFormatFor([{ symbol: NEWER, symbolIcon: 'icon-77' }])).toBe('kmz')
    // A picture left behind on a symbol this version does draw is not sent for.
    expect(qrSendFormatFor([{ symbol: 'hazard', symbolIcon: 'icon-77' }])).toBe('kml')
  })

  it('a layer’s default symbol: each layer comes back with it from KML and KMZ', async () => {
    // (The app gives a new pin its layer's style.symbol; that the style
    // survives is what sharing has to keep.)
    const kml = parseKmlBytes(strToU8(featuresToKml(input, optionsFor(input, 'kml'))), { fileName: 'd.kml', format: 'kml' })
    const kmz = parseKmz(await bytesOf(await featuresToKmz(input, optionsFor(input, 'kmz'))), { fileName: 'd.kmz', format: 'kmz' })
    for (const back of [kml, kmz]) {
      expect(Object.keys(layerSymbols(back.layers))).toHaveLength(ALL_KEYS.length)
      for (const key of ALL_KEYS) expect(layerSymbols(back.layers)[`Default ${key}`], key).toBe(key)
      for (const l of back.layers) expect(l.style.symbolIcon, l.name).toBeUndefined()
    }
  })

  it('“Copy to my layers” from a built-in layer: the copy has the symbol, and keeps it when shared', async () => {
    const mine = newLayer('My copies')
    const copies: UserFeature[] = []
    ALL_KEYS.forEach((key, i) => {
      const pack: ReferencePack = { id: `pack-${i}`, title: `Pack ${key}`, group: 'Made-up packs', file: 'x.kml', url: '/x.kml', symbol: key }
      const [builtIn] = toReferenceFeatures(pack, [pin(i, 'any', { name: `Built-in ${key}` })])
      expect(builtIn.symbol, key).toBe(key)
      expect(referenceGeoJSON([builtIn]).features[0].properties?.symbol, key).toBe(key)
      const copy = copyToMyData(builtIn, mine.id, T0)
      expect([copy.symbol, copy.layerId, 'packId' in copy], key).toEqual([key, mine.id, false])
      copies.push(copy)
    })
    const shared: ExportInput = { layers: [mine], features: copies, symbolPng: async (s) => pictureOf(s) }
    const opts = optionsFor(shared, 'kmz')
    const want = symbolsByName(copies)
    expect(Object.values(want)).toEqual(ALL_KEYS)
    expect(symbolsByName(parseKmlBytes(strToU8(featuresToKml(shared, opts)), { fileName: 'c.kml', format: 'kml' }).features)).toEqual(want)
    expect(symbolsByName(parseKmz(await bytesOf(await featuresToKmz(shared, opts)), { fileName: 'c.kmz', format: 'kmz' }).features)).toEqual(want)
    expect(symbolsByName(parseGpxBytes(strToU8(featuresToGpx(shared, opts)), { fileName: 'c.gpx' }).features)).toEqual(want)
    expect(symbolsByName(parseCsvText(featuresToCsv(shared, opts), { fileName: 'c.csv' }).features)).toEqual(want)
  })

  it('twice round is the same as once: nothing drifts from phone to phone to phone', async () => {
    let model = input
    for (let hop = 0; hop < 2; hop++) {
      const back = parseKmz(await bytesOf(await featuresToKmz(model, optionsFor(model, 'kmz'))), { fileName: 'hop.kmz', format: 'kmz' })
      model = { layers: back.layers, features: back.features, symbolPng: input.symbolPng }
    }
    expect(pins(model.features)).toEqual(wantPins)
    expect(layerSymbols(model.layers)).toEqual(wantLayers)
    const gpx = parseGpxBytes(strToU8(featuresToGpx(model, optionsFor(model, 'gpx'))), { fileName: 'hop.gpx' })
    const again = parseGpxBytes(
      strToU8(featuresToGpx({ layers: gpx.layers, features: gpx.features }, optionsFor({ layers: gpx.layers, features: gpx.features }, 'gpx'))),
      { fileName: 'hop2.gpx' },
    )
    expect(symbolsByName(again.features)).toEqual(symbolsByName(input.features))
  })
})

describe('older versions of the app reading these files', () => {
  // A version from before the field symbol set takes any `symbol` attribute
  // as a symbol it can draw, and a pin whose symbol it has no picture for
  // does not show at all. So only the symbols those versions have may be
  // named in `symbol`; the newer ones go in `sym`, which they do not read.
  const input = everySymbol()
  const kml = featuresToKml(input, optionsFor(input, 'kml'))
  const dom = new DOMParser().parseFromString(kml, 'application/xml')
  const meta = [...dom.getElementsByTagName('*')].filter((el) => el.localName === 'feature' || el.localName === 'layer')

  it('names in `symbol` only what every version can draw', () => {
    const old = new Set([
      'drop-point', 'helispot', 'safety-zone', 'staging', 'water', 'pump', 'medical',
      'hazard', 'danger-tree', 'hotspot', 'structure', 'beehive', 'camp',
      ...NWCG_KEYS,
    ])
    const named = meta.map((el) => el.getAttribute('symbol')).filter((s): s is string => s !== null)
    expect(named.length).toBeGreaterThan(0)
    for (const key of named) expect(old.has(key), key).toBe(true)
    // Each of the old ones is still named there: those versions go on drawing them.
    expect(new Set(named)).toEqual(old)
  })

  it('names every newer symbol in `sym`, never in both', () => {
    const newer = meta.map((el) => el.getAttribute('sym')).filter((s): s is string => s !== null)
    expect(new Set(newer)).toEqual(new Set(FIELD_KEYS.filter((key) => !isFirstSetSymbol(key))))
    for (const el of meta) expect(el.hasAttribute('sym') && el.hasAttribute('symbol')).toBe(false)
  })

  it('gives another app a pin in the right colour for every symbol pin in a plain KML', () => {
    const marks = [...dom.getElementsByTagName('Placemark')]
    expect(marks).toHaveLength(ALL_KEYS.length + 1)
    const styles = new Map([...dom.getElementsByTagName('Style')].map((s) => [s.getAttribute('id'), s]))
    for (const mark of marks) {
      const id = mark.getElementsByTagName('styleUrl')[0]?.textContent?.slice(1)
      const icon = styles.get(id ?? '')?.getElementsByTagName('IconStyle')[0]
      // aabbggrr: full alpha, then the pin's colour.
      expect(icon?.getElementsByTagName('color')[0]?.textContent, mark.getElementsByTagName('name')[0].textContent ?? '').toMatch(
        /^ff[0-9a-f]{6}$/,
      )
    }
  })
})

describe('a symbol from a newer version of the app', () => {
  const NS = 'https://carmanahwildfire.com/ns/maps/1'
  const kmlWith = (meta: string, icon = '') => `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:carmanah="${NS}">
  <Document>
    <name>From a newer version</name>
    <ExtendedData>
      ${meta}
    </ExtendedData>
    <Folder id="L1"><name>Drone ops</name>
      <Placemark id="f1"><name>Launch site 1</name><description>Notes stay.</description>
        <Style><IconStyle><color>fff6823b</color>${icon}</IconStyle></Style>
        <Point><coordinates>-121.3,51.2,0</coordinates></Point></Placemark>
      <Placemark id="f2"><name>Ordinary hazard</name>
        <Style><IconStyle><color>ff15ccfa</color></IconStyle></Style>
        <Point><coordinates>-121.31,51.21,0</coordinates></Point></Placemark>
    </Folder>
  </Document>
</kml>`
  const META = `<carmanah:feature ref="f1" sym="${NEWER}" color="#3b82f6"/>
      <carmanah:feature ref="f2" symbol="hazard" color="#facc15"/>`
  const HREF = `<Icon><href>files/${NEWER}.png</href></Icon>`
  const picture = fakeImage('png', 'a drawing this version has never seen')

  it('with no picture in the file: a plain pin in its colour, with its name, never hidden', () => {
    const back = parseKmlBytes(strToU8(kmlWith(META)), { fileName: 'newer.kml', format: 'kml' })
    expect(back.features.map((f) => f.name)).toEqual(['Launch site 1', 'Ordinary hazard'])
    const launch = back.features[0]
    expect(launch).toMatchObject({ name: 'Launch site 1', notes: 'Notes stay.', symbol: NEWER, color: '#3b82f6' })
    expect(launch.symbolIcon).toBeUndefined()
    expect(displaySymbol(launch)).toBeUndefined()
    expect(drawnByName(back.features)).toEqual({ 'Launch site 1': '', 'Ordinary hazard': 'hazard' })
    expect(back.features[1].symbol).toBe('hazard')
  })

  it('with a picture in the file: drawn with that picture, the key kept beside it', async () => {
    const zip = zipSync({ 'doc.kml': strToU8(kmlWith(META, HREF)), [`files/${NEWER}.png`]: await bytesOf(picture) })
    const back = parseKmz(zip, { fileName: 'newer.kmz', format: 'kmz' })
    const launch = back.features[0]
    expect(launch).toMatchObject({ name: 'Launch site 1', symbol: NEWER, color: '#3b82f6' })
    expect(back.icons).toHaveLength(1)
    expect(launch.symbolIcon).toBe(`icon-${back.icons[0].id}`)
    expect(sha256Hex(await bytesOf(back.icons[0].blob))).toBe(sha256Hex(await bytesOf(picture)))
    expect(displaySymbol(launch)).toBe(launch.symbolIcon)
    expect(drawnByName(back.features)['Launch site 1']).toBe(launch.symbolIcon)
    // The pin that had nothing to do with it is untouched.
    expect(back.features[1]).toMatchObject({ symbol: 'hazard' })
    expect(back.features[1].symbolIcon).toBeUndefined()
  })

  it('is sent on with its key and its picture: KMZ → this version → KMZ → the next phone', async () => {
    const zip = zipSync({ 'doc.kml': strToU8(kmlWith(META, HREF)), [`files/${NEWER}.png`]: await bytesOf(picture) })
    const here = parseKmz(zip, { fileName: 'newer.kmz', format: 'kmz' })
    const icons = new Map(here.icons.map((icon) => [`icon-${icon.id}`, icon.blob]))
    const model: ExportInput = {
      layers: here.layers,
      features: here.features,
      // As the app's own: no picture for a key it cannot draw.
      symbolPng: async (s) => (s === 'hazard' ? pictureOf(s) : (icons.get(s) ?? null)),
    }
    expect(qrSendFormatFor([...model.layers.map((l) => l.style), ...model.features])).toBe('kmz')
    const out = await bytesOf(await featuresToKmz(model, optionsFor(model, 'kmz')))
    const entries = unzipSync(out)
    expect(sha256Hex(entries[`files/${NEWER}.png`])).toBe(sha256Hex(await bytesOf(picture)))
    const kml = strFromU8(entries['doc.kml'])
    expect(kml).toContain(`sym="${NEWER}"`)
    expect(kml).not.toContain(`symbol="${NEWER}"`)
    expect(kml).toContain(`<href>files/${NEWER}.png</href>`)
    // The picture goes out once, under the key's name, not a second time as somebody's icon.
    expect(Object.keys(entries).filter((n) => n.startsWith('files/')).sort()).toEqual(
      ['files/dot.png', `files/${NEWER}.png`, 'files/hazard.png'].sort(),
    )

    const next = parseKmz(out, { fileName: 'on.kmz', format: 'kmz' })
    expect(next.features[0]).toMatchObject({ name: 'Launch site 1', symbol: NEWER, color: '#3b82f6' })
    expect(next.icons).toHaveLength(1)
    expect(next.features[0].symbolIcon).toBe(`icon-${next.icons[0].id}`)
    expect(sha256Hex(await bytesOf(next.icons[0].blob))).toBe(sha256Hex(await bytesOf(picture)))
  })

  it('is sent on with its key by every text route: KML, GPX, CSV', () => {
    const here = parseKmlBytes(strToU8(kmlWith(META)), { fileName: 'newer.kml', format: 'kml' })
    const model: ExportInput = { layers: here.layers, features: here.features }
    const want = { 'Launch site 1': NEWER, 'Ordinary hazard': 'hazard' }

    const kml = featuresToKml(model, optionsFor(model, 'kml'))
    expect(kml).toContain(`sym="${NEWER}"`)
    // Another app, and an older version of ours, shows a plain pin in the pin's colour.
    expect(kml).toContain('<IconStyle><color>fff6823b</color></IconStyle>')
    expect(symbolsByName(parseKmlBytes(strToU8(kml), { fileName: 'on.kml', format: 'kml' }).features)).toEqual(want)

    const gpx = featuresToGpx(model, optionsFor(model, 'gpx'))
    expect(gpx).toContain(`<sym>${NEWER}</sym>`)
    expect(symbolsByName(parseGpxBytes(strToU8(gpx), { fileName: 'on.gpx' }).features)).toEqual(want)

    const csv = featuresToCsv(model, optionsFor(model, 'csv'))
    const back = parseCsvText(csv, { fileName: 'on.csv' })
    expect(symbolsByName(back.features)).toEqual(want)
    expect(back.features.map((f) => f.name)).toEqual(['Launch site 1', 'Ordinary hazard'])
    expect(drawnByName(back.features)).toEqual({ 'Launch site 1': '', 'Ordinary hazard': 'hazard' })
  })

  it('is taken from `symbol` as well as `sym`, whichever a newer version writes', () => {
    const back = parseKmlBytes(strToU8(kmlWith(`<carmanah:feature ref="f1" symbol="${NEWER}" color="#3b82f6"/>`)), {
      fileName: 'newer.kml',
      format: 'kml',
    })
    expect(back.features[0]).toMatchObject({ name: 'Launch site 1', symbol: NEWER })
    // Both there: `sym` is the one written for a reader that knows about it.
    const both = parseKmlBytes(strToU8(kmlWith(`<carmanah:feature ref="f1" symbol="hazard" sym="wasp-nest"/>`)), {
      fileName: 'both.kml',
      format: 'kml',
    })
    expect(both.features[0].symbol).toBe('wasp-nest')
  })

  it('as a layer’s default: the layer keeps the key and the picture, and new pins there get both', async () => {
    const meta = `<carmanah:layer ref="L1" sym="${NEWER}"/>`
    const text = kmlWith(meta).replace(
      '<Folder id="L1"><name>Drone ops</name>',
      `<Folder id="L1"><name>Drone ops</name><Style><IconStyle><Icon><href>files/${NEWER}.png</href></Icon></IconStyle></Style>`,
    )
    const back = parseKmz(zipSync({ 'doc.kml': strToU8(text), [`files/${NEWER}.png`]: await bytesOf(picture) }), {
      fileName: 'layer.kmz',
      format: 'kmz',
    })
    const layer = back.layers.find((l) => l.name === 'Drone ops')!
    expect(layer.style.symbol).toBe(NEWER)
    expect(back.icons).toHaveLength(1)
    expect(layer.style.symbolIcon).toBe(`icon-${back.icons[0].id}`)
    expect(displaySymbol({ kind: 'pin', symbol: layer.style.symbol, symbolIcon: layer.style.symbolIcon })).toBe(layer.style.symbolIcon)

    // Out again: the default goes with its key and its picture.
    const icons = new Map(back.icons.map((icon) => [`icon-${icon.id}`, icon.blob]))
    const model: ExportInput = { layers: back.layers, features: back.features, symbolPng: async (s) => icons.get(s) ?? null }
    const entries = unzipSync(await bytesOf(await featuresToKmz(model, optionsFor(model, 'kmz'))))
    expect(strFromU8(entries['doc.kml'])).toMatch(new RegExp(`<carmanah:layer ref="[^"]+" sym="${NEWER}"/>`))
    expect(sha256Hex(entries[`files/${NEWER}.png`])).toBe(sha256Hex(await bytesOf(picture)))
  })

  it('handed back by another app without our metadata: the picture still shows, as an icon of its own', async () => {
    // The key is lost here: nothing in the file says the picture is a symbol.
    const text = kmlWith('', HREF)
    const back = parseKmz(zipSync({ 'doc.kml': strToU8(text), [`files/${NEWER}.png`]: await bytesOf(picture) }), {
      fileName: 'handed back.kmz',
      format: 'kmz',
    })
    expect(back.features[0].name).toBe('Launch site 1')
    expect(back.features[0].symbol).toBe(`icon-${back.icons[0].id}`)
    expect(displaySymbol(back.features[0])).toBe(back.features[0].symbol)
  })

  it('is not made up from text that is not a key: the pin falls back, it does not vanish', async () => {
    const junk = ['Not A Key', '../../etc/passwd', 'icon-12ab', 'a', 'x'.repeat(80), '<b>', 'drone launch', '  ']
    for (const value of junk) {
      const attr = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
      const meta = `<carmanah:feature ref="f1" sym="${attr}" color="#3b82f6"/>`
      const plain = parseKmlBytes(strToU8(kmlWith(meta)), { fileName: 'junk.kml', format: 'kml' })
      expect(plain.features[0].name, value).toBe('Launch site 1')
      expect(plain.features[0].symbol, value).toBeUndefined()
      expect(drawnByName(plain.features)['Launch site 1'], value).toBe('')
      // With a picture in the file, the picture is the pin's own icon.
      const withPicture = parseKmz(
        zipSync({ 'doc.kml': strToU8(kmlWith(meta, HREF)), [`files/${NEWER}.png`]: await bytesOf(picture) }),
        { fileName: 'junk.kmz', format: 'kmz' },
      )
      expect(withPicture.features[0].symbol, value).toBe(`icon-${withPicture.icons[0].id}`)
      expect(withPicture.features[0].symbolIcon, value).toBeUndefined()
    }
  })

  it('in GPX and CSV: text shaped like a key is kept, a name from another app is not', () => {
    const gpx = (sym: string) => `<?xml version="1.0"?><gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
<wpt lat="51.2" lon="-121.3"><name>Launch site 1</name><sym>${sym}</sym></wpt></gpx>`
    const from = (sym: string) => parseGpxBytes(strToU8(gpx(sym)), { fileName: 'w.gpx' }).features[0]
    expect(from(NEWER)).toMatchObject({ name: 'Launch site 1', symbol: NEWER })
    expect(drawnByName([from(NEWER)])['Launch site 1']).toBe('')
    // Garmin's own names: a plain pin, as before.
    for (const sym of ['Flag, Blue', 'Waypoint', 'Campground', 'City (Small)']) {
      expect(from(sym).name, sym).toBe('Launch site 1')
      expect(from(sym).symbol, sym).toBeUndefined()
    }
    // …unless it is the name of one of ours.
    expect(from('Wasp nest').symbol).toBe('wasp-nest')
    expect(from('Hazard').symbol).toBe('hazard')

    const csv = (sym: string) => `Name,Latitude,Longitude,Symbol\nLaunch site 1,51.2,-121.3,${sym}\n`
    const row = (sym: string) => parseCsvText(csv(sym), { fileName: 'w.csv' }).features[0]
    expect(row(NEWER)).toMatchObject({ name: 'Launch site 1', symbol: NEWER })
    expect(row('Blue flag').symbol).toBeUndefined()
    expect(row('').symbol).toBeUndefined()
    expect(row('Radio tower').symbol).toBe('radio-tower')
  })
})
