// @vitest-environment jsdom
/**
 * Empty layers stay on the phone they are on. Seen on 2026-12-26 between two
 * copies of the app: Layers → Export… → KML with every layer ticked wrote a
 * layer with no features into the file, and the other phone showed it as
 * "Placemarks · 0, KML import".
 *
 * A layer holds something when it has features, attribute fields someone set
 * up (a form, which is what Avenza's "schema only" export sends: it counts
 * even with nothing in it yet), or a sublayer that holds something
 * (layers.ts, layersThatHold). Exports leave out the rest in every format and
 * route (src/lib/export.ts), an export of nothing but empty layers makes no
 * file at all, and the importers leave out a folder with nothing in it
 * (src/lib/kml.ts, src/lib/importers.ts). All names and places are made up.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import {
  buildExport,
  exportSelection,
  featuresToCsv,
  featuresToGpx,
  featuresToKml,
  NothingToExport,
  type ExportFormat,
  type ExportInput,
  type ExportOptions,
} from '../src/lib/export'
import type { UserFeature } from '../src/lib/features'
import { parseCsvText, parseImportedFile } from '../src/lib/importers'
import { parseKmlBytes, parseKmz } from '../src/lib/kml'
import { layerPath, layersThatHold, newLayer, type ImportResult, type Layer } from '../src/lib/layers'
import { qrSendFormatFor } from '../src/lib/qr/send'
import { bytesOf, fakeImage, pointShapefile } from './fixtures/layers'

const T0 = Date.parse('2026-12-26T18:00:00Z')

function feature(p: Pick<UserFeature, 'id' | 'kind' | 'name' | 'layerId' | 'coordinates'> & Partial<UserFeature>): UserFeature {
  return { notes: '', color: '#e11d1d', createdAt: T0, updatedAt: T0, ...p }
}

/**
 * My Data as a crew lead might have it: the default "Placemarks" layer with
 * nothing in it, a fire edge, a "Hazards" layer whose only content is in a
 * sublayer (and an empty sublayer beside it, whose default symbol is a
 * picture from an imported file), and a survey form nobody has filled in yet.
 */
function crewData() {
  const placemarks = newLayer('Placemarks', { order: 0 })
  const fireEdge = newLayer('Fire edge', { order: 1, style: { color: '#e11d1d', width: 4 } })
  const hazards = newLayer('Hazards', { order: 2, style: { color: '#facc15' } })
  const trees = newLayer('Danger trees', {
    parentId: hazards.id,
    order: 0,
    style: { color: '#facc15', symbol: 'hazard' },
    schema: [{ name: 'DBH cm', type: 'integer' }],
  })
  const spots = newLayer('Spot fires', { parentId: hazards.id, order: 1, style: { color: '#f97316', symbol: 'icon-0a1b2c' } })
  const survey = newLayer('Plot survey', {
    order: 3,
    schema: [{ name: 'Crew', type: 'string', picklist: ['Alpha', 'Bravo'] }],
  })
  const input: ExportInput = {
    layers: [placemarks, fireEdge, hazards, trees, spots, survey],
    features: [
      feature({
        id: 'edge-1',
        kind: 'line',
        name: 'Fire edge north',
        layerId: fireEdge.id,
        coordinates: [
          [-121.31, 51.21],
          [-121.3, 51.215],
          [-121.29, 51.212],
        ],
      }),
      feature({
        id: 'tree-1',
        kind: 'pin',
        name: 'Danger tree 1',
        layerId: trees.id,
        color: '#facc15',
        symbol: 'hazard',
        coordinates: [-121.305, 51.211],
        attributes: [{ k: 'DBH cm', v: '45' }],
      }),
    ],
    symbolPng: async (s) => fakeImage('png', `picture of ${s}`),
  }
  return { input, placemarks, fireEdge, hazards, trees, spots, survey }
}

const everything = (input: ExportInput, format: ExportFormat): ExportOptions => ({
  format,
  layerIds: input.layers.map((l) => l.id),
  includePhotos: true,
  tracksAsLines: false,
  docName: 'Carmanah Maps export',
})

const paths = (r: { layers: Layer[] }) => r.layers.map((l) => layerPath(r.layers, l.id)).sort()
const folderNames = (kml: string) => [...kml.matchAll(/<Folder id="[^"]*">\s*<name>([^<]*)<\/name>/g)].map((m) => m[1])

const KEPT = ['Fire edge', 'Hazards', 'Hazards / Danger trees', 'Plot survey']

describe('exports leave out layers that hold nothing', () => {
  it('KML with every layer ticked: no empty folder in the file, none on the phone that opens it', () => {
    const { input } = crewData()
    const kml = featuresToKml(input, everything(input, 'kml'))
    expect(folderNames(kml)).toEqual(['Fire edge', 'Hazards', 'Danger trees', 'Plot survey'])
    expect(kml).not.toContain('Placemarks')
    expect(kml).not.toContain('Spot fires')
    // One schema per layer that goes: none for the layers that stay home.
    expect(kml.match(/<Schema /g)).toHaveLength(4)

    const back = parseKmlBytes(strToU8(kml), { fileName: 'carmanah-maps-export.kml', format: 'kml' })
    expect(paths(back)).toEqual(KEPT)
    expect(back.features.map((f) => f.name).sort()).toEqual(['Danger tree 1', 'Fire edge north'])
  })

  it('a form with nothing in it yet still goes, and arrives as a form', () => {
    const { input } = crewData()
    const back = parseKmlBytes(strToU8(featuresToKml(input, everything(input, 'kml'))), { fileName: 'x.kml', format: 'kml' })
    const survey = back.layers.find((l) => l.name === 'Plot survey')!
    expect(back.features.filter((f) => f.layerId === survey.id)).toEqual([])
    expect(survey.schema).toEqual([{ name: 'Crew', type: 'string', picklist: ['Alpha', 'Bravo'] }])
  })

  it('KMZ with every layer ticked: the same layers, and no picture for an empty layer’s symbol', async () => {
    const { input } = crewData()
    const file = await buildExport(input, everything(input, 'kmz'))
    const zip = unzipSync(await bytesOf(file.content as Blob))
    const kml = strFromU8(zip['doc.kml'])
    expect(folderNames(kml)).toEqual(['Fire edge', 'Hazards', 'Danger trees', 'Plot survey'])
    expect(Object.keys(zip).filter((n) => n.startsWith('files/')).sort()).toEqual(['files/dot.png', 'files/hazard.png'])

    const back = parseKmz(await bytesOf(file.content as Blob), { fileName: file.filename, format: 'kmz' })
    expect(paths(back)).toEqual(KEPT)
  })

  it('Send by QR: the same file, and an empty layer’s picture doesn’t turn the small KML into a KMZ', async () => {
    const { input } = crewData()
    const ids = input.layers.map((l) => l.id)
    // What the export sheet decides with (ExportSheet.tsx): the layers that go, and the features.
    const going = exportSelection(input, ids)
    expect(qrSendFormatFor([...going.layers.map((l) => l.style), ...going.features])).toBe('kml')
    // Counting every ticked layer, the empty "Spot fires" (an imported picture as its symbol) would have.
    expect(qrSendFormatFor([...input.layers.map((l) => l.style), ...input.features])).toBe('kmz')

    const file = await buildExport(input, { ...everything(input, 'kml'), includePhotos: false })
    const back = await parseImportedFile(new File([file.content], file.filename, { type: file.mime }))
    expect(paths(back)).toEqual(KEPT)
  })

  it('the export sheet names the file after the one layer that goes, whatever empty layers are ticked with it', () => {
    const { input, placemarks, fireEdge } = crewData()
    const going = exportSelection(input, [placemarks.id, fireEdge.id])
    expect(going.tree.filter((t) => t.depth === 0).map((t) => t.layer.name)).toEqual(['Fire edge'])
  })

  it('GPX: every placemark, line and track, as before (GPX has no layers)', async () => {
    const { input } = crewData()
    const gpx = featuresToGpx(input, everything(input, 'gpx'))
    expect(gpx.match(/<wpt /g)).toHaveLength(1)
    expect(gpx.match(/<trk>/g)).toHaveLength(1)
    const file = await buildExport(input, everything(input, 'gpx'))
    expect(file.content).toBe(gpx)
  })

  it('CSV: columns only for layers that have placemarks in the file', () => {
    const { input } = crewData()
    const [header, ...rows] = featuresToCsv(input, everything(input, 'csv')).trim().split(/\r?\n/)
    expect(header.split(',')).toContain('DBH cm')
    // The form has no placemarks: a CSV has no room for it, so no empty "Crew" column.
    expect(header).not.toContain('Crew')
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('Hazards / Danger trees')
  })

  it('CSV round trip: the placemark comes back in its layer, with its value', async () => {
    const { input } = crewData()
    const file = await buildExport(input, everything(input, 'csv'))
    const back = await parseImportedFile(new File([file.content], file.filename, { type: file.mime }))
    expect(paths(back)).toEqual(['Hazards', 'Hazards / Danger trees'])
    expect(back.features.map((f) => [f.name, f.symbol, f.attributes])).toEqual([
      ['Danger tree 1', 'hazard', [{ k: 'DBH cm', v: '45' }]],
    ])
    expect(back.layers.find((l) => l.name === 'Danger trees')!.schema.map((s) => s.name)).toEqual(['DBH cm'])
  })

  it('GPX round trip: the same placemark and line come back', async () => {
    const { input } = crewData()
    const file = await buildExport(input, everything(input, 'gpx'))
    const back = await parseImportedFile(new File([file.content], file.filename, { type: file.mime }))
    expect(back.features.map((f) => [f.kind, f.name]).sort()).toEqual([
      ['line', 'Fire edge north'],
      ['pin', 'Danger tree 1'],
    ])
  })

  it('a sublayer ticked without its parent goes at the top; an empty parent of a full sublayer goes with it', () => {
    const { input, hazards, trees, spots } = crewData()
    const alone = exportSelection(input, [trees.id, spots.id])
    expect(alone.tree.map((t) => [t.layer.name, t.depth])).toEqual([['Danger trees', 0]])
    const withParent = exportSelection(input, [hazards.id, trees.id, spots.id])
    expect(withParent.tree.map((t) => [t.layer.name, t.depth])).toEqual([
      ['Hazards', 0],
      ['Danger trees', 1],
    ])
  })

  it('layersThatHold ends in a parent cycle', () => {
    const a = newLayer('A')
    const b = newLayer('B', { parentId: a.id })
    a.parentId = b.id
    expect(layersThatHold([a, b], [{ layerId: b.id }])).toEqual(new Set([a.id, b.id]))
    expect(layersThatHold([a, b], [])).toEqual(new Set())
  })
})

describe('an export of nothing but empty layers makes no file', () => {
  const formats: ExportFormat[] = ['kmz', 'kml', 'gpx', 'csv']

  it.each(formats)('%s: says there is nothing to export', async (format) => {
    const { input, placemarks, spots } = crewData()
    const opts = { ...everything(input, format), layerIds: [placemarks.id, spots.id] }
    await expect(buildExport(input, opts)).rejects.toBeInstanceOf(NothingToExport)
    await expect(buildExport(input, opts)).rejects.toThrow(
      format === 'csv'
        ? 'Nothing to export: the layers you picked have no placemarks, and a CSV holds placemarks only.'
        : 'Nothing to export: the layers you picked have no features.',
    )
  })

  it('nor of nothing ticked', async () => {
    const { input } = crewData()
    await expect(buildExport(input, { ...everything(input, 'kml'), layerIds: [] })).rejects.toBeInstanceOf(NothingToExport)
  })

  it('nor of a form alone: the export sheet asks for a layer with features, and so does the export', async () => {
    const { input, survey } = crewData()
    await expect(buildExport(input, { ...everything(input, 'kmz'), layerIds: [survey.id] })).rejects.toBeInstanceOf(
      NothingToExport,
    )
  })

  it('a CSV of lines only: no placemarks, so nothing to export', async () => {
    const { input, fireEdge } = crewData()
    await expect(buildExport(input, { ...everything(input, 'csv'), layerIds: [fireEdge.id] })).rejects.toThrow(
      'a CSV holds placemarks only',
    )
    // The same layer goes as KML.
    expect((await buildExport(input, { ...everything(input, 'kml'), layerIds: [fireEdge.id] })).filename).toMatch(/\.kml$/)
  })
})

describe('importing someone else’s file: a folder with nothing in it makes no layer', () => {
  const kml = (body: string, head = '') => `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Shared layers</name>
${head}
${body}
  </Document>
</kml>`
  const pm = (name: string, lng = -121.3, lat = 51.2) =>
    `<Placemark><name>${name}</name><Point><coordinates>${lng},${lat}</coordinates></Point></Placemark>`
  const read = (text: string): ImportResult => parseKmlBytes(strToU8(text), { fileName: 'Shared layers.kml', format: 'kml' })

  it('drops empty folders, at any depth, and keeps a folder whose only content is a sublayer', () => {
    const r = read(
      kml(`
    <Folder><name>Placemarks</name></Folder>
    <Folder><name>Hydrants</name>${pm('Hydrant 1')}<Folder><name>Old</name></Folder></Folder>
    <Folder><name>Division A</name><Folder><name>Empty too</name></Folder><Folder><name>Spots</name>${pm('Spot 1')}</Folder></Folder>
    <Folder><name>Nested empties</name><Folder><name>Inner</name><Folder><name>Innermost</name></Folder></Folder></Folder>`),
    )
    expect(paths(r)).toEqual(['Division A', 'Division A / Spots', 'Hydrants'])
    // Siblings numbered without gaps, in the file's order.
    expect(r.layers.filter((l) => !l.parentId).map((l) => [l.name, l.order])).toEqual([
      ['Hydrants', 0],
      ['Division A', 1],
    ])
    expect(r.layers.find((l) => l.name === 'Spots')!.order).toBe(0)
  })

  it('keeps an empty folder with attribute fields: Avenza’s “schema only” export, a form to fill in', () => {
    const avenzaSchema = (id: string, extra: string) => `
    <Schema id="${id}" name="${id}">
      <SimpleField type="string" name="Description"/>
      <SimpleField type="string" name="pdfmaps_photos"><displayName>Photos</displayName></SimpleField>
      <SimpleField type="string" name="Photo Name"/><SimpleField type="string" name="Photo Date"/>
      <SimpleField type="string" name="Photo Timestamp"/><SimpleField type="string" name="Photo Location"/>
      <SimpleField type="string" name="Photo Altitude"/><SimpleField type="string" name="Photo Orientation"/>
      <SimpleField type="string" name="Device Type"/>${extra}
    </Schema>`
    const folder = (name: string, schema: string, body = '') =>
      `<Folder><name>${name} </name><ExtendedData><SchemaData schemaUrl="#${schema}"/></ExtendedData>${body}</Folder>`
    const r = read(
      kml(
        [
          folder('Hydrant inspection', 'schema0'),
          folder('Plain layer', 'schema1'),
          folder('Hazards', 'schema1', pm('Hazard 1')),
        ].join('\n'),
        avenzaSchema('schema0', '<SimpleField type="string" name="Status"/>') + avenzaSchema('schema1', ''),
      ),
    )
    // "Plain layer" has only Avenza's own fields, which every Avenza layer has: nothing in it.
    expect(paths(r)).toEqual(['Hazards', 'Hydrant inspection'])
    const form = r.layers.find((l) => l.name === 'Hydrant inspection')!
    expect(form.schema.map((f) => f.name)).toContain('Status')
  })

  it('a file of nothing but empty folders still says it has no map features', () => {
    expect(() => read(kml('<Folder><name>Placemarks</name></Folder><Folder><name>Tracks</name></Folder>'))).toThrow(
      'KML contains no map features',
    )
  })

  it('a placemark with no usable coordinates leaves no empty layer behind', () => {
    const r = read(kml(`<Folder><name>Broken</name><Placemark><name>Nowhere</name></Placemark></Folder>${pm('Loose 1')}`))
    expect(paths(r)).toEqual(['Shared layers'])
    expect(r.warnings).toContain('1 item without usable coordinates skipped')
  })

  it('KMZ: a picture only an empty folder used isn’t kept; one a pin uses is', async () => {
    const styles = `
    <Style id="used"><IconStyle><Icon><href>files/used.png</href></Icon></IconStyle></Style>
    <Style id="unused"><IconStyle><Icon><href>files/unused.png</href></Icon></IconStyle></Style>`
    const doc = kml(
      `<Folder><name>Empty</name><styleUrl>#unused</styleUrl></Folder>
    <Folder><name>Pins</name><Placemark><name>Pin 1</name><styleUrl>#used</styleUrl><Point><coordinates>-121.3,51.2</coordinates></Point></Placemark></Folder>`,
      styles,
    )
    const zip = zipSync({
      'doc.kml': strToU8(doc),
      'files/used.png': await bytesOf(fakeImage('png', 'used')),
      'files/unused.png': await bytesOf(fakeImage('png', 'unused')),
    })
    const r = parseKmz(zip, { fileName: 'Shared layers.kmz', format: 'kmz' })
    expect(paths(r)).toEqual(['Pins'])
    expect(r.icons.map((i) => i.name)).toEqual(['files/used.png'])
    expect(r.features[0].symbol).toBe(`icon-${r.icons[0].id}`)
  })

  it('CSV: a layer path whose rows have no usable coordinates makes no layer', () => {
    const r = parseCsvText(
      ['Name,Latitude,Longitude,Layer', 'Pump 1,51.2,-121.3,Water', 'Spot 1,,,Spot fires', 'Spot 2,x,y,Spot fires'].join('\n'),
      { fileName: 'points.csv' },
    )
    expect(paths(r)).toEqual(['Water'])
    expect(r.warnings).toContain('2 items without usable coordinates skipped')
  })

  it('GeoJSON: a file with no features says so instead of making an empty layer', async () => {
    const empty = new File([JSON.stringify({ type: 'FeatureCollection', features: [] })], 'nothing.geojson')
    await expect(parseImportedFile(empty)).rejects.toThrow('GeoJSON contains no map features')
  })

  it('zipped shapefiles: one with no shapes makes no sublayer', async () => {
    const hydrants = pointShapefile([{ x: -121.3, y: 51.2, attrs: ['Hydrant A'] }], [{ name: 'NAME', type: 'C', len: 20 }])
    const none = pointShapefile([], [{ name: 'NAME', type: 'C', len: 20 }])
    const entries = (n: string, s: typeof hydrants) => ({
      [`${n}.shp`]: s.shp,
      [`${n}.shx`]: s.shx,
      [`${n}.dbf`]: s.dbf,
      [`${n}.prj`]: s.prj,
    })
    const file = new File([zipSync({ ...entries('hydrants', hydrants), ...entries('removed', none) }) as Uint8Array<ArrayBuffer>], 'Assets.zip')
    const r = await parseImportedFile(file)
    expect(paths(r)).toEqual(['Assets', 'Assets / hydrants'])
  })
})
