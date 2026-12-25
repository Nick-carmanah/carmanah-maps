// @vitest-environment jsdom
/**
 * Built-in (reference) layers (src/lib/reference-layers.ts,
 * docs/built-in-layers.md): reading the index files, merging the committed
 * and the local one, loading a pack only when it's first switched on, the
 * per-person on/off choices, and the rule that built-in pins are never part
 * of My Data (not stored, not exported) until someone copies one.
 *
 * The pack used here is the synthetic sample in public/reference/sample/:
 * invented places and 555 phone numbers, in the shape Avenza Maps exports.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { featuresToCsv, featuresToGpx, featuresToKml, exportSelection, type ExportOptions } from '../src/lib/export'
import type { UserFeature } from '../src/lib/features'
import { newLayer } from '../src/lib/layers'
import {
  asOfLabel,
  copyToMyData,
  groupReferencePacks,
  groupState,
  INDEX_RETRY_GAP_MS,
  isReferenceId,
  loadReferenceOff,
  mergeReferencePacks,
  parseReferenceIndex,
  referenceFields,
  ReferenceLibrary,
  referenceLayerId,
  referenceNotice,
  referencePackId,
  sanitizeReferenceOff,
  saveReferenceOff,
  toggleGroupOff,
  togglePackOff,
  type ReferencePack,
} from '../src/lib/reference-layers'
import { referenceGeoJSON } from '../src/map/reference-layers'
import { listFeatures, listLayers } from '../src/lib/store'
import { ownerPrefKey, removeOwnerPrefs } from '../src/lib/storage/prefs'

const SAMPLE_DIR = join(__dirname, '../public/reference/sample')
const SAMPLE_KML = readFileSync(join(SAMPLE_DIR, 'sample-medical-centres.kml'), 'utf8')
const SAMPLE_INDEX = readFileSync(join(SAMPLE_DIR, 'index.json'), 'utf8')

const entry = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  title: `Pack ${id}`,
  group: 'Medical centres',
  file: `${id}.kml`,
  ...more,
})
const indexOf = (...packs: unknown[]) => JSON.stringify({ version: 1, packs })

/** A build's static files: answers what it has, 404 (an HTML page) for the rest. */
function server(files: Record<string, string>) {
  const requests: string[] = []
  const fetch = (async (input: RequestInfo | URL) => {
    const url = String(input)
    requests.push(url)
    return url in files
      ? new Response(files[url])
      : new Response('<!doctype html><title>Not found</title>', { status: 404 })
  }) as typeof globalThis.fetch
  return { fetch, requests, files }
}

const SAMPLE_FILES = {
  '/reference/index.json': indexOf(),
  '/reference/sample/index.json': SAMPLE_INDEX,
  '/reference/sample/sample-medical-centres.kml': SAMPLE_KML,
}

async function loadSample() {
  const s = server(SAMPLE_FILES)
  const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json', 'sample/index.json'], fetch: s.fetch })
  const [pack] = await library.loadIndex()
  return { ...s, library, pack, pins: await library.loadPack(pack) }
}

describe('the index file', () => {
  it('reads the sample index: id, title, group, file, symbol, as-of date, credit, pin count', () => {
    const { packs, problems } = parseReferenceIndex(JSON.parse(SAMPLE_INDEX), '/maps/reference/sample/')
    expect(problems).toEqual([])
    expect(packs).toEqual([
      {
        id: 'sample-medical',
        title: 'Sample fire centre',
        group: 'Medical centres',
        file: 'sample-medical-centres.kml',
        url: '/maps/reference/sample/sample-medical-centres.kml',
        symbol: 'medical',
        asOf: '2025-03',
        credit: 'Invented sample data. Not real places or phone numbers.',
        pins: 6,
      },
    ])
  })

  it('takes file names as Avenza writes them (spaces, a space before .kml) and trims titles', () => {
    const { packs, problems } = parseReferenceIndex(
      { version: 1, packs: [entry('cariboo', { file: 'SFC medical centre .kml', title: ' Cariboo Fire Centre ', group: ' Medical centres ' })] },
      '/reference/local/',
    )
    expect(problems).toEqual([])
    expect(packs[0]).toMatchObject({
      title: 'Cariboo Fire Centre',
      group: 'Medical centres',
      file: 'SFC medical centre .kml',
      url: '/reference/local/SFC%20medical%20centre%20.kml',
    })
  })

  it('needs only id, title and file; a pack with no group goes under "Other"', () => {
    const { packs, problems } = parseReferenceIndex({ version: 1, packs: [{ id: 'a', title: 'A', file: 'a.kml' }] }, '/reference/')
    expect(problems).toEqual([])
    expect(packs).toEqual([{ id: 'a', title: 'A', group: 'Other', file: 'a.kml', url: '/reference/a.kml' }])
  })

  it('leaves out entries it cannot use, says why, and keeps the rest', () => {
    const { packs, problems } = parseReferenceIndex(
      {
        version: 1,
        packs: [
          entry('good'),
          entry('Bad Id'),
          entry('no-title', { title: '  ' }),
          entry('folder', { file: '../secret.kml' }),
          entry('nested', { file: 'more/a.kml' }),
          entry('not-kml', { file: 'a.kmz' }),
          entry('good'),
          'nonsense',
        ],
      },
      '/reference/',
    )
    expect(packs.map((p) => p.id)).toEqual(['good'])
    expect(problems).toHaveLength(7)
    expect(problems[0]).toMatch(/pack 2 \("Bad Id"\): "id"/)
    expect(problems[2]).toMatch(/pack 4 \("folder"\): "file"/)
    expect(problems[5]).toMatch(/listed twice/)
  })

  it('keeps a pack whose optional fields are wrong, without those fields', () => {
    const { packs, problems } = parseReferenceIndex(
      { version: 1, packs: [entry('a', { symbol: 'no-such-symbol', asOf: 'October 2024', pins: '8', credit: 7 })] },
      '/reference/',
    )
    expect(packs).toEqual([{ id: 'a', title: 'Pack a', group: 'Medical centres', file: 'a.kml', url: '/reference/a.kml' }])
    expect(problems).toHaveLength(3)
  })

  it('accepts our own symbols and NWCG symbols', () => {
    const { packs } = parseReferenceIndex(
      { version: 1, packs: [entry('a', { symbol: 'medical' }), entry('b', { symbol: 'nwcg-helispot' })] },
      '/reference/',
    )
    expect(packs.map((p) => p.symbol)).toEqual(['medical', 'nwcg-helispot'])
  })

  it('reads nothing from a file that is not an index, or is a newer format', () => {
    for (const raw of [null, [], 'text', {}, { version: 1, packs: {} }, { version: 2, packs: [entry('a')] }]) {
      const { packs, problems } = parseReferenceIndex(raw, '/reference/')
      expect(packs).toEqual([])
      expect(problems).toHaveLength(1)
    }
  })
})

describe('merging the committed index with the local one', () => {
  const pack = (id: string, more: Partial<ReferencePack> = {}): ReferencePack => ({
    id,
    title: id,
    group: 'Medical centres',
    file: `${id}.kml`,
    url: `/reference/${id}.kml`,
    ...more,
  })

  it('lists committed packs, then local ones, and groups them in that order', () => {
    const merged = mergeReferencePacks([
      [pack('coastal'), pack('fuel', { group: 'Fuel caches' })],
      [pack('cariboo'), pack('kamloops')],
    ])
    expect(merged.map((p) => p.id)).toEqual(['coastal', 'fuel', 'cariboo', 'kamloops'])
    expect(groupReferencePacks(merged).map((g) => [g.name, g.packs.map((p) => p.id)])).toEqual([
      ['Medical centres', ['coastal', 'cariboo', 'kamloops']],
      ['Fuel caches', ['fuel']],
    ])
  })

  it('lets a local pack stand in for a committed one with the same id, in its place', () => {
    const merged = mergeReferencePacks([
      [pack('cariboo', { asOf: '2024-10' }), pack('coastal')],
      [pack('cariboo', { asOf: '2026-05', url: '/reference/local/cariboo.kml' })],
    ])
    expect(merged.map((p) => [p.id, p.asOf])).toEqual([
      ['cariboo', '2026-05'],
      ['coastal', undefined],
    ])
    expect(merged[0].url).toBe('/reference/local/cariboo.kml')
  })

  it('reads both index files of a build that has a local folder', async () => {
    const s = server({
      '/maps/reference/index.json': indexOf(entry('coastal')),
      '/maps/reference/local/index.json': indexOf(entry('cariboo', { file: 'SFC medical centre .kml' })),
    })
    const library = new ReferenceLibrary({ baseUrl: '/maps/', indexes: ['index.json', 'local/index.json'], fetch: s.fetch })
    const packs = await library.loadIndex()
    expect(packs.map((p) => [p.id, p.url])).toEqual([
      ['coastal', '/maps/reference/coastal.kml'],
      ['cariboo', '/maps/reference/local/SFC%20medical%20centre%20.kml'],
    ])
    expect(library.problems).toEqual([])
    expect(s.requests).toEqual(['/maps/reference/index.json', '/maps/reference/local/index.json'])
  })

  it('never asks for a local index the build does not have', async () => {
    const s = server({ '/reference/index.json': indexOf(entry('coastal')) })
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json'], fetch: s.fetch })
    expect((await library.loadIndex()).map((p) => p.id)).toEqual(['coastal'])
    expect(s.requests).toEqual(['/reference/index.json'])
    expect(library.problems).toEqual([])
  })

  it('has no packs and no error when a build has no index at all', async () => {
    const s = server({})
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: [], fetch: s.fetch })
    expect(await library.loadIndex()).toEqual([])
    expect(s.requests).toEqual([])
    expect(library.problems).toEqual([])
  })

  it('carries on with the committed packs when the local index is missing, unreadable or unreachable', async () => {
    const answers: Record<string, () => Response | Promise<Response>> = {
      missing: () => new Response('<!doctype html><title>Not found</title>', { status: 404 }),
      // A host that answers every unknown address with its home page.
      'a web page': () => new Response('<!doctype html><title>Carmanah</title>', { status: 200 }),
      'not an index': () => new Response('{"packs": "none"}'),
      'no signal': () => Promise.reject(new TypeError('Failed to fetch')),
    }
    for (const [what, answer] of Object.entries(answers)) {
      const fetch = (async (input: RequestInfo | URL) =>
        String(input) === '/reference/index.json' ? new Response(indexOf(entry('coastal'))) : answer()) as typeof globalThis.fetch
      const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json', 'local/index.json'], fetch })
      expect((await library.loadIndex()).map((p) => p.id), what).toEqual(['coastal'])
      expect(library.problems, what).toHaveLength(1)
      expect(library.problems[0], what).toMatch(/^local\/index\.json: /)
    }
  })

  it('reads the index once per page', async () => {
    const s = server(SAMPLE_FILES)
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json', 'sample/index.json'], fetch: s.fetch })
    const first = await library.loadIndex()
    expect(library.indexIncomplete).toBe(false)
    expect(await library.loadIndex()).toBe(first)
    expect(s.requests).toHaveLength(2)
  })
})

describe('an index that could not be read is not kept', () => {
  const INDEX = '/reference/index.json'
  const LOCAL = '/reference/local/index.json'

  /** A phone with no signal and no saved copy, until `files` are filled in. A clock the test moves. */
  function flaky(files: Record<string, string> = {}) {
    const s = server(files)
    let offline = false
    const clock = { ms: 1_000_000 }
    const fetch = (async (input: RequestInfo | URL) => {
      if (offline) {
        s.requests.push(String(input))
        throw new TypeError('Failed to fetch')
      }
      return s.fetch(input)
    }) as typeof globalThis.fetch
    return {
      ...s,
      fetch,
      clock,
      now: () => clock.ms,
      later: (ms = INDEX_RETRY_GAP_MS) => void (clock.ms += ms),
      goOffline: (yes: boolean) => void (offline = yes),
    }
  }

  it('reads it again on a later call, and then has the packs: no reload needed', async () => {
    const s = flaky()
    s.goOffline(true)
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json'], fetch: s.fetch, now: s.now })
    expect(await library.loadIndex()).toEqual([])
    expect(library.indexIncomplete).toBe(true)
    expect(library.problems).toEqual(['index.json: could not be read (Failed to fetch)'])

    s.files[INDEX] = indexOf(entry('coastal'), entry('cariboo'))
    s.goOffline(false)
    s.later()
    expect((await library.loadIndex()).map((p) => p.id)).toEqual(['coastal', 'cariboo'])
    expect(library.indexIncomplete).toBe(false)
    expect(library.problems).toEqual([])
    expect(s.requests).toEqual([INDEX, INDEX])

    // Read now: never asked for again.
    s.later(60 * 60_000)
    await library.loadIndex()
    await library.loadIndex()
    expect(s.requests).toEqual([INDEX, INDEX])
  })

  it('counts a missing file and a web page in its place as not read, and asks again', async () => {
    for (const first of [
      () => new Response('<!doctype html><title>Not found</title>', { status: 404 }),
      // A host, or a wifi sign-in page, answering with its own page.
      () => new Response('<!doctype html><title>Sign in</title>', { status: 200 }),
    ]) {
      let calls = 0
      const clock = { ms: 0 }
      const fetch = (async () => (calls++ === 0 ? first() : new Response(indexOf(entry('coastal'))))) as typeof globalThis.fetch
      const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json'], fetch, now: () => clock.ms })
      expect(await library.loadIndex()).toEqual([])
      expect(library.indexIncomplete).toBe(true)
      clock.ms += INDEX_RETRY_GAP_MS
      expect((await library.loadIndex()).map((p) => p.id)).toEqual(['coastal'])
      expect(calls).toBe(2)
    }
  })

  it('asks again only for the file that was not read, and keeps the packs it had', async () => {
    const s = flaky({ [INDEX]: indexOf(entry('coastal')) })
    const library = new ReferenceLibrary({
      baseUrl: '/',
      indexes: ['index.json', 'local/index.json'],
      fetch: s.fetch,
      now: s.now,
    })
    expect((await library.loadIndex()).map((p) => p.id)).toEqual(['coastal'])
    expect(library.indexIncomplete).toBe(true)
    expect(library.problems).toEqual(['local/index.json: could not be read (HTTP 404)'])

    s.files[LOCAL] = indexOf(entry('cariboo'))
    s.later()
    expect((await library.loadIndex()).map((p) => p.id)).toEqual(['coastal', 'cariboo'])
    expect(s.requests).toEqual([INDEX, LOCAL, LOCAL])
    expect(library.problems).toEqual([])
  })

  it('does not turn a missing index into a stream of requests', async () => {
    const s = flaky()
    s.goOffline(true)
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json'], fetch: s.fetch, now: s.now })
    await library.loadIndex()
    // Called again and again straight after (a panel opening, the page coming back): one request so far.
    for (let i = 0; i < 50; i++) expect(await library.loadIndex()).toEqual([])
    expect(s.requests).toHaveLength(1)
    s.later(INDEX_RETRY_GAP_MS - 1)
    await library.loadIndex()
    expect(s.requests).toHaveLength(1)
    // Once the gap has passed: one more, however many ask at once.
    s.later(1)
    await Promise.all(Array.from({ length: 50 }, () => library.loadIndex()))
    expect(s.requests).toHaveLength(2)
    // Still missing: the same again, never more than one request per gap.
    for (let i = 0; i < 50; i++) await library.loadIndex()
    expect(s.requests).toHaveLength(2)
    s.later()
    await library.loadIndex()
    expect(s.requests).toHaveLength(3)
    // One line for the console, not one per try.
    expect(library.problems).toHaveLength(1)
  })

  it('measures the gap from when the failed read ended, not from when it began', async () => {
    const s = flaky()
    let fail: (() => void) | undefined
    const fetch = ((input: RequestInfo | URL) => {
      s.requests.push(String(input))
      return new Promise<Response>((_, reject) => (fail = () => reject(new TypeError('Timed out'))))
    }) as typeof globalThis.fetch
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json'], fetch, now: s.now })
    const first = library.loadIndex()
    // A read that hangs for a minute: calls meanwhile share it.
    s.later(60_000)
    expect(library.loadIndex()).toBe(first)
    fail!()
    expect(await first).toEqual([])
    expect(library.loadIndex()).toBe(first)
    expect(s.requests).toHaveLength(1)
    s.later()
    void library.loadIndex()
    expect(s.requests).toHaveLength(2)
  })

  it('keeps an index that was read but is not an index: asking again would not change it', async () => {
    const s = flaky({ [INDEX]: '{"packs": "none"}' })
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json'], fetch: s.fetch, now: s.now })
    expect(await library.loadIndex()).toEqual([])
    expect(library.indexIncomplete).toBe(false)
    expect(library.problems).toHaveLength(1)
    s.later()
    await library.loadIndex()
    expect(s.requests).toHaveLength(1)
  })
})

describe('loading a pack', () => {
  it('fetches nothing but the indexes until a pack is switched on, then that pack once', async () => {
    const s = server(SAMPLE_FILES)
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json', 'sample/index.json'], fetch: s.fetch })
    const [pack] = await library.loadIndex()
    expect(s.requests).toEqual(['/reference/index.json', '/reference/sample/index.json'])
    const pins = await library.loadPack(pack)
    expect(await library.loadPack(pack)).toBe(pins)
    expect(s.requests.filter((u) => u.endsWith('.kml'))).toEqual(['/reference/sample/sample-medical-centres.kml'])
  })

  it('reads every placemark as a pin of the pack, with the pack’s symbol', async () => {
    const { pins, pack } = await loadSample()
    expect(pins).toHaveLength(pack.pins!)
    expect(pins.map((p) => p.name)).toEqual([
      'Marmot Flats Airstrip',
      'Larkspur Junction Info Centre Parking Lot',
      'Fernhollow Lake nursing station',
      'Tamarack Crossing ambulance',
      'Osprey Ridge Regional Hospital',
      'Kestrel Bend Heli Base',
    ])
    for (const [i, pin] of pins.entries()) {
      expect(pin.kind).toBe('pin')
      expect(pin.symbol).toBe('medical')
      expect(pin.packId).toBe('sample-medical')
      expect(pin.layerId).toBe('ref:sample-medical')
      expect(pin.id).toBe(`ref:sample-medical:${i}`)
    }
  })

  it('trims names (Avenza leaves trailing spaces)', async () => {
    expect(SAMPLE_KML).toContain('<name>Fernhollow Lake nursing station </name>')
    const { pins } = await loadSample()
    expect(pins[2].name).toBe('Fernhollow Lake nursing station')
  })

  it('keeps the whole note, line by line, the elevation, the date and the extra fields', async () => {
    const { pins } = await loadSample()
    expect(pins[0].notes.split('\n').map((l) => l.trim())).toEqual([
      'Marmot Flats district hospital',
      '12 Example Avenue south',
      'ER 250 555 0101',
      'Marmot Flats airstrip (invented)',
      '250-555-0102',
      'Open 24 hrs',
    ])
    expect(pins[0].coordinates[0]).toBeCloseTo(-124.851666666667, 9)
    expect(pins[0].coordinates[1]).toBeCloseTo(52.6213333333334, 9)
    expect(pins[0].coordinates[2]).toBeCloseTo(1184.2, 6)
    expect(pins[0].createdAt).toBe(Date.parse('2025-03-11T10:41:56-07:00'))
    expect(pins[0].attributes).toBeUndefined()
    expect(pins[4].notes).toContain('Helipad on roof, 15 m x 15 m, lit.')
    expect(pins[4].notes).toContain('Open 24 hrs & trauma level 3')
    expect(pins[4].attributes).toEqual([
      { k: 'Type', v: 'hospital' },
      { k: 'Address', v: '100 Sample Street, Osprey Ridge, British Columbia, V0X 0X0' },
      { k: 'PlaceId', v: '100000001' },
    ])
  })

  it('gives the same ids every time the file is read (a new page load)', async () => {
    const a = await loadSample()
    const b = await loadSample()
    expect(b.pins.map((p) => p.id)).toEqual(a.pins.map((p) => p.id))
    expect(b.pins).not.toBe(a.pins)
  })

  it('leaves pins of a pack with no symbol as plain dots, and leaves out lines and areas', async () => {
    const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Folder><name>Mixed </name>
<Placemark><name>Cache A</name><Point><coordinates>-124.1,52.1,0</coordinates></Point></Placemark>
<Placemark><name>Road</name><LineString><coordinates>-124.1,52.1 -124.2,52.2</coordinates></LineString></Placemark>
<Placemark><name>Cache B </name><Point><coordinates>-124.3,52.3</coordinates></Point></Placemark>
</Folder></Document></kml>`
    const s = server({ '/reference/index.json': indexOf(entry('caches')), '/reference/caches.kml': kml })
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json'], fetch: s.fetch })
    const pins = await library.loadPack((await library.loadIndex())[0])
    expect(pins.map((p) => [p.id, p.name, p.symbol])).toEqual([
      ['ref:caches:0', 'Cache A', ''],
      ['ref:caches:1', 'Cache B', ''],
    ])
  })

  it('draws Avenza’s first-aid icon as the medical symbol when the index names none; the index’s symbol wins', async () => {
    const s = server({
      '/reference/index.json': indexOf(
        entry('as-filed', { file: 'pack.kml' }),
        entry('renamed', { file: 'pack.kml', symbol: 'helispot' }),
      ),
      '/reference/pack.kml': SAMPLE_KML,
    })
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json'], fetch: s.fetch })
    const [asFiled, renamed] = await library.loadIndex()
    // The pin keeps Avenza's icon link and gets no symbol of its own…
    const filed = await library.loadPack(asFiled)
    expect(filed[0].symbol).toBe('')
    expect(filed[0].iconHref).toMatch(/pdfmaps_icons\/FirstAid\.png$/)
    // …and the map draws it as the app's medical symbol, like an imported pin.
    expect(referenceGeoJSON(filed).features.map((f) => f.properties?.symbol)).toEqual(Array(6).fill('medical'))
    expect(referenceGeoJSON(await library.loadPack(renamed)).features[0].properties?.symbol).toBe('helispot')
  })

  it('fails for a pack whose file is missing or has no placemarks, and tries again next time', async () => {
    const s = server({ '/reference/index.json': indexOf(entry('late'), entry('empty')) })
    const library = new ReferenceLibrary({ baseUrl: '/', indexes: ['index.json'], fetch: s.fetch })
    const [late, empty] = await library.loadIndex()
    await expect(library.loadPack(late)).rejects.toThrow(/late\.kml/)
    s.files['/reference/late.kml'] = SAMPLE_KML
    expect(await library.loadPack(late)).toHaveLength(6)
    expect(s.requests.filter((u) => u === '/reference/late.kml')).toHaveLength(2)

    s.files['/reference/empty.kml'] =
      '<kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><name>Road</name><LineString><coordinates>-124.1,52.1 -124.2,52.2</coordinates></LineString></Placemark></Document></kml>'
    await expect(library.loadPack(empty)).rejects.toThrow(/no placemarks/)
  })

  it('hands the map a point per pin, with the name and symbol it draws', async () => {
    const { pins } = await loadSample()
    const fc = referenceGeoJSON(pins)
    expect(fc.features).toHaveLength(6)
    expect(fc.features[0]).toMatchObject({
      type: 'Feature',
      properties: { id: 'ref:sample-medical:0', name: 'Marmot Flats Airstrip', symbol: 'medical' },
      geometry: { type: 'Point' },
    })
  })
})

describe('built-in pins are never part of My Data', () => {
  const OPTS: ExportOptions = { format: 'kml', layerIds: [], includePhotos: false, tracksAsLines: false, docName: 'Mine' }

  it('writes nothing to the phone when packs are read', async () => {
    localStorage.clear()
    await loadSample()
    expect(await listLayers()).toEqual([])
    expect(await listFeatures()).toEqual([])
    expect(localStorage.length).toBe(0)
  })

  it('uses ids that no layer or feature of the person’s can have', async () => {
    const { pins } = await loadSample()
    expect(referenceLayerId('sample-medical')).toBe('ref:sample-medical')
    expect(referencePackId(pins[3].id)).toBe('sample-medical')
    expect(isReferenceId(pins[3].id)).toBe(true)
    expect(isReferenceId(pins[3].layerId)).toBe(true)
    expect(isReferenceId(crypto.randomUUID())).toBe(false)
    expect(isReferenceId(newLayer('Medical centres').id)).toBe(false)
    expect(referencePackId(crypto.randomUUID())).toBeNull()
    expect(isReferenceId(undefined)).toBe(false)
  })

  it('never appear in an export of the person’s layers, even handed to the exporter by mistake', async () => {
    const { pins } = await loadSample()
    const layer = newLayer('Medical centres')
    const mine: UserFeature = {
      id: crypto.randomUUID(),
      kind: 'pin',
      name: 'Camp first aid tent',
      notes: 'Mine',
      color: '#e11d1d',
      coordinates: [-124.5, 52.5],
      layerId: layer.id,
      createdAt: 1,
      updatedAt: 1,
    }
    const input = { layers: [layer], features: [mine, ...pins] }
    // Exports choose among the person's own layers; a built-in pin belongs to none of them.
    const opts = { ...OPTS, layerIds: input.layers.map((l) => l.id) }
    expect(exportSelection(input, opts.layerIds).features).toEqual([mine])
    for (const text of [featuresToKml(input, opts), featuresToGpx(input, opts), featuresToCsv(input, opts)]) {
      expect(text).toContain('Camp first aid tent')
      for (const pin of pins) expect(text).not.toContain(pin.name)
      expect(text).not.toContain('555')
    }
  })

  it('“Copy to my layers” makes an ordinary pin of the person’s own, which does export', async () => {
    const { pins } = await loadSample()
    const layer = newLayer('Medical centres')
    const original = structuredClone(pins[4])
    const copy = copyToMyData(pins[4], layer.id, 1_800_000_000_000)

    expect(isReferenceId(copy.id)).toBe(false)
    expect(copy.layerId).toBe(layer.id)
    expect('packId' in copy).toBe(false)
    expect(copy).toMatchObject({
      kind: 'pin',
      name: 'Osprey Ridge Regional Hospital',
      notes: pins[4].notes,
      symbol: 'medical',
      coordinates: pins[4].coordinates,
      attributes: pins[4].attributes,
      createdAt: 1_800_000_000_000,
      updatedAt: 1_800_000_000_000,
    })
    // Editing the copy leaves the built-in pin as it was.
    ;(copy.coordinates as number[])[0] = 0
    copy.attributes![0].v = 'clinic'
    expect(pins[4]).toEqual(original)

    const kml = featuresToKml({ layers: [layer], features: [copy, ...pins] }, { ...OPTS, layerIds: [layer.id] })
    expect(kml).toContain('Osprey Ridge Regional Hospital')
    expect(kml).toContain('250-555-0136')
    expect(kml).not.toContain('Marmot Flats')
  })
})

describe('on and off, per person', () => {
  beforeEach(() => localStorage.clear())

  it('has every pack on until one is switched off', () => {
    expect(loadReferenceOff()).toEqual(new Set())
    expect(groupState(loadReferenceOff(), ['cariboo', 'coastal'])).toBe('on')
  })

  it('remembers what was switched off, with the person’s other settings', () => {
    saveReferenceOff(togglePackOff(loadReferenceOff(), 'coastal'))
    expect(localStorage.getItem('carmanah-maps.guest.reference-layers')).toBe('{"off":["coastal"]}')
    expect(ownerPrefKey('reference-layers')).toBe('carmanah-maps.guest.reference-layers')
    // The next launch.
    expect(loadReferenceOff()).toEqual(new Set(['coastal']))
    saveReferenceOff(togglePackOff(loadReferenceOff(), 'coastal'))
    expect(loadReferenceOff()).toEqual(new Set())
  })

  it('keeps each person’s choices apart, and forgets them with the person’s data', () => {
    saveReferenceOff(new Set(['coastal', 'cariboo']))
    localStorage.setItem('carmanah-maps.u123.reference-layers', '{"off":["kamloops"]}')
    expect(loadReferenceOff()).toEqual(new Set(['cariboo', 'coastal']))
    removeOwnerPrefs('guest')
    expect(loadReferenceOff()).toEqual(new Set())
    expect(localStorage.getItem('carmanah-maps.u123.reference-layers')).toBe('{"off":["kamloops"]}')
  })

  it('switches one pack without touching the others', () => {
    const off = togglePackOff(new Set(['coastal']), 'cariboo')
    expect(off).toEqual(new Set(['coastal', 'cariboo']))
    expect(togglePackOff(off, 'coastal')).toEqual(new Set(['cariboo']))
  })

  it('switches a whole group with its master checkbox: all on unless all are on already', () => {
    const medical = ['cariboo', 'coastal', 'kamloops']
    const other = new Set(['fuel'])
    expect(groupState(other, medical)).toBe('on')
    const allOff = toggleGroupOff(other, medical)
    expect(allOff).toEqual(new Set(['fuel', ...medical]))
    expect(groupState(allOff, medical)).toBe('off')
    expect(toggleGroupOff(allOff, medical)).toEqual(other)
    const mixed = new Set(['fuel', 'coastal'])
    expect(groupState(mixed, medical)).toBe('mixed')
    expect(toggleGroupOff(mixed, medical)).toEqual(other)
  })

  it('ignores a damaged setting', () => {
    for (const raw of ['not json', '[]', '{"off":"all"}', 'null']) {
      localStorage.setItem('carmanah-maps.guest.reference-layers', raw)
      expect(loadReferenceOff(), raw).toEqual(new Set())
    }
    expect(sanitizeReferenceOff({ off: ['coastal', 7, 'Bad Id', null, 'cariboo'] })).toEqual(new Set(['coastal', 'cariboo']))
  })
})

describe('what a built-in pin’s details say', () => {
  it('writes the as-of date in words', () => {
    expect(asOfLabel('2024-10')).toBe('October 2024')
    expect(asOfLabel('2024-10-02')).toBe('2 October 2024')
    expect(asOfLabel('2024')).toBe('2024')
    expect(asOfLabel('2025-03')).toBe('March 2025')
    expect(asOfLabel(undefined)).toBe('')
    expect(asOfLabel('2024-13')).toBe('')
  })

  it('says it is built in, how old the information is, and to confirm it', async () => {
    const { pack } = await loadSample()
    expect(referenceNotice({ ...pack, asOf: '2024-10' })).toBe(
      'Built-in layer · information as of October 2024 · confirm before relying on it',
    )
    expect(referenceNotice({ ...pack, asOf: undefined })).toBe('Built-in layer · confirm before relying on it')
    expect(referenceNotice(undefined)).toBe('Built-in layer · confirm before relying on it')
  })

  it('lists the extra fields that have a value, without Avenza’s place id', async () => {
    const { pins } = await loadSample()
    expect(referenceFields(pins[0])).toEqual([])
    expect(referenceFields(pins[4])).toEqual([
      { k: 'Type', v: 'hospital' },
      { k: 'Address', v: '100 Sample Street, Osprey Ridge, British Columbia, V0X 0X0' },
    ])
    expect(referenceFields({ ...pins[0], attributes: [{ k: 'Hours', v: '  ' }, { k: 'Helipad', v: 'Yes' }] })).toEqual([
      { k: 'Helipad', v: 'Yes' },
    ])
  })
})
