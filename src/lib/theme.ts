import { ownerPrefKey, readOwnerPref, writeOwnerPref } from './storage/prefs'

/**
 * The look of the app.
 *
 *   Dark      today's look, and the default.
 *   Sunlight  black on white with thick lines, for direct sun.
 *   Match the phone: Sunlight while the phone is in its light mode, Dark
 *             while it is in its dark mode, changing with it.
 *
 * The choice is one plain word per person, `carmanah-maps.<ownerId>.theme`
 * (storage/prefs.ts), like the units. The colours are in src/theme.css, under
 * <html data-theme="dark|sunlight">; src/lib/theme-boot.ts sets that before
 * the first paint, and this module keeps it right afterwards.
 */

export type ThemeChoice = 'dark' | 'sunlight' | 'system'
/** What is actually drawn. */
export type Look = 'dark' | 'sunlight'

export const THEME_CHOICES: readonly ThemeChoice[] = ['dark', 'sunlight', 'system']
export const DEFAULT_THEME_CHOICE: ThemeChoice = 'dark'

/** The browser's bar (and Android's status bar) around the page: the top bar's colour. */
export const THEME_COLOR: Record<Look, string> = { dark: '#1a1a1a', sunlight: '#ffffff' }

const PREF = 'theme'
const PHONE_IS_LIGHT = '(prefers-color-scheme: light)'

/** Only the three known words; anything else (stale, hand-edited) is the default. */
export function sanitizeThemeChoice(raw: unknown): ThemeChoice {
  return (THEME_CHOICES as readonly unknown[]).includes(raw) ? (raw as ThemeChoice) : DEFAULT_THEME_CHOICE
}

export function lookFor(choice: ThemeChoice, phoneIsLight: boolean): Look {
  if (choice === 'system') return phoneIsLight ? 'sunlight' : 'dark'
  return choice
}

/** This page's person's choice; Dark for someone new on this phone. */
export function loadThemeChoice(): ThemeChoice {
  return sanitizeThemeChoice(readOwnerPref(PREF))
}

function phoneIsLight(win: Window): boolean {
  try {
    return !!win.matchMedia && win.matchMedia(PHONE_IS_LIGHT).matches
  } catch {
    return false
  }
}

/** Draw this look: the colours (theme.css), and the browser's bar to match. */
export function applyLook(look: Look, doc: Document = document): void {
  if (doc.documentElement.getAttribute('data-theme') !== look) doc.documentElement.setAttribute('data-theme', look)
  doc.querySelector('meta[name="theme-color"]')?.setAttribute('content', THEME_COLOR[look])
}

let current: ThemeChoice = loadThemeChoice()
/** Storage did not take the last choice (full, or blocked): this page's memory is then the only place it is. */
let unsaved = false
const listeners = new Set<() => void>()

export function getThemeChoice(): ThemeChoice {
  return current
}

/** The look on screen now. */
export function currentLook(win: Window = window): Look {
  return lookFor(current, phoneIsLight(win))
}

export function setThemeChoice(choice: ThemeChoice): void {
  current = sanitizeThemeChoice(choice)
  // Storage full or unavailable: the choice still holds for this session.
  writeOwnerPref(PREF, current)
  unsaved = readOwnerPref(PREF) !== current
  if (typeof window !== 'undefined') applyLook(currentLook())
  for (const listener of listeners) listener()
}

export function subscribeThemeChoice(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/**
 * Keep the look right while the page is open: when the phone changes between
 * its light and dark modes (for "Match the phone"), and when something else
 * writes the choice: another tab of the website, or the crew app's own
 * pages while this one is kept alive behind them. Returns how to stop.
 */
export function installTheme(win: Window = window): () => void {
  const apply = () => applyLook(currentLook(win), win.document)
  /** Storage is the truth, not what this page remembers: unless storage never took what was chosen here. */
  const reread = () => {
    const stored = unsaved ? current : loadThemeChoice()
    const changed = stored !== current
    current = stored
    apply()
    if (changed) for (const listener of listeners) listener()
  }
  apply()
  const onStorage = (e: StorageEvent) => {
    // null: storage was cleared. Either way another page has written since, so storage has the newer word.
    if (e.key !== null && e.key !== ownerPrefKey(PREF)) return
    unsaved = false
    reread()
  }
  win.addEventListener('storage', onStorage)
  let phone: MediaQueryList | null = null
  try {
    phone = win.matchMedia ? win.matchMedia(PHONE_IS_LIGHT) : null
  } catch {
    phone = null
  }
  phone?.addEventListener?.('change', apply)
  // Back in front: the phone's mode may have changed while away, and so may
  // the choice (a `storage` event does not reach a page that was asleep, and
  // never one in the same web view as the page that wrote it).
  const onVisible = () => {
    if (win.document.visibilityState === 'visible') reread()
  }
  win.document.addEventListener('visibilitychange', onVisible)
  // Brought back from the back-forward cache, without a fresh load.
  win.addEventListener('pageshow', reread)
  return () => {
    win.removeEventListener('storage', onStorage)
    phone?.removeEventListener?.('change', apply)
    win.document.removeEventListener('visibilitychange', onVisible)
    win.removeEventListener('pageshow', reread)
  }
}
