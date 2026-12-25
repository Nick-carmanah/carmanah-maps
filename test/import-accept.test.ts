/**
 * The import picker's `accept` attribute per platform (src/lib/import-accept.ts).
 * The iPhone rule was verified in iOS Safari; the Android rule is reasoned from
 * Chrome's and Capacitor's source and still needs a real-phone test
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
      expect(importAccept({ userAgent: ua, maxTouchPoints: 5 }), ua).toBe(IOS)
    }
  })

  it('does the same on iPad, whether it says iPad or says it is a Mac', () => {
    expect(importAccept({ userAgent: UA.ipadMobileSite, maxTouchPoints: 5 })).toBe(IOS)
    expect(importAccept({ userAgent: UA.macSafari, maxTouchPoints: 5 })).toBe(IOS)
    expect(importAccept({ userAgent: UA.ipadCapacitorDesktop, maxTouchPoints: 5 })).toBe(IOS)
  })

  it('sends no accept at all on Android (browser and Capacitor web view)', () => {
    for (const ua of [UA.androidChrome, UA.androidWebView, UA.androidTablet, UA.androidFirefox, UA.samsungInternet]) {
      expect(importAccept({ userAgent: ua, maxTouchPoints: 5 }), ua).toBeUndefined()
    }
  })

  it('keeps the plain extension list on a computer, a real Mac included', () => {
    expect(importAccept({ userAgent: UA.macSafari, maxTouchPoints: 0 })).toBe(IMPORT_EXTENSIONS)
    expect(importAccept({ userAgent: UA.macSafari })).toBe(IMPORT_EXTENSIONS)
    expect(importAccept({ userAgent: UA.macChrome, maxTouchPoints: 0 })).toBe(IMPORT_EXTENSIONS)
    // A Mac reports at most one touch point (a trackpad, in some browsers).
    expect(importAccept({ userAgent: UA.macChrome, maxTouchPoints: 1 })).toBe(IMPORT_EXTENSIONS)
    for (const ua of [UA.windowsChrome, UA.windowsFirefox, UA.linuxChrome]) {
      // A Windows or Linux touch screen is still a computer.
      expect(importAccept({ userAgent: ua, maxTouchPoints: 10 }), ua).toBe(IMPORT_EXTENSIONS)
    }
  })

  it('takes navigator as it is', () => {
    const nav = { userAgent: UA.iphoneCapacitor, maxTouchPoints: 5, language: 'en-CA' }
    expect(importAccept(nav)).toBe(IOS)
  })
})
