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
    const each = (place: CameraPlace, check: (said: string) => void) =>
      REFUSED.map((name) => cameraErrorMessage({ name }, place)).forEach(check)
    const SAFARI = 'Settings, then Safari (on iOS 18 and later: Apps, then Safari), then Camera, and choose Ask or Allow'

    it('crew app on an iPhone or iPad: Privacy & Security, then Camera, then Carmanah (iOS 15 to 18 and later)', () => {
      each({ embedded: true, standalone: false, phone: 'iphone' }, (said) => {
        expect(said).toBe(
          'Camera access is off. Open the iPhone’s Settings, then Privacy & Security (Privacy on iOS 15), then Camera, and turn on Carmanah. Then try again.',
        )
      })
      each({ embedded: true, standalone: false, phone: 'ipad' }, (said) => expect(said).toMatch(/^Camera access is off\. Open the iPad’s Settings, then Privacy & Security/))
    })

    it('crew app on Android: Settings, Apps, Carmanah, Permissions, as for location', () => {
      each({ embedded: true, standalone: false, phone: 'android' }, (said) => {
        expect(said).toMatch(/^Camera access is off\. Open the phone’s Settings, then Apps, then Carmanah, then Permissions, then Camera/)
        expect(said).not.toMatch(/web address|browser|site/)
      })
    })

    it('website in a browser tab: the button by the web address, its own way on each phone, then the browser’s own setting', () => {
      each({ embedded: false, standalone: false, phone: 'iphone' }, (said) => {
        expect(said).toBe(
          `Camera access is off for this site. Tap the button beside the web address, then Website Settings, then Camera: Allow. If it is allowed there, open the iPhone’s ${SAFARI}. Then try again.`,
        )
      })
      each({ embedded: false, standalone: false, phone: 'ipad' }, (said) => expect(said).toMatch(/open the iPad’s Settings, then Safari/))
      each({ embedded: false, standalone: false, phone: 'android' }, (said) => {
        expect(said).toMatch(/^Camera access is off for this site\. Tap the button to the left of the web address, then Permissions, then Camera: Allow\./)
        expect(said).toMatch(/allow the camera for the browser itself in the phone’s Settings/)
        expect(said).not.toMatch(/Carmanah/)
      })
      each({ embedded: false, standalone: false, phone: null }, (said) => {
        expect(said).toBe('Camera access is off for this site. Click the button beside the web address and allow the camera. Then try again.')
      })
    })

    it('website added to the home screen or installed: no address bar, so never "beside the web address"', () => {
      each({ embedded: false, standalone: true, phone: 'iphone' }, (said) => {
        expect(said).toBe(`Camera access is off. Open the iPhone’s ${SAFARI}. Then try again.`)
      })
      each({ embedded: false, standalone: true, phone: 'ipad' }, (said) => expect(said).toBe(`Camera access is off. Open the iPad’s ${SAFARI}. Then try again.`))
      each({ embedded: false, standalone: true, phone: 'android' }, (said) => {
        expect(said).toMatch(/^Camera access is off for Carmanah Maps\. Open the browser it was added from, then its Settings, then Site settings, then Camera, and allow this site\./)
        expect(said).toMatch(/for the browser itself in the phone’s Settings/)
      })
      // Installed on a computer: Chrome keeps Site settings under Privacy and security.
      each({ embedded: false, standalone: true, phone: null }, (said) => {
        expect(said).toMatch(/^Camera access is off for Carmanah Maps\. Open the browser it was installed from, then its Settings, then Privacy and security, then Site settings, then Camera/)
      })
      for (const phone of ['iphone', 'ipad', 'android', null] as const) {
        each({ embedded: false, standalone: true, phone }, (said) => expect(said).not.toMatch(/web address/))
      }
    })

    it('iPhone and iPad words never send someone to Settings, then Carmanah, which iOS 18 moved under Apps', () => {
      for (const phone of ['iphone', 'ipad'] as const) {
        for (const embedded of [true, false]) {
          for (const standalone of [true, false]) {
            each({ embedded, standalone, phone }, (said) => {
              expect(said).not.toMatch(/Settings, then Carmanah/)
              if (/then Safari/.test(said)) expect(said).toContain('on iOS 18 and later: Apps, then Safari')
            })
          }
        }
      }
    })

    const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/138.0.0.0 Mobile Safari/537.36'
    const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'
    const IPAD_AS_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Safari/605.1.15'

    it('reads the place from the page: the phone (an iPad that says it is a Mac, too) and whether it was opened from the home screen', () => {
      try {
        vi.stubGlobal('navigator', { userAgent: ANDROID, maxTouchPoints: 5 })
        vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(display-mode: standalone)' }))
        expect(cameraPlace()).toEqual({ embedded: false, standalone: true, phone: 'android' })
        vi.stubGlobal('matchMedia', () => ({ matches: false }))
        expect(cameraPlace()).toEqual({ embedded: false, standalone: false, phone: 'android' })
        // iOS before display-mode was reported: navigator.standalone.
        vi.stubGlobal('navigator', { userAgent: IPHONE, maxTouchPoints: 5, standalone: true })
        expect(cameraPlace()).toEqual({ embedded: false, standalone: true, phone: 'iphone' })
        expect(cameraErrorMessage({ name: 'NotAllowedError' })).toMatch(/^Camera access is off\. Open the iPhone’s Settings, then Safari/)
        // An iPad asking for desktop sites says it is a Mac; its touch points give it away.
        vi.stubGlobal('navigator', { userAgent: IPAD_AS_MAC, maxTouchPoints: 5 })
        expect(cameraPlace().phone).toBe('ipad')
        vi.stubGlobal('navigator', { userAgent: IPAD_AS_MAC, maxTouchPoints: 0 })
        expect(cameraPlace().phone).toBeNull()
      } finally {
        vi.unstubAllGlobals()
      }
    })

    it('reads the build: the crew app is told the crew app’s switch', async () => {
      vi.resetModules()
      vi.doMock('../src/lib/embedded', () => ({ EMBEDDED: true }))
      try {
        vi.stubGlobal('navigator', { userAgent: ANDROID, maxTouchPoints: 5 })
        const crew = await import('../src/lib/qr/scan')
        expect(crew.cameraPlace()).toEqual({ embedded: true, standalone: false, phone: 'android' })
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
