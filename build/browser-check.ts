/**
 * Writes the old-browser check (src/lib/browser-check.ts) into index.html, in
 * <head>, as an inline script: on a browser too old for the app's own
 * scripts, the page shows a plain message instead of nothing. Both builds and
 * the dev server. Inline like the look-picking script (build/theme-boot.ts):
 * no file to wait for, and /capacitor.js stays the first script.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

export const BROWSER_CHECK_SOURCE = 'src/lib/browser-check.ts'
const START = 'export function checkBrowser()'

/** checkBrowser()'s own text, called once: `(function checkBrowser() { … })()`. */
export function browserCheckScript(root: string): string {
  const source = readFileSync(resolve(root, BROWSER_CHECK_SOURCE), 'utf8')
  const start = source.indexOf(START)
  if (start < 0) throw new Error(`${BROWSER_CHECK_SOURCE}: "${START}" not found`)
  const fn = source
    .slice(start + 'export '.length)
    .replace(/^\s*\/\/.*\n/gm, '') // its comments are for readers of the file
    .trim()
  return `(${fn})()`
}

export function browserCheck(): Plugin {
  let root = process.cwd()
  return {
    name: 'carmanah-browser-check',
    configResolved(resolved) {
      root = resolved.root
    },
    transformIndexHtml: () => [{ tag: 'script', children: browserCheckScript(root), injectTo: 'head' }],
  }
}
