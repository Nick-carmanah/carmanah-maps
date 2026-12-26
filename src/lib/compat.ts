/**
 * Stand-ins for what Safari only has from iOS 15.4; the crew app runs on 15.0
 * and up. Everything in src/ uses these (test/old-safari.test.ts checks).
 */

/** A new random id: crypto.randomUUID(), also where that doesn't exist. */
export function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 0x0f) | 0x40 // version 4: random
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

/** signal.throwIfAborted(), which needs iOS 15.4 and Chrome 100. */
export function throwIfAborted(signal: AbortSignal | undefined | null): void {
  if (signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError')
}

/** The last of a list (Array.prototype.at(-1)). */
export function last<T>(list: readonly T[]): T | undefined {
  return list[list.length - 1]
}
