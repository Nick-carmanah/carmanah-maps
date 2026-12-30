// @vitest-environment jsdom
/**
 * Follow-ups from the review of "empty layers stay home" (#61):
 *
 * - A form is a form on both phones. An empty layer whose only field was
 *   named "Description" or "pdfmaps_photos" (Avenza's built-ins, read as a
 *   pin's notes and photos) or like one of Avenza's seven photo fields
 *   ("Device Type") was sent as a form and then dropped on the phone that
 *   opened the file. Export and import now ask the same question
 *   (layers.ts, isFormField), whoever made the layer.
 * - A GeoJSON file whose features all lack usable coordinates says how many
 *   were skipped, as the warning used to.
 * - "Nothing to export" is said in its own words, not as a failed export.
 *
 * All names and places are made up.
 */
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { strToU8 } from 'fflate'
import { buildExport, exportProblem, exportSelection, NothingToExport, type ExportFormat, type ExportInput } from '../src/lib/export'
import type { UserFeature } from '../src/lib/features'
import { geojsonToImport, parseImportedFile } from '../src/lib/importers'
import { parseKmlBytes, parseKmz } from '../src/lib/kml'
import { AVENZA_PHOTO_FIELDS, isFormField, layersThatHold, newLayer, NOTES_FIELD, PHOTOS_FIELD, type ImportResult, type Layer } from '../src/lib/layers'
import { bytesOf } from './fixtures/layers'

const T0 = Date.parse('2026-12-29T18:00:00Z')

/** A pin in a "Fire edge" layer (a file needs a feature) and an empty form with these fields. */
function withForm(fields: string[], formFrom?: 'file'): ExportInput & { form: Layer } {
  const full = newLayer('Fire edge', { order: 0 })
  const form = newLayer('Plot survey', {
    order: 1,
    schema: fields.map((name) => ({ name, type: 'string' as const })),
    // A layer that came in a file (from Avenza, say) carries where it came from.
    ...(formFrom === 'file' ? { source: { kind: 'import' as const, fileName: 'Survey.kml', format: 'kml' as const, importedAt: T0 } } : {}),
  })
  const pin: UserFeature = {
    id: 'pin-1',
    kind: 'pin',
    name: 'Pump site 1',
    notes: '',
    color: '#e11d1d',
    coordinates: [-121.3, 51.2],
    layerId: full.id,
    createdAt: T0,
    updatedAt: T0,
  }
  return { layers: [full, form], features: [pin], form }
}

async function roundTrip(input: ExportInput, format: ExportFormat): Promise<ImportResult> {
  const file = await buildExport(input, {
    format,
    layerIds: input.layers.map((l) => l.id),
    includePhotos: false,
    tracksAsLines: false,
    docName: 'Carmanah Maps export',
  })
  if (format === 'kmz') return parseKmz(await bytesOf(file.content as Blob), { fileName: file.filename, format: 'kmz' })
  return parseKmlBytes(strToU8(file.content as string), { fileName: file.filename, format: 'kml' })
}

const sent = (input: ExportInput & { form: Layer }) =>
  exportSelection(input, input.layers.map((l) => l.id)).layers.some((l) => l.id === input.form.id)
const arrived = (r: ImportResult) => r.layers.find((l) => l.name === 'Plot survey')

const RESERVED = [NOTES_FIELD, PHOTOS_FIELD, ...AVENZA_PHOTO_FIELDS]

describe('a form is a form on both phones', () => {
  it('the names that make no form: Avenza’s two built-ins and its seven photo fields', () => {
    expect(RESERVED).toEqual([
      'Description',
      'pdfmaps_photos',
      'Photo Name',
      'Photo Date',
      'Photo Timestamp',
      'Photo Location',
      'Photo Altitude',
      'Photo Orientation',
      'Device Type',
    ])
    for (const name of RESERVED) expect(isFormField(name), name).toBe(false)
    for (const name of ['Crew', 'description', 'Device', 'Photo', 'DBH cm']) expect(isFormField(name), name).toBe(true)
    for (const name of ['', '   ']) expect(isFormField(name), JSON.stringify(name)).toBe(false)
  })

  it('“Description” alone: not sent, so nothing arrives empty-handed', async () => {
    const input = withForm(['Description'])
    expect(sent(input)).toBe(false)
    for (const format of ['kml', 'kmz'] as const) expect(arrived(await roundTrip(input, format)), format).toBeUndefined()
  })

  it('“Device Type” alone, in a form made on this phone: not sent, as for one that came in a file', async () => {
    for (const from of [undefined, 'file'] as const) {
      const input = withForm(['Device Type'], from)
      expect(sent(input), from ?? 'made here').toBe(false)
      expect(arrived(await roundTrip(input, 'kml'))).toBeUndefined()
    }
  })

  it('a form with a field of its own goes, and arrives with its fields: Avenza’s photo field names too, its two built-ins never', async () => {
    // The KML writer and reader both leave out Description and pdfmaps_photos:
    // every layer has them as the pin's notes and photos, never as fields.
    const cases: [string[], string[]][] = [
      [['Device Type', 'Crew'], ['Device Type', 'Crew']],
      [['Description', 'Crew'], ['Crew']],
      [['pdfmaps_photos', 'Crew'], ['Crew']],
    ]
    for (const [fields, back] of cases) {
      const input = withForm(fields)
      expect(sent(input), fields.join(', ')).toBe(true)
      for (const format of ['kml', 'kmz'] as const) {
        const form = arrived(await roundTrip(input, format))
        expect(form, `${fields.join(', ')} ${format}`).toBeDefined()
        expect(form!.schema.map((f) => f.name), `${fields.join(', ')} ${format}`).toEqual(back)
      }
    }
  })

  it('for every name, made here or from a file, through KML and KMZ: sent exactly when it arrives', async () => {
    const names = [...RESERVED, 'Crew', 'description', 'Photo', 'Hose m']
    for (const name of names) {
      for (const from of [undefined, 'file'] as const) {
        const input = withForm([name], from)
        for (const format of ['kml', 'kmz'] as const) {
          const back = await roundTrip(input, format)
          const label = `${JSON.stringify(name)} ${from ?? 'made here'} ${format}`
          expect(!!arrived(back), label).toBe(sent(input))
          expect(sent(input), label).toBe(isFormField(name))
          // And on the phone that opened it, the same rule says the same.
          const form = arrived(back)
          if (form) expect(layersThatHold(back.layers, back.features).has(form.id), label).toBe(true)
        }
      }
    }
  })

  it('an Avenza layer re-sent from this phone: photo fields alone are no form, a field of its own is', () => {
    expect(sent(withForm([...AVENZA_PHOTO_FIELDS], 'file'))).toBe(false)
    expect(sent(withForm([...AVENZA_PHOTO_FIELDS, 'Status'], 'file'))).toBe(true)
  })
})

describe('a GeoJSON file with nothing usable says what was skipped', () => {
  const file = (features: unknown[]) =>
    new File([JSON.stringify({ type: 'FeatureCollection', features })], 'Spot fires.geojson')
  const noWhere = (name: string) => ({ type: 'Feature', properties: { name }, geometry: null })

  it('counts the features with no usable coordinates', async () => {
    await expect(parseImportedFile(file([noWhere('a'), noWhere('b'), noWhere('c')]))).rejects.toThrow(
      'GeoJSON contains no map features: 3 items without usable coordinates skipped',
    )
    await expect(parseImportedFile(file([noWhere('a')]))).rejects.toThrow(
      'GeoJSON contains no map features: 1 item without usable coordinates skipped',
    )
  })

  it('an empty file says only that it has no map features', async () => {
    await expect(parseImportedFile(file([]))).rejects.toThrow(/^GeoJSON contains no map features$/)
  })

  it('one usable feature among them imports, with the warning as before', async () => {
    const r = await parseImportedFile(file([noWhere('a'), { type: 'Feature', properties: { name: 'b' }, geometry: { type: 'Point', coordinates: [-121.3, 51.2] } }]))
    expect(r.features.map((f) => f.name)).toEqual(['b'])
    expect(r.warnings).toContain('1 item without usable coordinates skipped')
  })

  it('the old data’s one-time move to layers (mydata.ts) still takes an empty one, as before', () => {
    const r = geojsonToImport('Old overlay', { type: 'FeatureCollection', features: [noWhere('a')] }, { kind: 'import', fileName: 'x', format: 'geojson' })
    expect(r.layers.map((l) => l.name)).toEqual(['Old overlay'])
    expect(r.warnings).toEqual(['1 item without usable coordinates skipped'])
  })
})

describe('what the app says when an export makes no file', () => {
  it('nothing to export: in its own words, not as a failure', () => {
    expect(exportProblem(new NothingToExport('kml'))).toBe('Nothing to export: the layers you picked have no features.')
    expect(exportProblem(new NothingToExport('csv'))).toBe(
      'Nothing to export: the layers you picked have no placemarks, and a CSV holds placemarks only.',
    )
  })

  it('anything else: “Export failed”, in plain words', () => {
    expect(exportProblem(new DOMException('The current transaction exceeded its quota limitations.', 'QuotaExceededError'))).toMatch(
      /^Export failed: this phone is full\./,
    )
    expect(exportProblem(new TypeError("Cannot read properties of undefined (reading 'x')"))).toMatch(/^Export failed: something went wrong/)
  })
})
