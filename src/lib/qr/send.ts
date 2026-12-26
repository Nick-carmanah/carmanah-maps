/**
 * The choices on the "Send by QR" screen (src/components/QrSendSheet.tsx)
 * and what it tells the sender: how long, and why a file is too big.
 * Measured numbers behind the defaults: docs/offline-sharing.md.
 */
import { isDrawableSymbol } from '../symbol-set'
import { QR_SEND_MAX_BYTES } from './transfer'

/** How much goes in each code: the largest QR version a frame may use. */
export const QR_SEND_SIZES = [
  { id: 'big', label: 'Big', version: 8 },
  { id: 'normal', label: 'Normal', version: 12 },
  { id: 'small', label: 'Small', version: 16 },
  { id: 'tiny', label: 'Tiny', version: 20 },
] as const

/** Codes shown per second. */
export const QR_SEND_SPEEDS = [
  { id: 'slow', label: 'Slow', fps: 4 },
  { id: 'normal', label: 'Normal', fps: 8 },
  { id: 'fast', label: 'Fast', fps: 12 },
] as const

export type QrSendSizeId = (typeof QR_SEND_SIZES)[number]['id']
export type QrSendSpeedId = (typeof QR_SEND_SPEEDS)[number]['id']

export interface QrSendSettings {
  size: QrSendSizeId
  speed: QrSendSpeedId
  /** Error correction M instead of L: a fifth fewer bytes in a code, twice the damage it survives. */
  tough: boolean
}

/**
 * A middle-sized code (65 modules a side, about 350 bytes of the file) at
 * eight a second: within reach of an older phone's camera.
 */
export const QR_SEND_DEFAULTS: QrSendSettings = { size: 'normal', speed: 'normal', tough: false }

/** Settings as saved (a JSON string, possibly from an older version), made safe to use. */
export function parseQrSendSettings(saved: string | null): QrSendSettings {
  try {
    const s = JSON.parse(saved ?? '{}') as Partial<QrSendSettings> | null
    return {
      size: QR_SEND_SIZES.find((x) => x.id === s?.size)?.id ?? QR_SEND_DEFAULTS.size,
      speed: QR_SEND_SPEEDS.find((x) => x.id === s?.speed)?.id ?? QR_SEND_DEFAULTS.speed,
      tough: s?.tough === true,
    }
  } catch {
    return QR_SEND_DEFAULTS
  }
}

/**
 * The other phone misses some codes, and each miss costs one more: the
 * estimate allows half again on top of a clean run.
 */
const MISS_ALLOWANCE = 1.5

/** Seconds to send `count` pieces at `fps` codes a second, allowing for missed codes. */
export function qrSendSeconds(count: number, fps: number): number {
  const frames = count === 1 ? 1 : count + 2
  return Math.max(1, Math.ceil((frames / fps) * MISS_ALLOWANCE))
}

/**
 * The file format to send a set of layers in. KML is the smaller one and
 * carries the app's own symbols by name. An icon that came in with an
 * imported file (an `icon-…` symbol) exists only as a picture on this phone,
 * so layers using one go as KMZ, which carries the picture. Photos are never
 * sent by QR either way.
 */
export function qrSendFormat(symbols: Iterable<string | null | undefined>): 'kml' | 'kmz' {
  for (const symbol of symbols) if (symbol?.startsWith('icon-')) return 'kmz'
  return 'kml'
}

/**
 * The same choice for pins and layers as they are stored. A symbol this
 * version of the app can't draw (a key from a newer version) that came with a
 * picture counts as a picture too: the key alone would leave the next phone
 * with a plain pin if it doesn't know the key either.
 */
export function qrSendFormatFor(items: Iterable<{ symbol?: string; symbolIcon?: string }>): 'kml' | 'kmz' {
  const symbols: (string | undefined)[] = []
  for (const { symbol, symbolIcon } of items) {
    symbols.push(symbol)
    if (symbol && symbolIcon && !isDrawableSymbol(symbol)) symbols.push(symbolIcon)
  }
  return qrSendFormat(symbols)
}

/** 950 → "950 bytes", 4200 → "4.2 KB", 31000 → "31 KB", 2400000 → "2.4 MB". */
export function qrBytesText(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`
  const k = bytes / 1000
  if (k < 999.5) return `${k < 9.95 ? k.toFixed(1) : Math.round(k)} KB`
  return `${(k / 1000).toFixed(1)} MB`
}

/** Why a file can't go by QR, for the person holding the phone. `packedBytes` null: too big to even compress. */
export function qrTooBigReason(fileBytes: number, packedBytes: number | null): string {
  const size =
    packedBytes === null
      ? `This file is ${qrBytesText(fileBytes)}.`
      : packedBytes > fileBytes * 0.9
        ? `This file is ${qrBytesText(fileBytes)} and doesn’t compress (photos and zipped files don’t).`
        : `This file is ${qrBytesText(fileBytes)}, ${qrBytesText(packedBytes)} once compressed.`
  return (
    `${size} QR codes can carry about ${qrBytesText(QR_SEND_MAX_BYTES)}, and that already means holding two phones still for most of a minute. ` +
    'Send fewer layers at a time. For big files use AirDrop (iPhone to iPhone), Quick Share (Android to Android, and newer Androids to iPhone), or a USB stick.'
  )
}
