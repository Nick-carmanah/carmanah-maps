/**
 * Messages in plain words (src/lib/plain-errors.ts and the places that use
 * it): what the browser says ("exceed its storage quota", "Failed to execute
 * 'objectStore'") becomes what a crew can act on, and messages that misled
 * ("the server may block in-app downloads" with no signal, "showing last
 * saved data" with none saved) say what is really going on.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { netError } from '../src/lib/net'
import {
  COULD_NOT_SAVE,
  lowerFirst,
  PHONE_FULL,
  plainError,
  SOMETHING_WRONG,
} from '../src/lib/plain-errors'
import { linkProblem, linkRefused } from '../src/lib/importers'
import { liveFiresProblem } from '../src/lib/livefires'
import { tileNote } from '../src/lib/send-area-problems'
import type { TileCheck } from '../src/map/print-render'

const SRC = join(import.meta.dirname, '..', 'src')

describe('a full phone', () => {
  it('says the phone is full and what to do, however the browser put it', () => {
    expect(plainError(new DOMException('The operation failed because it would cause the application to exceed its storage quota.', 'QuotaExceededError'))).toBe(PHONE_FULL)
    expect(plainError(new DOMException('The current transaction exceeded its quota limitations.', 'QuotaExceededError'))).toBe(PHONE_FULL)
    expect(plainError(new Error('QuotaExceededError: quota exceeded'))).toBe(PHONE_FULL)
    expect(PHONE_FULL).toBe('This phone is full. Free some space (old photos and videos, or offline areas you no longer need), then try again.')
  })
})

describe('a save the phone’s storage refused', () => {
  it('a failed import doesn’t show the database’s words', () => {
    const raw = new DOMException("Failed to execute 'objectStore' on 'IDBTransaction': The transaction has finished.", 'InvalidStateError')
    expect(plainError(raw)).toBe(COULD_NOT_SAVE)
    expect(plainError(new DOMException('The transaction was aborted, so the request cannot be fulfilled.', 'AbortError'))).toBe(COULD_NOT_SAVE)
  })

  it('App says which file wasn’t imported, and why in ordinary words', () => {
    const app = readFileSync(join(SRC, 'App.tsx'), 'utf8')
    expect(app).toContain("showToast(`${file.name.trim()} wasn't imported. ${reason}`, true)")
    expect(app).toMatch(/const reason = plainError\(err\)/)
  })
})

describe('no signal, a weak signal, a server error', () => {
  it('in words, with what to do next', () => {
    expect(plainError(new TypeError('Failed to fetch'))).toBe('There is no signal. Try again when you have signal.')
    expect(plainError(new TypeError('Load failed'))).toBe('There is no signal. Try again when you have signal.')
    expect(plainError(netError('no-answer', 'x'))).toBe("The signal is too weak: the server didn't answer. Try again with a better signal.")
    expect(plainError(new Error('HTTP 404'))).toBe("It isn't on the server any more.")
    expect(plainError(new Error('HTTP 503'))).toBe("The server isn't working right now. Try again later.")
  })
})

describe('the app’s own messages', () => {
  it('pass through, as sentences', () => {
    expect(plainError(new Error('CSV has no rows'))).toBe('CSV has no rows.')
    expect(plainError(new Error('Not a GeoJSON file.'))).toBe('Not a GeoJSON file.')
  })

  it('a fault in the app itself says so plainly, not in programmers’ words', () => {
    expect(plainError(new TypeError("Cannot read properties of undefined (reading 'x')"))).toBe(SOMETHING_WRONG)
    expect(plainError(new Error('Expected instance of PDFDict, but got instance of undefined'))).toBe(SOMETHING_WRONG)
    expect(plainError(undefined)).toBe(SOMETHING_WRONG)
  })

  it('after a colon, in lower case unless it starts with a name', () => {
    expect(lowerFirst('This phone is full.')).toBe('this phone is full.')
    expect(lowerFirst('BC Wildfire Service is down')).toBe('BC Wildfire Service is down')
  })

  /** An error's message handed to something that shows it: onNotify((err as Error).message), this.onFail(name, e.message)… */
  const RAW_ARG =
    /\b(notify\w*|showToast|onNotify|onFail|onError|setCheck|Refusal)\((?:[^()]|\((?:err|error|e)\b[^()]*\))*?\(?\s*\b(?:err|error|e)\b(?:\s+as\s+\w+)?\s*\)?\??\.message\b/g

  it('the check for raw text finds it in the forms it takes', () => {
    for (const bad of ['onNotify((err as Error).message, true)', 'this.onFail(name, (err as Error).message)', 'showToast(err.message)', 'notify( (err as Error)?.message )']) {
      expect(bad.match(RAW_ARG), bad).not.toBeNull()
    }
    expect('onNotify(plainError(err), true)'.match(RAW_ARG)).toBeNull()
  })

  it('no message anywhere in src/ puts an error’s raw text on screen', () => {
    const walk = (dir: string): string[] =>
      readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`.replace(/^\.\//, '')] : [],
      )
    // Where raw text is allowed: logs for whoever looks at the console, and
    // messages that reach the screen only through plainError().
    const ALLOWED: Record<string, string> = {
      'lib/plain-errors.ts': 'turns raw text into words',
      'lib/net.ts': 'its errors go through plainError() or the callers’ own words',
      'lib/storage/delete-owner.ts': 'a report for the crew app, not the screen',
      'lib/storage/legacy-migration.ts': 'shown only through plainError() (App)',
      'lib/store.ts': 'the same error, shown only through plainError() (App)',
    }
    const found: string[] = []
    for (const file of walk('.')) {
      if (ALLOWED[file]) continue
      const text = readFileSync(join(SRC, file), 'utf8')
      const lines = text.split('\n')
      // `${…message…}` in a string, on any line that isn't a log.
      lines.forEach((line, i) => {
        if (/console\.(log|warn|error)|warnOnce\(/.test(line)) return
        if (/\$\{[^{}]*\.message\b[^{}]*\}/.test(line)) found.push(`src/${file}:${i + 1}: ${line.trim()}`)
      })
      // An error's message handed straight to something that shows it, over any number of lines.
      const flat = text.replace(/\s+/g, ' ')
      for (const m of flat.matchAll(RAW_ARG)) {
        found.push(`src/${file}: ${m[0].slice(0, 120)}`)
      }
    }
    expect(found).toEqual([])
  })
})

describe('a fire link with no signal', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('says there is no signal, not that the server may block downloads', async () => {
    vi.stubGlobal('navigator', { onLine: false })
    expect(await linkProblem('https://x.test/fire.kmz', netError('offline', 'x'))).toBe(
      "Couldn't download the map: there is no signal. Try again when you have signal.",
    )
  })

  it('online but nothing answers either way: no signal (Wi-Fi with no internet behind it)', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    expect(await linkProblem('https://x.test/fire.kmz', netError('offline', 'x'), async () => false)).toBe(
      "Couldn't download the map: there is no signal. Try again when you have signal.",
    )
  })

  it('a website that won’t let apps download: says so, and how to get the file anyway', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    expect(await linkProblem('https://x.test/fire.kmz', netError('offline', 'x'), async () => true)).toBe(
      "That website doesn't let apps download its files. Open the link in your browser, save the file, then use Import.",
    )
  })

  it('a link that answers with an error says what that means', () => {
    expect(linkRefused(404)).toBe('Nothing is at that link any more. Ask for a new link or QR code.')
    expect(linkRefused(403)).toMatch(/needs a sign-in/)
    expect(linkRefused(502)).toBe("The website with the map isn't working right now. Try again later.")
  })
})

describe('live fires', () => {
  it('never says "showing last saved data" when none is saved', () => {
    expect(liveFiresProblem(netError('offline', 'x'), null)).toBe(
      "Couldn't load live fires: there is no signal. None are saved on this phone yet. Tap ↻ in Layers to try again when you have signal.",
    )
    expect(liveFiresProblem(netError('server', 'x', 500), Date.now() - 20 * 60_000)).toBe(
      "Couldn't update live fires: BC Wildfire Service isn't working right now. Showing the fires saved 20 min ago.",
    )
    expect(readFileSync(join(SRC, 'App.tsx'), 'utf8')).not.toContain('showing last saved data')
  })
})

describe('Send this area as a map', () => {
  const check = (over: Partial<TileCheck>): TileCheck => ({
    tilesUrl: 'https://tiles.openfreemap.org/planet/b/{z}/{x}/{y}.pbf',
    notSaved: 40,
    basemapTotal: 20,
    basemapBlank: 20,
    coarser: 0,
    offline: true,
    why: 'offline',
    terrainWhy: null,
    ...over,
  })

  it('no signal and nothing saved here: save it, or move onto a saved area', () => {
    expect(tileNote(check({}))).toEqual({
      text: 'none of this area is saved on this phone, and there is no signal, so the map would be blank. Save it in More → Offline maps when you have signal, or move the box onto a saved area.',
      warn: true,
      block: true,
    })
  })

  it('no map ever saved: no longer the wrong advice to open the map once with signal', () => {
    const note = tileNote(check({ tilesUrl: null, why: 'no-answer' }))!
    expect(note.text).not.toMatch(/Open the map once/)
    expect(note.text).toBe(
      'no map is saved on this phone yet, and the signal is too weak to download it. Save this area in More → Offline maps when you have signal, then make the map.',
    )
  })

  it('saved: says so', () => {
    expect(tileNote(check({ basemapBlank: 0 }))).toEqual({ text: 'no signal: this area is saved', warn: false })
  })
})

describe('a button that is switched off looks switched off', () => {
  it('in Dark, faded; in Sunlight, dashed', () => {
    const css = readFileSync(join(SRC, 'index.css'), 'utf8')
    expect(css).toMatch(/\n\.btn:disabled \{\n {2}opacity: 0\.45;\n {2}cursor: default;\n\}/)
    expect(readFileSync(join(SRC, 'sunlight.css'), 'utf8')).toMatch(/\.btn:disabled,\n:root\[data-theme='sunlight'\] \.tool-row:disabled,[\s\S]*?border-style: dashed/)
  })
})
