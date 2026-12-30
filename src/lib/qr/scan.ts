/**
 * Reading QR codes out of camera pictures, for the scanner
 * (src/components/QrScanner.tsx, src/lib/qr/scan-loop.ts): the decode itself,
 * with a second try on a smoothed copy, and which part of a picture to read
 * at what size. No camera or canvas in here, so it is tested as plain
 * functions.
 */
import jsQR, { type QRCode } from 'jsqr'
import { EMBEDDED } from '../embedded'
import { phoneKind } from '../import-accept'

/**
 * A 3×3 box blur of the picture's brightness, as grey RGBA. jsQR reads one
 * pixel per module, so speckle in a camera picture flips modules; averaging
 * neighbours first takes most of it out (test/qr-scan.test.ts).
 */
export function smoothPixels(data: Uint8ClampedArray, width: number, height: number): Uint8ClampedArray<ArrayBuffer> {
  const n = width * height
  const grey = new Uint16Array(n)
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    grey[i] = (data[p] * 54 + data[p + 1] * 183 + data[p + 2] * 19) >> 8
  }
  // Sum of three across, then of three down; edges repeat the edge pixel.
  const across = new Uint16Array(n)
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      const l = grey[row + (x > 0 ? x - 1 : x)]
      const r = grey[row + (x < width - 1 ? x + 1 : x)]
      across[row + x] = l + grey[row + x] + r
    }
  }
  const out = new Uint8ClampedArray(n * 4)
  for (let y = 0; y < height; y++) {
    const up = (y > 0 ? y - 1 : y) * width
    const down = (y < height - 1 ? y + 1 : y) * width
    const row = y * width
    for (let x = 0; x < width; x++) {
      const v = (across[up + x] + across[row + x] + across[down + x]) / 9
      const p = (row + x) * 4
      out[p] = out[p + 1] = out[p + 2] = v
      out[p + 3] = 255
    }
  }
  return out
}

export type QrReadTry = 'plain' | 'smooth' | 'both'

/**
 * Find and read one QR code in RGBA pixels. 'both' tries the picture as it
 * is and, failing that, smoothed.
 */
export function readQr(data: Uint8ClampedArray, width: number, height: number, tries: QrReadTry = 'both'): QRCode | null {
  const read = (px: Uint8ClampedArray) => jsQR(px, width, height, { inversionAttempts: 'dontInvert' })
  if (tries !== 'smooth') {
    const code = read(data)
    if (code || tries === 'plain') return code
  }
  return read(smoothPixels(data, width, height))
}

export interface ScanRect {
  x: number
  y: number
  width: number
  height: number
}

/**
 * Looking for a code, the whole camera picture is shrunk until its longer
 * side is no more than SEARCH_SIDE and it holds no more than SEARCH_PIXELS:
 * what a 640×480 camera gives, which is what the scanner read before it
 * asked the camera for a sharper picture. Decoding takes time in step with
 * the pixel count, so looking for a code costs no more than it always did.
 *
 * A phone's 16:9 picture is its 4:3 picture with the two long edges cut
 * off, so a 1080p picture shrunk to 640 on its longer side (360×640) shows
 * a code exactly as many pixels across as the 640×480 camera did, with a
 * quarter fewer pixels to read. That quarter pays for fetching the pixels
 * out of the larger picture.
 */
export const SEARCH_SIDE = 640
export const SEARCH_PIXELS = 640 * 480

/** How much to shrink the whole picture when looking for a code (1 = not at all). Never enlarges. */
export function searchScale(frameWidth: number, frameHeight: number): number {
  return Math.min(
    1,
    SEARCH_SIDE / Math.max(frameWidth, frameHeight),
    Math.sqrt(SEARCH_PIXELS / (frameWidth * frameHeight)),
  )
}

/** The middle square of the picture: where the frame on screen asks for the code. */
export function centreRect(frameWidth: number, frameHeight: number): ScanRect {
  const side = Math.min(frameWidth, frameHeight)
  return { x: Math.floor((frameWidth - side) / 2), y: Math.floor((frameHeight - side) / 2), width: side, height: side }
}

/** Time the scanner may spend decoding a closer look at the middle of the picture. */
export const DETAIL_BUDGET_MS = 50
/** A closer look has to show the code at least this much larger than the first did. */
const DETAIL_GAIN = 1.15

/**
 * How much to shrink the middle square for a closer look, when the whole
 * picture at `searched` scale shows no code: as large as this phone can
 * read inside `budgetMs`, going by what looking at the whole cost per pixel.
 * A shrunken 1080p picture leaves an animated code's squares two or three
 * pixels wide, too few to read; the middle at full detail shows them. Zero
 * when there is nothing to gain: a camera that has no more detail to give, a
 * phone too slow for it, or no timing to go by yet.
 */
export function detailScale(centre: ScanRect, searched: number, msPerPixel: number, budgetMs = DETAIL_BUDGET_MS): number {
  if (!(msPerPixel > 0)) return 0
  const scale = Math.min(1, Math.sqrt(budgetMs / msPerPixel) / centre.width)
  return scale >= searched * DETAIL_GAIN ? scale : 0
}

/** Pixels per module the decoder gets once a code is being followed. */
const TRACK_PX_PER_MODULE = 6
/** Room kept around a followed code, as a fraction of its size, for a moving hand. */
const TRACK_MARGIN = 0.35

/**
 * Where to look in the next camera picture, given where a code was just
 * read: the square around its four corners plus a margin, kept inside the
 * picture. Reading only that part is several times faster than the whole
 * picture, which is what lets an older phone keep up with an animated code.
 */
export function trackRect(location: QRCode['location'], frameWidth: number, frameHeight: number): ScanRect {
  const corners = [location.topLeftCorner, location.topRightCorner, location.bottomLeftCorner, location.bottomRightCorner]
  const xs = corners.map((c) => c.x)
  const ys = corners.map((c) => c.y)
  const side = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 16)
  const half = (side * (1 + 2 * TRACK_MARGIN)) / 2
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2
  const x0 = Math.max(0, Math.floor(cx - half))
  const y0 = Math.max(0, Math.floor(cy - half))
  const x1 = Math.min(frameWidth, Math.ceil(cx + half))
  const y1 = Math.min(frameHeight, Math.ceil(cy + half))
  return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) }
}

/**
 * How much to shrink a followed code's part of the picture before reading
 * it (1 = not at all). A code that fills a 1080p picture has far more pixels
 * per module than the decoder needs; shrinking averages out speckle and
 * saves time. Never enlarges.
 */
export function trackScale(rect: ScanRect, version: number): number {
  const modules = (17 + 4 * version) * (1 + 2 * TRACK_MARGIN)
  const want = modules * TRACK_PX_PER_MODULE
  return Math.min(1, want / Math.max(rect.width, rect.height))
}

/** Where the camera's switch is for this page. */
export interface CameraPlace {
  /** In the crew app: the switch is the app's own, in the phone's Settings. */
  embedded: boolean
  /** Opened from the home screen (display-mode: standalone): no address bar to tap. */
  standalone: boolean
  /** An iPad that asks for desktop sites says it is a Mac: told apart by its touch points. */
  phone: 'iphone' | 'ipad' | 'android' | null
}

/** This page's place: the build, the phone, and how the page was opened. */
export function cameraPlace(): CameraPlace {
  const nav = typeof navigator === 'undefined' ? null : (navigator as Navigator & { standalone?: boolean })
  const standalone =
    (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches) || nav?.standalone === true
  const userAgent = nav?.userAgent ?? ''
  const kind = nav ? phoneKind({ userAgent, maxTouchPoints: nav.maxTouchPoints }) : null
  const ipad = /\biPad\b/.test(userAgent) || /\bMacintosh\b/.test(userAgent)
  return {
    embedded: EMBEDDED,
    standalone,
    phone: kind === 'ios' ? (ipad ? 'ipad' : 'iphone') : kind,
  }
}

/**
 * The camera was refused: where to turn it back on. A browser stops asking
 * once refused, so the switch has to be named (as for location,
 * src/lib/location-help.ts): the crew app's in the phone's Settings; on the
 * website, the browser's setting for the site, and the browser's own in the
 * phone's Settings when the phone has stopped asking it. iPhone and iPad
 * paths hold from iOS 15 on: iOS 18 moved apps under Settings, then Apps, so
 * the crew app goes by Privacy & Security, which both have, and Safari's
 * setting is said both ways.
 */
export function cameraOffMessage({ embedded, standalone, phone }: CameraPlace): string {
  const apple = phone === 'iphone' ? 'iPhone' : phone === 'ipad' ? 'iPad' : null
  // Safari's own camera setting, from iOS 15 to iOS 18 and later.
  const safariCamera = `the ${apple}’s Settings, then Safari (on iOS 18 and later: Apps, then Safari), then Camera, and choose Ask or Allow`
  if (embedded && apple) {
    return `Camera access is off. Open the ${apple}’s Settings, then Privacy & Security (Privacy on iOS 15), then Camera, and turn on Carmanah. Then try again.`
  }
  if (embedded) {
    return 'Camera access is off. Open the phone’s Settings, then Apps, then Carmanah, then Permissions, then Camera, and choose Allow only while using the app. Then try again.'
  }
  if (standalone && apple) {
    // A web app on the home screen uses Safari's camera setting.
    return `Camera access is off. Open ${safariCamera}. Then try again.`
  }
  const browserToo = ' If it is allowed there, allow the camera for the browser itself in the phone’s Settings.'
  if (standalone && phone === 'android') {
    return `Camera access is off for Carmanah Maps. Open the browser it was added from, then its Settings, then Site settings, then Camera, and allow this site.${browserToo} Then try again.`
  }
  if (standalone) {
    // Installed on a computer: Chrome keeps Site settings under Privacy and security.
    return 'Camera access is off for Carmanah Maps. Open the browser it was installed from, then its Settings, then Privacy and security, then Site settings, then Camera, and allow this site. Then try again.'
  }
  if (apple) {
    return `Camera access is off for this site. Tap the button beside the web address, then Website Settings, then Camera: Allow. If it is allowed there, open ${safariCamera}. Then try again.`
  }
  if (phone === 'android') {
    return `Camera access is off for this site. Tap the button to the left of the web address, then Permissions, then Camera: Allow.${browserToo} Then try again.`
  }
  return 'Camera access is off for this site. Click the button beside the web address and allow the camera. Then try again.'
}

/** What to tell someone when the camera won't start. */
export function cameraErrorMessage(err: unknown, place: CameraPlace = cameraPlace()): string {
  const name = (err as { name?: string } | null)?.name ?? ''
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return cameraOffMessage(place)
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError' || name === 'DevicesNotFoundError') {
    return 'No camera found on this device.'
  }
  if (name === 'NotReadableError' || name === 'AbortError' || name === 'TrackStartError') {
    return 'The camera is busy in another app. Close it there and try again.'
  }
  if (name === 'NoCameraApi') {
    return 'This browser can’t use the camera here. Open Carmanah Maps in the phone’s own browser or the crew app.'
  }
  if (name === 'ScanStopped') {
    return 'The scanner stopped unexpectedly. Try again; if it keeps happening, close other apps first.'
  }
  return 'Camera unavailable. Check that Carmanah Maps is allowed to use the camera.'
}
