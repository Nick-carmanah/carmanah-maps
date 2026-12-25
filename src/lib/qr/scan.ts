/**
 * Reading QR codes out of camera pictures, for the scanner
 * (src/components/QrScanner.tsx): the decode itself, with a second try on a
 * smoothed copy, and where to look in the next picture once a code has been
 * found. No camera or canvas in here, so it is tested as plain functions.
 */
import jsQR, { type QRCode } from 'jsqr'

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

/** What to tell someone when the camera won't start. */
export function cameraErrorMessage(err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? ''
  if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
    return 'Camera access is off. Allow the camera for Carmanah Maps in the phone’s settings, then try again.'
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
  return 'Camera unavailable. Check that Carmanah Maps is allowed to use the camera.'
}
