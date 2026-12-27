// @vitest-environment jsdom
/**
 * A browser too old for the map gets a plain message, not a blank page
 * (src/lib/browser-check.ts, written into index.html by
 * build/browser-check.ts). Run here as the page runs it: its text, in a
 * page, before the app. That it is in both builds, reads as old JavaScript,
 * and what the built scripts need (where its floor comes from) are checked
 * in test/embedded-build.test.ts and test/notices.test.ts.
 */
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { browserCheckScript } from '../build/browser-check'
import { MIN_CHROME } from '../src/lib/browser-check'

const ROOT = resolve(import.meta.dirname, '..')
const script = browserCheckScript(ROOT)

const OLD_ANDROID = 'Mozilla/5.0 (Linux; Android 8.1.0; SM-J260F Build/M1AJB; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/74.0.3729.157 Mobile Safari/537.36'
const NEW_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.135 Mobile Safari/537.36'

const replaceChildren = Element.prototype.replaceChildren

afterEach(() => {
  Element.prototype.replaceChildren = replaceChildren
  vi.unstubAllGlobals()
})

/** A page as built: the check runs in <head>, before the body is there. */
function page(opts: { agent: string; old: boolean; crewApp?: boolean }) {
  document.documentElement.removeAttribute('data-old-browser')
  document.head.innerHTML = opts.crewApp ? '<script src="/capacitor.js"></script>' : ''
  document.body.innerHTML = '<div id="root"></div>'
  vi.stubGlobal('navigator', { ...navigator, userAgent: opts.agent })
  // What a Chrome 85 or older lacks.
  if (opts.old) delete (Element.prototype as unknown as Record<string, unknown>).replaceChildren
  new Function(script)()
  const box = document.getElementById('old-browser')
  return { doc: document, box, text: box?.textContent ?? '' }
}

describe('the old-browser check', () => {
  it('does nothing on a browser new enough', () => {
    const { doc, box } = page({ agent: NEW_ANDROID, old: false })
    expect(box).toBeNull()
    expect(doc.documentElement.hasAttribute('data-old-browser')).toBe(false)
  })

  it('tells someone on an old Android phone what to update, with the version they have', () => {
    const { doc, box, text } = page({ agent: OLD_ANDROID, old: true })
    expect(box?.getAttribute('role')).toBe('alert')
    expect(box?.className).toBe('old-browser')
    expect(doc.documentElement.hasAttribute('data-old-browser')).toBe(true)
    expect(box?.querySelector('h1')?.textContent).toBe('This phone’s web browser is too old for the map')
    expect(text).toContain(`Android System WebView version ${MIN_CHROME} or newer. This phone has version 74.`)
    expect(text).toContain('Google Play Store')
    // Not in the crew app: no way back to offer.
    expect(box?.querySelector('a')).toBeNull()
  })

  it('in the crew app, offers the way back to the app', () => {
    const { box } = page({ agent: OLD_ANDROID, old: true, crewApp: true })
    const home = box?.querySelector('a')
    expect(home?.getAttribute('href')).toBe('/')
    expect(home?.textContent).toBe('‹ Back to the Carmanah app')
  })

  it('on anything else, names the browsers that work', () => {
    const { text } = page({ agent: 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/80.0.3987.149 Safari/537.36', old: true })
    expect(text).toContain(`Chrome ${MIN_CHROME}, Safari 15, Firefox 79 or newer. This is Chrome 80.`)
  })

  it('names the same floor as the source says', () => {
    expect(MIN_CHROME).toBe(86)
    expect(script.match(/\b8\d\b/g)?.every((n) => n === String(MIN_CHROME))).toBe(true)
  })
})
