// @vitest-environment jsdom
/**
 * Telling files apart by content (src/lib/importers.ts). On a phone the
 * picker lets any file through (src/lib/import-accept.ts) and names don't
 * always carry an extension, so: a PDF is known by its "%PDF-" header and
 * goes to the GeoPDF importer; a file that is no map file gets one plain
 * message; everything that worked by content before still works.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import { isPdfBytes, isPdfFile, NOT_A_MAP_FILE, parseImportedFile, withPdfName } from '../src/lib/importers'
import { buildGeoPdf, FIELD_MAP, TABLOID_LANDSCAPE } from './fixtures/geopdf-builder'
import { GOOGLE_KML, bytesOf } from './fixtures/layers'

const file = (content: string | Uint8Array, name: string) =>
  new File([content as string | Uint8Array<ArrayBuffer>], name)

/** Bytes that are no format at all. */
const noise = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i * 37 + 11) % 251)

const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    out.set(p, at)
    at += p.length
  }
  return out
}

const GPX = `<?xml version="1.0"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1">
  <wpt lat="50.5" lon="-120.5"><name>Gate</name></wpt>
</gpx>`

const GEOJSON = JSON.stringify({
  type: 'FeatureCollection',
  features: [{ type: 'Feature', properties: { name: 'Tank' }, geometry: { type: 'Point', coordinates: [-120.4, 50.6] } }],
})

describe('a PDF is known by its content', async () => {
  const pdf = (await buildGeoPdf([{ size: TABLOID_LANDSCAPE, frames: [FIELD_MAP] }])).bytes

  it('finds the %PDF- header at the start of a real PDF', () => {
    expect(isPdfBytes(pdf)).toBe(true)
    expect(isPdfBytes(pdf.subarray(0, 1024))).toBe(true)
  })

  it('allows junk before the header, within the first 1024 bytes only', () => {
    expect(isPdfBytes(concat(noise(600), pdf))).toBe(true)
    expect(isPdfBytes(concat(noise(1019), pdf))).toBe(true)
    expect(isPdfBytes(concat(noise(1020), pdf))).toBe(false)
    expect(isPdfBytes(concat(noise(4000), pdf))).toBe(false)
  })

  it('does not call other files PDFs', () => {
    expect(isPdfBytes(strToU8(GOOGLE_KML))).toBe(false)
    expect(isPdfBytes(noise(2000))).toBe(false)
    expect(isPdfBytes(new Uint8Array())).toBe(false)
    // A zip with a PDF stored inside has "%PDF-" near its start, and is still a zip.
    const zipped = zipSync({ 'map.pdf': [pdf, { level: 0 }] })
    expect(new TextDecoder('latin1').decode(zipped.subarray(0, 1024))).toContain('%PDF-')
    expect(isPdfBytes(zipped)).toBe(false)
  })

  it('treats a file as a PDF by content or by name', async () => {
    expect(await isPdfFile(file(pdf, 'North sheet'))).toBe(true) // no extension
    expect(await isPdfFile(file(pdf, 'North sheet.bin'))).toBe(true)
    expect(await isPdfFile(file(pdf, 'North sheet.PDF'))).toBe(true)
    // Named .pdf but not one: still sent to the PDF reader, which says what is wrong.
    expect(await isPdfFile(file(noise(300), 'broken.pdf'))).toBe(true)
    expect(await isPdfFile(file(GOOGLE_KML, 'notes.kml'))).toBe(false)
    expect(await isPdfFile(file(GOOGLE_KML, 'notes'))).toBe(false)
    expect(await isPdfFile(file(noise(300), 'random.bin'))).toBe(false)
  })

  it('gives a PDF without the extension its ".pdf"', async () => {
    const named = file(pdf, 'North sheet.pdf')
    expect(withPdfName(named)).toBe(named)
    for (const name of ['North sheet', 'North sheet ']) {
      const fixed = withPdfName(file(pdf, name))
      expect([fixed.name, fixed.type]).toEqual(['North sheet.pdf', 'application/pdf'])
      expect(await bytesOf(fixed)).toEqual(pdf)
    }
    expect(withPdfName(file(pdf, '')).name).toBe('map.pdf')
  })

  it('says a PDF is not a layer file if one reaches the layer importer', async () => {
    await expect(parseImportedFile(file(pdf, 'North sheet'))).rejects.toThrow(NOT_A_MAP_FILE)
  })
})

describe('a file that is no map file gets one plain message', () => {
  it('names the formats the app reads', () => {
    expect(NOT_A_MAP_FILE).toBe(
      "This isn't a map file the app can read. It reads KML, KMZ, GPX, GeoJSON, CSV, zipped shapefiles and GeoPDF.",
    )
  })

  it.each([
    ['random bytes named .bin', noise(400), 'random.bin'],
    ['random bytes with no extension', noise(400), 'download'],
    ['a photo', concat(Uint8Array.of(0xff, 0xd8, 0xff, 0xe0), noise(200)), 'IMG_0001.jpg'],
    ['a PNG with no extension', concat(Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), noise(200)), 'image'],
    ['plain text', 'Meet at the gate at 07:00', 'note'],
    ['a web page saved instead of the file', '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sign in</title></head><body><p>Sign in</body></html>', 'download'],
    ['well-formed XML that is not KML', '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><p>Sign in</p></body></html>', 'page.html'],
    ['some other XML', '<?xml version="1.0"?><settings><unit>m</unit></settings>', 'settings.plist'],
  ])('%s', async (_what, content, name) => {
    await expect(parseImportedFile(file(content, name))).rejects.toThrow(NOT_A_MAP_FILE)
  })
})

describe('what worked by content still works', () => {
  it('reads a KML with no extension, with or without a byte order mark', async () => {
    for (const bytes of [strToU8(GOOGLE_KML), concat(Uint8Array.of(0xef, 0xbb, 0xbf), strToU8(GOOGLE_KML))]) {
      const r = await parseImportedFile(file(bytes, 'Field notes'))
      expect(r.features.map((f) => f.name)).toEqual(['Spot fire', 'Island', 'Combo', 'Combo'])
    }
  })

  it('reads a UTF-16 KML with no extension', async () => {
    const utf16 = new Uint8Array(2 + GOOGLE_KML.length * 2)
    utf16.set([0xff, 0xfe])
    for (let i = 0; i < GOOGLE_KML.length; i++) {
      const c = GOOGLE_KML.charCodeAt(i)
      utf16.set([c & 0xff, c >> 8], 2 + i * 2)
    }
    const r = await parseImportedFile(file(utf16, 'Field notes'))
    expect(r.features).toHaveLength(4)
  })

  it('reads a KML under a name with another extension', async () => {
    const r = await parseImportedFile(file(GOOGLE_KML, 'notes.xml'))
    expect(r.features).toHaveLength(4)
    expect((await parseImportedFile(file(GOOGLE_KML, 'notes.dat'))).features).toHaveLength(4)
  })

  it('reads GPX, GeoJSON and a zipped KML with no extension', async () => {
    expect((await parseImportedFile(file(GPX, 'gate'))).features.map((f) => f.name)).toEqual(['Gate'])
    expect((await parseImportedFile(file(GEOJSON, 'tank'))).features.map((f) => f.name)).toEqual(['Tank'])
    const kmz = zipSync({ 'doc.kml': strToU8(GOOGLE_KML) })
    expect((await parseImportedFile(file(kmz, 'notes'))).features).toHaveLength(4)
  })

  it('keeps the KML reader\'s own errors for a file named .kml', async () => {
    await expect(parseImportedFile(file(noise(400), 'broken.kml'))).rejects.toThrow('Not a valid KML file')
    await expect(parseImportedFile(file('<kml><Document></Document></kml>', 'empty.kml'))).rejects.toThrow(
      'KML contains no map features',
    )
    // The same empty KML with no extension: it is KML, so the KML error, not the plain message.
    await expect(parseImportedFile(file('<kml><Document></Document></kml>', 'empty'))).rejects.toThrow(
      'KML contains no map features',
    )
  })

  it('keeps the CSV, GeoJSON and shapefile errors', async () => {
    await expect(parseImportedFile(file('name,notes\nA,b\n', 'list.csv'))).rejects.toThrow(
      'CSV needs latitude and longitude columns',
    )
    await expect(parseImportedFile(file('name,lat,lon\n', 'empty.csv'))).rejects.toThrow('CSV has no rows')
    await expect(parseImportedFile(file('{"type":', 'cut-off.geojson'))).rejects.toThrow('Not a valid GeoJSON file')
    await expect(parseImportedFile(file(noise(200), 'parcels.shp'))).rejects.toThrow('Shapefiles must be zipped')
    await expect(parseImportedFile(file(zipSync({ 'readme.txt': strToU8('hello') }), 'stuff.zip'))).rejects.toThrow(
      'Archive has no KML, shapefile, GPX or CSV inside',
    )
  })
})
