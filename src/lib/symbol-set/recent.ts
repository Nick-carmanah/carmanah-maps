/**
 * The symbols a person picked last, newest first, so the ones they use all
 * day are one tap away at the top of the picker (and anywhere else that
 * offers symbols, such as a quick "mark" sheet). Kept per person, on this
 * phone only: it is a convenience, not data, and never leaves in a file.
 */
import { readOwnerPref, writeOwnerPref } from '../storage/prefs'
import { isKnownSymbol } from './index'

const PREF = 'recent-symbols'

/** How many are kept: one row of the picker on a phone, give or take. */
export const RECENT_SYMBOLS_KEEP = 8

/** `list` with `key` moved (or put) first. A key that isn't a symbol a person can pick changes nothing. */
export function withRecentSymbol(list: readonly string[], key: string): string[] {
  if (!isKnownSymbol(key)) return [...list]
  return [key, ...list.filter((k) => k !== key)].slice(0, RECENT_SYMBOLS_KEEP)
}

/** What was stored, made safe: symbols this version can pick, each once, no more than are kept. */
export function sanitizeRecentSymbols(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const key of value) {
    if (typeof key === 'string' && isKnownSymbol(key) && !out.includes(key)) out.push(key)
    if (out.length === RECENT_SYMBOLS_KEEP) break
  }
  return out
}

/** This person's recently used symbols, newest first. */
export function readRecentSymbols(): string[] {
  try {
    return sanitizeRecentSymbols(JSON.parse(readOwnerPref(PREF) ?? '[]'))
  } catch {
    return []
  }
}

/** Note that this person just used a symbol. Returns the new list. */
export function rememberSymbol(key: string): string[] {
  const before = readRecentSymbols()
  const next = withRecentSymbol(before, key)
  if (next.length !== before.length || next.some((k, i) => k !== before[i])) {
    writeOwnerPref(PREF, JSON.stringify(next))
  }
  return next
}
