/**
 * The scanner's reading helpers (src/lib/qr/scan.ts) and the sender's
 * settings and messages (src/lib/qr/send.ts).
 */
import { describe, expect, it, vi } from 'vitest'
import jsQR from 'jsqr'
import { encodeQr, qrByteCapacity, qrToPixels } from '../src/lib/qr/encode'
import {
  DETAIL_BUDGET_MS,
  SEARCH_PIXELS,
  SEARCH_SIDE,
  browserName,
  inAppName,
  cameraErrorMessage,
  cameraPlace,
  centreRect,
  detailScale,
  readQr,
  searchScale,
  smoothPixels,
  trackRect,
  trackScale,
  type CameraPlace,
} from '../src/lib/qr/scan'
import {
  QR_SEND_DEFAULTS,
  QR_SEND_SIZES,
  QR_SEND_SPEEDS,
  parseQrSendSettings,
  qrBytesText,
  qrSendSeconds,
  qrSendFormat,
  qrTooBigReason,
} from '../src/lib/qr/send'
import { QR_FRAME_OVERHEAD, QR_SEND_MAX_BYTES } from '../src/lib/qr/transfer'
import { blurPixels, randomBytes, rng } from './helpers/qr'

describe('reading a camera picture', () => {
  it('smoothing leaves a flat picture alone and evens out speckle', () => {
    const flat = new Uint8ClampedArray(6 * 5 * 4).fill(200)
    const out = smoothPixels(flat, 6, 5)
    expect(out.length).toBe(flat.length)
    expect(Array.from(out.filter((_, i) => i % 4 !== 3)).every((v) => v === 200)).toBe(true)
    expect(out[3]).toBe(255)

    // One white pixel on black spreads to a ninth over its 3×3 neighbourhood.
    const dot = new Uint8ClampedArray(5 * 5 * 4)
    dot.set([255, 255, 255, 255], (2 * 5 + 2) * 4)
    const soft = smoothPixels(dot, 5, 5)
    expect(soft[(2 * 5 + 2) * 4]).toBe(28)
    expect(soft[(1 * 5 + 1) * 4]).toBe(28)
    expect(soft[0]).toBe(0)
  })

  it('a second, smoothed try reads speckled pictures the plain decoder cannot', () => {
    // Big squares with heavy speckle: the kind of picture a phone held close
    // in poor light gives. jsQR alone reads few of them.
    const next = rng(3)
    let plain = 0
    let both = 0
    const trials = 12
    for (let t = 0; t < trials; t++) {
      const payload = randomBytes(qrByteCapacity(12, 'L'), t)
      const px = blurPixels(qrToPixels(encodeQr(payload), 8), 1, { black: 40, white: 215, noise: 30, next })
      if (jsQR(px.data, px.width, px.height)) plain++
      const read = readQr(px.data, px.width, px.height)
      if (read && Uint8Array.from(read.binaryData).every((b, i) => b === payload[i])) both++
    }
    expect(both).toBe(trials)
    expect(plain).toBeLessThan(trials / 2)
  })

  it("'plain' and 'smooth' each make one try", () => {
    const payload = randomBytes(100, 1)
    const px = qrToPixels(encodeQr(payload), 4)
    expect(readQr(px.data, px.width, px.height, 'plain')?.binaryData).toEqual(Array.from(payload))
    expect(readQr(px.data, px.width, px.height, 'smooth')?.binaryData).toEqual(Array.from(payload))
    const blank = new Uint8ClampedArray(64 * 64 * 4).fill(255)
    expect(readQr(blank, 64, 64)).toBeNull()
  })
})

describe('following a code from one picture to the next', () => {
  const at = (x: number, y: number) => ({ x, y })
  const location = (x: number, y: number, side: number) => ({
    topLeftCorner: at(x, y),
    topRightCorner: at(x + side, y),
    bottomLeftCorner: at(x, y + side),
    bottomRightCorner: at(x + side, y + side),
    topLeftFinderPattern: at(x, y),
    topRightFinderPattern: at(x + side, y),
    bottomLeftFinderPattern: at(x, y + side),
  })

  it('looks at the code plus a margin, inside the picture', () => {
    const rect = trackRect(location(700, 300, 400), 1920, 1080)
    expect(rect).toEqual({ x: 560, y: 160, width: 680, height: 680 })
    // Near an edge the margin is cut off, not moved.
    const edge = trackRect(location(1600, 800, 300), 1920, 1080)
    expect(edge.x + edge.width).toBe(1920)
    expect(edge.y + edge.height).toBe(1080)
    expect(edge.x).toBe(1495)
    const corner = trackRect(location(-20, -20, 100), 640, 480)
    expect(corner.x).toBe(0)
    expect(corner.y).toBe(0)
  })

  it('takes a tilted code by its outermost corners', () => {
    const tilted = {
      ...location(0, 0, 0),
      topLeftCorner: at(500, 400),
      topRightCorner: at(780, 450),
      bottomLeftCorner: at(450, 680),
      bottomRightCorner: at(730, 730),
    }
    const rect = trackRect(tilted, 1920, 1080)
    expect(rect.x).toBeLessThan(450)
    expect(rect.y).toBeLessThan(400)
    expect(rect.x + rect.width).toBeGreaterThan(780)
    expect(rect.y + rect.height).toBeGreaterThan(730)
  })

  it('shrinks a code that has more pixels than the decoder needs, and never enlarges', () => {
    // A version 12 code (65 modules) filling an 884 px square of a 1080p
    // picture: 884 / (65 × 1.7) = 8 px a module, read at 6.
    const big = { x: 0, y: 0, width: 884, height: 884 }
    expect(trackScale(big, 12)).toBeCloseTo(0.75, 2)
    expect(trackScale({ x: 0, y: 0, width: 300, height: 300 }, 12)).toBe(1)
    // A denser code needs more of the pixels.
    expect(trackScale(big, 20)).toBe(1)
  })

  it('a code found in a wide picture is read again from its own corner of it', () => {
    // The whole loop the scanner runs: find in the full picture, crop to the
    // tracked square, read again.
    const payload = randomBytes(300, 4)
    const code = qrToPixels(encodeQr(payload), 5)
    const width = 900
    const height = 700
    const frame = new Uint8ClampedArray(width * height * 4).fill(90)
    const ox = 380
    const oy = 150
    for (let y = 0; y < code.height; y++) {
      frame.set(code.data.subarray(y * code.width * 4, (y + 1) * code.width * 4), ((oy + y) * width + ox) * 4)
    }
    const found = readQr(frame, width, height)!
    expect(found).not.toBeNull()
    const rect = trackRect(found.location, width, height)
    expect(rect.width * rect.height).toBeLessThan((width * height) / 2)
    const crop = new Uint8ClampedArray(rect.width * rect.height * 4)
    for (let y = 0; y < rect.height; y++) {
      const from = ((rect.y + y) * width + rect.x) * 4
      crop.set(frame.subarray(from, from + rect.width * 4), y * rect.width * 4)
    }
    const again = readQr(crop, rect.width, rect.height)
    expect(again?.binaryData).toEqual(Array.from(payload))
  })
})

describe('looking for a code in the whole picture', () => {
  it('reads no more than a 640×480 camera gives, and never enlarges', () => {
    const size = (w: number, h: number) => [Math.round(w * searchScale(w, h)), Math.round(h * searchScale(w, h))]
    // The old camera's picture is read as it is.
    expect(searchScale(640, 480)).toBe(1)
    expect(searchScale(480, 640)).toBe(1)
    expect(searchScale(320, 240)).toBe(1)
    // 16:9: the longer side comes down to 640, a quarter fewer pixels than 640×480.
    expect(size(1080, 1920)).toEqual([360, 640])
    expect(size(1920, 1080)).toEqual([640, 360])
    expect(size(720, 1280)).toEqual([360, 640])
    // 4:3 at any size: 640×480.
    expect(size(4032, 3024)).toEqual([640, 480])
    expect(size(1200, 1600)).toEqual([480, 640])
    // Squarer than 4:3: held to the same number of pixels.
    const [w, h] = size(1080, 1080)
    expect(w).toBe(h)
    expect(w * h).toBeLessThanOrEqual(SEARCH_PIXELS * 1.01)
    expect(w * h).toBeGreaterThan(SEARCH_PIXELS * 0.98)
    expect(Math.max(w, h)).toBeLessThanOrEqual(SEARCH_SIDE)
  })

  it('the closer look is at the middle square', () => {
    expect(centreRect(1080, 1920)).toEqual({ x: 0, y: 420, width: 1080, height: 1080 })
    expect(centreRect(1920, 1080)).toEqual({ x: 420, y: 0, width: 1080, height: 1080 })
    expect(centreRect(640, 480)).toEqual({ x: 80, y: 0, width: 480, height: 480 })
  })

  it('the closer look is as large as the time budget buys, or not taken at all', () => {
    const centre = centreRect(1080, 1920)
    const searched = searchScale(1080, 1920)
    const perPixel = (ms: number) => ms / (360 * 640)
    // Not timed yet: no closer look.
    expect(detailScale(centre, searched, 0)).toBe(0)
    // A fast phone reads the middle in full.
    expect(detailScale(centre, searched, perPixel(5))).toBe(1)
    // A slower one, as much as fits.
    const mid = detailScale(centre, searched, perPixel(30))
    expect(mid).toBeGreaterThan(searched)
    expect(mid).toBeLessThan(1)
    expect((centre.width * mid) ** 2 * perPixel(30)).toBeCloseTo(DETAIL_BUDGET_MS, 5)
    // Too slow for it to show the code any larger than the first look did.
    expect(detailScale(centre, searched, perPixel(150))).toBe(0)
    // A 640×480 camera has no more detail to give.
    expect(detailScale(centreRect(640, 480), 1, perPixel(5))).toBe(0)
  })
})

describe('camera errors', () => {
  it('says what to do', () => {
    expect(cameraErrorMessage({ name: 'NotAllowedError' })).toMatch(/allow the camera/)
    expect(cameraErrorMessage({ name: 'NotFoundError' })).toMatch(/No camera/)
    expect(cameraErrorMessage({ name: 'NotReadableError' })).toMatch(/busy/)
    expect(cameraErrorMessage({ name: 'NoCameraApi' })).toMatch(/can’t use the camera/)
    expect(cameraErrorMessage({ name: 'ScanStopped' })).toMatch(/stopped unexpectedly/)
    expect(cameraErrorMessage(new Error('odd'))).toMatch(/Camera unavailable/)
    expect(cameraErrorMessage(null)).toMatch(/Camera unavailable/)
  })

  describe('camera refused: where its switch is, said for where the page is', () => {
    const REFUSED = ['NotAllowedError', 'SecurityError', 'PermissionDeniedError']
    const each = (place: Partial<CameraPlace> & Pick<CameraPlace, 'phone'>, check: (said: string) => void) =>
      REFUSED.map((name) => cameraErrorMessage({ name }, { embedded: false, standalone: false, browser: null, ...place })).forEach(check)
    const SAFARI = 'Settings, then Safari (on iOS 18 and later: Apps, then Safari), then Camera'

    it('crew app on an iPhone or iPad: Privacy & Security, then Camera, then Carmanah (iOS 15 to 18 and later)', () => {
      each({ embedded: true, phone: 'iphone' }, (said) => {
        expect(said).toBe(
          'Camera access is off. Open the iPhone’s Settings, then Privacy & Security (Privacy on iOS 15), then Camera, and turn on Carmanah. Then try again.',
        )
      })
      each({ embedded: true, phone: 'ipad' }, (said) => expect(said).toMatch(/^Camera access is off\. Open the iPad’s Settings, then Privacy & Security/))
    })

    it('crew app on Android: Settings, Apps, Carmanah, Permissions, as for location', () => {
      each({ embedded: true, phone: 'android', browser: 'Chrome' }, (said) => {
        expect(said).toMatch(/^Camera access is off\. Open the phone’s Settings, then Apps, then Carmanah, then Permissions, then Camera/)
        expect(said).not.toMatch(/web address|browser|site/)
      })
    })

    it('Safari on an iPhone or iPad: Website Settings, then Safari’s own switch, said for iOS 15 and 18, as Safari’s', () => {
      each({ phone: 'iphone', browser: 'Safari' }, (said) => {
        expect(said).toBe(
          `Camera access is off for this site. These are Safari’s steps (another browser has its own): tap the button beside the web address, then Website Settings, then Camera: Allow. If it is allowed there, open the iPhone’s ${SAFARI}, and choose Ask or Allow. Then try again.`,
        )
      })
      each({ phone: 'ipad', browser: 'Safari' }, (said) => expect(said).toMatch(/open the iPad’s Settings, then Safari/))
    })

    it('a browser on an iPhone not told apart: what to look for, never Safari’s steps', () => {
      each({ phone: 'iphone', browser: null }, (said) => {
        expect(said).not.toMatch(/Safari|Website Settings/)
        expect(said).toBe(
          'Camera access is off for this site. Look for this site’s settings by the web address in the browser and allow the camera. If it is allowed there, find the browser in the iPhone’s Settings (on iOS 18 and later, under Apps), then Camera, and turn it on. Then try again.',
        )
      })
    })

    it('inside another app’s own view (no web address, often): the way out to a browser, or that app’s switch', () => {
      each({ phone: 'iphone', inApp: 'Facebook' }, (said) => {
        expect(said).toBe(
          'Camera access is off for this page. It is open inside Facebook, not a browser: look for a way to open it in a browser (often in a menu, as Open in browser). Or allow the camera for Facebook in the iPhone’s Settings (on iOS 18 and later: under Apps). Then try again.',
        )
      })
      each({ phone: 'android', inApp: '' }, (said) => {
        expect(said).toBe(
          'Camera access is off for this page. It is open inside another app, not a browser: look for a way to open it in a browser (often in a menu, as Open in browser). Or allow the camera for that app in the phone’s Settings, under Apps. Then try again.',
        )
      })
      for (const phone of ['iphone', 'ipad', 'android'] as const) {
        for (const inApp of ['Instagram', 'the Google app', '']) {
          each({ phone, inApp }, (said) => expect(said, `${phone} ${inApp}`).not.toMatch(/web address|Website Settings|Safari’s|Permissions, then Camera/))
        }
      }
      // Not on a computer (no app views told apart there), nor before the crew app’s or a home-screen app’s own words.
      each({ phone: null, inApp: '' }, (said) => expect(said).toMatch(/^Camera access is off for this site\. Click the button/))
      each({ embedded: true, phone: 'android', inApp: '' }, (said) => expect(said).toMatch(/then Apps, then Carmanah, then Permissions/))
    })

    it('Chrome, Firefox, Edge, DuckDuckGo, Opera or Brave on an iPhone: never Safari’s steps; its own name, and its own switch in Settings', () => {
      for (const browser of ['Chrome', 'Firefox', 'Edge', 'DuckDuckGo', 'Opera', 'Brave']) {
        each({ phone: 'iphone', browser }, (said) => {
          expect(said, browser).not.toMatch(/Safari|Website Settings/)
          expect(said, browser).toContain(`Look for this site’s settings by the web address in ${browser} and allow the camera.`)
          expect(said, browser).toContain(`open the iPhone’s Settings, then ${browser} (on iOS 18 and later: Apps, then ${browser}), then Camera`)
        })
      }
    })

    it('Chrome on Android: left of the web address, Permissions, Camera; other Android browsers: what to look for', () => {
      each({ phone: 'android', browser: 'Chrome' }, (said) => {
        expect(said).toMatch(/^Camera access is off for this site\. Tap the button to the left of the web address, then Permissions, then Camera: Allow\./)
        expect(said).toContain('allow the camera for Chrome itself in the phone’s Settings, under Apps')
      })
      for (const browser of ['Samsung Internet', 'Firefox', 'Edge', 'DuckDuckGo', 'Opera', 'Brave']) {
        each({ phone: 'android', browser }, (said) => {
          expect(said, browser).toMatch(new RegExp(`^Camera access is off for this site\\. Look for this site’s settings by the web address in ${browser}`))
          expect(said, browser).not.toMatch(/Permissions, then Camera/)
        })
      }
      each({ phone: 'android', browser: null }, (said) => expect(said).toContain('by the web address in the browser'))
      each({ phone: null }, (said) => {
        expect(said).toBe('Camera access is off for this site. Click the button beside the web address and allow the camera. Then try again.')
      })
    })

    it('added to the home screen or installed: no address bar, so never "the web address"', () => {
      each({ standalone: true, phone: 'iphone', browser: 'Safari' }, (said) => {
        expect(said).toBe('Camera access is off. In the iPhone’s Settings, look for Safari (on iOS 18 and later: Apps, then Safari), then Camera, and choose Ask or Allow. Then try again.')
      })
      each({ standalone: true, phone: 'android', browser: 'Chrome' }, (said) => {
        expect(said).toMatch(/^Camera access is off for Carmanah Maps\. Open Chrome, then its Settings, then Site settings, then Camera, and allow this site\./)
      })
      each({ standalone: true, phone: 'android', browser: 'Samsung Internet' }, (said) => {
        expect(said).toMatch(/^Camera access is off for Carmanah Maps\. Open the browser it was added from and look in its settings/)
      })
      // Installed on a computer: Chrome keeps Site settings under Privacy and security.
      each({ standalone: true, phone: null }, (said) => {
        expect(said).toMatch(/then its Settings, then Privacy and security, then Site settings, then Camera/)
      })
      for (const phone of ['iphone', 'ipad', 'android', null] as const) {
        for (const browser of ['Safari', 'Chrome', null]) each({ standalone: true, phone, browser }, (said) => expect(said).not.toMatch(/web address/))
      }
    })

    it('iPhone and iPad words never send someone to "Settings, then Carmanah", which iOS 18 moved under Apps', () => {
      for (const phone of ['iphone', 'ipad'] as const) {
        for (const embedded of [true, false]) {
          for (const standalone of [true, false]) {
            for (const browser of ['Safari', 'Chrome', 'Firefox', null]) {
              each({ embedded, standalone, phone, browser }, (said) => {
                expect(said).not.toMatch(/Settings, then Carmanah/)
                if (/then (Safari|Chrome|Firefox) \(/.test(said)) expect(said).toMatch(/on iOS 18 and later: Apps, then (Safari|Chrome|Firefox)/)
              })
            }
          }
        }
      }
    })

    const UA = {
      android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36',
      androidWebView: 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/BP1A.250505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.7204.63 Mobile Safari/537.36',
      samsung: 'Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36',
      androidFirefox: 'Mozilla/5.0 (Android 15; Mobile; rv:141.0) Gecko/141.0 Firefox/141.0',
      androidEdge: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36 EdgA/138.0.0.0',
      iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
      iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/138.0.7204.156 Mobile/15E148 Safari/604.1',
      iphoneFirefox: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/141.0 Mobile/15E148 Safari/605.1.15',
      iphoneEdge: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 EdgiOS/138.0.3351.65 Mobile/15E148 Safari/605.1.15',
      iphoneInApp: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
      ipadAsMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15',
      // Others in the forms they send (the app versions are made up).
      iphoneDuckDuckGo: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 DuckDuckGo/7 Safari/605.1.15',
      iphoneOpera: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1 OPT/5.4.0',
      iphoneGoogle: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/380.0.0 Mobile/15E148 Safari/604.1',
      iphoneFacebook: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/500.0.0.0.0;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/18.5;FBLC/en_US]',
      iphoneMessenger: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/MessengerForiOS;FBAV/500.0.0.0.0;FBDV/iPhone15,2]',
      iphoneInstagram: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 380.0.0.0.0 (iPhone15,2; iOS 18_5; en_US; en; scale=3.00)',
      androidDuckDuckGo: 'Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.0.0 Mobile DuckDuckGo/5 Safari/537.36',
      androidOpera: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36 OPR/90.0.0.0',
      androidFacebook: 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/BP1A.250505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.7204.63 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/500.0.0.0.0;]',
      androidInstagram: 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/BP1A.250505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.7204.63 Mobile Safari/537.36 Instagram 380.0.0.0.0 Android (35/15; 420dpi)',
      androidGoogle: 'Mozilla/5.0 (Linux; Android 15; Pixel 9 Build/BP1A.250505.005; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/138.0.7204.63 Mobile Safari/537.36 GSA/16.0.0.0.arm64',
    }

    it('tells the browsers apart by the names they give', () => {
      expect(browserName(UA.iphone, 'iphone')).toBe('Safari')
      expect(browserName(UA.iphoneChrome, 'iphone')).toBe('Chrome')
      expect(browserName(UA.iphoneFirefox, 'iphone')).toBe('Firefox')
      expect(browserName(UA.iphoneEdge, 'iphone')).toBe('Edge')
      expect(browserName(UA.iphoneDuckDuckGo, 'iphone')).toBe('DuckDuckGo')
      expect(browserName(UA.iphoneOpera, 'iphone')).toBe('Opera')
      expect(browserName(UA.iphoneInApp, 'iphone')).toBeNull()
      expect(browserName(UA.ipadAsMac, 'ipad')).toBe('Safari')
      expect(browserName(UA.android, 'android')).toBe('Chrome')
      expect(browserName(UA.samsung, 'android')).toBe('Samsung Internet')
      expect(browserName(UA.androidFirefox, 'android')).toBe('Firefox')
      expect(browserName(UA.androidEdge, 'android')).toBe('Edge')
      expect(browserName(UA.androidDuckDuckGo, 'android')).toBe('DuckDuckGo')
      expect(browserName(UA.androidOpera, 'android')).toBe('Opera')
      expect(browserName(UA.androidWebView, 'android')).toBeNull()
      // Brave sends Safari's (or Chrome's) user agent, and says its name to the page instead.
      expect(browserName(UA.iphone, 'iphone', true)).toBe('Brave')
      expect(browserName(UA.android, 'android', true)).toBe('Brave')
      // Only Safari's own looks like Safari, and only Chrome's own like Chrome: apps' views and other browsers add to it.
      for (const ua of [UA.iphoneGoogle, UA.iphoneFacebook, UA.iphoneMessenger, UA.iphoneInstagram]) expect(browserName(ua, 'iphone'), ua).toBeNull()
      for (const ua of [UA.androidFacebook, UA.androidInstagram, UA.androidGoogle]) expect(browserName(ua, 'android'), ua).toBeNull()
    })

    it('tells an app’s own view from a browser, by the app’s name where it gives one', () => {
      expect(inAppName(UA.iphoneFacebook, 'iphone')).toBe('Facebook')
      expect(inAppName(UA.iphoneMessenger, 'iphone')).toBe('Messenger')
      expect(inAppName(UA.iphoneInstagram, 'iphone')).toBe('Instagram')
      expect(inAppName(UA.iphoneGoogle, 'iphone')).toBe('the Google app')
      expect(inAppName(UA.iphoneInApp, 'iphone')).toBe('')
      expect(inAppName(UA.androidFacebook, 'android')).toBe('Facebook')
      expect(inAppName(UA.androidInstagram, 'android')).toBe('Instagram')
      expect(inAppName(UA.androidGoogle, 'android')).toBe('the Google app')
      expect(inAppName(UA.androidWebView, 'android')).toBe('')
      // A browser, even one not told apart, is not an app's view.
      for (const [ua, phone] of [[UA.iphone, 'iphone'], [UA.iphoneOpera, 'iphone'], [UA.ipadAsMac, 'ipad'], [UA.android, 'android'], [UA.androidOpera, 'android']] as const) {
        expect(inAppName(ua, phone), ua).toBeNull()
      }
      expect(inAppName(UA.iphoneInApp, null)).toBeNull()
    })

    it('reads the place from the page: the phone (an iPad that says it is a Mac, too), the browser, and the home screen', () => {
      try {
        vi.stubGlobal('navigator', { userAgent: UA.android, maxTouchPoints: 5 })
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(display-mode: standalone)' }))
        expect(cameraPlace()).toEqual({ embedded: false, standalone: true, phone: 'android', browser: 'Chrome', inApp: null })
        vi.stubGlobal('matchMedia', () => ({ matches: false }))
        expect(cameraPlace()).toEqual({ embedded: false, standalone: false, phone: 'android', browser: 'Chrome', inApp: null })
        // Brave: Chrome's user agent, its own name to the page.
        vi.stubGlobal('navigator', { userAgent: UA.android, maxTouchPoints: 5, brave: {} })
        expect(cameraPlace().browser).toBe('Brave')
        expect(cameraErrorMessage({ name: 'NotAllowedError' })).not.toMatch(/Chrome|Permissions, then Camera/)
        // Inside Instagram: the app, not a browser.
        vi.stubGlobal('navigator', { userAgent: UA.androidInstagram, maxTouchPoints: 5 })
        expect(cameraPlace()).toEqual({ embedded: false, standalone: false, phone: 'android', browser: null, inApp: 'Instagram' })
        expect(cameraErrorMessage({ name: 'NotAllowedError' })).toMatch(/^Camera access is off for this page\. It is open inside Instagram, not a browser/)
        // iOS before display-mode was reported: navigator.standalone.
        vi.stubGlobal('navigator', { userAgent: UA.iphone, maxTouchPoints: 5, standalone: true })
        expect(cameraPlace()).toEqual({ embedded: false, standalone: true, phone: 'iphone', browser: 'Safari', inApp: null })
        expect(cameraErrorMessage({ name: 'NotAllowedError' })).toMatch(/^Camera access is off\. In the iPhone’s Settings, look for Safari/)
        vi.stubGlobal('navigator', { userAgent: UA.iphoneChrome, maxTouchPoints: 5 })
        expect(cameraErrorMessage({ name: 'NotAllowedError' })).toMatch(/in Chrome and allow the camera.*then Chrome \(on iOS 18 and later: Apps, then Chrome\), then Camera/)
        // An iPad asking for desktop sites says it is a Mac; its touch points give it away.
        vi.stubGlobal('navigator', { userAgent: UA.ipadAsMac, maxTouchPoints: 5 })
        expect(cameraPlace().phone).toBe('ipad')
        vi.stubGlobal('navigator', { userAgent: UA.ipadAsMac, maxTouchPoints: 0 })
        expect(cameraPlace().phone).toBeNull()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('reads the build: the crew app is told the crew app’s switch', async () => {
      vi.resetModules()
      vi.doMock('../src/lib/embedded', () => ({ EMBEDDED: true }))
      try {
        vi.stubGlobal('navigator', { userAgent: UA.androidWebView, maxTouchPoints: 5 })
        const crew = await import('../src/lib/qr/scan')
        expect(crew.cameraPlace()).toEqual({ embedded: true, standalone: false, phone: 'android', browser: null, inApp: '' })
        expect(crew.cameraErrorMessage({ name: 'NotAllowedError' })).toMatch(/then Apps, then Carmanah, then Permissions/)
      } finally {
        vi.doUnmock('../src/lib/embedded')
        vi.unstubAllGlobals()
        vi.resetModules()
      }
    })
  })
})

describe('sender settings', () => {
  it('defaults are a middle-sized code at eight a second', () => {
    const size = QR_SEND_SIZES.find((s) => s.id === QR_SEND_DEFAULTS.size)!
    const speed = QR_SEND_SPEEDS.find((s) => s.id === QR_SEND_DEFAULTS.speed)!
    const perCode = qrByteCapacity(size.version, 'L') - QR_FRAME_OVERHEAD
    expect(perCode).toBe(347)
    expect(speed.fps).toBe(8)
    expect(QR_SEND_DEFAULTS.tough).toBe(false)
  })

  it('every size on offer is one jsQR reads', () => {
    for (const s of QR_SEND_SIZES) expect(s.version).not.toBe(23)
  })

  it('saved settings survive, rubbish falls back to the defaults', () => {
    expect(parseQrSendSettings(null)).toEqual(QR_SEND_DEFAULTS)
    expect(parseQrSendSettings('not json')).toEqual(QR_SEND_DEFAULTS)
    expect(parseQrSendSettings('null')).toEqual(QR_SEND_DEFAULTS)
    expect(parseQrSendSettings('{"size":"huge","speed":7,"tough":"yes"}')).toEqual(QR_SEND_DEFAULTS)
    expect(parseQrSendSettings('{"size":"big","speed":"slow","tough":true}')).toEqual({
      size: 'big',
      speed: 'slow',
      tough: true,
    })
  })

  it('estimates the time with room for missed codes', () => {
    expect(qrSendSeconds(1, 8)).toBe(1)
    expect(qrSendSeconds(5, 8)).toBe(2) // 7 codes at 8 a second, half again
    expect(qrSendSeconds(17, 8)).toBe(4)
    expect(qrSendSeconds(17, 4)).toBe(8)
    expect(qrSendSeconds(289, 8)).toBe(55) // the largest file, default settings
  })

  it('sizes and the too-big message read plainly', () => {
    expect(qrBytesText(950)).toBe('950 bytes')
    expect(qrBytesText(4200)).toBe('4.2 KB')
    expect(qrBytesText(31_400)).toBe('31 KB')
    expect(qrBytesText(2_400_000)).toBe('2.4 MB')
    const reason = qrTooBigReason(2_400_000, 310_000)
    expect(reason).toContain('2.4 MB')
    expect(reason).toContain('310 KB once compressed')
    expect(reason).toContain(qrBytesText(QR_SEND_MAX_BYTES))
    expect(reason).toMatch(/AirDrop/)
    expect(reason).toMatch(/Quick Share/)
    expect(reason).toMatch(/USB stick/)
    expect(qrTooBigReason(20_000_000, null)).toContain('This file is 20.0 MB.')
    expect(qrTooBigReason(400_000, 399_000)).toContain('This file is 400 KB and doesn’t compress')
  })
})

describe('what format the layers go in', () => {
  it('KML, unless an imported icon has to travel as a picture', () => {
    expect(qrSendFormat([])).toBe('kml')
    expect(qrSendFormat([undefined, null, '', 'hazard', 'pump'])).toBe('kml')
    expect(qrSendFormat(['hazard', 'icon-3f9a12', undefined])).toBe('kmz')
    expect(qrSendFormat(new Set(['icon-1']))).toBe('kmz')
  })

  it('the sizes the screen offers hold what the write-up says', () => {
    const payload = (id: string) => qrByteCapacity(QR_SEND_SIZES.find((s) => s.id === id)!.version, 'L') - QR_FRAME_OVERHEAD
    expect([payload('big'), payload('normal'), payload('small'), payload('tiny')]).toEqual([172, 347, 566, 838])
    // "Tougher codes" at the default size: about a quarter less.
    expect(qrByteCapacity(12, 'M') - QR_FRAME_OVERHEAD).toBe(267)
  })
})
