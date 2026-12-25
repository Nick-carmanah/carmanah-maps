/**
 * QR code encoder (ISO/IEC 18004 model 2), written here because the app
 * takes no new packages. Only what "send by QR" needs:
 *
 * - byte mode (any bytes; the reader gets the same bytes back),
 * - error correction L (~7 %) or M (~15 %),
 * - versions 1–40 (21 to 177 modules a side),
 * - all eight masks, chosen by the standard penalty score.
 *
 * test/qr-encode.test.ts draws every version at both levels and reads it
 * back with jsQR (the decoder the scanner uses), so a wrong table entry or
 * a misplaced module fails the tests.
 */

export type QrEcLevel = 'L' | 'M'

export interface QrCode {
  version: number
  level: QrEcLevel
  mask: number
  /** Modules per side: 17 + 4 × version. */
  size: number
  /** size × size, row by row. 1 = dark. */
  modules: Uint8Array
}

export interface QrEncodeOptions {
  /** Default L. */
  level?: QrEcLevel
  /** Use exactly this version (throws if the data doesn't fit). Default: the smallest that fits. */
  version?: number
  /** Use this mask (0–7) instead of the best-scoring one. */
  mask?: number
}

export const QR_MAX_VERSION = 40

// Error-correction codewords per block and number of blocks, by version
// (index 0 unused). ISO/IEC 18004 table 9, levels L and M.
const ECC_PER_BLOCK: Record<QrEcLevel, number[]> = {
  L: [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  M: [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
}
const NUM_BLOCKS: Record<QrEcLevel, number[]> = {
  L: [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  M: [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
}
/** The two level bits in the format information. */
const FORMAT_LEVEL: Record<QrEcLevel, number> = { L: 1, M: 0 }

function checkVersion(version: number) {
  if (!Number.isInteger(version) || version < 1 || version > QR_MAX_VERSION) {
    throw new RangeError(`QR version must be 1–${QR_MAX_VERSION} (got ${version})`)
  }
}

/** Modules left for codewords once the fixed patterns are placed. */
function rawDataModules(version: number): number {
  let n = (16 * version + 128) * version + 64
  if (version >= 2) {
    const align = Math.floor(version / 7) + 2
    n -= (25 * align - 10) * align - 55
    if (version >= 7) n -= 36
  }
  return n
}

function dataCodewords(version: number, level: QrEcLevel): number {
  return Math.floor(rawDataModules(version) / 8) - ECC_PER_BLOCK[level][version] * NUM_BLOCKS[level][version]
}

/** How many bytes one code of this version and level holds in byte mode. */
export function qrByteCapacity(version: number, level: QrEcLevel = 'L'): number {
  checkVersion(version)
  // 4 mode bits + an 8- or 16-bit length.
  return dataCodewords(version, level) - (version < 10 ? 2 : 3)
}

/** The smallest version that holds this many bytes, or null if none does. */
export function qrVersionFor(byteLength: number, level: QrEcLevel = 'L'): number | null {
  for (let v = 1; v <= QR_MAX_VERSION; v++) if (qrByteCapacity(v, level) >= byteLength) return v
  return null
}

// ---------- Reed–Solomon over GF(256), polynomial x^8+x^4+x^3+x^2+1 ----------

const EXP = new Uint8Array(510)
const LOG = new Uint8Array(256)
{
  let x = 1
  for (let i = 0; i < 255; i++) {
    EXP[i] = EXP[i + 255] = x
    LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
}
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0)

const divisors = new Map<number, Uint8Array>()
/** Generator polynomial of this degree, highest power first, leading 1 left out. */
function rsDivisor(degree: number): Uint8Array {
  let d = divisors.get(degree)
  if (d) return d
  d = new Uint8Array(degree)
  d[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      d[j] = mul(d[j], root)
      if (j + 1 < degree) d[j] ^= d[j + 1]
    }
    root = mul(root, 2)
  }
  divisors.set(degree, d)
  return d
}

function rsRemainder(data: Uint8Array, divisor: Uint8Array): Uint8Array {
  const n = divisor.length
  const rem = new Uint8Array(n)
  for (const b of data) {
    const factor = b ^ rem[0]
    rem.copyWithin(0, 1)
    rem[n - 1] = 0
    if (factor) for (let i = 0; i < n; i++) rem[i] ^= mul(divisor[i], factor)
  }
  return rem
}

/** Split the data codewords into blocks, add error correction, interleave. */
function addErrorCorrection(data: Uint8Array, version: number, level: QrEcLevel): Uint8Array {
  const total = Math.floor(rawDataModules(version) / 8)
  const blocks = NUM_BLOCKS[level][version]
  const eccLen = ECC_PER_BLOCK[level][version]
  const shortBlocks = blocks - (total % blocks)
  const shortData = Math.floor(total / blocks) - eccLen
  const divisor = rsDivisor(eccLen)

  const dataBlocks: Uint8Array[] = []
  const eccBlocks: Uint8Array[] = []
  for (let b = 0, at = 0; b < blocks; b++) {
    const len = shortData + (b < shortBlocks ? 0 : 1)
    const block = data.subarray(at, at + len)
    at += len
    dataBlocks.push(block)
    eccBlocks.push(rsRemainder(block, divisor))
  }

  const out = new Uint8Array(total)
  let o = 0
  for (let i = 0; i <= shortData; i++) {
    for (const block of dataBlocks) if (i < block.length) out[o++] = block[i]
  }
  for (let i = 0; i < eccLen; i++) {
    for (const block of eccBlocks) out[o++] = block[i]
  }
  return out
}

// ---------- Fixed patterns ----------

function alignmentPositions(version: number): number[] {
  if (version === 1) return []
  const size = 17 + 4 * version
  const count = Math.floor(version / 7) + 2
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (count * 2 - 2)) * 2
  const out = [6]
  for (let pos = size - 7; out.length < count; pos -= step) out.splice(1, 0, pos)
  return out
}

interface Template {
  size: number
  /** Fixed patterns drawn; data and format areas light. */
  modules: Uint8Array
  /** 1 where a module belongs to a fixed pattern or to format/version information. */
  reserved: Uint8Array
}

const templates = new Map<number, Template>()

function template(version: number): Template {
  const cached = templates.get(version)
  if (cached) return cached
  const size = 17 + 4 * version
  const modules = new Uint8Array(size * size)
  const reserved = new Uint8Array(size * size)
  const set = (x: number, y: number, dark: boolean | number) => {
    modules[y * size + x] = dark ? 1 : 0
    reserved[y * size + x] = 1
  }

  // Timing patterns.
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0)
    set(i, 6, i % 2 === 0)
  }
  // Finder patterns with their separators.
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const x = cx + dx
        const y = cy + dy
        if (x < 0 || x >= size || y < 0 || y >= size) continue
        const d = Math.max(Math.abs(dx), Math.abs(dy))
        set(x, y, d !== 2 && d !== 4)
      }
    }
  }
  // Alignment patterns, except where the finders are.
  const align = alignmentPositions(version)
  const last = align.length - 1
  for (let i = 0; i <= last; i++) {
    for (let j = 0; j <= last; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(align[i] + dx, align[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }
  // Format information: reserve both copies (drawn per mask) and the dark module.
  for (let i = 0; i <= 8; i++) {
    if (i !== 6) {
      set(8, i, 0)
      set(i, 8, 0)
    }
  }
  for (let i = 0; i < 8; i++) {
    set(size - 1 - i, 8, 0)
    set(8, size - 1 - i, 0)
  }
  set(8, size - 8, 1)
  // Version information (two copies), from version 7.
  if (version >= 7) {
    let rem = version
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    const bits = (version << 12) | rem
    for (let i = 0; i < 18; i++) {
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      const bit = (bits >>> i) & 1
      set(a, b, bit)
      set(b, a, bit)
    }
  }

  const t = { size, modules, reserved }
  templates.set(version, t)
  return t
}

function drawFormat(modules: Uint8Array, size: number, level: QrEcLevel, mask: number) {
  const data = (FORMAT_LEVEL[level] << 3) | mask
  let rem = data
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
  const bits = ((data << 10) | rem) ^ 0x5412
  const set = (x: number, y: number, i: number) => {
    modules[y * size + x] = (bits >>> i) & 1
  }
  for (let i = 0; i <= 5; i++) set(8, i, i)
  set(8, 7, 6)
  set(8, 8, 7)
  set(7, 8, 8)
  for (let i = 9; i < 15; i++) set(14 - i, 8, i)
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, i)
  for (let i = 8; i < 15; i++) set(8, size - 15 + i, i)
}

/** Lay the codewords in the two-module-wide zigzag, bottom right upwards. */
function placeCodewords(modules: Uint8Array, reserved: Uint8Array, size: number, codewords: Uint8Array) {
  const bits = codewords.length * 8
  let i = 0
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        const at = y * size + x
        if (reserved[at] || i >= bits) continue
        modules[at] = (codewords[i >>> 3] >>> (7 - (i & 7))) & 1
        i++
      }
    }
  }
}

function maskBit(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0
    case 1:
      return y % 2 === 0
    case 2:
      return x % 3 === 0
    case 3:
      return (x + y) % 3 === 0
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
  }
}

function applyMask(modules: Uint8Array, reserved: Uint8Array, size: number, mask: number) {
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = y * size + x
      if (!reserved[at] && maskBit(mask, x, y)) modules[at] ^= 1
    }
  }
}

/** The standard's four penalty rules; the mask with the lowest total is used. */
function penalty(m: Uint8Array, size: number): number {
  let score = 0
  let dark = 0
  for (let a = 0; a < size; a++) {
    // Row a and column a together: runs of five or more, and finder look-alikes.
    for (let dir = 0; dir < 2; dir++) {
      let run = 0
      let colour = -1
      let window = 0
      for (let b = 0; b < size; b++) {
        const v = dir === 0 ? m[a * size + b] : m[b * size + a]
        if (v === colour) {
          run++
          if (run === 5) score += 3
          else if (run > 5) score++
        } else {
          colour = v
          run = 1
        }
        // 1:1:3:1:1 dark-light-dark-light-dark with four light modules on one side.
        window = ((window << 1) | v) & 0x7ff
        if (b >= 10 && (window === 0x5d0 || window === 0x05d)) score += 40
        if (dir === 0) dark += v
      }
    }
  }
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const at = y * size + x
      const v = m[at]
      if (v === m[at + 1] && v === m[at + size] && v === m[at + size + 1]) score += 3
    }
  }
  const total = size * size
  score += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10
  return score
}

// ---------- Encoding ----------

/** Mode, length, data, terminator and padding as data codewords. */
function dataBytes(data: Uint8Array, version: number, level: QrEcLevel): Uint8Array {
  const out = new Uint8Array(dataCodewords(version, level))
  let bit = 0
  const put = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i--, bit++) {
      if ((value >>> i) & 1) out[bit >>> 3] |= 0x80 >>> (bit & 7)
    }
  }
  put(0b0100, 4)
  put(data.length, version < 10 ? 8 : 16)
  for (const b of data) put(b, 8)
  // Terminator (up to four zero bits) and zero bits to the byte edge are
  // already there; then the two pad bytes in turn.
  bit = Math.min(out.length * 8, bit + 4)
  for (let at = Math.ceil(bit / 8), pad = 0xec; at < out.length; at++, pad ^= 0xec ^ 0x11) out[at] = pad
  return out
}

export function encodeQr(data: Uint8Array, opts: QrEncodeOptions = {}): QrCode {
  const level = opts.level ?? 'L'
  let version: number
  if (opts.version !== undefined) {
    version = opts.version
    if (data.length > qrByteCapacity(version, level)) {
      throw new RangeError(
        `${data.length} bytes don't fit a version ${version}-${level} QR code (${qrByteCapacity(version, level)} at most)`,
      )
    }
  } else {
    const fit = qrVersionFor(data.length, level)
    if (fit === null) {
      throw new RangeError(
        `${data.length} bytes don't fit one QR code (${qrByteCapacity(QR_MAX_VERSION, level)} at most at level ${level})`,
      )
    }
    version = fit
  }
  if (opts.mask !== undefined && (!Number.isInteger(opts.mask) || opts.mask < 0 || opts.mask > 7)) {
    throw new RangeError(`QR mask must be 0–7 (got ${opts.mask})`)
  }

  const t = template(version)
  const { size, reserved } = t
  const base = t.modules.slice()
  placeCodewords(base, reserved, size, addErrorCorrection(dataBytes(data, version, level), version, level))

  const finish = (mask: number) => {
    const m = base.slice()
    applyMask(m, reserved, size, mask)
    drawFormat(m, size, level, mask)
    return m
  }
  if (opts.mask !== undefined) return { version, level, mask: opts.mask, size, modules: finish(opts.mask) }

  let best: QrCode | null = null
  let bestScore = Infinity
  for (let mask = 0; mask < 8; mask++) {
    const modules = finish(mask)
    const score = penalty(modules, size)
    if (score < bestScore) {
      bestScore = score
      best = { version, level, mask, size, modules }
    }
  }
  return best!
}

// ---------- Drawing ----------

export interface QrPixels {
  data: Uint8ClampedArray<ArrayBuffer>
  width: number
  height: number
}

/**
 * The code as RGBA pixels, black on white: `scale` pixels per module with a
 * white border `quiet` modules wide (the standard asks for four). The sender
 * draws these to its canvas; the tests hand them to the decoder.
 */
export function qrToPixels(code: QrCode, scale = 1, quiet = 4): QrPixels {
  const side = (code.size + 2 * quiet) * scale
  const data = new Uint8ClampedArray(side * side * 4).fill(255)
  for (let y = 0; y < code.size; y++) {
    for (let x = 0; x < code.size; x++) {
      if (!code.modules[y * code.size + x]) continue
      for (let dy = 0; dy < scale; dy++) {
        const row = ((y + quiet) * scale + dy) * side + (x + quiet) * scale
        for (let dx = 0; dx < scale; dx++) {
          const at = (row + dx) * 4
          data[at] = data[at + 1] = data[at + 2] = 0
        }
      }
    }
  }
  return { data, width: side, height: side }
}
