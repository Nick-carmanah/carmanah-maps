/**
 * The import picker's `accept` attribute per platform (src/lib/import-accept.ts).
 * The iPhone rule was verified in iOS Safari; the Android browser rule on an
 * Android 16 emulator in Chrome 133 (no camera question, every map file
 * pickable); the crew app on Android keeps no accept, from Capacitor's source
 * (docs/avenza-layers.md, "File pickers on phones"). User-agent strings are
 * the ones those browsers and web views really send.
 */
import { describe, expect, it } from 'vitest'
import { IMPORT_EXTENSIONS, importAccept } from '../src/lib/import-accept'

const IOS = `${IMPORT_EXTENSIONS},application/octet-stream`

const UA = {
  iphoneSafari:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  // Capacitor's WKWebView: no "Version/…" and no "Safari/…".
  iphoneCapacitor:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  iphoneChrome:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1',
  iphoneFirefox:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/141.0 Mobile/15E148 Safari/605.1.15',
  ipadMobileSite:
    'Mozilla/5.0 (iPad; CPU OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  ipod: 'Mozilla/5.0 (iPod touch; CPU iPhone OS 15_8 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/15.6 Mobile/15E148 Safari/604.1',
  // iPadOS asks for desktop sites by default, and then says it is a Mac.
  macSafari:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
  // Capacitor on an iPad that asks for desktop sites.
  ipadCapacitorDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  androidChrome:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
  // Android System WebView, as Capacitor uses it ("; wv" and "Version/4.0").
  androidWebView:
    'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/BP1A.250505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.7204.63 Mobile Safari/537.36',
  androidTablet:
    'Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
  androidFirefox: 'Mozilla/5.0 (Android 15; Mobile; rv:141.0) Gecko/141.0 Firefox/141.0',
  samsungInternet:
    'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
  macChrome:
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
  windowsChrome:
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
  windowsFirefox: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:141.0) Gecko/20100101 Firefox/141.0',
  linuxChrome: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Safari/537.36',
}

describe('importAccept', () => {
  it('keeps the extension list the app has always used', () => {
    expect(IMPORT_EXTENSIONS).toBe('.kml,.kmz,.gpx,.zip,.shp,.csv,.geojson,.json,.pdf')
  })

  it('adds application/octet-stream on iPhone, so the Files picker stops greying out map files', () => {
    for (const ua of [UA.iphoneSafari, UA.iphoneCapacitor, UA.iphoneChrome, UA.iphoneFirefox, UA.ipod]) {
      expect(importAccept({ userAgent: ua, maxTouchPoints: 5 , embedded: false }), ua).toBe(IOS)
    }
  })

  it('does the same on iPad, whether it says iPad or says it is a Mac', () => {
    expect(importAccept({ userAgent: UA.ipadMobileSite, maxTouchPoints: 5 , embedded: false })).toBe(IOS)
    expect(importAccept({ userAgent: UA.macSafari, maxTouchPoints: 5 , embedded: false })).toBe(IOS)
    expect(importAccept({ userAgent: UA.ipadCapacitorDesktop, maxTouchPoints: 5 , embedded: false })).toBe(IOS)
  })

  it('in an Android browser: broad types, then the extensions', () => {
    for (const ua of [UA.androidChrome, UA.androidTablet, UA.androidFirefox, UA.samsungInternet]) {
      expect(importAccept({ userAgent: ua, maxTouchPoints: 5 , embedded: false }), ua).toBe(`application/*,text/*,${IMPORT_EXTENSIONS}`)
      expect(importAccept({ userAgent: ua, maxTouchPoints: 5, embedded: false }), ua).toBe(`application/*,text/*,${IMPORT_EXTENSIONS}`)
    }
  })

  it('in the crew app on Android: no accept, as before, so its strict type filter greys out nothing', () => {
    // Its web view asks for the camera only for an input with `capture`; this one has none.
    expect(importAccept({ userAgent: UA.androidWebView, maxTouchPoints: 5, embedded: true })).toBeUndefined()
    expect(importAccept({ userAgent: UA.androidChrome, maxTouchPoints: 5, embedded: true })).toBeUndefined()
  })

  it('in the crew app on iPhone and iPad: the same as Safari', () => {
    expect(importAccept({ userAgent: UA.iphoneCapacitor, maxTouchPoints: 5, embedded: true })).toBe(IOS)
    expect(importAccept({ userAgent: UA.ipadCapacitorDesktop, maxTouchPoints: 5, embedded: true })).toBe(IOS)
  })

  describe('Android browsers: the picker opens without asking for the camera, and every map file can be picked', () => {
    const accept = importAccept({ userAgent: UA.androidChrome, maxTouchPoints: 5 , embedded: false })!.split(',')
    const types = accept.filter((t) => t.includes('/'))

    it('names no picture, sound or video type, so Chrome does not ask for the camera first', () => {
      // Chrome asks before its picker when accept is empty, is */*, or names
      // image/ or video/ (SelectFileDialog.java); with no accept it asked every time.
      expect(accept.length).toBeGreaterThan(0)
      for (const t of types) expect(t, t).not.toMatch(/^(image|video|audio)\/|^\*\/\*$/)
    })

    it('still names every extension the app imports', () => {
      expect(accept.filter((t) => t.startsWith('.')).join(',')).toBe(IMPORT_EXTENSIONS)
    })

    // What a file provider may say a map file is: Downloads, Drive, a messaging app.
    // A picker that filters by type (the crew app's web view) must still let each through.
    const REPORTED = [
      'application/vnd.google-earth.kml+xml',
      'application/vnd.google-earth.kmz',
      'application/octet-stream', // no extension, or one Android has no type for (.gpx, .geojson)
      'text/xml', // a KML from some providers
      'application/xml',
      'text/plain',
      'application/gpx+xml',
      'application/zip',
      'application/x-zip-compressed',
      'application/x-qgis', // .shp on Android
      'text/csv',
      'text/comma-separated-values',
      'application/geo+json',
      'application/json',
      'application/pdf',
    ]
    const matches = (pattern: string, type: string) =>
      pattern.endsWith('/*') ? type.startsWith(pattern.slice(0, -1)) : pattern === type

    it.each(REPORTED)('a file reported as %s can be picked', (type) => {
      expect(types.some((p) => matches(p, type))).toBe(true)
    })
  })

  it('keeps the plain extension list on a computer, a real Mac included', () => {
    expect(importAccept({ userAgent: UA.macSafari, maxTouchPoints: 0 , embedded: false })).toBe(IMPORT_EXTENSIONS)
    expect(importAccept({ userAgent: UA.macSafari , embedded: false })).toBe(IMPORT_EXTENSIONS)
    expect(importAccept({ userAgent: UA.macChrome, maxTouchPoints: 0 , embedded: false })).toBe(IMPORT_EXTENSIONS)
    // A Mac reports at most one touch point (a trackpad, in some browsers).
    expect(importAccept({ userAgent: UA.macChrome, maxTouchPoints: 1 , embedded: false })).toBe(IMPORT_EXTENSIONS)
    for (const ua of [UA.windowsChrome, UA.windowsFirefox, UA.linuxChrome]) {
      // A Windows or Linux touch screen is still a computer.
      expect(importAccept({ userAgent: ua, maxTouchPoints: 10 , embedded: false }), ua).toBe(IMPORT_EXTENSIONS)
    }
  })

  it('takes navigator as it is, with whether it is the crew app', () => {
    const nav = { userAgent: UA.iphoneCapacitor, maxTouchPoints: 5, language: 'en-CA' }
    expect(importAccept({ ...nav, embedded: true })).toBe(IOS)
  })
})
