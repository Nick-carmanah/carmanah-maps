// @vitest-environment jsdom
/**
 * The files the receiver hands on (src/lib/receive-files.ts) are ones the
 * app's own importers read: layers through parseImportedFile, a GeoPDF
 * through the GeoPDF reader, told apart the way the app's import does it.
 * The senders here behave like WhatsApp and Android file managers: no
 * usable name, and a type that says nothing. Every file is made in the test.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { parseGeoPdfRegions } from '../src/lib/geopdf'
import { isPdfFile, NOT_A_MAP_FILE, parseImportedFile, withPdfName } from '../src/lib/importers'
import { FileReceiver, type IncomingFile } from '../src/lib/receive-files'
import { buildGeoPdf, FIELD_MAP, TABLOID_LANDSCAPE } from './fixtures/geopdf-builder'

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Test perimeter</name>
<Placemark><name>Pump site</name><Point><coordinates>-123.1,49.5,0</coordinates></Point></Placemark>
<Placemark><name>Guard</name><LineString><coordinates>-123.1,49.5,0 -123.2,49.6,0</coordinates></LineString></Placemark>
</Document></kml>`
const GPX = `<?xml version="1.0"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="49.5" lon="-123.1"><name>Camp</name></wpt></gpx>`
const CSV = 'name,latitude,longitude\nHelispot,49.5,-123.1\nStaging,49.6,-123.2\n'

/** Hand files over and import them the way the app's `handleFiles` and `importFile` do. */
async function receive(files: IncomingFile[]) {
  const layers: { file: string; features: number }[] = []
  const maps: { file: string; regions: number }[] = []
  const errors: string[] = []
  const receiver = new FileReceiver({
    location: { protocol: 'https:', host: 'maps.example', href: 'https://maps.example/' },
    fetch: async () => new Response('', { status: 404 }),
    capacitor: () => null,
    storage: null,
    session: null,
    reloaded: false,
    now: () => 0,
  })
  receiver.connect({
    async importFiles(received) {
      const outcomes: (string | null)[] = []
      for (const file of received) {
        try {
          if (await isPdfFile(file)) {
            const pdf = withPdfName(file)
            const regions = await parseGeoPdfRegions(new Uint8Array(await pdf.arrayBuffer()))
            maps.push({ file: pdf.name, regions: regions.length })
          } else {
            layers.push({ file: file.name, features: (await parseImportedFile(file)).features.length })
          }
          outcomes.push(null)
        } catch (err) {
          errors.push(`${file.name.trim()}: ${(err as Error).message}`)
          outcomes.push((err as Error).message)
        }
      }
      return outcomes
    },
    notify: (message, isError) => void (isError && errors.push(message)),
  })
  const result = await receiver.api.importFiles(files)
  return { result, layers, maps, errors }
}

describe('received files reach the app’s importers', () => {
  it('layers sent with no usable name or type', async () => {
    const octet = 'application/octet-stream'
    const { result, layers, errors } = await receive([
      { name: '', bytes: strToU8(KML), type: octet },
      { name: 'DOC-20261224-WA0003', bytes: zipSync({ 'doc.kml': strToU8(KML) }), type: octet },
      { name: '1000023987', bytes: strToU8(GPX), type: 'text/xml' },
      { name: 'points', bytes: strToU8(CSV), type: 'text/comma-separated-values' },
    ])
    expect(errors).toEqual([])
    expect(result.rejected).toEqual([])
    expect(layers).toEqual([
      { file: 'Shared file.kml', features: 2 },
      { file: 'DOC-20261224-WA0003', features: 2 },
      { file: '1000023987.gpx', features: 1 },
      { file: 'points.csv', features: 2 },
    ])
  })

  it('a GeoPDF sent with no usable name or type', async () => {
    const { bytes } = await buildGeoPdf([{ size: TABLOID_LANDSCAPE, frames: [FIELD_MAP] }])
    const { result, maps, layers, errors } = await receive([
      { name: 'DOC-20261224-WA0004', bytes, type: 'application/octet-stream' },
    ])
    expect(errors).toEqual([])
    expect(result.accepted).toEqual(['DOC-20261224-WA0004.pdf'])
    expect(maps).toEqual([{ file: 'DOC-20261224-WA0004.pdf', regions: 1 }])
    expect(layers).toEqual([])
  })

  it('a photo or a document gets the importer’s one message, as from the file picker', async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x48])
    const { result, layers, maps, errors } = await receive([
      { name: 'IMG_2041.jpg', bytes: jpeg, type: 'image/jpeg' },
      { name: 'Notes', bytes: strToU8('Meet at the staging area at 0700.'), type: 'text/plain' },
    ])
    // The host is told the importer's reason; the person sees it once, from the importer.
    expect(result).toEqual({
      accepted: [],
      rejected: [
        { name: 'IMG_2041.jpg', reason: NOT_A_MAP_FILE },
        { name: 'Notes', reason: NOT_A_MAP_FILE },
      ],
    })
    expect(layers).toEqual([])
    expect(maps).toEqual([])
    expect(errors).toEqual([`IMG_2041.jpg: ${NOT_A_MAP_FILE}`, `Notes: ${NOT_A_MAP_FILE}`])
  })
})
