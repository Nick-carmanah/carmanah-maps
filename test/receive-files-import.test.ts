// @vitest-environment jsdom
/**
 * The files the receiver hands on (src/lib/receive-files.ts) are ones the
 * app's own importers read: layers through parseImportedFile, a GeoPDF
 * through the GeoPDF reader. The senders here behave like WhatsApp and
 * Android file managers: no usable name, and a type that says nothing.
 * Every file is made in the test.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { parseGeoPdfRegions } from '../src/lib/geopdf'
import { parseImportedFile } from '../src/lib/importers'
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

/** Hand files over and import them the way the app's `handleFiles` does. */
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
      for (const file of received) {
        if (file.name.toLowerCase().endsWith('.pdf')) {
          const regions = await parseGeoPdfRegions(new Uint8Array(await file.arrayBuffer()))
          maps.push({ file: file.name, regions: regions.length })
        } else {
          layers.push({ file: file.name, features: (await parseImportedFile(file)).features.length })
        }
      }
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
})
