/**
 * Writes the look-picking script (src/lib/theme-boot.ts) into index.html, in
 * <head>, so the right look (Dark or Sunlight) is set before the first paint.
 * Both builds and the dev server.
 *
 * Inline, not a file of its own: a file would be one more request to wait for
 * before anything is drawn. It has no `src`, so the crew app's copy of
 * Capacitor stays the first script the page loads (build/embedded.ts).
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

export const THEME_BOOT_SOURCE = 'src/lib/theme-boot.ts'
const START = 'export function bootTheme()'

/** bootTheme()'s own text, called once: `(function bootTheme() { … })()`. */
export function themeBootScript(root: string): string {
  const source = readFileSync(resolve(root, THEME_BOOT_SOURCE), 'utf8')
  const start = source.indexOf(START)
  if (start < 0) throw new Error(`${THEME_BOOT_SOURCE}: "${START}" not found`)
  const fn = source
    .slice(start + 'export '.length)
    .replace(/^\s*\/\/.*\n/gm, '') // its comments are for readers of the file
    .trim()
  return `(${fn})()`
}

export function themeBoot(): Plugin {
  let root = process.cwd()
  return {
    name: 'carmanah-theme-boot',
    configResolved(resolved) {
      root = resolved.root
    },
    transformIndexHtml: () => [{ tag: 'script', children: themeBootScript(root), injectTo: 'head' }],
  }
}
