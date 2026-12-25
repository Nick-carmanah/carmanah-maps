// @vitest-environment jsdom
/**
 * The scanner's camera loop (src/lib/qr/scan-camera.ts) against a fake
 * camera and canvas: a single link code still comes back as a link, a file
 * comes back as a file, and every way the camera or the reading can fail
 * turns the camera off and says something, instead of going quiet.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { strToU8 } from 'fflate'
import { encodeQr, qrToPixels, type QrPixels } from '../src/lib/qr/encode'
import { cameraErrorMessage } from '../src/lib/qr/scan'
import { startScanner, type ScannerCallbacks } from '../src/lib/qr/scan-camera'
import type { ScanView } from '../src/lib/qr/scan-loop'
import { QrSender, packFile, planTransfer } from '../src/lib/qr/transfer'
import { sha256Hex } from '../src/lib/sha256'
import { cameraPicture, grabPart, randomBytes } from './helpers/qr'

const LINK = 'https://example.com/fires/K61234/perimeter.kml'
const W = 640
const H = 480

/** What the fake camera is pointed at; a test swaps it between pictures. */
let scene: () => QrPixels
let drawThrows: Error | null
let draws: number
let stopTrack: ReturnType<typeof vi.fn>

/** A stand-in 2D context: drawImage notes which part was asked for, getImageData returns it. */
function fakeContext() {
  let part: QrPixels | null = null
  return {
    drawImage(_video: unknown, sx: number, sy: number, sw: number, sh: number, _dx: number, _dy: number, dw: number) {
      draws++
      if (drawThrows) throw drawThrows
      part = grabPart(scene(), { x: sx, y: sy, width: sw, height: sh }, dw / sw)
    },
    getImageData: () => part!,
  }
}

const video = () =>
  ({ readyState: 4, videoWidth: W, videoHeight: H, srcObject: null, play: () => Promise.resolve() }) as unknown as HTMLVideoElement

function callbacks(takesFiles = true) {
  const views: ScanView[] = []
  return {
    views,
    takesFiles: () => takesFiles,
    onView: vi.fn((v: ScanView) => void views.push(v)),
    onLink: vi.fn<(text: string) => void>(),
    onFile: vi.fn<(file: File) => void>(),
    onFail: vi.fn<(message: string) => void>(),
  } satisfies ScannerCallbacks & { views: ScanView[] }
}

function camera(getUserMedia: (c: MediaStreamConstraints) => Promise<MediaStream>) {
  const mock = vi.fn(getUserMedia)
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: mock } })
  return mock
}
const working = () => camera(async () => ({ getTracks: () => [{ stop: stopTrack }] }) as unknown as MediaStream)

const centred = (code: QrPixels) =>
  cameraPicture(W, H, code, Math.floor((W - code.width) / 2), Math.floor((H - code.height) / 2))

beforeEach(() => {
  scene = () => cameraPicture(W, H)
  drawThrows = null
  draws = 0
  stopTrack = vi.fn()
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => fakeContext()) as never)
})

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'mediaDevices')
})

describe('the scanner with a camera', () => {
  it('a single link code comes back as a link, exactly once', async () => {
    const getUserMedia = working()
    scene = () => centred(qrToPixels(encodeQr(strToU8(LINK)), 6))
    for (const takesFiles of [true, false]) {
      const cb = callbacks(takesFiles)
      const stop = startScanner(video(), cb)
      await vi.waitFor(() => expect(cb.onLink).toHaveBeenCalled())
      // The loop has ended: nothing else is reported however long it is left.
      await new Promise((r) => setTimeout(r, 80))
      expect(cb.onLink.mock.calls).toEqual([[LINK]])
      expect(cb.onFile).not.toHaveBeenCalled()
      expect(cb.onFail).not.toHaveBeenCalled()
      // The camera stays on until the scanner is closed.
      expect(stopTrack).not.toHaveBeenCalled()
      stop()
      expect(stopTrack).toHaveBeenCalledTimes(1)
      stopTrack.mockClear()
    }
    expect(getUserMedia.mock.calls[0][0]).toEqual({
      video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } },
    })
  })

  it('the codes of a Send by QR screen come back as the file, with progress on the way', async () => {
    working()
    const bytes = randomBytes(2500, 3)
    const packed = packFile('division-a.kml', 'application/vnd.google-earth.kml+xml', bytes)
    const plan = planTransfer(packed.length, 12)
    const sender = new QrSender(packed, plan.chunkSize)
    let seq = 0
    // A new code every time the camera is looked at.
    scene = () => centred(qrToPixels(encodeQr(sender.frame(seq++), { version: plan.version }), 6, 3))
    const cb = callbacks()
    const stop = startScanner(video(), cb)
    await vi.waitFor(() => expect(cb.onFile).toHaveBeenCalled(), { timeout: 5000 })
    stop()
    const file = cb.onFile.mock.calls[0][0]
    expect(file.name).toBe('division-a.kml')
    expect(sha256Hex(new Uint8Array(await file.arrayBuffer()))).toBe(sha256Hex(bytes))
    expect(cb.onLink).not.toHaveBeenCalled()
    expect(cb.onFail).not.toHaveBeenCalled()
    const counts = cb.views.map((v) => v.receiving?.have ?? 0)
    expect(counts.length).toBeGreaterThan(1)
    expect([...counts].sort((a, b) => a - b)).toEqual(counts)
    expect(cb.views.at(-1)!.receiving).toEqual({ have: plan.count, count: plan.count })
  })
})

describe('when it cannot go on', () => {
  it('no canvas to read pictures with: says so and never opens the camera', () => {
    const getUserMedia = working()
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null)
    const cb = callbacks()
    startScanner(video(), cb)
    expect(cb.onFail.mock.calls).toEqual([[cameraErrorMessage({ name: 'ScanStopped' })]])
    expect(getUserMedia).not.toHaveBeenCalled()
  })

  it('reading a picture throws: the camera is turned off, the person is told, the loop ends', async () => {
    working()
    drawThrows = new RangeError('Out of memory')
    const cb = callbacks()
    startScanner(video(), cb)
    await vi.waitFor(() => expect(cb.onFail).toHaveBeenCalled())
    expect(cb.onFail.mock.calls).toEqual([[cameraErrorMessage({ name: 'ScanStopped' })]])
    expect(cb.onFail.mock.calls[0][0]).toMatch(/stopped unexpectedly/)
    expect(stopTrack).toHaveBeenCalledTimes(1)
    const then = draws
    await new Promise((r) => setTimeout(r, 80))
    expect(draws).toBe(then)
    expect(cb.onFail).toHaveBeenCalledTimes(1)
  })

  it('the camera is refused, busy or missing: each gets its own words', async () => {
    for (const name of ['NotAllowedError', 'NotReadableError', 'NotFoundError', 'SomethingElse']) {
      camera(() => Promise.reject(Object.assign(new Error('no'), { name })))
      const cb = callbacks()
      startScanner(video(), cb)
      await vi.waitFor(() => expect(cb.onFail).toHaveBeenCalled())
      expect(cb.onFail.mock.calls).toEqual([[cameraErrorMessage({ name })]])
    }
    Reflect.deleteProperty(navigator, 'mediaDevices')
    const cb = callbacks()
    startScanner(video(), cb)
    expect(cb.onFail.mock.calls).toEqual([[cameraErrorMessage({ name: 'NoCameraApi' })]])
  })

  it('closed before the camera answers: the camera is turned off as soon as it does, and nothing is reported', async () => {
    let answer!: (s: MediaStream) => void
    camera(() => new Promise((resolve) => (answer = resolve)))
    const cb = callbacks()
    const stop = startScanner(video(), cb)
    stop()
    answer({ getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream)
    await vi.waitFor(() => expect(stopTrack).toHaveBeenCalledTimes(1))
    expect(draws).toBe(0)
    expect(cb.onFail).not.toHaveBeenCalled()
    expect(cb.onLink).not.toHaveBeenCalled()
  })
})
