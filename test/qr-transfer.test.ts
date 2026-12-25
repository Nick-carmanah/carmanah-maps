/**
 * The "send by QR" frame protocol (src/lib/qr/transfer.ts), without any
 * pictures: packing, frames, and a receiver that is fed them out of order,
 * twice over, with gaps, damaged, and mixed with another file's.
 */
import { describe, expect, it } from 'vitest'
import { deflateSync, inflateSync, strToU8 } from 'fflate'
import { qrByteCapacity } from '../src/lib/qr/encode'
import {
  QR_FRAME_OVERHEAD,
  QR_MAX_FILE_BYTES,
  QR_SEND_MAX_BYTES,
  QrReceiver,
  QrSender,
  QrTransferError,
  inflateWithin,
  isQrTransferFrame,
  packFile,
  parseQrFrame,
  planTransfer,
  unpackFile,
} from '../src/lib/qr/transfer'
import { sha256Hex } from '../src/lib/sha256'
import { randomBytes, rng, shuffle, zeroBomb } from './helpers/qr'

const KML_MIME = 'application/vnd.google-earth.kml+xml'

/** Compressible, like a layer file. */
function fakeKml(bytes: number, seed = 1): Uint8Array {
  const next = rng(seed)
  let s = '<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document>'
  for (let i = 0; s.length < bytes; i++) {
    s += `<Placemark><name>Point ${i}</name><Point><coordinates>${-123 - next()},${49 + next()},0</coordinates></Point></Placemark>`
  }
  return strToU8(s.slice(0, bytes))
}

function senderFor(file: Uint8Array, maxVersion = 12, name = 'layers.kml') {
  const packed = packFile(name, KML_MIME, file)
  const plan = planTransfer(packed.length, maxVersion)
  return { packed, plan, sender: new QrSender(packed, plan.chunkSize) }
}

async function bytesOfFile(f: File) {
  return new Uint8Array(await f.arrayBuffer())
}

describe('packing a file', () => {
  it('comes back with its name, type and bytes', () => {
    const file = fakeKml(20_000)
    const packed = packFile('Div A hose lay.kml', KML_MIME, file)
    expect(packed.length).toBeLessThan(file.length / 2)
    const back = unpackFile(packed)
    expect(back.name).toBe('Div A hose lay.kml')
    expect(back.mime).toBe(KML_MIME)
    expect(back.bytes).toEqual(file)
  })

  it('handles an empty file, binary data that does not compress, and no type', () => {
    for (const file of [new Uint8Array(0), randomBytes(5000, 3)]) {
      const back = unpackFile(packFile('x.kmz', '', file))
      expect(back.bytes).toEqual(file)
      expect(back.mime).toBe('')
    }
  })

  it('keeps accented and non-Latin names, and makes a name safe to save', () => {
    expect(unpackFile(packFile('Périmètre été 火.kml', KML_MIME, fakeKml(100))).name).toBe('Périmètre été 火.kml')
    expect(unpackFile(packFile('../../etc/pass\u0000wd', '', fakeKml(100))).name).toBe('..-..-etc-pass-wd')
    expect(unpackFile(packFile('', '', fakeKml(100))).name).toBe('Received file')
    // 200 three-byte characters: cut to fit the length byte, on a character edge.
    const long = unpackFile(packFile('火'.repeat(200) + '.kml', '', fakeKml(100))).name
    expect(long.length).toBeGreaterThan(40)
    expect(long).toMatch(/^火+$/)
  })

  it('refuses a damaged package: any flipped byte is caught', () => {
    const packed = packFile('a.kml', KML_MIME, fakeKml(3000))
    expect(() => unpackFile(packed)).not.toThrow()
    const next = rng(4)
    for (let i = 0; i < 60; i++) {
      const bad = packed.slice()
      const at = i < 6 ? i : Math.floor(next() * bad.length)
      bad[at] ^= 1 << Math.floor(next() * 8)
      expect(() => unpackFile(bad), `byte ${at}`).toThrow(QrTransferError)
    }
    expect(() => unpackFile(packed.subarray(0, packed.length - 1))).toThrow(/intact/)
    expect(() => unpackFile(new Uint8Array(3))).toThrow(QrTransferError)
  })

  it('inflates what fits the limit, and nothing that does not', () => {
    const data = fakeKml(40_000)
    const deflated = deflateSync(data, { level: 9 })
    expect(inflateWithin(deflated, data.length)).toEqual(data)
    expect(inflateWithin(deflated, data.length + 5000)).toEqual(data)
    expect(inflateWithin(deflated, data.length - 1)).toBeNull()
    expect(inflateWithin(deflated, 0)).toBeNull()
    expect(() => inflateWithin(deflated.subarray(0, deflated.length - 6), data.length)).toThrow()
    expect(() => inflateWithin(randomBytes(500, 4), 10_000)).toThrow()
  })

  it('stops inflating at the limit, without reading the rest of the stream', () => {
    // 5 MB of zeros in 32 KB, followed by a block no inflater can read.
    // Reading that far throws. Stopping at the limit never gets there: take
    // the stop out of inflateWithin and these come back as errors, not null.
    const stream = zeroBomb(Math.ceil(5_000_000 / 258), { thenBreak: true })
    expect(stream.length).toBeLessThan(33_000)
    expect(() => inflateSync(stream)).toThrow(/block type/)
    expect(inflateWithin(stream, 1000)).toBeNull()
    expect(inflateWithin(stream, 500_000)).toBeNull()
    // The stop is at the limit, not somewhere before it.
    expect(() => inflateWithin(stream, 6_000_000)).toThrow(/block type/)
    const whole = inflateWithin(zeroBomb(1000), 258_001)!
    expect(whole.length).toBe(258_001)
    expect(whole.every((b) => b === 0)).toBe(true)
  })

  it('refuses a package that inflates to more than it says, even one that starts with a real file', () => {
    // A complete, correct envelope, then 3 MB more in the same stream. Cut
    // off at the stated length it would pass every check; it is refused
    // because the stream did not end there.
    const file = fakeKml(3000)
    const honest = packFile('layers.kml', KML_MIME, file)
    const stated = new DataView(honest.buffer, honest.byteOffset).getUint32(0)
    const envelope = inflateWithin(honest.subarray(4), stated)!
    const padded = new Uint8Array(stated + 3_000_000)
    padded.set(envelope)
    const deflated = deflateSync(padded, { level: 9 })
    const lying = new Uint8Array(4 + deflated.length)
    new DataView(lying.buffer).setUint32(0, stated)
    lying.set(deflated, 4)
    expect(unpackFile(honest).bytes).toEqual(file)
    expect(() => unpackFile(lying)).toThrow(QrTransferError)

    const withBomb = (says: number) => {
      const bomb = zeroBomb(Math.ceil(60_000_000 / 258))
      const p = new Uint8Array(4 + bomb.length)
      new DataView(p.buffer).setUint32(0, says)
      p.set(bomb, 4)
      return p
    }
    // A false small size, one over the limit, and one no deflate stream this short could reach.
    expect(() => unpackFile(withBomb(1000))).toThrow(QrTransferError)
    expect(() => unpackFile(withBomb(60_000_000))).toThrow(QrTransferError)
    const tiny = new Uint8Array(4 + 20)
    new DataView(tiny.buffer).setUint32(0, 1_000_000)
    tiny.set(zeroBomb(10), 4)
    expect(() => unpackFile(tiny)).toThrow(QrTransferError)
  })

  it('refuses a file over the size limit before compressing it', () => {
    expect(() => packFile('big.kmz', '', new Uint8Array(QR_MAX_FILE_BYTES + 1))).toThrow(/too big/i)
  })
})

describe('planning frames', () => {
  it('evens out the pieces and never goes over the chosen code size', () => {
    for (const total of [1, 50, 346, 347, 348, 1000, 5000, 33_333, QR_SEND_MAX_BYTES]) {
      for (const maxVersion of [6, 8, 12, 16, 20, 25]) {
        const plan = planTransfer(total, maxVersion)
        const where = `${total} bytes, v${maxVersion}`
        expect(plan.version, where).toBeLessThanOrEqual(maxVersion)
        expect(plan.frameBytes, where).toBe(plan.chunkSize + QR_FRAME_OVERHEAD)
        expect(plan.frameBytes, where).toBeLessThanOrEqual(qrByteCapacity(plan.version, 'L'))
        expect(plan.count, where).toBe(Math.ceil(total / plan.chunkSize))
        // No fewer frames would have done, and no frame is mostly padding.
        expect(plan.count, where).toBe(Math.ceil(total / (qrByteCapacity(maxVersion, 'L') - QR_FRAME_OVERHEAD)))
        expect(plan.count * plan.chunkSize - total, where).toBeLessThan(plan.count)
      }
    }
  })

  it('uses a small code for a small file', () => {
    // 40 bytes + 20 of frame = 60: over a version 3 code (53), inside a version 4 (78).
    expect(planTransfer(40, 20).version).toBe(4)
    expect(planTransfer(40, 20).count).toBe(1)
  })

  it('allows for error correction M', () => {
    const l = planTransfer(5000, 12, 'L')
    const m = planTransfer(5000, 12, 'M')
    expect(m.level).toBe('M')
    expect(m.count).toBeGreaterThan(l.count)
    expect(m.frameBytes).toBeLessThanOrEqual(qrByteCapacity(m.version, 'M'))
  })

  it('never picks version 23, which jsQR cannot read', () => {
    for (let total = 990; total <= 1080; total++) {
      expect(planTransfer(total, 25).version, `${total} bytes`).not.toBe(23)
    }
    expect(planTransfer(50_000, 23).version).toBeLessThanOrEqual(22)
  })

  it('refuses what would take thousands of frames', () => {
    expect(() => planTransfer(1_000_000, 4)).toThrow(/too big/i)
    expect(() => planTransfer(0, 12)).toThrow(RangeError)
  })
})

describe('frames', () => {
  it('are all the same length and start with the tag a web link never has', () => {
    const { sender, plan } = senderFor(fakeKml(12_000))
    expect(sender.count).toBe(plan.count)
    for (const seq of [0, 1, sender.count - 1, sender.count, sender.count + 1, 500, 65535]) {
      const frame = sender.frame(seq)
      expect(frame.length).toBe(plan.frameBytes)
      expect(new TextDecoder().decode(frame.subarray(0, 4))).toBe('CMQ1')
      expect(isQrTransferFrame(frame)).toBe(true)
      const parsed = parseQrFrame(frame)
      expect(typeof parsed).toBe('object')
      if (typeof parsed === 'object') {
        expect(parsed.seq).toBe(seq)
        expect(parsed.count).toBe(sender.count)
        expect(parsed.total).toBe(sender.total)
        expect(parsed.id).toBe(sender.id)
        expect(parsed.payload.length).toBe(plan.chunkSize)
      }
    }
  })

  it('carry the file in order in the first `count` frames', () => {
    const { sender, packed } = senderFor(fakeKml(7000))
    const joined = new Uint8Array(sender.count * sender.chunkSize)
    for (let i = 0; i < sender.count; i++) {
      joined.set((parseQrFrame(sender.frame(i)) as { payload: Uint8Array }).payload, i * sender.chunkSize)
    }
    expect(joined.subarray(0, packed.length)).toEqual(packed)
  })

  it('wrap at 65536 and come out the same every time', () => {
    const { sender } = senderFor(fakeKml(3000))
    expect(sender.frame(65536 + 3)).toEqual(sender.frame(3))
    expect(sender.frame(1234)).toEqual(sender.frame(1234))
    expect(sender.frame(1234)).not.toEqual(sender.frame(1235))
  })

  it('wire format is pinned: a change here strands phones on the old version', () => {
    // 600 bytes of a fixed pattern in 100-byte pieces: frames 0, 6 (the
    // first mixed one) and 40.
    const packed = Uint8Array.from({ length: 600 }, (_, i) => (i * 7 + 3) & 0xff)
    const sender = new QrSender(packed, 100)
    expect(sender.count).toBe(6)
    expect(Array.from(sender.frame(0).subarray(0, 16))).toEqual([
      0x43, 0x4d, 0x51, 0x31, ...Array.from(sender.frame(0).subarray(4, 8)), 0, 0, 2, 0x58, 0, 6, 0, 0,
    ])
    expect(sender.id.toString(16)).toBe(sha256Hex(packed).slice(0, 8).replace(/^0+/, ''))
    expect([0, 6, 40].map((seq) => sha256Hex(sender.frame(seq)).slice(0, 16))).toEqual(PINNED_FRAMES)
  })

  it('tells a frame from a link, a newer protocol, and a misread', () => {
    const { sender } = senderFor(fakeKml(3000))
    const frame = sender.frame(2)
    expect(parseQrFrame(strToU8('https://example.org/fires/K12345.kml'))).toBe('not-a-frame')
    expect(isQrTransferFrame(strToU8('https://example.org/CMQ1'))).toBe(false)
    expect(parseQrFrame(new Uint8Array(0))).toBe('not-a-frame')
    expect(parseQrFrame(strToU8('CMQ'))).toBe('not-a-frame')

    const newer = frame.slice()
    newer[3] = 0x32 // "CMQ2"
    expect(parseQrFrame(newer)).toBe('newer-version')

    expect(parseQrFrame(frame.subarray(0, 18))).toBe('damaged')
    const next = rng(8)
    for (let i = 0; i < 100; i++) {
      const bad = frame.slice()
      const at = 4 + Math.floor(next() * (bad.length - 4))
      bad[at] ^= 1 << Math.floor(next() * 8)
      expect(parseQrFrame(bad), `byte ${at}`).toBe('damaged')
    }
    // jsQR hands bytes over as a plain array.
    expect(typeof parseQrFrame(Array.from(frame))).toBe('object')
  })
})

// Filled in from a first run and then left alone: see the test above.
const PINNED_FRAMES = ['0c9101bade87bc7d', 'f8eadcca395ad9dd', '94fe17e676d30054']

describe('receiving', () => {
  it('rebuilds the file from the plain frames, in order', async () => {
    const file = fakeKml(15_000)
    const { sender } = senderFor(file, 12, 'Sector 4 pins.kml')
    const rx = new QrReceiver()
    expect(rx.started).toBe(false)
    for (let seq = 0; seq < sender.count; seq++) {
      expect(rx.complete).toBe(false)
      expect(rx.have).toBe(seq)
      expect(rx.accept(sender.frame(seq))).toBe(seq === sender.count - 1 ? 'complete' : 'added')
    }
    expect(rx.count).toBe(sender.count)
    expect(rx.totalBytes).toBe(sender.total)
    expect(rx.missing()).toEqual([])
    const out = rx.file()
    expect(out.name).toBe('Sector 4 pins.kml')
    expect(out.type).toBe(KML_MIME)
    expect(await bytesOfFile(out)).toEqual(file)
  })

  it('takes frames in any order and ignores repeats', async () => {
    const file = fakeKml(15_000, 2)
    const { sender } = senderFor(file)
    const rx = new QrReceiver()
    const order = shuffle(Array.from({ length: sender.count }, (_, i) => i), rng(3))
    order.forEach((seq, n) => {
      if (n === order.length - 1) return
      expect(rx.accept(sender.frame(seq))).toBe('added')
      expect(rx.accept(sender.frame(seq))).toBe('duplicate')
      expect(rx.accept(sender.frame(order[0]))).toBe('duplicate')
      expect(rx.have).toBe(n + 1)
    })
    expect(rx.accept(sender.frame(order[order.length - 1]))).toBe('complete')
    expect(rx.accept(sender.frame(0))).toBe('complete')
    expect(await bytesOfFile(rx.file())).toEqual(file)
  })

  it('says which pieces are still missing', () => {
    const { sender } = senderFor(fakeKml(6000), 6)
    expect(sender.count).toBeGreaterThanOrEqual(5)
    const rx = new QrReceiver()
    expect(rx.missing()).toEqual([])
    rx.accept(sender.frame(1))
    rx.accept(sender.frame(3))
    const all = Array.from({ length: sender.count }, (_, i) => i)
    expect(rx.missing()).toEqual(all.filter((i) => i !== 1 && i !== 3))
    expect(rx.have).toBe(2)
    // A mixed frame counts towards the total but settles no single piece yet.
    expect(rx.accept(sender.frame(sender.count + 5))).toBe('added')
    expect(rx.have).toBe(3)
    expect(rx.missing().length).toBeGreaterThanOrEqual(sender.count - 3)
  })

  it('is done after any `count` plus a few frames: mixed frames alone will do', async () => {
    const next = rng(21)
    let worst = 0
    let extraTotal = 0
    let runs = 0
    for (const size of [200, 900, 3000, 9000, 30_000, 90_000]) {
      for (let trial = 0; trial < 6; trial++) {
        const file = randomBytes(size, size + trial)
        const { sender } = senderFor(file, 10)
        const rx = new QrReceiver()
        // Start somewhere in the stream, after the plain frames have gone by.
        let seq = sender.count + Math.floor(next() * 5000)
        let used = 0
        while (!rx.complete) {
          rx.accept(sender.frame(seq++))
          used++
          if (used > sender.count + 60) throw new Error(`not done after ${used} frames of ${sender.count}`)
        }
        expect(await bytesOfFile(rx.file())).toEqual(file)
        worst = Math.max(worst, used - sender.count)
        extraTotal += used - sender.count
        runs++
      }
    }
    // Each further frame is new with probability 1 − 2^−(pieces still needed):
    // 1.6 extra on average, and 2^−k to need more than k.
    expect(extraTotal / runs).toBeLessThan(3)
    expect(worst).toBeLessThanOrEqual(12)
  })

  it('a missed frame costs one frame, not a whole cycle', async () => {
    // Half the frames lost at random. A plain repeating cycle would need
    // about log2(count) passes; this needs about two passes' worth.
    const next = rng(77)
    for (const size of [4000, 30_000]) {
      const file = randomBytes(size, 5)
      const { sender } = senderFor(file, 12)
      const rx = new QrReceiver()
      let sent = 0
      let caught = 0
      while (!rx.complete) {
        const frame = sender.frame(sent++)
        if (next() < 0.5) continue
        rx.accept(frame)
        caught++
      }
      expect(caught).toBeLessThanOrEqual(sender.count + 12)
      expect(sent).toBeLessThan(sender.count * 3 + 30)
      expect(await bytesOfFile(rx.file())).toEqual(file)
    }
  })

  it('a receiver that only ever sees every other frame still finishes', async () => {
    // A camera running at exactly half the sender's rate, on a file with an
    // even number of pieces: a plain cycle would show it the same half forever.
    const file = randomBytes(6000, 9)
    const packed = packFile('a.kml', '', file)
    const sender = new QrSender(packed, Math.ceil(packed.length / 20))
    expect(sender.count).toBe(20)
    const rx = new QrReceiver()
    let seq = 0
    while (!rx.complete && seq < 200) {
      rx.accept(sender.frame(seq))
      seq += 2
    }
    expect(rx.complete).toBe(true)
    expect(seq / 2).toBeLessThanOrEqual(20 + 12)
    expect(await bytesOfFile(rx.file())).toEqual(file)
  })

  it('a single-frame file needs any one frame', async () => {
    const file = strToU8('<kml/>')
    const { sender, plan } = senderFor(file)
    expect(plan.count).toBe(1)
    for (const seq of [0, 1, 7, 40_000]) {
      const rx = new QrReceiver()
      expect(rx.accept(sender.frame(seq))).toBe('complete')
      expect(await bytesOfFile(rx.file())).toEqual(file)
    }
  })

  it('drops damaged frames and other codes without losing its place', async () => {
    const file = fakeKml(8000, 5)
    const { sender } = senderFor(file)
    const rx = new QrReceiver()
    expect(rx.accept(strToU8('https://example.org/'))).toBe('not-a-frame')
    expect(rx.started).toBe(false)
    for (let seq = 0; seq < sender.count; seq++) {
      const bad = sender.frame(seq)
      bad[20 + seq] ^= 0x40
      expect(rx.accept(bad)).toBe('damaged')
      expect(rx.accept(strToU8('WIFI:S:somewhere;;'))).toBe('not-a-frame')
      const newer = sender.frame(seq)
      newer[3] = 0x39
      expect(rx.accept(newer)).toBe('newer-version')
      rx.accept(sender.frame(seq))
    }
    expect(rx.complete).toBe(true)
    expect(await bytesOfFile(rx.file())).toEqual(file)
  })

  it('ignores stray frames of another file', async () => {
    const fileA = fakeKml(8000, 11)
    const a = senderFor(fileA).sender
    const b = senderFor(fakeKml(8000, 12)).sender
    const rx = new QrReceiver()
    rx.accept(a.frame(0))
    for (let seq = 1; seq < a.count; seq++) {
      // Up to seven of the other file's frames in a row change nothing.
      for (let k = 0; k < 7; k++) expect(rx.accept(b.frame(seq + k))).toBe('other-transfer')
      rx.accept(a.frame(seq))
    }
    expect(rx.complete).toBe(true)
    expect(await bytesOfFile(rx.file())).toEqual(fileA)
  })

  it('starts over when the sender plainly has: the same file at another code size', async () => {
    const file = fakeKml(8000, 13)
    const coarse = senderFor(file, 8).sender
    const fine = senderFor(file, 16).sender
    expect(coarse.id).toBe(fine.id) // same file, different pieces
    const rx = new QrReceiver()
    rx.accept(coarse.frame(0))
    rx.accept(coarse.frame(1))
    for (let k = 0; k < 7; k++) expect(rx.accept(fine.frame(k))).toBe('other-transfer')
    expect(rx.have).toBe(2)
    expect(rx.accept(fine.frame(7))).toBe('switched')
    expect(rx.count).toBe(fine.count)
    expect(rx.have).toBe(1)
    for (let seq = 0; !rx.complete; seq++) rx.accept(fine.frame(seq))
    expect(await bytesOfFile(rx.file())).toEqual(file)

    const stubborn = new QrReceiver({ switchAfter: 0 })
    stubborn.accept(coarse.frame(0))
    for (let k = 0; k < 50; k++) expect(stubborn.accept(fine.frame(k))).toBe('other-transfer')
  })

  it('refuses a file that does not check out, once, and can receive another', async () => {
    // A sender whose package was never a real one: every frame is valid, the
    // whole is not.
    const junk = new QrSender(randomBytes(2000, 1), 300)
    const rx = new QrReceiver()
    expect(() => rx.file()).toThrow(/not complete/)
    for (let seq = 0; !rx.complete; seq++) rx.accept(junk.frame(seq))
    let caught: unknown
    try {
      rx.file()
    } catch (err) {
      caught = err
    }
    expect(caught).toBeInstanceOf(QrTransferError)
    expect((caught as QrTransferError).code).toBe('corrupt')
    // Dropped, and not collected again however long its codes keep playing.
    expect(rx.started).toBe(false)
    expect(() => rx.file()).toThrow(/not complete/)
    for (let seq = 0; seq < 40; seq++) expect(rx.accept(junk.frame(seq))).toBe('refused')
    expect(rx.started).toBe(false)
    expect(rx.have).toBe(0)

    const file = fakeKml(2000)
    const { sender } = senderFor(file)
    for (let seq = 0; !rx.complete; seq++) rx.accept(sender.frame(seq))
    expect(await bytesOfFile(rx.file())).toEqual(file)
  })

  it('a package that would inflate to 20 MB is dropped at its stated size and never collected again', () => {
    const bomb = zeroBomb(Math.ceil(20_000_000 / 258))
    const packed = new Uint8Array(4 + bomb.length)
    new DataView(packed.buffer).setUint32(0, 5000)
    packed.set(bomb, 4)
    const hostile = new QrSender(packed, 2900)
    const rx = new QrReceiver()
    for (let seq = 0; !rx.complete; seq++) rx.accept(hostile.frame(seq))
    expect(() => rx.file()).toThrow(QrTransferError)
    for (let seq = 0; seq < hostile.count + 5; seq++) expect(rx.accept(hostile.frame(seq))).toBe('refused')
    expect(rx.started).toBe(false)
  })

  it('after three files have failed, takes no more from anyone', () => {
    const rx = new QrReceiver()
    for (let n = 0; n < 3; n++) {
      const junk = new QrSender(randomBytes(1200, 10 + n), 300)
      for (let seq = 0; !rx.complete; seq++) expect(rx.accept(junk.frame(seq))).not.toBe('refused')
      expect(() => rx.file()).toThrow(QrTransferError)
    }
    const { sender } = senderFor(fakeKml(2000))
    for (let seq = 0; seq < sender.count + 5; seq++) expect(rx.accept(sender.frame(seq))).toBe('refused')
    expect(rx.started).toBe(false)
    // A new receiver (the scanner opened again) starts clean.
    const fresh = new QrReceiver()
    for (let seq = 0; !fresh.complete; seq++) fresh.accept(sender.frame(seq))
    expect(fresh.file().name).toBe('layers.kml')
  })

  it('checks the pieces against the id on every code before unpacking them', () => {
    // A real package whose codes carry another id: each code passes its own
    // check, the pieces together do not hash to what the codes claimed.
    const { sender } = senderFor(fakeKml(2000))
    const forged = (seq: number) => {
      const frame = sender.frame(seq)
      frame[4] ^= 0xff
      const end = frame.length - 4
      const check = sha256Hex(frame.subarray(0, end))
      for (let i = 0; i < 4; i++) frame[end + i] = parseInt(check.slice(i * 2, i * 2 + 2), 16)
      return frame
    }
    const rx = new QrReceiver()
    for (let seq = 0; !rx.complete; seq++) expect(rx.accept(forged(seq))).not.toBe('damaged')
    expect(() => rx.file()).toThrow(QrTransferError)
    expect(rx.accept(forged(0))).toBe('refused')
  })

  it('the largest file the sender allows goes through at the smallest code size on offer', async () => {
    const file = randomBytes(QR_SEND_MAX_BYTES - 200, 2)
    const packed = packFile('big.kmz', '', file)
    expect(packed.length).toBeLessThanOrEqual(QR_SEND_MAX_BYTES + 100)
    const plan = planTransfer(packed.length, 6)
    const sender = new QrSender(packed, plan.chunkSize)
    expect(sender.count).toBeGreaterThan(800)
    const rx = new QrReceiver()
    const next = rng(6)
    const t0 = performance.now()
    let caught = 0
    for (let seq = 0; !rx.complete; seq++) {
      if (next() < 0.3) continue
      rx.accept(sender.frame(seq))
      caught++
    }
    const perFrame = (performance.now() - t0) / caught
    expect(caught).toBeLessThanOrEqual(sender.count + 12)
    expect(await bytesOfFile(rx.file())).toEqual(file)
    // Solving must stay far inside a camera frame's time, even here.
    expect(perFrame).toBeLessThan(20)
  })
})
