/**
 * The scanner's loop (src/lib/qr/scan-loop.ts) with made-up camera pictures
 * and a clock the test controls: where it looks and at what size, that a
 * single link code still ends the scan, that a slow phone keeps following a
 * code, and that what it tells the person stays up long enough to read.
 */
import { describe, expect, it } from 'vitest'
import { strToU8 } from 'fflate'
import { encodeQr, qrToPixels, type QrPixels } from '../src/lib/qr/encode'
import { DETAIL_BUDGET_MS, SEARCH_PIXELS, readQr } from '../src/lib/qr/scan'
import { SCAN_NOTES, ScanLoop, scanCodeAction, type ScanGrab } from '../src/lib/qr/scan-loop'
import { QrSender, packFile, planTransfer } from '../src/lib/qr/transfer'
import { sha256Hex } from '../src/lib/sha256'
import { cameraPicture, grabPart, randomBytes, type GrabAsk } from './helpers/qr'

const LINK = 'https://example.com/fires/K61234/perimeter.kml'
const linkPixels = (scale: number) => qrToPixels(encodeQr(strToU8(LINK)), scale)

/** A phone-shaped 1080p camera picture, and an old 640×480 one. */
const HD = { width: 1080, height: 1920 }
const SD = { width: 640, height: 480 }

function senderFor(bytes: Uint8Array, name = 'layers.kml') {
  const packed = packFile(name, 'application/vnd.google-earth.kml+xml', bytes)
  const plan = planTransfer(packed.length, 12)
  return { plan, sender: new QrSender(packed, plan.chunkSize) }
}

/** Frame `seq` as the sender draws it, `scale` pixels a square. */
const framePixels = (s: ReturnType<typeof senderFor>, seq: number, scale: number) =>
  qrToPixels(encodeQr(s.sender.frame(seq), { version: s.plan.version }), scale, 3)

/** A picture with `code` in the middle. */
function centred(size: { width: number; height: number }, code?: QrPixels): QrPixels {
  if (!code) return cameraPicture(size.width, size.height)
  return cameraPicture(
    size.width,
    size.height,
    code,
    Math.floor((size.width - code.width) / 2),
    Math.floor((size.height - code.height) / 2),
  )
}

/** A loop on a fake clock where every decode takes `readMs`, with a record of where it looked. */
function rig(opts: { takesFiles?: boolean; readMs?: number } = {}) {
  let clock = 1000
  const asks: (GrabAsk & { tries: string })[] = []
  const loop = new ScanLoop({
    takesFiles: opts.takesFiles ?? true,
    now: () => clock,
    read: (data, width, height, tries) => {
      asks[asks.length - 1].tries = tries ?? 'both'
      clock += opts.readMs ?? 5
      return readQr(data, width, height, tries)
    },
  })
  const step = (picture: QrPixels) => {
    const grab: ScanGrab = (rect, scale) => {
      const part = grabPart(picture, rect, scale)
      asks.push({ rect, scale, width: part.width, height: part.height, tries: '' })
      return part
    }
    return loop.step(picture.width, picture.height, grab)
  }
  return { loop, asks, step, wait: (ms: number) => (clock += ms) }
}

const isWhole = (ask: GrabAsk, size: { width: number; height: number }) =>
  ask.rect.x === 0 && ask.rect.y === 0 && ask.rect.width === size.width && ask.rect.height === size.height

describe('what to do with a code', () => {
  const link = { data: LINK, binaryData: Array.from(strToU8(LINK)) }
  const frame = { data: 'CMQ1…', binaryData: Array.from(senderFor(randomBytes(900, 1)).sender.frame(0)) }

  it('a code with text in it is a link, whether or not the scanner takes files', () => {
    expect(scanCodeAction(link, { takesFiles: true, receiving: false })).toBe('link')
    expect(scanCodeAction(link, { takesFiles: false, receiving: false })).toBe('link')
  })

  it('a Send by QR frame is collected only where files are taken', () => {
    expect(scanCodeAction(frame, { takesFiles: true, receiving: false })).toBe('frame')
    expect(scanCodeAction(frame, { takesFiles: true, receiving: true })).toBe('frame')
    // Without onFile the scanner is what it was: any code's text goes back.
    expect(scanCodeAction(frame, { takesFiles: false, receiving: false })).toBe('link')
  })

  it('other codes are ignored while a file is coming in, and so is a code with no text', () => {
    expect(scanCodeAction(link, { takesFiles: true, receiving: true })).toBe('ignore')
    expect(scanCodeAction({ data: '', binaryData: [1, 2, 3] }, { takesFiles: true, receiving: false })).toBe('ignore')
  })
})

describe('a single link code', () => {
  for (const takesFiles of [true, false]) {
    it(`ends the scan with its text on the first picture (takes files: ${takesFiles})`, () => {
      const { step, asks } = rig({ takesFiles })
      const picture = cameraPicture(HD.width, HD.height, linkPixels(12), 300, 520)
      expect(step(picture)).toEqual({ link: LINK })
      // Found in one look at the whole picture, shrunk to fewer pixels than the old 640×480 scan read.
      expect(asks).toHaveLength(1)
      expect(isWhole(asks[0], HD)).toBe(true)
      expect([asks[0].width, asks[0].height, asks[0].tries]).toEqual([360, 640, 'plain'])
      expect(asks[0].width * asks[0].height).toBeLessThan(SEARCH_PIXELS)
      // Over: nothing more is read.
      expect(step(picture)).toBeNull()
      expect(asks).toHaveLength(1)
    })
  }

  it('on a 640×480 camera the scan is what it was: the whole picture, unshrunk, once a picture', () => {
    const { step, asks } = rig()
    for (let i = 0; i < 6; i++) expect(step(centred(SD))).toBeNull()
    expect(asks).toHaveLength(6)
    for (const ask of asks) {
      expect(isWhole(ask, SD)).toBe(true)
      expect([ask.width, ask.height, ask.tries]).toEqual([640, 480, 'plain'])
    }
    expect(step(centred(SD, linkPixels(6)))).toEqual({ link: LINK })
  })

  it('too small to read in the shrunken picture, it is read in the closer look at the middle, on the next picture', () => {
    const { step, asks } = rig()
    // 3 px a square on a 1080p camera: 1 px once the picture is shrunk.
    const picture = centred(HD, linkPixels(3))
    expect(step(picture)).toBeNull()
    expect(step(picture)).toEqual({ link: LINK })
    expect(asks).toHaveLength(2)
    expect(isWhole(asks[0], HD)).toBe(true)
    expect(asks[1].rect).toEqual({ x: 0, y: 420, width: 1080, height: 1080 })
    expect(asks[1].scale).toBe(1)
  })
})

describe('looking for a code', () => {
  const looks = (readMs: number, pictures = 8) => {
    const { step, asks } = rig({ readMs })
    for (let i = 0; i < pictures; i++) step(centred(HD))
    return asks
  }

  it('reads once a picture: the whole of it shrunk, then the middle in full, turn about', () => {
    const asks = looks(6)
    // One read for each picture, never two.
    expect(asks).toHaveLength(8)
    for (let i = 0; i < asks.length; i += 2) {
      expect(isWhole(asks[i], HD)).toBe(true)
      expect([asks[i].width, asks[i].height, asks[i].tries]).toEqual([360, 640, 'plain'])
      expect(asks[i + 1].rect).toEqual({ x: 0, y: 420, width: 1080, height: 1080 })
      expect(asks[i + 1].scale).toBe(1)
    }
    // The closer look is tried as it is and smoothed, turn about.
    expect(asks.filter((_, i) => i % 2).map((a) => a.tries)).toEqual(['plain', 'smooth', 'plain', 'smooth'])
  })

  it('a slower phone takes a closer look only as large as fits its time budget', () => {
    const asks = looks(30)
    const first = asks[0]
    const msPerPixel = 30 / (first.width * first.height)
    const close = asks[1]
    expect(close.rect).toEqual({ x: 0, y: 420, width: 1080, height: 1080 })
    expect(close.scale).toBeLessThan(1)
    expect(close.scale).toBeGreaterThan(first.scale * 1.15)
    expect(close.width * close.height * msPerPixel).toBeLessThanOrEqual(DETAIL_BUDGET_MS * 1.02)
    expect(close.width * close.height * msPerPixel).toBeGreaterThan(DETAIL_BUDGET_MS * 0.9)
  })

  it('a phone too slow for a closer look does no more than the scan always did', () => {
    const asks = looks(200)
    expect(asks).toHaveLength(8)
    for (const ask of asks) {
      expect(isWhole(ask, HD)).toBe(true)
      expect([ask.width, ask.height, ask.tries]).toEqual([360, 640, 'plain'])
    }
  })

  it('the first look at a new picture is always the whole of it', () => {
    // A code seen and lost: once it is given up, the search starts with the whole picture.
    const { step, asks, wait } = rig()
    const s = senderFor(randomBytes(3000, 2))
    step(centred(HD, framePixels(s, 0, 14)))
    wait(800)
    step(centred(HD))
    step(centred(HD))
    const before = asks.length
    step(centred(HD))
    expect(isWhole(asks[before], HD)).toBe(true)
  })
})

describe('receiving a file from pictures of the sender', () => {
  it('collects the codes, follows them at full detail, and hands back the file', async () => {
    const bytes = randomBytes(3000, 7)
    const s = senderFor(bytes)
    const { loop, step, asks } = rig()
    expect(loop.view()).toEqual({ receiving: null, stalled: false, note: null })
    let outcome = null
    let seen = 0
    for (let seq = 0; !outcome && seq < 60; seq++) {
      // 9 px a square: the code fills 60% of the picture's width.
      outcome = step(centred(HD, framePixels(s, seq, 9)))
      const view = loop.view()
      if (view.receiving) {
        expect(view.receiving.count).toBe(s.plan.count)
        expect(view.receiving.have).toBeGreaterThanOrEqual(seen)
        seen = view.receiving.have
      }
    }
    expect(outcome && 'file' in outcome).toBe(true)
    const file = (outcome as { file: File }).file
    expect(file.name).toBe('layers.kml')
    expect(sha256Hex(new Uint8Array(await file.arrayBuffer()))).toBe(sha256Hex(bytes))
    // After the first find it reads only around the code, about 6 px a square.
    const followed = asks.slice(asks.findIndex((a) => !isWhole(a, HD) && a.rect.width < 1080))
    expect(followed.length).toBeGreaterThanOrEqual(s.plan.count - 1)
    for (const ask of followed) {
      expect(ask.rect.width).toBeLessThan(1080)
      expect(ask.tries).toBe('both')
      expect(ask.width).toBeLessThan(800)
    }
  })

  it('a phone slower than the track lasts still follows the code', () => {
    // Every decode takes 900 ms, longer than a find is kept for. The find is
    // timed from the end of the decode, so the next picture is still read
    // around the code and not all over again.
    const s = senderFor(randomBytes(6000, 3))
    const { loop, step, asks } = rig({ readMs: 900 })
    // 14 px a square: readable in the first, shrunken look.
    step(centred(HD, framePixels(s, 0, 14)))
    expect(asks).toHaveLength(1)
    expect(loop.view().receiving?.have).toBe(1)
    for (let seq = 1; seq <= 6; seq++) step(centred(HD, framePixels(s, seq, 14)))
    expect(loop.view().receiving?.have).toBe(7)
    expect(asks).toHaveLength(7)
    for (const ask of asks.slice(1)) expect(isWhole(ask, HD)).toBe(false)

    // Lost: one miss is forgiven, the second sends it looking afresh.
    step(centred(HD))
    step(centred(HD))
    expect(isWhole(asks[7], HD)).toBe(false)
    expect(isWhole(asks[8], HD)).toBe(false)
    step(centred(HD))
    expect(isWhole(asks[9], HD)).toBe(true)
  })

  it('times a find from the end of its read, not the start', () => {
    // Reads take 300 ms. The second miss ends 600 ms after the find's own
    // read did: inside the 700 ms a find is kept for, so the next look is
    // still around the code. Timed from the start of that read it would be
    // 900 ms, and the code given up a look early.
    const s = senderFor(randomBytes(3000, 4))
    const { step, asks } = rig({ readMs: 300 })
    step(centred(HD, framePixels(s, 0, 14)))
    for (let i = 0; i < 4; i++) step(centred(HD))
    expect(asks).toHaveLength(5)
    expect(asks.slice(1, 4).map((a) => isWhole(a, HD))).toEqual([false, false, false])
    expect(isWhole(asks[4], HD)).toBe(true)
  })

  it('says so when nothing new has come for a while', () => {
    const s = senderFor(randomBytes(3000, 5))
    const { loop, step, wait } = rig()
    step(centred(SD, framePixels(s, 0, 6)))
    expect(loop.view().stalled).toBe(false)
    wait(2000)
    step(centred(SD, framePixels(s, 0, 6)))
    wait(600)
    // Only the same code again: no news for over 2.5 s.
    expect(loop.view().stalled).toBe(true)
    step(centred(SD, framePixels(s, 1, 6)))
    expect(loop.view().stalled).toBe(false)
  })
})

describe('what it tells the person', () => {
  it('"started again" stays up for seconds, not until the next code', () => {
    const a = senderFor(randomBytes(1000, 1))
    const b = senderFor(randomBytes(6000, 2))
    const { loop, step, wait } = rig()
    step(centred(SD, framePixels(a, 0, 6)))
    expect(loop.view().receiving).toEqual({ have: 1, count: a.plan.count })
    // The other phone starts a different file: after eight of its codes in a row, so does this one.
    for (let seq = 0; seq < 8; seq++) {
      expect(loop.view().note).toBeNull()
      step(centred(SD, framePixels(b, seq, 6)))
    }
    expect(loop.view().note).toBe(SCAN_NOTES.restarted)
    expect(loop.view().receiving).toEqual({ have: 1, count: b.plan.count })
    // More codes arrive, new ones and repeats; the note is still there to read.
    for (const seq of [8, 8, 9, 10]) {
      wait(125)
      step(centred(SD, framePixels(b, seq, 6)))
      expect(loop.view().note).toBe(SCAN_NOTES.restarted)
    }
    expect(loop.view().receiving?.have).toBe(4)
    wait(4000)
    expect(loop.view().note).toBeNull()
  })

  it('a file that fails its check is reported, kept on screen, and not collected again', () => {
    // Every code is valid; the whole was never a real file.
    const junk = { plan: { version: 12 }, sender: new QrSender(randomBytes(900, 1), 300) } as ReturnType<typeof senderFor>
    const { loop, step, wait } = rig()
    let seq = 0
    for (; seq < 3; seq++) expect(step(centred(SD, framePixels(junk, seq, 6)))).toBeNull()
    expect(loop.view()).toEqual({ receiving: null, stalled: false, note: SCAN_NOTES.notIntact })
    // The same codes keep playing: nothing is collected, the note stays.
    for (; seq < 12; seq++) {
      wait(125)
      expect(step(centred(SD, framePixels(junk, seq, 6)))).toBeNull()
      expect(loop.view()).toEqual({ receiving: null, stalled: false, note: SCAN_NOTES.notIntact })
    }
    wait(4100)
    expect(loop.view().note).toBeNull()

    // A real file afterwards is still received.
    const good = senderFor(randomBytes(500, 9))
    let outcome = null
    for (let i = 0; !outcome && i < 20; i++) outcome = step(centred(SD, framePixels(good, i, 6)))
    expect(outcome && 'file' in outcome).toBe(true)
  })

  it('a code from a newer version of the app says to update', () => {
    const s = senderFor(randomBytes(200, 1))
    const newer = s.sender.frame(0)
    newer[3] = 0x32 // "CMQ2"
    const { loop, step } = rig()
    expect(step(centred(SD, qrToPixels(encodeQr(newer), 6, 3)))).toBeNull()
    expect(loop.view()).toEqual({ receiving: null, stalled: false, note: SCAN_NOTES.newer })
  })
})
