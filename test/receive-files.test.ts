/**
 * Files handed over by another app (src/lib/receive-files.ts,
 * `window.carmanahMaps`): waiting for the app to start, what reaches the
 * importer and under which name, what is turned away, which addresses count
 * as "on this device", and which files the page deletes and when. The app's
 * import and the store app's plugins are stand-ins here; every file is made
 * in the test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import {
  FileReceiver,
  INCOMING_KEY,
  installFileReceiver,
  LAST_LAUNCH_KEY,
  OPENED_LINKS_KEY,
  ourCopyPath,
  saveFirstHint,
  sniffKind,
  type IncomingFile,
  type ReceiveTarget,
  type ReceiverEnv,
} from '../src/lib/receive-files'
import { MAPS_CONTEXT_KEY } from '../src/lib/storage/owner'
import { OPEN_WITH_TYPES } from '../vite.config'
import { buildGeoPdf, FIELD_MAP, TABLOID_LANDSCAPE } from './fixtures/geopdf-builder'
import { memoryStorage } from './helpers/mock-capacitor'

const KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Test perimeter</name>
<Placemark><name>Pump site</name><Point><coordinates>-123.1,49.5,0</coordinates></Point></Placemark>
</Document></kml>`
const GPX = `<?xml version="1.0"?>
<gpx version="1.1" creator="test" xmlns="http://www.topografix.com/GPX/1/1"><wpt lat="49.5" lon="-123.1"><name>Camp</name></wpt></gpx>`
const GEOJSON = '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{},"geometry":{"type":"Point","coordinates":[-123.1,49.5]}}]}'
const CSV = 'name,latitude,longitude\nHelispot,49.5,-123.1\n'
const KMZ = zipSync({ 'doc.kml': strToU8(KML) })
const SHAPEFILE_ZIP = zipSync({ 'points.shp': new Uint8Array(100), 'points.dbf': new Uint8Array(33), 'points.shx': new Uint8Array(100) })
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x48])
const geoPdf = async () => (await buildGeoPdf([{ size: TABLOID_LANDSCAPE, frames: [FIELD_MAP] }])).bytes

/** The website, and the store app on each phone (docs/crew-app-handoff.md §7). */
const WEBSITE = { protocol: 'https:', host: 'maps.example', href: 'https://maps.example/carmanah-maps/' }
const IOS_APP = { protocol: 'capacitor:', host: 'localhost', href: 'capacitor://localhost/maps/index.html' }
const ANDROID_APP = { protocol: 'https:', host: 'localhost', href: 'https://localhost/maps/index.html' }

/** The app's own data container on an iPhone, and the folder in it where iOS puts "Open in" and AirDrop copies. */
const CONTAINER = 'file:///private/var/mobile/Containers/Data/Application/5B0C2A3E-6D1F-4E8A-9C47-0A1B2C3D4E5F'
const INBOX = `${CONTAINER}/Documents/Inbox`
/** The folder the crew app's Android side copies received files into. */
const INCOMING = 'file:///data/user/0/com.example.crew/cache/incoming'

/** The address the store app's web view serves a file at (@capacitor/core's convertFileSrc). */
const webView = (location: typeof WEBSITE, fileUri: string) =>
  `${location.protocol}//${location.host}/_capacitor_file_${fileUri.slice('file://'.length)}`

/** A stand-in for the app: its import, routed and answered the way `handleFiles` does, and its toast. */
function fakeApp() {
  const imported: { name: string; type: string; goesTo: 'My Maps' | 'layers'; bytes: Uint8Array }[] = []
  const messages: { message: string; isError: boolean }[] = []
  /**
   * Files the import doesn't take, by name: the importer's reason (shown as
   * its own message), '' for a GeoPDF the person cancelled (no error
   * message), or an error that gets past `handleFiles`.
   */
  const failing = new Map<string, string | Error>()
  const target: ReceiveTarget = {
    async importFiles(files) {
      const outcomes: (string | null)[] = []
      for (const file of files) {
        const failure = failing.get(file.name)
        if (failure instanceof Error) throw failure
        if (failure !== undefined) {
          if (failure) messages.push({ message: `${file.name}: ${failure}`, isError: true })
          outcomes.push(failure || "wasn't imported.")
          continue
        }
        imported.push({
          name: file.name,
          type: file.type,
          goesTo: file.name.toLowerCase().endsWith('.pdf') ? 'My Maps' : 'layers',
          bytes: new Uint8Array(await file.arrayBuffer()),
        })
        outcomes.push(null)
      }
      return outcomes
    },
    notify: (message, isError = false) => void messages.push({ message, isError }),
  }
  const errors = () => messages.filter((m) => m.isError).map((m) => m.message)
  return { imported, messages, errors, failing, target }
}

/** A receiver on a page, with the files that page can fetch. `native`: inside the store app. */
function setup(location = WEBSITE, native = false, storage: Storage = memoryStorage()) {
  const origin = `${location.protocol}//${location.host}`
  const served = new Map<string, Uint8Array | string>()
  const fetched: { url: string; init?: RequestInit }[] = []
  const deleted: string[] = []
  const flags = { failDelete: false }
  let now = 1_000_000
  const capacitor = {
    isNativePlatform: () => true,
    // As @capacitor/core's convertFileSrc.
    convertFileSrc: (path: string) =>
      path.startsWith('file://')
        ? origin + path.replace('file://', '/_capacitor_file_')
        : path.startsWith('content://')
          ? origin + path.replace('content:/', '/_capacitor_content_')
          : path,
    Plugins: {
      Filesystem: {
        writeFile: async () => ({ uri: '' }),
        deleteFile: async (o: { path: string }) => {
          if (flags.failDelete) throw new Error('the file is in use')
          deleted.push(o.path)
        },
      },
    },
  }
  const env: ReceiverEnv = {
    location,
    fetch: async (url, init) => {
      fetched.push({ url, init })
      const body = served.get(url)
      return body === undefined ? new Response('', { status: 404 }) : new Response(body)
    },
    capacitor: () => (native ? capacitor : null),
    storage,
    session: memoryStorage(),
    reloaded: false,
    now: () => now,
  }
  const receiver = new FileReceiver(env)
  const app = fakeApp()
  return {
    receiver,
    env,
    served,
    fetched,
    deleted,
    storage,
    origin,
    ...app,
    /** Make the store app's deleteFile fail from here on. */
    failDeletes: () => void (flags.failDelete = true),
    connect: () => receiver.connect(app.target),
    wait: (ms: number) => void (now += ms),
    /** Hand files over with the app already started. */
    async give(files: unknown) {
      receiver.connect(app.target)
      return receiver.api.importFiles(files as IncomingFile[])
    },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('waiting for the app to start', () => {
  it('holds what arrives early and imports it in order once the app is ready', async () => {
    const t = setup()
    const first = t.receiver.api.importFiles([{ name: 'one.kml', bytes: strToU8(KML) }])
    const second = t.receiver.api.importFiles([{ name: 'two.gpx', bytes: strToU8(GPX) }])
    await Promise.resolve()
    expect(t.receiver.waiting).toBe(2)
    expect(t.imported).toEqual([])

    t.connect()
    expect(await first).toEqual({ accepted: ['one.kml'], rejected: [] })
    expect(await second).toEqual({ accepted: ['two.gpx'], rejected: [] })
    expect(t.imported.map((f) => f.name)).toEqual(['one.kml', 'two.gpx'])
    expect(t.receiver.waiting).toBe(0)
  })

  it('imports one hand-over at a time', async () => {
    const t = setup()
    const started: string[] = []
    let finishFirst = () => {}
    t.receiver.connect({
      notify: () => {},
      importFiles: (files) => {
        started.push(files[0].name)
        return files[0].name === 'slow.kml'
          ? new Promise<(string | null)[]>((resolve) => (finishFirst = () => resolve([null])))
          : Promise.resolve([null])
      },
    })
    const slow = t.receiver.api.importFiles([{ name: 'slow.kml', bytes: strToU8(KML) }])
    const next = t.receiver.api.importFiles([{ name: 'next.kml', bytes: strToU8(KML) }])
    await vi.waitFor(() => expect(started).toEqual(['slow.kml']))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(started).toEqual(['slow.kml'])

    finishFirst()
    await slow
    await next
    expect(started).toEqual(['slow.kml', 'next.kml'])
  })

  it('waits again while the app is disconnected', async () => {
    const t = setup()
    const disconnect = t.connect()
    disconnect()
    const pending = t.receiver.api.importFiles([{ name: 'later.kml', bytes: strToU8(KML) }])
    await Promise.resolve()
    expect(t.receiver.waiting).toBe(1)
    t.connect()
    expect((await pending).accepted).toEqual(['later.kml'])
  })

  it('never rejects: an import that throws is reported like any other failure', async () => {
    const t = setup()
    t.receiver.connect({
      notify: t.target.notify,
      importFiles: () => {
        throw new Error('database is closed')
      },
    })
    const result = await t.receiver.api.importFiles([{ name: 'a.kml', bytes: strToU8(KML) }])
    expect(result.accepted).toEqual([])
    expect(result.rejected).toEqual([{ name: 'a.kml', reason: "couldn't be read (database is closed). Try sending it again." }])
    expect(t.errors()).toEqual(['"a.kml" couldn\'t be read (database is closed). Try sending it again.'])
  })
})

describe('what reaches the importer', () => {
  it('sends a GeoPDF to My Maps even when it arrived without a .pdf name', async () => {
    const pdf = await geoPdf()
    const t = setup()
    const result = await t.give([
      { name: 'Fire map', bytes: pdf },
      { name: 'K61067 ops map.PDF', bytes: pdf, type: 'application/octet-stream' },
      { name: 'document.bin', bytes: pdf },
    ])
    expect(result.accepted).toEqual(['Fire map.pdf', 'K61067 ops map.PDF', 'document.bin.pdf'])
    expect(t.imported.map((f) => [f.goesTo, f.type])).toEqual([
      ['My Maps', 'application/pdf'],
      ['My Maps', 'application/pdf'],
      ['My Maps', 'application/pdf'],
    ])
    expect(t.imported[0].bytes).toEqual(pdf)
    expect(t.errors()).toEqual([])
  })

  it('sends KML, KMZ, GPX, GeoJSON, CSV and zipped shapefiles to layers, named as they came', async () => {
    const t = setup()
    const files = [
      { name: 'Perimeter.kml', bytes: strToU8(KML), type: 'application/vnd.google-earth.kml+xml' },
      { name: 'Perimeter.kmz', bytes: KMZ },
      { name: 'Track.gpx', bytes: strToU8(GPX) },
      { name: 'Area.geojson', bytes: strToU8(GEOJSON) },
      { name: 'Helispots.csv', bytes: strToU8(CSV), type: 'text/csv; charset=utf-8' },
      { name: 'Points.zip', bytes: SHAPEFILE_ZIP },
    ]
    const result = await t.give(files)
    expect(result).toEqual({ accepted: files.map((f) => f.name), rejected: [] })
    expect(t.imported.map((f) => f.goesTo)).toEqual(Array(6).fill('layers'))
    expect(t.imported.map((f) => f.type)).toEqual(['application/vnd.google-earth.kml+xml', '', '', '', 'text/csv', ''])
    expect(t.imported[1].bytes).toEqual(KMZ)
  })

  it('names a file that came without a usable name from its content, or from the sender’s type', async () => {
    const t = setup()
    const result = await t.give([
      { name: '', bytes: strToU8(KML), type: 'application/octet-stream' },
      { name: '1000023987', bytes: strToU8(GPX), type: 'text/xml' },
      { name: 'export', bytes: strToU8(GEOJSON) },
      { name: 'layers', bytes: KMZ, type: 'application/vnd.google-earth.kmz' },
      { name: 'points', bytes: strToU8(CSV), type: 'text/comma-separated-values' },
      { name: 'archive', bytes: SHAPEFILE_ZIP, type: 'application/zip' },
    ])
    expect(result.accepted).toEqual([
      'Shared file.kml',
      '1000023987.gpx',
      'export.geojson',
      'layers.kmz',
      'points.csv',
      'archive',
    ])
    expect(result.rejected).toEqual([])
  })

  it('takes bytes as an ArrayBuffer, a typed array, a Blob or a File, and one file without a list', async () => {
    const bytes = strToU8(KML)
    const t = setup()
    await t.give([
      { name: 'buffer.kml', bytes: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) },
      { name: 'view.kml', bytes: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength) },
      { name: 'blob.kml', bytes: new Blob([bytes]) },
      { bytes: new File([bytes], 'file.kml', { type: 'application/vnd.google-earth.kml+xml' }) },
    ])
    const single = await t.receiver.api.importFiles({ name: 'single.kml', bytes })
    expect(single.accepted).toEqual(['single.kml'])
    expect(t.imported.map((f) => f.name)).toEqual(['buffer.kml', 'view.kml', 'blob.kml', 'file.kml', 'single.kml'])
    expect(t.imported.every((f) => new TextDecoder().decode(f.bytes) === KML)).toBe(true)
    expect(t.imported[3].type).toBe('application/vnd.google-earth.kml+xml')
  })

  it('drops folders and control characters from a name', async () => {
    const t = setup()
    const result = await t.give([
      { name: '/storage/emulated/0/Download/North flank.kml', bytes: strToU8(KML) },
      { name: 'C:\\Users\\ops\\South\u0000 flank.kml', bytes: strToU8(KML) },
      { name: `${'x'.repeat(300)}.kml`, bytes: strToU8(KML) },
    ])
    expect(result.accepted.slice(0, 2)).toEqual(['North flank.kml', 'South flank.kml'])
    expect(result.accepted[2]).toHaveLength(120)
    expect(result.accepted[2].endsWith('.kml')).toBe(true)
  })
})

describe('what is turned away', () => {
  it.each([
    ['nothing', null],
    ['an empty list', []],
    ['text', 'perimeter.kml'],
    ['a number in the list', [42]],
    ['an entry with neither bytes nor an address', [{ name: 'a.kml' }]],
    ['bytes that are not bytes', [{ name: 'a.kml', bytes: 'PD94bWw=' }]],
  ])('%s: nothing is imported and the person is told', async (_label, input) => {
    const t = setup()
    const result = await t.give(input)
    expect(result.accepted).toEqual([])
    expect(result.rejected).toHaveLength(1)
    expect(result.rejected[0].reason).toBe("wasn't handed over as a file.")
    expect(t.imported).toEqual([])
    expect(t.errors()).toHaveLength(1)
  })

  it('an empty file', async () => {
    const t = setup()
    const result = await t.give([{ name: 'Perimeter.kml', bytes: new Uint8Array(0) }])
    expect(result.rejected).toEqual([{ name: 'Perimeter.kml', reason: 'is empty. Ask the sender to send it again.' }])
    expect(t.errors()).toEqual(['"Perimeter.kml" is empty. Ask the sender to send it again.'])
    expect(t.imported).toEqual([])
  })

  it('a file that isn’t a map: that is the importer’s call and its message, said once', async () => {
    const t = setup()
    t.failing.set('IMG_2041.jpg', "This isn't a map file the app can read.")
    // The importer has the better message for this one too.
    t.failing.set('points.shp', 'Shapefiles must be zipped')
    const result = await t.give([
      { name: 'IMG_2041.jpg', bytes: JPEG, type: 'image/jpeg' },
      { name: 'points.shp', bytes: new Uint8Array(100) },
    ])
    // Both reached the importer; the host hears what it said.
    expect(result).toEqual({
      accepted: [],
      rejected: [
        { name: 'IMG_2041.jpg', reason: "This isn't a map file the app can read." },
        { name: 'points.shp', reason: 'Shapefiles must be zipped' },
      ],
    })
    expect(t.errors()).toEqual(["IMG_2041.jpg: This isn't a map file the app can read.", 'points.shp: Shapefiles must be zipped'])
  })

  it('imports the good files and reports the others', async () => {
    const t = setup()
    const result = await t.give([
      { name: 'empty.gpx', bytes: new Uint8Array(0) },
      { name: 'Perimeter.kml', bytes: strToU8(KML) },
      { name: 'a.kml' },
    ])
    expect(result.accepted).toEqual(['Perimeter.kml'])
    expect(result.rejected.map((r) => r.name)).toEqual(['empty.gpx', 'a.kml'])
    expect(t.imported.map((f) => f.name)).toEqual(['Perimeter.kml'])
    expect(t.errors()).toEqual([
      '"empty.gpx" is empty. Ask the sender to send it again. 1 more file was not opened either.',
    ])
  })
})

describe('a copy saved on the device', () => {
  it('fetches an address on the page’s own origin, without following redirects', async () => {
    const t = setup()
    t.served.set('https://maps.example/carmanah-maps/incoming/North%20flank.kml', KML)
    const result = await t.give([{ url: 'incoming/North%20flank.kml' }])
    expect(result).toEqual({ accepted: ['North flank.kml'], rejected: [] })
    expect(t.fetched).toEqual([
      { url: 'https://maps.example/carmanah-maps/incoming/North%20flank.kml', init: { redirect: 'error' } },
    ])
    expect(t.messages[0]).toEqual({ message: 'Opening "North flank.kml"…', isError: false })
    expect(new TextDecoder().decode(t.imported[0].bytes)).toBe(KML)
  })

  it.each([
    'https://elsewhere.example/perimeter.kml',
    'http://maps.example/perimeter.kml',
    '//elsewhere.example/perimeter.kml',
    'https://maps.example.elsewhere.example/perimeter.kml',
    'https://maps.example@elsewhere.example/perimeter.kml',
    'https://maps.example:8443/perimeter.kml',
    'ftp://maps.example/perimeter.kml',
    'data:application/vnd.google-earth.kml+xml,%3Ckml%3E%3C%2Fkml%3E',
    'javascript:void 0',
    'blob:https://elsewhere.example/0b6e7f6e-8f4b-4a57-9d55-0d6f3f3f3f3f',
    'file:///private/var/mobile/Documents/Inbox/perimeter.kml',
    'content://com.example.provider/item/42',
    'https://',
  ])('refuses %s on the website without fetching it', async (url) => {
    const t = setup()
    const result = await t.give([{ url, name: 'perimeter.kml' }])
    expect(t.fetched).toEqual([])
    expect(t.imported).toEqual([])
    expect(result.rejected).toEqual([
      { name: 'perimeter.kml', reason: "isn't a file on this device. For a web link, use My Maps → + → From a link." },
    ])
    expect(t.errors()).toHaveLength(1)
    // No "Opening…" first for something that was never going to be opened.
    expect(t.messages).toHaveLength(1)
  })

  it('refuses web links in the store app too', async () => {
    for (const location of [IOS_APP, ANDROID_APP]) {
      const t = setup(location, true)
      const result = await t.give([
        { url: 'https://elsewhere.example/perimeter.kml' },
        { url: 'https://localhost.elsewhere.example/perimeter.kml' },
        { url: 'capacitor://elsewhere.example/perimeter.kml' },
      ])
      expect(t.fetched).toEqual([])
      expect(result.accepted).toEqual([])
      expect(result.rejected).toHaveLength(3)
      expect(t.messages).toHaveLength(1)
    }
  })

  it('takes a blob: address made by this page', async () => {
    const t = setup()
    const url = 'blob:https://maps.example/0b6e7f6e-8f4b-4a57-9d55-0d6f3f3f3f3f'
    t.served.set(url, GPX)
    const result = await t.give([{ url, name: 'Track.gpx' }])
    expect(result.accepted).toEqual(['Track.gpx'])
    expect(t.fetched[0].url).toBe(url)
  })

  it('iPhone store app: reads a file:// copy through the web view', async () => {
    const t = setup(IOS_APP, true)
    const pdf = await geoPdf()
    const fileUri = `${INBOX}/K61067%20ops%20map.pdf`
    t.served.set(webView(IOS_APP, fileUri), pdf)

    const result = await t.give([{ url: fileUri }])
    expect(result).toEqual({ accepted: ['K61067 ops map.pdf'], rejected: [] })
    expect(t.fetched.map((f) => f.url)).toEqual([webView(IOS_APP, fileUri)])
    expect(t.imported[0]).toMatchObject({ goesTo: 'My Maps', type: 'application/pdf' })
    expect(t.imported[0].bytes).toEqual(pdf)
  })

  it('Android store app: reads a content:// address, and names the file from its content', async () => {
    const t = setup(ANDROID_APP, true)
    t.served.set('https://localhost/_capacitor_content_/com.example.provider.media/item/1000023987', KML)
    t.served.set('https://localhost/_capacitor_content_/com.example.documents/document/primary%3ADownload%2FTrack.gpx', GPX)
    const result = await t.give([
      { url: 'content://com.example.provider.media/item/1000023987', type: 'application/octet-stream', remove: true },
      { url: 'content://com.example.documents/document/primary%3ADownload%2FTrack.gpx' },
    ])
    expect(result).toEqual({ accepted: ['Shared file.kml', 'Track.gpx'], rejected: [] })
    // Not ours to delete.
    expect(t.deleted).toEqual([])
  })

  it('says so when the copy has gone or cannot be read', async () => {
    const t = setup(IOS_APP, true)
    const missing = await t.give([{ url: `${INBOX}/gone.kml` }])
    expect(missing.rejected).toEqual([{ name: 'gone.kml', reason: "couldn't be read (HTTP 404). Try sending it again." }])

    t.env.fetch = async () => {
      throw new TypeError('Load failed')
    }
    const failed = await t.give([{ url: `${INBOX}/broken.kml` }])
    expect(failed.rejected).toEqual([{ name: 'broken.kml', reason: "couldn't be read. Try sending it again." }])
    expect(t.imported).toEqual([])
    expect(t.deleted).toEqual([])
  })
})

describe('which files the page deletes', () => {
  it('a copy in the app’s Inbox (iPhone), once it is imported, without being asked', async () => {
    const t = setup(IOS_APP, true)
    const copies = [`${INBOX}/North%20flank.kml`, `${CONTAINER}/tmp/com.example.crew-Inbox/Track.gpx`]
    for (const uri of copies) t.served.set(webView(IOS_APP, uri), KML)
    const result = await t.give([{ url: copies[0] }, { url: copies[1], remove: true }])
    expect(result.accepted).toEqual(['North flank.kml', 'Track.gpx'])
    expect(t.deleted).toEqual(copies)
  })

  it('a copy in the app’s cache/incoming (Android), once it is imported, without being asked', async () => {
    const t = setup(ANDROID_APP, true)
    const copies = [
      `${INCOMING}/5f0c/North%20flank.kmz`,
      `${INCOMING}/Track.gpx`,
      'file:///data/data/com.example.crew/cache/incoming/5f0d/Area.geojson',
      'file:///mnt/expand/0b6e7f6e-8f4b-4a57-9d55-0d6f3f3f3f3f/user/10/com.example.crew/cache/incoming/5f0e/Camp.kml',
    ]
    for (const uri of copies) t.served.set(webView(ANDROID_APP, uri), KML)
    const result = await t.give(copies.map((url) => ({ url })))
    expect(result.accepted).toHaveLength(copies.length)
    expect(t.deleted).toEqual(copies)
  })

  it('never an original on an iPhone, whatever the host asked: it is read and kept', async () => {
    const t = setup(IOS_APP, true)
    const originals = [
      // Opened in place from Files: iCloud Drive, another app's folder.
      'file:///private/var/mobile/Library/Mobile%20Documents/com~apple~CloudDocs/Maps/Original.kml',
      'file:///private/var/mobile/Containers/Shared/AppGroup/7C2E1B5A-0D3F-4A6B-8E9C-1F2A3B4C5D6E/File%20Provider%20Storage/Original.kml',
      // A folder of the person's that is only called Documents/Inbox.
      'file:///private/var/mobile/Library/Mobile%20Documents/com~apple~CloudDocs/Documents/Inbox/Original.kml',
      // The app's own files: its Documents, its saved maps, a folder inside the Inbox, the tmp folder.
      `${CONTAINER}/Documents/Original.kml`,
      `${CONTAINER}/Library/NoCloud/maps/u123/Original.kml`,
      `${INBOX}/kept/Original.kml`,
      `${CONTAINER}/tmp/Original.kml`,
      // Not a container at all.
      'file:///Documents/Inbox/Original.kml',
    ]
    for (const uri of originals) t.served.set(webView(IOS_APP, uri), KML)
    const result = await t.give(originals.map((url) => ({ url, remove: true })))
    expect(result.accepted).toHaveLength(originals.length)
    expect(t.imported).toHaveLength(originals.length)
    expect(t.deleted).toEqual([])
  })

  it('never an original on Android, whatever the host asked: it is read and kept', async () => {
    const t = setup(ANDROID_APP, true)
    const originals = [
      'file:///storage/emulated/0/Download/Original.kml',
      // App-private files: the person's saved maps, the cache itself, a folder two levels into incoming.
      'file:///data/user/0/com.example.crew/files/maps/u123/Original.kml',
      'file:///data/user/0/com.example.crew/cache/Original.kml',
      'file:///data/user/0/com.example.crew/cache/incoming/a/b/Original.kml',
      // The shared cache on external storage, and a look-alike path.
      'file:///storage/emulated/0/Android/data/com.example.crew/cache/incoming/Original.kml',
      'file:///storage/emulated/0/data/user/0/com.example.crew/cache/incoming/Original.kml',
    ]
    for (const uri of originals) t.served.set(webView(ANDROID_APP, uri), KML)
    const result = await t.give(originals.map((url) => ({ url, remove: true })))
    expect(result.accepted).toHaveLength(originals.length)
    expect(t.deleted).toEqual([])
  })

  it('never a file reached with "..", an encoded slash or a bad address: it is read and kept', async () => {
    const t = setup(IOS_APP, true)
    const sly = [
      `${INBOX}/../Original.kml`,
      `${INBOX}/%2e%2e/Original.kml`,
      `${INBOX}/%2E%2E%2FOriginal.kml`,
      `${INBOX}/..%2F..%2FLibrary%2FNoCloud%2Fmaps%2Fu123%2FOriginal.kml`,
      `${INBOX}/sub%2FOriginal.kml`,
      `${INBOX}/./Original.kml`,
      `${INBOX}//Original.kml`,
      `${CONTAINER}/Library/../Documents/Inbox/Original.kml`,
      `${CONTAINER}/Library/%2e%2e/Documents/Inbox/Original.kml`,
      `${INBOX}/Original.kml%00.pdf`,
      `${INBOX}/a%5C..%5COriginal.kml`,
      `${INBOX}/%E0%A4%A.kml`,
      `${INBOX}/100%.kml`,
    ]
    // Whatever the web view makes of each address, the file it serves is imported...
    t.env.fetch = async () => new Response(KML)
    const result = await t.give(sly.map((url) => ({ url, name: 'Original.kml', remove: true })))
    expect(result.accepted).toHaveLength(sly.length)
    // ...and left where it is.
    expect(t.deleted).toEqual([])
  })

  it('reads the path alone: a query or fragment neither hides a copy nor makes one', async () => {
    const t = setup(IOS_APP, true)
    t.env.fetch = async () => new Response(KML)
    await t.give([
      { url: `${INBOX}/Perimeter.kml?from=airdrop#1`, name: 'a.kml' },
      { url: `${CONTAINER}/Documents/Original.kml?/Documents/Inbox/x.kml`, name: 'b.kml' },
      { url: `${CONTAINER}/Documents/Original.kml#${CONTAINER.slice('file://'.length)}/Documents/Inbox/x.kml`, name: 'c.kml' },
    ])
    // The plugin is given the path that was checked, nothing after it.
    expect(t.deleted).toEqual([`${INBOX}/Perimeter.kml`])
  })

  it('gives the plugin an address built from the path it checked', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/K61067,%20day%202%20(north)%20%26%20camp%20%E2%80%93%20%25.kml`
    t.served.set(webView(IOS_APP, fileUri), KML)
    await t.give([{ url: fileUri }])
    expect(t.deleted).toHaveLength(1)
    expect(decodeURIComponent(t.deleted[0])).toBe(decodeURIComponent(fileUri))
    expect(ourCopyPath(t.deleted[0])).toBe(ourCopyPath(fileUri))
  })

  it('keeps even its own copy when the host says remove: false, or gave the web view’s address for it', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kml`
    t.served.set(webView(IOS_APP, fileUri), KML)
    const result = await t.give([{ url: fileUri, remove: false }, { url: webView(IOS_APP, fileUri), remove: true }])
    expect(result.accepted).toEqual(['Perimeter.kml', 'Perimeter.kml'])
    expect(t.deleted).toEqual([])
  })

  it('deletes only after the import has finished: until then the copy is there and the file is still on the list', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Big%20map.pdf`
    t.served.set(webView(IOS_APP, fileUri), await geoPdf())
    t.storage.setItem(INCOMING_KEY, JSON.stringify([{ url: fileUri }]))
    let finish = (_: (string | null)[]) => {}
    let importing = false
    t.receiver.connect({
      notify: () => {},
      importFiles: () => {
        importing = true
        return new Promise((resolve) => (finish = resolve))
      },
    })
    t.receiver.takePending()
    await vi.waitFor(() => expect(importing).toBe(true))
    await new Promise((resolve) => setTimeout(resolve, 20))
    // A page that reloads or is closed here has lost nothing.
    expect(t.deleted).toEqual([])
    expect(JSON.parse(t.storage.getItem(INCOMING_KEY)!)).toEqual([{ url: fileUri, tries: 1 }])

    finish([null])
    await vi.waitFor(() => expect(t.deleted).toEqual([fileUri]))
    expect(t.storage.getItem(INCOMING_KEY)).toBeNull()
  })

  it('keeps the copy when the import fails, tells the person why, and takes the file off the list', async () => {
    const t = setup(IOS_APP, true)
    const [photo, broken, crash, cancelled, empty, good] = ['IMG_2041.jpg', 'Broken.kml', 'Crash.kml', 'Ops%20map.pdf', 'Empty.kml', 'Good.kml'].map(
      (name) => `${INBOX}/${name}`,
    )
    for (const uri of [broken, crash, good]) t.served.set(webView(IOS_APP, uri), KML)
    t.served.set(webView(IOS_APP, photo), JPEG)
    t.served.set(webView(IOS_APP, cancelled), await geoPdf())
    t.served.set(webView(IOS_APP, empty), new Uint8Array(0))
    // The importer turns two away with its own message, throws on one, and one GeoPDF is cancelled by the person.
    t.failing.set('IMG_2041.jpg', "This isn't a map file the app can read.")
    t.failing.set('Broken.kml', 'Not a valid KML file')
    t.failing.set('Crash.kml', new Error('database is closed'))
    t.failing.set('Ops map.pdf', '')
    t.storage.setItem(INCOMING_KEY, JSON.stringify([photo, broken, crash, cancelled, empty, good].map((url) => ({ url }))))

    t.receiver.takePending()
    t.connect()
    await vi.waitFor(() => expect(t.deleted).toEqual([good]))
    expect(t.imported.map((f) => f.name)).toEqual(['Good.kml'])
    expect(t.storage.getItem(INCOMING_KEY)).toBeNull()
    expect(t.errors()).toEqual([
      // The importer's own messages, each said once...
      "IMG_2041.jpg: This isn't a map file the app can read.",
      'Broken.kml: Not a valid KML file',
      // ...and the receiver's for what the importer never said anything about.
      '"Crash.kml" couldn\'t be read (database is closed). Try sending it again. 1 more file was not opened either.',
    ])
  })

  it('tells the host which files were imported and why the others were not', async () => {
    const t = setup(IOS_APP, true)
    t.failing.set('IMG_2041.jpg', "This isn't a map file the app can read.")
    t.failing.set('Ops map.pdf', '')
    const result = await t.give([
      { name: 'IMG_2041.jpg', bytes: JPEG },
      { name: 'Ops map.pdf', bytes: await geoPdf() },
      { name: 'Good.kml', bytes: strToU8(KML) },
    ])
    expect(result).toEqual({
      accepted: ['Good.kml'],
      rejected: [
        { name: 'IMG_2041.jpg', reason: "This isn't a map file the app can read." },
        { name: 'Ops map.pdf', reason: "wasn't imported." },
      ],
    })
  })

  it('leaves the copy to the host when it cannot be deleted', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kml`
    t.served.set(webView(IOS_APP, fileUri), KML)
    t.failDeletes()
    expect(await t.give([{ url: fileUri }])).toEqual({ accepted: ['Perimeter.kml'], rejected: [] })
    expect(t.errors()).toEqual([])
  })
})

describe('ourCopyPath', () => {
  it('gives the path of a copy made for the page', () => {
    expect(ourCopyPath(`${INBOX}/Test%20perimeter.kml`)).toBe(`${CONTAINER.slice('file://'.length)}/Documents/Inbox/Test perimeter.kml`)
    expect(ourCopyPath(`${INBOX}/Perimeter.kml?x=1#y`)).toBe(`${CONTAINER.slice('file://'.length)}/Documents/Inbox/Perimeter.kml`)
    expect(ourCopyPath(`file://localhost${INBOX.slice('file://'.length)}/Perimeter.kml`)).not.toBeNull()
    expect(ourCopyPath(`  ${INBOX}/Perimeter.kml `)).not.toBeNull()
    // The simulator's container, as the harness run reported it (docs/crew-app-handoff.md §11.8).
    expect(
      ourCopyPath(
        'file:///Users/someone/Library/Developer/CoreSimulator/Devices/0A1B2C3D-4E5F-4A6B-8C7D-9E0F1A2B3C4D/data/Containers/Data/Application/5B0C2A3E-6D1F-4E8A-9C47-0A1B2C3D4E5F/Documents/Inbox/Test%20layers.kmz',
      ),
    ).not.toBeNull()
    expect(ourCopyPath(`${INCOMING}/5f0c/North%20flank.kmz`)).toBe('/data/user/0/com.example.crew/cache/incoming/5f0c/North flank.kmz')
  })

  it.each([
    ['not a file address', 'https://localhost/Documents/Inbox/a.kml'],
    ['a content address', 'content://com.example.crew.fileprovider/cache/incoming/a.kml'],
    ['the web view’s address for a copy', `capacitor://localhost/_capacitor_file_${INBOX.slice('file://'.length)}/a.kml`],
    ['another host', `file://elsewhere${INBOX.slice('file://'.length)}/a.kml`],
    ['a relative address', 'Documents/Inbox/a.kml'],
    ['the Inbox folder itself', `${INBOX}/`],
    ['the Inbox folder itself, no slash', INBOX],
    ['a container that is not named by an id', 'file:///private/var/mobile/Containers/Data/Application/0000/Documents/Inbox/a.kml'],
    ['".." at the end', `${INBOX}/..`],
    ['an encoded ".." at the end', `${INBOX}/%2e%2e`],
    ['nothing', ''],
  ])('%s is not one', (_label, address) => {
    expect(ourCopyPath(address)).toBeNull()
  })
})

describe('the list the host left before opening the page', () => {
  it('is taken up at start and imported when the app is ready; an entry comes off once it is dealt with', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kmz`
    t.served.set(webView(IOS_APP, fileUri), KMZ)
    // As the crew pages' script writes it: the address alone. An older script's `remove: true` changes nothing.
    t.storage.setItem(INCOMING_KEY, JSON.stringify([{ url: fileUri, name: 'North flank.kmz' }]))

    expect(t.receiver.takePending()).toBe(1)
    expect(t.receiver.takePending()).toBe(0)
    // Nothing has been imported yet, so it is still on the list.
    expect(JSON.parse(t.storage.getItem(INCOMING_KEY)!)).toEqual([{ url: fileUri, name: 'North flank.kmz' }])
    expect(t.imported).toEqual([])

    t.connect()
    await vi.waitFor(() => expect(t.deleted).toEqual([fileUri]))
    expect(t.imported.map((f) => f.name)).toEqual(['North flank.kmz'])
    expect(t.storage.getItem(INCOMING_KEY)).toBeNull()
  })

  /** One start of the page, on storage and copies that outlive it. */
  const start = (storage: Storage, copies: string[]) => {
    const t = setup(IOS_APP, true, storage)
    for (const uri of copies) t.served.set(webView(IOS_APP, uri), KML)
    return t
  }
  /** An app whose import of `name` never finishes: the page was reloaded or closed during it. */
  const stopsDuring = (t: ReturnType<typeof setup>, name: string) => {
    const state = { reached: false }
    t.receiver.connect({
      notify: t.target.notify,
      importFiles: (files) => {
        if (files[0].name !== name) return t.target.importFiles(files)
        state.reached = true
        return new Promise(() => {})
      },
    })
    return state
  }

  it('imports a file at the next start when the page stopped before it had finished', async () => {
    const storage = memoryStorage()
    const [first, second] = [`${INBOX}/First.kml`, `${INBOX}/Second.kml`]
    storage.setItem(INCOMING_KEY, JSON.stringify([{ url: first }, { url: second }]))

    // The first file is imported; the page stops during the second.
    const stopped = start(storage, [first, second])
    const state = stopsDuring(stopped, 'Second.kml')
    stopped.receiver.takePending()
    await vi.waitFor(() => expect(state.reached).toBe(true))
    expect(stopped.deleted).toEqual([first])
    expect(JSON.parse(storage.getItem(INCOMING_KEY)!)).toEqual([{ url: second, tries: 1 }])

    // The next start imports the one that was cut short, and only that one.
    const next = start(storage, [first, second])
    next.receiver.takePending()
    next.connect()
    await vi.waitFor(() => expect(next.deleted).toEqual([second]))
    expect(next.imported.map((f) => f.name)).toEqual(['Second.kml'])
    expect(storage.getItem(INCOMING_KEY)).toBeNull()
  })

  it('gives up on a file that has stopped the page twice, says so, and leaves the copy', async () => {
    const storage = memoryStorage()
    const [big, other] = [`${INBOX}/Big%20map.pdf`, `${INBOX}/Other.kml`]
    storage.setItem(INCOMING_KEY, JSON.stringify([{ url: big }, { url: other }]))
    for (const tries of [1, 2]) {
      const t = start(storage, [big, other])
      const state = stopsDuring(t, 'Big map.pdf')
      t.receiver.takePending()
      await vi.waitFor(() => expect(state.reached).toBe(true))
      expect(JSON.parse(storage.getItem(INCOMING_KEY)!)).toEqual([{ url: big, tries }, { url: other }])
    }

    // The third start doesn't touch it, so the page can't be stopped at every start.
    const third = start(storage, [big, other])
    third.receiver.takePending()
    third.connect()
    await vi.waitFor(() => expect(third.deleted).toEqual([other]))
    expect(third.imported.map((f) => f.name)).toEqual(['Other.kml'])
    expect(third.fetched.map((f) => f.url)).toEqual([webView(IOS_APP, other)])
    expect(third.errors()).toEqual([
      '"Big map.pdf" wasn\'t imported: the app stopped twice while reading it. It may be too large for this phone.',
    ])
    expect(storage.getItem(INCOMING_KEY)).toBeNull()
  })

  it('takes one entry, or a bare address, and drops what is not an address', async () => {
    const t = setup(IOS_APP, true)
    t.storage.setItem(INCOMING_KEY, JSON.stringify({ url: `${INBOX}/a.kml` }))
    expect(t.receiver.takePending()).toBe(1)
    t.storage.setItem(INCOMING_KEY, JSON.stringify([`${INBOX}/b.kml`, null, 7, { name: 'no address.kml' }, { url: '' }]))
    expect(t.receiver.takePending()).toBe(1)
    expect(t.receiver.waiting).toBe(2)
  })

  it('ignores and removes a list it cannot read', () => {
    const t = setup()
    for (const raw of ['{not json', '[]', '[null, 7]', '"" ']) {
      t.storage.setItem(INCOMING_KEY, raw)
      expect(t.receiver.takePending()).toBe(0)
      expect(t.storage.getItem(INCOMING_KEY)).toBeNull()
    }
    expect(t.receiver.waiting).toBe(0)
  })

  it('carries on without storage, or with storage that cannot be written', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kml`
    t.served.set(webView(IOS_APP, fileUri), KML)
    t.env.storage = null
    expect(t.receiver.takePending()).toBe(0)
    t.env.storage = {
      getItem: () => {
        throw new Error('storage is blocked')
      },
      setItem: () => {
        throw new Error('storage is blocked')
      },
      removeItem: () => {
        throw new Error('storage is blocked')
      },
    }
    expect(t.receiver.takePending()).toBe(0)
    expect(t.receiver.handleUrlOpen({ url: 'https://app.example/invite/123' })).toBe(false)
    t.connect()
    expect(t.receiver.handleUrlOpen({ url: fileUri })).toBe(true)
    await vi.waitFor(() => expect(t.deleted).toEqual([fileUri]))
  })
})

describe('a file opened while the page is showing (store app)', () => {
  it('imports the copy iOS made and removes it', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kml`
    t.served.set(webView(IOS_APP, fileUri), KML)
    t.connect()
    expect(t.receiver.handleUrlOpen({ url: fileUri, iosOpenInPlace: false })).toBe(true)
    await vi.waitFor(() => expect(t.deleted).toEqual([fileUri]))
    expect(t.imported.map((f) => f.name)).toEqual(['Perimeter.kml'])
  })

  it('Android: imports the copy the crew app made in its cache and removes it', async () => {
    const t = setup(ANDROID_APP, true)
    const fileUri = `${INCOMING}/5f0c/North%20flank.kmz`
    t.served.set(webView(ANDROID_APP, fileUri), KMZ)
    t.connect()
    expect(t.receiver.handleUrlOpen({ url: fileUri })).toBe(true)
    await vi.waitFor(() => expect(t.deleted).toEqual([fileUri]))
    expect(t.imported.map((f) => f.name)).toEqual(['North flank.kmz'])
  })

  it('puts the file on the saved list until it is dealt with, so a page that stops mid-import imports it at the next start', async () => {
    const storage = memoryStorage()
    const fileUri = `${INBOX}/Perimeter.kml`
    const stopped = setup(IOS_APP, true, storage)
    stopped.served.set(webView(IOS_APP, fileUri), KML)
    let importing = false
    stopped.receiver.connect({
      notify: () => {},
      importFiles: () => {
        importing = true
        return new Promise(() => {})
      },
    })
    stopped.receiver.handleUrlOpen({ url: fileUri })
    await vi.waitFor(() => expect(importing).toBe(true))
    expect(JSON.parse(storage.getItem(INCOMING_KEY)!)).toEqual([{ url: fileUri, tries: 1 }])
    expect(stopped.deleted).toEqual([])

    const next = setup(IOS_APP, true, storage)
    next.served.set(webView(IOS_APP, fileUri), KML)
    expect(next.receiver.takePending()).toBe(1)
    next.connect()
    await vi.waitFor(() => expect(next.deleted).toEqual([fileUri]))
    expect(storage.getItem(INCOMING_KEY)).toBeNull()
  })

  it('never removes an original opened in place, or a file outside the Inbox', async () => {
    const t = setup(IOS_APP, true)
    const inPlace = `${INBOX}/Original.kml`
    const elsewhere = 'file:///private/var/mobile/Containers/Shared/AppGroup/7C2E1B5A-0D3F-4A6B-8E9C-1F2A3B4C5D6E/File%20Provider%20Storage/Elsewhere.kml'
    for (const uri of [inPlace, elsewhere]) t.served.set(webView(IOS_APP, uri), KML)
    t.connect()
    t.receiver.handleUrlOpen({ url: inPlace, iosOpenInPlace: true })
    t.receiver.handleUrlOpen({ url: elsewhere })
    await vi.waitFor(() => expect(t.storage.getItem(INCOMING_KEY)).toBeNull())
    expect(t.imported.map((f) => f.name)).toEqual(['Original.kml', 'Elsewhere.kml'])
    expect(t.deleted).toEqual([])
  })

  it('keeps every other link for the host, in the order they came', () => {
    const t = setup(IOS_APP, true)
    for (const url of ['https://app.example/invite/123', 'carmanah://open?fire=K61067']) {
      expect(t.receiver.handleUrlOpen({ url })).toBe(false)
    }
    // The same link reported twice in a row is kept once.
    t.receiver.handleUrlOpen({ url: 'carmanah://open?fire=K61067' })
    for (const url of ['', undefined, 42]) expect(t.receiver.handleUrlOpen({ url })).toBe(false)
    expect(t.receiver.handleUrlOpen(null)).toBe(false)
    expect(JSON.parse(t.storage.getItem(OPENED_LINKS_KEY)!)).toEqual(['https://app.example/invite/123', 'carmanah://open?fire=K61067'])
    // None of it is imported.
    expect(t.receiver.waiting).toBe(0)
    expect(t.storage.getItem(INCOMING_KEY)).toBeNull()
    expect(t.fetched).toEqual([])
  })

  it('adds to the links the host has not collected yet, and keeps the newest 20', () => {
    const t = setup(IOS_APP, true)
    t.storage.setItem(OPENED_LINKS_KEY, JSON.stringify(['https://app.example/earlier', 7, null]))
    t.receiver.handleUrlOpen({ url: 'https://app.example/later' })
    expect(JSON.parse(t.storage.getItem(OPENED_LINKS_KEY)!)).toEqual(['https://app.example/earlier', 'https://app.example/later'])

    t.storage.setItem(OPENED_LINKS_KEY, '{not json')
    for (let i = 1; i <= 25; i++) t.receiver.handleUrlOpen({ url: `https://app.example/link/${i}` })
    const kept = JSON.parse(t.storage.getItem(OPENED_LINKS_KEY)!) as string[]
    expect(kept).toHaveLength(20)
    expect(kept[0]).toBe('https://app.example/link/6')
    expect(kept[19]).toBe('https://app.example/link/25')
  })

  it('imports a hand-over reported twice only once', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kml`
    t.served.set(webView(IOS_APP, fileUri), KML)
    // Left in the list by the host's page, then reported again by the plugin.
    t.storage.setItem(INCOMING_KEY, JSON.stringify([{ url: fileUri }]))
    t.receiver.takePending()
    t.receiver.handleUrlOpen({ url: fileUri })
    t.receiver.handleUrlOpen({ url: fileUri })
    // Still waiting its turn a while later: the same hand-over, however late the repeat.
    t.wait(60_000)
    t.receiver.handleUrlOpen({ url: fileUri })
    expect(JSON.parse(t.storage.getItem(INCOMING_KEY)!)).toEqual([{ url: fileUri }])
    t.connect()
    await vi.waitFor(() => expect(t.deleted).toHaveLength(1))
    expect(t.imported).toHaveLength(1)

    // The same file sent again later is a new hand-over.
    t.wait(3001)
    t.receiver.handleUrlOpen({ url: fileUri })
    await vi.waitFor(() => expect(t.deleted).toHaveLength(2))
    expect(t.imported).toHaveLength(2)
  })
})

describe('the installed website opened with files', () => {
  it('imports what the launch queue hands over and skips what it may not read', async () => {
    const t = setup()
    t.connect()
    const result = await t.receiver.handleLaunch({
      files: [
        { getFile: async () => new File([KML], 'Perimeter.kml') },
        {
          getFile: async () => {
            throw new DOMException('not allowed', 'NotAllowedError')
          },
        },
        { getFile: async () => new File([await geoPdf()], 'Ops map.pdf', { type: 'application/pdf' }) },
      ],
    })
    expect(result?.accepted).toEqual(['Perimeter.kml', 'Ops map.pdf'])
    expect(t.imported.map((f) => f.goesTo)).toEqual(['layers', 'My Maps'])
    expect(await t.receiver.handleLaunch({ files: [] })).toBeNull()
    expect(await t.receiver.handleLaunch(undefined)).toBeNull()
  })

  /** One load of the page in the same window (the session storage outlives a reload). */
  const load = (session: Storage, reloaded: boolean) => {
    const t = setup()
    t.env.session = session
    t.env.reloaded = reloaded
    return t
  }

  it('imports a launch once when the browser hands it over again after a reload', async () => {
    const file = new File([KML], 'Perimeter.kml', { lastModified: 1_766_000_000_000 })
    const launch = { files: [{ getFile: async () => file }] }
    const session = memoryStorage()

    const opened = load(session, false)
    opened.connect()
    expect((await opened.receiver.handleLaunch(launch))?.accepted).toEqual(['Perimeter.kml'])
    expect(session.getItem(LAST_LAUNCH_KEY)).toBe(`Perimeter.kml|${file.size}|1766000000000`)

    // The page reloads (an update arrived) and Chrome repeats the launch.
    const reloaded = load(session, true)
    reloaded.connect()
    expect(await reloaded.receiver.handleLaunch(launch)).toBeNull()
    expect(reloaded.imported).toEqual([])
    // Opening the same file again from the computer is a new launch.
    expect((await reloaded.receiver.handleLaunch(launch))?.accepted).toEqual(['Perimeter.kml'])

    // Not a reload (the window was closed and the file opened again): import it.
    const again = load(session, false)
    again.connect()
    expect((await again.receiver.handleLaunch(launch))?.accepted).toEqual(['Perimeter.kml'])
    // After a reload, a different file is never mistaken for the repeat.
    const other = load(session, true)
    other.connect()
    const changed = { files: [{ getFile: async () => new File([GPX], 'Perimeter.kml', { lastModified: 1_766_000_000_001 }) }] }
    expect((await other.receiver.handleLaunch(changed))?.accepted).toEqual(['Perimeter.kml'])
  })

  it('marks a file as done only once it is dealt with: a reload during the import imports what was cut short', async () => {
    const first = new File([KML], 'First.kml', { lastModified: 1_766_000_000_000 })
    const second = new File([GPX], 'Second.gpx', { lastModified: 1_766_000_000_000 })
    const launch = { files: [{ getFile: async () => first }, { getFile: async () => second }] }
    const session = memoryStorage()

    // The first file is imported; the page reloads itself during the second.
    const opened = load(session, false)
    let reached = false
    opened.receiver.connect({
      notify: () => {},
      importFiles: (files) => {
        if (files[0].name === 'First.kml') return opened.target.importFiles(files)
        reached = true
        return new Promise(() => {})
      },
    })
    void opened.receiver.handleLaunch(launch)
    await vi.waitFor(() => expect(reached).toBe(true))
    expect(session.getItem(LAST_LAUNCH_KEY)).toBe(`First.kml|${first.size}|1766000000000`)

    // Chrome repeats the launch: the second file is imported, the first is not imported twice.
    const reloaded = load(session, true)
    reloaded.connect()
    expect((await reloaded.receiver.handleLaunch(launch))?.accepted).toEqual(['Second.gpx'])
    expect(reloaded.imported.map((f) => f.name)).toEqual(['Second.gpx'])
    // A second reload finds nothing left to do.
    const settled = load(session, true)
    settled.connect()
    expect(await settled.receiver.handleLaunch(launch)).toBeNull()
  })
})

describe('the website manifest’s "Open with" types (vite.config.ts)', () => {
  it('follows the manifest rules and names only map files', () => {
    const entries = Object.entries(OPEN_WITH_TYPES)
    expect(entries.length).toBeGreaterThan(0)
    for (const [type, extensions] of entries) {
      // A MIME type with a registered top-level type; a list of extensions, each a dot and at most 16 characters.
      expect(type).toMatch(/^(application|text)\/[\w.+-]+$/)
      expect(Array.isArray(extensions) && extensions.length > 0).toBe(true)
      for (const ext of extensions) expect(ext).toMatch(/^\.[a-z0-9]{1,15}$/)
    }
    expect(entries.flatMap(([, extensions]) => extensions).sort()).toEqual(['.geojson', '.gpx', '.kml', '.kmz', '.pdf'])
  })

  it('gives a file of each type a name the receiver keeps as it is', async () => {
    const samples: Record<string, Uint8Array> = {
      '.kml': strToU8(KML),
      '.kmz': KMZ,
      '.gpx': strToU8(GPX),
      '.geojson': strToU8(GEOJSON),
      '.pdf': await geoPdf(),
    }
    const t = setup()
    t.connect()
    const names = Object.keys(samples).map((ext) => `Opened${ext}`)
    const result = await t.receiver.handleLaunch({
      files: names.map((name) => ({ getFile: async () => new File([samples[name.slice(6)]], name) })),
    })
    expect(result?.accepted).toEqual(names)
  })
})

describe('installFileReceiver', () => {
  const fakeWindow = (location = WEBSITE) => {
    const consumers: ((params: unknown) => void)[] = []
    return {
      consumers,
      win: {
        location,
        fetch: async () => new Response(KML),
        localStorage: memoryStorage(),
        launchQueue: { setConsumer: (c: (params: unknown) => void) => void consumers.push(c) },
      } as unknown as Parameters<typeof installFileReceiver>[0] & { carmanahMaps?: unknown },
    }
  }

  /** The store app's bridge with the App and Filesystem plugins. */
  const storeApp = (plugins = ['App', 'Filesystem']) => {
    const listeners: Record<string, (event: unknown) => void> = {}
    const registered: string[] = []
    const deleted: string[] = []
    vi.stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      convertFileSrc: (path: string) => path.replace('file://', 'capacitor://localhost/_capacitor_file_'),
      PluginHeaders: plugins.map((name) => ({ name })),
      Plugins: {},
      registerPlugin: (name: string) => {
        if (!plugins.includes(name)) throw new Error('should not be asked for a plugin the app does not have')
        registered.push(name)
        return name === 'App'
          ? { addListener: async (event: string, listener: (e: unknown) => void) => void (listeners[event] = listener) }
          : { writeFile: async () => ({ uri: '' }), deleteFile: async (o: { path: string }) => void deleted.push(o.path) }
      },
    })
    return { listeners, registered, deleted }
  }
  /** The crew app's hand-off (docs/crew-app-handoff.md §5), as it leaves it before opening the page. */
  const handOff = (win: ReturnType<typeof fakeWindow>['win'], fields: Record<string, unknown>) =>
    win!.localStorage!.setItem(MAPS_CONTEXT_KEY, JSON.stringify({ ownerId: 'u123', ...fields }))

  it('on the website: puts window.carmanahMaps in place, takes up the saved list and listens to the launch queue', async () => {
    const { win, consumers } = fakeWindow()
    win!.localStorage!.setItem(INCOMING_KEY, JSON.stringify([{ url: 'incoming/a.kml' }]))
    // A website can't be offered for a file, whatever a hand-off says.
    handOff(win, { receivesFiles: true })
    const receiver = installFileReceiver(win)
    expect(win!.carmanahMaps).toBe(receiver.api)
    expect(receiver.api.version).toBe(1)
    expect(Object.isFrozen(receiver.api)).toBe(true)
    expect(receiver.waiting).toBe(1)
    expect(consumers).toHaveLength(1)
    expect(receiver.hostReceivesFiles).toBe(false)
    expect(installFileReceiver(win)).toBe(receiver)

    const app = fakeApp()
    receiver.connect(app.target)
    consumers[0]({ files: [{ getFile: async () => new File([GPX], 'Track.gpx') }] })
    await vi.waitFor(() => expect(app.imported.map((f) => f.name)).toEqual(['a.kml', 'Track.gpx']))
    expect(win!.localStorage!.getItem(INCOMING_KEY)).toBeNull()
  })

  it('in a store app that says it receives files: listens through the App plugin, imports files and keeps other links for the host', async () => {
    const { listeners, registered, deleted } = storeApp()
    const { win, consumers } = fakeWindow(IOS_APP)
    handOff(win, { receivesFiles: true })
    const receiver = installFileReceiver(win)
    expect(registered).toEqual(['App'])
    expect(consumers).toEqual([])
    expect(receiver.hostReceivesFiles).toBe(true)

    const app = fakeApp()
    receiver.connect(app.target)
    listeners.appUrlOpen({ url: `${INBOX}/Perimeter.kml` })
    listeners.appUrlOpen({ url: 'https://app.example/invite/123' })
    await vi.waitFor(() => expect(deleted).toEqual([`${INBOX}/Perimeter.kml`]))
    expect(app.imported.map((f) => f.name)).toEqual(['Perimeter.kml'])
    expect(JSON.parse(win!.localStorage!.getItem(OPENED_LINKS_KEY)!)).toEqual(['https://app.example/invite/123'])
  })

  it.each([
    ['no hand-off', null],
    ['a hand-off that doesn’t say', {}],
    ['receivesFiles: false', { receivesFiles: false }],
    ['receivesFiles: "true"', { receivesFiles: 'true' }],
    ['receivesFiles: 1', { receivesFiles: 1 }],
  ])('in a store app that has the App plugin for another reason (%s): does not listen, so the host’s pages keep every link', async (_label, fields) => {
    const { listeners, registered } = storeApp()
    const { win } = fakeWindow(IOS_APP)
    if (fields) handOff(win, fields)
    const receiver = installFileReceiver(win)
    expect(registered).toEqual([])
    expect(listeners).toEqual({})
    expect(receiver.hostReceivesFiles).toBe(false)
    // The import menu still says how to get a file in.
    expect(saveFirstHint(IPHONE, receiver)).not.toBeNull()

    // What the host hands over itself still works.
    const app = fakeApp()
    receiver.connect(app.target)
    expect((await receiver.api.importFiles([{ url: `${INBOX}/Perimeter.kml` }])).accepted).toEqual(['Perimeter.kml'])
  })

  it('in a store app built without the App plugin: importFiles and the saved list still work', async () => {
    storeApp(['Filesystem'])
    const { win } = fakeWindow(IOS_APP)
    handOff(win, { receivesFiles: true })
    win!.localStorage!.setItem(INCOMING_KEY, JSON.stringify([{ url: `${INBOX}/Listed.kml` }]))
    const receiver = installFileReceiver(win)
    const app = fakeApp()
    receiver.connect(app.target)
    expect((await receiver.api.importFiles([{ url: `${INBOX}/Perimeter.kml` }])).accepted).toEqual(['Perimeter.kml'])
    expect(app.imported.map((f) => f.name)).toEqual(['Listed.kml', 'Perimeter.kml'])
  })
})

const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' }

describe('the import menu’s line where another app can’t hand a file over', () => {
  const IPAD = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', maxTouchPoints: 5 }
  const MAC = { ...IPAD, maxTouchPoints: 0 }
  const ANDROID = { userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' }
  const website = { hostReceivesFiles: false }
  const storeApp = { hostReceivesFiles: true }

  it('tells a phone’s website visitor to save the file first', () => {
    expect(saveFirstHint(IPHONE, website)).toBe('Sent by AirDrop or WhatsApp? Save it to Files, then pick it here.')
    expect(saveFirstHint(IPAD, website)).toBe(saveFirstHint(IPHONE, website))
    expect(saveFirstHint(ANDROID, website)).toBe('Sent on WhatsApp? Save it to your phone, then pick it here.')
  })

  it('says nothing on a computer, or in a store app that says it is offered for map files', () => {
    expect(saveFirstHint(MAC, website)).toBeNull()
    expect(saveFirstHint(IPHONE, storeApp)).toBeNull()
    expect(saveFirstHint(ANDROID, storeApp)).toBeNull()
  })

  it('still says it in a store app that hasn’t said so (no file types declared yet)', () => {
    expect(saveFirstHint(IPHONE, { hostReceivesFiles: false })).not.toBeNull()
    expect(saveFirstHint(ANDROID, { hostReceivesFiles: false })).not.toBeNull()
  })
})

describe('sniffKind', () => {
  const kind = (content: string | Uint8Array) => sniffKind(typeof content === 'string' ? strToU8(content) : content)
  const utf16 = (text: string, bigEndian = false) => {
    const out = new Uint8Array(2 + text.length * 2)
    out.set(bigEndian ? [0xfe, 0xff] : [0xff, 0xfe])
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i)
      out.set(bigEndian ? [code >> 8, code & 0xff] : [code & 0xff, code >> 8], 2 + i * 2)
    }
    return out
  }

  it('tells the map formats apart by content', async () => {
    expect(kind(await geoPdf())).toBe('pdf')
    expect(kind(KMZ)).toBe('zip')
    expect(kind(zipSync({}))).toBe('zip')
    expect(kind(KML)).toBe('kml')
    expect(kind(`\uFEFF  \n${KML}`)).toBe('kml')
    expect(kind(utf16(KML))).toBe('kml')
    expect(kind(utf16(GPX, true))).toBe('gpx')
    expect(kind(GPX)).toBe('gpx')
    expect(kind(GEOJSON)).toBe('geojson')
    expect(kind(CSV)).toBe('text')
    expect(kind('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>')).toBe('text')
    expect(kind(JPEG)).toBe('binary')
    expect(kind(new Uint8Array(0))).toBe('text')
  })

  it('calls a PDF what the importer does: a header after a little junk, but not inside a zipped file', () => {
    expect(kind(new Uint8Array([0, 0, 0x0a, ...strToU8('%PDF-1.7\n')]))).toBe('pdf')
    // A KMZ whose first entry is a PDF stored uncompressed.
    expect(kind(zipSync({ 'files/map.pdf': [strToU8('%PDF-1.7\n'), { level: 0 }], 'doc.kml': strToU8(KML) }))).toBe('zip')
  })
})
