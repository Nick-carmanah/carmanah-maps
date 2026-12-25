/**
 * Files handed over by another app (src/lib/receive-files.ts,
 * `window.carmanahMaps`): waiting for the app to start, what reaches the
 * importer and under which name, what is turned away, and which addresses
 * count as "on this device". The app's import and the store app's plugins
 * are stand-ins here; every file is made in the test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import {
  FileReceiver,
  INCOMING_KEY,
  installFileReceiver,
  LAST_LAUNCH_KEY,
  saveFirstHint,
  sniffKind,
  type IncomingFile,
  type ReceiveTarget,
  type ReceiverEnv,
} from '../src/lib/receive-files'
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

const INBOX = 'file:///private/var/mobile/Containers/Data/Application/0000/Documents/Inbox'

/** A stand-in for the app: its import, routed the way `handleFiles` routes, and its toast. */
function fakeApp() {
  const imported: { name: string; type: string; goesTo: 'My Maps' | 'layers'; bytes: Uint8Array }[] = []
  const messages: { message: string; isError: boolean }[] = []
  const target: ReceiveTarget = {
    async importFiles(files) {
      for (const file of files) {
        imported.push({
          name: file.name,
          type: file.type,
          goesTo: file.name.toLowerCase().endsWith('.pdf') ? 'My Maps' : 'layers',
          bytes: new Uint8Array(await file.arrayBuffer()),
        })
      }
    },
    notify: (message, isError = false) => void messages.push({ message, isError }),
  }
  const errors = () => messages.filter((m) => m.isError).map((m) => m.message)
  return { imported, messages, errors, target }
}

/** A receiver on a page, with the files that page can fetch. `native`: inside the store app. */
function setup(location = WEBSITE, native = false) {
  const origin = `${location.protocol}//${location.host}`
  const served = new Map<string, Uint8Array | string>()
  const fetched: { url: string; init?: RequestInit }[] = []
  const deleted: string[] = []
  const storage = memoryStorage()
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
        deleteFile: async (o: { path: string }) => void deleted.push(o.path),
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
        return files[0].name === 'slow.kml' ? new Promise<void>((resolve) => (finishFirst = resolve)) : undefined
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

  it('not a file that isn’t a map: that is the importer’s call, and its message', async () => {
    const t = setup()
    const result = await t.give([
      { name: 'IMG_2041.jpg', bytes: JPEG, type: 'image/jpeg' },
      // The importer has the better message for this one too ("Shapefiles must be zipped…").
      { name: 'points.shp', bytes: new Uint8Array(100) },
    ])
    expect(result).toEqual({ accepted: ['IMG_2041.jpg', 'points.shp'], rejected: [] })
    expect(t.imported.map((f) => f.name)).toEqual(['IMG_2041.jpg', 'points.shp'])
    expect(t.errors()).toEqual([])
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

  it('iPhone store app: reads a file:// copy through the web view and deletes it when asked', async () => {
    const t = setup(IOS_APP, true)
    const pdf = await geoPdf()
    const fileUri = `${INBOX}/K61067%20ops%20map.pdf`
    const served = `capacitor://localhost/_capacitor_file_${fileUri.slice('file://'.length)}`
    t.served.set(served, pdf)

    const result = await t.give([{ url: fileUri, remove: true }])
    expect(result).toEqual({ accepted: ['K61067 ops map.pdf'], rejected: [] })
    expect(t.fetched.map((f) => f.url)).toEqual([served])
    expect(t.imported[0]).toMatchObject({ goesTo: 'My Maps', type: 'application/pdf' })
    expect(t.imported[0].bytes).toEqual(pdf)
    expect(t.deleted).toEqual([fileUri])
  })

  it('keeps the copy unless asked to remove it, and when it gave the web view’s own address', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kml`
    const served = `capacitor://localhost/_capacitor_file_${fileUri.slice('file://'.length)}`
    t.served.set(served, KML)
    const result = await t.give([{ url: fileUri }, { url: served, remove: true }])
    expect(result.accepted).toEqual(['Perimeter.kml', 'Perimeter.kml'])
    expect(t.deleted).toEqual([])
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

  it('says so when the copy has gone or cannot be read, and leaves it alone', async () => {
    const t = setup(IOS_APP, true)
    const missing = await t.give([{ url: `${INBOX}/gone.kml`, remove: true }])
    expect(missing.rejected).toEqual([{ name: 'gone.kml', reason: "couldn't be read (HTTP 404). Try sending it again." }])
    expect(t.deleted).toEqual([])

    t.env.fetch = async () => {
      throw new TypeError('Load failed')
    }
    const failed = await t.give([{ url: `${INBOX}/broken.kml`, remove: true }])
    expect(failed.rejected).toEqual([{ name: 'broken.kml', reason: "couldn't be read. Try sending it again." }])
    expect(t.imported).toEqual([])
  })

  it('removes an unusable copy too: it is no use to anyone', async () => {
    const t = setup(IOS_APP, true)
    const photo = `${INBOX}/IMG_2041.jpg`
    const empty = `${INBOX}/Perimeter.kml`
    t.served.set(`capacitor://localhost/_capacitor_file_${photo.slice('file://'.length)}`, JPEG)
    t.served.set(`capacitor://localhost/_capacitor_file_${empty.slice('file://'.length)}`, new Uint8Array(0))
    const result = await t.give([
      { url: photo, remove: true },
      { url: empty, remove: true },
    ])
    // The photo goes to the importer, which says it isn't a map; the empty file goes nowhere.
    expect(result.accepted).toEqual(['IMG_2041.jpg'])
    expect(result.rejected).toEqual([{ name: 'Perimeter.kml', reason: 'is empty. Ask the sender to send it again.' }])
    expect(t.deleted).toEqual([photo, empty])
  })
})

describe('the list the host left before opening the page', () => {
  it('is read once, removed, and imported when the app is ready', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kmz`
    t.served.set(`capacitor://localhost/_capacitor_file_${fileUri.slice('file://'.length)}`, KMZ)
    t.storage.setItem(INCOMING_KEY, JSON.stringify([{ url: fileUri, name: 'North flank.kmz', remove: true }]))

    expect(t.receiver.takePending()).toBe(1)
    expect(t.storage.getItem(INCOMING_KEY)).toBeNull()
    expect(t.receiver.takePending()).toBe(0)
    expect(t.imported).toEqual([])

    t.connect()
    await vi.waitFor(() => expect(t.imported.map((f) => f.name)).toEqual(['North flank.kmz']))
    expect(t.deleted).toEqual([fileUri])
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
    t.storage.setItem(INCOMING_KEY, '{not json')
    expect(t.receiver.takePending()).toBe(0)
    expect(t.storage.getItem(INCOMING_KEY)).toBeNull()
    expect(t.receiver.waiting).toBe(0)
  })

  it('carries on without storage', () => {
    const t = setup()
    t.env.storage = null
    expect(t.receiver.takePending()).toBe(0)
    t.env.storage = {
      getItem: () => {
        throw new Error('storage is blocked')
      },
      removeItem: () => {},
    }
    expect(t.receiver.takePending()).toBe(0)
  })
})

describe('a file opened while the page is showing (store app)', () => {
  it('imports the copy iOS made and removes it', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kml`
    t.served.set(`capacitor://localhost/_capacitor_file_${fileUri.slice('file://'.length)}`, KML)
    t.connect()
    expect(t.receiver.handleUrlOpen({ url: fileUri, iosOpenInPlace: false })).toBe(true)
    await vi.waitFor(() => expect(t.imported.map((f) => f.name)).toEqual(['Perimeter.kml']))
    expect(t.deleted).toEqual([fileUri])
  })

  it('Android: imports the copy the crew app made in its cache and removes it', async () => {
    const t = setup(ANDROID_APP, true)
    const fileUri = 'file:///data/user/0/com.example.crew/cache/incoming/5f0c/North%20flank.kmz'
    t.served.set(`https://localhost/_capacitor_file_${fileUri.slice('file://'.length)}`, KMZ)
    t.connect()
    expect(t.receiver.handleUrlOpen({ url: fileUri })).toBe(true)
    await vi.waitFor(() => expect(t.imported.map((f) => f.name)).toEqual(['North flank.kmz']))
    expect(t.deleted).toEqual([fileUri])
  })

  it('never removes an original opened in place, or a file outside the Inbox', async () => {
    const t = setup(IOS_APP, true)
    const inPlace = `${INBOX}/Original.kml`
    const elsewhere = 'file:///private/var/mobile/Containers/Shared/AppGroup/0000/File%20Provider%20Storage/Elsewhere.kml'
    for (const uri of [inPlace, elsewhere]) t.served.set(`capacitor://localhost/_capacitor_file_${uri.slice('file://'.length)}`, KML)
    t.connect()
    t.receiver.handleUrlOpen({ url: inPlace, iosOpenInPlace: true })
    t.receiver.handleUrlOpen({ url: elsewhere })
    await vi.waitFor(() => expect(t.imported.map((f) => f.name)).toEqual(['Original.kml', 'Elsewhere.kml']))
    expect(t.deleted).toEqual([])
  })

  it('leaves other links to the host', () => {
    const t = setup(IOS_APP, true)
    for (const url of ['https://app.example/invite/123', 'carmanah://open', '', undefined, 42]) {
      expect(t.receiver.handleUrlOpen({ url })).toBe(false)
    }
    expect(t.receiver.handleUrlOpen(null)).toBe(false)
    expect(t.receiver.waiting).toBe(0)
  })

  it('imports a hand-over reported twice only once', async () => {
    const t = setup(IOS_APP, true)
    const fileUri = `${INBOX}/Perimeter.kml`
    t.served.set(`capacitor://localhost/_capacitor_file_${fileUri.slice('file://'.length)}`, KML)
    // Left in the list by the host's page, then reported again by the plugin.
    t.storage.setItem(INCOMING_KEY, JSON.stringify([{ url: fileUri }]))
    t.receiver.takePending()
    t.receiver.handleUrlOpen({ url: fileUri })
    t.receiver.handleUrlOpen({ url: fileUri })
    t.connect()
    await vi.waitFor(() => expect(t.imported).toHaveLength(1))

    // The same file sent again later is a new hand-over.
    t.wait(3001)
    t.receiver.handleUrlOpen({ url: fileUri })
    await vi.waitFor(() => expect(t.imported).toHaveLength(2))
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

  it('imports a launch once when the browser hands it over again after a reload', async () => {
    const file = new File([KML], 'Perimeter.kml', { lastModified: 1_766_000_000_000 })
    const launch = { files: [{ getFile: async () => file }] }
    const session = memoryStorage()
    const load = (reloaded: boolean) => {
      const t = setup()
      t.env.session = session
      t.env.reloaded = reloaded
      t.connect()
      return t
    }

    const opened = load(false)
    expect((await opened.receiver.handleLaunch(launch))?.accepted).toEqual(['Perimeter.kml'])
    expect(session.getItem(LAST_LAUNCH_KEY)).toBe(`Perimeter.kml|${file.size}|1766000000000`)

    // The page reloads (an update arrived) and Chrome repeats the launch.
    const reloaded = load(true)
    expect(await reloaded.receiver.handleLaunch(launch)).toBeNull()
    expect(reloaded.imported).toEqual([])
    // Opening the same file again from the computer is a new launch.
    expect((await reloaded.receiver.handleLaunch(launch))?.accepted).toEqual(['Perimeter.kml'])

    // Not a reload (the window was closed and the file opened again): import it.
    const again = load(false)
    expect((await again.receiver.handleLaunch(launch))?.accepted).toEqual(['Perimeter.kml'])
    // After a reload, a different file is never mistaken for the repeat.
    const other = load(true)
    const changed = { files: [{ getFile: async () => new File([GPX], 'Perimeter.kml', { lastModified: 1_766_000_000_001 }) }] }
    expect((await other.receiver.handleLaunch(changed))?.accepted).toEqual(['Perimeter.kml'])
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

  it('on the website: puts window.carmanahMaps in place, takes the saved list and listens to the launch queue', async () => {
    const { win, consumers } = fakeWindow()
    win!.localStorage!.setItem(INCOMING_KEY, JSON.stringify([{ url: 'incoming/a.kml' }]))
    const receiver = installFileReceiver(win)
    expect(win!.carmanahMaps).toBe(receiver.api)
    expect(receiver.api.version).toBe(1)
    expect(Object.isFrozen(receiver.api)).toBe(true)
    expect(win!.localStorage!.getItem(INCOMING_KEY)).toBeNull()
    expect(receiver.waiting).toBe(1)
    expect(consumers).toHaveLength(1)
    expect(installFileReceiver(win)).toBe(receiver)

    const app = fakeApp()
    receiver.connect(app.target)
    consumers[0]({ files: [{ getFile: async () => new File([GPX], 'Track.gpx') }] })
    await vi.waitFor(() => expect(app.imported.map((f) => f.name)).toEqual(['a.kml', 'Track.gpx']))
  })

  it('in the store app: listens for opened files through the App plugin, not the launch queue', async () => {
    const listeners: Record<string, (event: unknown) => void> = {}
    const registered: string[] = []
    vi.stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      convertFileSrc: (path: string) => path.replace('file://', 'capacitor://localhost/_capacitor_file_'),
      PluginHeaders: [{ name: 'App' }, { name: 'Filesystem' }],
      Plugins: {},
      registerPlugin: (name: string) => {
        registered.push(name)
        return name === 'App'
          ? { addListener: async (event: string, listener: (e: unknown) => void) => void (listeners[event] = listener) }
          : { writeFile: async () => ({ uri: '' }), deleteFile: async () => {} }
      },
    })
    const { win, consumers } = fakeWindow(IOS_APP)
    const receiver = installFileReceiver(win)
    expect(registered).toEqual(['App'])
    expect(consumers).toEqual([])
    expect(receiver.hostListens).toBe(true)

    const app = fakeApp()
    receiver.connect(app.target)
    listeners.appUrlOpen({ url: `${INBOX}/Perimeter.kml` })
    listeners.appUrlOpen({ url: 'https://app.example/invite/123' })
    await vi.waitFor(() => expect(app.imported.map((f) => f.name)).toEqual(['Perimeter.kml']))
  })

  it('in a store app built without the App plugin: importFiles and the saved list still work', async () => {
    vi.stubGlobal('Capacitor', {
      isNativePlatform: () => true,
      convertFileSrc: (path: string) => path.replace('file://', 'capacitor://localhost/_capacitor_file_'),
      PluginHeaders: [{ name: 'Filesystem' }],
      registerPlugin: () => {
        throw new Error('should not be asked for a plugin the app does not have')
      },
    })
    const { win } = fakeWindow(IOS_APP)
    const receiver = installFileReceiver(win)
    expect(receiver.hostListens).toBe(false)
    const app = fakeApp()
    receiver.connect(app.target)
    expect((await receiver.api.importFiles([{ url: `${INBOX}/Perimeter.kml` }])).accepted).toEqual(['Perimeter.kml'])
  })
})

describe('the import menu’s line where another app can’t hand a file over', () => {
  const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' }
  const IPAD = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', maxTouchPoints: 5 }
  const MAC = { ...IPAD, maxTouchPoints: 0 }
  const ANDROID = { userAgent: 'Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' }
  const website = { hostListens: false }
  const storeApp = { hostListens: true }

  it('tells a phone’s website visitor to save the file first', () => {
    expect(saveFirstHint(IPHONE, website)).toBe('Sent by AirDrop or WhatsApp? Save it to Files, then pick it here.')
    expect(saveFirstHint(IPAD, website)).toBe(saveFirstHint(IPHONE, website))
    expect(saveFirstHint(ANDROID, website)).toBe('Sent on WhatsApp? Save it to your phone, then pick it here.')
  })

  it('says nothing on a computer, or in a store app that is told about opened files', () => {
    expect(saveFirstHint(MAC, website)).toBeNull()
    expect(saveFirstHint(IPHONE, storeApp)).toBeNull()
    expect(saveFirstHint(ANDROID, storeApp)).toBeNull()
  })

  it('still says it in a store app that isn’t told (no file types declared yet)', () => {
    expect(saveFirstHint(IPHONE, { hostListens: false })).not.toBeNull()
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
