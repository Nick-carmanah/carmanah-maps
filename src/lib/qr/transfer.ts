/**
 * "Send by QR": a small file from one phone's screen to another phone's
 * camera, as a stream of QR codes. No network of any kind, so it works
 * iPhone to Android out of cell service. docs/offline-sharing.md has the
 * plain-language version; this is the wire format.
 *
 * 1. Pack. The file is wrapped with its name, type and SHA-256, and deflated:
 *
 *      packed   = u32 envelope length ‖ raw-deflate(envelope)
 *      envelope = 0x01 ‖ u8 n ‖ name (n bytes UTF-8) ‖ u8 m ‖ type (m bytes)
 *                 ‖ SHA-256 of the file (32 bytes) ‖ the file
 *
 * 2. Split. `packed` is cut into `count` equal pieces (the last one padded
 *    with zeros). Every QR code carries one frame, all the same length:
 *
 *      0   "CMQ1"         tag + protocol version: what tells a frame from a
 *                         web link or any other QR code
 *      4   u32 id         first four bytes of SHA-256(packed)
 *      8   u32 total      length of `packed`
 *      12  u16 count      number of pieces
 *      14  u16 seq        which frame this is
 *      16  payload        one piece's worth of bytes
 *      end u32 check      first four bytes of SHA-256 of all the above
 *
 *    (big-endian). Frames `seq` < count carry piece `seq` as it is. Every
 *    later frame carries several pieces XORed together: about half of them,
 *    picked by a small random-number generator seeded from `id` and `seq`
 *    (mixWords below), so the receiver knows which without being told.
 *
 * 3. Receive. Each frame is one equation over the pieces. The receiver keeps
 *    the equations solved as far as they go (Gaussian elimination on bits),
 *    so it is done as soon as it has seen any `count` independent frames, in
 *    any order: about count + 2 once the plain ones have gone by. A missed
 *    frame is made up by whichever frame comes next; nobody waits for the
 *    cycle to come round again. Then the pieces are joined, inflated, and the
 *    file's SHA-256 is checked before anything is handed on.
 *
 * Whatever is on the other screen is untrusted. Sizes are capped before
 * anything is allocated, inflating stops the moment more comes out than the
 * envelope said (inflateWithin), and a file that fails its check is not
 * tried again (QrReceiver.file).
 */
import { Inflate, deflateSync, strFromU8, strToU8 } from 'fflate'
import { sha256Hex } from '../sha256'
import { qrByteCapacity, type QrEcLevel } from './encode'

/** First bytes of every frame; the fourth byte is the protocol version. */
const TAG = [0x43, 0x4d, 0x51] // "CMQ"
const PROTOCOL = 0x31 // "1"
const HEADER_BYTES = 16
const CHECK_BYTES = 4
/** Bytes of each frame that aren't the file. */
export const QR_FRAME_OVERHEAD = HEADER_BYTES + CHECK_BYTES

/** The most `packed` bytes the sender will put through QR codes. */
export const QR_SEND_MAX_BYTES = 100_000
/** The receiver takes more than the sender offers, in case a later version raises it. */
const RECEIVE_MAX_BYTES = 400_000
const MAX_PIECES = 4096
/** The largest file (before packing) either side handles. */
export const QR_MAX_FILE_BYTES = 8 * 1024 * 1024
/** Deflate cannot shrink anything by more than about 1032 to 1; a stated size beyond that is a lie. */
const MAX_DEFLATE_RATIO = 1100
/**
 * Compressed bytes inflated per step. One step can turn into about a
 * megabyte at deflate's best, which is the most that is ever produced past
 * the limit before inflateWithin stops.
 */
const INFLATE_STEP_BYTES = 1024
/** Files that may fail their check before a receiver stops taking any more. */
const MAX_FAILED_FILES = 3

/**
 * jsQR 1.4.0, which reads the codes, has version 23's fourth alignment
 * pattern at 74 instead of 78 and can't read a full version-23 code
 * (test/qr-encode.test.ts), so frames are never drawn at that version.
 */
const UNREADABLE_VERSION = 23

export type QrTransferErrorCode = 'too-big' | 'corrupt'

export class QrTransferError extends Error {
  code: QrTransferErrorCode
  constructor(code: QrTransferErrorCode, message: string) {
    super(message)
    this.name = 'QrTransferError'
    this.code = code
  }
}

// ---------- bytes ----------

function sha256Bytes(data: Uint8Array): Uint8Array {
  const hex = sha256Hex(data)
  const out = new Uint8Array(32)
  for (let i = 0; i < 32; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16)
  return out
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false
  return true
}

const u32 = (b: ArrayLike<number>, at: number) =>
  ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0

function putU32(b: Uint8Array, at: number, v: number) {
  b[at] = v >>> 24
  b[at + 1] = v >>> 16
  b[at + 2] = v >>> 8
  b[at + 3] = v
}

// ---------- pack / unpack ----------

/** A file name the other phone can keep: no path, no control characters. */
function safeName(name: string): string {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim().slice(0, 120) || 'Received file'
}

/** UTF-8 bytes of `text`, cut on a character boundary to fit one length byte. */
function shortUtf8(text: string): Uint8Array {
  let s = text
  let bytes = strToU8(s)
  while (bytes.length > 255) {
    s = s.slice(0, -1)
    bytes = strToU8(s)
  }
  return bytes
}

/** Step 1 above: name, type, checksum and file, deflated. */
export function packFile(name: string, mime: string, bytes: Uint8Array): Uint8Array {
  if (bytes.length > QR_MAX_FILE_BYTES) {
    throw new QrTransferError('too-big', `File too big to send by QR (${bytes.length} bytes)`)
  }
  const nameBytes = shortUtf8(safeName(name))
  const mimeBytes = shortUtf8(mime)
  const envelope = new Uint8Array(3 + nameBytes.length + mimeBytes.length + 32 + bytes.length)
  let at = 0
  envelope[at++] = 1
  envelope[at++] = nameBytes.length
  envelope.set(nameBytes, at)
  at += nameBytes.length
  envelope[at++] = mimeBytes.length
  envelope.set(mimeBytes, at)
  at += mimeBytes.length
  envelope.set(sha256Bytes(bytes), at)
  at += 32
  envelope.set(bytes, at)
  const deflated = deflateSync(envelope, { level: 9 })
  const packed = new Uint8Array(4 + deflated.length)
  putU32(packed, 0, envelope.length)
  packed.set(deflated, 4)
  return packed
}

export interface UnpackedFile {
  name: string
  mime: string
  bytes: Uint8Array
}

/**
 * Inflate a raw deflate stream that should come to at most `limit` bytes.
 * Null as soon as more than that has come out: the rest of the stream is
 * not read, so a few kilobytes that would inflate to hundreds of megabytes
 * cost neither the memory nor the time. Throws on a stream that is not
 * deflate or stops short.
 */
export function inflateWithin(data: Uint8Array, limit: number): Uint8Array | null {
  const out = new Uint8Array(limit)
  let at = 0
  let over = false
  const inflate = new Inflate((chunk) => {
    if (over) return
    if (at + chunk.length > limit) {
      over = true
      return
    }
    out.set(chunk, at)
    at += chunk.length
  })
  // In small steps, so that an oversized stream is caught after one of them.
  for (let i = 0; i < data.length && !over; i += INFLATE_STEP_BYTES) {
    const end = Math.min(data.length, i + INFLATE_STEP_BYTES)
    inflate.push(data.subarray(i, end), end === data.length)
  }
  return over ? null : out.subarray(0, at)
}

/** The reverse of packFile. Throws QrTransferError('corrupt') unless the
 * file's SHA-256 matches the one sent with it. */
export function unpackFile(packed: Uint8Array): UnpackedFile {
  const corrupt = () => new QrTransferError('corrupt', 'The file did not arrive intact')
  if (packed.length < 5) throw corrupt()
  const length = u32(packed, 0)
  if (length < 3 + 32 || length > QR_MAX_FILE_BYTES + 600) throw corrupt()
  if (length > (packed.length - 4) * MAX_DEFLATE_RATIO) throw corrupt()
  let envelope: Uint8Array | null
  try {
    envelope = inflateWithin(packed.subarray(4), length)
  } catch {
    throw corrupt()
  }
  if (!envelope || envelope.length !== length || envelope[0] !== 1) throw corrupt()
  let at = 1
  const nameLen = envelope[at++]
  const nameBytes = envelope.subarray(at, at + nameLen)
  at += nameLen
  const mimeLen = envelope[at++]
  const mimeBytes = envelope.subarray(at, at + mimeLen)
  at += mimeLen
  if (at + 32 > envelope.length) throw corrupt()
  const digest = envelope.subarray(at, at + 32)
  const bytes = envelope.slice(at + 32)
  if (!sameBytes(sha256Bytes(bytes), digest)) throw corrupt()
  return { name: safeName(strFromU8(nameBytes)), mime: strFromU8(mimeBytes), bytes }
}

// ---------- which pieces a frame carries ----------

/**
 * The pieces in frame `seq`, as a bit set (bit i of word i >> 5 = piece i).
 * seq < count: just that piece. Otherwise each piece is in or out by one bit
 * of mulberry32 seeded with id ^ (seq × 0x9E3779B1), 32 pieces per output;
 * if that leaves none, piece seq mod count.
 */
function mixWords(id: number, count: number, seq: number): Uint32Array {
  const words = new Uint32Array((count + 31) >>> 5)
  if (seq < count) {
    words[seq >>> 5] = 1 << (seq & 31)
    return words
  }
  let a = (id ^ Math.imul(seq, 0x9e3779b1)) >>> 0
  let any = 0
  for (let w = 0; w < words.length; w++) {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    let bits = (t ^ (t >>> 14)) >>> 0
    if (w === words.length - 1 && count & 31) bits &= (1 << (count & 31)) - 1
    words[w] = bits
    any |= bits
  }
  if (!any) words[(seq % count) >>> 5] = 1 << (seq % count & 31)
  return words
}

const hasBit = (words: Uint32Array, i: number) => (words[i >>> 5] >>> (i & 31)) & 1

// ---------- frames ----------

export interface QrTransferPlan {
  /** Pieces the file is cut into. */
  count: number
  /** Bytes of the file in each frame. */
  chunkSize: number
  /** Bytes in each QR code (chunkSize + QR_FRAME_OVERHEAD). */
  frameBytes: number
  /** QR version every frame is drawn at. */
  version: number
  level: QrEcLevel
}

/**
 * Cut `total` packed bytes into frames no bigger than a version-`maxVersion`
 * code holds. The pieces are evened out, so a small file gets a smaller,
 * easier code rather than one full frame and one nearly empty.
 */
export function planTransfer(total: number, maxVersion: number, level: QrEcLevel = 'L'): QrTransferPlan {
  if (!Number.isInteger(total) || total < 1) throw new RangeError('Nothing to send')
  if (maxVersion === UNREADABLE_VERSION) maxVersion--
  const room = qrByteCapacity(maxVersion, level) - QR_FRAME_OVERHEAD
  if (room < 1) throw new RangeError(`A version ${maxVersion}-${level} code is too small for a frame`)
  const count = Math.ceil(total / room)
  if (count > MAX_PIECES) throw new QrTransferError('too-big', `Too big to send by QR (${count} frames)`)
  const chunkSize = Math.ceil(total / count)
  const frameBytes = chunkSize + QR_FRAME_OVERHEAD
  let version = 1
  while (version === UNREADABLE_VERSION || qrByteCapacity(version, level) < frameBytes) version++
  return { count, chunkSize, frameBytes, version, level }
}

/** Makes the frames for one packed file. */
export class QrSender {
  readonly id: number
  readonly total: number
  readonly count: number
  readonly chunkSize: number
  private chunks: Uint8Array[] = []

  constructor(packed: Uint8Array, chunkSize: number) {
    if (!packed.length) throw new RangeError('Nothing to send')
    this.total = packed.length
    this.chunkSize = chunkSize
    this.count = Math.ceil(packed.length / chunkSize)
    if (this.count > MAX_PIECES) throw new QrTransferError('too-big', `Too big to send by QR (${this.count} frames)`)
    this.id = u32(sha256Bytes(packed), 0)
    for (let i = 0; i < this.count; i++) {
      const chunk = new Uint8Array(chunkSize)
      chunk.set(packed.subarray(i * chunkSize, (i + 1) * chunkSize))
      this.chunks.push(chunk)
    }
  }

  /** Frame number `seq` (0, 1, 2 …; it wraps at 65536). */
  frame(seq: number): Uint8Array {
    seq = ((seq % 65536) + 65536) % 65536
    const frame = new Uint8Array(HEADER_BYTES + this.chunkSize + CHECK_BYTES)
    frame.set(TAG)
    frame[3] = PROTOCOL
    putU32(frame, 4, this.id)
    putU32(frame, 8, this.total)
    frame[12] = this.count >>> 8
    frame[13] = this.count
    frame[14] = seq >>> 8
    frame[15] = seq
    const payload = frame.subarray(HEADER_BYTES, HEADER_BYTES + this.chunkSize)
    if (seq < this.count) {
      payload.set(this.chunks[seq])
    } else {
      const words = mixWords(this.id, this.count, seq)
      for (let i = 0; i < this.count; i++) {
        if (!hasBit(words, i)) continue
        const chunk = this.chunks[i]
        for (let b = 0; b < payload.length; b++) payload[b] ^= chunk[b]
      }
    }
    const end = HEADER_BYTES + this.chunkSize
    frame.set(sha256Bytes(frame.subarray(0, end)).subarray(0, CHECK_BYTES), end)
    return frame
  }
}

/** Does this QR code's content start like one of our frames (any protocol version)? */
export function isQrTransferFrame(bytes: ArrayLike<number>): boolean {
  return bytes.length > TAG.length && bytes[0] === TAG[0] && bytes[1] === TAG[1] && bytes[2] === TAG[2]
}

export interface QrFrame {
  id: number
  total: number
  count: number
  seq: number
  payload: Uint8Array
}

/** Why a scanned code wasn't taken as a frame. */
export type QrFrameProblem =
  /** Some other QR code (a web link, say). */
  | 'not-a-frame'
  /** One of ours, from a later protocol than this app knows. */
  | 'newer-version'
  /** Misread: the check bytes don't match, or the header makes no sense. */
  | 'damaged'

export function parseQrFrame(bytes: ArrayLike<number>): QrFrame | QrFrameProblem {
  if (!isQrTransferFrame(bytes)) return 'not-a-frame'
  if (bytes[3] !== PROTOCOL) return 'newer-version'
  if (bytes.length < QR_FRAME_OVERHEAD + 1) return 'damaged'
  const frame = Uint8Array.from(bytes)
  const end = frame.length - CHECK_BYTES
  if (!sameBytes(sha256Bytes(frame.subarray(0, end)).subarray(0, CHECK_BYTES), frame.subarray(end))) return 'damaged'
  const total = u32(frame, 8)
  const count = (frame[12] << 8) | frame[13]
  const payload = frame.subarray(HEADER_BYTES, end)
  if (!total || total > RECEIVE_MAX_BYTES || !count || count > MAX_PIECES) return 'damaged'
  if (count !== Math.ceil(total / payload.length)) return 'damaged'
  return { id: u32(frame, 4), total, count, seq: (frame[14] << 8) | frame[15], payload }
}

// ---------- receiving ----------

export type QrFrameStatus =
  /** A frame that told the receiver something new. */
  | 'added'
  /** A frame seen before, or one that adds nothing to what is already known. */
  | 'duplicate'
  /** That was the last one needed: call file(). */
  | 'complete'
  /** A frame of some other file: ignored. */
  | 'other-transfer'
  /** Enough frames of another file in a row that the receiver started over on it. */
  | 'switched'
  /** A frame of a file that already failed its check here, or after too many files have: ignored. */
  | 'refused'
  | QrFrameProblem

interface Row {
  words: Uint32Array
  data: Uint8Array
}

interface Session {
  key: string
  id: number
  total: number
  count: number
  chunkSize: number
  /** Row whose lowest piece is i, with that piece cleared from every other row. */
  pivots: (Row | undefined)[]
  have: number
  seen: Set<number>
}

const sessionKey = (f: QrFrame) => `${f.id}/${f.total}/${f.count}/${f.payload.length}`

export interface QrReceiverOptions {
  /**
   * After this many frames in a row from one other file (and none from the
   * file being received), drop what there is and receive that one: the
   * sender started again, or changed the size of its codes. Default 8.
   * Zero: never switch.
   */
  switchAfter?: number
}

/** Collects frames, in any order, until the file can be rebuilt. */
export class QrReceiver {
  private session: Session | null = null
  private switchAfter: number
  private otherKey = ''
  private otherRun = 0
  /** Files that failed their check: not collected a second time (see file()). */
  private failed = new Set<string>()

  constructor(opts: QrReceiverOptions = {}) {
    this.switchAfter = opts.switchAfter ?? 8
  }

  /** Forget everything received so far. Files that failed their check stay refused. */
  reset() {
    this.session = null
    this.otherKey = ''
    this.otherRun = 0
  }

  /** True once a first frame has been taken. */
  get started(): boolean {
    return !!this.session
  }

  /** Pieces in the file being received (0 before the first frame). */
  get count(): number {
    return this.session?.count ?? 0
  }

  /** How many of them are settled so far, counting frames that still need others to untangle. */
  get have(): number {
    return this.session?.have ?? 0
  }

  get complete(): boolean {
    return !!this.session && this.session.have === this.session.count
  }

  /** Size of the packed file being received, in bytes. */
  get totalBytes(): number {
    return this.session?.total ?? 0
  }

  /** The pieces not known outright yet, lowest first. */
  missing(): number[] {
    const s = this.session
    if (!s) return []
    const out: number[] = []
    for (let i = 0; i < s.count; i++) {
      const row = s.pivots[i]
      if (!row || !isSingle(row.words)) out.push(i)
    }
    return out
  }

  /** Take the bytes of one scanned QR code. */
  accept(bytes: ArrayLike<number>): QrFrameStatus {
    const frame = parseQrFrame(bytes)
    if (typeof frame === 'string') return frame
    const key = sessionKey(frame)
    if (this.failed.has(key) || this.failed.size >= MAX_FAILED_FILES) return 'refused'
    let switched = false
    if (this.session && this.session.key !== key) {
      this.otherRun = key === this.otherKey ? this.otherRun + 1 : 1
      this.otherKey = key
      if (!this.switchAfter || this.otherRun < this.switchAfter) return 'other-transfer'
      this.reset()
      switched = true
    }
    this.otherRun = 0
    if (!this.session) {
      this.session = {
        key,
        id: frame.id,
        total: frame.total,
        count: frame.count,
        chunkSize: frame.payload.length,
        pivots: new Array(frame.count),
        have: 0,
        seen: new Set(),
      }
    }
    const s = this.session
    if (s.have === s.count) return 'complete'
    if (s.seen.has(frame.seq)) return 'duplicate'
    s.seen.add(frame.seq)
    const added = this.insert(s, { words: mixWords(s.id, s.count, frame.seq), data: frame.payload.slice() })
    if (!added) return 'duplicate'
    if (s.have === s.count) return 'complete'
    return switched ? 'switched' : 'added'
  }

  /** One more equation into the solved set. False if it says nothing new. */
  private insert(s: Session, row: Row): boolean {
    // Clear every piece that already has a row of its own. Those rows hold no
    // other such piece, so one pass is enough.
    for (let i = 0; i < s.count; i++) {
      const pivot = s.pivots[i]
      if (pivot && hasBit(row.words, i)) xorRow(row, pivot)
    }
    const lead = lowestBit(row.words)
    if (lead < 0) return false
    for (const other of s.pivots) {
      if (other && hasBit(other.words, lead)) xorRow(other, row)
    }
    s.pivots[lead] = row
    s.have++
    return true
  }

  /**
   * The file, once accept() has said 'complete'. Throws
   * QrTransferError('corrupt') if it doesn't check out.
   *
   * A file that fails is dropped and its frames are 'refused' from then on.
   * Every frame is checked on its own, so a failure here means the sender
   * put together something that was never a real file, and the same loop of
   * codes would only build it, inflate it and fail again each time round.
   * After a few different ones the receiver refuses everything: whoever is
   * on the other screen is not sending files.
   */
  file(): File {
    const s = this.session
    if (!s || s.have !== s.count) throw new Error('The transfer is not complete')
    try {
      const joined = new Uint8Array(s.count * s.chunkSize)
      for (let i = 0; i < s.count; i++) joined.set(s.pivots[i]!.data, i * s.chunkSize)
      const packed = joined.subarray(0, s.total)
      // The cheap check first: the id every frame carried is the start of this hash.
      if (u32(sha256Bytes(packed), 0) !== s.id) throw new QrTransferError('corrupt', 'The file did not arrive intact')
      const { name, mime, bytes } = unpackFile(packed)
      return new File([bytes as Uint8Array<ArrayBuffer>], name, { type: mime })
    } catch (err) {
      this.failed.add(s.key)
      this.reset()
      throw err
    }
  }
}

function xorRow(into: Row, from: Row) {
  for (let i = 0; i < into.words.length; i++) into.words[i] ^= from.words[i]
  for (let i = 0; i < into.data.length; i++) into.data[i] ^= from.data[i]
}

function lowestBit(words: Uint32Array): number {
  for (let w = 0; w < words.length; w++) {
    if (words[w]) return w * 32 + (31 - Math.clz32(words[w] & -words[w]))
  }
  return -1
}

function isSingle(words: Uint32Array): boolean {
  let bits = 0
  for (const w of words) {
    if (!w) continue
    if (w & (w - 1)) return false
    bits++
  }
  return bits === 1
}
