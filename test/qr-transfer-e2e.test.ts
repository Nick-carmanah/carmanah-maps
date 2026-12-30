// @vitest-environment jsdom
/**
 * "Send by QR", end to end without a camera: layers are exported the way the
 * app exports them, played as the pictures the sender draws, shown to the
 * scanner's reader with frames dropped, shuffled and degraded, and what the
 * receiver hands back is imported through the normal import path.
 *
 * What this cannot cover is a real camera pointed at a real screen: see
 * "To verify on devices" in docs/offline-sharing.md.
 */
// The storage module opens IndexedDB on import; tests use an in-memory one.
import 'fake-indexeddb/auto'
import { describe, expect, it } from 'vitest'
import { strToU8 } from 'fflate'
import { buildExport, type ExportInput, type ExportOptions } from '../src/lib/export'
import { parseImportedFile } from '../src/lib/importers'
import { encodeQr, qrToPixels } from '../src/lib/qr/encode'
import { readQr } from '../src/lib/qr/scan'
import { QR_SEND_DEFAULTS, QR_SEND_SIZES, QR_SEND_SPEEDS, qrSendSeconds } from '../src/lib/qr/send'
import { QrReceiver, QrSender, isQrTransferFrame, packFile, planTransfer } from '../src/lib/qr/transfer'
import { sha256Hex } from '../src/lib/sha256'
import { fieldModel } from './fixtures/field-layers'
import { bytesOf as blobBytes } from './fixtures/layers'
import { blurPixels, rng, shuffle } from './helpers/qr'

const DEFAULT_VERSION = QR_SEND_SIZES.find((s) => s.id === QR_SEND_DEFAULTS.size)!.version
const DEFAULT_FPS = QR_SEND_SPEEDS.find((s) => s.id === QR_SEND_DEFAULTS.speed)!.fps

const bytesOf = blobBytes

/** Byte-for-byte the same. (Under jsdom, arrays from a Blob and arrays made
 * here belong to different realms and never compare equal with toEqual.) */
function expectSameBytes(actual: Uint8Array, expected: Uint8Array, label = '') {
  expect(actual.length, label).toBe(expected.length)
  expect(sha256Hex(actual), label).toBe(sha256Hex(expected))
}

const optionsFor = (input: ExportInput, format: ExportOptions['format']): ExportOptions => ({
  format,
  layerIds: input.layers.map((l) => l.id),
  includePhotos: false,
  tracksAsLines: false,
  docName: 'Division A',
})

async function exportBytes(input: ExportInput, format: ExportOptions['format']) {
  const out = await buildExport(input, optionsFor(input, format))
  const bytes = typeof out.content === 'string' ? strToU8(out.content) : await bytesOf(out.content)
  return { ...out, bytes }
}

interface Channel {
  /** Chance that a frame is never seen. */
  loss: number
  /** Pixels per module in the picture. */
  scale: number
  /** Make every picture soft, grey and noisy. */
  degrade?: boolean
  seed: number
}

/**
 * Play a file through pictures of its codes. Frames go by in batches of
 * five, as a camera that is slower than the screen sees them: some never,
 * the rest out of order. Returns the received file and the tallies.
 */
function sendThroughPictures(name: string, mime: string, bytes: Uint8Array, maxVersion: number, channel: Channel) {
  const packed = packFile(name, mime, bytes)
  const plan = planTransfer(packed.length, maxVersion)
  const sender = new QrSender(packed, plan.chunkSize)
  const receiver = new QrReceiver()
  const next = rng(channel.seed)
  let shown = 0
  let read = 0
  while (!receiver.complete) {
    const batch: number[] = []
    for (let i = 0; i < 5; i++, shown++) if (next() >= channel.loss) batch.push(shown)
    for (const seq of shuffle(batch, next)) {
      const code = encodeQr(sender.frame(seq), { version: plan.version, level: plan.level })
      let picture = qrToPixels(code, channel.scale, 3)
      if (channel.degrade) picture = blurPixels(picture, 1, { black: 45, white: 210, noise: 14, next })
      const seen = readQr(picture.data, picture.width, picture.height)
      if (!seen) continue // an unreadable picture is just one more lost frame
      expect(isQrTransferFrame(seen.binaryData)).toBe(true)
      receiver.accept(seen.binaryData)
      read++
      if (receiver.complete) break
    }
    if (shown > plan.count * 6 + 60) throw new Error(`not received after ${shown} frames of ${plan.count}`)
  }
  return { file: receiver.file(), plan, packed, shown, read }
}

describe('send by QR, end to end', () => {
  it('a 5 KB layer file: export → codes → pictures (30 % lost, shuffled) → the same file → import', async () => {
    const input = fieldModel(3)
    const exported = await exportBytes(input, 'kml')
    expect(exported.bytes.length).toBeGreaterThan(4500)
    expect(exported.bytes.length).toBeLessThan(5500)

    const { file, plan, read } = sendThroughPictures(exported.filename, exported.mime, exported.bytes, DEFAULT_VERSION, {
      loss: 0.3,
      scale: 3,
      seed: 1,
    })
    expect(file.name).toBe(exported.filename)
    expect(file.type).toBe(exported.mime)
    expectSameBytes(await bytesOf(file), exported.bytes)
    expect(read).toBeLessThanOrEqual(plan.count + 10)

    const imported = await parseImportedFile(file)
    // (In layer order: the danger tree is in a sublayer, written after its parent's own.)
    expect(imported.features.map((f) => f.name).sort()).toEqual(input.features.map((f) => f.name).sort())
    // Tracks has nothing in it at this size: an empty layer stays on the phone it was on.
    expect(input.layers.map((l) => l.name)).toEqual(['Division A', 'Hazards', 'Tracks'])
    expect(imported.layers.map((l) => l.name)).toEqual(['Division A', 'Hazards'])
    const pump = imported.features.find((f) => f.name === 'Pump site 1')!
    expect(pump.attributes).toEqual([
      { k: 'Status', v: 'OK' },
      { k: 'Hose m', v: '30' },
    ])
  })

  it('a 30 KB layer file with a track, through soft, grey, noisy pictures with half the frames lost', async () => {
    const input = fieldModel(30, 110)
    const exported = await exportBytes(input, 'kml')
    expect(exported.bytes.length).toBeGreaterThan(28_000)
    expect(exported.bytes.length).toBeLessThan(32_000)

    const { file, plan, shown } = sendThroughPictures(exported.filename, exported.mime, exported.bytes, DEFAULT_VERSION, {
      loss: 0.5,
      scale: 5,
      degrade: true,
      seed: 2,
    })
    expectSameBytes(await bytesOf(file), exported.bytes)
    // Half lost: about twice the frames, not the many passes a plain cycle would take.
    expect(shown).toBeLessThan(plan.count * 3 + 30)

    const imported = await parseImportedFile(file)
    expect(imported.features.length).toBe(input.features.length)
    // Our own symbols travel as their key, so plain KML keeps them.
    expect(imported.features.find((f) => f.name === 'Danger tree 1')!.symbol).toBe('hazard')
    const track = imported.features.find((f) => f.name === 'Track 01 Aug 0900')!
    expect(track.times?.length).toBe(110)
  })

  it('a KMZ (what Share sends by default, photos left out) arrives byte for byte and imports', async () => {
    const input = fieldModel(20)
    const exported = await exportBytes(input, 'kmz')
    const { file } = sendThroughPictures(exported.filename, exported.mime, exported.bytes, DEFAULT_VERSION, {
      loss: 0.2,
      scale: 3,
      seed: 3,
    })
    expect(file.name).toMatch(/\.kmz$/)
    expectSameBytes(await bytesOf(file), exported.bytes)
    const imported = await parseImportedFile(file)
    expect(imported.features.length).toBe(input.features.length)
  })

  it('every code size on offer, with and without the tougher codes', async () => {
    const exported = await exportBytes(fieldModel(30, 40), 'kml')
    for (const size of QR_SEND_SIZES) {
      for (const level of ['L', 'M'] as const) {
        const packed = packFile(exported.filename, exported.mime, exported.bytes)
        const plan = planTransfer(packed.length, size.version, level)
        const sender = new QrSender(packed, plan.chunkSize)
        const receiver = new QrReceiver()
        for (let seq = 0; !receiver.complete; seq += 2) {
          const picture = qrToPixels(encodeQr(sender.frame(seq), { version: plan.version, level }), 3, 3)
          const seen = readQr(picture.data, picture.width, picture.height)
          expect(seen, `${size.id} ${level} frame ${seq}`).not.toBeNull()
          receiver.accept(seen!.binaryData)
        }
        expectSameBytes(await bytesOf(receiver.file()), exported.bytes, `${size.id} ${level}`)
      }
    }
  })

  it('at the default settings: a 5 KB file is five codes, a 30 KB file under twenty', async () => {
    const small = await exportBytes(fieldModel(3), 'kml')
    const large = await exportBytes(fieldModel(30, 110), 'kml')
    const plan = (bytes: Uint8Array, name: string) => planTransfer(packFile(name, '', bytes).length, DEFAULT_VERSION)
    const a = plan(small.bytes, small.filename)
    const b = plan(large.bytes, large.filename)
    // 4.9 KB → about 1.5 KB packed → 5 codes; 30 KB → about 5.5 KB → 17 codes.
    expect(a.count).toBe(5)
    expect(b.count).toBeGreaterThanOrEqual(15)
    expect(b.count).toBeLessThanOrEqual(18)
    for (const p of [a, b]) {
      expect(p.version).toBeLessThanOrEqual(DEFAULT_VERSION)
      expect(p.chunkSize).toBeLessThanOrEqual(347)
    }
    expect(qrSendSeconds(a.count, DEFAULT_FPS)).toBe(2)
    expect(qrSendSeconds(b.count, DEFAULT_FPS)).toBeLessThanOrEqual(4)
  })
})
