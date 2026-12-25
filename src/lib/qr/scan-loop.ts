/**
 * What the scanner does with each camera picture, without the camera: where
 * to look and at what size, what to do with a code once read, and what to
 * tell the person. src/components/QrScanner.tsx supplies the pictures and
 * shows the result; test/qr-scan-loop.test.ts drives it with made-up ones.
 *
 * One read a camera picture, so the page is never held up for longer than
 * one decode. Looking for a code: the whole picture, shrunk to what a
 * 640×480 camera shows (the scanner's cost before it asked for a sharper
 * picture), and on the next picture, if that showed nothing, the middle as
 * large as the phone can afford; turn about until a code is read. Once one
 * has been read: only where it was, at full detail, which is what keeps up
 * with an animated code.
 */
import type { QRCode } from 'jsqr'
import {
  centreRect,
  detailScale,
  readQr,
  searchScale,
  trackRect,
  trackScale,
  type QrReadTry,
  type ScanRect,
} from './scan'
import { QrReceiver, isQrTransferFrame } from './transfer'

/** Pixels handed back by a ScanGrab (an ImageData is one). */
export interface ScanPicture {
  data: Uint8ClampedArray
  width: number
  height: number
}

/** Draws `rect` of the camera picture (camera pixels) shrunk by `scale`, and reads the pixels back. */
export type ScanGrab = (rect: ScanRect, scale: number) => ScanPicture

/** What a step ended in: a single code's text, or a whole file from another phone. */
export type ScanOutcome = { link: string } | { file: File }

/** What the scanner shows. */
export interface ScanView {
  /** Pieces of a file received so far; null when no file is coming in. */
  receiving: { have: number; count: number } | null
  /** Receiving, but nothing new for a while. */
  stalled: boolean
  note: string | null
}

export const SCAN_NOTES = {
  newer: 'That code comes from a newer Carmanah Maps. Update this phone to receive it.',
  restarted: 'The other phone started again. Starting over.',
  notIntact: 'That file didn’t arrive intact, so it wasn’t imported. Close the scanner and send it again.',
} as const

/** A code that has not been read for this long, over at least TRACK_MISSES tries, is looked for afresh. */
const TRACK_KEEP_MS = 700
const TRACK_MISSES = 2
/** No new piece for this long while receiving: tell the person. */
const STALL_MS = 2500
/** How long a note stays up: long enough to read, whatever arrives meanwhile. */
const NOTE_MS = 4000

export type ScanCodeAction = 'frame' | 'link' | 'ignore'

/**
 * What to do with a code just read. A frame of another phone's Send by QR
 * screen is collected, where the scanner takes files. Any other code with
 * text in it is a single code (a fire's link) and ends the scan, as it
 * always has, except while a file is coming in, when it is ignored.
 */
export function scanCodeAction(
  code: Pick<QRCode, 'data' | 'binaryData'>,
  state: { takesFiles: boolean; receiving: boolean },
): ScanCodeAction {
  if (state.takesFiles && isQrTransferFrame(code.binaryData)) return 'frame'
  if (code.data && !state.receiving) return 'link'
  return 'ignore'
}

export interface ScanLoopOptions {
  /** Collect the frames of a Send by QR screen (otherwise single codes only). */
  takesFiles: boolean
  /** Milliseconds, like performance.now(). */
  now?: () => number
  read?: typeof readQr
}

interface Found {
  code: QRCode
  /** The part of the camera picture it was read from, and that part's size as read. */
  rect: ScanRect
  width: number
  height: number
}

export class ScanLoop {
  takesFiles: boolean
  private now: () => number
  private read: typeof readQr
  private receiver = new QrReceiver()
  /** Where the last code was, in camera pixels, and how many reads have missed it since. */
  private track: { rect: ScanRect; version: number; at: number; misses: number } | null = null
  /** What looking at the whole picture costs on this phone (0: not timed yet). */
  private msPerPixel = 0
  /** Whether the next look for a code is the closer one, and how many of those there have been. */
  private closerNext = false
  private closerLooks = 0
  private lastNewAt = 0
  private note: string | null = null
  private noteUntil = 0
  private done = false

  constructor(opts: ScanLoopOptions) {
    this.takesFiles = opts.takesFiles
    this.now = opts.now ?? (() => performance.now())
    this.read = opts.read ?? readQr
  }

  /** One camera picture, `frameWidth` × `frameHeight`. Null until a link or a whole file has been read. */
  step(frameWidth: number, frameHeight: number, grab: ScanGrab): ScanOutcome | null {
    if (this.done || !frameWidth || !frameHeight) return null
    const found = this.look(frameWidth, frameHeight, grab)
    if (!found) return null
    const { code, rect } = found
    // Back to camera pixels, to look there first next time. Stamped after
    // the read: a slow read must not make its own find look stale.
    const place = (p: { x: number; y: number }) => ({
      x: rect.x + (p.x * rect.width) / found.width,
      y: rect.y + (p.y * rect.height) / found.height,
    })
    const l = code.location
    this.track = {
      rect: trackRect(
        {
          ...l,
          topLeftCorner: place(l.topLeftCorner),
          topRightCorner: place(l.topRightCorner),
          bottomLeftCorner: place(l.bottomLeftCorner),
          bottomRightCorner: place(l.bottomRightCorner),
        },
        frameWidth,
        frameHeight,
      ),
      version: code.version,
      at: this.now(),
      misses: 0,
    }
    switch (scanCodeAction(code, { takesFiles: this.takesFiles, receiving: this.receiver.started })) {
      case 'frame':
        return this.takeFrame(code.binaryData)
      case 'link':
        this.done = true
        return { link: code.data }
      default:
        return null
    }
  }

  view(): ScanView {
    const now = this.now()
    const r = this.receiver
    return {
      receiving: r.started ? { have: r.have, count: r.count } : null,
      stalled: r.started && !r.complete && now - this.lastNewAt > STALL_MS,
      note: this.note && now < this.noteUntil ? this.note : null,
    }
  }

  private look(frameWidth: number, frameHeight: number, grab: ScanGrab): Found | null {
    const attempt = (rect: ScanRect, scale: number, tries: QrReadTry): Found | null => {
      const picture = grab(rect, scale)
      const code = this.read(picture.data, picture.width, picture.height, tries)
      return code ? { code, rect, width: picture.width, height: picture.height } : null
    }

    const track = this.track
    if (track) {
      // As it is, then smoothed: this part of the picture is small.
      const found = attempt(track.rect, trackScale(track.rect, track.version), 'both')
      if (found) return found
      track.misses++
      if (track.misses >= TRACK_MISSES && this.now() - track.at > TRACK_KEEP_MS) this.track = null
      return null
    }

    const searched = searchScale(frameWidth, frameHeight)
    if (this.closerNext) {
      this.closerNext = false
      const centre = centreRect(frameWidth, frameHeight)
      const detail = detailScale(centre, searched, this.msPerPixel)
      // As it is one time, smoothed the next.
      if (detail) return attempt(centre, detail, this.closerLooks++ % 2 ? 'smooth' : 'plain')
    }
    const whole = { x: 0, y: 0, width: frameWidth, height: frameHeight }
    const started = this.now()
    const found = attempt(whole, searched, 'plain')
    const pixels = frameWidth * searched * (frameHeight * searched)
    const cost = (this.now() - started) / pixels
    this.msPerPixel = this.msPerPixel ? this.msPerPixel * 0.7 + cost * 0.3 : cost
    this.closerNext = !found
    return found
  }

  private say(note: string) {
    this.note = note
    this.noteUntil = this.now() + NOTE_MS
  }

  private takeFrame(bytes: number[]): ScanOutcome | null {
    const status = this.receiver.accept(bytes)
    switch (status) {
      case 'damaged':
      case 'not-a-frame':
      case 'other-transfer':
        return null
      case 'newer-version':
        this.say(SCAN_NOTES.newer)
        return null
      case 'refused':
        this.say(SCAN_NOTES.notIntact)
        return null
    }
    if (status === 'switched') this.say(SCAN_NOTES.restarted)
    if (status !== 'duplicate') this.lastNewAt = this.now()
    if (status !== 'complete') return null
    try {
      const file = this.receiver.file()
      this.done = true
      return { file }
    } catch {
      // The receiver has dropped it and refuses its frames from here on.
      this.say(SCAN_NOTES.notIntact)
      return null
    }
  }
}
